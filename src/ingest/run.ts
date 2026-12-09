/**
 * `npm run ingest -- <folder>`: everything needed to add a folder of photos to the library.
 *
 *   1. read EXIF, make thumbnails/previews                      (local, free)
 *   2. describe each photo and embed it                         (OpenRouter, paid; estimate + confirm first)
 *   3. find and recognise faces                                 (local, free; downloads the models once)
 *   4. tell pets apart, embed new tag words                     (OpenRouter, a few cents)
 *   5. rebuild the Relate store from every library's records    (seconds)
 *
 * Every step is resumable and cached: re-running only does what's missing.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { buildStore } from "../graph/build.js";
import type { Seeds, SeedPerson } from "../graph/people.js";
import { spentSoFar } from "../llm/openrouter.js";
import { detectFacesForLibrary, referenceEmbedding } from "./faces-onnx.js";
import { dataRoot, disabledLibraries, ingest, libraryLabels, loadRecords, setLibraryEnabled, setLibraryLabel } from "./pipeline.js";
import { describePets } from "./pets.js";
import { embedNewTags } from "./tags.js";

export interface IngestRunOptions {
  dir: string;
  library?: string;
  label?: string;
  sidecar?: string;
  seeds?: string;
  limit?: number;
  /** don't ask before spending */
  yes?: boolean;
  /** no OpenRouter calls at all: EXIF, thumbnails and faces only */
  local?: boolean;
  /** skip the LLM extras (event titles, place translation, pet grouping) */
  noLlm?: boolean;
  /** name places with OpenStreetMap Nominatim (sends photo coordinates to openstreetmap.org) */
  osm?: boolean;
  /** skip rebuilding the store */
  noBuild?: boolean;
  store?: string;
}

/** Rough cost per photo with the default models, measured on 3,582 photos (docs/model-bakeoff.md). */
export const COST_PER_PHOTO = 0.0016;

/** Lower-case id from a name; keeps letters and digits in any script so non-Latin names stay distinct. */
export function slug(s: string): string {
  return s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "library";
}

