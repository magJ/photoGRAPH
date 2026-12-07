/**
 * Do the image embeddings earn their keep for search?
 * Runs every PhotoBench validation query (3 albums x 100) three ways and reports accuracy and latency:
 *   keyword  full-text index over caption + tags + objects + OCR text (no embedding at all)
 *   vector   image-embedding search only
 *   hybrid   Relate SEARCH ... COMBINE of both (what the search bar uses)
 * Embedding the query text is a separate network call; it is timed separately from the Relate query.
 * Usage: tsx eval/search-modes.ts [--store data/photograph]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/args.js";
import { loadEnv } from "../src/env.js";
import { DEFAULT_STORE } from "../src/graph/build.js";
import { openStore, rowsOf, type RelateConnection } from "../src/graph/relate.js";
import { embedText } from "../src/ingest/pipeline.js";
import { spentSoFar } from "../src/llm/openrouter.js";
import { luceneQuery } from "../src/server/search.js";

loadEnv();
const { flags } = parseArgs(process.argv.slice(2));
const conn: RelateConnection = openStore(flags.store ?? DEFAULT_STORE, { readOnly: true }).connect();

interface Q {
  query_en: string;
  ground_truth: string[];
  Source: string;
}

const MODES = ["keyword", "vector", "hybrid"] as const;
type Mode = (typeof MODES)[number];

function run(mode: Mode, library: string, text: string, vector: number[]): { ids: string[]; ms: number } {
  const ft = luceneQuery(text) ?? text;
  const t0 = performance.now();
  let rows: Record<string, unknown>[];
  if (mode === "keyword")
    rows = rowsOf(conn.query(`MATCH (p:Photo) SEARCH p IN (FULLTEXT INDEX photo_text FOR $ft LIMIT 10) SCORE AS s WHERE p.library = $library RETURN p.id AS id`, { ft, library }));
  else if (mode === "vector")
    rows = rowsOf(conn.query(`MATCH (p:Photo) SEARCH p IN (VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 10) SCORE AS s RETURN p.id AS id`, { vector, library }));
  else
    rows = rowsOf(
      conn.query(
        `MATCH (p:Photo) SEARCH p IN (COMBINE (
           VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 50 WEIGHT 0.75,
           FULLTEXT INDEX photo_text FOR $ft LIMIT 50 WEIGHT 0.25) USING WRRF LIMIT 10) SCORE AS s
         WHERE p.library = $library RETURN p.id AS id`,
        { vector, ft, library },
      ),
    );
  return { ids: rows.map((r) => String(r.id)), ms: performance.now() - t0 };
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

const spend0 = spentSoFar();
const results: { album: string; type: string; q: string; gt: number; hit: Record<Mode, number>; rec: Record<Mode, number>; ms: Record<Mode, number> }[] = [];
const embedMs: number[] = [];

for (const album of ["album1", "album2", "album3"]) {
  const qs = JSON.parse(readFileSync(join("data/photobench", album, "validation.json"), "utf8")) as Q[];
  const files = new Map<string, string[]>();
  for (const r of rowsOf(conn.query("MATCH (p:Photo {library: $library}) RETURN p.id AS id, p.files AS files", { library: album }))) files.set(String(r.id), r.files as string[]);
  const usable = qs.filter((q) => q.ground_truth.length > 0);
  const vectors = new Map<string, number[]>();
  await pool(usable, 8, async (q) => {
    const t0 = performance.now();
    vectors.set(q.query_en, await embedText(q.query_en));
    embedMs.push(performance.now() - t0);
  });
  for (const q of usable) {
    const gt = new Set(q.ground_truth);
    const row = { album, type: q.Source.includes("F") ? "F people" : q.Source.includes("M") ? "M time/place" : "V visual", q: q.query_en, gt: gt.size, hit: {} as any, rec: {} as any, ms: {} as any };
    for (const m of MODES) {
      const { ids, ms } = run(m, album, q.query_en, vectors.get(q.query_en)!);
      const found = new Set<string>();
      for (const id of ids) for (const f of files.get(id) ?? []) if (gt.has(f)) found.add(f);
      row.hit[m] = found.size > 0 ? 1 : 0;
      row.rec[m] = found.size / Math.min(gt.size, 10);
      row.ms[m] = ms;
    }
    results.push(row);
  }
  console.log(`${album}: ${usable.length} queries`);
}

const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const groups = ["all", "V visual", "M time/place", "F people"];
let md = `| Query type | n | mode | hit@10 | recall@10 | Relate query (median ms) |\n|---|---|---|---|---|---|\n`;
for (const g of groups) {
  const rows = g === "all" ? results : results.filter((r) => r.type === g);
  for (const m of MODES) {
    const ms = rows.map((r) => r.ms[m]).sort((a, b) => a - b);
    md += `| ${g} | ${rows.length} | ${m} | ${pct(avg(rows.map((r) => r.hit[m])))} | ${pct(avg(rows.map((r) => r.rec[m])))} | ${ms[Math.floor(ms.length / 2)].toFixed(1)} |\n`;
  }
}
const sortedEmbed = [...embedMs].sort((a, b) => a - b);
md += `\nEmbedding the query text (network, uncached): median ${sortedEmbed[Math.floor(sortedEmbed.length / 2)].toFixed(0)} ms, p90 ${sortedEmbed[Math.floor(sortedEmbed.length * 0.9)].toFixed(0)} ms (8 in flight). Spend: $${(spentSoFar() - spend0).toFixed(4)}.\n`;

// where does each mode win or lose?
const only = (a: Mode, b: Mode) => results.filter((r) => r.hit[a] === 1 && r.hit[b] === 0).length;
md += `\nQueries where keyword hits and vector misses: ${only("keyword", "vector")}; vector hits and keyword misses: ${only("vector", "keyword")}; hybrid hits where keyword misses: ${only("hybrid", "keyword")}; hybrid hits where vector misses: ${only("hybrid", "vector")}.\n`;
writeFileSync("eval/SEARCH-MODES.md", `# Search modes: keyword vs vector vs hybrid\n\nAll ${results.length} PhotoBench validation queries with ground truth (3 albums), top 10 each.\n\n${md}`);
writeFileSync("eval/search-modes.json", JSON.stringify(results, null, 1));
console.log("\n" + md);
