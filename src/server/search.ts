/**
 * Search-as-you-type.
 *
 *   instant: entity matches (people, pets, places, trips, events, categories) from the `name_text`
 *            full-text index, plus photos by vector search when a vector is available without a network
 *            call (a known Tag, whose embedding lives on the Tag node; a query composed from known tags;
 *            or text embedded before); otherwise full-text results as a placeholder.
 *   full:    the same, embedding the text with the API if needed (a single ~0.5-1.5 s call).
 *
 * The UI fires `instant` on every keystroke and `full` when typing pauses.
 */
import { embedText } from "../ingest/pipeline.js";
import { rowsOf, type RelateConnection } from "../graph/relate.js";
import { OfflineError } from "../llm/openrouter.js";
import { candidateKeys, composeQueryVector } from "./compose.js";

/**
 * The stored vectors for the words and phrases a query could be composed from. A few indexed lookups (a few ms),
 * remembered per word, instead of loading the whole vocabulary: that took 2.4 s here and about 12 s on the half-CPU
 * container, which blocked the server for that long right after a cold start.
 */
const tagVectors = new Map<string, number[] | null>();
function vocabularyFor(conn: RelateConnection, text: string): Record<string, number[]> {
  const keys = candidateKeys(text);
  const missing = keys.filter((k) => !tagVectors.has(k));
  if (missing.length) {
    const found = new Map<string, number[]>();
    for (const r of rowsOf(conn.query("MATCH (t:Tag) WHERE t.id IN $ids AND t.embedding IS NOT NULL RETURN t.id AS id, t.embedding AS e", { ids: missing }))) found.set(String(r.id), r.e as number[]);
    for (const k of missing) tagVectors.set(k, found.get(k) ?? null);
  }
  const out: Record<string, number[]> = {};
  for (const k of keys) {
    const v = tagVectors.get(k);
    if (v) out[k] = v;
  }
  return out;
}

/** The whole tag vocabulary (for evaluations; the server uses vocabularyFor). */
let vocab: Record<string, number[]> | null = null;
export function vocabulary(conn: RelateConnection): Record<string, number[]> {
  if (!vocab) {
    vocab = {};
    for (const r of rowsOf(conn.query("MATCH (t:Tag) WHERE t.embedding IS NOT NULL RETURN t.id AS id, t.embedding AS e"))) vocab[String(r.id)] = r.e as number[];
  }
  return vocab;
}

const memo = new Map<string, number[]>();
function remember(text: string, v: number[]) {
  memo.set(text, v);
  if (memo.size > 500) memo.delete(memo.keys().next().value as string);
}

