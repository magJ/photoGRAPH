/**
 * Upload the thumbnails, previews and face crops of the enabled libraries to an R2 bucket (what the app loads;
 * the original photos are not needed). Resumable: finished keys are recorded in data/upload-done.txt.
 *   tsx scripts/upload-media.ts <bucket> [--concurrency 6] [--limit n]
 * Uses the logged-in `cf` CLI, one object per call, in parallel.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "../src/args.js";
import { dataRoot, enabledLibraries, loadRecords, pool } from "../src/ingest/pipeline.js";
import { facesDir } from "../src/server/faces.js";

const { positional, flags } = parseArgs(process.argv.slice(2));
const bucket = positional[0];
if (!bucket) throw new Error("usage: tsx scripts/upload-media.ts <bucket> [--concurrency 6] [--limit n]");
const root = dataRoot();
const doneFile = join(root, "upload-done.txt");
const done = new Set(existsSync(doneFile) ? readFileSync(doneFile, "utf8").split("\n").filter(Boolean) : []);

// key = path under data/ (derived/thumbs/xx/id.webp), so /media/<key> maps straight onto the bucket
const files: { key: string; path: string }[] = [];
for (const lib of enabledLibraries(root))
  for (const r of loadRecords(lib, root)) if (r.derived) for (const f of [r.derived.thumb, r.derived.preview]) files.push({ key: f, path: join(root, f) });
for (const f of readdirSync(facesDir(root))) files.push({ key: `derived/faces/${f}`, path: join(facesDir(root), f) });
const todo = files.filter((f) => !done.has(f.key) && existsSync(f.path)).slice(0, flags.limit ? Number(flags.limit) : undefined);
console.log(`${files.length} files, ${done.size} already uploaded, ${todo.length} to do`);

const upload = (key: string, path: string) =>
  new Promise<void>((resolve, reject) => {
    const p = spawn("cf", ["r2", "buckets", "objects", "upload", key, "--bucket-name", bucket, "--file", path, "--content-type", "image/webp", "--quiet"], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.slice(0, 300) || `exit ${code}`))));
  });

let n = 0;
const failed: string[] = [];
const started = Date.now();
await pool(todo, Number(flags.concurrency ?? 6), async ({ key, path }) => {
  for (let attempt = 1; ; attempt++) {
    try {
      await upload(key, path);
      appendFileSync(doneFile, key + "\n");
      break;
    } catch (e) {
      if (attempt === 8) {
        failed.push(key);
        console.error(`FAILED ${key}: ${(e as Error).message.replace(/\s+/g, " ")}`);
        break;
      }
      // 429: the Cloudflare API throttles bursts, so wait longer than for other errors
      const throttled = /429|throttl/i.test((e as Error).message);
      await new Promise((r) => setTimeout(r, (throttled ? 8000 : 1000) * attempt));
    }
  }
  if (++n % 250 === 0) console.log(`  ${n}/${todo.length}  (${Math.round((n / ((Date.now() - started) / 1000)) * 10) / 10}/s)`);
});
console.log(`uploaded ${n - failed.length}, failed ${failed.length}`);
if (failed.length) process.exitCode = 1;
