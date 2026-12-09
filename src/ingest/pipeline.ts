/**
 * Ingest pipeline. Each photo gets a JSON record under data/ingest/<library>/<id>.json
 * that accumulates stage outputs (exif, derive, vision, embed, faces). Stages are
 * idempotent and resumable: a stage is skipped when its output is already present.
 * The graph build (src/graph/build.ts) reads these records and writes the .rl store.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { deriveImages, imageSize, photoId } from "./images.js";
import { fileName, listImages, loadSidecar, readExif, type ExifInfo, type SidecarMeta } from "./scan.js";
import { describePhoto, DEFAULT_VISION_MODEL, type VisionResult } from "./vision.js";
import { embed, imageDataUrl, BudgetExceededError } from "../llm/openrouter.js";
import type { FaceDetection } from "./faces.js";

export const EMBED_MODEL = process.env.PHOTOGRAPH_EMBED_MODEL ?? "google/gemini-embedding-2";
export const EMBED_DIMS = Number(process.env.PHOTOGRAPH_EMBED_DIMS ?? 768);

export interface PhotoRecord {
  id: string;
  library: string;
  file: string;
  relPath: string;
  srcPath: string;
  /** Other file names with byte-identical content (PhotoBench has "IMG_1 2.JPG" copies). */
  duplicates?: string[];
  exif?: ExifInfo;
  sidecar?: SidecarMeta;
  width?: number;
  height?: number;
  derived?: { thumb: string; preview: string; model: string };
  vision?: VisionResult;
  visionModel?: string;
  embedding?: number[];
  embedModel?: string;
  faces?: FaceDetection[];
  facesModel?: string;
  pets?: import("./pets.js").PetSighting[];
}

export interface IngestOptions {
  library: string;
  dir: string;
  sidecar?: string;
  dataRoot?: string;
  limit?: number;
  stages?: string[];
  concurrency?: number;
  log?: (msg: string) => void;
}

export function dataRoot(opts?: { dataRoot?: string }): string {
  return opts?.dataRoot ?? process.env.PHOTOGRAPH_DATA ?? join(process.cwd(), "data");
}

/** Friendly names for libraries (data/libraries.json: {"album1": "Friends & campus"}); the id is the fallback. */
export function libraryLabels(root = dataRoot()): Record<string, string> {
  const f = join(root, "libraries.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}

export function setLibraryLabel(library: string, label: string, root = dataRoot()): void {
  const labels = libraryLabels(root);
  if (labels[library] === label) return;
  labels[library] = label;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "libraries.json"), JSON.stringify(labels, null, 2) + "\n");
}

/**
 * Photos deleted in the app are logged here (one JSON object per line), outside the store and the ingest records.
 * Ingest and build skip anything listed, so a full re-ingest from the source folders can't bring them back.
 */
export function deletedLogPath(root = dataRoot()): string {
  return join(root, "deleted.jsonl");
}

export function deletedIds(root = dataRoot()): Set<string> {
  const f = deletedLogPath(root);
  if (!existsSync(f)) return new Set();
  return new Set(
    readFileSync(f, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { id: string }).id),
  );
}

export function logDeletion(entry: Record<string, unknown> & { id: string }, root = dataRoot()): void {
  mkdirSync(root, { recursive: true });
  appendFileSync(deletedLogPath(root), JSON.stringify({ ...entry, deletedAt: new Date().toISOString() }) + "\n");
}

/**
 * Libraries that are ingested but left out of the store (data/disabled-libraries.json: ["album2", ...]).
 * Their data stays on disk; `npm run libraries -- enable <id>` and a rebuild brings them back.
 */
export function disabledLibraries(root = dataRoot()): string[] {
  const f = join(root, "disabled-libraries.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as string[]) : [];
}

export function setLibraryEnabled(library: string, enabled: boolean, root = dataRoot()): void {
  const off = new Set(disabledLibraries(root));
  if (enabled) off.delete(library);
  else off.add(library);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "disabled-libraries.json"), JSON.stringify([...off].sort(), null, 2) + "\n");
}

/** Library ids with ingest records, minus the disabled ones. */
export function enabledLibraries(root = dataRoot()): string[] {
  const dir = join(root, "ingest");
  const off = new Set(disabledLibraries(root));
  return existsSync(dir) ? readdirSync(dir).sort().filter((l) => !off.has(l)) : [];
}

export function recordDir(library: string, root = dataRoot()): string {
  return join(root, "ingest", library);
}

export function loadRecords(library: string, root = dataRoot()): PhotoRecord[] {
  const dir = recordDir(library, root);
  if (!existsSync(dir)) return [];
  const deleted = deletedIds(root);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !deleted.has(f.slice(0, -".json".length)))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as PhotoRecord);
}

