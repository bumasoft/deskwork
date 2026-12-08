/* What the app knows about this machine, in the shape the setup sheet needs.
 *
 * The sheet asks three questions: is there an assistant at all, can it reach a model, and which of the
 * optional tools are here. Everything here answers one of them; nothing here guesses. The "set up
 * already" fact lives in DATA/.setup.json so a returning human is not greeted with a wizard again.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import * as asr from "./asr.js";
import * as computer from "./computer.js";
import { ensurePiHome, PI_HOME, piRuntime, piStatus } from "./pi.js";
import { invalidateModelsCache, listModels, piDefaults } from "./agent.js";
import * as tools from "./tools.js";

const DATA = path.dirname(path.dirname(PI_HOME));
const SETUP_FILE = path.join(DATA, ".setup.json");
const SETTINGS_FILE = path.join(PI_HOME, "settings.json");

/* The providers a person can be handed a key for. Deliberately short and labelled with what the key
   buys: a setup screen that lists forty providers is a directory, not a decision. pi knows more; the
   ones not here are still reachable by putting a key in auth.json by hand. */
export const PROVIDERS = [
  { id: "openrouter", label: "OpenRouter", hint: "one key, most models" },
  { id: "anthropic", label: "Anthropic", hint: "Claude" },
  { id: "openai", label: "OpenAI", hint: "GPT" },
  { id: "google", label: "Google", hint: "Gemini" },
  { id: "zai", label: "Z.AI", hint: "GLM" },
  { id: "minimax", label: "MiniMax", hint: "MiniMax" },
  { id: "kimi-coding", label: "Moonshot / Kimi", hint: "Kimi" },
  { id: "deepseek", label: "DeepSeek", hint: "DeepSeek" },
];

export class SetupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function readSetup() {
  try { return JSON.parse(await fs.readFile(SETUP_FILE, "utf8")); } catch { return {}; }
}

async function readSettings() {
  try { return JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8")); } catch { return {}; }
}

async function writeJsonAtomic(file, value, mode = 0o600) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.deskwork-${process.pid}`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  await fs.rename(tmp, file);
  await fs.chmod(file, mode).catch(() => {});
}

/* If the human already uses pi, ensurePiHome symlinked their auth.json into our PI_HOME. Write
   through that link, so setup adds a provider to the file they own instead of quietly replacing their
   link with a second, secret-holding copy. */
async function authFile() {
  const ours = path.join(PI_HOME, "auth.json");
  try { return await fs.realpath(ours); } catch { return ours; }
}

async function writeProviderKey(provider, key) {
  const file = await authFile();
  let all = {};
  try {
    all = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new SetupError(`auth.json could not be read (${e.message}) — fix it before connecting a model`, 409);
  }
  if (typeof all !== "object" || all === null || Array.isArray(all)) throw new SetupError("auth.json is not a JSON object — refusing to overwrite it", 409);
  const before = all[provider];
  all[provider] = { ...(before && typeof before === "object" ? before : {}), type: "api_key", key };
  await writeJsonAtomic(file, all);
}

async function checkProvider(provider) {
  const rt = piRuntime();
  await ensurePiHome();
  const env = { PI_CODING_AGENT_DIR: PI_HOME, PI_OFFLINE: "1", PATH: process.env.PATH || "" };
  return new Promise((resolve) => {
    execFile(rt.cmd, [...rt.baseArgs, "auth", "check", "--provider", provider, "--json"], { env: { ...env, ...rt.env }, timeout: 15000 }, (err, stdout) => {
      try {
        resolve(JSON.parse(String(stdout)));
      } catch {
        resolve({ status: "invalid", provider, reason: err ? "check_failed" : "unreadable_answer" });
      }
    });
  });
}

export async function setupStatus() {
  const saved = await readSetup();
  const assistant = await piStatus();
  let models = [];
  try { models = await listModels(); } catch { /* a broken pi is reported by assistant */ }
  const providers = [...new Set(models.map((m) => m.provider))];
  let dictation = null;
  let cu = null;
  try { dictation = await asr.status(); } catch { /* optional */ }
  try { cu = await computer.status(); } catch { /* optional */ }
  let toolRows = [];
  try { toolRows = (await tools.rows()).tools; } catch { /* optional */ }
  return {
    firstRun: !saved.completedAt,
    complete: !!saved.completedAt,
    /* The sheet opens by itself only when nothing is set up yet; a returning human who skipped it can
       open it from Settings without being interrupted. */
    needsSetup: !saved.completedAt && models.length === 0,
    assistant: {
      ready: assistant.ready, source: assistant.source, version: assistant.version,
      reason: assistant.reason || "", hint: assistant.hint || "",
    },
    model: {
      connected: models.length > 0,
      providers,
      count: models.length,
      default: await piDefaults(),
    },
    dictation: dictation ? { ready: dictation.ready, autoBoot: dictation.env.autostart } : { ready: false, autoBoot: false },
    computerUse: cu ? { enabled: !!cu.enabled, ready: !!cu.ready } : { enabled: false, ready: false },
    tools: toolRows.map((t) => ({ id: t.id, ready: t.ready, state: t.state })),
    providers: PROVIDERS,
    setupAt: saved.completedAt || null,
  };
}

/* Save a key, then ask pi whether it now considers that provider ready. "Ready" here means pi found
   the credential — the provider itself has not been called yet; the first summon is what proves the
   key. The sheet says exactly that rather than pretending to have validated it. */
export async function connectModel({ provider, key, model } = {}) {
  if (!PROVIDERS.some((p) => p.id === provider)) throw new SetupError(`unknown provider "${provider}"`);
  const trimmed = String(key ?? "").trim();
  if (trimmed.length < 8) throw new SetupError("that does not look like an API key");
  if (/\s/.test(trimmed)) throw new SetupError("the key has a space or newline in it — paste it in one piece");
  await ensurePiHome();
  await writeProviderKey(provider, trimmed);
  const check = await checkProvider(provider);
  invalidateModelsCache();
  let models = [];
  try { models = (await listModels()).filter((m) => m.provider === provider); } catch { /* reported below */ }
  /* The model is the human's choice on the next row, not ours: a provider's first catalog entry can be
     its most expensive one. We only pre-filter the list by provider. */
  return { ok: check.status === "ready" || models.length > 0, check, provider, models: models.slice(0, 120) };
}

export async function setDefaultModel(provider, model) {
  const current = await readSettings();
  await writeJsonAtomic(SETTINGS_FILE, { ...current, defaultProvider: provider, defaultModel: model }, 0o600);
  return { provider, model };
}

export async function completeSetup({ provider, model } = {}) {
  if (provider && model) await setDefaultModel(provider, model);
  const saved = await readSetup();
  await writeJsonAtomic(SETUP_FILE, {
    ...saved,
    completedAt: new Date().toISOString(),
    ...(model ? { model } : {}),
  }, 0o600);
  return setupStatus();
}