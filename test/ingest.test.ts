import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { slug } from "../src/ingest/run.js";
import { normTag } from "../src/ingest/tags.js";
import { listImages } from "../src/ingest/scan.js";

describe("ingest helpers", () => {
  it("makes library ids from folder names", () => {
    expect(slug("Summer Trip 2024!")).toBe("summer-trip-2024");
    expect(slug("Фото")).toBe("фото");
    expect(slug("写真 2024")).toBe("写真-2024");
    expect(slug("Фото")).not.toBe(slug("写真"));
    expect(slug("!!!")).toBe("library");
    expect(slug("album_1")).toBe("album-1");
  });
  it("normalises tags", () => {
    expect(normTag("  Night   Market ")).toBe("night market");
  });
  it("finds images recursively, ignoring dotfiles and other files", () => {
    const d = mkdtempSync(join(tmpdir(), "pg-scan-"));
    for (const f of ["a.jpg", "b.PNG", ".hidden.jpg", "notes.txt"]) writeFileSync(join(d, f), "x");
    expect(listImages(d).map((p) => p.split("/").pop())).toEqual(["a.jpg", "b.PNG"]);
    rmSync(d, { recursive: true });
  });
});
