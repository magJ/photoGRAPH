/**
 * Natural language -> Cypher over the photo graph.
 * The model gets a compact description of the graph model plus worked examples (the
 * named queries), returns JSON {cypher, embed, explanation}; `embed` text is turned
 * into $vector with the photo embedding model. Errors from Relate are fed back for
 * up to two repair attempts. Only read queries are executed.
 */
import { embedText } from "../ingest/pipeline.js";
import { graphOf } from "../queries/run.js";
import { rowsOf, type RelateConnection } from "../graph/relate.js";
import { QUERIES } from "../queries/catalog.js";
import { chat, parseJsonReply } from "./openrouter.js";
import { DEFAULT_STORE } from "../graph/build.js";
import { openStore } from "../graph/relate.js";
import { cell } from "../queries/cli.js";

export const ASK_MODEL = process.env.PHOTOGRAPH_ASK_MODEL ?? "google/gemini-3.8-flash";

export const GRAPH_MODEL = `
Graph model (Relate, Cypher 25). Every node has a "library" property except shared geography and Tag nodes.
Nodes:
  (:Library {id, name, homeLat, homeLon})
  (:Photo {id, library, file, takenAt: LOCAL DATETIME, ts: int seconds, year, month, hour, location: POINT, caption, scene, setting,
           placeType, timeOfDay, weather, mood, kind ('photo'|'selfie'|'screenshot'|'document'...), landmark, text (visible text/OCR),
           tags: [string], objects: [string], peopleCount, selfie: bool (front camera), camera, thumb, embedding})
  (:Person {id, library, name, aliases: [string], relation ('mom','dad','wife','boyfriend',... or null), isOwner: bool (the library owner, "me"),
            anonymous: bool, photoCount, firstSeen, lastSeen})
  (:Face {id, library, x, y, w, h, score, embedding})
  (:Event {id, library, name, start, end: LOCAL DATETIME, startTs, endTs, date: DATE, photoCount, city, awayFromHomeKm, location: POINT})
  (:Trip {id, library, name, destination, cities: [string], start, end, startTs, endTs, days, eventCount})
  (:Place {id, library, name, kind, category, address, location: POINT, radius, photoCount})
  (:District {id, name}) (:City {id, name, population, location}) (:Region {id, name}) (:Country {id, name, code})
  (:Device {id, library, name, make, model})
  (:Tag {id, name, kind ('tag'|'object'|'animal'|'food'|'activity'), photoCount, embedding})
  (:Pet {id, library, name (a description like 'Calico cat with striped tail'), species, description, photoCount})
  (:Category {id, name}) one of: Food & Drink, Animals, Nature, Beach & Water, Sunsets & Sky, City & Streets, Buildings, Art & Museums, Flowers & Plants, Night, Celebrations, Sports & Play, Travel, Vehicles
  Photo.mediaTypes: list containing any of 'Selfies', 'Panoramas', 'Screenshots', 'Documents'
Relationships:
  (:Photo)-[:IN_LIBRARY]->(:Library)   (:Library)-[:OWNED_BY]->(:Person)   (:Library)-[:HOME]->(:City)
  (:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(:Trip)
  (:Event)-[:THEN {gapHours}]->(:Event)            consecutive events in time order
  (:Event)-[:AT]->(:Place)   (:Photo)-[:TAKEN_AT]->(:Place)
  (:Place)-[:IN]->(:District|City), (:District)-[:IN]->(:City)-[:IN]->(:Region)-[:IN]->(:Country)   use [:IN*1..4] to roll up
  (:Trip)-[:VISITED]->(:City)
  (:Photo)-[:DEPICTS]->(:Person)        a recognised face of that person is in the photo
  (:Photo)-[:HAS_FACE]->(:Face)-[:OF {similarity, source}]->(:Person)
  (:Photo)-[:SHOT_WITH]->(:Device)<-[:OWNS {confidence, evidence}]-(:Person)   the device owner was holding the camera
  (:Photo)-[:TAGGED]->(:Tag)
  (:Photo)-[:DEPICTS]->(:Pet)           an individual pet (same relationship type as people; use the label)
  (:Photo)-[:IN_CATEGORY]->(:Category)
  (:Person)-[:APPEARS_WITH {photos, events, first, last}]-(:Person)   (stored once per pair; match undirected)
Indexes:
  VECTOR INDEX photo_embedding ON Photo.embedding WITH [library, year]  (768-d, image embedding; text queries live in the same space)
  VECTOR INDEX face_embedding ON Face.embedding WITH [library]
  FULLTEXT INDEX photo_text ON Photo [caption, searchText]  (english analyzer; Lucene syntax: a OR b, "phrase", term~)
  FULLTEXT INDEX name_text ON Person|Place|City|District|Event|Trip [name, aliasText]
  POINT INDEX on Photo.location and Place.location
Relate/Cypher notes:
  - Vector search: MATCH (p:Photo) SEARCH p IN (VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 20) SCORE AS score
    The WHERE inside SEARCH may only use library/year or "p IN <list>"; LIMIT is mandatory. To use $vector, set "embed" to the visual description.
  - Full-text: MATCH (p:Photo) SEARCH p IN (FULLTEXT INDEX photo_text FOR 'beach OR sea' LIMIT 50) SCORE AS s
  - Distance in metres: point.distance(p.location, point({latitude: 30.0, longitude: 120.5})) < 2000
  - Temporal: p.takenAt.year, e.date.ordinalDay, duration.inDays(date(a), date(b)).days, localdatetime('2024-01-01T00:00:00')
  - Quantified paths: (a:Event)-[:THEN]->{1,5}(b:Event); shortest: MATCH path = SHORTEST 1 (a)-[:DEPICTS|PART_OF]-+(b)
  - Subqueries: EXISTS { ... }, COUNT { ... }, CALL (x) { ... }
  - Do not name a variable or relationship NEXT (reserved).
  - "I"/"me"/"my" means the library owner: (:Person {library: $library, isOwner: true}).
  - Match people by name OR alias OR relation, case-insensitively, e.g.
    MATCH (x:Person {library: $library}) WHERE toLower(x.name) = toLower('mom') OR toLower(x.relation) = 'mom' OR any(a IN x.aliases WHERE toLower(a) = 'mom')
  - Someone was "at" an event if a photo in it DEPICTS them, or a photo in it was SHOT_WITH a device they OWN.
  - Always filter by $library. Return photos as maps: {id: p.id, thumb: p.thumb, caption: p.caption, takenAt: p.takenAt}.
    Prefer returning a column named "photo" (one map per row) or "photos" (a list), plus any explanatory columns.
  - Return paths (MATCH path = ...) when the connection itself is the answer; they are drawn as a graph.
  - Always end with LIMIT (<= 100) unless aggregating.
`;

