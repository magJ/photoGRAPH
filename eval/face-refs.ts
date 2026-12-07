/**
 * How well does one reference photo per person identify them? For PhotoBench's tagged photos: match each
 * tagged person to the best face using only their reference crop. Usage: tsx eval/face-refs.ts album1
 */
import { detectFaces } from "../src/ingest/faces-onnx.js";
import sharp from "sharp";
import { readFileSync, mkdirSync, readdirSync } from "node:fs";
const album = process.argv[2] ?? "album1";
const base = `data/photobench-meta/protected/protected/${album}/images/faceid`;
const info = JSON.parse(readFileSync(base + "/face_info_en.json", "utf8"));
const i2f: Record<string, (string|number)[]> = info.image_to_face_ids;
mkdirSync("data/tmp", { recursive: true });
const prep = async (src: string) => { const tmp = `data/tmp/${src.replace(/\//g, "_")}.jpg`; await sharp(src, { failOn: "none" }).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg().toFile(tmp); return detectFaces(tmp); };
const refs = new Map<string, number[]>();
for (const f of readdirSync(base + "/face_id_images")) {
  const id = f.match(/faceid_(\d+)/)![1];
  const faces = await prep(`${base}/face_id_images/${f}`);
  if (faces.length) refs.set(id, faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0].embedding);
  console.log("ref", id, faces.length, "faces");
}
const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
let correct = 0, total = 0, found = 0; const best: number[] = [];
for (const [img, ids] of Object.entries(i2f).slice(0, 60)) {
  let faces; try { faces = await prep(`data/photobench/${album}/${img.replace(/_\d+(\.\w+)$/, "$1")}`); } catch { try { faces = await prep(`data/photobench/${album}/${img}`); } catch { continue; } }
  for (const id of ids.map(String)) {
    if (!refs.has(id)) continue; total++;
    // best-matching face for this id, then check that id is the argmax ref for that face
    let bs = -1, bf = -1;
    faces.forEach((f, i) => { const s = cos(f.embedding, refs.get(id)!); if (s > bs) { bs = s; bf = i; } });
    if (bf < 0) continue; found++; best.push(bs);
    const winner = [...refs].map(([rid, e]) => [rid, cos(faces[bf].embedding, e)] as const).sort((a, b) => b[1] - a[1])[0][0];
    if (winner === id && bs > 0.3) correct++;
  }
}
best.sort((a,b)=>a-b);
console.log(album, `tags=${total} face-found=${found} correct-id=${correct} (${(100*correct/total).toFixed(0)}%) bestSim median=${best[best.length>>1]?.toFixed(3)} p10=${best[Math.floor(best.length*0.1)]?.toFixed(3)}`);
