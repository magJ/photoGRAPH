/** Thin typed wrapper around @relate/relate (CommonJS package, loaded via createRequire). */
import { createRequire } from "node:module";

// Preview features used by photoGRAPH (must be set before the engine loads):
//   hybrid-search: SEARCH ... COMBINE (vector + full-text, weighted reciprocal rank fusion)
process.env.RELATE_PREVIEW = [...new Set([...(process.env.RELATE_PREVIEW ?? "").split(",").filter(Boolean), "hybrid-search"])].join(",");

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const relate = require("@relate/relate") as {
  Database: { open(uri: string, opts?: { readOnly?: boolean }): RelateDatabase };
};

export interface RelateResult {
  columns: string[];
  rows: Record<string, unknown>[];
  stats?: Record<string, number>;
  consume(): { elapsedMs: number; queryType?: string };
}

export interface RelateConnection {
  query(cypher: string, params?: Record<string, unknown>): RelateResult;
  queryAsync(cypher: string, params?: Record<string, unknown>): Promise<RelateResult>;
  begin(): void;
  commit(): string | null;
  rollback(): void;
}

export interface RelateDatabase {
  connect(): RelateConnection;
  checkpoint(): void;
  close?(): void;
}

export function openStore(uri: string, opts?: { readOnly?: boolean }): RelateDatabase {
  try {
    return relate.Database.open(uri, opts);
  } catch (e) {
    // a newer Relate that no longer has (or has graduated) the preview feature set above rejects the flag: go without it
    if (!/unknown preview feature/.test(String((e as Error).message)) || !process.env.RELATE_PREVIEW) throw e;
    process.env.RELATE_PREVIEW = "";
    return relate.Database.open(uri, opts);
  }
}

/** Convert Relate result values (typed classes) into plain JSON-safe values. */
export function plain(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const ctor = (o.constructor && o.constructor.name) || "";
    if (ctor === "CypherPoint") {
      return { latitude: (o as any).y, longitude: (o as any).x };
    }
    if (ctor === "CypherLocalDateTime" || ctor === "CypherDateTime" || ctor === "CypherDate") return temporalString(o);
    if (ctor === "CypherVector") return Array.from(((o as any).values ?? (o as any).data ?? []) as number[]);
    if (o.kind === "node" || o.kind === "relationship") {
      const props = plain(o.properties) as Record<string, unknown>;
      delete props.embedding;
      return { ...o, properties: props };
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = plain(val);
    return out;
  }
  return v;
}

const pad = (n: unknown, w = 2) => String(n ?? 0).padStart(w, "0");
function temporalString(o: Record<string, any>): string {
  const d = `${pad(o.year, 4)}-${pad(o.month)}-${pad(o.day)}`;
  if (o.hour === undefined) return d;
  return `${d}T${pad(o.hour)}:${pad(o.minute)}:${pad(o.second)}`;
}

export function rowsOf(r: RelateResult): Record<string, unknown>[] {
  return r.rows.map((row) => plain(row) as Record<string, unknown>);
}
