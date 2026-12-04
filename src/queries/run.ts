import { embedText } from "../ingest/pipeline.js";
import { plain, rowsOf, type RelateConnection } from "../graph/relate.js";
import { getQuery, type NamedQuery } from "./catalog.js";
import { OfflineError } from "../llm/openrouter.js";

export interface GraphNode {
  id: string;
  labels: string[];
  properties: Record<string, unknown>;
}
export interface GraphRel {
  id: string;
  type: string;
  start: string;
  end: string;
  properties: Record<string, unknown>;
}

export interface QueryRun {
  name: string;
  /** true when the vector part was skipped (no API key) */
  offline?: boolean;
  cypher: string;
  params: Record<string, unknown>;
  columns: string[];
  rows: Record<string, unknown>[];
  graph: { nodes: GraphNode[]; relationships: GraphRel[] };
  elapsedMs: number;
}

/** Sensible defaults for person/photo params so every query runs out of the box. */
export function suggestDefaults(conn: RelateConnection, library: string, q: NamedQuery): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const people = rowsOf(
    conn.query(
      `MATCH (p:Person {library: $library}) WHERE NOT p.isOwner AND NOT p.anonymous
       RETURN p.name AS name ORDER BY coalesce(p.photoCount, 0) DESC LIMIT 2`,
      { library },
    ),
  ).map((r) => r.name as string);
  let personIdx = 0;
  for (const p of q.params) {
    if (p.default !== undefined) out[p.name] = p.default;
    else if (p.type === "person") out[p.name] = people[personIdx++ % Math.max(1, people.length)] ?? null;
  }
  if (q.params.some((p) => p.type === "photo" && p.default === undefined)) {
    // a photo of a non-owner person, taken on a trip if possible
    const row = rowsOf(
      conn.query(
        `MATCH (ph:Photo {library: $library})-[:DEPICTS]->(x:Person) WHERE NOT x.isOwner
         OPTIONAL MATCH (ph)-[:PART_OF]->(:Event)-[:PART_OF]->(t:Trip)
         RETURN ph.id AS id ORDER BY t IS NULL, ph.ts LIMIT 1`,
        { library },
      ),
    )[0];
    for (const p of q.params) if (p.type === "photo" && out[p.name] === undefined) out[p.name] = row?.id ?? null;
  }
  return out;
}

function coerce(q: NamedQuery, params: Record<string, unknown>): Record<string, unknown> {
  const out = { ...params };
  for (const p of q.params) {
    const v = out[p.name];
    if ((p.type === "number" || p.type === "year") && typeof v === "string" && v.trim() !== "") out[p.name] = Number(v);
    if ((p.type === "number" || p.type === "year") && typeof out[p.name] === "number" && Number.isInteger(out[p.name])) {
      // LIMIT / SKIP and list indices want integers; keep as-is (integers bind as INTEGER)
    }
  }
  return out;
}

export function graphOf(result: unknown): { nodes: GraphNode[]; relationships: GraphRel[] } {
  const g = (result as { graph?: () => { nodes: any[]; relationships: any[] } }).graph?.();
  if (!g) return { nodes: [], relationships: [] };
  return {
    nodes: g.nodes.map((n) => ({ id: n.elementId, labels: n.labels, properties: plain(n.properties) as Record<string, unknown> })).map((n) => {
      delete n.properties.embedding;
      delete n.properties.searchText;
      return n;
    }),
    relationships: g.relationships.map((r) => ({
      id: r.elementId,
      type: r.type,
      start: r.startElementId,
      end: r.endElementId,
      properties: plain(r.properties) as Record<string, unknown>,
    })),
  };
}

export async function runNamedQuery(
  conn: RelateConnection,
  name: string,
  library: string,
  given: Record<string, unknown> = {},
): Promise<QueryRun> {
  const q = getQuery(name);
  if (!q) throw new Error(`unknown query: ${name}`);
  const params: Record<string, unknown> = { ...suggestDefaults(conn, library, q), ...given, library };
  let cypher = q.cypher;
  let offline = false;
  for (const p of q.params) {
    if (p.type === "vector-text" && p.vectorParam && params[p.vectorParam] === undefined) {
      try {
        params[p.vectorParam] = await embedText(String(params[p.name] ?? ""));
      } catch (e) {
        if (!(e instanceof OfflineError) || !q.offlineCypher) throw e;
        cypher = q.offlineCypher;
        offline = true;
      }
    }
  }
  const bound = coerce(q, params);
  const t0 = performance.now();
  const result = conn.query(cypher, bound);
  const elapsedMs = result.consume?.().elapsedMs ?? performance.now() - t0;
  const shown = { ...bound };
  for (const p of q.params)
    if (p.vectorParam && Array.isArray(bound[p.vectorParam])) shown[p.vectorParam] = `[${(bound[p.vectorParam] as number[]).length}-d embedding of "${bound[p.name]}"]`;
  return {
    name,
    offline,
    cypher: cypher.trim(),
    params: shown,
    columns: result.columns,
    rows: rowsOf(result),
    graph: graphOf(result),
    elapsedMs,
  };
}