function save(rec: PhotoRecord, root: string) {
  const dir = recordDir(rec.library, root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${rec.id}.json`), JSON.stringify(rec));
}

/** Run fn over items with bounded concurrency. */
export async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

export async function ingest(opts: IngestOptions): Promise<PhotoRecord[]> {
  const root = dataRoot(opts);
  const log = opts.log ?? ((m: string) => console.log(m));
  const stages = new Set(opts.stages ?? ["exif", "derive", "vision", "embed"]);
  const sidecar = loadSidecar(opts.sidecar);
  let files = listImages(opts.dir);
  if (opts.limit) files = files.slice(0, opts.limit);
  const existing = new Map(loadRecords(opts.library, root).map((r) => [r.id, r]));
  const derivedRoot = join(root, "derived");
  log(`[${opts.library}] ${files.length} images, stages: ${[...stages].join(",")}`);

  // 1. exif + derive (CPU bound)
  const records: PhotoRecord[] = [];
  const seen = new Map<string, PhotoRecord>();
  let done = 0;
  // de-duplicate identical files first (sequential, cheap): keep the shortest name
  const byId = new Map<string, string[]>();
  for (const src of files) {
    const id = photoId(src);
    byId.set(id, [...(byId.get(id) ?? []), src]);
  }
  const deleted = deletedIds(root);
  const skipped = [...byId.keys()].filter((id) => deleted.has(id)).length;
  if (skipped) log(`[${opts.library}] skipping ${skipped} photos you deleted earlier (${deletedLogPath(root)})`);
  const unique = [...byId].filter(([id]) => !deleted.has(id)).map(([, srcs]) => srcs.sort((a, b) => a.length - b.length || a.localeCompare(b)));
  await pool(unique, opts.concurrency ?? 4, async (srcs) => {
    const src = srcs[0];
    const id = photoId(src);
    const rec: PhotoRecord = existing.get(id) ?? {
      id,
      library: opts.library,
      file: fileName(src),
      relPath: relative(opts.dir, src),
      srcPath: relative(process.cwd(), src),
    };
    rec.sidecar = sidecar.get(rec.file) ?? rec.sidecar;
    let dirty = !existing.has(id);
    const dups = srcs.slice(1).map(fileName);
    if (dups.length && JSON.stringify(dups) !== JSON.stringify(rec.duplicates ?? [])) {
      rec.duplicates = dups;
      dirty = true;
    }
    if (stages.has("exif") && !rec.exif) {
      rec.exif = await readExif(src);
      dirty = true;
    }
    if (stages.has("derive") && (!rec.derived || !existsSync(rec.derived.thumb))) {
      const d = await deriveImages(src, id, derivedRoot);
      rec.derived = { thumb: relative(root, d.thumb), preview: relative(root, d.preview), model: relative(root, d.model) };
      const sz = await imageSize(d.preview);
      rec.width = sz.width;
      rec.height = sz.height;
      dirty = true;
    }
    if (dirty) save(rec, root);
    records.push(rec);
    seen.set(id, rec);
    if (++done % 100 === 0) log(`  exif/derive ${done}/${unique.length}`);
  });

  // 2. vision (network bound)
  if (stages.has("vision")) {
    const todo = records.filter((r) => !r.vision && r.derived);
    log(`  vision: ${todo.length} to do with ${DEFAULT_VISION_MODEL}`);
    let n = 0;
    let stop = false;
    await pool(todo, 8, async (rec) => {
      if (stop) return;
      try {
        const { result } = await describePhoto(join(root, rec.derived!.model), DEFAULT_VISION_MODEL, `vision:${rec.library}`);
        rec.vision = result;
        rec.visionModel = DEFAULT_VISION_MODEL;
        save(rec, root);
      } catch (e) {
        if (e instanceof BudgetExceededError) stop = true;
        log(`  vision failed ${rec.file}: ${(e as Error).message.slice(0, 160)}`);
      }
      if (++n % 50 === 0) log(`  vision ${n}/${todo.length}`);
    });
  }

  // 3. image embeddings (batched)
  if (stages.has("embed")) {
    const todo = records.filter((r) => (!r.embedding || r.embedModel !== EMBED_MODEL) && r.derived);
    log(`  embed: ${todo.length} to do with ${EMBED_MODEL} @${EMBED_DIMS}d`);
    const batches: PhotoRecord[][] = [];
    for (let i = 0; i < todo.length; i += 8) batches.push(todo.slice(i, i + 8));
    let n = 0;
    await pool(batches, 3, async (batch) => {
      try {
        const input = batch.map((r) => ({
          content: [{ type: "image_url" as const, image_url: { url: imageDataUrl(readFileSync(join(root, r.derived!.model))) } }],
        }));
        const res = await embed(EMBED_MODEL, input, { purpose: `embed:${batch[0].library}`, dimensions: EMBED_DIMS });
        batch.forEach((r, i) => {
          r.embedding = res.vectors[i].map((x) => Math.round(x * 1e6) / 1e6);
          r.embedModel = EMBED_MODEL;
          save(r, root);
        });
      } catch (e) {
        log(`  embed batch failed: ${(e as Error).message.slice(0, 160)}`);
      }
      n += batch.length;
      if (n % 200 < 8) log(`  embed ${n}/${todo.length}`);
    });
  }
  log(`[${opts.library}] done`);
  return records;
}

/**
 * Embed a free-text query into the same space as the photos. Batch callers (evals) get the default
 * retries; interactive callers pass `{ attempts: 1, timeoutMs: 6000 }` so a person never waits long.
 */
export async function embedText(text: string, opts: { attempts?: number; timeoutMs?: number } = {}): Promise<number[]> {
  const res = await embed(EMBED_MODEL, [text], { purpose: "embed:query", dimensions: EMBED_DIMS, ...opts });
  return res.vectors[0];
}
