/**
 * photoGRAPH API. One process embeds the Relate store (single writer) and serves:
 *   /api/*    JSON endpoints (library browsing, named queries, NL ask, Cypher console, graph expansion)
 *   /media/*  derived thumbnails, previews and face crops
 *   /*        the built web UI (web/dist) when present
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { Hono } from "hono";
import sharp from "sharp";
import { dataRoot } from "../ingest/pipeline.js";
import { embedText } from "../ingest/pipeline.js";
import { openStore, plain, rowsOf, type RelateConnection, type RelateDatabase } from "../graph/relate.js";
import { QUERIES } from "../queries/catalog.js";
import { graphOf, runNamedQuery, suggestDefaults } from "../queries/run.js";
import { ask } from "../llm/ask.js";
import { hasApiKey } from "../llm/openrouter.js";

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
  const db = openStore(opts.store, { readOnly: opts.readOnly });
  const conn = db.connect();
  const root = dataRoot();
  const app = new Hono();
  const q = (cypher: string, params: Record<string, unknown> = {}) => rowsOf(conn.query(cypher, params));

  app.onError((err, c) => {
    const e = err as Error & { code?: string; gqlStatus?: string };
    return c.json({ error: e.message, code: e.code ?? null }, 400);
  });

  // ---------- library ----------
  app.get("/api/libraries", (c) =>
    c.json(
      q(`MATCH (l:Library)
         OPTIONAL MATCH (l)-[:HOME]->(home:City)
         OPTIONAL MATCH (l)-[:OWNED_BY]->(me:Person)
         RETURN l.id AS id, l.name AS name, home.name AS home, me.name AS owner,
                COUNT { (l)<-[:IN_LIBRARY]-() } AS photos,
                COUNT { MATCH (p:Person {library: l.id}) RETURN p } AS people,
                COUNT { MATCH (t:Trip {library: l.id}) RETURN t } AS trips,
                COUNT { MATCH (e:Event {library: l.id}) RETURN e } AS events
         ORDER BY id`),
    ),
  );

  app.get("/api/stats", (c) => {
    const labels = q("MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS n ORDER BY n DESC");
    const rels = q("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC");
    const indexes = q("SHOW INDEXES YIELD name, type, labelsOrTypes, properties WHERE type <> 'LOOKUP' RETURN name, type, labelsOrTypes, properties");
    return c.json({ labels, rels, indexes, store: opts.store, readOnly: !!opts.readOnly, llm: hasApiKey() });
  });

  app.get("/api/photos", (c) => {
    const library = c.req.query("library") ?? "album1";
    const limit = Math.min(500, Number(c.req.query("limit") ?? 200));
    const before = c.req.query("before") ? Number(c.req.query("before")) : null;
    const person = c.req.query("person") ?? null;
    const place = c.req.query("place") ?? null;
    const event = c.req.query("event") ?? null;
    const trip = c.req.query("trip") ?? null;
    const tag = c.req.query("tag") ?? null;
    const rows = q(
      `MATCH (p:Photo {library: $library})
       WHERE ($before IS NULL OR coalesce(p.ts, 0) < $before)
         AND ($person IS NULL OR EXISTS { (p)-[:DEPICTS]->(:Person {id: $person}) })
         AND ($place IS NULL OR EXISTS { (p)-[:TAKEN_AT]->(:Place)-[:IN*0..4]->({id: $place}) } OR EXISTS { (p)-[:TAKEN_AT]->(:Place {id: $place}) })
         AND ($event IS NULL OR EXISTS { (p)-[:PART_OF]->(:Event {id: $event}) })
         AND ($trip IS NULL OR EXISTS { (p)-[:PART_OF]->(:Event)-[:PART_OF]->(:Trip {id: $trip}) })
         AND ($tag IS NULL OR EXISTS { (p)-[:TAGGED]->(:Tag {id: $tag}) })
       RETURN p.id AS id, p.thumb AS thumb, p.width AS width, p.height AS height, p.takenAt AS takenAt, coalesce(p.ts, 0) AS ts,
              p.caption AS caption, [(p)-[:TAKEN_AT]->(pl:Place) | pl.name][0] AS place,
              [(p)-[:PART_OF]->(e:Event) | e.name][0] AS event
       ORDER BY coalesce(p.ts, 0) DESC, p.id LIMIT $limit`,
      { library, limit, before, person, place, event, trip, tag },
    );
    return c.json(rows);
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

  app.get("/api/events", (c) => {
    const library = c.req.query("library") ?? "album1";
    return c.json(
      q(
        `MATCH (e:Event {library: $library})
         RETURN e.id AS id, e.name AS name, e.start AS start, e.photoCount AS photos, e.city AS city,
                [(e)<-[:PART_OF]-(p:Photo) | p.thumb][..3] AS thumbs,
                [(e)-[:PART_OF]->(t:Trip) | t.name][0] AS trip
         ORDER BY e.startTs DESC`,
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
    return c.json(await ask(conn, body.question, body.library ?? "album1"));
  });

  app.post("/api/cypher", async (c) => {
    const body = (await c.req.json()) as { query: string; params?: Record<string, unknown>; library?: string; embed?: string };
    const params: Record<string, unknown> = { library: body.library ?? "album1", ...(body.params ?? {}) };
    if (body.embed) params.vector = await embedText(body.embed);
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
  app.get("/media/face/:id", async (c) => {
    const id = c.req.param("id");
    const cacheDir = join(root, "derived", "faces");
    const out = join(cacheDir, `${id.replace(/[^a-zA-Z0-9:_-]/g, "")}.webp`.replace(/:/g, "_"));
    if (!existsSync(out)) {
      const row = q(`MATCH (p:Photo)-[:HAS_FACE]->(f:Face {id: $id}) RETURN p.preview AS preview, f.x AS x, f.y AS y, f.w AS w, f.h AS h`, { id })[0];
      if (!row) return c.json({ error: "no face" }, 404);
      const src = join(root, String(row.preview));
      const meta = await sharp(src).metadata();
      const W = meta.width ?? 1, H = meta.height ?? 1;
      const [x, y, w, h] = [row.x, row.y, row.w, row.h].map(Number);
      const pad = 0.35;
      const left = Math.max(0, Math.round((x - w * pad) * W));
      const top = Math.max(0, Math.round((y - h * pad) * H));
      const width = Math.min(W - left, Math.round(w * (1 + 2 * pad) * W));
      const height = Math.min(H - top, Math.round(h * (1 + 2 * pad) * H));
      const side = Math.max(1, Math.min(width, height));
      mkdirSync(cacheDir, { recursive: true });
      await sharp(src).extract({ left, top, width: side, height: side }).resize(160, 160).webp({ quality: 80 }).toFile(out);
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
    if (row?.face) return c.redirect(`/media/face/${encodeURIComponent(String(row.face))}`, 302);
    const initial = String(row?.name ?? "?").trim().charAt(0).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#0a84ff"/><text x="80" y="104" font-family="-apple-system,Helvetica,Arial" font-size="72" font-weight="600" text-anchor="middle" fill="#fff">${initial.replace(/[<&>]/g, "")}</text></svg>`;
    return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" } });
  });

  app.get("/media/*", (c) => {
    const rel = decodeURIComponent(c.req.path.slice("/media/".length));
    const p = safeJoin(root, rel);
    if (!p || !existsSync(p)) return c.json({ error: "not found" }, 404);
    return fileResponse(p, "public, max-age=604800, immutable");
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
