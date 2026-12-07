import { CornerDownLeft, Hash, MapPin, Search, Sparkles, X } from "lucide-react";
import { CATEGORY_ICONS, Ico, QUESTION_ICONS, STROKE } from "../icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { get, media, post, type NamedQuery, type PhotoLite, type QueryResult } from "../api";
import type { ViewProps } from "../App";
import { Answer } from "../components/Answer";
import { PhotoGrid } from "../components/common";
import { navigate } from "../router";
import examples from "../ask-examples.json";

interface Entity {
  kind: string;
  id: string;
  name: string;
  sub: string | null;
  thumb: string | null;
  photos: number | null;
}
interface SearchResult {
  degraded: "no-key" | "unavailable" | null;
  text: string;
  semantic: boolean;
  vectorSource: string | null;
  entities: Entity[];
  photos: (PhotoLite & { score: number })[];
  elapsedMs: number;
}
interface PersonOpt {
  id: string;
  name: string;
  isOwner: boolean;
  anonymous: boolean;
  relation: string | null;
  photos: number;
}

const QUESTION = /^(who|what|where|when|which|why|how|show|find|did|do|does|is|are|was|were|list|count|photos? (of|from|with|taken)|pictures? of)\b|\?$/i;
export const looksLikeQuestion = (t: string) => QUESTION.test(t.trim()) || t.trim().split(/\s+/).length >= 6;

/** A ready-to-run graph question with a plain-English sentence. */
interface Suggestion {
  key: string;
  query: string;
  sentence: string;
  params: Record<string, unknown>;
  thumb?: string | null;
  }

function sentenceFor(q: NamedQuery, p: Record<string, unknown>, me: string | null): { sentence: string } | null {
  const name = (x: unknown) => (x === me ? "me" : String(x ?? "someone"));
  switch (q.name) {
    case "present-not-pictured":
      return { sentence: `Photos like this one from trips ${name(p.person)} was on, even when they're not in them` };
    case "who-took-this":
      return { sentence: "Who took this photo?" };
    case "what-happened-before":
      return { sentence: `What did we eat before the ${p.anchor ?? "museum"}?` };
    case "bridges":
      return { sentence: "Who connects friends who've never been photographed together?" };
    case "social-graph":
      return { sentence: "Who appears in photos with whom?" };
    case "traditions":
      return { sentence: "Where do we go at the same time every year?" };
    case "near-here-with-them":
      return { sentence: `Who did I photograph near home that I haven't seen since ${p.notSinceYear}?` };
    case "how-connected":
      return { sentence: `How is ${name(p.personA)} connected to ${name(p.personB)}?` };
    case "places-never-with":
      return p.person === me ? null : { sentence: `Places I go often, but never with ${name(p.person)}` };
    case "trip-roster":
      return { sentence: "Who came on each trip, including who was behind the camera?" };
    case "find-face":
      return { sentence: "Where else does this face appear?" };
    case "reunions":
      return { sentence: "Who haven't I photographed in a while?" };
    case "world":
      return { sentence: "Where in the world were my photos taken?" };
    default:
      return null;
  }
}

