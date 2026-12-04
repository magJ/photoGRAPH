import { useCallback, useEffect, useRef, useState } from "react";
import { navigate } from "../router";

/**
 * Guided tour: drives the real app (routes, clicks) and narrates each step in a caption card,
 * with a spotlight on the part of the screen being described. Auto-advances; can be paused.
 */
export interface TourStep {
  route?: string;
  target?: string;
  /** click the first element matching this selector once the step loads */
  click?: string;
  /** or click the first button whose text contains this */
  clickText?: string;
  closeViewer?: boolean;
  title: string;
  text: string;
  ms?: number;
}

export function tourSteps(latestYear: number | null, askExample: string | null): TourStep[] {
  return [
    { route: "/library?view=years", target: ".cards.big", title: "Your library, by year", text: "photoGRAPH reads a folder of photos and turns it into a graph: photos, people, places, events and trips, all in one embedded Relate database." },
    { route: `/library?view=months${latestYear ? `&year=${latestYear}` : ""}`, target: ".cards", title: "…by month", text: "Each month is labelled with the events found in it. Events and trips are worked out from time and GPS alone." },
    { route: "/library?view=all", target: ".scrubber", title: "Jump anywhere in time", text: "The scrubber jumps straight to any month. Every scroll is a Cypher query against Relate, answering in milliseconds." },
    { route: "/library?view=all", click: ".tile", target: ".viewer .info", title: "Every photo is connected", text: "Faces recognised on this machine, the place and its city, the events before and after, the trip it belongs to, and the phone that took it.", ms: 8000 },
    { clickText: "Who took this?", target: ".viewer .info", title: "Who took this?", text: "The photographer isn't in the photo. The graph infers them from who owns the phone, who else was at the event, and who they're usually photographed with.", ms: 9000 },
    { closeViewer: true, route: "/collections", target: ".hscroll", title: "People & Pets", text: "Faces are clustered and named; pets are told apart by their markings. Collections also group trips, places, categories and media types." },
    { route: "/collections", target: ".tiles-grid", title: "Categories", text: "Food, Animals, Nature, Night… derived from what the vision model saw, stored as graph relationships." },
    { route: "/search?q=cat", target: ".content", title: "Search as you type", text: "Search matches people, pets and places by name, and photos by what they look like: a hybrid vector + full-text search, fused by Relate in one query.", ms: 8000 },
    { route: "/search?question=present-not-pictured", target: ".answer", title: "Questions a photo app can't answer", text: "“Photos like this one from trips this person was on, even when they aren't in them.” One query: a 4-hop walk finds the trips, then a vector search runs inside that set.", ms: 9000 },
    { clickText: "Show how", target: ".graph-wrap", title: "Show how", text: "The evidence, traced through the graph: the person, the photos proving they were there (or their phone took the shot), the events, the trips.", ms: 13000 },
    ...(askExample
      ? [{ route: `/search?ask=${encodeURIComponent(askExample)}`, target: ".answer", title: "Just ask", text: "Plain questions become a single Cypher query over the graph. The query is always there behind “Advanced” if you want to check it.", ms: 9000 }]
      : []),
    { route: "/demo/store", target: ".stat-grid", title: "All in one Relate store", text: "Every screen you've seen is a query against this one embedded store: vector, full-text and point indexes, paths, and live followers. Explore it from the demo panel.", ms: 9000 },
  ];
}

export function Tour({ steps, onClose }: { steps: TourStep[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const timer = useRef<number>();
  const step = steps[i];
  const duration = step?.ms ?? 7000;

  const run = useCallback(async (s: TourStep) => {
    if (s.closeViewer) window.dispatchEvent(new Event("pg:close-photo"));
    if (s.route && window.location.hash.replace(/^#/, "") !== s.route) navigate(s.route);
    await waitFor(() => !s.target || !!document.querySelector(s.target) || !!s.click || !!s.clickText, 4000);
    if (s.click) {
      const el = await waitFor(() => document.querySelector<HTMLElement>(s.click!), 4000);
      el?.click();
    }
    if (s.clickText) {
      const el = await waitFor(() => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes(s.clickText!)) ?? null, 6000);
      el?.click();
    }
    const t = s.target ? await waitFor(() => document.querySelector<HTMLElement>(s.target!), 6000) : null;
    if (t) {
      t.scrollIntoView({ block: "nearest", behavior: "smooth" });
      setTimeout(() => setRect(t.getBoundingClientRect()), 350);
    } else setRect(null);
  }, []);

  useEffect(() => {
    if (!step) return onClose();
    setElapsed(0);
    setRect(null);
    void run(step);
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  // progress + auto-advance
  useEffect(() => {
    if (paused || !step) return;
    timer.current = window.setInterval(() => setElapsed((e) => e + 100), 100);
    return () => clearInterval(timer.current);
  }, [paused, step]);
  useEffect(() => {
    if (elapsed >= duration) setI((x) => x + 1);
  }, [elapsed, duration]);

  // keep the spotlight on its element while things animate
  useEffect(() => {
    if (!step?.target) return;
    const id = window.setInterval(() => {
      const t = document.querySelector<HTMLElement>(step.target!);
      if (t) setRect(t.getBoundingClientRect());
    }, 400);
    return () => clearInterval(id);
  }, [step]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setI((x) => Math.min(steps.length, x + 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
      if (e.key === " ") (e.preventDefault(), setPaused((p) => !p));
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [steps.length, onClose]);

  if (!step) return null;
  const pad = 8;
  return (
    <>
      {rect ? (
        <div
          className="spotlight"
          style={{ left: rect.left - pad, top: rect.top - pad, width: Math.min(rect.width + pad * 2, window.innerWidth - rect.left + pad), height: Math.min(rect.height + pad * 2, window.innerHeight - rect.top + pad) }}
        />
      ) : null}
      <div className="tour-card fade-in" key={i}>
        <div className="tour-progress">
          {steps.map((_, k) => (
            <span key={k} className={k < i ? "done" : k === i ? "now" : ""}>
              {k === i ? <i style={{ width: `${Math.min(100, (elapsed / duration) * 100)}%` }} /> : null}
            </span>
          ))}
        </div>
        <div className="tour-title">{step.title}</div>
        <div className="tour-text">{step.text}</div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn small" onClick={() => setI((x) => Math.max(0, x - 1))} disabled={i === 0}>
            ‹
          </button>
          <button className="btn small" onClick={() => setPaused((p) => !p)}>
            {paused ? "▶ Play" : "❚❚ Pause"}
          </button>
          <button className="btn small" onClick={() => setI((x) => x + 1)}>
            ›
          </button>
          <span className="spacer" />
          <span className="faint small">
            {i + 1} / {steps.length}
          </span>
          <button className="btn small" onClick={onClose}>
            End tour
          </button>
        </div>
      </div>
    </>
  );
}

function waitFor<T>(fn: () => T | null | undefined | false, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const v = fn();
      if (v) return resolve(v as T);
      if (Date.now() - t0 > ms) return resolve(null);
      setTimeout(tick, 120);
    };
    tick();
  });
}