function prettify(s: string): string {
  return s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

/**
 * A seeds file names the people you already know. Minimal form:
 *   { "people": [ { "name": "Anna", "relation": "wife", "images": ["faces/anna1.jpg"] },
 *                 { "name": "Me", "isOwner": true, "images": ["faces/me.jpg"] } ] }
 * `images` are photos of that person (paths relative to the seeds file); their faces are embedded here.
 * Files that already carry `refEmbeddings` (e.g. from datasets/photobench-seeds.ts) are used as they are.
 */
async function prepareSeeds(library: string, file: string, log: (m: string) => void): Promise<void> {
  const raw = JSON.parse(readFileSync(file, "utf8")) as { people: (Partial<SeedPerson> & { name: string; images?: string[] })[]; labeled?: Record<string, string[]> };
  const people: SeedPerson[] = [];
  for (const p of raw.people) {
    const refs = [...(p.refEmbeddings ?? [])];
    for (const img of p.images ?? []) {
      const e = await referenceEmbedding(resolve(dirname(file), img));
      if (e) refs.push(e);
      else log(`  no face found in ${img} (for ${p.name})`);
    }
    people.push({ key: p.key ?? `${library}:${slug(p.name)}`, name: p.name, aliases: p.aliases ?? [], relation: p.relation ?? null, isOwner: !!p.isOwner, refEmbeddings: refs });
  }
  const seeds: Seeds = { people, labeled: raw.labeled };
  const out = join(dataRoot(), "seeds", `${library}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(seeds, null, 1));
  log(`  ${people.length} known people (${people.filter((p) => p.refEmbeddings?.length).length} with reference faces)`);
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return a === "y" || a === "yes";
}

export async function ingestFolder(opts: IngestRunOptions, log: (m: string) => void = console.log): Promise<void> {
  const dir = resolve(opts.dir);
  if (!existsSync(dir)) throw new Error(`no such folder: ${dir}`);
  const library = slug(opts.library ?? basename(dir));
  // keep a label set earlier unless --label says otherwise
  if (opts.label || !libraryLabels()[library]) setLibraryLabel(library, opts.label ?? prettify(basename(dir)));
  if (disabledLibraries().includes(library)) {
    setLibraryEnabled(library, true);
    log(`"${library}" was disabled; it is enabled again.`);
  }
  const step = (n: number, msg: string) => log(`\n[${n}/5] ${msg}`);

  step(1, `Reading photos in ${dir} (library "${library}")`);
  const records = await ingest({ library, dir, sidecar: opts.sidecar, limit: opts.limit, stages: ["exif", "derive"], log });
  if (!records.length) throw new Error("no photos found (looking for jpg, jpeg, png, heic, webp, tif)");
  const withGps = records.filter((r) => r.exif?.lat != null || r.sidecar?.latitude != null).length;
  const withTime = records.filter((r) => r.exif?.localTime || r.sidecar?.time).length;
  log(`  ${records.length} photos; ${withTime} with a date, ${withGps} with GPS`);
  const overlap = overlapWithOtherLibraries(library, records.map((r) => r.id));
  for (const [lib, n] of overlap) log(`  note: ${n} of these photos are already in library "${lib}"; the store keeps each photo once, in the library that sorts first.`);

  if (opts.seeds) await prepareSeeds(library, resolve(opts.seeds), log);

  const missing = records.filter((r) => !r.vision || !r.embedding).length;
  if (!opts.local && missing) {
    const est = missing * COST_PER_PHOTO;
    log(`\nDescribing and embedding ${missing} photos with OpenRouter costs about $${est.toFixed(2)} (about $${(COST_PER_PHOTO * 1000).toFixed(2)} per 1,000; cached photos are free).`);
    if (!opts.yes && !(await confirm("Continue?"))) {
      log(process.stdin.isTTY ? "Stopped. Nothing was spent." : "Not a terminal: re-run with --yes to confirm the spend, or --local to skip the paid steps.");
      return;
    }
  }

  step(2, opts.local ? "Skipping descriptions and embeddings (--local)" : "Describing and embedding photos");
  if (!opts.local) await ingest({ library, dir, sidecar: opts.sidecar, limit: opts.limit, stages: ["vision", "embed"], log });

  step(3, "Finding faces (runs on this machine)");
  await detectFacesForLibrary(library, log);

  step(4, opts.local ? "Skipping pets and tag vectors (--local)" : "Telling pets apart and embedding tag words");
  if (!opts.local) {
    // extras: a failure here (budget reached, network down) must not stop the store from being rebuilt
    const extra = async (what: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        log(`  ${what} skipped: ${(e as Error).message.split("\n")[0]}`);
      }
    };
    if (!opts.noLlm) await extra("pet descriptions", () => describePets(library, log));
    await extra("tag vectors (search still works, just needs an API call for new words)", () => embedNewTags(listLibraries(), log));
  }

  if (opts.noBuild) {
    log("\nSkipped the store rebuild (--no-build). Run `npm run build-graph` when ready.");
  } else {
    step(5, "Building the Relate store");
    if (opts.osm) process.env.PHOTOGRAPH_OSM = "1";
    try {
      await buildStore({ store: opts.store, nameWithLlm: !opts.local && !opts.noLlm, log });
    } catch (e) {
      throw new Error(
        `Your photos are ingested, but the store couldn't be rebuilt: ${(e as Error).message}\n` +
          `If \`npm start\` is running, stop it (Relate allows one writer), then run \`npm run build-graph\`.`,
      );
    }
  }
  if (!opts.local) log(`\nOpenRouter spend so far, all runs: $${spentSoFar().toFixed(2)} (ledger: data/cache/cost-ledger.jsonl)`);
  log(`\nDone. Start the app with \`npm start\`${opts.store ? ` (PHOTOGRAPH_STORE=${opts.store})` : ""}; "${library}" is in the Demo panel's Dataset tab.`);
}

/** For each other library, how many of these photo ids it already contains. */
function overlapWithOtherLibraries(library: string, ids: string[]): [string, number][] {
  const mine = new Set(ids);
  const out: [string, number][] = [];
  for (const other of listLibraries()) {
    if (other === library) continue;
    const n = loadRecords(other).filter((r) => mine.has(r.id)).length;
    if (n) out.push([other, n]);
  }
  return out;
}

function listLibraries(): string[] {
  const root = join(dataRoot(), "ingest");
  return existsSync(root) ? readdirSync(root) : [];
}
