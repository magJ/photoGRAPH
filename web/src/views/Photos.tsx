import { useEffect, useRef, useState } from "react";
import { get, type PhotoLite } from "../api";
import type { ViewProps } from "../App";
import { Empty, Loading, PhotoGrid } from "../components/common";
import { navigate } from "../router";

const FILTER_KEYS = ["person", "place", "event", "trip", "tag"] as const;

export function PhotosView({ library, openPhoto, filters }: ViewProps & { filters: URLSearchParams }) {
  const [photos, setPhotos] = useState<PhotoLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [done, setDone] = useState(false);
  const [tile, setTile] = useState(150);
  const sentinel = useRef<HTMLDivElement>(null);
  const active = FILTER_KEYS.map((k) => [k, filters.get(k)] as const).filter(([, v]) => v);
  const filterKey = active.map(([k, v]) => `${k}=${v}`).join("&");

  async function load(before?: number) {
    setLoading(true);
    const params: Record<string, unknown> = { library, limit: 240, before };
    for (const [k, v] of active) params[k] = v;
    const rows = await get<PhotoLite[]>("/api/photos", params);
    setPhotos((prev) => (before ? [...prev, ...rows] : rows));
    setDone(rows.length < 240);
    setLoading(false);
  }

  useEffect(() => {
    setPhotos([]);
    setDone(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, filterKey]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loading && !done && photos.length) void load(photos[photos.length - 1].ts);
    });
    io.observe(el);
    return () => io.disconnect();
  });

  const title = active.length ? describe(active, photos) : "Photos";
  return (
    <>
      <header className="main-header">
        <div>
          <h1>{title}</h1>
          <div className="sub">
            {photos.length}
            {done ? "" : "+"} photos{active.length ? " · filtered by the graph" : ", newest first"}
          </div>
        </div>
        <div className="row">
          {active.length ? (
            <button className="btn" onClick={() => navigate("/photos")}>
              Clear filter
            </button>
          ) : null}
          <input type="range" min={90} max={260} value={tile} onChange={(e) => setTile(Number(e.target.value))} aria-label="Tile size" />
        </div>
      </header>
      <div className="content">
        {photos.length ? <PhotoGrid photos={photos} onOpen={openPhoto} groupByDay tile={tile} /> : loading ? null : <Empty>No photos match.</Empty>}
        {loading ? <Loading /> : null}
        <div ref={sentinel} style={{ height: 40 }} />
      </div>
    </>
  );
}

function describe(active: (readonly [string, string | null])[], photos: PhotoLite[]): string {
  const [k, v] = active[0];
  if (k === "tag") return `Tagged “${v}”`;
  if (k === "event") return photos[0]?.event ?? "Event";
  if (k === "place") return photos[0]?.place && v?.includes(":place:") ? photos[0].place : "Place";
  if (k === "trip") return "Trip";
  return "Photos";
}
