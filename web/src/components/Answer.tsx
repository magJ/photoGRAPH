import { useMemo, useState, type ReactNode } from "react";
import { media, photosFromRows, type QueryResult } from "../api";
import { Cypher, PhotoGrid } from "./common";
import { GraphView, sequencesFromRows } from "./GraphView";

/**
 * A friendly answer: photos first, other findings as readable cards; "Show how" reveals the
 * animated evidence graph, and a small "Advanced" toggle the Cypher, parameters and raw rows.
 */
export function Answer({
  title,
  subtitle,
  result,
  onOpenPhoto,
  advancedExtra,
  features,
  lead,
}: {
  lead?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  result: QueryResult;
  onOpenPhoto: (id: string, list?: string[]) => void;
  advancedExtra?: ReactNode;
  features?: string[];
}) {
  const photos = useMemo(() => photosFromRows(result.rows), [result]);
  const sequences = useMemo(() => sequencesFromRows(result.rows), [result]);
  const photoish = result.columns.length > 0 && result.columns.every((c) => ["photo", "score", "similarity", "evidence", "path", "how", "event", "trip", "box", "person"].includes(c));
  const [showGraph, setShowGraph] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const hasGraph = result.graph.nodes.length > 0;

  return (
    <div className="answer fade-in">
      <div className="answer-head">
        <div>
          <h2>{title}</h2>
          {lead}
          <div className="muted">
            {subtitle}
            {subtitle ? " · " : ""}
            {photoish ? `${photos.length} photos` : `${result.rows.length} result${result.rows.length === 1 ? "" : "s"}`}
            {result.elapsedMs !== null && result.elapsedMs !== undefined ? ` · ${result.elapsedMs < 1 ? "<1" : Math.round(result.elapsedMs)} ms` : ""}
          </div>
        </div>
        <div className="row">
          {hasGraph ? (
            <button className={`btn small ${showGraph ? "primary" : ""}`} onClick={() => setShowGraph((v) => !v)}>
              {showGraph ? "Hide" : "Show how"}
            </button>
          ) : null}
          <button className={`btn small ghost ${advanced ? "on" : ""}`} onClick={() => setAdvanced((v) => !v)} title="Query, parameters and raw rows">
            {"</>"} Advanced
          </button>
        </div>
      </div>

      {showGraph && hasGraph ? (
        <div style={{ marginBottom: 14 }}>
          <GraphView data={result.graph} sequences={sequences} onOpenPhoto={(id) => onOpenPhoto(id)} height={480} />
          <div className="faint small" style={{ marginTop: 6 }}>
            The connections behind the answer, traced through the graph. Photos are drawn as thumbnails, people as their faces.
          </div>
        </div>
      ) : null}

      {result.rows.length === 0 ? (
        <div className="muted" style={{ padding: "18px 0" }}>Nothing found.</div>
      ) : photoish ? (
        <PhotoGrid photos={photos} onOpen={(id, list) => onOpenPhoto(id, list)} tile={140} />
      ) : (
        <RowCards result={result} onOpenPhoto={onOpenPhoto} />
      )}

      {advanced ? (
        <div className="advanced fade-in">
          {features?.length ? (
            <div className="chips" style={{ marginBottom: 8 }}>
              {features.map((f) => (
                <span key={f} className="chip accent">
                  {f}
                </span>
              ))}
            </div>
          ) : null}
          {advancedExtra}
          <Cypher code={result.cypher} />
          {result.params ? (
            <div className="muted small">
              parameters: <code>{JSON.stringify(result.params)}</code>
            </div>
          ) : null}
          <details>
            <summary className="muted small">Raw rows ({result.rows.length})</summary>
            <pre className="cypher" style={{ maxHeight: 300, overflow: "auto" }}>
              {JSON.stringify(stripPaths(result.rows.slice(0, 30)), null, 1)}
            </pre>
          </details>
        </div>
      ) : null}
    </div>
  );
}

function stripPaths(rows: Record<string, any>[]) {
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !["path", "evidence"].includes(k))));
}

const isPhoto = (v: any) => v && typeof v === "object" && typeof v.id === "string" && typeof v.thumb === "string";
const isPath = (v: any) => Array.isArray(v) && v.length && v[0] && typeof v[0] === "object" && v[0].kind;

function human(k: string): string {
  return k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

/** Rows as readable cards: the first text column is the title, photos become a strip. */
function RowCards({ result, onOpenPhoto }: { result: QueryResult; onOpenPhoto: (id: string, list?: string[]) => void }) {
  const cols = result.columns.filter((c) => !["path", "evidence", "id"].includes(c));
  return (
    <div className="row-cards">
      {result.rows.slice(0, 60).map((r, i) => {
        const titleCol = cols.find((c) => typeof r[c] === "string") ?? cols[0];
        const photos: any[] = cols.flatMap((c) => (isPhoto(r[c]) ? [r[c]] : Array.isArray(r[c]) && r[c].length && isPhoto(r[c][0]) ? r[c] : []));
        const rest = cols.filter((c) => c !== titleCol && !isPhoto(r[c]) && !(Array.isArray(r[c]) && r[c].length && (isPhoto(r[c][0]) || isPath(r[c]))));
        return (
          <div key={i} className="row-card">
            <div className="rc-title">{fmt(r[titleCol])}</div>
            <div className="rc-meta">
              {rest
                .filter((c) => r[c] !== null && r[c] !== "" && r[c] !== 0 && !(Array.isArray(r[c]) && !r[c].length))
                .map((c) => (
                  <span key={c}>
                    <span className="faint">{human(c)}:</span> {fmt(r[c])}
                  </span>
                ))}
            </div>
            {photos.length ? (
              <div className="strip" style={{ marginTop: 8 }}>
                {photos.slice(0, 8).map((p) => (
                  <img key={p.id} src={media(p.thumb)} alt="" title={p.caption ?? ""} onClick={() => onOpenPhoto(p.id, photos.map((x) => x.id))} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function fmt(v: any): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === "object") return v.map((x) => (x && typeof x === "object" ? x.event ?? x.name ?? x.date ?? JSON.stringify(x) : String(x))).join(" · ");
    return v.join(", ");
  }
  if (typeof v === "object") return Object.values(v).filter((x) => typeof x !== "object").join(" · ");
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
}
