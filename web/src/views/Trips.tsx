import { useEffect, useState } from "react";
import { fmtDate, get, media, post, type PhotoLite, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Empty, Loading, PhotoGrid } from "../components/common";
import { navigate } from "../router";

interface TripRow {
  id: string;
  name: string;
  start: string;
  end: string;
  days: number;
  cities: string[];
  thumbs: string[];
  photos: number;
  people: string[];
}

export function TripsView({ library }: ViewProps) {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  useEffect(() => {
    get<TripRow[]>("/api/trips", { library }).then(setTrips);
  }, [library]);
  if (!trips) return <Loading />;
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Trips</h1>
          <div className="sub">Runs of events more than 60 km from home, found from time and GPS alone.</div>
        </div>
      </header>
      <div className="content">
        {trips.length === 0 ? <Empty>No trips detected.</Empty> : null}
        <div className="cards">
          {trips.map((t) => (
            <div key={t.id} className="card" onClick={() => navigate(`/trips/${encodeURIComponent(t.id)}`)}>
              <div className="mosaic">
                {[0, 1, 2].map((i) => (t.thumbs[i] ? <img key={i} src={media(t.thumbs[i])} alt="" loading="lazy" /> : <div key={i} style={{ background: "var(--bg-active)" }} />))}
              </div>
              <div className="body">
                <div className="title">{t.name}</div>
                <div className="muted">
                  {fmtDate(t.start)} · {t.days} day{t.days === 1 ? "" : "s"} · {t.photos} photos
                </div>
                {t.people.length ? <div className="muted" style={{ marginTop: 4 }}>with {t.people.slice(0, 4).join(", ")}</div> : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function TripView({ library, openPhoto, id }: ViewProps & { id: string }) {
  const [photos, setPhotos] = useState<PhotoLite[] | null>(null);
  const [roster, setRoster] = useState<Record<string, any> | null>(null);
  useEffect(() => {
    get<PhotoLite[]>("/api/photos", { library, trip: id, limit: 500 }).then((p) => setPhotos([...p].reverse()));
    post<QueryResult>("/api/queries/trip-roster", { library }).then((r) => setRoster(r.rows.find((x) => x.id === id) ?? null));
  }, [id, library]);
  if (!photos) return <Loading />;
  const row = roster as any;
  return (
    <>
      <header className="main-header">
        <div>
          <h1>{row?.trip ?? "Trip"}</h1>
          <div className="sub">
            {photos.length} photos
            {row ? ` · ${row.days} days · ${row.events} events` : ""}
            {row?.inFrame?.length ? ` · in frame: ${row.inFrame.join(", ")}` : ""}
            {row?.onlyBehindCamera?.length ? ` · behind the camera: ${row.onlyBehindCamera.join(", ")}` : ""}
          </div>
        </div>
        <button className="btn" onClick={() => navigate(`/demo/explore?id=${encodeURIComponent(id)}`)}>
          Show in graph
        </button>
      </header>
      <div className="content">
        <PhotoGrid photos={photos} onOpen={openPhoto} groupByDay tile={150} />
      </div>
    </>
  );
}
