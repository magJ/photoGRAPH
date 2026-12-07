/**
 * Build a people seed file (data/seeds/<album>.json) from PhotoBench's face_info:
 * names/nicknames per face id, reference face crops (embedded locally), and the
 * labelled photo -> face ids map. Usage: tsx datasets/photobench-seeds.ts album1 [album2 ...]
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { detectFaces } from "../src/ingest/faces-onnx.js";
import type { Seeds, SeedPerson } from "../src/graph/people.js";

const DIMINUTIVE = /^(little|xiao|da|big|old|lao)\s/i;
const ROLE = /^(me|myself|mom|mum|mother|dad|daddy|father|wife|husband|boyfriend|girlfriend|nephew|niece|grandma|grandpa|son|daughter|brother|sister|aunt|uncle)$/i;

for (const album of process.argv.slice(2)) {
  const base = `data/photobench-meta/protected/protected/${album}/images/faceid`;
  const info = JSON.parse(readFileSync(join(base, "face_info_en.json"), "utf8")) as {
    face_id_to_nicknames: Record<string, string[]>;
    image_to_face_ids: Record<string, (string | number)[]>;
  };
  const refs = new Map<string, number[][]>();
  mkdirSync("data/tmp", { recursive: true });
  for (const f of readdirSync(join(base, "face_id_images"))) {
    const id = f.match(/faceid_(\d+)/)?.[1];
    if (!id) continue;
    const tmp = `data/tmp/${album}_ref_${id}.jpg`;
    await sharp(join(base, "face_id_images", f), { failOn: "none" }).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg().toFile(tmp);
    const faces = await detectFaces(tmp);
    if (faces.length) {
      const big = faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
      refs.set(id, [big.embedding]);
    }
  }
  const people: SeedPerson[] = Object.entries(info.face_id_to_nicknames).map(([id, nicks]) => {
    const isOwner = nicks.some((n) => /^(me|myself)$/i.test(n));
    const relation = nicks.find((n) => ROLE.test(n) && !/^(me|myself)$/i.test(n)) ?? null;
    const proper = nicks.filter((n) => !ROLE.test(n));
    // prefer a two-word full name, else the first non-role nickname
    const name = isOwner ? "Me" : (proper.find((n) => /\s/.test(n) && /^[A-Z]/.test(n) && !DIMINUTIVE.test(n)) ?? proper[0] ?? relation ?? `Person ${id}`);
    return {
      key: `${album}:${id}`,
      name,
      aliases: [...new Set(nicks.filter((n) => n !== name))],
      relation: relation ? relation.toLowerCase() : null,
      isOwner,
      refEmbeddings: refs.get(id) ?? [],
    };
  });
  const labeled: Record<string, string[]> = {};
  for (const [file, ids] of Object.entries(info.image_to_face_ids)) labeled[file] = ids.map((i) => `${album}:${i}`);
  const seeds: Seeds = { people, labeled };
  mkdirSync("data/seeds", { recursive: true });
  writeFileSync(`data/seeds/${album}.json`, JSON.stringify(seeds, null, 1));
  console.log(album, people.map((p) => `${p.name}${p.relation ? ` (${p.relation})` : ""}${p.refEmbeddings?.length ? "" : " [no ref]"}`).join(", "));
}
