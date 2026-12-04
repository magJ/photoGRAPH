import { ArrowUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { get, media, type PhotoLite } from "../api";
import type { ViewProps } from "../App";
import { Loading, PhotoGrid, ZoomSlider } from "../components/common";
import { navigate } from "../router";

interface Month {
  year: number;
  month: number;
  count: number;
  before: number;
  cover: string;
  highlights: string[];
  cities: string[];
}

type Zoom = "years" | "months" | "all";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The chronological library, Apple-Photos style: Years → Months → All Photos, plus a scrubber to jump in time. */
export function LibraryView({ library, openPhoto, query }: ViewProps & { query: URLSearchParams }) {
  const zoom = (query.get("view") as Zoom) || "all";
  const at = query.get("at"); // "2024-07": jump target for All Photos
  const yearFilter = query.get("year");
  const [months, setMonths] = useState<Month[] | null>(null);
  useEffect(() => {
    get<Month[]>("/api/timeline", { library }).then(setMonths);
  }, [library]);

  const setView = (v: Zoom, extra = "") => navigate(`/library?view=${v}${extra}`);
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Library</h1>
          <div className="sub">{months ? `${months.reduce((s, m) => s + m.count, 0).toLocaleString()} photos · ${yearsOf(months).length} years` : ""}</div>
        </div>
        <div className="tabs" role="tablist">
          {(["years", "months", "all"] as Zoom[]).map((z) => (
            <button key={z} className={`tab ${zoom === z ? "active" : ""}`} onClick={() => setView(z)}>
              {z === "years" ? "Years" : z === "months" ? "Months" : "All Photos"}
            </button>
          ))}
        </div>
      </header>
      {!months ? (
        <Loading />
      ) : zoom === "years" ? (
        <YearsGrid months={months} onPick={(y) => setView("months", `&year=${y}`)} />
      ) : zoom === "months" ? (
        <MonthsGrid months={yearFilter ? months.filter((m) => String(m.year) === yearFilter) : months} onPick={(m) => setView("all", `&at=${m.year}-${String(m.month).padStart(2, "0")}`)} />
      ) : (
        <AllPhotos library={library} months={months} at={at} openPhoto={openPhoto} />
      )}
    </>
  );
}

function yearsOf(months: Month[]): number[] {
  return [...new Set(months.map((m) => m.year))];
}

function YearsGrid({ months, onPick }: { months: Month[]; onPick: (y: number) => void }) {
  const years = yearsOf(months).map((y) => {
    const ms = months.filter((m) => m.year === y);
    const best = [...ms].sort((a, b) => b.count - a.count)[0];
    return { year: y, count: ms.reduce((s, m) => s + m.count, 0), cover: best.cover, places: [...new Set(ms.flatMap((m) => m.cities))].filter(Boolean).slice(0, 3) };
  });
  return (
    <div className="content">
      <div className="cards big">
        {years.map((y) => (
          <div key={y.year} className="card overlay" onClick={() => onPick(y.year)}>
            <img src={media(y.cover)} alt="" loading="lazy" />
            <div className="overlay-text">
              <div className="huge">{y.year}</div>
              <div>{y.places.join(" · ")}</div>
              <div className="small">{y.count} photos</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MonthsGrid({ months, onPick }: { months: Month[]; onPick: (m: Month) => void }) {
  return (
    <div className="content">
      <div className="cards">
        {months.map((m) => (
          <div key={`${m.year}-${m.month}`} className="card overlay" onClick={() => onPick(m)}>
            <img src={media(m.cover)} alt="" loading="lazy" />
            <div className="overlay-text">
              <div className="big-t">
                {MONTHS_LONG[m.month - 1]} {m.year}
              </div>
              <div className="small">{m.highlights[0] ?? m.cities.join(" · ")}</div>
              <div className="small">{m.count} photos</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function AllPhotos({ library, months, at, openPhoto }: { library: string; months: Month[]; at: string | null; openPhoto: ViewProps["openPhoto"] }) {
  const [photos, setPhotos] = useState<PhotoLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [tile, setTile] = useState(150);
  const [current, setCurrent] = useState<string>("");
  const sentinel = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);

  const start = useMemo(() => {
    if (!at) return undefined;
    const [y, mo] = at.split("-").map(Number);
    return months.find((m) => m.year === y && m.month === mo)?.before;
  }, [at, months]);

  async function load(before?: number, reset = false) {
    setLoading(true);
    const rows = await get<PhotoLite[]>("/api/photos", { library, limit: 240, before });
    setPhotos((prev) => (reset ? rows : [...prev, ...rows]));
    setDone(rows.length < 240);
    setLoading(false);
  }

  useEffect(() => {
    setPhotos([]);
    setDone(false);
    void load(start, true);
    top.current?.scrollIntoView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, start]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loading && !done && photos.length) void load(photos[photos.length - 1].ts);
    }, { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  });

  // track which month is in view, for the scrubber highlight
  useEffect(() => {
    const main = document.querySelector(".main");
    if (!main) return;
    const on = () => {
      const heads = [...document.querySelectorAll<HTMLElement>(".day-header[data-day]")];
      const y = (main as HTMLElement).getBoundingClientRect().top + 90;
      let cur = heads[0]?.dataset.day ?? "";
      for (const h of heads) if (h.getBoundingClientRect().top <= y) cur = h.dataset.day ?? cur;
      setCurrent(cur.slice(0, 7));
    };
    main.addEventListener("scroll", on, { passive: true });
    on();
    return () => main.removeEventListener("scroll", on);
  }, [photos]);

  const years = yearsOf(months);
  return (
    <div className="content library-all" ref={top}>
      <div className="scrubber" aria-label="Jump to a time">
        {years.map((y) => (
          <div key={y} className="scrub-year">
            <button className={current.startsWith(String(y)) ? "on" : ""} onClick={() => navigate(`/library?view=all&at=${y}-${String(months.find((m) => m.year === y)!.month).padStart(2, "0")}`)}>
              {y}
            </button>
            {current.startsWith(String(y))
              ? months
                  .filter((m) => m.year === y)
                  .map((m) => (
                    <button key={m.month} className={`m ${current === `${y}-${String(m.month).padStart(2, "0")}` ? "on" : ""}`} onClick={() => navigate(`/library?view=all&at=${y}-${String(m.month).padStart(2, "0")}`)}>
                      {MONTHS[m.month - 1]}
                    </button>
                  ))
              : null}
          </div>
        ))}
      </div>
      <div className="row" style={{ justifyContent: "flex-end", marginBottom: 4 }}>
        {at ? (
          <button className="btn small" onClick={() => navigate("/library?view=all")}>
            <ArrowUp size={14} strokeWidth={2} style={{ verticalAlign: -2 }} /> Back to newest
          </button>
        ) : null}
        <ZoomSlider value={tile} onChange={setTile} />
      </div>
      <PhotoGrid photos={photos} onOpen={openPhoto} groupByDay tile={tile} />
      {loading ? <Loading /> : null}
      <div ref={sentinel} style={{ height: 40 }} />
    </div>
  );
}
