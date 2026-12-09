import { useEffect, useMemo, useState } from "react";
import { get, type GraphData } from "../api";
import type { ViewProps } from "../App";
import { Loading } from "../components/common";
import { GraphView } from "../components/GraphView";

interface Stats {
  labels: { label: string; n: number }[];
  rels: { type: string; n: number }[];
  indexes: { name: string; type: string; labelsOrTypes: string[] | null; properties: string[] | null }[];
  store: string;
  readOnly: boolean;
}

export function StoreView(_: ViewProps) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [schema, setSchema] = useState<any>(null);
  useEffect(() => {
    get<Stats>("/api/stats").then(setStats);
    get<any>("/api/schema").then(setSchema);
  }, []);

  // db.schema.visualization() -> GraphData for the graph view
  const schemaGraph = useMemo<GraphData | null>(() => {
    if (!schema?.nodes) return null;
    return {
      nodes: schema.nodes.map((n: any) => ({ id: String(n.elementId ?? n.id), labels: n.labels, properties: { name: n.labels?.[0] } })),
      relationships: (schema.relationships ?? []).map((r: any, i: number) => ({
        id: String(r.elementId ?? `r${i}`),
        type: r.type,
        start: String(r.startElementId ?? r.startNodeElementId ?? r.start),
        end: String(r.endElementId ?? r.endNodeElementId ?? r.end),
        properties: {},
      })),
    };
  }, [schema]);

  if (!stats) return <Loading />;
  const total = stats.labels.reduce((s, l) => s + Number(l.n), 0);
  const totalRels = stats.rels.reduce((s, l) => s + Number(l.n), 0);
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Relate store</h1>
          <div className="sub">
            <code>{stats.store}</code> · {stats.store.endsWith(".rl") ? "single-file store (WAL + snapshot in one .rl file)" : "directory store (write-ahead log + Parquet checkpoints)"}, opened in-process by the API{stats.readOnly ? " (read-only)" : ""}
          </div>
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div className="stat-grid">
          <div className="stat">
            <div className="v">{total.toLocaleString()}</div>
            <div className="l">nodes</div>
          </div>
          <div className="stat">
            <div className="v">{totalRels.toLocaleString()}</div>
            <div className="l">relationships</div>
          </div>
          {stats.labels.map((l) => (
            <div className="stat" key={l.label}>
              <div className="v">{Number(l.n).toLocaleString()}</div>
              <div className="l">:{l.label}</div>
            </div>
          ))}
        </div>
        <section>
          <h3>Schema (db.schema.visualization)</h3>
          {schemaGraph ? <GraphView data={schemaGraph} animate={false} expandable={false} height={460} /> : <Loading />}
        </section>
        <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))" }}>
          <div className="panel">
            <h3>Relationships</h3>
            <table className="results">
              <tbody>
                {stats.rels.map((r) => (
                  <tr key={r.type}>
                    <td>
                      <code>:{r.type}</code>
                    </td>
                    <td style={{ textAlign: "right" }}>{Number(r.n).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="panel">
            <h3>Indexes and constraints</h3>
            <table className="results wrap">
              <tbody>
                {stats.indexes.map((x) => (
                  <tr key={x.name}>
                    <td>
                      <code>{x.name}</code>
                    </td>
                    <td>
                      <span className="chip accent">{x.type}</span>
                    </td>
                    <td className="muted">
                      {(x.labelsOrTypes ?? []).join("|")}
                      {x.properties ? `(${x.properties.join(", ")})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
