import { describe, expect, it } from "vitest";
import { luceneQuery } from "../src/server/search.js";
import { categoriesFor, mediaTypesFor } from "../src/graph/categories.js";
import type { PhotoRecord } from "../src/ingest/pipeline.js";

describe("search query building", () => {
  it("boosts exact words and prefixes the last one", () => {
    expect(luceneQuery("red bicy")).toBe("red^2 bicy^2 bicy*");
  });
  it("adds fuzzy terms for names and drops stop words and Lucene syntax", () => {
    expect(luceneQuery("the Nanjing (trip)", true)).toBe("nanjing^2 nanjing~1 trip^2 trip* trip~1");
  });
  it("returns null for nothing searchable", () => {
    expect(luceneQuery("  ?? ")).toBeNull();
  });
});

type Over = Omit<Partial<PhotoRecord>, "vision"> & { vision?: Partial<NonNullable<PhotoRecord["vision"]>> };
const rec = (over: Over): PhotoRecord =>
  ({
    id: "x",
    library: "l",
    file: "x.jpg",
    relPath: "x.jpg",
    srcPath: "x.jpg",
    ...over,
    vision: {
      caption: "",
      scene: "",
      setting: "outdoor",
      place_type: "other",
      time_of_day: "day",
      weather: "",
      objects: [],
      activities: [],
      tags: [],
      visible_text: [],
      landmark: null,
      food: [],
      animals: [],
      people_count: 0,
      people: [],
      photo_kind: "photo",
      mood: "",
      ...(over.vision ?? {}),
    },
  }) as PhotoRecord;

describe("categories and media types", () => {
  it("puts a hotpot dinner in Food & Drink and a sunset beach in two categories", () => {
    expect(categoriesFor(rec({ vision: { food: ["hotpot"], tags: ["dinner"] } }))).toContain("Food & Drink");
    const beach = categoriesFor(rec({ vision: { tags: ["beach", "sunset"], time_of_day: "golden hour" } }));
    expect(beach).toEqual(expect.arrayContaining(["Beach & Water", "Sunsets & Sky"]));
  });
  it("doesn't categorise screenshots", () => {
    expect(categoriesFor(rec({ vision: { photo_kind: "screenshot", tags: ["food"] } }))).toEqual([]);
  });
  it("detects selfies and panoramas", () => {
    expect(mediaTypesFor(rec({}), true)).toContain("Selfies");
    expect(mediaTypesFor(rec({ width: 4000, height: 1200 }), false)).toContain("Panoramas");
    expect(mediaTypesFor(rec({ width: 4000, height: 3000 }), false)).toEqual([]);
  });
});
