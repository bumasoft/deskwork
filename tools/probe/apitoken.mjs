/* The token a probe needs when it talks to a *live* server (the rig sets DESKWORK_ALLOW_ANON=1 and
   needs none). The environment wins; otherwise the lock file beside the desks carries it, which is
   also where the port comes from. */
import { readFileSync } from "node:fs";
import path from "node:path";

export function apiToken() {
  if (process.env.DESKWORK_API_TOKEN) return process.env.DESKWORK_API_TOKEN;
  const candidates = [
    path.resolve(process.cwd(), "workspaces/.server.lock"),
    path.resolve(process.cwd(), "../workspaces/.server.lock"),
    path.resolve(import.meta.dirname, "../../workspaces/.server.lock"),
  ];
  for (const file of candidates) {
    try {
      const token = JSON.parse(readFileSync(file, "utf8"))?.token;
      if (token) return token;
    } catch { /* not that one */ }
  }
  return "";
}

export function withToken(headers = {}) {
  const token = apiToken();
  return token ? { ...headers, "x-deskwork-token": token } : headers;
}