/** A photo that appears in two libraries (a folder and its parent) must not break the build. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-overlap-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("overlapping libraries", () => {
  it("loads each photo once, into the library that sorts first", async () => {
    writeFixture(root, "a-holiday");
    writeFixture(root, "b-everything"); // same photo ids, as if ingested from the parent folder
    const { buildStore } = await import("../src/graph/build.js");
    const { rowsOf } = await import("../src/graph/relate.js");
    const logs: string[] = [];
    const { db } = await buildStore({ store: join(root, "s"), nameWithLlm: false, log: (m) => logs.push(m) });
    const conn = db.connect();
    const perLib = rowsOf(conn.query("MATCH (p:Photo) RETURN p.library AS lib, count(*) AS n ORDER BY lib"));
    expect(perLib).toEqual([{ lib: "a-holiday", n: 34 }]);
    expect(logs.join("\n")).toMatch(/skipping 34 photos already loaded/);
  });
});
