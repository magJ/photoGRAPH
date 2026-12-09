export interface PhotoLite {
  id: string;
  thumb: string;
  preview?: string;
  caption?: string | null;
  takenAt?: string | null;
  ts?: number;
  width?: number;
  height?: number;
  place?: string | null;
  event?: string | null;
  file?: string;
}

export interface GraphNode {
  id: string;
  labels: string[];
  properties: Record<string, any>;
}
export interface GraphRel {
  id: string;
  type: string;
  start: string;
  end: string;
  properties: Record<string, any>;
}
export interface GraphData {
  nodes: GraphNode[];
  relationships: GraphRel[];
}

export interface ParamSpec {
  name: string;
  type: string;
  label: string;
  default?: unknown;
  vectorParam?: string;
}
export interface NamedQuery {
  name: string;
  title: string;
  question: string;
  description: string;
  features: string[];
  params: ParamSpec[];
  cypher: string;
  defaults: Record<string, unknown>;
}

export interface QueryResult {
  name?: string;
  offline?: boolean;
  cypher: string;
  params?: Record<string, unknown>;
  columns: string[];
  rows: Record<string, any>[];
  graph: GraphData;
  elapsedMs: number | null;
  // ask-only
  question?: string;
  explanation?: string;
  embed?: string | null;
  attempts?: { cypher: string; error: string | null }[];
  model?: string;
}

export const media = (p?: string | null) => (p ? `/media/${p.split("/").map(encodeURIComponent).join("/")}` : "");

async function handle<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok || (body && typeof body === "object" && "error" in body && body.error)) throw new Error(body.error ?? res.statusText);
  return body as T;
}

export async function get<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return handle<T>(await fetch(s ? `${path}?${s}` : path));
}

export async function post<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  return handle<T>(await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

export async function del<T>(path: string): Promise<T> {
  return handle<T>(await fetch(path, { method: "DELETE" }));
}

let config: Promise<{ canDelete: boolean }> | null = null;
/** Server settings that change what the UI offers (fetched once). */
export const getConfig = () => (config ??= get<{ canDelete: boolean }>("/api/config").catch(() => ({ canDelete: false })));

export function fmtDate(s?: string | null, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  if (!s) return "";
  const d = new Date(s.length <= 10 ? `${s}T00:00:00` : s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, opts);
}

export function fmtTime(s?: string | null): string {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Pull photo maps out of arbitrary result rows (columns named photo / photos / lists of photo maps). */
export function photosFromRows(rows: Record<string, any>[]): PhotoLite[] {
  const out: PhotoLite[] = [];
  const seen = new Set<string>();
  const visit = (v: any) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(visit);
    if (typeof v.id === "string" && typeof v.thumb === "string") {
      if (!seen.has(v.id)) {
        seen.add(v.id);
        out.push(v as PhotoLite);
      }
      return;
    }
    if (v.kind === "node" || v.kind === "relationship") return;
    Object.values(v).forEach(visit);
  };
  rows.forEach((r) => Object.values(r).forEach(visit));
  return out;
}

