/**
 * Image preparation: auto-rotated, downscaled JPEGs for model input, plus
 * WebP thumbnails and previews for the web UI. Outputs are cached on disk by
 * a content key, so re-running ingest is cheap.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";

sharp.cache(false);
sharp.concurrency(2);

export const MODEL_EDGE = 768; // longest edge sent to vision / embedding models
export const THUMB_EDGE = 320;
export const PREVIEW_EDGE = 1600;

/** Stable id for a photo: hash of (size, first 64 KiB). Survives moves/renames. */
export function photoId(path: string): string {
  const st = statSync(path);
  const fd = openSync(path, "r");
  const buf = Buffer.alloc(Math.min(65536, st.size));
  try {
    readSync(fd, buf, 0, buf.length, 0);
  } finally {
    closeSync(fd);
  }
  return createHash("sha1").update(String(st.size)).update(buf).digest("hex").slice(0, 16);
}

async function render(src: string, out: string, edge: number, format: "jpeg" | "webp", quality: number): Promise<string> {
  if (existsSync(out)) return out;
  mkdirSync(dirname(out), { recursive: true });
  const img = sharp(src, { failOn: "none" }).rotate().resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true });
  await (format === "jpeg" ? img.jpeg({ quality, mozjpeg: true }) : img.webp({ quality })).toFile(out);
  return out;
}

export interface Derived {
  model: string; // jpeg for models
  thumb: string; // webp for grid
  preview: string; // webp for detail view
}

export async function deriveImages(src: string, id: string, root: string): Promise<Derived> {
  const model = await render(src, join(root, `model${MODEL_EDGE}`, id.slice(0, 2), `${id}.jpg`), MODEL_EDGE, "jpeg", 82);
  const thumb = await render(src, join(root, "thumbs", id.slice(0, 2), `${id}.webp`), THUMB_EDGE, "webp", 72);
  const preview = await render(src, join(root, "previews", id.slice(0, 2), `${id}.webp`), PREVIEW_EDGE, "webp", 80);
  return { model, thumb, preview };
}

export async function imageSize(path: string): Promise<{ width: number; height: number }> {
  const m = await sharp(path, { failOn: "none" }).rotate().metadata();
  // metadata() reports pre-rotation size; orientations 5-8 swap axes
  const swap = (m.orientation ?? 1) >= 5;
  return swap ? { width: m.height ?? 0, height: m.width ?? 0 } : { width: m.width ?? 0, height: m.height ?? 0 };
}
