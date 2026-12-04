import { useCallback, useEffect, useState } from "react";
import { get, LIBRARY_LABELS } from "./api";
import { PhotoViewer } from "./components/PhotoViewer";
import { navigate, useRoute } from "./router";
import { PhotosView } from "./views/Photos";
import { PeopleView, PersonView } from "./views/People";
import { PlacesView } from "./views/Places";
import { TripsView, TripView } from "./views/Trips";
import { QuestionsView } from "./views/Questions";
import { AskView } from "./views/Ask";
import { ExploreView } from "./views/Explore";
import { StoreView } from "./views/Store";

export interface Library {
  id: string;
  name: string;
  home: string | null;
  owner: string | null;
  photos: number;
  people: number;
  trips: number;
  events: number;
}

export interface ViewProps {
  library: string;
  openPhoto: (id: string, list?: string[]) => void;
}

const NAV = [
  { section: "Library" },
  { path: "/photos", label: "Photos", ico: "▦" },
  { path: "/people", label: "People", ico: "◉" },
  { path: "/places", label: "Places", ico: "⌖" },
  { path: "/trips", label: "Trips", ico: "✈︎" },
  { section: "Graph" },
  { path: "/questions", label: "Questions", ico: "?" },
  { path: "/ask", label: "Ask", ico: "✦" },
  { path: "/explore", label: "Explore", ico: "⟡" },
  { path: "/store", label: "Relate store", ico: "⛁" },
] as const;

export function App() {
  const route = useRoute();
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [library, setLibrary] = useState<string>(() => {
    try {
      return localStorage.getItem("photograph.library") ?? "album1";
    } catch {
      return "album1";
    }
  });
  const [viewer, setViewer] = useState<{ id: string; list: string[] } | null>(null);

  useEffect(() => {
    get<Library[]>("/api/libraries").then((ls) => {
      setLibraries(ls);
      if (ls.length && !ls.some((l) => l.id === library)) setLibrary(ls[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("photograph.library", library);
    } catch {
      /* private mode */
    }
  }, [library]);

  const openPhoto = useCallback((id: string, list?: string[]) => setViewer({ id, list: list ?? [id] }), []);
  const props: ViewProps = { library, openPhoto };
  const [first, second] = route.segments;

  let view;
  switch (first) {
    case "people":
      view = second ? <PersonView {...props} id={second} /> : <PeopleView {...props} />;
      break;
    case "places":
      view = <PlacesView {...props} />;
      break;
    case "trips":
      view = second ? <TripView {...props} id={second} /> : <TripsView {...props} />;
      break;
    case "questions":
      view = <QuestionsView {...props} name={second} query={route.query} />;
      break;
    case "ask":
      view = <AskView {...props} />;
      break;
    case "explore":
      view = <ExploreView {...props} start={route.query.get("id")} />;
      break;
    case "store":
      view = <StoreView {...props} />;
      break;
    default:
      view = <PhotosView {...props} filters={route.query} />;
  }

  const current = libraries.find((l) => l.id === library);
  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
            <rect width="32" height="32" rx="8" fill="#1d1d1f" />
            <circle cx="10" cy="11" r="4" fill="#ff9f0a" />
            <circle cx="22" cy="10" r="3" fill="#30d158" />
            <circle cx="16" cy="22" r="4.5" fill="#0a84ff" />
            <path d="M10 11 22 10M10 11l6 11M22 10l-6 12" stroke="#f5f5f7" strokeWidth="1.4" opacity=".8" />
          </svg>
          <div>
            <div className="brand-name">
              photo<b>GRAPH</b>
            </div>
            <div className="brand-sub">on Relate</div>
          </div>
        </div>
        <select className="lib-select" value={library} onChange={(e) => setLibrary(e.target.value)} aria-label="Library">
          {libraries.map((l) => (
            <option key={l.id} value={l.id}>
              {LIBRARY_LABELS[l.id] ?? l.name} · {l.photos}
            </option>
          ))}
        </select>
        {NAV.map((n, i) =>
          "section" in n ? (
            <div key={i} className="section-label">
              {n.section}
            </div>
          ) : (
            <button key={n.path} className={`nav-item ${route.path.startsWith(n.path) ? "active" : ""}`} onClick={() => navigate(n.path)}>
              <span className="ico">{n.ico}</span>
              {n.label}
            </button>
          ),
        )}
        <div className="spacer" />
        {current ? (
          <div className="brand-sub" style={{ padding: "12px 10px 0" }}>
            {current.photos} photos · {current.people} people · {current.events} events · {current.trips} trips
            {current.home ? ` · home: ${current.home}` : ""}
          </div>
        ) : null}
      </nav>
      <main className="main" key={library}>
        {view}
      </main>
      {viewer ? <PhotoViewer id={viewer.id} list={viewer.list} library={library} onClose={() => setViewer(null)} onOpen={openPhoto} /> : null}
    </div>
  );
}
