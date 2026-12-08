/**
 * Turn detected faces into people.
 *
 * Inputs: per-photo face embeddings (SFace, L2-normalised) and an optional seed file
 * naming known people with reference images and/or labelled photos. Without seeds,
 * faces are clustered into anonymous "Person N" identities that can be renamed later.
 *
 * Steps: (1) prototypes from seed references + labelled faces, (2) nearest-prototype
 * assignment with a similarity threshold and margin, (3) one self-training round that
 * folds confident assignments back into the prototypes, (4) agglomerative clustering
 * of the leftovers into new anonymous people (clusters of >= MIN_CLUSTER faces).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
export interface SeedPerson {
  key: string;
  name: string;
  aliases: string[];
  relation?: string | null;
  isOwner?: boolean;
  refEmbeddings?: number[][];
}

export interface Seeds {
  people: SeedPerson[];
  /** photo file name -> seed person keys known to appear in it */
  labeled?: Record<string, string[]>;
}

export interface FaceRef {
  photoId: string;
  file: string;
  index: number;
  embedding: number[];
  box: [number, number, number, number];
  score: number;
}

export interface PersonOut {
  key: string;
  name: string;
  aliases: string[];
  relation: string | null;
  isOwner: boolean;
  anonymous: boolean;
}

export interface Assignment {
  face: FaceRef;
  personKey: string | null;
  similarity: number;
  source: "label" | "match" | "cluster" | "none";
}

export const MATCH_THRESHOLD = 0.4;
export const MATCH_MARGIN = 0.04;
export const CLUSTER_THRESHOLD = 0.48;
export const MIN_CLUSTER = 4;
export const MIN_FACE_SCORE = 0.8;
export const MIN_FACE_AREA = 0.0015; // fraction of the frame

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function normalise(v: number[]): number[] {
  const n = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / n);
}

export function meanVec(vs: number[][]): number[] {
  const out = new Array<number>(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i];
  return normalise(out);
}

export function usableFace(f: FaceRef): boolean {
  return f.score >= MIN_FACE_SCORE && f.box[2] * f.box[3] >= MIN_FACE_AREA;
}

/** Match labelled photos' faces to their seed people (greedy best-pair). */
function labelFaces(faces: FaceRef[], seeds: Seeds, protos: Map<string, number[]>): Map<FaceRef, string> {
  const out = new Map<FaceRef, string>();
  const byFile = new Map<string, FaceRef[]>();
  for (const f of faces) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  for (const [file, keys] of Object.entries(seeds.labeled ?? {})) {
    const fs = byFile.get(file) ?? [];
    const pairs: { f: FaceRef; k: string; s: number }[] = [];
    for (const f of fs) for (const k of keys) if (protos.has(k)) pairs.push({ f, k, s: dot(f.embedding, protos.get(k)!) });
    // a single tagged person in a single-face photo needs no prototype at all
    if (fs.length === 1 && keys.length === 1) {
      out.set(fs[0], keys[0]);
      continue;
    }
    pairs.sort((a, b) => b.s - a.s);
    const usedF = new Set<FaceRef>(), usedK = new Set<string>();
    for (const p of pairs) {
      if (usedF.has(p.f) || usedK.has(p.k) || p.s < 0.2) continue;
      out.set(p.f, p.k);
      usedF.add(p.f);
      usedK.add(p.k);
    }
  }
  return out;
}

function nearest(e: number[], protos: Map<string, number[]>): { key: string | null; s: number; second: number } {
  let key: string | null = null, s = -1, second = -1;
  for (const [k, p] of protos) {
    const v = dot(e, p);
    if (v > s) {
      second = s;
      s = v;
      key = k;
    } else if (v > second) second = v;
  }
  return { key, s, second };
}

/**
 * Two-pass leader clustering on cosine similarity: O(n * clusters), deterministic.
 * Pass 1 grows clusters greedily; pass 2 reassigns every vector to its best final
 * centroid (dropping it if none clears the threshold).
 */
export function agglomerate(vecs: number[][], threshold: number): number[][] {
  const sums: number[][] = [];
  const cents: number[][] = [];
  for (const v of vecs) {
    let best = -1, bi = -1;
    for (let c = 0; c < cents.length; c++) {
      const s = dot(v, cents[c]);
      if (s > best) {
        best = s;
        bi = c;
      }
    }
    if (bi >= 0 && best >= threshold) {
      for (let i = 0; i < v.length; i++) sums[bi][i] += v[i];
      cents[bi] = normalise(sums[bi]);
    } else {
      sums.push([...v]);
      cents.push(v);
    }
  }
  const members: number[][] = cents.map(() => []);
  vecs.forEach((v, idx) => {
    let best = -1, bi = -1;
    for (let c = 0; c < cents.length; c++) {
      const s = dot(v, cents[c]);
      if (s > best) {
        best = s;
        bi = c;
      }
    }
    if (bi >= 0 && best >= threshold) members[bi].push(idx);
  });
  return members.filter((m) => m.length > 0);
}

