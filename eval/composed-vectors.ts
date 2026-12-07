/**
 * Can we build a query vector locally from the pre-embedded tag vocabulary (no API call)?
 * Compares recall of a "composed" vector (normalised sum of the known words/phrases in the query)
 * against the true API embedding, on the validation queries where the vocabulary covers the query.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "../src/env.js";
import { DEFAULT_STORE } from "../src/graph/build.js";
import { openStore, rowsOf } from "../src/graph/relate.js";
import { embedText } from "../src/ingest/pipeline.js";
import { composeQueryVector } from "../src/server/compose.js";

loadEnv();
const conn = openStore(DEFAULT_STORE, { readOnly: true }).connect();
const vocab: Record<string, number[]> = JSON.parse(readFileSync("data/cache/tag-embeddings.json", "utf8"));
let covered = 0, total = 0;
const acc = { composed: { hit: 0, rec: 0 }, api: { hit: 0, rec: 0 } };
const rows: string[] = [];
for (const album of ["album1", "album2", "album3"]) {
  const qs = JSON.parse(readFileSync(join("data/photobench", album, "validation.json"), "utf8")) as { query_en: string; ground_truth: string[] }[];
  const files = new Map<string, string[]>();
  for (const r of rowsOf(conn.query("MATCH (p:Photo {library: $library}) RETURN p.id AS id, p.files AS files", { library: album }))) files.set(String(r.id), r.files as string[]);
  const score = (vector: number[], gt: Set<string>) => {
    const ids = rowsOf(conn.query("MATCH (p:Photo) SEARCH p IN (VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 10) SCORE AS s RETURN p.id AS id", { vector, library: album })).map((r) => String(r.id));
    const found = new Set<string>();
    for (const id of ids) for (const f of files.get(id) ?? []) if (gt.has(f)) found.add(f);
    return { hit: found.size > 0 ? 1 : 0, rec: found.size / Math.min(gt.size, 10) };
  };
  for (const q of qs.filter((x) => x.ground_truth.length)) {
    total++;
    const c = composeQueryVector(q.query_en, vocab);
    if (!c) continue;
    covered++;
    const gt = new Set(q.ground_truth);
    const a = score(await embedText(q.query_en), gt), b = score(c.vector, gt);
    acc.api.hit += a.hit; acc.api.rec += a.rec; acc.composed.hit += b.hit; acc.composed.rec += b.rec;
    if (rows.length < 8) rows.push(`${q.query_en} -> uses [${c.used.join(", ")}] cover ${Math.round(c.coverage * 100)}%`);
  }
}
const p = (x: number) => `${Math.round((x / covered) * 100)}%`;
console.log(`vocabulary covers ${covered}/${total} validation queries (${Math.round((covered / total) * 100)}%)`);
console.log(`on those: API embedding hit ${p(acc.api.hit)} recall ${p(acc.api.rec)} | composed hit ${p(acc.composed.hit)} recall ${p(acc.composed.rec)}`);
console.log(rows.join("\n"));
