/* Lint is a bug light, not a style police: formatting stays as written (the codebase has one voice and
   reformatting it would bury every real change). These rules are the ones that catch a mistake —
   an undefined name, a duplicate key, an unreachable branch. */
import js from "@eslint/js";

const nodeGlobals = {
  process: "readonly", console: "readonly", Buffer: "readonly", URL: "readonly", URLSearchParams: "readonly",
  TextDecoder: "readonly", TextEncoder: "readonly", fetch: "readonly", AbortSignal: "readonly",
  AbortController: "readonly", setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly",
  clearInterval: "readonly", setImmediate: "readonly", queueMicrotask: "readonly", structuredClone: "readonly",
  crypto: "readonly", atob: "readonly", btoa: "readonly", __dirname: "readonly", __filename: "readonly",
  WebSocket: "readonly",
  require: "readonly", module: "writable", exports: "writable", global: "readonly", performance: "readonly",
};

const browserGlobals = {
  window: "readonly", document: "readonly", navigator: "readonly", location: "readonly", history: "readonly",
  localStorage: "readonly", sessionStorage: "readonly", fetch: "readonly", EventSource: "readonly",
  Notification: "readonly", indexedDB: "readonly", caches: "readonly", MessageChannel: "readonly",
  MessagePort: "readonly", URL: "readonly", URLSearchParams: "readonly", Blob: "readonly", File: "readonly",
  FileReader: "readonly", FormData: "readonly", Image: "readonly", Audio: "readonly", AudioContext: "readonly",
  MediaRecorder: "readonly", SpeechRecognition: "readonly", webkitSpeechRecognition: "readonly",
  speechSynthesis: "readonly", SpeechSynthesisUtterance: "readonly", requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly", setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly",
  clearInterval: "readonly", queueMicrotask: "readonly", crypto: "readonly", atob: "readonly", btoa: "readonly",
  console: "readonly", CustomEvent: "readonly", HTMLElement: "readonly", Node: "readonly",
  MutationObserver: "readonly", IntersectionObserver: "readonly", ResizeObserver: "readonly",
  DOMParser: "readonly", getComputedStyle: "readonly", matchMedia: "readonly", confirm: "readonly",
  alert: "readonly", prompt: "readonly", ClipboardItem: "readonly", structuredClone: "readonly",
  performance: "readonly", URLPattern: "readonly", AbortController: "readonly", CSS: "readonly",
  NodeFilter: "readonly", Element: "readonly", AudioWorkletNode: "readonly", addEventListener: "readonly",
  // classic scripts loaded before app.js
  mdToHtml: "readonly", patchToDom: "readonly", self: "readonly", TextDecoder: "readonly",
  // net.js is loaded first and owns these
  dwFetch: "readonly", dwEventSource: "readonly", dwRefreshToken: "readonly", dwToken: "writable",
};

const styleOff = {
  "no-unused-vars": "off", // the codebase keeps names for readability; a real unused var is not a bug light
  "no-empty": "off",
  "no-cond-assign": "off",
  "no-fallthrough": "off",
  "no-useless-escape": "off",
  "no-control-regex": "off",
  "no-prototype-builtins": "off",
  "no-constant-condition": "off",
  "no-async-promise-executor": "off",
  "no-inner-declarations": "off",
  "no-useless-catch": "off",
};

export default [
  {
    ignores: [
      "node_modules/**", "dist/**", "site/dist/**", "vendor/**", "workspaces/**", "logs/**", "models/**",
      "server/pi-home/**", "public/md.js", "public/icons/**", "**/*.min.js",
    ],
  },
  js.configs.recommended,
  {
    files: ["server/**/*.js", "scripts/**/*.mjs", "tools/probe/**/*.mjs", "build/**/*.cjs", "electron/**/*.{js,cjs}"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: nodeGlobals },
    rules: styleOff,
  },
  {
    files: ["build/**/*.cjs"],
    languageOptions: { ecmaVersion: 2024, sourceType: "commonjs", globals: nodeGlobals },
    rules: styleOff,
  },
  {
    files: ["public/**/*.js"],
    languageOptions: { ecmaVersion: 2024, sourceType: "script", globals: browserGlobals },
    rules: styleOff,
  },
  {
    /* module scripts: the service worker is registered with { type: "module" }, and notify-core is imported */
    files: ["public/app-sw.js", "public/notify-core.js"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: browserGlobals },
    rules: styleOff,
  },
  {
    files: ["site/**/*.mjs"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: nodeGlobals },
    rules: styleOff,
  },
  {
    files: ["site/theme/site.js"],
    languageOptions: { ecmaVersion: 2024, sourceType: "script", globals: browserGlobals },
    rules: styleOff,
  },
  {
    files: ["skills/**/*.mjs", "tools/**/*.mjs", "tools/**/*.js"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: nodeGlobals },
    rules: styleOff,
  },
  {
    /* patchToDom is declared here and used from app.js: the definition is the redeclaration */
    files: ["public/patch.js"],
    rules: { "no-redeclare": "off" },
  },
  {
    /* tail.js is appended to app.js at run time, so it sees app.js' own names */
    files: ["tools/probe/tail.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "script",
      globals: { ...browserGlobals, S: "readonly", patchToDom: "readonly" },
    },
    rules: styleOff,
  },
];