const LUCENE_SPECIAL = /[+\-!(){}[\]^"~*?:\\/&|]/g;

/**
 * "red bicy" -> "red^2 bicy^2 bicy*": Relate's full-text syntax has no grouping, so terms are OR-ed
 * and relevance ranks photos matching more (and exact) terms first; the last word may be a prefix.
 */
export function luceneQuery(text: string, fuzzy = false): string | null {
  const toks = text
    .toLowerCase()
    .replace(LUCENE_SPECIAL, " ")
    .split(/\s+/)
    .filter((t) => t && !["and", "or", "not", "the", "a", "of", "with", "in", "at"].includes(t));
  if (!toks.length) return null;
  const out: string[] = [];
  toks.forEach((t, i) => {
    out.push(`${t}^2`);
    if (i === toks.length - 1 && t.length >= 2) out.push(`${t}*`);
    if (fuzzy && t.length >= 4) out.push(`${t}~1`);
  });
  return out.join(" ");
}

const PHOTO = "{id: p.id, thumb: p.thumb, caption: p.caption, takenAt: p.takenAt}";

export interface SearchResult {
  text: string;
  semantic: boolean;
  vectorSource: "tag" | "composed" | "memory" | "api" | null;
  entities: { kind: string; id: string; name: string; sub: string | null; thumb: string | null; photos: number | null }[];
  photos: { id: string; thumb: string; caption: string | null; takenAt: string | null; score: number }[];
  elapsedMs: number;
  /** why semantic search wasn't used, when it was wanted and couldn't be had */
  degraded: "no-key" | "unavailable" | null;
}

export async function search(conn: RelateConnection, library: string, text: string, mode: "instant" | "full"): Promise<SearchResult> {
  const t0 = performance.now();
  const norm = text.trim().toLowerCase().replace(/\s+/g, " ");
  const empty: SearchResult = { text, semantic: false, vectorSource: null, entities: [], photos: [], elapsedMs: 0, degraded: null };
  if (!norm) return empty;

  // 1. a vector for the text, cheapest source first
  let vector: number[] | null = memo.get(norm) ?? null;
  let vectorSource: SearchResult["vectorSource"] = vector ? "memory" : null;
  let degraded: SearchResult["degraded"] = null;
  if (!vector) {
    const row = rowsOf(conn.query("MATCH (t:Tag {id: $id}) WHERE t.embedding IS NOT NULL RETURN t.embedding AS e", { id: norm }))[0];
    if (row?.e) {
      vector = row.e as number[];
      vectorSource = "tag";
      remember(norm, vector);
    }
  }
  if (!vector) {
    // every word is a known tag: sum their stored vectors, no API call (see eval/composed-vectors.ts)
    const c = composeQueryVector(norm, vocabularyFor(conn, norm));
    if (c) {
      vector = c.vector;
      vectorSource = "composed";
      remember(norm, vector);
    }
  }
  if (!vector && mode === "full") {
    try {
      vector = await embedText(norm, { attempts: 1, timeoutMs: 6000 });
      vectorSource = "api";
      remember(norm, vector);
    } catch (e) {
      // no key, no network, a slow or failing API, budget used up: keyword search still works
      degraded = e instanceof OfflineError ? "no-key" : "unavailable";
    }
  }

  // 2. entities by name (people, pets, places, trips, events, categories)
  const nameQ = luceneQuery(norm, true);
  const entities = nameQ
    ? rowsOf(
        conn.query(
          `CALL db.index.fulltext.queryNodes('name_text', $q, {limit: 40}) YIELD node, score
           WITH node, score, labels(node)[0] AS kind
           WHERE node.library = $library
              OR (kind IN ['City', 'District'] AND EXISTS { (node)<-[:IN*1..2]-(:Place {library: $library}) })
              OR (kind = 'Category' AND EXISTS { (node)<-[:IN_CATEGORY]-(:Photo {library: $library}) })
           WITH node, kind, score ORDER BY score DESC LIMIT 12
           RETURN kind, node.id AS id, node.name AS name,
             CASE kind WHEN 'Person' THEN node.relation WHEN 'Pet' THEN node.species WHEN 'Trip' THEN toString(date(node.start))
                       WHEN 'Event' THEN toString(node.date) WHEN 'Place' THEN node.kind ELSE toLower(kind) END AS sub,
             CASE kind WHEN 'Person' THEN null
                       WHEN 'Pet' THEN [(node)<-[:DEPICTS]-(p:Photo) | p.thumb][0]
                       WHEN 'Trip' THEN [(node)<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo) | p.thumb][0]
                       WHEN 'Event' THEN [(node)<-[:PART_OF]-(p:Photo) | p.thumb][0]
                       WHEN 'Place' THEN [(node)<-[:TAKEN_AT]-(p:Photo) | p.thumb][0]
                       WHEN 'Category' THEN [(node)<-[:IN_CATEGORY]-(p:Photo {library: $library}) | p.thumb][0]
                       ELSE [(node)<-[:IN*1..2]-(:Place)<-[:TAKEN_AT]-(p:Photo {library: $library}) | p.thumb][0] END AS thumb,
             CASE kind WHEN 'Person' THEN node.photoCount WHEN 'Pet' THEN node.photoCount WHEN 'Event' THEN node.photoCount
                       WHEN 'Place' THEN node.photoCount ELSE null END AS photos`,
          { q: nameQ, library },
        ),
      )
    : [];

  // 3. photos: vector search when we have a vector (9 ms), else full-text as a placeholder (60 ms).
  // Measured on all PhotoBench validation queries (eval/SEARCH-MODES.md): vector-only matched hybrid
  // COMBINE's accuracy (77% vs 76% hit@10) at a seventh of the Relate time, so the bar doesn't fuse.
  const textQ = luceneQuery(norm) ?? norm;
  const photos = vector
    ? rowsOf(
        conn.query(
          `MATCH (p:Photo)
           SEARCH p IN (VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 120) SCORE AS score
           RETURN ${PHOTO} AS photo, score ORDER BY score DESC`,
          { vector, library },
        ),
      )
    : rowsOf(
        conn.query(
          `MATCH (p:Photo) SEARCH p IN (FULLTEXT INDEX photo_text FOR $q LIMIT 120) SCORE AS score
           WHERE p.library = $library
           RETURN ${PHOTO} AS photo, score ORDER BY score DESC`,
          { q: textQ, library },
        ),
      );

  // 4. when the best entity is a who/where (e.g. "mom" -> Zhang Xiaoli), lead with its photos
  let entityPhotos: Record<string, unknown>[] = [];
  const top = entities[0] as { kind: string; id: string } | undefined;
  if (top && ["Person", "Pet", "City", "District", "Trip", "Place"].includes(top.kind)) {
    const pattern: Record<string, string> = {
      Person: "(:Person {id: $id})<-[:DEPICTS]-(p:Photo)",
      Pet: "(:Pet {id: $id})<-[:DEPICTS]-(p:Photo)",
      Trip: "(:Trip {id: $id})<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo)",
      Place: "(:Place {id: $id})<-[:TAKEN_AT]-(p:Photo)",
      City: "(:City {id: $id})<-[:IN*1..2]-(:Place)<-[:TAKEN_AT]-(p:Photo {library: $library})",
      District: "(:District {id: $id})<-[:IN]-(:Place)<-[:TAKEN_AT]-(p:Photo {library: $library})",
    };
    entityPhotos = rowsOf(
      conn.query(`MATCH ${pattern[top.kind]} WITH DISTINCT p ORDER BY p.ts DESC LIMIT 60 RETURN ${PHOTO} AS photo, 1.0 AS score`, { id: top.id, library }),
    );
  }
  const seen = new Set<string>();
  const merged = [...entityPhotos, ...photos]
    .map((r) => ({ ...(r.photo as any), score: r.score as number }))
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));

  return {
    text,
    semantic: !!vector,
    vectorSource,
    entities: entities as SearchResult["entities"],
    photos: merged,
    elapsedMs: performance.now() - t0,
    degraded,
  };
}
