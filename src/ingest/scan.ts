/**
 * Scan a folder of photos and read EXIF (time, GPS, camera). Works on any folder;
 * PhotoBench's metadata.json is used only as a fallback when EXIF is missing.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import exifr from "exifr";

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".heic", ".webp", ".tif", ".tiff"]);

export interface ExifInfo {
  /** Wall-clock time the photo was taken, ISO "YYYY-MM-DDTHH:MM:SS" (no zone). */
  localTime: string | null;
  /** UTC offset like "+08:00" when the camera recorded one. */
  offset: string | null;
  lat: number | null;
  lon: number | null;
  altitude: number | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  focalLength: number | null;
  iso: number | null;
  exposure: number | null;
  fNumber: number | null;
  width: number | null;
  height: number | null;
  software: string | null;
  isFrontCamera: boolean;
}

export function listImages(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (IMAGE_EXT.has(extname(e.name).toLowerCase())) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** "2025:10:04 16:40:41" -> "2025-10-04T16:40:41" */
export function normaliseExifTime(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  if (m[1] === "0000") return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim().replace(/\0/g, "") : null;
}

export async function readExif(path: string): Promise<ExifInfo> {
  let t: Record<string, unknown> = {};
  try {
    t = (await exifr.parse(path, { gps: true, reviveValues: false, translateValues: false, mergeOutput: true })) ?? {};
  } catch {
    t = {};
  }
  let lat = num(t.latitude);
  let lon = num(t.longitude);
  if (lat === null || lon === null) {
    try {
      const g = await exifr.gps(path);
      lat = num(g?.latitude);
      lon = num(g?.longitude);
    } catch {
      /* no GPS */
    }
  }
  if (lat === 0 && lon === 0) lat = lon = null;
  const lens = str(t.LensModel);
  return {
    localTime: normaliseExifTime(t.DateTimeOriginal) ?? normaliseExifTime(t.CreateDate) ?? normaliseExifTime(t.ModifyDate),
    offset: str(t.OffsetTimeOriginal) ?? str(t.OffsetTime),
    lat,
    lon,
    altitude: num(t.GPSAltitude),
    make: str(t.Make),
    model: str(t.Model),
    lens,
    focalLength: num(t.FocalLength),
    iso: num(t.ISO),
    exposure: num(t.ExposureTime),
    fNumber: num(t.FNumber),
    width: num(t.ExifImageWidth) ?? num(t.ImageWidth),
    height: num(t.ExifImageHeight) ?? num(t.ImageHeight),
    software: str(t.Software),
    isFrontCamera: !!lens && /front/i.test(lens),
  };
}

export interface SidecarMeta {
  latitude?: number | null;
  longitude?: number | null;
  time?: string | null;
}

/** PhotoBench-style metadata.json: { "<file name>": {latitude, longitude, time} } */
export function loadSidecar(path: string | undefined): Map<string, SidecarMeta> {
  const m = new Map<string, SidecarMeta>();
  if (!path || !existsSync(path)) return m;
  const j = JSON.parse(readFileSync(path, "utf8")) as Record<string, SidecarMeta>;
  for (const [k, v] of Object.entries(j)) m.set(k, v);
  return m;
}

export function fileName(path: string): string {
  return basename(path);
}
