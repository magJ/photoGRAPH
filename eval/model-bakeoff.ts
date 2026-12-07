/**
 * Model bake-off on a small PhotoBench sample.
 *   A) vision: N photos x vision models -> cost, latency, output saved for review
 *   B) embeddings: text->image retrieval on PhotoBench validation queries (recall@k, MRR)
 * Usage: tsx eval/model-bakeoff.ts [vision|embed|all]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deriveImages, photoId } from "../src/ingest/images.js";
import { describePhoto } from "../src/ingest/vision.js";
import { embed, imageDataUrl, spentSoFar } from "../src/llm/openrouter.js";

const ROOT = process.cwd();
const ALBUM = join(ROOT, "data/photobench/album1");
const DERIVED = join(ROOT, "data/derived");
const OUT = join(ROOT, "data/bakeoff");
mkdirSync(OUT, { recursive: true });

interface Q { query_en: string; ground_truth: string[]; Source: string }
const queries: Q[] = JSON.parse(readFileSync(join(ALBUM, "validation.json"), "utf8"));

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

async function prep(file: string) {
  const src = join(ALBUM, file);
  const id = photoId(src);
  return { file, id, ...(await deriveImages(src, id, DERIVED)) };
}

async function visionBakeoff() {
  const models = ["google/gemini-3.5-flash-lite", "google/gemini-3.8-flash", "google/gemini-4-hydrogen"];
  // pick GT images of diverse visual queries so we know roughly what's in them
  const picks = queries.filter((q) => q.Source.includes("V")).filter((_, i) => i % 6 === 0).map((q) => q.ground_truth[0]).slice(0, 8);
  const rows: unknown[] = [];
  for (const file of picks) {
    const p = await prep(file);
    for (const m of models) {
      const t0 = Date.now();
      try {
        const { result, usage, cached } = await describePhoto(p.model, m, "bakeoff:vision");
        rows.push({ file, model: m, ms: Date.now() - t0, cached, usage, result });
        console.log(`${file} ${m} ${Date.now() - t0}ms cost=$${usage.cost?.toFixed(5)} in=${usage.prompt_tokens} out=${usage.completion_tokens}`);
      } catch (e) {
        console.log(`${file} ${m} FAILED ${(e as Error).message.slice(0, 200)}`);
        rows.push({ file, model: m, error: (e as Error).message });
      }
    }
  }
  writeFileSync(join(OUT, "vision.json"), JSON.stringify(rows, null, 2));
  for (const m of models) {
    const r = rows.filter((x: any) => x.model === m && x.usage) as any[];
    const cost = r.reduce((s, x) => s + (x.usage.cost ?? 0), 0);
    const ms = r.reduce((s, x) => s + x.ms, 0);
    console.log(`${m}: n=${r.length} avg $${(cost / r.length).toFixed(5)}/photo, ~$${((cost / r.length) * 1000).toFixed(2)}/1000, avg ${(ms / r.length / 1000).toFixed(1)}s`);
  }
}

function cos(a: number[], b: number[]) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / Math.sqrt(na * nb);
}

async function embedBakeoff() {
  const models = (process.env.EMBED_MODELS ?? "google/gemini-embedding-2,cohere/embed-5-fast,mongodb/voyage-multimodal-3.5,nvidia/nemotron-3.5-embed-1b:free").split(",");
  const vq = queries.filter((q) => q.Source === "V" && q.ground_truth.length > 0 && q.ground_truth.length <= 12).slice(0, 25);
  const pool = new Set(vq.flatMap((q) => q.ground_truth));
  const all = JSON.parse(readFileSync(join(ROOT, "data/photobench-meta/protected/protected/album1/images/metadata/metadata.json"), "utf8"));
  const names = Object.keys(all);
  const r = rng(7);
  while (pool.size < 150) pool.add(names[Math.floor(r() * names.length)]);
  const files = [...pool];
  const prepped: Awaited<ReturnType<typeof prep>>[] = [];
  for (const f of files) prepped.push(await prep(f));
  console.log(`pool ${files.length} images, ${vq.length} queries`);

  const summary: Record<string, unknown> = {};
  for (const m of models) {
    const t0 = Date.now();
    try {
      const imgVecs: number[][] = [];
      let cost = 0;
      for (let i = 0; i < prepped.length; i += 8) {
        const batch = prepped.slice(i, i + 8).map((p) => ({ content: [{ type: "image_url" as const, image_url: { url: imageDataUrl(readFileSync(p.model)) } }] }));
        const res = await embed(m, batch, { purpose: "bakeoff:embed-image", dimensions: Number(process.env.EMBED_DIMS) || undefined });
        if (res.vectors.length !== batch.length) throw new Error(`expected ${batch.length} vectors, got ${res.vectors.length}`);
        imgVecs.push(...res.vectors);
        cost += res.usage.cost ?? 0;
      }
      const qres = await embed(m, vq.map((q) => q.query_en), { purpose: "bakeoff:embed-text", dimensions: Number(process.env.EMBED_DIMS) || undefined });
      cost += qres.usage.cost ?? 0;
      let r1 = 0, r5 = 0, r10 = 0, mrr = 0;
      vq.forEach((q, qi) => {
        const ranked = prepped.map((p, i) => ({ f: p.file, s: cos(qres.vectors[qi], imgVecs[i]) })).sort((a, b) => b.s - a.s);
        const firstHit = ranked.findIndex((x) => q.ground_truth.includes(x.f));
        if (firstHit === 0) r1++;
        if (firstHit >= 0 && firstHit < 5) r5++;
        if (firstHit >= 0 && firstHit < 10) r10++;
        if (firstHit >= 0) mrr += 1 / (firstHit + 1);
      });
      const n = vq.length;
      summary[m] = { dims: imgVecs[0].length, hit1: r1 / n, hit5: r5 / n, hit10: r10 / n, mrr: mrr / n, cost, per1000: (cost / (prepped.length + n)) * 1000, secs: (Date.now() - t0) / 1000 };
      console.log(m, JSON.stringify(summary[m]));
    } catch (e) {
      summary[m] = { error: (e as Error).message.slice(0, 300) };
      console.log(m, "FAILED", (e as Error).message.slice(0, 300));
    }
  }
  writeFileSync(join(OUT, "embed.json"), JSON.stringify(summary, null, 2));
}

const mode = process.argv[2] ?? "all";
if (mode === "vision" || mode === "all") await visionBakeoff();
if (mode === "embed" || mode === "all") await embedBakeoff();
console.log(`ledger total: $${spentSoFar().toFixed(4)}`);
