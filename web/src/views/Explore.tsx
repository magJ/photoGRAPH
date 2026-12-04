import { useEffect, useState } from "react";
import { get, post, type GraphData, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Cypher, Loading } from "../components/common";
import { GraphView, sequencesFromRows } from "../components/GraphView";

const STARTERS = [
  {
    label: "My social circle",
    cypher: "MATCH path = (a:Person {library: $library})-[:APPEARS_WITH]-(b:Person) RETURN path LIMIT 80",
  },
  {
    label: "Trips → events → places",
    cypher:
      "MATCH path = (t:Trip {library: $library})<-[:PART_OF]-(:Event)-[:AT]->(:Place)-[:IN]->(:District|City) RETURN path LIMIT 60",
  },
  {
    label: "Who owns which phone",
    cypher: "MATCH path = (p:Person {library: $library})-[:OWNS]->(d:Device) RETURN path",
  },
  {
    label: "A week of events",
    cypher:
      "MATCH (e:Event {library: $library}) WITH e ORDER BY e.photoCount DESC LIMIT 1 MATCH path = (e)-[:THEN]->{1,6}(x:Event) WITH path ORDER BY length(path) DESC LIMIT 1 RETURN path",
  },
  {
    label: "People in photos of one trip",
    cypher:
      "MATCH (t:Trip {library: $library}) WITH t ORDER BY t.eventCount DESC LIMIT 1 MATCH path = (t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(:Person) RETURN path LIMIT 60",
  },
];

export function ExploreView({ library, openPhoto, start }: ViewProps & { start: string | null }) {
  const [data, setData] = useState<GraphData | null>(null);
  const [sequences, setSequences] = useState<string[][]>([]);
  const [cypher, setCypher] = useState<string>(STARTERS[0].cypher);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);

  async function runCypher(text = cypher) {
    setBusy(true);
    setErr(null);
    try {
      const r = await post<QueryResult>("/api/cypher", { query: text, library });
      setData(r.graph);
      setSequences(sequencesFromRows(r.rows));
      setElapsed(r.elapsedMs);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (start) {
      setBusy(true);
      get<GraphData>("/api/graph/expand", { id: start, limit: 80 }).then((g) => {
        setData(g);
        setSequences([]);
        setBusy(false);
      });
    } else void runCypher();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, library]);

  return (
    <>
      <header className="main-header">
        <div>
          <h1>Explore the graph</h1>
          <div className="sub">Photos are drawn as their thumbnails and people as their faces. Click a node to inspect it, double-click to expand its neighbours.</div>
        </div>
        {elapsed !== null ? <span className="chip accent">Relate: {elapsed.toFixed(1)} ms</span> : null}
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {STARTERS.map((s) => (
            <button
              key={s.label}
              className="btn small"
              onClick={() => {
                setCypher(s.cypher);
                void runCypher(s.cypher);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <details>
          <summary className="muted">Cypher console (read-only)</summary>
          <textarea value={cypher} onChange={(e) => setCypher(e.target.value)} rows={4} style={{ width: "100%", fontFamily: "var(--mono)", fontSize: 12, padding: 10, borderRadius: 10, border: "1px solid var(--line)", background: "var(--bg-elev)", marginTop: 8 }} />
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn primary small" onClick={() => runCypher()} disabled={busy}>
              Run
            </button>
            <span className="faint">$library is bound to the current library. Return paths or nodes to draw them.</span>
          </div>
          <div style={{ marginTop: 8 }}>
            <Cypher code={cypher} />
          </div>
        </details>
        {err ? <div className="error">{err}</div> : null}
        {busy && !data ? <Loading /> : null}
        {data ? <GraphView data={data} sequences={sequences} tall onOpenPhoto={(id) => openPhoto(id)} /> : null}
      </div>
    </>
  );
}
