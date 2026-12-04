/**
 * Pure derivations from photo records: time normalisation, events, trips, places,
 * devices and device ownership. No I/O here, so it is unit-testable.
 */
import { centroid, clusterPoints, haversine, leaderCluster, type LatLon } from "./geo.js";

export interface PhotoLite {
  id: string;
  /** wall-clock ISO time, no zone */
  localTime: string | null;
  lat: number | null;
  lon: number | null;
  device: string | null; // "Make Model"
  frontCamera: boolean;
}

/** "Local epoch": seconds since 1970 treating wall-clock time as UTC. Orders and diffs within a library. */
export function localEpoch(localTime: string): number {
  return Math.round(Date.parse(`${localTime}Z`) / 1000);
}

export const EVENT_GAP_S = 3 * 3600;
export const EVENT_JUMP_M = 25_000;
export const EVENT_JUMP_GAP_S = 45 * 60;

export interface EventOut {
  id: string;
  photoIds: string[];
  start: number;
  end: number;
  center: LatLon | null;
}

/**
 * Split a chronologically sorted photo stream into events: a new event starts after
 * a gap of EVENT_GAP_S, or after a jump of EVENT_JUMP_M with a gap of EVENT_JUMP_GAP_S.
 */
export function segmentEvents(photos: PhotoLite[], idPrefix: string): EventOut[] {
  const timed = photos.filter((p) => p.localTime).map((p) => ({ p, t: localEpoch(p.localTime!) }));
  timed.sort((a, b) => a.t - b.t || a.p.id.localeCompare(b.p.id));
  const events: EventOut[] = [];
  let cur: { items: typeof timed; lastGeo: LatLon | null } | null = null;
  const flush = () => {
    if (!cur || !cur.items.length) return;
    const geo = cur.items.filter((x) => x.p.lat !== null && x.p.lon !== null).map((x) => ({ lat: x.p.lat!, lon: x.p.lon! }));
    events.push({
      id: `${idPrefix}${events.length + 1}`,
      photoIds: cur.items.map((x) => x.p.id),
      start: cur.items[0].t,
      end: cur.items[cur.items.length - 1].t,
      center: geo.length ? centroid(geo) : null,
    });
  };
  for (const x of timed) {
    const geo = x.p.lat !== null && x.p.lon !== null ? { lat: x.p.lat, lon: x.p.lon } : null;
    if (cur) {
      const last = cur.items[cur.items.length - 1];
      const gap = x.t - last.t;
      const jump = geo && cur.lastGeo ? haversine(geo, cur.lastGeo) : 0;
      if (gap > EVENT_GAP_S || (jump > EVENT_JUMP_M && gap > EVENT_JUMP_GAP_S)) {
        flush();
        cur = null;
      }
    }
    if (!cur) cur = { items: [], lastGeo: null };
    cur.items.push(x);
    if (geo) cur.lastGeo = geo;
  }
  flush();
  return events;
}

/** Most common value (ties -> first seen). */
export function mode<T>(xs: T[]): T | undefined {
  const c = new Map<T, number>();
  let best: T | undefined, bn = 0;
  for (const x of xs) {
    const n = (c.get(x) ?? 0) + 1;
    c.set(x, n);
    if (n > bn) {
      bn = n;
      best = x;
    }
  }
  return best;
}

/** Home = the location cluster (5 km) with the most distinct photo days. */
export function findHome(photos: PhotoLite[]): LatLon | null {
  const pts = photos
    .filter((p) => p.lat !== null && p.lon !== null && p.localTime)
    .map((p) => ({ lat: p.lat!, lon: p.lon!, day: p.localTime!.slice(0, 10) }));
  if (!pts.length) return null;
  const clusters = clusterPoints(pts, 5000);
  let best = clusters[0], bd = 0;
  for (const c of clusters) {
    const days = new Set(c.map((p) => p.day)).size;
    if (days > bd) {
      bd = days;
      best = c;
    }
  }
  return centroid(best);
}

export const TRIP_AWAY_M = 60_000;
export const TRIP_JOIN_S = 4 * 24 * 3600;

export interface TripOut {
  id: string;
  eventIds: string[];
  start: number;
  end: number;
}

