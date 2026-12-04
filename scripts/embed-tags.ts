/**
 * Embed the tag vocabulary (every tag/object/food/animal/activity name, plus category names) with the
 * photo embedding model, so searching for a known word needs no network call at query time: the
 * build stores each vector on its (:Tag) node. Writes data/cache/tag-embeddings.json. Costs ~$0.01.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "../src/env.js";
import { normTag, STOP_TAGS } from "../src/graph/build.js";
import { CATEGORIES } from "../src/graph/categories.js";
import { dataRoot, EMBED_DIMS, EMBED_MODEL, loadRecords } from "../src/ingest/pipeline.js";
import { embed, spentSoFar } from "../src/llm/openrouter.js";

loadEnv();
const root = dataRoot();
const out = join(root, "cache", "tag-embeddings.json");
const have: Record<string, number[]> = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
const words = new Set<string>(CATEGORIES.map((c) => c.name.toLowerCase()));
for (const lib of readdirSync(join(root, "ingest")))
  for (const r of loadRecords(lib, root)) {
    const v = r.vision;
    if (!v) continue;
    for (const t of [...v.tags, ...v.objects, ...v.animals, ...v.food, ...v.activities]) {
      const n = normTag(t);
      if (n && !STOP_TAGS.has(n)) words.add(n);
    }
  }
const todo = [...words].filter((w) => !have[w]).sort();
console.log(`${words.size} words, ${todo.length} to embed`);
const before = spentSoFar();
for (let i = 0; i < todo.length; i += 100) {
  const batch = todo.slice(i, i + 100);
  const res = await embed(EMBED_MODEL, batch, { purpose: "embed:tags", dimensions: EMBED_DIMS });
  batch.forEach((w, j) => (have[w] = res.vectors[j].map((x) => Math.round(x * 1e4) / 1e4)));
  if ((i / 100) % 10 === 0) console.log(`  ${i + batch.length}/${todo.length}`);
}
writeFileSync(out, JSON.stringify(have));
console.log(`saved ${Object.keys(have).length} -> ${out}; spent $${(spentSoFar() - before).toFixed(4)}`);
