/**
 * Lists the files of the enabled libraries for scripts/package-data.sh (disabled libraries stay out of the archives).
 *   tsx scripts/pack-list.ts app      thumbnails and previews
 *   tsx scripts/pack-list.ts rebuild  ingest records and seeds
 */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { dataRoot, enabledLibraries, loadRecords } from "../src/ingest/pipeline.js";

const root = dataRoot();
const rel = (p: string) => relative(process.cwd(), join(root, p));
const out: string[] = [];
for (const lib of enabledLibraries(root)) {
  if (process.argv[2] === "app") {
    for (const r of loadRecords(lib, root)) if (r.derived) out.push(rel(r.derived.thumb), rel(r.derived.preview));
  } else {
    out.push(rel(join("ingest", lib)));
    if (existsSync(join(root, "seeds", `${lib}.json`))) out.push(rel(join("seeds", `${lib}.json`)));
  }
}
console.log(out.join("\n"));
