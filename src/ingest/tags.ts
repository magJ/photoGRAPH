/**
 * Embed the tag vocabulary (tags, objects, animals, food, activities, category names) with the photo
 * embedding model. The build stores each vector on its Tag node, so a search for a known word, or a
 * query made only of known words, needs no embedding API call. Incremental: only new words are sent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CATEGORIES } from "../graph/categories.js";
import { embed } from "../llm/openrouter.js";
import { dataRoot, EMBED_DIMS, EMBED_MODEL, loadRecords } from "./pipeline.js";

export const STOP_TAGS = new Set(["photo", "image", "picture", "indoor", "outdoor", "indoors", "outdoors", "day", "daytime", "none", "n/a"]);

export function normTag(t: string): string {
  return t.toLowerCase().trim().replace(/\s+/g, " ").slice(0, 40);
}

export function tagFile(root = dataRoot()): string {
  return join(root, "cache", "tag-embeddings.json");
}

export function loadTagVectors(root = dataRoot()): Record<string, number[]> {
  const f = tagFile(root);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}

export function vocabularyOf(libraries: string[], root = dataRoot()): Set<string> {
  const words = new Set<string>(CATEGORIES.map((c) => c.name.toLowerCase()));
  for (const lib of libraries)
    for (const r of loadRecords(lib, root)) {
      const v = r.vision;
      if (!v) continue;
      for (const t of [...v.tags, ...v.objects, ...v.animals, ...v.food, ...v.activities]) {
        const n = normTag(t);
        if (n && !STOP_TAGS.has(n)) words.add(n);
      }
    }
  return words;
}

/** Embed any vocabulary words that don't have a vector yet. Returns how many were new. */
export async function embedNewTags(libraries: string[], log: (m: string) => void = console.log): Promise<number> {
  const root = dataRoot();
  const have = loadTagVectors(root);
  const todo = [...vocabularyOf(libraries, root)].filter((w) => !have[w]).sort();
  if (!todo.length) return 0;
  log(`  embedding ${todo.length} new tag words`);
  for (let i = 0; i < todo.length; i += 100) {
    const batch = todo.slice(i, i + 100);
    const res = await embed(EMBED_MODEL, batch, { purpose: "embed:tags", dimensions: EMBED_DIMS });
    batch.forEach((w, j) => (have[w] = res.vectors[j].map((x) => Math.round(x * 1e4) / 1e4)));
  }
  mkdirSync(dirname(tagFile(root)), { recursive: true });
  writeFileSync(tagFile(root), JSON.stringify(have));
  return todo.length;
}
