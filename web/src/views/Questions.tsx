import { useEffect, useMemo, useState } from "react";
import { get, media, post, type NamedQuery, type PhotoLite, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Loading } from "../components/common";
import { ResultView } from "../components/ResultView";
import { navigate } from "../router";

interface PersonOpt {
  id: string;
  name: string;
  isOwner: boolean;
}

export function QuestionsView({ library, openPhoto, name, query }: ViewProps & { name?: string; query: URLSearchParams }) {
  const [queries, setQueries] = useState<NamedQuery[] | null>(null);
  const [people, setPeople] = useState<PersonOpt[]>([]);
  useEffect(() => {
    get<NamedQuery[]>("/api/queries", { library }).then(setQueries);
    get<PersonOpt[]>("/api/people", { library }).then(setPeople);
  }, [library]);
  if (!queries) return <Loading />;
  const q = queries.find((x) => x.name === name) ?? queries[0];
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Questions</h1>
          <div className="sub">photoGRAPH can answer queries that a regular photo app can't, because the answer isn't in any one photo. Each one is a single Cypher query in Relate.</div>
        </div>
      </header>
      <div className="content q-layout">
        <div className="q-list">
          {queries.map((x) => (
            <div key={x.name} className={`q-item ${x.name === q.name ? "active" : ""}`} onClick={() => navigate(`/questions/${x.name}`)}>
              <div className="t">{x.title}</div>
              <div className="q">{x.question}</div>
            </div>
          ))}
        </div>
        <QueryRunner key={`${q.name}|${library}|${query.toString()}`} q={q} library={library} people={people} openPhoto={openPhoto} initial={query} />
      </div>
    </>
  );
}

function QueryRunner({ q, library, people, openPhoto, initial }: { q: NamedQuery; library: string; people: PersonOpt[]; openPhoto: ViewProps["openPhoto"]; initial: URLSearchParams }) {
  const [params, setParams] = useState<Record<string, unknown>>(() => {
    const p: Record<string, unknown> = { ...q.defaults };
    for (const spec of q.params) if (initial.get(spec.name)) p[spec.name] = initial.get(spec.name);
    return p;
  });
  const [result, setResult] = useState<QueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setErr(null);
    try {
      setResult(await post<QueryResult>(`/api/queries/${q.name}`, { library, params }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div className="panel">
        <h2>{q.title}</h2>
        <p className="muted" style={{ margin: "6px 0 12px" }}>
          {q.description}
        </p>
        <div className="form">
          {q.params.map((spec) => (
            <div className="field" key={spec.name}>
              <label>{spec.label}</label>
              {spec.type === "person" ? (
                <select value={String(params[spec.name] ?? "")} onChange={(e) => setParams({ ...params, [spec.name]: e.target.value })}>
                  {people.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name}
                      {p.isOwner ? " (me)" : ""}
                    </option>
                  ))}
                </select>
              ) : spec.type === "photo" ? (
                <div className="row">
                  {params[spec.name] ? <PhotoThumb id={String(params[spec.name])} /> : null}
                  <button className="btn small" onClick={() => setPicking(spec.name)}>
                    Choose…
                  </button>
                </div>
              ) : (
                <input
                  value={String(params[spec.name] ?? "")}
                  onChange={(e) => setParams({ ...params, [spec.name]: e.target.value })}
                  style={{ width: spec.type === "number" || spec.type === "year" ? 90 : 220 }}
                  onKeyDown={(e) => e.key === "Enter" && run()}
                />
              )}
            </div>
          ))}
          <button className="btn primary" onClick={run} disabled={running}>
            {running ? "Running…" : "Run"}
          </button>
        </div>
        <div className="chips" style={{ marginTop: 12 }}>
          {q.features.map((f) => (
            <span key={f} className="chip accent">
              {f}
            </span>
          ))}
        </div>
      </div>
      {err ? <div className="error">{err}</div> : null}
      {running && !result ? <Loading label="Querying Relate" /> : null}
      {result?.offline ? (
        <div className="chip" style={{ alignSelf: "flex-start" }}>
          Semantic search isn't available (no API key, or the service can't be reached), so these are keyword matches only.
        </div>
      ) : null}
      {result ? <ResultView result={result} onOpenPhoto={openPhoto} features={q.features} /> : null}
      {picking ? (
        <PhotoPicker
          library={library}
          onPick={(id) => {
            setParams({ ...params, [picking]: id });
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      ) : null}
    </div>
  );
}

function PhotoThumb({ id }: { id: string }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    get<{ photo: { thumb: string } }>(`/api/photo/${encodeURIComponent(id)}`).then((d) => setThumb(d.photo.thumb), () => setThumb(null));
  }, [id]);
  return thumb ? <img src={media(thumb)} alt="" style={{ width: 34, height: 34, objectFit: "cover", borderRadius: 6 }} /> : <code>{id}</code>;
}

function PhotoPicker({ library, onPick, onClose }: { library: string; onPick: (id: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<PhotoLite[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<PhotoLite[]>("/api/photos", { library, limit: 120 }).then(setPhotos);
  }, [library]);
  async function search() {
    if (!text.trim()) return;
    setBusy(true);
    const r = await post<QueryResult>("/api/queries/search", { library, params: { text, limit: 60 } });
    setPhotos(r.rows.map((x) => x.photo));
    setBusy(false);
  }
  const list = useMemo(() => photos.filter(Boolean), [photos]);
  return (
    <div className="viewer" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel" style={{ width: "min(900px, 92vw)", maxHeight: "85vh", overflow: "auto", background: "var(--bg)" }}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2>Choose a photo</h2>
          <span className="spacer" />
          <input placeholder="Search, e.g. sunset, hotpot, cat…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} className="lib-select" style={{ margin: 0, width: 260 }} />
          <button className="btn" onClick={search} disabled={busy}>
            {busy ? "…" : "Search"}
          </button>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="grid" style={{ ["--tile" as any]: "110px" }}>
          {list.map((p) => (
            <div key={p.id} className="tile" onClick={() => onPick(p.id)} title={p.caption ?? ""}>
              <img src={media(p.thumb)} alt="" loading="lazy" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
