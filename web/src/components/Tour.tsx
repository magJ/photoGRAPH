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
      title: "photoGRAPH can answer queries that a regular photo app can't",
      text: "For example: photos that look like this one, from trips a particular person went on, even if they aren't in the photo. In Relate that is one query. It finds the trips they were on (they're in a photo, or their phone took it), then runs a vector search over only those photos. The graph shows how it got there.",
      ms: 15000,
    },
    ...(demoPhoto
      ? [
          { openPhoto: demoPhoto, target: ".viewer .info", title: "Every photo is connected", text: "Faces are recognised locally. The photo is linked to its place, the events before and after it, the trip it's part of, and the phone it was taken on. These are all relationships in the graph.", ms: 9000 },
          { clickText: "Who took this?", target: ".camera-section", title: "Who took this?", text: "The photographer isn't in the photo. The graph works out who it was from who owns the phone, who else was at the event, and who they're usually photographed with.", ms: 9000 },
        ]
      : []),
    { closeViewer: true, route: "/collections", target: ".hscroll", title: "People & Pets", text: "Faces are grouped and named, and pets are told apart by their markings. Collections also has trips, places, categories and media types." },
    { route: "/collections?section=categories", target: ".tiles-grid", title: "Categories", text: "Food & Drink, Animals, Nature, Night and so on. These come from what the vision model saw in each photo, and are stored as relationships in the graph." },
    { route: "/search?q=cat", target: ".content", title: "Search", text: "Search finds people, pets and places by name, and photos by what's in them, using a vector search over image embeddings. Relate answers in about 10 ms. Words the library already knows don't need a network call.", ms: 8000 },
    ...(askExample
      ? [{ route: `/search?ask=${encodeURIComponent(askExample)}`, target: ".answer", title: "Ask in plain English", text: "A question like this is turned into a Cypher query over the graph. You can read the query under “Advanced”.", ms: 9000 }]
      : []),
    { route: "/demo/store", target: ".stat-grid", title: "One Relate store", text: "Every screen so far is a query against this one embedded store, using vector, full-text and point indexes and path queries. You can browse it from the demo panel.", ms: 9000 },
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
