import { describe, expect, it } from "vitest";
import { findHome, inferOwnership, localEpoch, segmentEvents, segmentTrips, type PhotoLite } from "../src/graph/derive.js";
import { clusterPoints, haversine, leaderCluster } from "../src/graph/geo.js";
import { agglomerate, assignPeople, type FaceRef } from "../src/graph/people.js";
import { normaliseExifTime } from "../src/ingest/scan.js";
import { parseArgs } from "../src/args.js";

const p = (id: string, t: string, lat: number | null = -37.81, lon: number | null = 144.96): PhotoLite => ({ id, localTime: t, lat, lon, device: "A", frontCamera: false });

describe("time", () => {
  it("normalises EXIF timestamps", () => {
    expect(normaliseExifTime("2025:10:04 16:40:41")).toBe("2025-10-04T16:40:41");
    expect(normaliseExifTime("0000:00:00 00:00:00")).toBeNull();
    expect(normaliseExifTime(undefined)).toBeNull();
  });
  it("local epoch treats wall-clock time as UTC", () => {
    expect(localEpoch("1970-01-01T01:00:00")).toBe(3600);
  });
});

describe("events", () => {
  it("splits on long gaps and big jumps", () => {
    const ev = segmentEvents(
      [
        p("a", "2024-01-01T10:00:00"),
        p("b", "2024-01-01T11:00:00"),
        p("c", "2024-01-01T18:00:00"), // 7h gap -> new event
        p("d", "2024-01-01T19:00:00", -33.87, 151.21), // 700 km jump after 1h -> new event
      ],
      "e",
    );
    expect(ev.map((e) => e.photoIds)).toEqual([["a", "b"], ["c"], ["d"]]);
  });
  it("keeps undated photos out of events", () => {
    expect(segmentEvents([{ ...p("a", "2024-01-01T10:00:00"), localTime: null }], "e")).toEqual([]);
  });
});

describe("trips", () => {
  const home = { lat: -37.81, lon: 144.96 };
  const ev = (id: string, day: number, away: boolean | null) => ({
    id,
    photoIds: [id],
    start: day * 86400,
    end: day * 86400 + 3600,
    center: away === null ? null : away ? { lat: -33.87, lon: 151.21 } : home,
  });
  it("joins consecutive away events and closes on returning home", () => {
    const trips = segmentTrips([ev("1", 0, false), ev("2", 1, true), ev("3", 2, null), ev("4", 3, true), ev("5", 4, false), ev("6", 9, true)], home, "t");
    expect(trips.map((t) => t.eventIds)).toEqual([["2", "3", "4"], ["6"]]);
  });
  it("finds home as the place with the most distinct days", () => {
    const photos = [p("a", "2024-01-01T10:00:00"), p("b", "2024-01-02T10:00:00"), p("c", "2024-01-03T10:00:00", -33.87, 151.21), p("d", "2024-01-03T11:00:00", -33.87, 151.21)];
    const h = findHome(photos)!;
    expect(haversine(h, { lat: -37.81, lon: 144.96 })).toBeLessThan(100);
  });
});

describe("geo", () => {
  it("haversine Melbourne-Sydney is ~714 km", () => {
    expect(haversine({ lat: -37.8136, lon: 144.9631 }, { lat: -33.8688, lon: 151.2093 }) / 1000).toBeCloseTo(714, -1);
  });
  it("leader clustering bounds the radius where density chaining does not", () => {
    // a 2 km line of points 100 m apart
    const line = Array.from({ length: 21 }, (_, i) => ({ lat: -37.8, lon: 144.9 + (i * 0.1) / 88 }));
    expect(clusterPoints(line, 150)).toHaveLength(1);
    const lead = leaderCluster(line, 200);
    expect(lead.length).toBeGreaterThan(3);
    for (const c of lead) for (const q of c) expect(haversine(c[0], q)).toBeLessThan(600);
  });
});

describe("ownership", () => {
  it("selfies win over usage share", () => {
    const items = [
      ...Array.from({ length: 30 }, (_, i) => ({ photoId: `m${i}`, device: "iPhone", frontCamera: false, month: "2024-01", depicted: [] })),
      { photoId: "s1", device: "Pixel", frontCamera: true, month: "2024-01", depicted: ["gran"] },
      { photoId: "s2", device: "Pixel", frontCamera: true, month: "2024-01", depicted: ["gran"] },
    ];
    const own = inferOwnership(items, "me");
    expect(own.find((o) => o.device === "Pixel")?.person).toBe("gran");
    expect(own.find((o) => o.device === "iPhone")?.person).toBe("me");
  });
});

describe("people", () => {
  const unit = (i: number, j = 0) => {
    const v = new Array(16).fill(0);
    v[i] = 1;
    v[(i + 5) % 16] = j;
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  };
  const face = (photoId: string, e: number[], index = 0): FaceRef => ({ photoId, file: `${photoId}.jpg`, index, embedding: e, box: [0, 0, 0.2, 0.2], score: 0.95 });

  it("matches faces to seeded people and clusters strangers", () => {
    const faces = [
      face("a", unit(0, 0.1)),
      face("b", unit(0, 0.2)),
      face("c", unit(1, 0.1)),
      ...["x1", "x2", "x3", "x4"].map((id) => face(id, unit(7, 0.1))), // a recurring stranger
      face("y", unit(9)), // a one-off stranger
    ];
    const { people, assignments } = assignPeople(faces, {
      people: [
        { key: "ann", name: "Ann", aliases: [], refEmbeddings: [unit(0)] },
        { key: "bob", name: "Bob", aliases: [], refEmbeddings: [unit(1)] },
      ],
    });
    const who = Object.fromEntries(assignments.map((a) => [a.face.photoId, a.personKey]));
    expect(who.a).toBe("ann");
    expect(who.c).toBe("bob");
    expect(who.x1).toBe("anon1");
    expect(who.y).toBeNull();
    expect(people.map((p) => p.name)).toEqual(["Ann", "Bob", "Person 1"]);
  });

  it("assigns a person at most once per photo", () => {
    const { assignments } = assignPeople([face("a", unit(0, 0.1), 0), face("a", unit(0, 0.3), 1)], { people: [{ key: "ann", name: "Ann", aliases: [], refEmbeddings: [unit(0)] }] });
    expect(assignments.filter((a) => a.personKey === "ann")).toHaveLength(1);
  });

  it("leader clustering groups near-identical vectors", () => {
    expect(agglomerate([unit(0), unit(0, 0.1), unit(3), unit(3, 0.1)], 0.9)).toHaveLength(2);
  });
});

describe("cli", () => {
  it("parses flags", () => {
    expect(parseArgs(["q", "--a", "1", "--b", "--c", "x y"])).toEqual({ positional: ["q"], flags: { a: "1", b: "true", c: "x y" } });
  });
});
