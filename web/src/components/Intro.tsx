import { Play, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { media } from "../api";
import type { Library } from "../App";
import { Logo } from "../icons";

const KEY = "photograph.intro";

export const introSeen = () => {
  try {
    return localStorage.getItem(KEY) === "seen";
  } catch {
    return true; // can't remember a choice, so don't block the app
  }
};
export const markIntroSeen = () => {
  try {
    localStorage.setItem(KEY, "seen");
  } catch {
    /* private mode */
  }
};
export const randomLibrary = (ls: Library[]) => ls[Math.floor(Math.random() * ls.length)].id;

/** Where a dataset came from: source, license and credit. */
export function Attribution({ source }: { source: NonNullable<Library["source"]> }) {
  return (
    <p className="attribution">
      {source.attribution}{" "}
      <a href={source.url} target="_blank" rel="noreferrer">
        {source.name}
      </a>
      {" · "}
      {source.licenseUrl ? (
        <a href={source.licenseUrl} target="_blank" rel="noreferrer">
          {source.license}
        </a>
      ) : (
        source.license
      )}
    </p>
  );
}

const TILT = [-7, 4, -2, 8];

function Polaroids({ covers }: { covers: string[] }) {
  return (
    <div className="polaroids" aria-hidden>
      {covers.slice(0, 4).map((c, i) => (
        <div key={c} className="polaroid" style={{ transform: `rotate(${TILT[i]}deg) translateX(${(i - 1.5) * 22}px)`, zIndex: i }}>
          <img src={media(c)} alt="" loading="lazy" />
        </div>
      ))}
    </div>
  );
}

/** First-visit introduction: what this is, which dataset to start with, and a nudge to take the tour. */
export function Intro({
  libraries,
  library,
  setLibrary,
  onDone,
}: {
  libraries: Library[];
  library: string;
  setLibrary: (id: string) => void;
  onDone: (tour: boolean) => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onDone(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onDone]);
  const tourBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => tourBtn.current?.focus({ preventScroll: true }), []);
  const current = libraries.find((l) => l.id === library) ?? libraries[0];
  return (
    <div className="intro-backdrop">
      <div className="intro fade-in" role="dialog" aria-modal="true" aria-labelledby="intro-title">
        <button className="icon-btn intro-close" onClick={() => onDone(false)} aria-label="Skip the introduction">
          <X size={16} strokeWidth={2} />
        </button>
        <div className="intro-head">
          <Logo size={44} />
          <div>
            <h1 id="intro-title">
              photo<b>GRAPH</b>
            </h1>
            <div className="faint">An entry for the Relate by Neo4j Hackathon 2026</div>
          </div>
        </div>
        <p>
          A photo library built on <a href="https://github.com/relatedb/relate" target="_blank" rel="noreferrer">Relate</a>, the embedded graph database. People, pets, places, events and trips are stored as a connected graph, so you can ask questions that no single photo answers. For example: <i>photos like this sunset, from trips Grandma was on, even when she isn't in the frame.</i>
        </p>
        <h3>Pick a photo collection</h3>
        <div className="intro-libs">
          {libraries.map((l) => (
            <button key={l.id} className={`intro-lib ${l.id === current.id ? "on" : ""}`} onClick={() => setLibrary(l.id)} aria-pressed={l.id === current.id}>
              <Polaroids covers={l.covers} />
              <b>{l.name}</b>
              <span className="faint small">{l.blurb ?? "Your photos"}</span>
              <span className="faint small">
                {l.photos.toLocaleString()} photos · {l.people} people
              </span>
              {l.source ? <span className="chip">{l.source.license}</span> : null}
            </button>
          ))}
        </div>
        {current.source ? <Attribution source={current.source} /> : null}
        <p className="intro-note">
          These photos were shared by their owners under open licences that allow this use. Each collection keeps its original credit and licence.
        </p>
        <div className="intro-actions">
          <button className="btn" onClick={() => onDone(false)}>
            Explore on my own
          </button>
          <button className="btn primary icon-text" onClick={() => onDone(true)} ref={tourBtn}>
            <Play size={14} strokeWidth={2} /> Take the tour
          </button>
        </div>
      </div>
    </div>
  );
}
