import { DEFAULT_STORE } from "../graph/build.js";
import { openStore } from "../graph/relate.js";
import { QUERIES } from "./catalog.js";
import { runNamedQuery } from "./run.js";

/** Compact one-line rendering of a cell for terminal output. */
export function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === "object" && v[0] && "id" in (v[0] as object) && "caption" in (v[0] as object))
      return `[${v.length} photos] ${String((v[0] as any).caption ?? "").slice(0, 50)}`;
    if (v.length && typeof v[0] === "object" && v[0] && ("kind" in (v[0] as object) || "elementId" in (v[0] as object)))
      return `<path ${Math.floor(v.length / 2)} hops>`;
    return v.map(cell).join(", ");
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("caption" in o && "id" in o) return `${String(o.caption ?? o.file).slice(0, 60)} (${String(o.takenAt ?? "").slice(0, 10)})`;
    return JSON.stringify(o).slice(0, 80);
  }
  return String(v);
}

export async function runNamedQueryCli(name: string | undefined, flags: Record<string, string>): Promise<void> {
  if (!name || name === "list") {
    for (const q of QUERIES) console.log(`${q.name.padEnd(22)} ${q.title} — ${q.question}`);
    return;
  }
  const db = openStore(flags.store ?? process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE, { readOnly: true });
  const conn = db.connect();
  const library = flags.library ?? "album1";
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flags)) if (!["store", "library", "json", "cypher"].includes(k)) params[k] = v;
  const run = await runNamedQuery(conn, name, library, params);
  if (flags.json === "true") {
    console.log(JSON.stringify({ ...run, graph: undefined }, null, 2));
    return;
  }
  if (flags.cypher === "true") console.log(run.cypher + "\n");
  console.log(`params: ${JSON.stringify(run.params)}`);
  console.log(`${run.rows.length} rows in ${run.elapsedMs.toFixed(1)} ms; graph: ${run.graph.nodes.length} nodes, ${run.graph.relationships.length} rels\n`);
  const cols = run.columns.filter((c) => c !== "path");
  for (const r of run.rows.slice(0, Number(flags.rows ?? 15))) {
    console.log("• " + cols.map((c) => `${c}: ${cell(r[c])}`).join(" | "));
  }
}
