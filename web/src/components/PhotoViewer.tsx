import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fmtDate, fmtTime, get, media, post, type QueryResult } from "../api";
import { navigate } from "../router";

interface Face {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  person: { id: string; name: string; similarity: number; source: string } | null;
}

interface PhotoDetail {
  photo: Record<string, any>;
  event: { id: string; name: string; start: string; photoCount: number } | null;
  trip: { id: string; name: string; days: number } | null;
  place: { id: string; name: string; kind: string | null; address: string | null; location: any } | null;
  areas: { id: string; name: string; level: string }[];
  device: { id: string; name: string } | null;
  deviceOwner: { id: string; name: string } | null;
  ownerEvidence: string | null;
  faces: Face[];
  tags: string[];
  nextEvent: { id: string; name: string } | null;
  prevEvent: { id: string; name: string } | null;
  similar: { id: string; thumb: string; caption: string; similarity: number }[];
}

export function PhotoViewer({ id, list, library, onClose, onOpen }: { id: string; list: string[]; library: string; onClose: () => void; onOpen: (id: string, list?: string[]) => void }) {
  const [d, setD] = useState<PhotoDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hoverFace, setHoverFace] = useState<string | null>(null);
  const [whoTook, setWhoTook] = useState<QueryResult | null>(null);
  const [whoLoading, setWhoLoading] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    setD(null);
    setWhoTook(null);
    setErr(null);
    get<PhotoDetail>(`/api/photo/${encodeURIComponent(id)}`).then(setD, (e) => setErr(String(e.message ?? e)));
  }, [id]);

  const idx = list.indexOf(id);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && idx >= 0 && idx < list.length - 1) onOpen(list[idx + 1], list);
      if (e.key === "ArrowLeft" && idx > 0) onOpen(list[idx - 1], list);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idx, list, onClose, onOpen]);

  // fit the image into the stage so face boxes can be positioned in pixels
  useLayoutEffect(() => {
    const fit = () => {
      const el = stageRef.current;
      if (!el || !d) return;
      const W = el.clientWidth - 40, H = el.clientHeight - 40;
      const iw = d.photo.width || 4, ih = d.photo.height || 3;
      const s = Math.min(W / iw, H / ih);
      setBox({ w: Math.round(iw * s), h: Math.round(ih * s) });
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [d]);

  async function runWhoTook() {
    setWhoLoading(true);
    try {
      setWhoTook(await post<QueryResult>("/api/queries/who-took-this", { library, params: { photoId: id } }));
    } finally {
      setWhoLoading(false);
    }
  }

  const p = d?.photo;
  return (
    <div className="viewer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="stage" ref={stageRef} onClick={(e) => e.target === e.currentTarget && onClose()}>
        <button className="close" onClick={onClose} aria-label="Close">
          <X size={18} strokeWidth={2} />
        </button>
        {idx > 0 ? (
          <button className="nav" style={{ left: 14 }} onClick={() => onOpen(list[idx - 1], list)} aria-label="Previous">
            <ChevronLeft size={22} strokeWidth={2} />
          </button>
        ) : null}
        {idx >= 0 && idx < list.length - 1 ? (
          <button className="nav" style={{ right: 14 }} onClick={() => onOpen(list[idx + 1], list)} aria-label="Next">
            <ChevronRight size={22} strokeWidth={2} />
          </button>
        ) : null}
        {err ? <div className="error">{err}</div> : null}
        {p ? (
          <div style={{ position: "relative", width: box.w, height: box.h }}>
            <img src={media(p.preview)} alt={p.caption ?? ""} style={{ width: "100%", height: "100%", maxWidth: "none", maxHeight: "none" }} />
            {d!.faces.map((f) => (
              <div
                key={f.id}
                className="facebox"
                style={{
                  left: `${f.x * 100}%`,
                  top: `${f.y * 100}%`,
                  width: `${f.w * 100}%`,
                  height: `${f.h * 100}%`,
                  opacity: hoverFace === null || hoverFace === f.id ? 1 : 0.25,
                  borderColor: f.person ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.35)",
                  borderStyle: f.person ? "solid" : "dashed",
                }}
                onMouseEnter={() => setHoverFace(f.id)}
                onMouseLeave={() => setHoverFace(null)}
              >
                {f.person ? <span>{f.person.name}</span> : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <aside className="info">
        {!d ? (
          <div className="muted">
            <span className="spinner" /> Loading…
          </div>
        ) : (
          <>
            <div className="info-section">
              <h2>{fmtDate(p!.takenAt, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h2>
              <div className="muted">
                {fmtTime(p!.takenAt)} · {p!.file}
              </div>
              {p!.caption ? <p style={{ marginBottom: 0 }}>{p!.caption}</p> : null}
            </div>

            {d.place || d.areas.length ? (
              <div className="info-section">
                <h3>Place</h3>
                {d.place ? (
                  <div style={{ fontWeight: 600 }}>
                    <a onClick={() => go(`/photos?place=${encodeURIComponent(d.place!.id)}`)}>{d.place.name}</a>
                  </div>
                ) : null}
                <div className="crumbs">
                  {[...d.areas].reverse().map((a, i) => (
                    <span key={a.id}>
                      {i ? <ChevronRight size={11} strokeWidth={2} style={{ verticalAlign: -1, marginRight: 2 }} /> : null}
                      <a onClick={() => go(`/photos?place=${encodeURIComponent(a.id)}`)} title={a.level}>
                        {a.name}
                      </a>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {d.event ? (
              <div className="info-section">
                <h3>Event</h3>
                <a style={{ fontWeight: 600 }} onClick={() => go(`/photos?event=${encodeURIComponent(d.event!.id)}`)}>
                  {d.event.name}
                </a>
                <div className="muted">{d.event.photoCount} photos</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 6 }}>
                  {d.prevEvent ? (
                    <a onClick={() => go(`/photos?event=${encodeURIComponent(d.prevEvent!.id)}`)}><ArrowLeft size={13} strokeWidth={2} style={{ verticalAlign: -2 }} /> before: {d.prevEvent.name}</a>
                  ) : null}
                  {d.nextEvent ? (
                    <a onClick={() => go(`/photos?event=${encodeURIComponent(d.nextEvent!.id)}`)}><ArrowRight size={13} strokeWidth={2} style={{ verticalAlign: -2 }} /> after: {d.nextEvent.name}</a>
                  ) : null}
                </div>
                {d.trip ? (
                  <div style={{ marginTop: 6 }}>
                    Part of <a onClick={() => go(`/trips/${encodeURIComponent(d.trip!.id)}`)}>{d.trip.name}</a>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="info-section">
              <h3>People</h3>
              {d.faces.length === 0 ? <div className="muted">No faces detected.</div> : null}
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {d.faces.map((f) => (
                  <div key={f.id} className="row" onMouseEnter={() => setHoverFace(f.id)} onMouseLeave={() => setHoverFace(null)}>
                    <img className="avatar sm" src={`/media/face/${encodeURIComponent(f.id)}`} alt="" />
                    {f.person ? (
                      <a onClick={() => go(`/people/${encodeURIComponent(f.person!.id)}`)}>{f.person.name}</a>
                    ) : (
                      <span className="muted">Unrecognised face</span>
                    )}
                    <span className="spacer" />
                    {f.person ? <span className="faint" title="how this face was matched">{f.person.source === "label" ? "tagged" : `${Math.round(f.person.similarity * 100)}% match`}</span> : null}
                  </div>
                ))}
              </div>
            </div>

            <div className="info-section camera-section">
              <h3>Camera</h3>
              <div className="kv">
                <span className="k">Device</span>
                <span>{d.device?.name ?? "unknown"}{p!.selfie ? " · front camera" : ""}</span>
                <span className="k">Owner</span>
                <span>{d.deviceOwner ? `${d.deviceOwner.name} (${d.ownerEvidence})` : <span className="muted">not inferred</span>}</span>
              </div>
              <div style={{ marginTop: 8 }}>
                <button className="btn small" onClick={runWhoTook} disabled={whoLoading}>
                  {whoLoading ? "Asking the graph…" : "Who took this?"}
                </button>
              </div>
              {whoTook ? (
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }} className="fade-in">
                  {whoTook.rows.length === 0 ? <div className="muted">No candidates.</div> : null}
                  {whoTook.rows.map((r, i) => (
                    <div key={i}>
                      <b>{r.person}</b> <span className="faint">score {r.score}</span>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {[r.selfie, r.ownsDevice ? `owns ${r.ownsDevice}` : null, r.photosOfThemAtThisEvent ? `${r.photosOfThemAtThisEvent} photos of them at this event` : null, r.photosWithPeopleInFrame ? `${r.photosWithPeopleInFrame} photos with ${r.inFrame?.join(", ")}` : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                  ))}
                  <span className="faint">Relate: {whoTook.elapsedMs?.toFixed(1)} ms</span>
                </div>
              ) : null}
            </div>

            {d.tags.length ? (
              <div className="info-section">
                <h3>Tags</h3>
                <div className="chips">
                  {d.tags.slice(0, 30).map((t) => (
                    <a key={t} className="chip" onClick={() => go(`/photos?tag=${encodeURIComponent(t)}`)}>
                      {t}
                    </a>
                  ))}
                </div>
                {p!.text ? (
                  <div className="muted" style={{ marginTop: 6 }}>
                    Text in photo: “{p!.text}”
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="info-section">
              <h3>Looks similar</h3>
              <div className="strip">
                {d.similar.map((s) => (
                  <img key={s.id} src={media(s.thumb)} title={`${s.caption} (${s.similarity})`} onClick={() => onOpen(s.id, d.similar.map((x) => x.id))} alt="" />
                ))}
              </div>
            </div>

            <div className="info-section row">
              <button className="btn" onClick={() => go(`/demo/explore?id=${encodeURIComponent(id)}`)}>
                Show in graph
              </button>
              <button className="btn" onClick={() => go(`/search?question=present-not-pictured&photoId=${encodeURIComponent(id)}`)}>
                Like this, with someone…
              </button>
            </div>
          </>
        )}
      </aside>
    </div>
  );

  function go(path: string) {
    onClose();
    navigate(path);
  }
}
