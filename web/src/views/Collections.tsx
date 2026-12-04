import { useEffect, useState, type ReactNode } from "react";
import { fmtDate, get, media } from "../api";
import type { ViewProps } from "../App";
import { Loading } from "../components/common";
import { navigate } from "../router";

interface Who {
  id: string;
  name: string;
  relation: string | null;
  isOwner: boolean;
  anonymous: boolean;
  photos: number;
  kind: "person" | "pet";
  cover?: string;
}
interface Collections {
  people: Who[];
  pets: Who[];
  trips: { id: string; name: string; start: string; days: number; thumbs: string[]; photos: number }[];
  places: { id: string; name: string; photos: number; cover: string }[];
  mediaTypes: { name: string; photos: number; cover: string }[];
  categories: { id: string; name: string; icon: string; photos: number; cover: string; thumbs?: string[] }[];
}

export const MEDIA_ICONS: Record<string, string> = { Selfies: "🤳", Panoramas: "🌄", Screenshots: "📱", Documents: "📄" };

export function avatarUrl(w: Pick<Who, "id" | "kind" | "cover">): string {
  return w.kind === "pet" && w.cover ? media(w.cover) : `/media/person/${encodeURIComponent(w.id)}`;
}

/** Apple-Photos-style collections: People & Pets, Memories (trips), Places, Media Types, Categories. */
export function CollectionsView({ library }: ViewProps) {
  const [c, setC] = useState<Collections | null>(null);
  useEffect(() => {
    get<Collections>("/api/collections", { library }).then(setC);
  }, [library]);
  if (!c) return <Loading />;
  // distinct covers across categories
  const usedCovers = new Set<string>();
  for (const k of c.categories) {
    const pick = (k.thumbs ?? [k.cover]).find((t) => t && !usedCovers.has(t)) ?? k.cover;
    usedCovers.add(pick);
    k.cover = pick;
  }
  const named = c.people.filter((p) => !p.anonymous);
  // interleave so pets show up in the strip, not only after every person
  const who = [...named.slice(0, 8), ...c.pets.slice(0, 4), ...named.slice(8), ...c.pets.slice(4), ...c.people.filter((p) => p.anonymous)];
  return (
    <>
      <header className="main-header">
        <div>
          <h1>Collections</h1>
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 30 }}>
        <Section title="People & Pets" count={who.length} onAll={() => navigate("/collections/people")}>
          <div className="hscroll">
            {who.slice(0, 14).map((p) => (
              <div key={p.id} className="person mini" onClick={() => navigate(p.kind === "pet" ? `/pets/${encodeURIComponent(p.id)}` : `/people/${encodeURIComponent(p.id)}`)}>
                <img className="avatar" src={avatarUrl(p)} alt="" loading="lazy" />
                <div className="n ellipsis">{p.name}</div>
                <div className="muted small">{p.kind === "pet" ? p.relation : p.relation ?? `${p.photos} photos`}</div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Trips" count={c.trips.length} onAll={() => navigate("/trips")}>
          <div className="hscroll">
            {c.trips.slice(0, 10).map((t) => (
              <div key={t.id} className="card overlay wide" onClick={() => navigate(`/trips/${encodeURIComponent(t.id)}`)}>
                <img src={media(t.thumbs[0])} alt="" loading="lazy" />
                <div className="overlay-text">
                  <div className="big-t">{t.name.replace(/, \w+ \d{4}$/, "")}</div>
                  <div className="small">
                    {fmtDate(t.start, { month: "short", year: "numeric" })} · {t.days} day{t.days === 1 ? "" : "s"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Places" count={c.places.length} onAll={() => navigate("/places")}>
          <div className="hscroll">
            {c.places.map((p) => (
              <div key={p.id} className="card overlay" onClick={() => navigate(`/photos?place=${encodeURIComponent(p.id)}`)}>
                <img src={media(p.cover)} alt="" loading="lazy" />
                <div className="overlay-text">
                  <div className="big-t">{p.name}</div>
                  <div className="small">{p.photos} photos</div>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Categories" count={c.categories.length}>
          <div className="tiles-grid">
            {c.categories.map((k) => (
              <div key={k.id} className="card overlay sq" onClick={() => navigate(`/photos?category=${encodeURIComponent(k.id)}`)}>
                <img src={media(k.cover)} alt="" loading="lazy" />
                <div className="overlay-text">
                  <div className="big-t">
                    {k.icon} {k.name}
                  </div>
                  <div className="small">{k.photos}</div>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Media Types" count={c.mediaTypes.length}>
          <div className="list-rows">
            {c.mediaTypes.map((m) => (
              <div key={m.name} className="list-row" onClick={() => navigate(`/photos?mediaType=${encodeURIComponent(m.name)}`)}>
                <span className="ico-lg">{MEDIA_ICONS[m.name] ?? "▦"}</span>
                <span>{m.name}</span>
                <span className="spacer" />
                <span className="muted">{m.photos}</span>
                <span className="faint">›</span>
              </div>
            ))}
          </div>
        </Section>
      </div>
    </>
  );
}

function Section({ title, count, onAll, children }: { title: string; count?: number; onAll?: () => void; children: ReactNode }) {
  return (
    <section>
      <div className="section-head">
        <h2>{title}</h2>
        {onAll ? (
          <button className="link" onClick={onAll}>
            See all{count ? ` (${count})` : ""} ›
          </button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** Full People & Pets grid. */
export function PeopleAndPetsView({ library }: ViewProps) {
  const [c, setC] = useState<Collections | null>(null);
  useEffect(() => {
    get<Collections>("/api/collections", { library }).then(setC);
  }, [library]);
  if (!c) return <Loading />;
  const groups: [string, Who[]][] = [
    ["People", c.people.filter((p) => !p.anonymous)],
    ["Pets", c.pets],
    ["Unnamed faces", c.people.filter((p) => p.anonymous)],
  ];
  return (
    <>
      <header className="main-header">
        <div>
          <button className="link" onClick={() => navigate("/collections")}>
            ‹ Collections
          </button>
          <h1>People & Pets</h1>
          <div className="sub">Faces are found and recognised on this machine. Pets are told apart by their markings.</div>
        </div>
      </header>
      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        {groups
          .filter(([, xs]) => xs.length)
          .map(([label, xs]) => (
            <section key={label}>
              <h3>{label}</h3>
              <div className="people">
                {xs.map((p) => (
                  <div key={p.id} className="person" onClick={() => navigate(p.kind === "pet" ? `/pets/${encodeURIComponent(p.id)}` : `/people/${encodeURIComponent(p.id)}`)}>
                    <img className="avatar" src={avatarUrl(p)} alt="" loading="lazy" />
                    <div className="n ellipsis">{p.name}</div>
                    <div className="muted">
                      {p.relation ? `${p.relation} · ` : ""}
                      {p.photos} photos
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
      </div>
    </>
  );
}
