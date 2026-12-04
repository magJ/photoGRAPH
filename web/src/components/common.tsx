import { Fragment, type ReactNode } from "react";
import { ChevronLeft, Minus, Plus } from "lucide-react";
import { fmtDate, media, type PhotoLite } from "../api";

const KW =
  /\b(MATCH|OPTIONAL|WHERE|RETURN|WITH|UNWIND|ORDER|BY|DESC|ASC|LIMIT|SKIP|CALL|UNION|AS|AND|OR|NOT|IN|IS|NULL|CASE|WHEN|THEN|ELSE|END|DISTINCT|EXISTS|COUNT|COLLECT|SEARCH|VECTOR|FULLTEXT|INDEX|FOR|SCORE|COMBINE|USING|WRRF|CONSTANT|WEIGHT|SHORTEST|ANY|ALL|TRUE|FALSE|CREATE|MERGE|SET)\b/;
const TOKEN = /(\/\/[^\n]*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(\$[A-Za-z_]\w*)|(:[A-Z][A-Za-z_]*)|\b([a-z][A-Za-z_]*\.[a-zA-Z_]+|[a-zA-Z_]+)(?=\()|\b([A-Za-z_]+)\b/g;

/** Tiny Cypher syntax highlighter. */
export function Cypher({ code }: { code: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  let i = 0;
  while ((m = TOKEN.exec(code))) {
    if (m.index > last) parts.push(code.slice(last, m.index));
    const [tok, cmt, str, param, lbl, fn, word] = m;
    const cls = cmt ? "cmt" : str ? "str" : param ? "param" : lbl ? "lbl" : fn ? "fn" : word && KW.test(word) && word === word.toUpperCase() ? "kw" : null;
    parts.push(cls ? <span key={i++} className={cls}>{tok}</span> : tok);
    last = m.index + tok.length;
  }
  parts.push(code.slice(last));
  return <pre className="cypher">{parts.map((p, k) => <Fragment key={k}>{p}</Fragment>)}</pre>;
}

export function PhotoGrid({
  photos,
  onOpen,
  groupByDay,
  tile,
  score,
}: {
  photos: PhotoLite[];
  onOpen: (id: string, list: string[]) => void;
  groupByDay?: boolean;
  tile?: number;
  score?: (p: PhotoLite) => string | null;
}) {
  const ids = photos.map((p) => p.id);
  const style = tile ? ({ "--tile": `${tile}px` } as React.CSSProperties) : undefined;
  if (!groupByDay) {
    return (
      <div className="grid" style={style}>
        {photos.map((p) => (
          <Tile key={p.id} p={p} onOpen={() => onOpen(p.id, ids)} score={score?.(p) ?? null} />
        ))}
      </div>
    );
  }
  const groups: { day: string; place: string | null; items: PhotoLite[] }[] = [];
  for (const p of photos) {
    const day = (p.takenAt ?? "").slice(0, 10) || "Undated";
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.items.push(p);
    else groups.push({ day, place: p.event ?? p.place ?? null, items: [p] });
  }
  return (
    <>
      {groups.map((g) => (
        <section key={g.day + g.items[0].id}>
          <div className="day-header" data-day={g.day}>
            <span className="d">{g.day === "Undated" ? g.day : fmtDate(g.day, { weekday: "short", day: "numeric", month: "long", year: "numeric" })}</span>
            {g.place ? <span className="muted">{g.place}</span> : null}
          </div>
          <div className="grid" style={style}>
            {g.items.map((p) => (
              <Tile key={p.id} p={p} onOpen={() => onOpen(p.id, ids)} score={score?.(p) ?? null} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function Tile({ p, onOpen, score }: { p: PhotoLite; onOpen: () => void; score: string | null }) {
  return (
    <div className="tile" onClick={onOpen} title={p.caption ?? ""}>
      <img src={media(p.thumb)} alt={p.caption ?? ""} loading="lazy" />
      {score ? <span className="score">{score}</span> : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="muted" style={{ padding: "40px 0", textAlign: "center" }}>{children}</div>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="muted" style={{ padding: 30 }}>
      <span className="spinner" /> {label}…
    </div>
  );
}

/** Tile-size slider with − / + steppers (Apple Photos style). */
export function ZoomSlider({ value, onChange, min = 90, max = 260 }: { value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const step = (d: number) => onChange(Math.max(min, Math.min(max, value + d)));
  return (
    <div className="zoom">
      <button className="zoom-btn" onClick={() => step(-30)} aria-label="Smaller thumbnails" disabled={value <= min}>
        <Minus size={14} strokeWidth={2} />
      </button>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Thumbnail size" />
      <button className="zoom-btn" onClick={() => step(30)} aria-label="Larger thumbnails" disabled={value >= max}>
        <Plus size={14} strokeWidth={2} />
      </button>
    </div>
  );
}

/** "‹ Collections"-style back link with an icon. */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="link back" onClick={onClick}>
      <ChevronLeft size={16} strokeWidth={2} /> {label}
    </button>
  );
}