function examples(): string {
  const pick = ["present-not-pictured", "what-happened-before", "how-connected", "near-here-with-them", "places-never-with"];
  return QUERIES.filter((q) => pick.includes(q.name))
    .map((q) => `Q: ${q.question}\nParams available: ${q.params.map((p) => `$${p.name}`).join(", ")}\nCypher:${q.cypher}`)
    .join("\n\n");
}

export interface AskResult {
  question: string;
  cypher: string;
  explanation: string;
  embed: string | null;
  columns: string[];
  rows: Record<string, unknown>[];
  graph: ReturnType<typeof graphOf>;
  attempts: { cypher: string; error: string | null }[];
  elapsedMs: number | null;
  model: string;
}

const WRITE = /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH)\b/i;

export async function ask(conn: RelateConnection, question: string, library: string, model = ASK_MODEL): Promise<AskResult> {
  const context = libraryContext(conn, library);
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    {
      role: "system",
      content:
        "You translate questions about a personal photo library into a single read-only Cypher query for the Relate graph database.\n" +
        GRAPH_MODEL +
        "\nWorked examples:\n" +
        examples() +
        "\n\nReply with JSON only: {\"cypher\": string, \"embed\": string|null, \"explanation\": string}. " +
        "\"embed\" is a short visual description to embed as $vector when the question is about what photos look like; otherwise null. " +
        "The query receives $library (and $vector when embed is set).",
    },
    { role: "user", content: `Library facts:\n${context}\n\nQuestion: ${question}` },
  ];
  const attempts: AskResult["attempts"] = [];
  let last: { cypher: string; explanation: string; embed: string | null } = { cypher: "", explanation: "", embed: null };
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text } = await chat({ model, temperature: 0, max_tokens: 6000, reasoning: { effort: "low" }, messages, response_format: { type: "json_object" } }, { purpose: "ask" });
    try {
      const j = parseJsonReply<{ cypher: string; embed?: string | null; explanation?: string }>(text);
      last = { cypher: (j.cypher ?? "").trim().replace(/;\s*$/, ""), explanation: j.explanation ?? "", embed: j.embed ?? null };
    } catch {
      attempts.push({ cypher: text.slice(0, 500), error: "reply was not JSON" });
      messages.push({ role: "assistant", content: text }, { role: "user", content: "Reply with the JSON object only." });
      continue;
    }
    if (WRITE.test(last.cypher.replace(/'[^']*'|"[^"]*"/g, ""))) {
      attempts.push({ cypher: last.cypher, error: "write clauses are not allowed" });
      messages.push({ role: "assistant", content: text }, { role: "user", content: "That query writes. Produce a read-only query." });
      continue;
    }
    try {
      const params: Record<string, unknown> = { library };
      if (last.embed) params.vector = await embedText(last.embed);
      const result = conn.query(last.cypher, params);
      attempts.push({ cypher: last.cypher, error: null });
      const rows = rowsOf(result);
      return {
        question,
        cypher: last.cypher,
        explanation: last.explanation,
        embed: last.embed,
        columns: result.columns,
        rows,
        graph: graphOf(result),
        attempts,
        elapsedMs: result.consume?.().elapsedMs ?? null,
        model,
      };
    } catch (e) {
      const msg = (e as Error).message.slice(0, 600);
      attempts.push({ cypher: last.cypher, error: msg });
      messages.push({ role: "assistant", content: text }, { role: "user", content: `Relate rejected the query:\n${msg}\nFix it and reply with the JSON object.` });
    }
  }
  return { question, cypher: last.cypher, explanation: last.explanation, embed: last.embed, columns: [], rows: [], graph: { nodes: [], relationships: [] }, attempts, elapsedMs: null, model };
}

