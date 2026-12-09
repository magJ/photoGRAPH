/**
 * Pre-generate every face crop in the store into data/derived/faces/ (the app crops on demand otherwise).
 * Needed before uploading media to a bucket, since a server without the previews can't crop.
 *   tsx scripts/make-face-crops.ts [store]
 */
import { join } from "node:path";
import { DEFAULT_STORE } from "../src/graph/build.js";
import { openStore, rowsOf } from "../src/graph/relate.js";
import { dataRoot, pool } from "../src/ingest/pipeline.js";
import { cropFace, faceFileName, facesDir } from "../src/server/faces.js";

const root = dataRoot();
const conn = openStore(process.argv[2] ?? DEFAULT_STORE, { readOnly: true }).connect();
const faces = rowsOf(conn.query("MATCH (p:Photo)-[:HAS_FACE]->(f:Face) RETURN f.id AS id, p.preview AS preview, f.x AS x, f.y AS y, f.w AS w, f.h AS h")) as Record<string, any>[];
let done = 0;
await pool(faces, 8, async (f) => {
  await cropFace(join(root, String(f.preview)), { x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h) }, join(facesDir(root), faceFileName(String(f.id))));
  if (++done % 500 === 0) console.log(`  ${done}/${faces.length}`);
});
console.log(`${faces.length} face crops in ${facesDir(root)}`);
