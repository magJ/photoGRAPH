import { useEffect, useRef, useState } from "react";
import Graph from "graphology";
import Sigma from "sigma";
import { createNodeImageProgram } from "@sigma/node-image";
import forceAtlas2 from "graphology-layout-forceatlas2";
import { get, media, type GraphData, type GraphNode } from "../api";

export const LABEL_COLORS: Record<string, string> = {
  Photo: "#ff9f0a",
  Person: "#0a84ff",
  Event: "#bf5af2",
  Trip: "#ff375f",
  Place: "#30d158",
  District: "#34c759",
  City: "#28a745",
  Region: "#1f8a3a",
  Country: "#166d2d",
  Device: "#8e8e93",
  Tag: "#64d2ff",
  Face: "#5e5ce6",
  Library: "#ffd60a",
};

const SIZES: Record<string, number> = { Photo: 15, Person: 17, Trip: 13, Event: 11, Place: 9, Library: 14, Device: 8, Face: 9 };

function primaryLabel(n: GraphNode): string {
  return n.labels[0] ?? "Node";
}

export function nodeTitle(n: GraphNode): string {
  const p = n.properties;
  const l = primaryLabel(n);
  if (l === "Photo") return p.caption ?? p.file ?? "Photo";
  if (l === "Face") return "face";
  return p.name ?? p.id ?? l;
}

function nodeAttrs(n: GraphNode) {
  const l = primaryLabel(n);
  const color = LABEL_COLORS[l] ?? "#999";
  const hideLabel = (l === "Photo" && n.properties.thumb) || (l === "Face" && !n.properties.name);
  const base = { label: hideLabel ? "" : String(nodeTitle(n)).slice(0, 40), size: SIZES[l] ?? 7, color, kind: l, raw: n };
  if (l === "Photo" && n.properties.thumb) return { ...base, type: "image", image: media(n.properties.thumb) };
  if (l === "Person" && n.properties.id) return { ...base, type: "image", image: `/media/person/${encodeURIComponent(n.properties.id)}` };
  return { ...base, type: "circle" };
}

export interface GraphViewProps {
  data: GraphData;
  /** node id sequences (paths) to reveal hop by hop; otherwise BFS order */
  sequences?: string[][];
  animate?: boolean;
  tall?: boolean;
  onOpenPhoto?: (photoId: string) => void;
  expandable?: boolean;
  height?: number;
}

