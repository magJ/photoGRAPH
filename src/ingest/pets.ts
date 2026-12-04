/**
 * Pets: tell individual animals apart so "People & Pets" can list them.
 *  1. describe: for photos whose vision output mentions a pet-type animal, one cheap vision call
 *     describes each animal's species, colours and markings (stored on the record as `pets`).
 *  2. group: one text call per library clusters those descriptions into individual animals
 *     (a pet must recur in several photos; zoo animals and strays drop out).
 * Both steps are cached like every model call.
 */
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { chat, imageDataUrl, parseJsonReply } from "../llm/openrouter.js";
import { dataRoot, loadRecords, pool, recordDir, type PhotoRecord } from "./pipeline.js";

export const PET_MODEL = process.env.PHOTOGRAPH_PET_MODEL ?? "google/gemini-3.5-flash-lite";
export const PET_SPECIES = /\b(cat|kitten|dog|puppy|rabbit|bunny|hamster|guinea pig|ferret|parrot|budgie|tortoise|chinchilla)s?\b/i;

export interface PetSighting {
  species: string;
  colors: string;
  markings: string;
  breed: string | null;
  setting: "home" | "zoo or farm" | "street" | "other";
}

export interface PetGroup {
  key: string;
  name: string;
  species: string;
  description: string;
  photos: string[];
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["pets"],
  properties: {
    pets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["species", "colors", "markings", "breed", "setting"],
        properties: {
          species: { type: "string" },
          colors: { type: "string", description: "coat colours, e.g. 'orange and white'" },
          markings: { type: "string", description: "distinguishing marks: patches, stripes, eye colour, collar, size" },
          breed: { type: ["string", "null"] },
          setting: { type: "string", enum: ["home", "zoo or farm", "street", "other"] },
        },
      },
    },
  },
} as const;

export function isPetCandidate(r: PhotoRecord): boolean {
  return !!r.vision?.animals?.some((a) => PET_SPECIES.test(a));
}

export async function describePets(library: string, log = (m: string) => console.log(m)): Promise<void> {
  const root = dataRoot();
  const recs = loadRecords(library, root).filter((r) => isPetCandidate(r) && !r.pets && r.derived);
  log(`[${library}] pets: describing ${recs.length} photos`);
  let n = 0;
  await pool(recs, 6, async (r) => {
    try {
      const url = imageDataUrl(readFileSync(join(root, r.derived!.model)));
      const { text } = await chat(
        {
          model: PET_MODEL,
          temperature: 0,
          max_tokens: 600,
          messages: [
            {
              role: "user",
              content: [
                { type: "image_url", image_url: { url } },
                { type: "text", text: "Describe each animal in this photo so the same individual can be recognised in other photos. Be specific about colours and markings." },
              ],
            },
          ],
          response_format: { type: "json_schema", json_schema: { name: "pets", strict: true, schema: SCHEMA } },
        },
        { purpose: `pets:${library}` },
      );
      r.pets = parseJsonReply<{ pets: PetSighting[] }>(text).pets;
      writeFileSync(join(recordDir(library, root), `${r.id}.json`), JSON.stringify(r));
    } catch (e) {
      log(`  pets failed ${r.file}: ${(e as Error).message.slice(0, 120)}`);
    }
    if (++n % 50 === 0) log(`  pets ${n}/${recs.length}`);
  });
}

/** Cluster sightings into individual pets with one text call (cached). */
export async function groupPets(records: PhotoRecord[], allowNetwork = true): Promise<PetGroup[]> {
  const lines: string[] = [];
  const idx: { photo: string }[] = [];
  for (const r of records)
    for (const p of r.pets ?? []) {
      if (p.setting === "zoo or farm") continue;
      if (!PET_SPECIES.test(p.species)) continue;
      idx.push({ photo: r.id });
      lines.push(`${idx.length - 1}: ${p.species}; ${p.colors}; ${p.markings}${p.breed ? `; ${p.breed}` : ""} [${r.exif?.localTime?.slice(0, 7) ?? "?"}]`);
    }
  if (lines.length < 3 || !allowNetwork) return [];
  const prompt =
    "These are descriptions of animals seen in one person's photo library (one line per sighting, with the month). " +
    "Group the sightings that are the same individual pet. Only keep pets seen in at least 3 sightings. " +
    "Give each a short friendly label from its look (e.g. 'Orange tabby', 'White Persian', 'Black cat with red collar'), never a human name. " +
    'Reply as JSON {"pets": [{"label": string, "species": string, "description": string, "sightings": [line numbers]}]}.\n\n' +
    lines.join("\n");
  try {
    const { text } = await chat(
      { model: "google/gemini-3.8-flash", temperature: 0, max_tokens: 8000, reasoning: { effort: "low" }, messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" } },
      { purpose: "pets:group" },
    );
    const j = parseJsonReply<{ pets: { label: string; species: string; description: string; sightings: number[] }[] }>(text);
    return (j.pets ?? [])
      .map((g, i) => ({
        key: `pet${i + 1}`,
        name: g.label,
        species: g.species,
        description: g.description,
        photos: [...new Set(g.sightings.filter((s) => idx[s]).map((s) => idx[s].photo))],
      }))
      .filter((g) => g.photos.length >= 3);
  } catch (e) {
    console.warn(`pet grouping failed: ${(e as Error).message.slice(0, 120)}`);
    return [];
  }
}
