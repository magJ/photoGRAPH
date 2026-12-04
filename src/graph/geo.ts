/**
 * Geography helpers: haversine distance, DBSCAN-style place clustering, offline
 * reverse geocoding (GeoNames cities1000, CC-BY 4.0) and optional, cached
 * OpenStreetMap Nominatim lookups for venue / district names (one call per place
 * cluster, rate limited to 1 req/s per the Nominatim usage policy).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface LatLon {
  lat: number;
  lon: number;
}

const R = 6371008.8;
export function haversine(a: LatLon, b: LatLon): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Greedy density clustering: points within `eps` metres chain into one cluster.
 * Uses a coarse grid so it stays fast for tens of thousands of points.
 */
export function clusterPoints<T extends LatLon>(points: T[], eps: number): T[][] {
  const cell = eps / 111_000; // degrees, conservative for latitude
  const key = (p: LatLon) => `${Math.floor(p.lat / cell)},${Math.floor(p.lon / cell)}`;
  const grid = new Map<string, number[]>();
  points.forEach((p, i) => {
    const k = key(p);
    grid.set(k, [...(grid.get(k) ?? []), i]);
  });
  const label = new Array<number>(points.length).fill(-1);
  let next = 0;
  for (let i = 0; i < points.length; i++) {
    if (label[i] >= 0) continue;
    label[i] = next;
    const stack = [i];
    while (stack.length) {
      const j = stack.pop()!;
      const p = points[j];
      const cy = Math.floor(p.lat / cell);
      // longitude cells shrink with latitude; widen the search accordingly
      const lonSpan = Math.ceil(1 / Math.max(0.2, Math.cos((p.lat * Math.PI) / 180)));
      const cx = Math.floor(p.lon / cell);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -lonSpan; dx <= lonSpan; dx++) {
          for (const k of grid.get(`${cy + dy},${cx + dx}`) ?? []) {
            if (label[k] >= 0) continue;
            if (haversine(p, points[k]) <= eps) {
              label[k] = next;
              stack.push(k);
            }
          }
        }
      }
    }
    next++;
  }
  const out: T[][] = Array.from({ length: next }, () => []);
  points.forEach((p, i) => out[label[i]].push(p));
  return out;
}

/**
 * Leader clustering with a bounded radius: each point joins the nearest existing
 * centre within `eps` metres, else founds a new cluster; a second pass reassigns
 * points to their nearest final centre. Unlike density chaining, a busy
 * neighbourhood cannot chain into one giant "place".
 */
export function leaderCluster<T extends LatLon>(points: T[], eps: number): T[][] {
  const centres: { c: LatLon; sumLat: number; sumLon: number; n: number }[] = [];
  const grid = new Map<string, number[]>();
  const cell = eps / 111_000;
  const key = (lat: number, lon: number) => `${Math.floor(lat / cell)},${Math.floor(lon / (cell / Math.max(0.2, Math.cos((lat * Math.PI) / 180))))}`;
  const nearestCentre = (p: LatLon): number => {
    const [cy, cx] = key(p.lat, p.lon).split(",").map(Number);
    let best = -1, bd = Infinity;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const i of grid.get(`${cy + dy},${cx + dx}`) ?? []) {
          const d = haversine(p, centres[i].c);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
    return bd <= eps ? best : -1;
  };
  for (const p of points) {
    const i = nearestCentre(p);
    if (i >= 0) {
      const c = centres[i];
      c.sumLat += p.lat;
      c.sumLon += p.lon;
      c.n++;
      // keep the grid key of the original centre; centres drift only slightly
      c.c = { lat: c.sumLat / c.n, lon: c.sumLon / c.n };
    } else {
      const idx = centres.push({ c: { lat: p.lat, lon: p.lon }, sumLat: p.lat, sumLon: p.lon, n: 1 }) - 1;
      const k = key(p.lat, p.lon);
      grid.set(k, [...(grid.get(k) ?? []), idx]);
    }
  }
  const out: T[][] = centres.map(() => []);
  for (const p of points) {
    let i = nearestCentre(p);
    if (i < 0) {
      // drifted centre: fall back to a full scan
      let bd = Infinity;
      centres.forEach((c, j) => {
        const d = haversine(p, c.c);
        if (d < bd) {
          bd = d;
          i = j;
        }
      });
    }
    out[i].push(p);
  }
  return out.filter((c) => c.length > 0);
}

export function centroid(points: LatLon[]): LatLon {
  // fine for clusters a few km across
  const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const lon = points.reduce((s, p) => s + p.lon, 0) / points.length;
  return { lat, lon };
}