export function GraphView({ data, sequences, animate = true, tall, onOpenPhoto, expandable = true, height }: GraphViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const sigmaRef = useRef<Sigma | null>(null);
  const graphRef = useRef<Graph | null>(null);
  const timers = useRef<number[]>([]);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [playing, setPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);

  useEffect(() => {
    if (!ref.current) return;
    const graph = new Graph({ multi: true, type: "directed" });
    graphRef.current = graph;
    const renderer = new Sigma(graph, ref.current, {
      renderEdgeLabels: true,
      defaultEdgeType: "arrow",
      labelFont: "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
      labelSize: 12,
      labelWeight: "600",
      labelColor: { attribute: "labelColor", color: getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#222" },
      edgeLabelSize: 10,
      edgeLabelColor: { color: "#8e8e93" },
      nodeProgramClasses: {
        image: createNodeImageProgram({ size: { mode: "force", value: 128 }, drawingMode: "background", keepWithinCircle: true, padding: 0.02 }),
      },
      zIndex: true,
      minCameraRatio: 0.05,
      maxCameraRatio: 8,
    });
    sigmaRef.current = renderer;
    renderer.on("clickNode", ({ node }) => {
      const n = graph.getNodeAttribute(node, "raw") as GraphNode;
      setSelected(n);
    });
    renderer.on("doubleClickNode", ({ node, event }) => {
      event.preventSigmaDefault();
      const n = graph.getNodeAttribute(node, "raw") as GraphNode;
      if (primaryLabel(n) === "Photo" && onOpenPhoto) onOpenPhoto(n.properties.id);
      else if (expandable) void expand(n);
    });
    renderer.on("clickStage", () => setSelected(null));
    return () => {
      timers.current.forEach(clearTimeout);
      renderer.kill();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function layoutStep(iterations = 2) {
    const g = graphRef.current!;
    if (g.order < 2) return;
    forceAtlas2.assign(g, {
      iterations,
      settings: { gravity: 0.6, scalingRatio: 14, slowDown: 6, barnesHutOptimize: g.order > 300, adjustSizes: true, strongGravityMode: false },
    });
  }

  function addNode(n: GraphNode, near?: string) {
    const g = graphRef.current!;
    if (g.hasNode(n.id)) return false;
    let x = Math.random() * 10 - 5, y = Math.random() * 10 - 5;
    if (near && g.hasNode(near)) {
      const a = g.getNodeAttributes(near);
      const ang = Math.random() * Math.PI * 2;
      x = a.x + Math.cos(ang) * 3;
      y = a.y + Math.sin(ang) * 3;
    }
    g.addNode(n.id, { ...nodeAttrs(n), x, y });
    return true;
  }

  function addEdge(r: GraphData["relationships"][number], highlight = false) {
    const g = graphRef.current!;
    if (!g.hasNode(r.start) || !g.hasNode(r.end) || g.hasEdge(r.id)) return;
    g.addEdgeWithKey(r.id, r.start, r.end, {
      label: r.type,
      size: highlight ? 3 : 1.4,
      color: highlight ? "#0a84ff" : "rgba(142,142,147,0.55)",
      type: "arrow",
    });
    if (highlight) {
      const t = window.setTimeout(() => {
        if (g.hasEdge(r.id)) g.mergeEdgeAttributes(r.id, { size: 1.6, color: "rgba(10,132,255,0.45)" });
      }, 900);
      timers.current.push(t);
    }
  }

  async function expand(n: GraphNode) {
    const extra = await get<GraphData>("/api/graph/expand", { id: n.id });
    for (const m of extra.nodes) addNode(m, n.id);
    for (const r of extra.relationships) addEdge(r, true);
    for (let i = 0; i < 30; i++) layoutStep(2);
    sigmaRef.current?.refresh();
  }

  // (re)build when data changes
  useEffect(() => {
    const g = graphRef.current;
    const renderer = sigmaRef.current;
    if (!g || !renderer) return;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    g.clear();
    setSelected(null);
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const relsByNode = new Map<string, GraphData["relationships"]>();
    for (const r of data.relationships) {
      relsByNode.set(r.start, [...(relsByNode.get(r.start) ?? []), r]);
      relsByNode.set(r.end, [...(relsByNode.get(r.end) ?? []), r]);
    }

    // reveal order: path sequences first, then BFS over the rest
    const order: { id: string; near?: string }[] = [];
    const seen = new Set<string>();
    for (const seq of sequences ?? []) {
      seq.forEach((id, i) => {
        if (!seen.has(id) && byId.has(id)) {
          seen.add(id);
          order.push({ id, near: seq[i - 1] });
        }
      });
    }
    const degree = (id: string) => relsByNode.get(id)?.length ?? 0;
    const rest = data.nodes.filter((n) => !seen.has(n.id)).sort((a, b) => degree(b.id) - degree(a.id));
    for (const start of rest) {
      if (seen.has(start.id)) continue;
      const q: { id: string; near?: string }[] = [{ id: start.id, near: order[order.length - 1]?.id }];
      seen.add(start.id);
      while (q.length) {
        const cur = q.shift()!;
        order.push(cur);
        for (const r of relsByNode.get(cur.id) ?? []) {
          const other = r.start === cur.id ? r.end : r.start;
          if (!seen.has(other) && byId.has(other)) {
            seen.add(other);
            q.push({ id: other, near: cur.id });
          }
        }
      }
    }

    // edge labels only when they stay readable
    renderer.setSetting("renderEdgeLabels", data.relationships.length <= 45);
    const reveal = (i: number) => {
      const step = order[i];
      if (!step) {
        setPlaying(false);
        for (let k = 0; k < 40; k++) layoutStep(2);
        renderer.refresh();
        return;
      }
      addNode(byId.get(step.id)!, step.near);
      for (const r of relsByNode.get(step.id) ?? []) addEdge(r, animate);
      layoutStep(animate ? 3 : 1);
      if (animate) {
        const delay = order.length > 120 ? 25 : order.length > 50 ? 60 : 160;
        timers.current.push(window.setTimeout(() => reveal(i + 1), delay));
      } else reveal(i + 1);
    };
    if (order.length) {
      setPlaying(animate);
      reveal(0);
    }
    renderer.getCamera().animatedReset({ duration: 300 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, sequences, runKey]);

  const labels = [...new Set(data.nodes.map(primaryLabel))];

  return (
    <div className={`graph-wrap ${tall ? "tall" : ""}`} style={height ? { height } : undefined}>
      <div ref={ref} style={{ position: "absolute", inset: 0 }} />
      <div className="graph-toolbar">
        {playing ? <span className="chip accent">traversing…</span> : null}
        <button className="btn small" onClick={() => setRunKey((k) => k + 1)} title="Replay the traversal">
          ↻ Replay
        </button>
        <button className="btn small" onClick={() => sigmaRef.current?.getCamera().animatedReset({ duration: 300 })}>
          Fit
        </button>
      </div>
      <div className="graph-legend">
        {labels.map((l) => (
          <span key={l}>
            <i style={{ background: LABEL_COLORS[l] ?? "#999" }} />
            {l}
          </span>
        ))}
        <span className="faint">· click a node for details, double-click to {onOpenPhoto ? "open/expand" : "expand"}</span>
      </div>
      {selected ? (
        <div className="graph-tip fade-in">
          {primaryLabel(selected) === "Photo" && selected.properties.thumb ? <img src={media(selected.properties.thumb)} alt="" /> : null}
          <div className="row" style={{ marginBottom: 4 }}>
            <span className="chip" style={{ background: LABEL_COLORS[primaryLabel(selected)], color: "#fff" }}>
              {primaryLabel(selected)}
            </span>
            <b style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{String(nodeTitle(selected)).slice(0, 80)}</b>
          </div>
          <div className="muted" style={{ maxHeight: 120, overflow: "auto" }}>
            {Object.entries(selected.properties)
              .filter(([k, v]) => !["thumb", "preview", "id", "name", "caption", "library", "aliasText"].includes(k) && v !== null && v !== "" && !(Array.isArray(v) && !v.length))
              .slice(0, 8)
              .map(([k, v]) => (
                <div key={k}>
                  <span className="faint">{k}:</span> {typeof v === "object" ? JSON.stringify(v).slice(0, 60) : String(v).slice(0, 60)}
                </div>
              ))}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            {expandable ? (
              <button className="btn small" onClick={() => void expand(selected)}>
                Expand neighbours
              </button>
            ) : null}
            {primaryLabel(selected) === "Photo" && onOpenPhoto ? (
              <button className="btn small primary" onClick={() => onOpenPhoto(selected.properties.id)}>
                Open photo
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Extract node-id sequences from path-valued cells in result rows. */
export function sequencesFromRows(rows: Record<string, any>[]): string[][] {
  const out: string[][] = [];
  const visit = (v: any) => {
    if (!Array.isArray(v)) return;
    if (v.length && v[0] && typeof v[0] === "object" && v[0].kind === "node") {
      out.push(v.filter((x: any) => x.kind === "node").map((x: any) => x.elementId));
      return;
    }
    v.forEach(visit);
  };
  rows.forEach((r) => Object.values(r).forEach(visit));
  return out;
}
