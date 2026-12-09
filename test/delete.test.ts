/**
 * Deleting a photo: gone from the store, its record and images removed, logged, and never reloaded by build or ingest.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-delete-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
process.env.PHOTOGRAPH_CACHE_DIR = join(root, "cache", "openrouter");
delete process.env.OPENROUTER_API_KEY;

const { buildStore } = await import("../src/graph/build.js");
const { deletePhoto } = await import("../src/graph/delete.js");
const { rowsOf } = await import("../src/graph/relate.js");
const { deletedIds, deletedLogPath, loadRecords, recordDir } = await import("../src/ingest/pipeline.js");

let conn: import("../src/graph/relate.js").RelateConnection;
const q = (c: string, p: Record<string, unknown> = {}) => rowsOf(conn.query(c, p)) as any[];

beforeAll(async () => {
  writeFixture(root);
  conn = (await buildStore({ store: join(root, "test.rl"), nameWithLlm: false, log: () => {} })).db.connect();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("delete photo", () => {
  it("removes it from the store, recounts neighbours, logs it, and later loads skip it", () => {
    const before = q("MATCH (p:Photo {library: 'fx'}) RETURN count(p) AS n")[0].n;
    const events = q("MATCH (:Photo {id: 'museum-1'})-[:PART_OF]->(e:Event) RETURN e.id AS id, e.photoCount AS n")[0];
    expect(existsSync(join(recordDir("fx", root), "museum-1.json"))).toBe(true);

    expect(deletePhoto(conn, "museum-1", root)).toMatchObject({ library: "fx" });

    expect(q("MATCH (p:Photo {library: 'fx'}) RETURN count(p) AS n")[0].n).toBe(before - 1);
    expect(q("MATCH (p:Photo {id: 'museum-1'}) RETURN p")).toHaveLength(0);
    expect(q("MATCH (e:Event {id: $id}) RETURN e.photoCount AS n", { id: events.id })[0].n).toBe(events.n - 1);
    expect(existsSync(join(recordDir("fx", root), "museum-1.json"))).toBe(false);

    const log = readFileSync(deletedLogPath(root), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ id: "museum-1", library: "fx" });
    expect(log[0].deletedAt).toBeTruthy();
    expect(deletedIds(root).has("museum-1")).toBe(true);
    expect(loadRecords("fx", root).some((r) => r.id === "museum-1")).toBe(false);
  });

  it("returns null for a photo that doesn't exist", () => {
    expect(deletePhoto(conn, "nope", root)).toBeNull();
  });
});
