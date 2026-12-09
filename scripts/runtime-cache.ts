/**
 * Lists the model-call cache files the app reads at runtime for the libraries in the store, so the data archive
 * can ship just those (the full cache, mostly photo descriptions and embeddings from ingest, stays local).
 *
 * It replays, against the store being packaged, everything a visitor without an API key can trigger:
 * the example questions on the Search page and in the tour, and the tour's search. Cache keys depend on the
 * store's contents, so run it after the store is built, never from an older list.
 *
 *   tsx scripts/runtime-cache.ts            prints the cache files, one per line (relative paths)
 *
 * No paid calls: the API key is blanked, so anything not cached fails, and the script exits 1 naming the
 * question to warm first (`npx tsx scripts/warm-ask-cache.ts`).
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
// must be set before loadEnv() runs, or .env fills the key back in
process.env.OPENROUTER_API_KEY = "";
const traceFile = join(tmpdir(), `photograph-cache-trace-${process.pid}.txt`);
process.env.PHOTOGRAPH_CACHE_TRACE = traceFile;

const { loadEnv } = await import("../src/env.js");
const { DEFAULT_STORE } = await import("../src/graph/build.js");
const { openStore } = await import("../src/graph/relate.js");
const { ask } = await import("../src/llm/ask.js");
const { enabledLibraries } = await import("../src/ingest/pipeline.js");
const { search } = await import("../src/server/search.js");

loadEnv();
const examples = JSON.parse(readFileSync("web/src/ask-examples.json", "utf8")) as Record<string, string[]>;
const conn = openStore(process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE, { readOnly: true }).connect();
// searches the tour and demo make (the search box itself works offline for words the library knows)
const TOUR_SEARCHES = ["cat", "birthday cake"];

const failures: string[] = [];
for (const library of enabledLibraries()) {
  const qs = examples[library] ?? [];
  if (!qs.length) console.error(`note: ${library} has no example questions in web/src/ask-examples.json`);
  for (const q of qs) {
    try {
      const r = await ask(conn, q, library);
      const err = r.attempts[r.attempts.length - 1]?.error;
      if (err) failures.push(`${library}: "${q}" ends in an error (${err.slice(0, 80)})`);
    } catch (e) {
      failures.push(`${library}: "${q}" isn't cached (${(e as Error).message.slice(0, 80)})`);
    }
  }
  for (const t of TOUR_SEARCHES) await search(conn, library, t, "full").catch(() => {});
}

const lines = existsSync(traceFile) ? readFileSync(traceFile, "utf8").split("\n").filter(Boolean) : [];
rmSync(traceFile, { force: true });
if (failures.length) {
  console.error(`\nSome example questions would not work offline:\n  ${failures.join("\n  ")}\nRun \`npx tsx scripts/warm-ask-cache.ts\` (needs an API key), then package again.`);
  process.exit(1);
}
const files = [...new Set(lines.filter((l) => l.startsWith("hit ")).map((l) => relative(process.cwd(), l.slice(4))))].sort();
console.log(files.join("\n"));
console.error(`${files.length} cache files used by ${enabledLibraries().join(", ")}`);