/** Names the model needs to ground the question (people, cities, trips, years). */
export function libraryContext(conn: RelateConnection, library: string): string {
  const one = (c: string) => rowsOf(conn.query(c, { library }))[0] ?? {};
  const people = rowsOf(
    conn.query(
      `MATCH (p:Person {library: $library}) WHERE NOT p.anonymous
       RETURN p.name AS name, p.relation AS relation, p.aliases AS aliases, p.isOwner AS owner, p.photoCount AS photos ORDER BY photos DESC LIMIT 30`,
      { library },
    ),
  );
  const facts = one(
    `MATCH (l:Library {id: $library}) OPTIONAL MATCH (l)-[:HOME]->(h:City)
     RETURN h.name AS home,
            COLLECT { MATCH (t:Trip {library: $library}) RETURN t.name } AS trips,
            COLLECT { MATCH (e:Event {library: $library}) RETURN DISTINCT e.city } AS cities,
            COUNT { MATCH (p:Photo {library: $library}) RETURN p } AS photos,
            COLLECT { MATCH (p:Photo {library: $library}) RETURN DISTINCT p.year } AS years`,
  );
  const uniq = (xs: unknown) => [...new Set((xs as unknown[] | undefined ?? []).filter(Boolean))];
  const years = uniq(facts.years) as number[];
  return [
    `library: ${library}, ${facts.photos} photos, years ${Math.min(...years)}-${Math.max(...years)}, home city: ${facts.home}`,
    `people: ${people.map((p) => `${p.owner ? "Me (owner)" : p.name}${p.relation ? ` [${p.relation}]` : ""}${(p.aliases as string[])?.length ? ` aka ${(p.aliases as string[]).slice(0, 3).join("/")}` : ""}`).join("; ")}`,
    `cities: ${uniq(facts.cities).slice(0, 40).join(", ")}`,
    `trips: ${uniq(facts.trips).slice(0, 30).join("; ")}`,
  ].join("\n");
}

export async function askCli(question: string, flags: Record<string, string>): Promise<void> {
  const db = openStore(flags.store ?? process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE, { readOnly: true });
  const conn = db.connect();
  const r = await ask(conn, question, flags.library ?? "album1", flags.model ?? ASK_MODEL);
  console.log(r.cypher + "\n");
  if (r.embed) console.log(`(embedded "${r.embed}" as $vector)`);
  console.log(r.explanation);
  for (const a of r.attempts.filter((a) => a.error)) console.log(`  retry after error: ${a.error}`);
  console.log(`\n${r.rows.length} rows`);
  const cols = r.columns.filter((c) => c !== "path");
  for (const row of r.rows.slice(0, 15)) console.log("• " + cols.map((c) => `${c}: ${cell(row[c])}`).join(" | "));
}
