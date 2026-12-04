import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

let loaded = false;

/** Load KEY=VALUE lines from ./.env into process.env (existing vars win). */
export function loadEnv(file = join(process.cwd(), ".env")): void {
  if (loaded) return;
  loaded = true;
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, k, v] = m;
    if (process.env[k] === undefined) process.env[k] = v.replace(/^["']|["']$/g, "");
  }
}
