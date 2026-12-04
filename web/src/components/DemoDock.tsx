import { Minus, Play } from "lucide-react";
import { GraphPhotos } from "../icons";
import { useEffect, useState } from "react";
import { get, LIBRARY_LABELS } from "../api";
import type { Library } from "../App";
import { navigate } from "../router";

interface Stats {
  labels: { label: string; n: number }[];
  rels: { type: string; n: number }[];
  store: string;
  readOnly: boolean;
  llm: boolean;
}

/** The floating demo panel: guided tour, dataset choice, and the Relate internals. Minimisable. */
export function DemoDock({
  libraries,
  library,
  setLibrary,
  onTour,
}: {
  libraries: Library[];
  library: string;
  setLibrary: (id: string) => void;
  onTour: () => void;
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("photograph.dock") !== "min";
    } catch {
      return true;
    }
  });
  const [tab, setTab] = useState<"tour" | "data" | "relate">("tour");
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem("photograph.dock", open ? "open" : "min");
    } catch {
      /* ignore */
    }
  }, [open]);
  useEffect(() => {
    if (tab === "relate" && !stats) get<Stats>("/api/stats").then(setStats);
  }, [tab, stats]);

  if (!open)
    return (
      <button className="dock-pill" onClick={() => setOpen(true)} title="Demo: tour, dataset, Relate internals">
        <GraphPhotos size={16} /> Hackathon Demo
      </button>
    );

  const nodes = stats?.labels.reduce((s, l) => s + Number(l.n), 0) ?? 0;
  const rels = stats?.rels.reduce((s, l) => s + Number(l.n), 0) ?? 0;
  return (
    <div className="dock fade-in">
      <div className="dock-head">
        <span className="dock-mark">
          <GraphPhotos size={16} />
        </span>
        <b>Hackathon Demo</b>
        <span className="spacer" />
        <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Minimise">
          <Minus size={14} strokeWidth={2} />
        </button>
      </div>
      <div className="tabs dock-tabs">
        <button className={`tab ${tab === "tour" ? "active" : ""}`} onClick={() => setTab("tour")}>
          Tour
        </button>
        <button className={`tab ${tab === "data" ? "active" : ""}`} onClick={() => setTab("data")}>
          Dataset
        </button>
        <button className={`tab ${tab === "relate" ? "active" : ""}`} onClick={() => setTab("relate")}>
          Relate
        </button>
      </div>
      {tab === "tour" ? (
        <div className="dock-body">
          <p className="dock-intro">
            photoGRAPH is an entry for the <a href="https://relate.devpost.com/" target="_blank" rel="noreferrer">Relate by Neo4j Hackathon 2026</a>: a photo library built on Relate, the embedded graph database. This panel holds the demo extras.
          </p>
          <p>A two-minute guided tour drives the app for you: the graph questions, a photo's connections, collections and search.</p>
          <button className="btn primary icon-text" style={{ width: "100%" }} onClick={onTour}>
            <Play size={14} strokeWidth={2} /> Start the tour
          </button>
          <p className="faint small" style={{ marginBottom: 0 }}>
            ← → to step, space to pause, esc to stop.
          </p>
        </div>
      ) : null}
      {tab === "data" ? (
        <div className="dock-body">
          {libraries.map((l) => (
            <button key={l.id} className={`lib-card ${l.id === library ? "on" : ""}`} onClick={() => setLibrary(l.id)}>
              <b>{LIBRARY_LABELS[l.id] ?? l.name}</b>
              <span className="faint small">
                {l.photos.toLocaleString()} photos · {l.people} people · {l.trips} trips{l.home ? ` · home ${l.home}` : ""}
              </span>
            </button>
          ))}
          <p className="faint small" style={{ marginBottom: 0 }}>
            Three real personal albums from <a href="https://github.com/LaVieEnRose365/PhotoBench" target="_blank" rel="noreferrer">PhotoBench</a> (CC BY-NC 4.0).
          </p>
        </div>
      ) : null}
      {tab === "relate" ? (
        <div className="dock-body">
          {stats ? (
            <div className="muted small" style={{ marginBottom: 8 }}>
              <code>{stats.store}</code> · directory store{stats.readOnly ? " · read-only" : ""}
              <br />
              {nodes.toLocaleString()} nodes · {rels.toLocaleString()} relationships · {stats.labels.length} labels
              {stats.llm ? "" : " · offline (no model key)"}
            </div>
          ) : null}
          <div className="dock-links">
            <button className="btn small" onClick={() => navigate("/demo/store")}>
              Store, schema & indexes
            </button>
            <button className="btn small" onClick={() => navigate("/demo/explore")}>
              Explore the graph
            </button>
            <button className="btn small" onClick={() => navigate("/demo/questions")}>
              All graph queries
            </button>
          </div>
          <p className="faint small">Follow the live store from a terminal while you use the app:</p>
          <pre className="cypher small" style={{ whiteSpace: "pre-wrap" }}>relate -d data/photograph --read-only=live "MATCH (p:Person) RETURN p.name"</pre>
        </div>
      ) : null}
    </div>
  );
}