/** Consecutive events far from home, joined while gaps stay under TRIP_JOIN_S. */
export function segmentTrips(events: EventOut[], home: LatLon | null, idPrefix: string): TripOut[] {
  if (!home) return [];
  const trips: TripOut[] = [];
  let cur: TripOut | null = null;
  const sorted = [...events].sort((a, b) => a.start - b.start);
  for (const e of sorted) {
    const away = e.center ? haversine(e.center, home) > TRIP_AWAY_M : null;
    if (away === true) {
      if (cur && e.start - cur.end <= TRIP_JOIN_S) {
        cur.eventIds.push(e.id);
        cur.end = Math.max(cur.end, e.end);
      } else {
        cur = { id: `${idPrefix}${trips.length + 1}`, eventIds: [e.id], start: e.start, end: e.end };
        trips.push(cur);
      }
    } else if (away === false) {
      cur = null; // back home closes the trip
    } else if (cur && e.start - cur.end <= TRIP_JOIN_S) {
      // no GPS: belongs to the trip if it sits inside the trip window
      cur.eventIds.push(e.id);
      cur.end = Math.max(cur.end, e.end);
    }
  }
  return trips;
}

export interface PlaceOut {
  id: string;
  photoIds: string[];
  center: LatLon;
  radius: number;
}

export function clusterPlaces(photos: PhotoLite[], idPrefix: string, eps = 200): PlaceOut[] {
  const pts = photos.filter((p) => p.lat !== null && p.lon !== null).map((p) => ({ lat: p.lat!, lon: p.lon!, id: p.id }));
  const clusters = leaderCluster(pts, eps);
  // biggest first so ids are stable-ish and meaningful
  clusters.sort((a, b) => b.length - a.length || a[0].id.localeCompare(b[0].id));
  return clusters.map((c, i) => {
    const center = centroid(c);
    const radius = Math.max(...c.map((p) => haversine(center, p)));
    return { id: `${idPrefix}${i + 1}`, photoIds: c.map((p) => p.id), center, radius: Math.round(radius) };
  });
}

export interface OwnershipInput {
  photoId: string;
  device: string;
  frontCamera: boolean;
  month: string | null; // YYYY-MM
  depicted: string[]; // person keys
}

export interface Ownership {
  device: string;
  person: string;
  confidence: number;
  evidence: string;
}

/**
 * Who owns which device.
 *  - selfies: a front-camera photo depicting exactly one person is strong evidence they hold the phone
 *  - the library owner owns any device that dominates the stream in the months it was active
 */
export function inferOwnership(items: OwnershipInput[], ownerKey: string | null): Ownership[] {
  const out: Ownership[] = [];
  const byDevice = new Map<string, OwnershipInput[]>();
  for (const it of items) byDevice.set(it.device, [...(byDevice.get(it.device) ?? []), it]);
  const monthTotals = new Map<string, number>();
  for (const it of items) if (it.month) monthTotals.set(it.month, (monthTotals.get(it.month) ?? 0) + 1);

  for (const [device, its] of byDevice) {
    const selfies = its.filter((i) => i.frontCamera && i.depicted.length === 1);
    const selfieCounts = new Map<string, number>();
    for (const s of selfies) selfieCounts.set(s.depicted[0], (selfieCounts.get(s.depicted[0]) ?? 0) + 1);
    const topSelfie = [...selfieCounts].sort((a, b) => b[1] - a[1])[0];

    // share of the library's photos taken with this device during its active months
    const months = new Set(its.map((i) => i.month).filter(Boolean) as string[]);
    const inWindow = [...months].reduce((s, m) => s + (monthTotals.get(m) ?? 0), 0);
    const share = inWindow ? its.length / inWindow : 0;

    if (topSelfie && topSelfie[1] >= 2 && topSelfie[1] / selfies.length >= 0.6) {
      out.push({ device, person: topSelfie[0], confidence: Math.min(0.95, 0.5 + 0.1 * topSelfie[1]), evidence: `${topSelfie[1]} selfies` });
    } else if (ownerKey && share >= 0.5 && its.length >= 20) {
      out.push({ device, person: ownerKey, confidence: Math.min(0.95, share), evidence: `${Math.round(share * 100)}% of photos in its active months` });
    }
  }
  return out;
}
