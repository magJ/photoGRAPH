import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { get } from "./api";
import { DemoDock } from "./components/DemoDock";
import { Intro, introSeen, markIntroSeen, defaultLibrary } from "./components/Intro";
import { PhotoViewer } from "./components/PhotoViewer";
import { Tour, tourSteps } from "./components/Tour";
import { navigate, useRoute } from "./router";
import examples from "./ask-examples.json";
import { Ico, Logo, NAV_ICONS, SECTION_ICONS } from "./icons";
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
  source: { id: string; name: string; url: string; license: string; licenseUrl?: string; attribution: string } | null;
  blurb: string | null;
  covers: string[];
  isDefault: boolean;
}

export interface ViewProps {
  library: string;
  openPhoto: (id: string, list?: string[]) => void;
}

const NAV = [
  { path: "/library", label: "Library", icon: NAV_ICONS.library, match: ["library", "photos"] },
  { path: "/collections", label: "Collections", icon: NAV_ICONS.collections, match: ["collections", "people", "pets", "places", "trips"] },
  { path: "/search", label: "Search", icon: NAV_ICONS.search, match: ["search"] },
];

const SHORTCUTS = [
  { path: "/collections/people", label: "People & Pets", icon: SECTION_ICONS.people },
  { path: "/trips", label: "Trips", icon: SECTION_ICONS.trips },
  { path: "/places", label: "Places", icon: SECTION_ICONS.places },
  { path: "/collections?section=categories", label: "Categories", icon: SECTION_ICONS.categories },
  { path: "/collections?section=media", label: "Media Types", icon: SECTION_ICONS.media },
];

