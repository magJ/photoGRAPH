/**
 * Local face detection + recognition with OpenCV Zoo models via onnxruntime-node:
 *   - YuNet (face_detection_yunet_2023mar.onnx, MIT) for boxes + 5 landmarks
 *   - SFace (face_recognition_sface_2021dec.onnx, Apache-2.0) for 128-d identity embeddings
 * No network, no cost: runs on the derived 1600px previews.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import sharp from "sharp";
import type { FaceDetection } from "./faces.js";
import { dataRoot, loadRecords, pool, recordDir, type PhotoRecord } from "./pipeline.js";
import { writeFileSync } from "node:fs";

const MODELS = process.env.PHOTOGRAPH_MODELS ?? join(process.cwd(), "models");
export const FACE_MODEL = "yunet-2023mar+sface-2021dec";
const DET_SIZE = 640;
const SCORE_THRESHOLD = 0.75;
const NMS_IOU = 0.3;
const MIN_FACE_PX = 28; // in preview pixels

let det: ort.InferenceSession | undefined;
let rec: ort.InferenceSession | undefined;

const MODEL_URLS: Record<string, string> = {
  "face_detection_yunet_2023mar.onnx": "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
  "face_recognition_sface_2021dec.onnx": "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
};

/** Download the two face models (about 39 MB, OpenCV Zoo) on first use. */
export async function ensureFaceModels(log: (m: string) => void = console.log): Promise<void> {
  mkdirSync(MODELS, { recursive: true });
  for (const [file, url] of Object.entries(MODEL_URLS)) {
    const dest = join(MODELS, file);
    if (existsSync(dest)) continue;
    log(`downloading face model ${file}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`couldn't download ${url}: HTTP ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
}

async function sessions() {
  if (!det) {
    await ensureFaceModels();
    const opts: ort.InferenceSession.SessionOptions = { logSeverityLevel: 3 };
    det = await ort.InferenceSession.create(join(MODELS, "face_detection_yunet_2023mar.onnx"), opts);
    rec = await ort.InferenceSession.create(join(MODELS, "face_recognition_sface_2021dec.onnx"), opts);
  }
  return { det: det!, rec: rec! };
}

interface RawFace {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  kps: [number, number][]; // right eye, left eye, nose, right mouth, left mouth
}

function iou(a: RawFace, b: RawFace): number {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

export function nms(faces: RawFace[], thr = NMS_IOU): RawFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const keep: RawFace[] = [];
  for (const f of sorted) if (keep.every((k) => iou(k, f) < thr)) keep.push(f);
  return keep;
}

/** Decode YuNet's strided outputs (OpenCV face_detect.cpp, 2023mar model). */
function decode(out: ort.InferenceSession.OnnxValueMapType, scale: number): RawFace[] {
  const faces: RawFace[] = [];
  for (const s of [8, 16, 32]) {
    const cls = out[`cls_${s}`].data as Float32Array;
    const obj = out[`obj_${s}`].data as Float32Array;
    const bbox = out[`bbox_${s}`].data as Float32Array;
    const kps = out[`kps_${s}`].data as Float32Array;
    const cols = DET_SIZE / s;
    const rows = DET_SIZE / s;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
        if (score < SCORE_THRESHOLD) continue;
        const cx = (c + bbox[i * 4]) * s;
        const cy = (r + bbox[i * 4 + 1]) * s;
        const w = Math.exp(bbox[i * 4 + 2]) * s;
        const h = Math.exp(bbox[i * 4 + 3]) * s;
        const pts: [number, number][] = [];
        for (let n = 0; n < 5; n++) pts.push([((kps[i * 10 + 2 * n] + c) * s) / scale, ((kps[i * 10 + 2 * n + 1] + r) * s) / scale]);
        faces.push({ x: (cx - w / 2) / scale, y: (cy - h / 2) / scale, w: w / scale, h: h / scale, score, kps: pts });
      }
    }
  }
  return nms(faces);
}

/** ArcFace 112x112 reference landmarks. */
const REF: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Least-squares similarity transform (Umeyama, no reflection) mapping src -> dst. Returns [a, b, tx, ty] for x' = a x - b y + tx, y' = b x + a y + ty. */
export function similarity(src: [number, number][], dst: [number, number][]): [number, number, number, number] {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - sx, y = src[i][1] - sy;
    const u = dst[i][0] - dx, v = dst[i][1] - dy;
    num1 += x * u + y * v;
    num2 += x * v - y * u;
    den += x * x + y * y;
  }
  const a = num1 / den;
  const b = num2 / den;
  return [a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)];
}

