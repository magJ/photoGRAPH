/** Square avatar crops of detected faces, cut from the 768px previews. */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Crops live at derived/faces/<name>.webp; face ids contain ':' which isn't kept in file names. */
export const faceFileName = (faceId: string): string => `${faceId.replace(/[^a-zA-Z0-9:_-]/g, "").replace(/:/g, "_")}.webp`;

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Write the crop for one face (0-1 box inside the preview image) and return its path. */
export async function cropFace(previewPath: string, box: FaceBox, out: string): Promise<string> {
  if (existsSync(out)) return out;
  const { default: sharp } = await import("sharp"); // not needed by servers that only serve pre-made crops
  const meta = await sharp(previewPath).metadata();
  const W = meta.width ?? 1;
  const H = meta.height ?? 1;
  const { x, y, w, h } = box;
  const pad = 0.35;
  const left = Math.max(0, Math.round((x - w * pad) * W));
  const top = Math.max(0, Math.round((y - h * pad) * H));
  const width = Math.min(W - left, Math.round(w * (1 + 2 * pad) * W));
  const height = Math.min(H - top, Math.round(h * (1 + 2 * pad) * H));
  const side = Math.max(1, Math.min(width, height));
  mkdirSync(dirname(out), { recursive: true });
  await sharp(previewPath).extract({ left, top, width: side, height: side }).resize(160, 160).webp({ quality: 80 }).toFile(out);
  return out;
}

export const facesDir = (root: string): string => process.env.PHOTOGRAPH_FACE_CACHE ?? join(root, "derived", "faces");
