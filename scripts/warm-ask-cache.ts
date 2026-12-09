/**
 * Run every example question shown on the Ask page once, so their model calls are cached
 * (data/cache/openrouter) and the examples work for anyone without an API key.
 *
 * The answers the repo ships are in datasets/ask-cache. To refresh them after changing the store or the examples:
 *   PHOTOGRAPH_CACHE_DIR=/tmp/ask-cache/openrouter npx tsx scripts/warm-ask-cache.ts
 *   rm -r datasets/ask-cache && cp -R /tmp/ask-cache/openrouter datasets/ask-cache
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "../src/env.js";
import { DEFAULT_STORE } from "../src/graph/build.js";
import { openStore } from "../src/graph/relate.js";
import { enabledLibraries } from "../src/ingest/pipeline.js";
import { ask } from "../src/llm/ask.js";
import { spentSoFar } from "../src/llm/openrouter.js";

loadEnv();
const examples = JSON.parse(readFileSync("web/src/ask-examples.json", "utf8")) as Record<string, string[]>;
const conn = openStore(process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE, { readOnly: true }).connect();
const before = spentSoFar();
// only libraries in the store: an answer is keyed on the store's contents, so others would be paid for and never used
for (const library of enabledLibraries())
  for (const q of examples[library] ?? []) {
    const r = await ask(conn, q, library);
    const err = r.attempts[r.attempts.length - 1]?.error;
    console.log(`${library} | ${q} -> ${r.rows.length} rows${err ? ` (error: ${err.slice(0, 80)})` : ""}`);
  }
console.log(`spent $${(spentSoFar() - before).toFixed(4)}`);
