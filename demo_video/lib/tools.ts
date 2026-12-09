/** Locates a working ffmpeg/ffprobe (the first one on PATH isn't always usable) and wraps running them. */
import { execFileSync, spawnSync } from "node:child_process";

function find(name: string): string {
  const candidates = [process.env[name.toUpperCase()], name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`].filter(Boolean) as string[];
  for (const c of candidates) {
    const r = spawnSync(c, ["-version"], { stdio: "ignore" });
    if (r.status === 0) return c;
  }
  throw new Error(`No working ${name} found. Install it (brew install ffmpeg) or set ${name.toUpperCase()}=/path/to/${name}.`);
}

export const FFMPEG = find("ffmpeg");
export const FFPROBE = find("ffprobe");

export function ffmpeg(args: string[], cwd?: string): void {
  try {
    execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", ...args], { cwd, stdio: ["ignore", "inherit", "pipe"] });
  } catch (e) {
    const err = e as { stderr?: Buffer };
    throw new Error(`ffmpeg failed:\n${err.stderr?.toString().slice(-2000) ?? e}`);
  }
}
