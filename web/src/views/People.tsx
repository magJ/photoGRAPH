import { useEffect, useState } from "react";
import { fmtDate, get, post, type PhotoLite } from "../api";
import type { ViewProps } from "../App";
import { Empty, Loading, PhotoGrid } from "../components/common";
import { navigate } from "../router";

interface PersonRow {
  id: string;
  name: string;
  relation: string | null;
  aliases: string[];
  isOwner: boolean;
  anonymous: boolean;
  photos: number;
  firstSeen: string | null;
  lastSeen: string | null;
  face: string | null;
  devices: string[];
}

export function PeopleView({ library }: ViewProps) {
  const [people, setPeople] = useState<PersonRow[] | null>(null);
  useEffect(() => {
    get<PersonRow[]>("/api/people", { library }).then(setPeople);
  }, [library]);
  if (!people) return <Loading />;
  return (
    <>
      <header className="main-header">
        <div>
          <h1>People</h1>
          <div className="sub">Faces found locally (YuNet + SFace), matched to names, clustered when unknown.</div>
        </div>
      </header>
      <div className="content">
        {people.length === 0 ? <Empty>No people yet. Run face detection during ingest.</Empty> : null}
        <div className="people">
          {people.map((p) => (
            <div key={p.id} className="person" onClick={() => navigate(`/people/${encodeURIComponent(p.id)}`)}>
              <img className="avatar" src={`/media/person/${encodeURIComponent(p.id)}`} alt="" loading="lazy" />
              <div className="n">{p.name}</div>
              <div className="muted">
                {p.relation ? `${p.relation} · ` : ""}
                {p.photos} photos
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

interface PersonDetail {
  person: Record<string, any>;
  together: { id: string; name: string; photos: number; events: number; last: string }[];
  devices: { name: string; evidence: string }[];
  events: { id: string; name: string; date: string }[];
  trips: { id: string; name: string }[];
}

export function PersonView({ library, openPhoto, id }: ViewProps & { id: string }) {
  const [d, setD] = useState<PersonDetail | null>(null);
  const [photos, setPhotos] = useState<PhotoLite[]>([]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setD(null);
    get<PersonDetail>(`/api/person/${encodeURIComponent(id)}`).then((x) => {
      setD(x);
      setName(x.person.name);
    });
    get<PhotoLite[]>("/api/photos", { library, person: id, limit: 500 }).then(setPhotos);
  }, [id, library]);

  async function rename() {
    try {
      await post(`/api/person/${encodeURIComponent(id)}`, { name }, "PATCH");
      setD((x) => (x ? { ...x, person: { ...x.person, name } } : x));
      setEditing(false);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (!d) return <Loading />;
  const p = d.person;
  return (
    <>
      <header className="main-header">
        <div className="row" style={{ gap: 14 }}>
          <img className="avatar" style={{ width: 64, height: 64, margin: 0 }} src={`/media/person/${encodeURIComponent(id)}`} alt="" />
          <div>
            {editing ? (
              <div className="row">
                <input value={name} onChange={(e) => setName(e.target.value)} className="lib-select" style={{ margin: 0 }} autoFocus />
                <button className="btn primary small" onClick={rename}>
                  Save
                </button>
                <button className="btn small" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <h1>
                {p.name}{" "}
                <button className="btn small" onClick={() => setEditing(true)} title="Rename (writes to the Relate store)">
                  Rename
                </button>
              </h1>
            )}
            <div className="sub">
              {[p.relation, p.aliases?.length ? `aka ${p.aliases.join(", ")}` : null, `${p.photoCount ?? 0} photos`, p.firstSeen ? `${fmtDate(p.firstSeen)} – ${fmtDate(p.lastSeen)}` : null]
                .filter(Boolean)
                .join(" · ")}
            </div>
            {err ? <div className="error">{err}</div> : null}
          </div>
        </div>
        <button className="btn" onClick={() => navigate(`/demo/explore?id=${encodeURIComponent(id)}`)}>
          Show in graph
        </button>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div className="cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
          <div className="panel">
            <h3>Appears with</h3>
            {d.together.length === 0 ? <div className="muted">Nobody yet.</div> : null}
            {d.together
              .sort((a, b) => b.photos - a.photos)
              .map((t) => (
                <div key={t.id} className="row" style={{ marginBottom: 6, cursor: "pointer" }} onClick={() => navigate(`/people/${encodeURIComponent(t.id)}`)}>
                  <img className="avatar xs" src={`/media/person/${encodeURIComponent(t.id)}`} alt="" />
                  <span>{t.name}</span>
                  <span className="spacer" />
                  <span className="faint">
                    {t.photos} photos · {t.events} events
                  </span>
                </div>
              ))}
          </div>
          <div className="panel">
            <h3>Trips</h3>
            {d.trips.length === 0 ? <div className="muted">No trips.</div> : null}
            {d.trips.map((t) => (
              <div key={t.id} style={{ marginBottom: 4 }}>
                <a onClick={() => navigate(`/trips/${encodeURIComponent(t.id)}`)}>{t.name}</a>
              </div>
            ))}
            <h3 style={{ marginTop: 12 }}>Devices</h3>
            {d.devices.length === 0 ? <div className="muted">No phone attributed.</div> : null}
            {d.devices.map((x) => (
              <div key={x.name}>
                {x.name} <span className="faint">({x.evidence})</span>
              </div>
            ))}
          </div>
          <div className="panel">
            <h3>Ask about {p.isOwner ? "me" : p.name}</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {p.isOwner ? (
                <>
                  <a onClick={() => navigate(`/search?question=reunions`)}>Who haven't I photographed in a while?</a>
                  <a onClick={() => navigate(`/search?question=trip-roster`)}>Who came on each of my trips?</a>
                </>
              ) : (
                <>
                  <a onClick={() => navigate(`/search?question=places-never-with&person=${encodeURIComponent(p.name)}`)}>Places I go often, but never with {p.name}</a>
                  <a onClick={() => navigate(`/search?question=present-not-pictured&person=${encodeURIComponent(p.name)}`)}>Photos from trips {p.name} was on, without them in frame</a>
                </>
              )}
              {d.together[0] ? (
                <a onClick={() => navigate(`/search?question=how-connected&personA=${encodeURIComponent(p.name)}&personB=${encodeURIComponent([...d.together].sort((a, b) => a.photos - b.photos)[0].name)}`)}>
                  How is {p.isOwner ? "me" : p.name} connected to {[...d.together].sort((a, b) => a.photos - b.photos)[0].name}?
                </a>
              ) : null}
            </div>
          </div>
        </div>
        <section>
          <h3>Photos</h3>
          <PhotoGrid photos={photos} onOpen={openPhoto} groupByDay tile={130} />
        </section>
      </div>
    </>
  );
}