export function App() {
  const route = useRoute();
  const [libraries, setLibraries] = useState<Library[]>([]);
  // the hosted demo's API container sleeps when idle; the first request after that can take most of a minute
  const [waking, setWaking] = useState(false);
  useEffect(() => {
    if (libraries.length) return setWaking(false);
    const t = setTimeout(() => setWaking(true), 2500);
    return () => clearTimeout(t);
  }, [libraries.length]);
  const [library, setLibrary] = useState<string>(() => {
    try {
      return localStorage.getItem("photograph.library") ?? "album1";
    } catch {
      return "album1";
    }
  });
  const [viewer, setViewer] = useState<{ id: string; list: string[] } | null>(null);
  const [touring, setTouring] = useState(false);
  const [intro, setIntro] = useState(() => !introSeen());
  const [pendingTour, setPendingTour] = useState(false);
  // after photos are deleted, the views behind the viewer reload once it closes (so scrolling isn't lost between deletions)
  const [rev, setRev] = useState(0);
  const deletedSome = useRef(false);
  useEffect(() => {
    const mark = () => (deletedSome.current = true);
    window.addEventListener("pg:photo-deleted", mark);
    return () => window.removeEventListener("pg:photo-deleted", mark);
  }, []);
  const closeViewer = useCallback(() => {
    setViewer(null);
    if (deletedSome.current) {
      deletedSome.current = false;
      setRev((r) => r + 1);
    }
  }, []);

  useEffect(() => {
    get<Library[]>("/api/libraries").then((ls) => {
      setLibraries(ls);
      // a saved choice that no longer exists, and every first visit, start on the default collection
      if (ls.length && (!introSeen() || !ls.some((l) => l.id === library))) setLibrary(defaultLibrary(ls));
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

  // deep link: #/anything?photo=<id> opens that photo
  const photoParam = route.query.get("photo");
  useEffect(() => {
    if (photoParam) setViewer({ id: photoParam, list: [photoParam] });
  }, [photoParam]);

  const openPhoto = useCallback((id: string, list?: string[]) => setViewer({ id, list: list ?? [id] }), []);
  useEffect(() => {
    const close = () => closeViewer();
    const open = (e: Event) => setViewer({ id: (e as CustomEvent<string>).detail, list: [(e as CustomEvent<string>).detail] });
    window.addEventListener("pg:close-photo", close);
    window.addEventListener("pg:open-photo", open);
    return () => {
      window.removeEventListener("pg:close-photo", close);
      window.removeEventListener("pg:open-photo", open);
    };
  }, []);
  const [demoPhoto, setDemoPhoto] = useState<string | null>(null);
  const [demoFor, setDemoFor] = useState<string | null>(null);
  useEffect(() => {
    setDemoFor(null);
    get<{ id: string | null }>("/api/demo-photo", { library }).then(
      (r) => (setDemoPhoto(r.id), setDemoFor(library)),
      () => (setDemoPhoto(null), setDemoFor(library)),
    );
  }, [library]);
  // the tour is built from the chosen library's demo photo, so wait until it has loaded
  useEffect(() => {
    if (pendingTour && demoFor === library) {
      setPendingTour(false);
      setTouring(true);
    }
  }, [pendingTour, demoFor, library]);

  const props: ViewProps = { library, openPhoto };
  const [first, second] = route.segments;
  let view;
  switch (first) {
    case "collections":
      view = second === "people" ? <PeopleAndPetsView {...props} /> : <CollectionsView {...props} section={route.query.get("section")} />;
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

  const steps = useMemo(() => tourSteps(demoPhoto, (examples as Record<string, string[]>)[library]?.[0] ?? null), [demoPhoto, library]);
  return (
    <div className="app">
      {waking ? (
        <div className="waking" role="status">
          Waking up the demo server. It sleeps when nobody is using it, so this can take up to a minute.
        </div>
      ) : null}
      <nav className="sidebar">
        <div className="brand" onClick={() => navigate("/library")} style={{ cursor: "pointer" }}>
          <Logo size={34} />
          <div className="brand-name">
            photo<b>GRAPH</b>
          </div>
        </div>
        <div className="nav-main">
          {NAV.map((n) => (
            <button key={n.path} className={`nav-item big ${n.match.includes(first ?? "library") ? "active" : ""}`} onClick={() => navigate(n.path)}>
              <Ico icon={n.icon} size={20} />
              {n.label}
            </button>
          ))}
        </div>
        <div className="section-label">Collections</div>
        {SHORTCUTS.map((n) => {
          const here = `/${route.segments.join("/")}${route.query.get("section") ? `?section=${route.query.get("section")}` : ""}`;
          return (
            <button key={n.path} className={`nav-item ${here === n.path ? "active" : ""}`} onClick={() => navigate(n.path)}>
              <Ico icon={n.icon} size={17} />
              {n.label}
            </button>
          );
        })}
        <div className="spacer" />
        {libraries.find((l) => l.id === library) ? (
          <div className="lib-summary">
            <div className="lib-summary-name">{libraries.find((l) => l.id === library)!.name}</div>
            <div className="faint small">
              {libraries.find((l) => l.id === library)!.photos.toLocaleString()} photos · {libraries.find((l) => l.id === library)!.people} people
              {libraries.find((l) => l.id === library)!.home ? ` · home ${libraries.find((l) => l.id === library)!.home}` : ""}
            </div>
          </div>
        ) : null}
      </nav>
      <main className="main" key={`${library}:${rev}`}>
        {view}
      </main>
      {viewer ? <PhotoViewer id={viewer.id} list={viewer.list} library={library} onClose={closeViewer} onOpen={openPhoto} /> : null}
      {intro && libraries.length ? (
        <Intro
          libraries={libraries}
          library={library}
          setLibrary={setLibrary}
          onDone={(tour) => {
            markIntroSeen();
            setIntro(false);
            if (tour) setPendingTour(true);
          }}
        />
      ) : null}
      {touring ? (
        <Tour steps={steps} onClose={() => setTouring(false)} />
      ) : intro ? null : (
        <DemoDock libraries={libraries} library={library} setLibrary={setLibrary} onTour={() => setTouring(true)} onIntro={() => setIntro(true)} />
      )}
    </div>
  );
}
