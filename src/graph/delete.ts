/**
 * Delete one photo: log it, remove it from the live store, and remove its ingest record and derived images.
 * Counts on the people, places, events and tags it touched are recounted; run `npm run build-graph` to tidy up
 * anything else (an event left with no photos, who-appears-with-whom counts).
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataRoot, logDeletion, recordDir, type PhotoRecord } from "../ingest/pipeline.js";
import { rowsOf, type RelateConnection } from "./relate.js";

const RECOUNT: [string, string][] = [
  ["Person|Pet", "(x)<-[:DEPICTS]-(:Photo)"],
  ["Event", "(x)<-[:PART_OF]-(:Photo)"],
  ["Place", "(x)<-[:TAKEN_AT]-(:Photo)"],
  ["Tag", "(x)<-[:TAGGED]-(:Photo)"],
];

export function deletePhoto(conn: RelateConnection, id: string, root = dataRoot()): { library: string; file: string } | null {
  const row = rowsOf(
    conn.query(
      `MATCH (p:Photo {id: $id})
       RETURN p.library AS library, p.file AS file, p.caption AS caption, p.thumb AS thumb, p.preview AS preview,
              [(p)-[:DEPICTS]->(x:Person|Pet) | x.id] AS who, [(p)-[:PART_OF]->(e:Event) | e.id] AS events,
              [(p)-[:TAKEN_AT]->(pl:Place) | pl.id] AS places, [(p)-[:TAGGED]->(t:Tag) | t.id] AS tags`,
      { id },
    ),
  )[0] as Record<string, any> | undefined;
  if (!row) return null;

  const recFile = join(recordDir(row.library, root), `${id}.json`);
  const rec = existsSync(recFile) ? (JSON.parse(readFileSync(recFile, "utf8")) as PhotoRecord) : null;
  // the log comes first: if anything below fails, the photo is still marked as deleted
  logDeletion({ id, library: row.library, file: row.file, relPath: rec?.relPath ?? null, srcPath: rec?.srcPath ?? null, caption: row.caption ?? null }, root);

  conn.query("MATCH (:Photo {id: $id})-[:HAS_FACE]->(f:Face) DETACH DELETE f", { id });
  conn.query("MATCH (p:Photo {id: $id}) DETACH DELETE p", { id });

  const touched: Record<string, string[]> = { "Person|Pet": row.who, Event: row.events, Place: row.places, Tag: row.tags };
  for (const [labels, pattern] of RECOUNT)
    conn.query(`MATCH (x:${labels}) WHERE x.id IN $ids SET x.photoCount = COUNT { ${pattern} }`, { ids: touched[labels] });

  for (const f of [recFile, rec?.derived?.thumb, rec?.derived?.preview, rec?.derived?.model, row.thumb, row.preview])
    if (f) rmSync(f.startsWith("/") || f === recFile ? f : join(root, f), { force: true });
  return { library: row.library, file: row.file };
}