/** Warp an RGB image into a 112x112 aligned face (bilinear, inverse mapping). Output NCHW RGB float 0..255. */
function alignFace(rgb: Buffer, W: number, H: number, kps: [number, number][]): Float32Array {
  const [a, b, tx, ty] = similarity(kps, REF);
  // inverse of [[a,-b],[b,a]] is 1/(a^2+b^2) [[a,b],[-b,a]]
  const det = a * a + b * b;
  const out = new Float32Array(3 * 112 * 112);
  for (let y = 0; y < 112; y++) {
    for (let x = 0; x < 112; x++) {
      const u = x - tx, v = y - ty;
      const srcX = (a * u + b * v) / det;
      const srcY = (-b * u + a * v) / det;
      const x0 = Math.floor(srcX), y0 = Math.floor(srcY);
      const fx = srcX - x0, fy = srcY - y0;
      for (let ch = 0; ch < 3; ch++) {
        const px = (xx: number, yy: number) =>
          xx < 0 || yy < 0 || xx >= W || yy >= H ? 0 : rgb[(yy * W + xx) * 3 + ch];
        const val =
          px(x0, y0) * (1 - fx) * (1 - fy) + px(x0 + 1, y0) * fx * (1 - fy) + px(x0, y0 + 1) * (1 - fx) * fy + px(x0 + 1, y0 + 1) * fx * fy;
        out[ch * 112 * 112 + y * 112 + x] = val;
      }
    }
  }
  return out;
}

function l2(v: Float32Array | number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => Math.round((x / n) * 1e5) / 1e5);
}

/** The largest face in a reference photo of one person, or null if none is found. */
export async function referenceEmbedding(imagePath: string): Promise<number[] | null> {
  const buf = await sharp(imagePath, { failOn: "none" }).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg().toBuffer();
  const faces = await detectFaces(buf);
  if (!faces.length) return null;
  return faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0].embedding;
}

export async function detectFaces(imagePath: string | Buffer): Promise<FaceDetection[]> {
  const { det, rec } = await sessions();
  const { data: rgb, info } = await sharp(imagePath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const scale = DET_SIZE / Math.max(W, H);
  const rw = Math.round(W * scale), rh = Math.round(H * scale);
  const small = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).resize(rw, rh).raw().toBuffer();
  // letterbox into 640x640, BGR planar, raw 0..255
  const input = new Float32Array(3 * DET_SIZE * DET_SIZE);
  const plane = DET_SIZE * DET_SIZE;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const s = (y * rw + x) * 3;
      const d = y * DET_SIZE + x;
      input[d] = small[s + 2]; // B
      input[plane + d] = small[s + 1]; // G
      input[2 * plane + d] = small[s]; // R
    }
  }
  const out = await det.run({ [det.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, DET_SIZE, DET_SIZE]) });
  const raw = decode(out, scale).filter((f) => Math.min(f.w, f.h) >= MIN_FACE_PX);
  const faces: FaceDetection[] = [];
  for (const f of raw) {
    const aligned = alignFace(rgb, W, H, f.kps);
    const r = await rec.run({ [rec.inputNames[0]]: new ort.Tensor("float32", aligned, [1, 3, 112, 112]) });
    const emb = r[rec.outputNames[0]].data as Float32Array;
    const x = Math.max(0, f.x), y = Math.max(0, f.y);
    faces.push({
      box: [x / W, y / H, Math.min(f.w, W - x) / W, Math.min(f.h, H - y) / H].map((n) => Math.round(n * 1e4) / 1e4) as FaceDetection["box"],
      score: Math.round(f.score * 1000) / 1000,
      embedding: l2(emb),
    });
  }
  return faces;
}

export async function detectFacesForLibrary(library: string, log = (m: string) => console.log(m)): Promise<void> {
  const root = dataRoot();
  const records = loadRecords(library, root).filter((r) => r.derived && r.facesModel !== FACE_MODEL);
  log(`[${library}] faces: ${records.length} photos to scan`);
  let n = 0, total = 0;
  await pool(records, 2, async (r: PhotoRecord) => {
    const p = join(root, r.derived!.preview);
    if (!existsSync(p)) return;
    try {
      r.faces = await detectFaces(p);
      r.facesModel = FACE_MODEL;
      total += r.faces.length;
      writeFileSync(join(recordDir(library, root), `${r.id}.json`), JSON.stringify(r));
    } catch (e) {
      log(`  faces failed ${r.file}: ${(e as Error).message}`);
    }
    if (++n % 200 === 0) log(`  faces ${n}/${records.length} (${total} found)`);
  });
  log(`[${library}] faces done: ${total} faces in ${n} photos`);
}
