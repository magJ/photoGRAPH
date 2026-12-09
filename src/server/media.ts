import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Where thumbnails, previews and face crops come from when they aren't on this machine.
 * PHOTOGRAPH_MEDIA_URL wins; otherwise, if data/derived/thumbs is missing (a fresh clone), the shared bucket in
 * datasets/media.json. Returns null when images are local. The URL serves /media/<path> with CORS enabled.
 */
export function mediaBase(root: string): string | null {
  const env = process.env.PHOTOGRAPH_MEDIA_URL;
  if (env) return env.replace(/\/$/, "");
  if (existsSync(join(root, "derived", "thumbs"))) return null;
  const f = join(process.cwd(), "datasets", "media.json");
  const url = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { url: string | null }).url : null;
  return url ? url.replace(/\/$/, "") : null;
}
