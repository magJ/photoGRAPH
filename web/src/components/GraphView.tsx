import { RotateCcw } from "lucide-react";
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

  // ---- continuous animation: one gentle layout step and attribute easing per frame ----
  const anim = useRef<{ raf: number; until: number; grow: Map<string, { t0: number; size: number }>; fade: Map<string, number> }>({
    raf: 0,
    until: 0,
    grow: new Map(),
    fade: new Map(),
  });

  function layoutStep(iterations = 1) {
    const g = graphRef.current!;
    if (g.order < 2) return;
    forceAtlas2.assign(g, {
      iterations,
      settings: { gravity: 0.8, scalingRatio: 12, slowDown: 14, barnesHutOptimize: g.order > 300, adjustSizes: true, strongGravityMode: false },
    });
  }

  const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

  /** keep the frame loop alive for at least `ms` more */
  function animateFor(ms: number) {
    const a = anim.current;
    a.until = Math.max(a.until, performance.now() + ms);
    if (a.raf) return;
    const frame = () => {
      const g = graphRef.current;
      const now = performance.now();
      if (!g) return;
      layoutStep(1);
      for (const [id, { t0, size }] of a.grow) {
        if (!g.hasNode(id)) {
          a.grow.delete(id);
          continue;
        }
        const t = Math.min(1, (now - t0) / 420);
        g.setNodeAttribute(id, "size", Math.max(0.5, size * easeOutBack(t)));
        if (t >= 1) a.grow.delete(id);
      }
      for (const [id, t0] of a.fade) {
        if (!g.hasEdge(id)) {
          a.fade.delete(id);
          continue;
        }
        const t = Math.min(1, Math.max(0, (now - t0 - 500) / 900));
        // highlight blue -> resting grey-blue
        const alpha = 1 - 0.55 * t;
        g.mergeEdgeAttributes(id, { size: 3 - 1.4 * t, color: `rgba(10,132,255,${alpha.toFixed(3)})` });
        if (t >= 1) a.fade.delete(id);
      }
      if (now < a.until || a.grow.size || a.fade.size) a.raf = requestAnimationFrame(frame);
      else a.raf = 0;
    };
    a.raf = requestAnimationFrame(frame);
  }

  useEffect(() => () => cancelAnimationFrame(anim.current.raf), []);

  function addNode(n: GraphNode, near?: string, grow = true) {
    const g = graphRef.current!;
    if (g.hasNode(n.id)) return false;
    let x = Math.random() * 10 - 5, y = Math.random() * 10 - 5;
    if (near && g.hasNode(near)) {
      // start right next to the node we came from, then let the layout carry it out
      const a = g.getNodeAttributes(near);
      const ang = Math.random() * Math.PI * 2;
      x = a.x + Math.cos(ang) * 0.6;
      y = a.y + Math.sin(ang) * 0.6;
    }
    const attrs = nodeAttrs(n);
    g.addNode(n.id, { ...attrs, x, y, size: grow ? 0.5 : attrs.size });
    if (grow) anim.current.grow.set(n.id, { t0: performance.now(), size: attrs.size });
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
    if (highlight) anim.current.fade.set(r.id, performance.now());
  }

  async function expand(n: GraphNode) {
    const extra = await get<GraphData>("/api/graph/expand", { id: n.id });
    extra.nodes.forEach((m, k) => {
      timers.current.push(
        window.setTimeout(() => {
          addNode(m, n.id);
          for (const r of extra.relationships) addEdge(r, true);
          animateFor(1500);
        }, k * 40),
      );
    });
  }

  // (re)build when data changes
  useEffect(() => {
    const g = graphRef.current;
    const renderer = sigmaRef.current;
    if (!g || !renderer) return;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    anim.current.grow.clear();
    anim.current.fade.clear();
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

    if (!animate) {
      // static: place everything, settle the layout off-screen, draw once
      for (const step of order) addNode(byId.get(step.id)!, step.near, false);
      for (const r of data.relationships) addEdge(r, false);
      for (let k = 0; k < 150; k++) layoutStep(1);
      renderer.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
      return;
    }

    // animated: reveal node by node on a schedule; the frame loop moves everything smoothly in between
    const delay = order.length > 120 ? 30 : order.length > 50 ? 70 : 180;
    setPlaying(true);
    renderer.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1.15, angle: 0 });
    order.forEach((step, i) => {
      timers.current.push(
        window.setTimeout(() => {
          addNode(byId.get(step.id)!, step.near);
          for (const r of relsByNode.get(step.id) ?? []) addEdge(r, true);
          animateFor(2500);
          if (i === order.length - 1) {
            setPlaying(false);
            renderer.getCamera().animate({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }, { duration: 900, easing: "cubicInOut" });
          }
        }, i * delay),
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, sequences, runKey]);

  const labels = [...new Set(data.nodes.map(primaryLabel))];

  return (
    <div className={`graph-wrap ${tall ? "tall" : ""}`} style={height ? { height } : undefined}>
      <div ref={ref} style={{ position: "absolute", inset: 0 }} />
      <div className="graph-toolbar">
        {playing ? <span className="chip accent">traversing…</span> : null}
        <button className="btn small" onClick={() => setRunKey((k) => k + 1)} title="Replay the traversal">
          <RotateCcw size={13} strokeWidth={2} /> Replay
        </button>
        <button className="btn small" onClick={() => sigmaRef.current?.getCamera().animate({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }, { duration: 500, easing: "cubicInOut" })}>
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