/**
 * Display names for a library's unnamed clusters (datasets/names/<library>.json: ["Name", ...], biggest cluster first).
 * Used for sample libraries whose people have no labels, so they get invented names that fit the place the photos were taken
 * instead of "Person 3". Real names are never guessed.
 */
export function pseudonymsFor(library: string, root = process.cwd()): string[] {
  const f = join(root, "datasets", "names", `${library}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as string[]) : [];
}

export function assignPeople(faces: FaceRef[], seeds: Seeds | null, pseudonyms: string[] = []): { people: PersonOut[]; assignments: Assignment[] } {
  const usable = faces.filter(usableFace);
  const people: PersonOut[] = (seeds?.people ?? []).map((p) => ({
    key: p.key,
    name: p.name,
    aliases: p.aliases,
    relation: p.relation ?? null,
    isOwner: !!p.isOwner,
    anonymous: false,
  }));
  const protos = new Map<string, number[]>();
  for (const p of seeds?.people ?? []) if (p.refEmbeddings?.length) protos.set(p.key, meanVec(p.refEmbeddings));

  const assignments = new Map<FaceRef, Assignment>();
  if (seeds) {
    const labeled = labelFaces(usable, seeds, protos);
    // rebuild prototypes from references + labelled faces
    const pool = new Map<string, number[][]>();
    for (const p of seeds.people) pool.set(p.key, [...(p.refEmbeddings ?? [])]);
    for (const [f, k] of labeled) {
      pool.get(k)?.push(f.embedding);
      assignments.set(f, { face: f, personKey: k, similarity: 1, source: "label" });
    }
    for (const [k, vs] of pool) if (vs.length) protos.set(k, meanVec(vs));

    // two passes: match, fold confident matches into prototypes, match again
    for (let pass = 0; pass < 2; pass++) {
      const confident = new Map<string, number[][]>();
      for (const f of usable) {
        if (assignments.get(f)?.source === "label") continue;
        const n = nearest(f.embedding, protos);
        if (n.key && n.s >= MATCH_THRESHOLD && n.s - n.second >= MATCH_MARGIN) {
          assignments.set(f, { face: f, personKey: n.key, similarity: n.s, source: "match" });
          if (n.s >= MATCH_THRESHOLD + 0.12) confident.set(n.key, [...(confident.get(n.key) ?? []), f.embedding]);
        } else assignments.delete(f);
      }
      if (pass === 0)
        for (const [k, vs] of confident) {
          const base = pool.get(k) ?? [];
          protos.set(k, meanVec([...base, ...base, ...vs])); // weight curated evidence double
        }
    }
    // a person appears at most once per photo: keep the best-scoring face per (photo, person)
    const best = new Map<string, Assignment>();
    for (const a of assignments.values()) {
      const k = `${a.face.photoId}|${a.personKey}`;
      const cur = best.get(k);
      if (!cur || a.similarity > cur.similarity) best.set(k, a);
    }
    for (const [f, a] of assignments) if (best.get(`${f.photoId}|${a.personKey}`) !== a) assignments.delete(f);
  }

  // cluster the rest into anonymous people
  const rest = usable.filter((f) => !assignments.has(f));
  const clusters = agglomerate(rest.map((f) => f.embedding), CLUSTER_THRESHOLD).filter((c) => {
    const photos = new Set(c.map((i) => rest[i].photoId));
    return photos.size >= MIN_CLUSTER;
  });
  clusters.sort((a, b) => b.length - a.length);
  clusters.forEach((c, n) => {
    const key = `anon${n + 1}`;
    const given = pseudonyms[n];
    people.push({ key, name: given ?? `Person ${n + 1}`, aliases: [], relation: null, isOwner: false, anonymous: !given });
    const centroid = meanVec(c.map((i) => rest[i].embedding));
    for (const i of c) assignments.set(rest[i], { face: rest[i], personKey: key, similarity: dot(rest[i].embedding, centroid), source: "cluster" });
  });

  const all: Assignment[] = faces.map((f) => assignments.get(f) ?? { face: f, personKey: null, similarity: 0, source: "none" });
  return { people, assignments: all };
}
