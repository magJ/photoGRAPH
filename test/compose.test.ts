import { describe, expect, it } from "vitest";
import { composeQueryVector } from "../src/server/compose.js";

const unit = (i: number) => Array.from({ length: 4 }, (_, k) => (k === i ? 1 : 0));
const vocab = { cat: unit(0), car: unit(1), "night market": unit(2), "hotel room": unit(3) };

describe("composeQueryVector", () => {
  it("uses a single known word as-is", () => {
    expect(composeQueryVector("cat", vocab)?.vector).toEqual(unit(0));
  });
  it("prefers the longest known phrase and ignores stop words", () => {
    const c = composeQueryVector("a night market with cat", vocab)!;
    expect(c.used).toEqual(["night market", "cat"]);
    expect(c.vector[0]).toBeCloseTo(Math.SQRT1_2);
    expect(c.vector[2]).toBeCloseTo(Math.SQRT1_2);
  });
  it("accepts a plural of a known word", () => {
    expect(composeQueryVector("cats", vocab)?.used).toEqual(["cat"]);
  });
  it("returns null when a word is unknown, so the API embedding is used instead", () => {
    expect(composeQueryVector("cat under the bridge", vocab)).toBeNull();
  });
  it("returns null for long queries and empty ones", () => {
    expect(composeQueryVector("cat car cat car cat car", vocab)).toBeNull();
    expect(composeQueryVector("the of", vocab)).toBeNull();
  });
});
