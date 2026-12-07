import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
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
  /** open this photo in the viewer */
  openPhoto?: string;
  title: string;
  text: string;
  ms?: number;
}

export function tourSteps(demoPhoto: string | null, askExample: string | null): TourStep[] {
  return [
    {
      route: "/search?question=present-not-pictured",
      clickText: "Show how",
      target: ".graph-wrap",
      title: "Questions a photo app can't answer",
      text: "“Photos like this one from trips this person was on, even when they aren't in them.” One query in Relate: a four-hop walk finds the trips they were on (pictured, or their phone took the shot), then a vector search runs inside that set. Here is the evidence, traced through the graph.",
      ms: 15000,
    },
    ...(demoPhoto
      ? [
          { openPhoto: demoPhoto, target: ".viewer .info", title: "Every photo is connected", text: "Faces recognised on this machine, the place and its city, the events before and after, the trip it belongs to, and the phone that took it: all relationships in one graph.", ms: 9000 },
          { clickText: "Who took this?", target: ".camera-section", title: "Who took this?", text: "The photographer isn't in the photo. The graph infers them from who owns the phone, who else was at the event, and who they're usually photographed with.", ms: 9000 },
        ]
      : []),
    { closeViewer: true, route: "/collections", target: ".hscroll", title: "People & Pets", text: "Faces are clustered and named; pets are told apart by their markings. Collections also group trips, places, categories and media types." },
    { route: "/collections?section=categories", target: ".tiles-grid", title: "Categories", text: "Food & Drink, Animals, Nature, Night… worked out from what the vision model saw, and stored as relationships in the graph." },
    { route: "/search?q=cat", target: ".content", title: "Search as you type", text: "People, pets and places by name, and photos by what they look like: a vector search over image embeddings, answered by Relate in about 10 ms. Words the library already knows need no network call at all.", ms: 8000 },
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
  // elapsed time is tied to the step it was measured on, so a step change can't inherit it
  const [clock, setClock] = useState({ step: 0, ms: 0 });
  const elapsed = clock.step === i ? clock.ms : 0;
  const timer = useRef<number>();
  const step = steps[i];
  const duration = step?.ms ?? 7000;

  const run = useCallback(async (s: TourStep) => {
    if (s.closeViewer) window.dispatchEvent(new Event("pg:close-photo"));
    if (s.openPhoto) window.dispatchEvent(new CustomEvent("pg:open-photo", { detail: s.openPhoto }));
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
    setClock({ step: i, ms: 0 });
    setRect(null);
    void run(step);
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  // progress + auto-advance
  useEffect(() => {
    if (paused || !step) return;
    timer.current = window.setInterval(() => setClock((c) => (c.step === i ? { step: i, ms: c.ms + 100 } : { step: i, ms: 100 })), 100);
    return () => clearInterval(timer.current);
  }, [paused, step, i]);
  useEffect(() => {
    if (clock.step === i && clock.ms >= duration) setI((x) => (x === clock.step ? x + 1 : x));
  }, [clock, duration, i]);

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
      <div className="tour-card">
        <div className="tour-progress">
          {steps.map((_, k) => (
            <span key={k} className={k < i ? "done" : k === i ? "now" : ""}>
              {k === i ? <i style={{ width: `${Math.min(100, (elapsed / duration) * 100)}%` }} /> : null}
            </span>
          ))}
        </div>
        <div className="tour-copy" key={i}>
          <div className="tour-title">{step.title}</div>
          <div className="tour-text">{step.text}</div>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn small icon" onClick={() => setI((x) => Math.max(0, x - 1))} disabled={i === 0} aria-label="Previous">
            <ChevronLeft size={16} strokeWidth={2} />
          </button>
          <button className="btn small icon wide" onClick={() => setPaused((p) => !p)}>
            {paused ? <Play size={14} strokeWidth={2} /> : <Pause size={14} strokeWidth={2} />}
            {paused ? "Play" : "Pause"}
          </button>
          <button className="btn small icon" onClick={() => setI((x) => x + 1)} aria-label="Next">
            <ChevronRight size={16} strokeWidth={2} />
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
