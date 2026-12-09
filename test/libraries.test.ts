/** Disabled libraries keep their data but stay out of the store. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-libs-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("disabled libraries", () => {
  it("are skipped by build, and come back when enabled", async () => {
    const { disabledLibraries, enabledLibraries, loadRecords, setLibraryEnabled } = await import("../src/ingest/pipeline.js");
    const { buildStore } = await import("../src/graph/build.js");
    const { rowsOf } = await import("../src/graph/relate.js");
    writeFixture(root, "keep");
    writeFixture(root, "off");
    setLibraryEnabled("off", false, root);
    expect(disabledLibraries(root)).toEqual(["off"]);
    expect(enabledLibraries(root)).toEqual(["keep"]);
    expect(loadRecords("off", root).length).toBeGreaterThan(0); // data is still there

    const { db } = await buildStore({ store: join(root, "s.rl"), nameWithLlm: false, log: () => {} });
    expect(rowsOf(db.connect().query("MATCH (l:Library) RETURN l.id AS id"))).toEqual([{ id: "keep" }]);

    setLibraryEnabled("off", true, root);
    expect(enabledLibraries(root)).toEqual(["keep", "off"]);
  });
});
