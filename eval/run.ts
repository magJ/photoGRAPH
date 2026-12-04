/**
 * Eval: does the graph help? PhotoBench validation queries (with ground truth) are answered by
 *   1. vector     image-embedding search only (what a "smart search" photo app does)
 *   2. hybrid     Relate SEARCH ... COMBINE (vector + full-text over captions/tags/OCR)
 *   3. graph      the LLM writes Cypher over the whole graph (people, places, time, devices, vectors)
 * Metrics per question: hit@10, recall@10, precision of the returned set (cap 50), F1.
 * Reported overall and by PhotoBench source type: V = visual, M = metadata (time/place), F = face/person.
 *
 * Usage: tsx eval/run.ts [--per-album 10] [--store data/photograph.rl] [--seed 7]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/args.js";
import { loadEnv } from "../src/env.js";
import { DEFAULT_STORE } from "../src/graph/build.js";
import { openStore, rowsOf, type RelateConnection } from "../src/graph/relate.js";
import { embedText } from "../src/ingest/pipeline.js";
import { ask } from "../src/llm/ask.js";
import { spentSoFar } from "../src/llm/openrouter.js";

loadEnv();
const { flags } = parseArgs(process.argv.slice(2));
const PER_ALBUM = Number(flags["per-album"] ?? 10);
const SEED = Number(flags.seed ?? 7);
const STORE = flags.store ?? DEFAULT_STORE;
const ALBUMS = (flags.albums ?? "album1,album2,album3").split(",");

interface Q {
  query_en: string;
  ground_truth: string[];
  Source: string;
  Location: string | null;
  Time: string | null;
  Person: string | null;
}

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Stratified sample: aim for a mix of visual, metadata and face questions. */
function sample(qs: Q[], n: number, seed: number): Q[] {
  const r = rng(seed);
  const usable = qs.filter((q) => q.ground_truth.length > 0 && q.ground_truth.length <= 40);
  const bucket = (q: Q) => (q.Source.includes("F") ? "F" : q.Source.includes("M") ? "M" : "V");
  const groups = new Map<string, Q[]>();
  for (const q of usable) groups.set(bucket(q), [...(groups.get(bucket(q)) ?? []), q]);
  for (const g of groups.values()) g.sort(() => r() - 0.5);
  const quota: Record<string, number> = { V: Math.round(n * 0.4), M: Math.round(n * 0.3), F: n - Math.round(n * 0.4) - Math.round(n * 0.3) };
  const out: Q[] = [];
  for (const k of ["V", "M", "F"]) out.push(...(groups.get(k) ?? []).slice(0, quota[k]));
  // top up from whatever is left
  const rest = usable.filter((q) => !out.includes(q)).sort(() => r() - 0.5);
  while (out.length < n && rest.length) out.push(rest.shift()!);
  return out;
}

function fileIndex(conn: RelateConnection, library: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const r of rowsOf(conn.query("MATCH (p:Photo {library: $library}) RETURN p.id AS id, p.files AS files", { library }))) m.set(String(r.id), (r.files as string[]) ?? []);
  return m;
}

function photoIdsFromRows(rows: Record<string, unknown>[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(visit);
    const o = v as Record<string, unknown>;
    if (o.kind === "node") {
      if ((o.labels as string[])?.includes("Photo")) visit((o as any).properties);
      return;
    }
    if (typeof o.id === "string" && (typeof o.thumb === "string" || "caption" in o)) {
      if (!seen.has(o.id)) {
        seen.add(o.id);
        out.push(o.id);
      }
      return;
    }
    Object.values(o).forEach(visit);
  };
  rows.forEach((r) => Object.values(r).forEach(visit));
  return out;
}

interface Score {
  hit10: number;
  recall10: number;
  precision: number;
  recall: number;
  f1: number;
  returned: number;
}

function score(ids: string[], gt: Set<string>, files: Map<string, string[]>): Score {
  const hits = (list: string[]) => {
    const found = new Set<string>();
    for (const id of list) for (const f of files.get(id) ?? []) if (gt.has(f)) found.add(f);
    return found;
  };
  const top10 = hits(ids.slice(0, 10));
  const capped = ids.slice(0, 50);
  const all = hits(capped);
  const relevantReturned = capped.filter((id) => (files.get(id) ?? []).some((f) => gt.has(f))).length;
  const precision = capped.length ? relevantReturned / capped.length : 0;
  const recall = all.size / gt.size;
  return {
    hit10: top10.size > 0 ? 1 : 0,
    recall10: top10.size / Math.min(gt.size, 10),
    precision,
    recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    returned: capped.length,
  };
}

async function vectorOnly(conn: RelateConnection, library: string, text: string): Promise<string[]> {
  const vector = await embedText(text);
  return rowsOf(
    conn.query(
      "MATCH (p:Photo) SEARCH p IN (VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 10) SCORE AS s RETURN p.id AS id",
      { library, vector },
    ),
  ).map((r) => String(r.id));
}

