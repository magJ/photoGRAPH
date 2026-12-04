import { useCallback, useEffect, useMemo, useState } from "react";
import { get } from "./api";
import { DemoDock } from "./components/DemoDock";
import { PhotoViewer } from "./components/PhotoViewer";
import { Tour, tourSteps } from "./components/Tour";
import { navigate, useRoute } from "./router";
import examples from "./ask-examples.json";
import { LibraryView } from "./views/Library";
import { CollectionsView, PeopleAndPetsView } from "./views/Collections";
import { SearchView } from "./views/Search";
import { PhotosView } from "./views/Photos";
import { PersonView } from "./views/People";
import { PetView } from "./views/Pet";
import { PlacesView } from "./views/Places";
import { TripsView, TripView } from "./views/Trips";
import { QuestionsView } from "./views/Questions";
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
  { path: "/library", label: "Library", ico: "▦", match: ["library", "photos"] },
  { path: "/collections", label: "Collections", ico: "◫", match: ["collections", "people", "pets", "places", "trips"] },
  { path: "/search", label: "Search", ico: "⌕", match: ["search"] },
];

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
  const [touring, setTouring] = useState(false);
  const [latestYear, setLatestYear] = useState<number | null>(null);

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
    get<{ year: number }[]>("/api/timeline", { library }).then((t) => setLatestYear(t[0]?.year ?? null));
  }, [library]);

  const openPhoto = useCallback((id: string, list?: string[]) => setViewer({ id, list: list ?? [id] }), []);
  useEffect(() => {
    const close = () => setViewer(null);
    window.addEventListener("pg:close-photo", close);
    return () => window.removeEventListener("pg:close-photo", close);
  }, []);

  const props: ViewProps = { library, openPhoto };
  const [first, second] = route.segments;
  let view;
  switch (first) {
    case "collections":
      view = second === "people" ? <PeopleAndPetsView {...props} /> : <CollectionsView {...props} />;
      break;
    case "people":
      view = <PersonView {...props} id={second} />;
      break;
    case "pets":
      view = <PetView {...props} id={second} />;
      break;
    case "places":
      view = <PlacesView {...props} />;
      break;
    case "trips":
      view = second ? <TripView {...props} id={second} /> : <TripsView {...props} />;
      break;
    case "photos":
      view = <PhotosView {...props} filters={route.query} />;
      break;
    case "search":
      view = <SearchView {...props} query={route.query} />;
      break;
    case "demo":
      view =
        second === "explore" ? (
          <ExploreView {...props} start={route.query.get("id")} />
        ) : second === "questions" ? (
          <QuestionsView {...props} name={route.segments[2]} query={route.query} />
        ) : (
          <StoreView {...props} />
        );
      break;
    default:
      view = <LibraryView {...props} query={route.query} />;
  }

  const steps = useMemo(() => tourSteps(latestYear, (examples as Record<string, string[]>)[library]?.[0] ?? null), [latestYear, library]);
  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand" onClick={() => navigate("/library")} style={{ cursor: "pointer" }}>
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
            <rect width="32" height="32" rx="8" fill="#1d1d1f" />
            <circle cx="10" cy="11" r="4" fill="#ff9f0a" />
            <circle cx="22" cy="10" r="3" fill="#30d158" />
            <circle cx="16" cy="22" r="4.5" fill="#0a84ff" />
            <path d="M10 11 22 10M10 11l6 11M22 10l-6 12" stroke="#f5f5f7" strokeWidth="1.4" opacity=".8" />
          </svg>
          <div className="brand-name">
            photo<b>GRAPH</b>
          </div>
        </div>
        {NAV.map((n) => (
          <button key={n.path} className={`nav-item ${n.match.includes(first ?? "library") ? "active" : ""}`} onClick={() => navigate(n.path)}>
            <span className="ico">{n.ico}</span>
            {n.label}
          </button>
        ))}
      </nav>
      <main className="main" key={library}>
        {view}
      </main>
      {viewer ? <PhotoViewer id={viewer.id} list={viewer.list} library={library} onClose={() => setViewer(null)} onOpen={openPhoto} /> : null}
      {touring ? (
        <Tour steps={steps} onClose={() => setTouring(false)} />
      ) : (
        <DemoDock libraries={libraries} library={library} setLibrary={setLibrary} onTour={() => setTouring(true)} />
      )}
    </div>
  );
}
