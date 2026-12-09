/**
 * photoGRAPH API. One process embeds the Relate store (single writer) and serves:
 *   /api/*    JSON endpoints (library browsing, named queries, NL ask, Cypher console, graph expansion)
 *   /media/*  derived thumbnails, previews and face crops (redirects to a shared bucket when images aren't local)
 *   /*        the built web UI (web/dist) when present
 */
import { existsSync, readFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { Hono } from "hono";
import { dataRoot } from "../ingest/pipeline.js";
import { embedText } from "../ingest/pipeline.js";
import { openStore, plain, rowsOf, type RelateConnection, type RelateDatabase } from "../graph/relate.js";
import { QUERIES } from "../queries/catalog.js";
import { graphOf, runNamedQuery, suggestDefaults } from "../queries/run.js";
import { deletePhoto } from "../graph/delete.js";
import { ask } from "../llm/ask.js";
import { hasApiKey } from "../llm/openrouter.js";
import { datasetInfo } from "./datasets.js";
import { cropFace, faceFileName, facesDir } from "./faces.js";
import { mediaBase } from "./media.js";
import { startup } from "./startup.js";
import { search } from "./search.js";

export interface AppOptions {
  store: string;
  readOnly?: boolean;
  webDist?: string;
}

const MIME: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function safeJoin(base: string, rel: string): string | null {
  const p = resolve(base, normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  return p.startsWith(resolve(base)) ? p : null;
}

function fileResponse(path: string, cache = "public, max-age=86400"): Response {
  const ext = path.slice(path.lastIndexOf("."));
  return new Response(readFileSync(path), { headers: { "Content-Type": MIME[ext] ?? "application/octet-stream", "Cache-Control": cache } });
}

export function createApp(opts: AppOptions): { app: Hono; db: RelateDatabase; conn: RelateConnection } {
  const opened = performance.now();
  const db = openStore(opts.store, { readOnly: opts.readOnly });
  const conn = db.connect();
  startup.openStoreMs = Math.round(performance.now() - opened);
  const root = dataRoot();
  const app = new Hono();
  const q = (cypher: string, params: Record<string, unknown> = {}) => rowsOf(conn.query(cypher, params));

  app.onError((err, c) => {
    const e = err as Error & { code?: string; gqlStatus?: string };
    return c.json({ error: e.message, code: e.code ?? null }, 400);
  });

  // ---------- library ----------
  app.get("/api/libraries", (c) => {
    const rows = q(`MATCH (l:Library)
         OPTIONAL MATCH (l)-[:HOME]->(home:City)
         OPTIONAL MATCH (l)-[:OWNED_BY]->(me:Person)
         RETURN l.id AS id, l.name AS name, home.name AS home, me.name AS owner,
                COUNT { (l)<-[:IN_LIBRARY]-() } AS photos,
                COUNT { MATCH (p:Person {library: l.id}) RETURN p } AS people,
                COUNT { MATCH (t:Trip {library: l.id}) RETURN t } AS trips,
                COUNT { MATCH (e:Event {library: l.id}) RETURN e } AS events
         ORDER BY id`);
    return c.json(
      rows.map((l) => ({
        ...l,
        ...datasetInfo(l.id as string),
        // a handful of stable, varied photos for the dataset picker
        covers: q(
          `MATCH (p:Photo {library: $library})
           WHERE p.thumb IS NOT NULL AND NOT coalesce(p.selfie, false)
             AND NONE(t IN coalesce(p.mediaTypes, []) WHERE t IN ['Screenshots', 'Documents'])
           RETURN p.thumb AS thumb ORDER BY p.id LIMIT 4`,
          { library: l.id },
        ).map((r) => r.thumb),
      })),
    );
  });

  app.get("/api/stats", (c) => {
    const labels = q("MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS n ORDER BY n DESC");
    const rels = q("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC");
    const indexes = q("SHOW INDEXES YIELD name, type, labelsOrTypes, properties WHERE type <> 'LOOKUP' RETURN name, type, labelsOrTypes, properties");
    return c.json({ labels, rels, indexes, store: opts.store, readOnly: !!opts.readOnly, llm: hasApiKey() });
  });

  // the timeline, optionally filtered by one graph entity; starts from that entity when given
  app.get("/api/photos", (c) => {
    const qp = (k: string) => c.req.query(k) ?? null;
    const library = qp("library") ?? "album1";
    const limit = Math.min(500, Number(qp("limit") ?? 200));
    const before = qp("before") ? Number(qp("before")) : null;
    const params: Record<string, unknown> = { library, limit, before };
    let match = "MATCH (p:Photo {library: $library})";
    const filters: [string, string][] = [
      ["person", "MATCH (:Person|Pet {id: $person})<-[:DEPICTS]-(p:Photo)"],
      ["pet", "MATCH (:Pet {id: $pet})<-[:DEPICTS]-(p:Photo)"],
      ["event", "MATCH (:Event {id: $event})<-[:PART_OF]-(p:Photo)"],
      ["trip", "MATCH (:Trip {id: $trip})<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo)"],
      ["tag", "MATCH (:Tag {id: $tag})<-[:TAGGED]-(p:Photo {library: $library})"],
      ["category", "MATCH (:Category {id: $category})<-[:IN_CATEGORY]-(p:Photo {library: $library})"],
      ["mediaType", "MATCH (p:Photo {library: $library}) WHERE $mediaType IN p.mediaTypes"],
      ["place", "MATCH (area {id: $place})<-[:IN*0..4]-(:Place)<-[:TAKEN_AT]-(p:Photo {library: $library})"],
    ];
    for (const [k, m] of filters)
      if (qp(k)) {
        params[k] = qp(k);
        match = m;
        break;
      }
    const rows = q(
      `${match}
       WITH DISTINCT p WHERE $before IS NULL OR coalesce(p.ts, 0) < $before
       WITH p ORDER BY coalesce(p.ts, 0) DESC, p.id LIMIT $limit
       OPTIONAL MATCH (p)-[:PART_OF]->(e:Event)
       RETURN p.id AS id, p.thumb AS thumb, p.width AS width, p.height AS height, p.takenAt AS takenAt, coalesce(p.ts, 0) AS ts,
              p.caption AS caption, e.name AS event, e.city AS place`,
      params,
    );
    return c.json(rows);
  });

  // month-by-month index of the library, for the Years / Months views and the scrubber
  app.get("/api/timeline", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(
      q(
        `MATCH (p:Photo {library: $library}) WHERE p.ts IS NOT NULL
         WITH p.year AS year, p.month AS month, p ORDER BY p.ts DESC
         WITH year, month, collect(p) AS ps
         WITH year, month, size(ps) AS count, ps[0].ts AS lastTs, ps[toInteger(size(ps) / 2)] AS cover,
              [x IN ps[..60] | x.id] AS sample
         OPTIONAL MATCH (e:Event {library: $library}) WHERE e.date.year = year AND e.date.month = month
         WITH year, month, count, lastTs, cover, e ORDER BY e.photoCount DESC
         WITH year, month, count, lastTs, cover, collect(e.name)[..3] AS highlights, collect(DISTINCT e.city)[..3] AS cities
         RETURN year, month, count, lastTs + 1 AS before, cover.thumb AS cover, highlights, cities
         ORDER BY year DESC, month DESC`,
        { library },
      ),
    );
  });

  // everything the Collections page shows, in one round trip
  app.get("/api/collections", (c) => {
    const library = c.req.query("library") ?? "album1";
    const one = (cypher: string) => q(cypher, { library });
    const people = one(
      `MATCH (p:Person {library: $library}) WHERE coalesce(p.photoCount, 0) > 0
       RETURN p.id AS id, p.name AS name, p.relation AS relation, p.isOwner AS isOwner, p.anonymous AS anonymous, p.photoCount AS photos, 'person' AS kind
       ORDER BY p.isOwner DESC, p.anonymous, p.photoCount DESC`,
    );
    const pets = one(
      `MATCH (p:Pet {library: $library})
       RETURN p.id AS id, p.name AS name, p.species AS relation, false AS isOwner, false AS anonymous, p.photoCount AS photos, 'pet' AS kind,
              [(p)<-[:DEPICTS]-(ph:Photo) | ph.thumb][0] AS cover
       ORDER BY p.photoCount DESC`,
    );
    const trips = one(
      `MATCH (t:Trip {library: $library})
       RETURN t.id AS id, t.name AS name, t.start AS start, t.days AS days,
              [(t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo) | p.thumb][..3] AS thumbs,
              COUNT { (t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(:Photo) } AS photos
       ORDER BY t.startTs DESC`,
    );
    const places = one(
      `MATCH (p:Photo {library: $library})-[:TAKEN_AT]->(:Place)-[:IN*1..2]->(c:City)
       WITH c, count(p) AS photos, collect(p.thumb)[0] AS cover
       RETURN c.id AS id, c.name AS name, photos, cover ORDER BY photos DESC LIMIT 12`,
    );
    const mediaTypes = one(
      `MATCH (p:Photo {library: $library}) UNWIND p.mediaTypes AS mt
       WITH mt, count(p) AS n, collect(p.thumb)[0] AS cover
       RETURN mt AS name, n AS photos, cover ORDER BY photos DESC`,
    );
    const categories = one(
      `MATCH (c:Category)<-[:IN_CATEGORY]-(p:Photo {library: $library})
       WITH c, count(p) AS n, collect(p)[..40] AS ps
       WITH c, n, [x IN ps WHERE x.peopleCount = 0 | x.thumb] + [x IN ps | x.thumb] AS thumbs
       RETURN c.id AS id, c.name AS name, c.icon AS icon, n AS photos, thumbs[0] AS cover, thumbs[..12] AS thumbs ORDER BY c.order`,
    );
    return c.json({ people, pets, trips, places, mediaTypes, categories });
  });

  // Deleting is off unless the server was started with PHOTOGRAPH_ALLOW_DELETE=1 (and the store is writable)
  const canDelete = () => process.env.PHOTOGRAPH_ALLOW_DELETE === "1" && !opts.readOnly;
  app.get("/api/config", (c) => c.json({ canDelete: canDelete() }));
  app.delete("/api/photo/:id", (c) => {
    if (!canDelete()) return c.json({ error: "Deleting is turned off. Start the server with PHOTOGRAPH_ALLOW_DELETE=1 (and not read-only)." }, 403);
    const gone = deletePhoto(conn, c.req.param("id"), root);
    return gone ? c.json({ deleted: c.req.param("id"), ...gone }) : c.json({ error: "not found" }, 404);
  });

  app.get("/api/photo/:id", (c) => {
    const id = c.req.param("id");
    const row = q(
      `MATCH (p:Photo {id: $id})
       OPTIONAL MATCH (p)-[:PART_OF]->(e:Event)
       OPTIONAL MATCH (e)-[:PART_OF]->(t:Trip)
       OPTIONAL MATCH (p)-[:TAKEN_AT]->(pl:Place)
       OPTIONAL MATCH (p)-[:SHOT_WITH]->(d:Device)
       OPTIONAL MATCH (d)<-[own:OWNS]-(owner:Person)
       RETURN p {.*, embedding: null, searchText: null} AS photo,
              e {.id, .name, .start, .end, .photoCount} AS event,
              t {.id, .name, .days} AS trip,
              pl {.id, .name, .kind, .address, .location} AS place,
              [(pl)-[:IN*1..4]->(a) | {id: a.id, name: a.name, level: labels(a)[0]}] AS areas,
              d {.id, .name} AS device, owner {.id, .name} AS deviceOwner, own.evidence AS ownerEvidence,
              [(p)-[:HAS_FACE]->(f:Face) | {id: f.id, x: f.x, y: f.y, w: f.w, h: f.h, score: f.score,
                 person: [(f)-[o:OF]->(who:Person) | {id: who.id, name: who.name, similarity: o.similarity, source: o.source}][0]}] AS faces,
              [(p)-[:TAGGED]->(tg:Tag) | tg.name] AS tags,
              [(p)-[:PART_OF]->(:Event)-[:THEN]->(nx:Event) | nx {.id, .name}][0] AS nextEvent,
              [(p)-[:PART_OF]->(:Event)<-[:THEN]-(pv:Event) | pv {.id, .name}][0] AS prevEvent`,
      { id },
    )[0];
    if (!row) return c.json({ error: "not found" }, 404);
    const similar = q(
      `MATCH (ref:Photo {id: $id})
       MATCH (p:Photo) SEARCH p IN (VECTOR INDEX photo_embedding FOR ref.embedding WHERE p.library = ref.library LIMIT 13) SCORE AS s
       WHERE p <> ref
       RETURN p.id AS id, p.thumb AS thumb, p.caption AS caption, round(s * 1000) / 1000 AS similarity`,
      { id },
    );
    return c.json({ ...row, similar });
  });

  app.get("/api/search", async (c) => {
    const library = c.req.query("library") ?? "album1";
    const mode = c.req.query("mode") === "full" ? "full" : "instant";
    return c.json(await search(conn, library, c.req.query("q") ?? "", mode));
  });

  // a photo with interesting connections for the guided tour: a few faces (not a crowd), 2+ named, not a selfie,
  // a place, an event, ideally on a trip
  app.get("/api/demo-photo", (c) => {
    const library = c.req.query("library") ?? "album1";
    const pick = (minPeople: number) =>
      q(
        `MATCH (p:Photo {library: $library})-[:DEPICTS]->(x:Person) WHERE NOT x.anonymous
         WITH p, count(x) AS people
         WHERE people >= $minPeople AND NOT coalesce(p.selfie, false) AND COUNT { (p)-[:HAS_FACE]->() } <= 6
         MATCH (p)-[:PART_OF]->(e:Event)
         MATCH (p)-[:TAKEN_AT]->(:Place)
         OPTIONAL MATCH (e)-[:PART_OF]->(t:Trip)
         RETURN p.id AS id
         ORDER BY t IS NULL, people DESC, e.photoCount DESC LIMIT 1`,
        { library, minPeople },
      )[0];
    return c.json({ id: (pick(2) ?? pick(1))?.id ?? null });
  });

  app.get("/api/pet/:id", (c) => {
    const row = q(
      `MATCH (p:Pet {id: $id})
       RETURN p {.*} AS pet, [(p)<-[:DEPICTS]-(ph:Photo)-[:DEPICTS]->(who:Person) | who.name] AS withPeople`,
      { id: c.req.param("id") },
    )[0];
    if (!row) return c.json({ error: "not found" }, 404);
    const counts = new Map<string, number>();
    for (const n of row.withPeople as string[]) counts.set(n, (counts.get(n) ?? 0) + 1);
    return c.json({ ...row, withPeople: [...counts].sort((a, b) => b[1] - a[1]).map(([name, photos]) => ({ name, photos })) });
  });

  app.get("/api/people", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(
      q(
        `MATCH (p:Person {library: $library})
         OPTIONAL MATCH (p)<-[o:OF]-(f:Face)
         WITH p, f, o ORDER BY o.similarity DESC, f.w * f.h DESC
         WITH p, collect(f)[0] AS cover
         RETURN p.id AS id, p.name AS name, p.relation AS relation, p.aliases AS aliases, p.isOwner AS isOwner, p.anonymous AS anonymous,
                coalesce(p.photoCount, 0) AS photos, p.firstSeen AS firstSeen, p.lastSeen AS lastSeen, cover.id AS face,
                [(p)-[:OWNS]->(d:Device) | d.name] AS devices
         ORDER BY isOwner DESC, anonymous, photos DESC`,
        { library },
      ),
    );
  });

  app.get("/api/person/:id", (c) => {
    const id = c.req.param("id");
    const row = q(
      `MATCH (p:Person {id: $id})
       RETURN p {.*} AS person,
              [(p)-[w:APPEARS_WITH]-(o:Person) | {id: o.id, name: o.name, photos: w.photos, events: w.events, last: w.last}] AS together,
              [(p)-[own:OWNS]->(d:Device) | {name: d.name, evidence: own.evidence}] AS devices,
              [(p)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(e:Event) | e {.id, .name, .date}] AS events,
              [(p)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(t:Trip) | t {.id, .name}] AS trips`,
      { id },
    )[0];
    if (!row) return c.json({ error: "not found" }, 404);
    const dedupe = (xs: any[]) => [...new Map(xs.map((x) => [x.id, x])).values()];
    return c.json({ ...row, events: dedupe(row.events as any[]), trips: dedupe(row.trips as any[]) });
  });

  app.patch("/api/person/:id", async (c) => {
    if (opts.readOnly) return c.json({ error: "store is read-only" }, 403);
    const body = (await c.req.json()) as { name?: string; relation?: string };
    const name = String(body.name ?? "").trim();
    if (!name) return c.json({ error: "name required" }, 400);
    const rows = q(`MATCH (p:Person {id: $id}) SET p.name = $name, p.anonymous = false RETURN p.id AS id, p.name AS name`, { id: c.req.param("id"), name });
    db.checkpoint();
    return c.json(rows[0] ?? { error: "not found" });
  });

  app.get("/api/places", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(
      q(
        `MATCH (pl:Place {library: $library})
         RETURN pl.id AS id, pl.name AS name, pl.kind AS kind, pl.location AS location, pl.photoCount AS photos,
                [(pl)-[:IN*1..2]->(c:City) | c.name][0] AS city,
                [(pl)<-[:TAKEN_AT]-(p:Photo) | p.thumb][0] AS thumb,
                COUNT { (pl)<-[:AT]-(:Event) } AS visits
         ORDER BY photos DESC`,
        { library },
      ),
    );
  });

  app.get("/api/trips", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(
      q(
        `MATCH (t:Trip {library: $library})
         RETURN t.id AS id, t.name AS name, t.start AS start, t.end AS end, t.days AS days, t.cities AS cities,
                [(t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo) | p.thumb][..4] AS thumbs,
                size([(t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(p:Photo) | p]) AS photos,
                reduce(acc = [], n IN [(t)<-[:PART_OF]-(:Event)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(who:Person) WHERE NOT who.isOwner | who.name] |
                  CASE WHEN n IN acc THEN acc ELSE acc + n END) AS people
         ORDER BY t.startTs DESC`,
        { library },
      ),
    );
  });

  // ---------- queries ----------
  app.get("/api/queries", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(QUERIES.map((qq) => ({ ...qq, defaults: suggestDefaults(conn, library, qq) })));
  });

  app.post("/api/queries/:name", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { library?: string; params?: Record<string, unknown> };
    const run = await runNamedQuery(conn, c.req.param("name"), body.library ?? "album1", body.params ?? {});
    return c.json(run);
  });

  app.post("/api/ask", async (c) => {
    const body = (await c.req.json()) as { library?: string; question: string };
    try {
      return c.json(await ask(conn, body.question, body.library ?? "album1"));
    } catch (e) {
      const m = (e as Error).message;
      // the language-model service is the only thing Ask needs that might be missing
      if (/OpenRouter|OPENROUTER|budget/i.test(m))
        return c.json({ error: /No OPENROUTER_API_KEY/.test(m) ? "Asking new questions needs an OpenRouter API key (see the README). The example questions still work." : "Ask can't reach the language-model service right now. Search and everything else still work." }, 503);
      throw e;
    }
  });

  app.post("/api/cypher", async (c) => {
    const body = (await c.req.json()) as { query: string; params?: Record<string, unknown>; library?: string; embed?: string };
    const params: Record<string, unknown> = { library: body.library ?? "album1", ...(body.params ?? {}) };
    if (body.embed) params.vector = await embedText(body.embed, { attempts: 2, timeoutMs: 15_000 });
    const t0 = performance.now();
    // the console is read-only even when the store is writable
    if (/\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV)\b/i.test(body.query.replace(/'[^']*'|"[^"]*"/g, "")))
      return c.json({ error: "The console runs read-only queries." }, 400);
    const result = conn.query(body.query, params);
    return c.json({ columns: result.columns, rows: rowsOf(result), graph: graphOf(result), elapsedMs: result.consume?.().elapsedMs ?? performance.now() - t0 });
  });

  app.get("/api/schema", (c) => {
    const result = conn.query("CALL db.schema.visualization()");
    return c.json(plain(result.rows[0]));
  });

  // expand a node's neighbourhood for the graph explorer
  app.get("/api/graph/expand", (c) => {
    const id = c.req.query("id");
    const limit = Math.min(200, Number(c.req.query("limit") ?? 60));
    const result = conn.query(
      `MATCH (n) WHERE elementId(n) = $id OR n.id = $id
       MATCH path = (n)-[r]-(m)
       WHERE NOT m:Tag OR $tags
       RETURN path LIMIT $limit`,
      { id, limit, tags: c.req.query("tags") === "1" },
    );
    return c.json(graphOf(result));
  });

  // ---------- media ----------
  // Thumbnails, previews and face crops can come from a public bucket (see media.ts). Its object keys are the paths
  // under data/ (derived/thumbs/xx/id.webp) plus derived/faces/<name>.webp, so every media URL here redirects there.
  const remote = mediaBase(root);
  const c302 = (url: string) => new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "public, max-age=86400" } });
  const remoteFace = (faceId: string) => `${remote}/derived/faces/${faceFileName(faceId)}`;

  app.get("/media/face/:id", async (c) => {
    const id = c.req.param("id");
    if (remote) return c302(remoteFace(id));
    const out = join(facesDir(root), faceFileName(id));
    if (!existsSync(out)) {
      const row = q(`MATCH (p:Photo)-[:HAS_FACE]->(f:Face {id: $id}) RETURN p.preview AS preview, f.x AS x, f.y AS y, f.w AS w, f.h AS h`, { id })[0];
      if (!row) return c.json({ error: "no face" }, 404);
      await cropFace(join(root, String(row.preview)), { x: Number(row.x), y: Number(row.y), w: Number(row.w), h: Number(row.h) }, out);
    }
    return fileResponse(out);
  });

  // a person's avatar: their best face crop, else an initial
  app.get("/media/person/:id", (c) => {
    const id = c.req.param("id");
    const row = q(
      `MATCH (p:Person {id: $id}) OPTIONAL MATCH (p)<-[o:OF]-(f:Face)
       WITH p, f, o ORDER BY o.source = 'label' DESC, o.similarity DESC, f.w * f.h DESC
       RETURN p.name AS name, collect(f.id)[0] AS face`,
      { id },
    )[0];
    if (row?.face) return remote ? c302(remoteFace(String(row.face))) : c.redirect(`/media/face/${encodeURIComponent(String(row.face))}`, 302);
    const initial = String(row?.name ?? "?").trim().charAt(0).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#0a84ff"/><text x="80" y="104" font-family="-apple-system,Helvetica,Arial" font-size="72" font-weight="600" text-anchor="middle" fill="#fff">${initial.replace(/[<&>]/g, "")}</text></svg>`;
    return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" } });
  });

  app.get("/media/*", (c) => {
    const rel = decodeURIComponent(c.req.path.slice("/media/".length));
    if (remote) return c302(`${remote}/${rel.split("/").map(encodeURIComponent).join("/")}`);
    const p = safeJoin(root, rel);
    if (!p || !existsSync(p)) return c.json({ error: "not found" }, 404);
    return fileResponse(p, "public, max-age=604800, immutable");
  });

  app.get("/health", (c) => {
    // how long this process has been up and how much of that was opening the store (for timing cold starts)
    c.header("X-Startup-Uptime-Ms", String(Math.round(process.uptime() * 1000)));
    c.header("X-Process-Rss-Mb", String(Math.round(process.memoryUsage().rss / 1048576))); // to size the container
    c.header("X-Startup-Open-Store-Ms", String(startup.openStoreMs));
    c.header("X-Startup-Imports-Ms", String(startup.importsDoneMs));
    c.header("X-Startup-App-Ready-Ms", String(startup.appReadyMs));
    return c.text("ok");
  });

  // ---------- web UI ----------
  const dist = opts.webDist ?? join(process.cwd(), "web", "dist");
  app.get("*", (c) => {
    if (!existsSync(dist)) return c.text("photoGRAPH API is running. Build the UI with `npm -w web run build`, or run `npm run dev`.", 200);
    const p = safeJoin(dist, c.req.path === "/" ? "index.html" : c.req.path.slice(1));
    if (p && existsSync(p) && !p.endsWith("/")) return fileResponse(p, p.endsWith("index.html") ? "no-cache" : "public, max-age=3600");
    return fileResponse(join(dist, "index.html"), "no-cache");
  });

  return { app, db, conn };
}