export interface City {
  geonameId: number;
  name: string;
  lat: number;
  lon: number;
  country: string; // ISO2
  countryName: string;
  admin1: string; // region name
  population: number;
}

export class Geocoder {
  private cities: City[] = [];
  private grid = new Map<string, number[]>();

  constructor(geoDir: string) {
    const countries = new Map<string, string>();
    for (const line of readFileSync(join(geoDir, "countryInfo.txt"), "utf8").split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const f = line.split("\t");
      countries.set(f[0], f[4]);
    }
    const admin1 = new Map<string, string>();
    for (const line of readFileSync(join(geoDir, "admin1CodesASCII.txt"), "utf8").split("\n")) {
      const f = line.split("\t");
      if (f.length > 2) admin1.set(f[0], f[2]);
    }
    for (const line of readFileSync(join(geoDir, "cities1000.txt"), "utf8").split("\n")) {
      const f = line.split("\t");
      if (f.length < 15) continue;
      const c: City = {
        geonameId: Number(f[0]),
        name: f[2] || f[1],
        lat: Number(f[4]),
        lon: Number(f[5]),
        country: f[8],
        countryName: countries.get(f[8]) ?? f[8],
        admin1: admin1.get(`${f[8]}.${f[10]}`) ?? "",
        population: Number(f[14]) || 0,
      };
      const i = this.cities.push(c) - 1;
      const k = `${Math.floor(c.lat)},${Math.floor(c.lon)}`;
      this.grid.set(k, [...(this.grid.get(k) ?? []), i]);
    }
  }

  private near(p: LatLon, radiusDeg = 1): City[] {
    const out: City[] = [];
    const y = Math.floor(p.lat), x = Math.floor(p.lon);
    for (let dy = -radiusDeg; dy <= radiusDeg; dy++)
      for (let dx = -radiusDeg; dx <= radiusDeg; dx++) for (const i of this.grid.get(`${y + dy},${x + dx}`) ?? []) out.push(this.cities[i]);
    return out;
  }

  /** Nearest populated place, and the most significant city within ~25 km (the "metro"). */
  reverse(p: LatLon): { nearest: City; metro: City } | null {
    const cands = this.near(p);
    if (!cands.length) return null;
    let nearest = cands[0], nd = Infinity;
    for (const c of cands) {
      const d = haversine(p, c);
      if (d < nd) {
        nd = d;
        nearest = c;
      }
    }
    if (nd > 100_000) return null;
    // metro: biggest city within 25 km, or nearest if none bigger
    let metro = nearest;
    for (const c of cands) {
      if (c.population > metro.population && haversine(p, c) < 25_000) metro = c;
    }
    return { nearest, metro };
  }
}

export interface OsmPlace {
  name: string | null;
  /** English name when OSM has one (name:en) */
  nameEn?: string | null;
  category: string | null;
  type: string | null;
  road: string | null;
  suburb: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  displayName: string | null;
}

let lastOsm = 0;
/** Cached Nominatim reverse lookup. Disabled unless PHOTOGRAPH_OSM=1. */
export async function osmReverse(p: LatLon, cacheFile: string): Promise<OsmPlace | null> {
  const cache: Record<string, OsmPlace | null> = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
  const k = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  if (k in cache) return cache[k];
  if (process.env.PHOTOGRAPH_OSM !== "1") return null;
  const wait = lastOsm + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOsm = Date.now();
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat}&lon=${p.lon}&zoom=18&addressdetails=1&namedetails=1&accept-language=en`;
  let place: OsmPlace | null = null;
  try {
    const res = await fetch(url, { headers: { "User-Agent": "photoGRAPH/0.1 (Relate hackathon demo; local photo indexer)" } });
    if (res.ok) {
      const j = (await res.json()) as Record<string, any>;
      const a = j.address ?? {};
      place = {
        name: j.name || null,
        nameEn: j.namedetails?.["name:en"] ?? null,
        category: j.category ?? null,
        type: j.type ?? null,
        road: a.road ?? null,
        suburb: a.suburb ?? a.neighbourhood ?? a.quarter ?? null,
        district: a.city_district ?? a.district ?? a.county ?? null,
        city: a.city ?? a.town ?? a.village ?? a.municipality ?? null,
        state: a.state ?? a.province ?? null,
        country: a.country ?? null,
        displayName: j.display_name ?? null,
      };
    }
  } catch {
    return null; // network failure: don't cache
  }
  cache[k] = place;
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache));
  return place;
}
