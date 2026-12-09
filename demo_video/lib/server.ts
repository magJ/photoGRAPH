/**
 * The app the video is recorded from. By default this starts its own read-only server on the project's
 * store (a directory store can be read while `npm start` has it open), so a recording never depends on,
 * or disturbs, whatever else is running. Pass a URL to record an app that is already up instead.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, cpSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface AppServer {
  url: string;
  stop(): void;
}

async function up(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/api/libraries`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

export async function startApp(opts: { url?: string; port: number; store: string; snapshot: boolean; cacheDir: string }): Promise<AppServer> {
  if (opts.url) {
    if (!(await up(opts.url))) throw new Error(`Nothing is answering at ${opts.url}`);
    return { url: opts.url, stop() {} };
  }
  let store = opts.store;
  if (opts.snapshot) {
    // a private copy, for when the store is being rebuilt while you record (the store page will show this path)
    store = relative(process.cwd(), join(opts.cacheDir, "store"));
    rmSync(store, { recursive: true, force: true });
    cpSync(opts.store, store, { recursive: true });
  }
  const url = `http://127.0.0.1:${opts.port}`;
  if (await up(url)) throw new Error(`Port ${opts.port} is already in use; pass --port, or --url ${url} to record that server`);
  let log = "";
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "demo_video/lib/app-server.ts"], {
    env: { ...process.env, PORT: String(opts.port), PHOTOGRAPH_READ_ONLY: "1", PHOTOGRAPH_STORE: store },
    stdio: ["ignore", "pipe", "pipe"],
  });
  // everything the server prints goes to .cache/server.log, so a crash mid-recording can be diagnosed
  const logFile = join(opts.cacheDir, "server.log");
  writeFileSync(logFile, "");
  const keep = (d: Buffer) => {
    log += d;
    appendFileSync(logFile, d);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  let exited = false;
  let ready = false;
  child.on("exit", (code, signal) => {
    exited = true;
    if (ready) console.error(`\n  The app server stopped while recording (${signal ?? `exit ${code}`}); its output is in ${logFile}`);
  });
  for (let i = 0; i < 120 && !exited; i++) {
    if (await up(url)) {
      ready = true;
      return {
        url,
        stop: () => {
          ready = false;
          child.kill();
        },
      };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`The app server didn't start:\n${log.slice(-1500)}`);
}