async function hybrid(conn: RelateConnection, library: string, text: string): Promise<string[]> {
  const vector = await embedText(text);
  const ft = text.replace(/["'\\:()^~*?{}[\]!+-]/g, " ").trim() || "photo";
  return rowsOf(
    conn.query(
      `MATCH (p:Photo) SEARCH p IN (COMBINE (
         VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 50 WEIGHT 0.75,
         FULLTEXT INDEX photo_text FOR $ft LIMIT 50 WEIGHT 0.25) USING WRRF LIMIT 10) SCORE AS s
       WHERE p.library = $library RETURN p.id AS id`,
      { library, vector, ft },
    ),
  ).map((r) => String(r.id));
}

async function graph(conn: RelateConnection, library: string, text: string): Promise<{ ids: string[]; cypher: string; error: string | null }> {
  const question =
    `Find the photos in my library matching this request: "${text}". ` +
    "Use people, places, dates, events and trips from the graph where the request mentions them, and the image vector for what the photos look like. " +
    "Return one row per photo with a column named photo (the photo map), best matches first, at most 50 rows.";
  const r = await ask(conn, question, library);
  const err = r.attempts.length && r.attempts[r.attempts.length - 1].error;
  return { ids: photoIdsFromRows(r.rows), cypher: r.cypher, error: err || null };
}

const SYSTEMS = ["vector", "hybrid", "graph"] as const;
type System = (typeof SYSTEMS)[number];

async function main() {
  const db = openStore(STORE, { readOnly: true });
  const conn = db.connect();
  const spend0 = spentSoFar();
  const results: any[] = [];
  for (const album of ALBUMS) {
    const qpath = join("data", "photobench", album, "validation.json");
    if (!existsSync(qpath)) continue;
    const qs = sample(JSON.parse(readFileSync(qpath, "utf8")) as Q[], PER_ALBUM, SEED);
    const files = fileIndex(conn, album);
    for (const q of qs) {
      const gt = new Set(q.ground_truth);
      const row: any = { album, query: q.query_en, source: q.Source, gt: q.ground_truth.length };
      for (const sys of SYSTEMS) {
        try {
          if (sys === "graph") {
            const g = await graph(conn, album, q.query_en);
            row.graph = { ...score(g.ids, gt, files), cypher: g.cypher, error: g.error };
          } else {
            const ids = sys === "vector" ? await vectorOnly(conn, album, q.query_en) : await hybrid(conn, album, q.query_en);
            row[sys] = score(ids, gt, files);
          }
        } catch (e) {
          row[sys] = { hit10: 0, recall10: 0, precision: 0, recall: 0, f1: 0, returned: 0, error: (e as Error).message.slice(0, 200) };
        }
      }
      results.push(row);
      console.log(
        `${album} [${q.Source.padEnd(3)}] ${q.query_en.slice(0, 48).padEnd(48)} ` +
          SYSTEMS.map((s) => `${s}: hit ${row[s].hit10} R@10 ${row[s].recall10.toFixed(2)} F1 ${row[s].f1.toFixed(2)}`).join(" | "),
      );
    }
  }

  const agg = (rows: any[], sys: System) => {
    const n = rows.length || 1;
    const m = (k: keyof Score) => rows.reduce((s, r) => s + (r[sys][k] ?? 0), 0) / n;
    return { n: rows.length, hit10: m("hit10"), recall10: m("recall10"), precision: m("precision"), recall: m("recall"), f1: m("f1") };
  };
  const bucket = (r: any) => (r.source.includes("F") ? "F (people)" : r.source.includes("M") ? "M (time/place)" : "V (visual only)");
  const groups = ["all", "V (visual only)", "M (time/place)", "F (people)"];
  const summary: Record<string, Record<System, ReturnType<typeof agg>>> = {};
  for (const g of groups) {
    const rows = g === "all" ? results : results.filter((r) => bucket(r) === g);
    summary[g] = Object.fromEntries(SYSTEMS.map((s) => [s, agg(rows, s)])) as any;
  }
  const spend = spentSoFar() - spend0;
  mkdirSync("eval", { recursive: true });
  writeFileSync("eval/results.json", JSON.stringify({ date: new Date().toISOString(), store: STORE, perAlbum: PER_ALBUM, seed: SEED, spendUsd: spend, summary, results }, null, 2));

  const pct = (x: number) => `${Math.round(x * 100)}%`;
  let md = `# Eval: vector search vs. hybrid vs. graph\n\n`;
  md += `PhotoBench validation queries with ground truth, ${PER_ALBUM} per album (seed ${SEED}, stratified by query type), ${results.length} total. `;
  md += `Run on ${new Date().toISOString().slice(0, 10)} against \`${STORE}\`. Model spend for this run: $${spend.toFixed(3)}.\n\n`;
  md += `| Query type | n | System | hit@10 | recall@10 | precision | recall | F1 |\n|---|---|---|---|---|---|---|---|\n`;
  for (const g of groups)
    for (const s of SYSTEMS) {
      const a = summary[g][s];
      md += `| ${g} | ${a.n} | ${s} | ${pct(a.hit10)} | ${pct(a.recall10)} | ${pct(a.precision)} | ${pct(a.recall)} | ${pct(a.f1)} |\n`;
    }
  md += `\nSystems: **vector** = image-embedding search only (top 10); **hybrid** = Relate \`SEARCH … COMBINE\` of the vector index and the full-text index (top 10); **graph** = an LLM writes one Cypher query over people, places, time, events, trips, devices and the vector index (up to 50 photos).\n\n`;
  md += `Precision and F1 favour systems that return small exact sets; the two search baselines always return 10, so read recall@10 and hit@10 as the like-for-like columns.\n\n## Per question\n\n| album | type | query | gt | vector R@10 | hybrid R@10 | graph R@10 | graph F1 |\n|---|---|---|---|---|---|---|---|\n`;
  for (const r of results)
    md += `| ${r.album} | ${r.source} | ${r.query.replace(/\|/g, "/")} | ${r.gt} | ${r.vector.recall10.toFixed(2)} | ${r.hybrid.recall10.toFixed(2)} | ${r.graph.recall10.toFixed(2)} | ${r.graph.f1.toFixed(2)}${r.graph.error ? " ⚠" : ""} |\n`;
  writeFileSync("eval/REPORT.md", md);
  console.log("\n" + md.split("## Per question")[0]);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
