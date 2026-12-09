/**
 * End-to-end: synthetic ingest records -> real graph build -> real named queries on a Relate store.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-test-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
process.env.PHOTOGRAPH_CACHE_DIR = join(root, "cache", "openrouter");
// a key, but an API that refuses connections: embedding calls fail the way an outage would
process.env.OPENROUTER_API_KEY = "test-key";
process.env.OPENROUTER_BASE_URL = "http://127.0.0.1:1";

const { buildStore } = await import("../src/graph/build.js");
const { rowsOf } = await import("../src/graph/relate.js");
const { runNamedQuery } = await import("../src/queries/run.js");
const { search } = await import("../src/server/search.js");

let conn: import("../src/graph/relate.js").RelateConnection;
let counts: Record<string, number>;

beforeAll(async () => {
  writeFixture(root);
  const store = join(root, "test.rl");
  const built = await buildStore({ store, nameWithLlm: false, log: () => {} });
  counts = built.counts;
  conn = built.db.connect();
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("graph build", () => {
  it("creates the core node and relationship types", () => {
    for (const label of ["Photo", "Person", "Event", "Trip", "Place", "City", "Country", "Device", "Face", "Library"]) expect(counts[label], label).toBeGreaterThan(0);
    for (const rel of [":PART_OF", ":THEN", ":DEPICTS", ":OWNS", ":SHOT_WITH", ":TAKEN_AT", ":IN", ":APPEARS_WITH"]) expect(counts[rel], rel).toBeGreaterThan(0);
  });

  it("detects home and the Sydney trip", () => {
    const [row] = rowsOf(conn.query("MATCH (:Library {id: 'fx'})-[:HOME]->(c:City) RETURN c.name AS home"));
    expect(row.home).toBe("Melbourne");
    const trips = rowsOf(conn.query("MATCH (t:Trip {library: 'fx'}) RETURN t.destination AS d, t.days AS days"));
    expect(trips).toEqual([{ d: "Sydney", days: 3 }]);
  });

  it("attributes Grandma's Pixel to her from selfies, and the iPhone to me from usage", () => {
    const rows = rowsOf(conn.query("MATCH (p:Person)-[o:OWNS]->(d:Device) RETURN p.name AS who, d.name AS device ORDER BY who"));
    expect(rows).toEqual([
      { who: "Grandma", device: "Google Pixel 8" },
      { who: "Me", device: "Apple iPhone 15" },
    ]);
  });
});

describe("query 1: present but not pictured", () => {
  it("finds the trip sunset without Grandma, not the one with her", async () => {
    const run = await runNamedQuery(conn, "present-not-pictured", "fx", { person: "Grandma", photoId: "home-sunset", limit: 5 });
    const ids = run.rows.map((r: any) => r.photo.id);
    expect(ids[0]).toBe("beach-sunset");
    expect(ids).not.toContain("beach-grandma"); // she is in that one
    expect(ids).not.toContain("home-sunset");
    expect(ids).toContain("museum-1"); // she was behind the camera
    const how = Object.fromEntries(run.rows.map((r: any) => [r.photo.id, r.how]));
    expect(how["museum-1"]).toBe("their phone took it");
    expect(run.graph.nodes.length).toBeGreaterThan(0); // evidence paths come back for the graph view
  });
});

describe("query 4: what happened before", () => {
  it("finds the dinner the night before the museum", async () => {
    const run = await runNamedQuery(conn, "what-happened-before", "fx", { anchor: "museum", what: "dinner restaurant", direction: "before", withinHours: 36 });
    expect(run.rows.length).toBeGreaterThan(0);
    const r = run.rows[0] as any;
    expect(r.anchorEvent).toBeTruthy();
    expect(r.photos.map((p: any) => p.id)).toContain("dinner");
    expect(String(r.time)).toContain("2024-03-10");
  });

  it("looks forward with direction=after", async () => {
    const run = await runNamedQuery(conn, "what-happened-before", "fx", { anchor: "museum", what: "sunset", direction: "after", withinHours: 24 });
    expect(run.rows.flatMap((r: any) => r.photos.map((p: any) => p.id))).toContain("beach-sunset");
  });
});

describe("other queries", () => {
  it("near-here finds Grandma at Bondi when she hasn't been photographed since 2025", async () => {
    const run = await runNamedQuery(conn, "near-here-with-them", "fx", { lat: -33.8915, lon: 151.2767, radiusKm: 1, notSinceYear: 2025 });
    expect(run.rows.map((r: any) => r.person)).toContain("Grandma");
  });

  it("how-connected returns a shortest path", async () => {
    const run = await runNamedQuery(conn, "how-connected", "fx", { personA: "Me", personB: "Sam" });
    expect((run.rows[0] as any).hops).toBe(2);
  });

  it("world rolls photos up the place hierarchy", async () => {
    const run = await runNamedQuery(conn, "world", "fx", {});
    const country = run.rows.find((r: any) => r.level === "Country") as any;
    expect(country.name).toBe("Australia");
    expect(country.photos).toBe(34);
  });
});

describe("when the embedding API is unavailable", () => {
  it("search falls back to keyword results and says why", async () => {
    const r = await search(conn, "fx", "seafood dinner", "full");
    expect(r.semantic).toBe(false);
    expect(r.degraded).toBe("unavailable");
    expect(r.photos.map((p) => p.id)).toContain("dinner");
  });

  it("the search question falls back to full-text and still answers", async () => {
    const run = await runNamedQuery(conn, "search", "fx", { text: "museum", limit: 5 });
    expect(run.offline).toBe(true);
    expect(run.rows.length).toBeGreaterThan(0);
  });

  it("the search question fuses a vector ranking and a keyword ranking", async () => {
    const { QUERIES } = await import("../src/queries/catalog.js");
    const cypher = QUERIES.find((q) => q.name === "search")!.cypher;
    const sunsetVector = [1, 0.1, 0, 0, 0, 0, 0, 0]; // the fixture's "sunset" direction
    const run = rowsOf(conn.query(cypher, { library: "fx", text: "sunset", vector: sunsetVector, limit: 5 })) as any[];
    expect(run.length).toBeGreaterThan(0);
    expect(run[0].photo.id).toMatch(/sunset/); // best on both rankings
    const scores = run.map((r) => r.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(run.map((r) => r.photo.id)).size).toBe(run.length); // one row per photo, scores summed
  });

  it("with no key at all it degrades the same way", async () => {
    const key = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "";
    const r = await search(conn, "fx", "museum gallery", "full");
    process.env.OPENROUTER_API_KEY = key;
    expect(r.degraded).toBe("no-key");
    expect(r.photos.length).toBeGreaterThan(0);
  });
});