export function SearchView({ library, openPhoto, query }: ViewProps & { query: URLSearchParams }) {
  const [text, setText] = useState(query.get("q") ?? "");
  const [res, setRes] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [queries, setQueries] = useState<NamedQuery[]>([]);
  const [people, setPeople] = useState<PersonOpt[]>([]);
  const [answer, setAnswer] = useState<{ kind: "ask" | "question"; title: string; result: QueryResult; query?: NamedQuery; params?: Record<string, unknown> } | null>(null);
  const [thinking, setThinking] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    get<NamedQuery[]>("/api/queries", { library }).then(setQueries);
    get<PersonOpt[]>("/api/people", { library }).then(setPeople);
  }, [library]);

  // deep links: /search?question=name&param=value, /search?ask=..., /search?q=...
  useEffect(() => {
    const qn = query.get("question");
    const ask = query.get("ask");
    if (qn && queries.length) {
      setText("");
      const q = queries.find((x) => x.name === qn);
      if (q) {
        // only what the link says; the server fills in the rest around it
        const params: Record<string, unknown> = {};
        for (const p of q.params) if (query.get(p.name)) params[p.name] = query.get(p.name);
        void runQuestion(q, params);
      }
    } else if (ask) {
      setText(ask);
      void runAsk(ask);
    } else if (query.get("q")) {
      setText(query.get("q")!);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString(), queries.length]);

  // search as you type: instant on each keystroke, full (semantic) when typing pauses
  useEffect(() => {
    const t = text.trim();
    if (!t) {
      setRes(null);
      return;
    }
    const my = ++seq.current;
    const instant = setTimeout(async () => {
      setSearching(true);
      const r = await get<SearchResult>("/api/search", { library, q: t, mode: "instant" }).catch(() => null);
      if (my === seq.current && r) setRes(r);
      setSearching(false);
      if (r && !r.semantic && !looksLikeQuestion(t)) {
        const f = await get<SearchResult>("/api/search", { library, q: t, mode: "full" }).catch(() => null);
        if (my === seq.current && f) setRes(f);
      }
    }, 90);
    return () => clearTimeout(instant);
  }, [text, library]);

  const me = people.find((p) => p.isOwner)?.name ?? null;
  const suggestions: Suggestion[] = useMemo(() => {
    const out: Suggestion[] = [];
    for (const q of queries) {
      if (q.name === "search") continue;
      const s = sentenceFor(q, q.defaults, me);
      if (s) out.push({ key: q.name, query: q.name, params: q.defaults, ...s });
    }
    return out;
  }, [queries, me]);

  // questions about the entities you're typing
  const related: Suggestion[] = useMemo(() => {
    if (!res) return [];
    const out: Suggestion[] = [];
    const byName = (n: string) => queries.find((q) => q.name === n);
    for (const e of res.entities.slice(0, 3)) {
      if (e.kind === "Person") {
        const isMe = e.name === me;
        const other = people.find((p) => !p.isOwner && !p.anonymous && p.name !== e.name)?.name;
        const ppp = byName("present-not-pictured");
        if (ppp) out.push({ key: `ppp-${e.id}`, query: ppp.name, params: { person: e.name }, sentence: `Photos from trips ${isMe ? "I was" : `${e.name} was`} on, without ${isMe ? "me" : "them"} in frame` });
        if (!isMe && byName("places-never-with")) out.push({ key: `pnw-${e.id}`, query: "places-never-with", params: { person: e.name, minVisits: 3 }, sentence: `Places I go often, but never with ${e.name}` });
        if (byName("how-connected")) out.push({ key: `hc-${e.id}`, query: "how-connected", params: { personA: e.name, personB: isMe ? other : me }, sentence: `How is ${isMe ? "me" : e.name} connected to ${isMe ? other : "me"}?` });
      }
      if (e.kind === "Event" && byName("what-happened-before")) {
        const word = text.trim().split(/\s+/)[0];
        out.push({ key: `wb-${e.id}`, query: "what-happened-before", params: { anchor: word, what: "dinner restaurant food meal", direction: "before", withinHours: 36 }, sentence: `What did we eat before the ${word}?` });
        out.push({ key: `wa-${e.id}`, query: "what-happened-before", params: { anchor: word, what: "", direction: "after", withinHours: 24 }, sentence: `What did we do after the ${word}?` });
      }
    }
    return out.slice(0, 4);
  }, [res, queries, people, me, text]);

  async function runQuestion(q: NamedQuery, params: Record<string, unknown>, title?: string) {
    setErr(null);
    setThinking(title ?? q.title);
    try {
      const result = await post<QueryResult>(`/api/queries/${q.name}`, { library, params });
      // title from the parameters the server actually used (it fills in defaults)
      const used = { ...(result.params ?? {}), ...params };
      setAnswer({ kind: "question", title: sentenceFor(q, used, me)?.sentence ?? title ?? q.title, result, query: q, params: used });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setThinking(null);
    }
  }

  async function runAsk(question: string) {
    setErr(null);
    setThinking(question);
    try {
      const result = await post<QueryResult>("/api/ask", { library, question });
      const last = result.attempts?.[result.attempts.length - 1];
      if (last?.error) setErr(`I couldn't turn that into a working query. ${last.error.slice(0, 160)}`);
      setAnswer({ kind: "ask", title: question, result });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setThinking(null);
    }
  }

  function submit() {
    const t = text.trim();
    if (!t) return;
    if (looksLikeQuestion(t)) void runAsk(t);
    else inputRef.current?.blur();
  }

  const isQ = text.trim() && looksLikeQuestion(text);
  return (
    <>
      <header className="main-header search-header">
        <div className="search-box">
          <span className="search-ico"><Search size={19} strokeWidth={STROKE} /></span>
          <input
            ref={inputRef}
            placeholder="Search photos, people, places… or ask a question"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setAnswer(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            autoFocus
          />
          {text ? (
            <button className="clear" onClick={() => (setText(""), setAnswer(null), inputRef.current?.focus())} aria-label="Clear">
              <X size={12} strokeWidth={2.25} />
            </button>
          ) : null}
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 22 }}>
        {isQ && !answer && !thinking ? (
          <button className="ask-row fade-in" onClick={() => runAsk(text.trim())}>
            <span className="sparkle"><Sparkles size={17} strokeWidth={STROKE} /></span>
            <span>
              Answer “<b>{text.trim()}</b>”
            </span>
            <span className="spacer" />
            <span className="faint small"><CornerDownLeft size={14} strokeWidth={STROKE} /></span>
          </button>
        ) : null}

        {thinking ? (
          <div className="thinking">
            <span className="spinner" /> {answer ? "Updating" : "Finding the answer to"} “{thinking}”…
          </div>
        ) : null}
        {err ? <div className="error">{err}</div> : null}

        {answer ? (
          <Answer
            title={answer.title}
            subtitle={answer.kind === "ask" ? answer.result.explanation : undefined}
            lead={answer.params?.photoId ? <span className="row small muted"><PhotoThumb id={String(answer.params.photoId)} /> {answer.query?.name === "present-not-pictured" ? "looks like this" : "this photo"}</span> : undefined}
            result={answer.result}
            onOpenPhoto={openPhoto}
            features={answer.query?.features}
            advancedExtra={
              answer.kind === "question" && answer.query ? (
                <>
                <div className="muted small">{answer.query.description}</div>
                <ParamForm q={answer.query} params={answer.params ?? {}} people={people} onRun={(p) => runQuestion(answer.query!, p, answer.title)} />
                </>
              ) : answer.result.attempts && answer.result.attempts.length > 1 ? (
                <div className="muted small">{answer.result.attempts.length - 1} repaired attempt(s); Relate's error messages were fed back to the model ({answer.result.model}).</div>
              ) : (
                <div className="muted small">Written by {answer.result.model}.{answer.result.embed ? ` Visual part embedded as $vector: “${answer.result.embed}”.` : ""}</div>
              )
            }
          />
        ) : null}

        {res && text.trim() ? (
          <>
            {res.entities.length ? (
              <section>
                <div className="entity-row">
                  {res.entities.slice(0, 6).map((e) => (
                    <button key={e.id} className="entity" onClick={() => openEntity(e)}>
                      {e.kind === "Person" ? (
                        <img className="avatar xs" src={`/media/person/${encodeURIComponent(e.id)}`} alt="" />
                      ) : e.thumb ? (
                        <img className="ethumb" src={media(e.thumb)} alt="" />
                      ) : (
                        <span className="ethumb ico">{e.kind === "Category" ? <Ico icon={CATEGORY_ICONS[e.name] ?? Hash} size={14} /> : <MapPin size={14} strokeWidth={STROKE} />}</span>
                      )}
                      <span className="ename">
                        <b>{e.name}</b>
                        <span className="faint small">{e.sub ?? e.kind.toLowerCase()}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {related.length && !answer ? (
              <div className="suggest-row">
                {related.map((s) => (
                  <button key={s.key} className="suggest" onClick={() => runSuggestion(s)}>
                    <Ico icon={QUESTION_ICONS[s.query]} size={15} /> {s.sentence}
                  </button>
                ))}
              </div>
            ) : null}
            <section>
              <div className="section-head">
                <h3 style={{ margin: 0 }}>
                  Photos{" "}
                  <span className="faint" style={{ textTransform: "none", fontWeight: 400 }}>
                    {res.semantic
                      ? "· by what they look like and what's in them"
                      : res.degraded
                        ? `· matching words only (${res.degraded === "no-key" ? "no embedding API key set" : "the embedding service isn't reachable"})`
                        : searching
                          ? ""
                          : "· matching words (looking deeper…)"}
                  </span>
                </h3>
                <span className="faint small">{Math.round(res.elapsedMs)} ms</span>
              </div>
              {res.photos.length ? <PhotoGrid photos={res.photos} onOpen={openPhoto} tile={130} /> : <div className="muted">No photos match.</div>}
            </section>
          </>
        ) : null}

        {!text.trim() && !answer && !thinking ? (
          <>
            <section>
              <h3>Questions only your photo graph can answer</h3>
              <div className="q-cards">
                {suggestions.map((s) => (
                  <button key={s.key} className="q-card" onClick={() => runSuggestion(s)}>
                    <span className="q-ico"><Ico icon={QUESTION_ICONS[s.query]} size={20} /></span>
                    <span>{s.sentence}</span>
                    {s.params.photoId ? <PhotoThumb id={String(s.params.photoId)} /> : null}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <h3>Or just ask</h3>
              <div className="examples">
                {((examples as Record<string, string[]>)[library] ?? []).map((x) => (
                  <button key={x} onClick={() => (setText(x), runAsk(x))}>
                    {x}
                  </button>
                ))}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </>
  );

  function runSuggestion(s: Suggestion) {
    const q = queries.find((x) => x.name === s.query);
    if (q) void runQuestion(q, s.params, s.sentence);
  }

  function openEntity(e: Entity) {
    const id = encodeURIComponent(e.id);
    if (e.kind === "Person") navigate(`/people/${id}`);
    else if (e.kind === "Pet") navigate(`/pets/${id}`);
    else if (e.kind === "Trip") navigate(`/trips/${id}`);
    else if (e.kind === "Event") navigate(`/photos?event=${id}`);
    else if (e.kind === "Category") navigate(`/photos?category=${id}`);
    else navigate(`/photos?place=${id}`);
  }
}

function PhotoThumb({ id }: { id: string }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    get<{ photo: { thumb: string } }>(`/api/photo/${encodeURIComponent(id)}`).then((d) => setThumb(d.photo.thumb), () => setThumb(null));
  }, [id]);
  return thumb ? <img className="q-thumb" src={media(thumb)} alt="" /> : null;
}

/** Parameter editing for a named question (lives behind "Advanced"). */
function ParamForm({ q, params, people, onRun }: { q: NamedQuery; params: Record<string, unknown>; people: PersonOpt[]; onRun: (p: Record<string, unknown>) => void }) {
  const [p, setP] = useState(params);
  return (
    <div className="form" style={{ marginBottom: 10 }}>
      {q.params
        .filter((s) => s.type !== "photo")
        .map((s) => (
          <div className="field" key={s.name}>
            <label>{s.label}</label>
            {s.type === "person" ? (
              <select value={String(p[s.name] ?? "")} onChange={(e) => setP({ ...p, [s.name]: e.target.value })}>
                {people
                  .filter((x) => !x.anonymous)
                  .map((x) => (
                    <option key={x.id} value={x.name}>
                      {x.name}
                    </option>
                  ))}
              </select>
            ) : (
              <input value={String(p[s.name] ?? "")} onChange={(e) => setP({ ...p, [s.name]: e.target.value })} style={{ width: s.type === "number" || s.type === "year" ? 80 : 200 }} />
            )}
          </div>
        ))}
      <button className="btn small primary" onClick={() => onRun(p)}>
        Run again
      </button>
    </div>
  );
}
