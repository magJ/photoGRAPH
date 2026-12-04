import { useEffect, useState } from "react";
import { fmtDate, get, media, type PhotoLite } from "../api";
import type { ViewProps } from "../App";
import { Loading, PhotoGrid } from "../components/common";
import { navigate } from "../router";

interface PetDetail {
  pet: { id: string; name: string; species: string; description: string; photoCount: number; firstSeen: string; lastSeen: string };
  withPeople: { name: string; photos: number }[];
}

export function PetView({ library, openPhoto, id }: ViewProps & { id: string }) {
  const [d, setD] = useState<PetDetail | null>(null);
  const [photos, setPhotos] = useState<PhotoLite[]>([]);
  useEffect(() => {
    get<PetDetail>(`/api/pet/${encodeURIComponent(id)}`).then(setD);
    get<PhotoLite[]>("/api/photos", { library, pet: id, limit: 500 }).then(setPhotos);
  }, [id, library]);
  if (!d) return <Loading />;
  const p = d.pet;
  return (
    <>
      <header className="main-header">
        <div className="row" style={{ gap: 14 }}>
          {photos[0] ? <img className="avatar" style={{ width: 64, height: 64, margin: 0 }} src={media(photos[Math.floor(photos.length / 2)].thumb)} alt="" /> : null}
          <div>
            <button className="link" onClick={() => navigate("/collections/people")}>
              ‹ People & Pets
            </button>
            <h1>{p.name}</h1>
            <div className="sub">
              {p.species} · {p.photoCount} photos · {fmtDate(p.firstSeen)} – {fmtDate(p.lastSeen)}
            </div>
          </div>
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div className="panel">
          <div>{p.description}</div>
          {d.withPeople.length ? <div className="muted" style={{ marginTop: 6 }}>Photographed with {d.withPeople.map((w) => w.name).join(", ")}</div> : null}
        </div>
        <PhotoGrid photos={photos} onOpen={openPhoto} groupByDay tile={140} />
      </div>
    </>
  );
}
