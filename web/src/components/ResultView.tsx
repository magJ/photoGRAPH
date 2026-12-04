import { useMemo, useState } from "react";
import { media, photosFromRows, type QueryResult } from "../api";
import { Cypher, Empty, PhotoGrid } from "./common";
import { GraphView, sequencesFromRows } from "./GraphView";

type Tab = "photos" | "graph" | "table" | "cypher";

export function ResultView({ result, onOpenPhoto, features }: { result: QueryResult; onOpenPhoto: (id: string, list?: string[]) => void; features?: string[] }) {
  const photos = useMemo(() => photosFromRows(result.rows), [result]);
  const sequences = useMemo(() => sequencesFromRows(result.rows), [result]);
  const hasGraph = result.graph.nodes.length > 0;
  const [tab, setTab] = useState<Tab>(hasGraph && sequences.length ? "graph" : photos.length ? "photos" : hasGraph ? "graph" : "table");
  const scores = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of result.rows) {
      const p = r.photo;
      const s = r.similarity ?? r.score;
      if (p && typeof p === "object" && p.id && typeof s === "number") m.set(p.id, s < 0.05 ? s.toFixed(4) : s.toFixed(2));
    }
    return m;
  }, [result]);

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <div className="tabs">
          <button className={`tab ${tab === "photos" ? "active" : ""}`} onClick={() => setTab("photos")}>
            Photos {photos.length ? `(${photos.length})` : ""}
          </button>
          <button className={`tab ${tab === "graph" ? "active" : ""}`} onClick={() => setTab("graph")}>
            Graph {hasGraph ? `(${result.graph.nodes.length})` : ""}
          </button>
          <button className={`tab ${tab === "table" ? "active" : ""}`} onClick={() => setTab("table")}>
            Rows ({result.rows.length})
          </button>
          <button className={`tab ${tab === "cypher" ? "active" : ""}`} onClick={() => setTab("cypher")}>
            Cypher
          </button>
        </div>
        <span className="spacer" />
        {result.elapsedMs !== null && result.elapsedMs !== undefined ? (
          <span className="chip accent" title="engine-reported execution time">
            Relate: {result.elapsedMs.toFixed(1)} ms
          </span>
        ) : null}
      </div>

      {tab === "photos" ? (
        photos.length ? (
          <PhotoGrid photos={photos} onOpen={(id, list) => onOpenPhoto(id, list)} score={(p) => scores.get(p.id) ?? null} tile={140} />
        ) : (
          <Empty>No photos in this result; see Rows or Graph.</Empty>
        )
      ) : null}
      {tab === "graph" ? (
        hasGraph ? (
          <GraphView data={result.graph} sequences={sequences} onOpenPhoto={(id) => onOpenPhoto(id)} />
        ) : (
          <Empty>This query returns no nodes or paths. Photos and rows are in the other tabs.</Empty>
        )
      ) : null}
      {tab === "table" ? <RowsTable result={result} onOpenPhoto={onOpenPhoto} /> : null}
      {tab === "cypher" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {features?.length ? (
            <div className="chips">
              <span className="muted" style={{ marginRight: 4 }}>Relate features:</span>
              {features.map((f) => (
                <span key={f} className="chip accent">
                  {f}
                </span>
              ))}
            </div>
          ) : null}
          <Cypher code={result.cypher} />
          {result.params ? (
            <div className="muted">
              params: <code>{JSON.stringify(result.params)}</code>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RowsTable({ result, onOpenPhoto }: { result: QueryResult; onOpenPhoto: (id: string, list?: string[]) => void }) {
  const cols = result.columns.filter((c) => !["path", "evidence"].includes(c));
  if (!result.rows.length) return <Empty>No rows.</Empty>;
  return (
    <div style={{ overflowX: "auto", maxHeight: 640 }}>
      <table className="results">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.slice(0, 300).map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>
                  <Cell v={r[c]} onOpenPhoto={onOpenPhoto} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function isPhoto(v: any): boolean {
  return v && typeof v === "object" && typeof v.id === "string" && typeof v.thumb === "string";
}

function Cell({ v, onOpenPhoto }: { v: any; onOpenPhoto: (id: string, list?: string[]) => void }) {
  if (v === null || v === undefined) return <span className="faint">—</span>;
  if (isPhoto(v))
    return (
      <div className="cell-photos">
        <img src={media(v.thumb)} alt="" onClick={() => onOpenPhoto(v.id)} title={v.caption ?? ""} />
      </div>
    );
  if (Array.isArray(v)) {
    if (v.length && isPhoto(v[0]))
      return (
        <div className="cell-photos">
          {v.slice(0, 6).map((p: any) => (
            <img key={p.id} src={media(p.thumb)} alt="" onClick={() => onOpenPhoto(p.id, v.map((x: any) => x.id))} title={p.caption ?? ""} />
          ))}
        </div>
      );
    if (v.length && v[0] && typeof v[0] === "object" && v[0].kind) return <span className="chip">path · {Math.floor(v.length / 2)} hops</span>;
    if (v.length && typeof v[0] === "object")
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {v.slice(0, 8).map((x: any, i: number) => (
            <div key={i}>
              <Cell v={x} onOpenPhoto={onOpenPhoto} />
            </div>
          ))}
        </div>
      );
    return <span>{v.join(", ")}</span>;
  }
  if (typeof v === "object") {
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {Object.entries(v).map(([k, x]) => (
          <span key={k}>
            <span className="faint">{k}: </span>
            <Cell v={x} onOpenPhoto={onOpenPhoto} />
          </span>
        ))}
      </div>
    );
  }
  if (typeof v === "number") return <span>{Number.isInteger(v) ? v : v.toFixed(3)}</span>;
  if (typeof v === "boolean") return <span>{v ? "yes" : "no"}</span>;
  return <span>{String(v)}</span>;
}
