/**
 * A tiny synthetic library written as ingest records, so the real graph build and the
 * real named queries can be tested end to end without photos, network or API keys.
 *
 * Story: "Me" lives in Melbourne. In March 2024 Me and Grandma go to Sydney.
 *   day 1 evening: seafood dinner (Grandma pictured)
 *   day 2 morning: museum (no faces; shot on Grandma's Pixel, so she was behind the camera)
 *   day 2 evening: beach sunset (one sunset without Grandma, one with her)
 * Grandma's Pixel is attributed to her by two front-camera selfies.
 * At home: a January sunset (the reference photo) and lots of everyday iPhone photos.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PhotoRecord } from "../src/ingest/pipeline.js";
import type { Seeds } from "../src/graph/people.js";

const DIM = 8;
const IMG: Record<string, number[]> = {
  sunset: [1, 0.1, 0, 0, 0, 0, 0, 0],
  food: [0, 1, 0.1, 0, 0, 0, 0, 0],
  museum: [0, 0, 1, 0.1, 0, 0, 0, 0],
  people: [0, 0, 0, 1, 0.1, 0, 0, 0],
  home: [0, 0, 0, 0, 1, 0.1, 0, 0],
};

function faceVec(i: number, jitter = 0): number[] {
  const v = new Array(128).fill(0);
  v[i] = 1;
  v[(i + 7) % 128] = jitter;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
}
const FACE = { me: 0, grandma: 1, sam: 2 };

const MELB = { lat: -37.8136, lon: 144.9631 };
const SYD = { lat: -33.8688, lon: 151.2093 };

interface P {
  id: string;
  time: string;
  at: { lat: number; lon: number };
  img: keyof typeof IMG;
  caption: string;
  device?: string;
  front?: boolean;
  faces?: (keyof typeof FACE)[];
  tags?: string[];
}

export const PHOTOS: P[] = [
  // home: reference sunset
  { id: "home-sunset", time: "2024-01-14T20:30:00", at: MELB, img: "sunset", caption: "A sunset over the bay at home", tags: ["sunset", "bay"] },
  // the trip
  { id: "dinner", time: "2024-03-10T19:00:00", at: SYD, img: "food", caption: "Grandma at a seafood dinner in a restaurant", faces: ["grandma"], tags: ["dinner", "restaurant", "seafood"] },
  { id: "dinner-plate", time: "2024-03-10T19:20:00", at: SYD, img: "food", caption: "A plate of grilled fish at dinner", tags: ["food", "dinner", "restaurant"] },
  { id: "museum-1", time: "2024-03-11T10:00:00", at: { lat: -33.8617, lon: 151.2099 }, img: "museum", caption: "Paintings in a museum gallery", device: "Google Pixel 8", tags: ["museum", "gallery", "painting"] },
  { id: "museum-2", time: "2024-03-11T10:40:00", at: { lat: -33.8617, lon: 151.2099 }, img: "museum", caption: "A museum hall with sculptures", device: "Google Pixel 8", tags: ["museum", "sculpture"] },
  { id: "beach-sunset", time: "2024-03-11T19:10:00", at: { lat: -33.8915, lon: 151.2767 }, img: "sunset", caption: "Sunset at Bondi beach", tags: ["sunset", "beach"] },
  { id: "beach-grandma", time: "2024-03-11T19:15:00", at: { lat: -33.8915, lon: 151.2767 }, img: "sunset", caption: "Grandma watching the sunset at the beach", faces: ["grandma"], tags: ["sunset", "beach"] },
  { id: "selfie-1", time: "2024-03-12T09:00:00", at: SYD, img: "people", caption: "Grandma selfie at breakfast", device: "Google Pixel 8", front: true, faces: ["grandma"] },
  { id: "selfie-2", time: "2024-03-12T09:05:00", at: SYD, img: "people", caption: "Another Grandma selfie", device: "Google Pixel 8", front: true, faces: ["grandma"] },
  // back home in May: Me and Sam
  { id: "may-friends", time: "2024-05-01T13:00:00", at: MELB, img: "people", caption: "Me and Sam at a picnic", faces: ["me", "sam"], tags: ["picnic"] },
  // everyday iPhone photos so the owner's phone is attributed by usage
  ...Array.from({ length: 24 }, (_, i): P => ({
    id: `daily-${i}`,
    time: `2024-0${1 + (i % 5)}-${String(2 + i).padStart(2, "0")}T12:00:00`,
    at: MELB,
    img: "home",
    caption: "An ordinary day at home",
  })),
];

export function writeFixture(root: string, library = "fx"): void {
  const dir = join(root, "ingest", library);
  mkdirSync(dir, { recursive: true });
  for (const p of PHOTOS) {
    const rec: PhotoRecord = {
      id: p.id,
      library,
      file: `${p.id}.jpg`,
      relPath: `${p.id}.jpg`,
      srcPath: `${p.id}.jpg`,
      exif: {
        localTime: p.time,
        offset: "+11:00",
        lat: p.at.lat,
        lon: p.at.lon,
        altitude: null,
        make: (p.device ?? "Apple iPhone 15").split(" ")[0],
        model: (p.device ?? "Apple iPhone 15").split(" ").slice(1).join(" "),
        lens: p.front ? "front camera" : "back camera",
        focalLength: null,
        iso: null,
        exposure: null,
        fNumber: null,
        width: 4000,
        height: 3000,
        software: null,
        isFrontCamera: !!p.front,
      },
      width: 1600,
      height: 1200,
      derived: { thumb: `derived/thumbs/${p.id}.webp`, preview: `derived/previews/${p.id}.webp`, model: `derived/model/${p.id}.jpg` },
      vision: {
        caption: p.caption,
        scene: p.img,
        setting: "outdoor",
        place_type: p.img === "food" ? "restaurant" : p.img === "museum" ? "museum" : "other",
        time_of_day: "day",
        weather: "sunny",
        objects: [],
        activities: [],
        tags: p.tags ?? [],
        visible_text: [],
        landmark: null,
        food: p.img === "food" ? ["fish"] : [],
        animals: [],
        people_count: p.faces?.length ?? 0,
        people: [],
        photo_kind: p.front ? "selfie" : "photo",
        mood: "calm",
      },
      embedding: IMG[p.img].map((x, i) => x + (p.id.length % 3) * 0.001 * (i + 1)),
      faces: (p.faces ?? []).map((who, i) => ({ box: [0.1 + 0.3 * i, 0.2, 0.2, 0.3] as [number, number, number, number], score: 0.95, embedding: faceVec(FACE[who], 0.05) })),
      facesModel: "fixture",
    };
    writeFileSync(join(dir, `${p.id}.json`), JSON.stringify(rec));
  }
  const seeds: Seeds = {
    people: [
      { key: "me", name: "Me", aliases: ["me"], isOwner: true, refEmbeddings: [faceVec(FACE.me)] },
      { key: "grandma", name: "Grandma", aliases: ["Nana"], relation: "grandma", refEmbeddings: [faceVec(FACE.grandma)] },
      { key: "sam", name: "Sam", aliases: [], refEmbeddings: [faceVec(FACE.sam)] },
    ],
    labeled: {},
  };
  mkdirSync(join(root, "seeds"), { recursive: true });
  writeFileSync(join(root, "seeds", `${library}.json`), JSON.stringify(seeds));

  // minimal GeoNames extract
  const geo = join(root, "geo");
  mkdirSync(geo, { recursive: true });
  writeFileSync(join(geo, "countryInfo.txt"), "#ISO\tISO3\tISO-Numeric\tfips\tCountry\nAU\tAUS\t036\tAS\tAustralia\n");
  writeFileSync(join(geo, "admin1CodesASCII.txt"), "AU.07\tVictoria\tVictoria\t2145234\nAU.02\tNew South Wales\tNew South Wales\t2155400\n");
  const city = (id: number, name: string, lat: number, lon: number, a1: string, pop: number) =>
    [id, name, name, "", lat, lon, "P", "PPLA", "AU", "", a1, "", "", "", pop, "", "", "Australia/Sydney", "2024-01-01"].join("\t");
  writeFileSync(
    join(geo, "cities1000.txt"),
    [city(2158177, "Melbourne", -37.814, 144.96332, "07", 4246375), city(2147714, "Sydney", -33.86785, 151.20732, "02", 4627345), city(2207259, "Bondi Beach", -33.8908, 151.2743, "02", 11000)].join("\n") + "\n",
  );
}

export { DIM };
