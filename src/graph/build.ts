/**
 * Build the Relate store (data/photograph.rl) from ingest records.
 *
 * Graph model (see docs/graph-model.md):
 *   (:Library)<-[:IN_LIBRARY]-(:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(:Trip)
 *   (:Photo)-[:TAKEN_AT]->(:Place)-[:IN]->(:District)-[:IN]->(:City)-[:IN]->(:Region)-[:IN]->(:Country)
 *   (:Photo)-[:SHOT_WITH]->(:Device)<-[:OWNS]-(:Person)
 *   (:Photo)-[:HAS_FACE]->(:Face)-[:OF]->(:Person),  (:Photo)-[:DEPICTS]->(:Person)
 *   (:Photo)-[:TAGGED]->(:Tag),  (:Event)-[:THEN]->(:Event),  (:Event)-[:AT]->(:Place)
 *   (:Person)-[:APPEARS_WITH]-(:Person)  (derived in Cypher after load)
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataRoot, enabledLibraries, libraryLabels, loadRecords } from "../ingest/pipeline.js";
import { searchText } from "../ingest/vision.js";
import {
  clusterPlaces,
  findHome,
  inferOwnership,
  localEpoch,
  mode,
  segmentEvents,
  segmentTrips,
  type PhotoLite,
} from "./derive.js";
import { Geocoder, haversine, osmReverse, type OsmPlace } from "./geo.js";
import { hasCjk, nameEvents, translateNames, type NamingInput } from "./naming.js";
import { assignPeople, pseudonymsFor, type FaceRef, type Seeds } from "./people.js";
import { groupPets } from "../ingest/pets.js";
import { loadTagVectors, normTag, STOP_TAGS } from "../ingest/tags.js";
import { categoriesFor, mediaTypesFor, CATEGORIES } from "./categories.js";
import { openStore, type RelateConnection, type RelateDatabase } from "./relate.js";

/** Directory store (WAL + Parquet checkpoints): lets `relate --read-only=live` follow the running app. */
export const DEFAULT_STORE = join("data", "photograph");

export interface BuildOptions {
  store?: string;
  libraries?: string[];
  /** generate event titles with an LLM (cached); default true */
  nameWithLlm?: boolean;
  log?: (m: string) => void;
}

function batches<T>(xs: T[], n = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

function load(conn: RelateConnection, cypher: string, rows: unknown[]) {
  for (const b of batches(rows)) conn.query(cypher, { rows: b });
}

const SCHEMA = [
  "CREATE CONSTRAINT photo_id IF NOT EXISTS FOR (n:Photo) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT person_id IF NOT EXISTS FOR (n:Person) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT event_id IF NOT EXISTS FOR (n:Event) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT trip_id IF NOT EXISTS FOR (n:Trip) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT place_id IF NOT EXISTS FOR (n:Place) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT device_id IF NOT EXISTS FOR (n:Device) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT face_id IF NOT EXISTS FOR (n:Face) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT tag_id IF NOT EXISTS FOR (n:Tag) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT city_id IF NOT EXISTS FOR (n:City) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT district_id IF NOT EXISTS FOR (n:District) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT region_id IF NOT EXISTS FOR (n:Region) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT country_id IF NOT EXISTS FOR (n:Country) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT library_id IF NOT EXISTS FOR (n:Library) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT pet_id IF NOT EXISTS FOR (n:Pet) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT category_id IF NOT EXISTS FOR (n:Category) REQUIRE n.id IS UNIQUE",
  "CREATE INDEX photo_ts IF NOT EXISTS FOR (n:Photo) ON (n.ts)",
  "CREATE INDEX photo_file IF NOT EXISTS FOR (n:Photo) ON (n.file)",
  "CREATE INDEX person_name IF NOT EXISTS FOR (n:Person) ON (n.name)",
  "CREATE INDEX tag_name IF NOT EXISTS FOR (n:Tag) ON (n.name)",
  "CREATE INDEX city_name IF NOT EXISTS FOR (n:City) ON (n.name)",
  "CREATE INDEX event_start IF NOT EXISTS FOR (n:Event) ON (n.start)",
  "CREATE POINT INDEX photo_location IF NOT EXISTS FOR (n:Photo) ON (n.location)",
  "CREATE POINT INDEX place_location IF NOT EXISTS FOR (n:Place) ON (n.location)",
  "CREATE FULLTEXT INDEX photo_text IF NOT EXISTS FOR (n:Photo) ON EACH [n.caption, n.searchText] OPTIONS {indexConfig: {`fulltext.analyzer`: 'english'}}",
  "CREATE FULLTEXT INDEX name_text IF NOT EXISTS FOR (n:Person|Pet|Place|City|District|Event|Trip|Category) ON EACH [n.name, n.aliasText] OPTIONS {indexConfig: {`fulltext.analyzer`: 'standard-folding'}}",
];

function vectorIndexes(photoDims: number, faceDims: number): string[] {
  return [
    `CREATE VECTOR INDEX photo_embedding IF NOT EXISTS FOR (n:Photo) ON (n.embedding) WITH [n.library, n.year] OPTIONS {indexConfig: {\`vector.dimensions\`: ${photoDims}, \`vector.similarity_function\`: 'cosine'}}`,
    `CREATE VECTOR INDEX face_embedding IF NOT EXISTS FOR (n:Face) ON (n.embedding) WITH [n.library] OPTIONS {indexConfig: {\`vector.dimensions\`: ${faceDims}, \`vector.similarity_function\`: 'cosine'}}`,
  ];
}

function loadSeeds(library: string, root: string): Seeds | null {
  const p = join(root, "seeds", `${library}.json`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Seeds) : null;
}


function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * OSM often names several 200 m clusters with the same venue (a campus, a park).
 * Merge same-named places within 1.5 km into the biggest one, rewriting placeOf.
 */
function mergeNamedPlaces(rows: any[], placeOf: Map<string, string>): void {
  const byName = new Map<string, any[]>();
  for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
  const drop = new Set<string>();
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.photoCount - a.photoCount);
    for (const keeper of group) {
      if (drop.has(keeper.id)) continue;
      for (const other of group) {
        if (other === keeper || drop.has(other.id)) continue;
        if (haversine({ lat: keeper.lat, lon: keeper.lon }, { lat: other.lat, lon: other.lon }) > 1500) continue;
        const total = keeper.photoCount + other.photoCount;
        keeper.lat = (keeper.lat * keeper.photoCount + other.lat * other.photoCount) / total;
        keeper.lon = (keeper.lon * keeper.photoCount + other.lon * other.photoCount) / total;
        keeper.radius = Math.max(keeper.radius, Math.round(haversine({ lat: keeper.lat, lon: keeper.lon }, { lat: other.lat, lon: other.lon }) + other.radius));
        keeper.photoCount = total;
        drop.add(other.id);
        for (const [pid, plid] of placeOf) if (plid === other.id) placeOf.set(pid, keeper.id);
      }
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) if (drop.has(rows[i].id)) rows.splice(i, 1);
}

function hhmm(epoch: number): string {
  return new Date(epoch * 1000).toISOString().slice(11, 16);
}
function isoLocal(epoch: number): string {
  return new Date(epoch * 1000).toISOString().slice(0, 19);
}

/**
 * Returns the still-open writable handle: the Node client has no close(), and a
 * single-file .rl store refuses a second open (even read-only) while a writer holds it.
 */
export async function buildStore(opts: BuildOptions = {}): Promise<{ store: string; counts: Record<string, number>; db: RelateDatabase }> {
  const root = dataRoot();
  const log = opts.log ?? ((m: string) => console.log(m));
  const store = opts.store ?? process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE;
  const libs = opts.libraries ?? enabledLibraries(root);
  const geocoder = new Geocoder(join(root, "geo"));
  const osmCache = join(root, "cache", "osm-reverse-v2.json");
  // tag vocabulary embeddings: lets a one-word search skip the embedding API
  const tagVectors = loadTagVectors(root);
  const labels = libraryLabels(root);

  if (existsSync(store)) {
    // only ever delete something that is clearly a Relate store
    const isDirStore = existsSync(join(store, "manifest.json")) || existsSync(join(store, ".relate"));
    if (!store.endsWith(".rl") && !isDirStore) throw new Error(`refusing to replace ${store}: not a Relate store`);
    rmSync(store, { recursive: true, force: true });
  }
  if (existsSync(`${store}.wal`)) rmSync(`${store}.wal`, { force: true });
  const db = openStore(store);
  const conn = db.connect();
  for (const s of SCHEMA) conn.query(s);
  let vectorsCreated = false;

  // Photo ids are content hashes and unique in the store, so a photo that appears in two libraries
  // (a folder and its parent, say) is loaded once, into the library that sorts first.
  const loadedPhotos = new Set<string>();
  for (const lib of [...libs].sort()) {
    const all = loadRecords(lib, root).filter((r) => r.derived);
    const records = all.filter((r) => !loadedPhotos.has(r.id));
    if (records.length < all.length) log(`[${lib}] skipping ${all.length - records.length} photos already loaded from another library`);
    for (const r of records) loadedPhotos.add(r.id);
    if (!records.length) continue;
    log(`[${lib}] ${records.length} photos`);
    const recById = new Map(records.map((r) => [r.id, r]));

    // ---------- time + location ----------
    const lite: PhotoLite[] = records.map((r) => {
      const lat = r.exif?.lat ?? r.sidecar?.latitude ?? null;
      const lon = r.exif?.lon ?? r.sidecar?.longitude ?? null;
      return {
        id: r.id,
        localTime: r.exif?.localTime ?? (r.sidecar?.time ? r.sidecar.time.slice(0, 19) : null),
        lat: lat === null || lon === null ? null : lat,
        lon: lat === null || lon === null ? null : lon,
        device: r.exif?.make || r.exif?.model ? `${r.exif?.make ?? ""} ${r.exif?.model ?? ""}`.trim() : null,
        frontCamera: !!r.exif?.isFrontCamera,
      };
    });
    const liteById = new Map(lite.map((p) => [p.id, p]));

    // ---------- places + geography ----------
    const places = clusterPlaces(lite, `${lib}:place:`);
    const placeOf = new Map<string, string>();
    const geoNodes = { countries: new Map<string, any>(), regions: new Map<string, any>(), cities: new Map<string, any>(), districts: new Map<string, any>() };
    const placeRows: any[] = [];
    for (const pl of places) {
      for (const id of pl.photoIds) placeOf.set(id, pl.id);
      const g = geocoder.reverse(pl.center);
      const osm: OsmPlace | null = await osmReverse(pl.center, osmCache);
      const visions = pl.photoIds.map((id) => recById.get(id)?.vision).filter(Boolean);
      const landmark = mode(visions.map((v) => v!.landmark).filter((x): x is string => !!x));
      const scene = mode(visions.map((v) => v!.scene).filter(Boolean));
      const placeType = mode(visions.map((v) => v!.place_type).filter(Boolean));
      let cityId: string | null = null;
      if (g) {
        const m = g.metro;
        const countryId = `country:${m.country}`;
        const regionId = `region:${m.country}:${m.admin1}`;
        cityId = `city:${m.geonameId}`;
        geoNodes.countries.set(countryId, { id: countryId, name: m.countryName, code: m.country });
        geoNodes.regions.set(regionId, { id: regionId, name: m.admin1 || m.countryName, country: countryId });
        geoNodes.cities.set(cityId, { id: cityId, name: m.name, lat: m.lat, lon: m.lon, population: m.population, region: regionId });
      }
      let districtId: string | null = null;
      const districtName = osm?.district ?? (g && g.nearest.geonameId !== g.metro.geonameId ? g.nearest.name : null);
      if (cityId && districtName && districtName !== geoNodes.cities.get(cityId)?.name) {
        districtId = `${cityId}:district:${districtName}`;
        geoNodes.districts.set(districtId, { id: districtId, name: districtName, city: cityId });
      }
      const area = districtName ?? geoNodes.cities.get(cityId ?? "")?.name ?? "unknown area";
      const osmName = osm && osm.category !== "highway" ? osm.nameEn || osm.name : null;
      const name =
        osmName ||
        landmark ||
        (osm?.road ? `${capitalise(scene ?? "Place")} on ${osm.road}` : null) ||
        `${capitalise(scene ?? "Place")} in ${area}`;
      placeRows.push({
        id: pl.id,
        library: lib,
        name,
        localName: osm?.name && osm.name !== name ? osm.name : null,
        roadLocal: !osmName && !landmark && osm?.road ? osm.road : null,
        kind: placeType ?? osm?.type ?? null,
        osmType: osm?.type ?? null,
        category: osm?.category ?? null,
        address: osm?.displayName ?? null,
        lat: pl.center.lat,
        lon: pl.center.lon,
        radius: pl.radius,
        photoCount: pl.photoIds.length,
        parent: districtId ?? cityId,
      });
    }

    mergeNamedPlaces(placeRows, placeOf);
    // English names for CJK venue/road names (original kept as localName)
    const translated = await translateNames(
      placeRows.flatMap((r) => [r.name, r.roadLocal].filter(Boolean)),
      opts.nameWithLlm ?? true,
    );
    for (const r of placeRows) {
      if (hasCjk(r.name)) {
        r.localName = r.localName ?? r.name;
        r.name = translated.get(r.name) ?? r.name;
      }
      if (r.roadLocal && translated.has(r.roadLocal)) r.name = r.name.replace(r.roadLocal, translated.get(r.roadLocal)!);
      delete r.roadLocal;
    }

    // ---------- events + trips ----------
    const home = findHome(lite);
    const events = segmentEvents(lite, `${lib}:event:`);
    const trips = segmentTrips(events, home, `${lib}:trip:`);
    const eventOf = new Map<string, string>();
    for (const e of events) for (const id of e.photoIds) eventOf.set(id, e.id);
    const tripOf = new Map<string, string>();
    for (const t of trips) for (const id of t.eventIds) tripOf.set(id, t.id);
    const placeById = new Map(placeRows.map((p) => [p.id, p]));
    const cityOfPlace = (pid: string | undefined) => {
      const p = pid ? placeById.get(pid) : null;
      if (!p?.parent) return null;
      return geoNodes.cities.get(p.parent) ?? geoNodes.cities.get(geoNodes.districts.get(p.parent)?.city);
    };

    const namingInputs: NamingInput[] = events.map((e) => {
      const placeIds = e.photoIds.map((id) => placeOf.get(id)).filter(Boolean) as string[];
      const topPlaces = [...new Set(placeIds)].map((id) => placeById.get(id)!.name);
      return {
        key: e.id.split(":").pop()!,
        date: isoLocal(e.start).slice(0, 10),
        hours: `${hhmm(e.start)}-${hhmm(e.end)}`,
        places: topPlaces,
        city: cityOfPlace(mode(placeIds))?.name ?? null,
        captions: e.photoIds.map((id) => recById.get(id)?.vision?.caption ?? "").filter(Boolean),
      };
    });
    const titles = await nameEvents(namingInputs, opts.nameWithLlm ?? true);

    const eventRows = events.map((e) => {
      const placeIds = e.photoIds.map((id) => placeOf.get(id)).filter(Boolean) as string[];
      const mainPlace = mode(placeIds) ?? null;
      const city = cityOfPlace(mainPlace ?? undefined);
      return {
        id: e.id,
        library: lib,
        name: titles.get(e.id.split(":").pop()!) ?? isoLocal(e.start).slice(0, 10),
        start: isoLocal(e.start),
        end: isoLocal(e.end),
        startTs: e.start,
        endTs: e.end,
        date: isoLocal(e.start).slice(0, 10),
        photoCount: e.photoIds.length,
        lat: e.center?.lat ?? null,
        lon: e.center?.lon ?? null,
        place: mainPlace,
        city: city?.name ?? null,
        trip: tripOf.get(e.id) ?? null,
        awayFromHomeKm: e.center && home ? Math.round(haversine(e.center, home) / 1000) : null,
      };
    });
    const tripRows = trips.map((t) => {
      const evs = eventRows.filter((e) => t.eventIds.includes(e.id));
      const cities = evs.map((e) => e.city).filter(Boolean) as string[];
      const dest = mode(cities) ?? "somewhere";
      const start = isoLocal(t.start);
      const end = isoLocal(t.end);
      const days = Math.max(1, Math.round((localEpoch(end.slice(0, 10) + "T00:00:00") - localEpoch(start.slice(0, 10) + "T00:00:00")) / 86400) + 1);
      const month = new Date(t.start * 1000).toLocaleString("en", { month: "short", timeZone: "UTC" });
      return {
        id: t.id,
        library: lib,
        name: `Trip to ${dest}, ${month} ${start.slice(0, 4)}`,
        destination: dest,
        cities: [...new Set(cities)],
        start,
        end,
        startTs: t.start,
        endTs: t.end,
        days,
        eventCount: t.eventIds.length,
      };
    });

    // ---------- people ----------
    const seeds = loadSeeds(lib, root);
    const faceRefs: FaceRef[] = [];
    for (const r of records)
      (r.faces ?? []).forEach((f, i) => {
        faceRefs.push({ photoId: r.id, file: r.file, index: i, embedding: f.embedding, box: f.box, score: f.score });
        for (const dup of r.duplicates ?? []) void dup; // duplicates share faces
      });
    // seeds label photos by file name; make duplicates resolvable too
    if (seeds?.labeled) {
      for (const r of records)
        for (const dup of r.duplicates ?? [])
          if (seeds.labeled[dup] && !seeds.labeled[r.file]) seeds.labeled[r.file] = seeds.labeled[dup];
    }
    const { people, assignments } = assignPeople(faceRefs, seeds, seeds?.people?.length ? [] : pseudonymsFor(lib));
    const personId = (key: string) => (key.startsWith(`${lib}:`) ? key : `${lib}:${key}`);
    const depicted = new Map<string, Set<string>>();
    for (const a of assignments)
      if (a.personKey) depicted.set(a.face.photoId, new Set([...(depicted.get(a.face.photoId) ?? []), personId(a.personKey)]));
    const owner = people.find((p) => p.isOwner);
    const ownerId = owner ? personId(owner.key) : null;

    // ---------- devices ----------
    const ownership = inferOwnership(
      lite
        .filter((p) => p.device)
        .map((p) => ({
          photoId: p.id,
          device: p.device!,
          frontCamera: p.frontCamera,
          month: p.localTime?.slice(0, 7) ?? null,
          depicted: [...(depicted.get(p.id) ?? [])],
        })),
      ownerId,
    );
    const devices = [...new Set(lite.map((p) => p.device).filter(Boolean) as string[])];

    // ---------- write ----------
    if (!vectorsCreated) {
      const pd = records.find((r) => r.embedding)?.embedding?.length ?? 768;
      const fd = faceRefs[0]?.embedding.length ?? 128;
      for (const s of vectorIndexes(pd, fd)) conn.query(s);
      vectorsCreated = true;
    }
    conn.query("CREATE (:Library {id: $id, name: $name, homeLat: $lat, homeLon: $lon})", {
      id: lib,
      name: labels[lib] ?? lib,
      lat: home?.lat ?? null,
      lon: home?.lon ?? null,
    });
    load(conn, "UNWIND $rows AS r MERGE (c:Country {id: r.id}) SET c.name = r.name, c.code = r.code", [...geoNodes.countries.values()]);
    load(conn, "UNWIND $rows AS r MERGE (x:Region {id: r.id}) SET x.name = r.name WITH x, r MATCH (c:Country {id: r.country}) MERGE (x)-[:IN]->(c)", [...geoNodes.regions.values()]);
    load(
      conn,
      "UNWIND $rows AS r MERGE (x:City {id: r.id}) SET x.name = r.name, x.population = r.population, x.location = point({latitude: r.lat, longitude: r.lon}) WITH x, r MATCH (g:Region {id: r.region}) MERGE (x)-[:IN]->(g)",
      [...geoNodes.cities.values()],
    );
    load(conn, "UNWIND $rows AS r MERGE (x:District {id: r.id}) SET x.name = r.name WITH x, r MATCH (c:City {id: r.city}) MERGE (x)-[:IN]->(c)", [...geoNodes.districts.values()]);
    load(
      conn,
      `UNWIND $rows AS r CREATE (p:Place {id: r.id, library: r.library, name: r.name, localName: r.localName, aliasText: r.localName, kind: r.kind, osmType: r.osmType, category: r.category, address: r.address,
         location: point({latitude: r.lat, longitude: r.lon}), radius: r.radius, photoCount: r.photoCount})
       WITH p, r MATCH (parent) WHERE (parent:District OR parent:City) AND parent.id = r.parent CREATE (p)-[:IN]->(parent)`,
      placeRows,
    );
    if (home) {
      conn.query(
        `MATCH (l:Library {id: $lib}) MATCH (c:City) WITH l, c ORDER BY point.distance(c.location, point({latitude: $lat, longitude: $lon})) LIMIT 1 CREATE (l)-[:HOME]->(c)`,
        { lib, lat: home.lat, lon: home.lon },
      );
    }
    load(
      conn,
      `UNWIND $rows AS r CREATE (t:Trip {id: r.id, library: r.library, name: r.name, aliasText: r.destination, destination: r.destination, cities: r.cities,
         start: localdatetime(r.start), end: localdatetime(r.end), startTs: r.startTs, endTs: r.endTs, days: r.days, eventCount: r.eventCount})`,
      tripRows,
    );
    load(
      conn,
      `UNWIND $rows AS r CREATE (e:Event {id: r.id, library: r.library, name: r.name, start: localdatetime(r.start), end: localdatetime(r.end),
         startTs: r.startTs, endTs: r.endTs, date: date(r.date), photoCount: r.photoCount, city: r.city, awayFromHomeKm: r.awayFromHomeKm,
         location: CASE WHEN r.lat IS NULL THEN null ELSE point({latitude: r.lat, longitude: r.lon}) END})
       WITH e, r
       CALL (e, r) { MATCH (t:Trip {id: r.trip}) CREATE (e)-[:PART_OF]->(t) }
       CALL (e, r) { MATCH (pl:Place {id: r.place}) CREATE (e)-[:AT]->(pl) }`,
      eventRows,
    );
    // THEN chain between consecutive events, with the gap in hours
    const chain = eventRows.slice(1).map((e, i) => ({ a: eventRows[i].id, b: e.id, gapHours: Math.round(((e.startTs - eventRows[i].endTs) / 3600) * 10) / 10 }));
    load(conn, "UNWIND $rows AS r MATCH (a:Event {id: r.a}), (b:Event {id: r.b}) CREATE (a)-[:THEN {gapHours: r.gapHours}]->(b)", chain);
    // trip -> visited cities
    load(
      conn,
      "UNWIND $rows AS r MATCH (t:Trip {id: r.id}) UNWIND r.cities AS cname MATCH (e:Event {city: cname})-[:PART_OF]->(t) WITH DISTINCT t, cname MATCH (c:City {name: cname}) MERGE (t)-[:VISITED]->(c)",
      tripRows,
    );

    load(
      conn,
      "UNWIND $rows AS r CREATE (d:Device {id: r.id, library: r.library, name: r.name, make: r.make, model: r.model})",
      devices.map((d) => ({ id: `${lib}:device:${d}`, library: lib, name: d, make: d.split(" ")[0], model: d.split(" ").slice(1).join(" ") })),
    );
    load(
      conn,
      `UNWIND $rows AS r CREATE (p:Person {id: r.id, library: r.library, name: r.name, aliases: r.aliases, aliasText: r.aliasText,
         relation: r.relation, isOwner: r.isOwner, anonymous: r.anonymous})`,
      people.map((p) => ({
        id: personId(p.key),
        library: lib,
        name: p.name,
        aliases: p.aliases,
        aliasText: [p.relation, ...p.aliases].filter(Boolean).join(" "),
        relation: p.relation,
        isOwner: p.isOwner,
        anonymous: p.anonymous,
      })),
    );
    if (ownerId) conn.query("MATCH (l:Library {id: $lib}), (p:Person {id: $pid}) CREATE (l)-[:OWNED_BY]->(p)", { lib, pid: ownerId });
    load(
      conn,
      "UNWIND $rows AS r MATCH (p:Person {id: r.person}), (d:Device {id: r.device}) CREATE (p)-[:OWNS {confidence: r.confidence, evidence: r.evidence}]->(d)",
      ownership.map((o) => ({ person: o.person, device: `${lib}:device:${o.device}`, confidence: o.confidence, evidence: o.evidence })),
    );

    // photos
    const photoRows = records.map((r) => {
      const p = liteById.get(r.id)!;
      const v = r.vision;
      return {
        id: r.id,
        library: lib,
        file: r.file,
        files: [r.file, ...(r.duplicates ?? [])],
        takenAt: p.localTime,
        ts: p.localTime ? localEpoch(p.localTime) : null,
        year: p.localTime ? Number(p.localTime.slice(0, 4)) : null,
        month: p.localTime ? Number(p.localTime.slice(5, 7)) : null,
        hour: p.localTime ? Number(p.localTime.slice(11, 13)) : null,
        lat: p.lat,
        lon: p.lon,
        width: r.width ?? null,
        height: r.height ?? null,
        thumb: r.derived!.thumb,
        preview: r.derived!.preview,
        caption: v?.caption ?? null,
        scene: v?.scene ?? null,
        setting: v?.setting ?? null,
        placeType: v?.place_type ?? null,
        timeOfDay: v?.time_of_day ?? null,
        weather: v?.weather ?? null,
        mood: v?.mood ?? null,
        kind: v?.photo_kind ?? null,
        landmark: v?.landmark ?? null,
        text: v?.visible_text?.join(" | ") || null,
        tags: v?.tags ?? [],
        objects: v?.objects ?? [],
        peopleCount: v?.people_count ?? null,
        searchText: v ? searchText(v) : null,
        selfie: p.frontCamera,
        mediaTypes: mediaTypesFor(r, p.frontCamera),
        camera: p.device,
        embedding: r.embedding ?? null,
        device: p.device ? `${lib}:device:${p.device}` : null,
        place: placeOf.get(r.id) ?? null,
        event: eventOf.get(r.id) ?? null,
      };
    });
    load(
      conn,
      `UNWIND $rows AS r
       CREATE (p:Photo {id: r.id, library: r.library, file: r.file, files: r.files,
         takenAt: CASE WHEN r.takenAt IS NULL THEN null ELSE localdatetime(r.takenAt) END, ts: r.ts, year: r.year, month: r.month, hour: r.hour,
         location: CASE WHEN r.lat IS NULL THEN null ELSE point({latitude: r.lat, longitude: r.lon}) END,
         width: r.width, height: r.height, thumb: r.thumb, preview: r.preview, caption: r.caption, scene: r.scene, setting: r.setting,
         placeType: r.placeType, timeOfDay: r.timeOfDay, weather: r.weather, mood: r.mood, kind: r.kind, landmark: r.landmark, text: r.text,
         tags: r.tags, objects: r.objects, peopleCount: r.peopleCount, searchText: r.searchText, selfie: r.selfie, mediaTypes: r.mediaTypes, camera: r.camera,
         embedding: CASE WHEN r.embedding IS NULL THEN null ELSE vector(r.embedding, size(r.embedding), FLOAT32) END})
       WITH p, r
       MATCH (l:Library {id: r.library}) CREATE (p)-[:IN_LIBRARY]->(l)
       WITH p, r
       CALL (p, r) { MATCH (d:Device {id: r.device}) CREATE (p)-[:SHOT_WITH]->(d) }
       CALL (p, r) { MATCH (pl:Place {id: r.place}) CREATE (p)-[:TAKEN_AT]->(pl) }
       CALL (p, r) { MATCH (e:Event {id: r.event}) CREATE (p)-[:PART_OF]->(e) }`,
      photoRows,
    );

    // faces + depictions
    const faceRows = assignments.map((a) => ({
      id: `${a.face.photoId}:f${a.face.index}`,
      library: lib,
      photo: a.face.photoId,
      x: a.face.box[0],
      y: a.face.box[1],
      w: a.face.box[2],
      h: a.face.box[3],
      score: a.face.score,
      embedding: a.face.embedding,
      person: a.personKey ? personId(a.personKey) : null,
      similarity: Math.round(a.similarity * 1000) / 1000,
      source: a.source,
    }));
    load(
      conn,
      `UNWIND $rows AS r MATCH (p:Photo {id: r.photo})
       CREATE (p)-[:HAS_FACE]->(f:Face {id: r.id, library: r.library, x: r.x, y: r.y, w: r.w, h: r.h, score: r.score, embedding: CASE WHEN r.embedding IS NULL THEN null ELSE vector(r.embedding, size(r.embedding), FLOAT32) END})
       WITH f, r, p
       CALL (f, r, p) { MATCH (person:Person {id: r.person}) CREATE (f)-[:OF {similarity: r.similarity, source: r.source}]->(person)
                        MERGE (p)-[:DEPICTS]->(person) }`,
      faceRows,
    );

    // tags
    const tagRows: { photo: string; tag: string; kind: string }[] = [];
    for (const r of records) {
      const v = r.vision;
      if (!v) continue;
      const add = (t: string, kind: string) => {
        const n = normTag(t);
        if (n && !STOP_TAGS.has(n)) tagRows.push({ photo: r.id, tag: n, kind });
      };
      v.tags.forEach((t) => add(t, "tag"));
      v.objects.forEach((t) => add(t, "object"));
      v.animals.forEach((t) => add(t, "animal"));
      v.food.forEach((t) => add(t, "food"));
      v.activities.forEach((t) => add(t, "activity"));
    }
    const uniqTags = [...new Map(tagRows.map((t) => [t.tag, t])).values()].map((t) => ({ ...t, embedding: tagVectors[t.tag] ?? null }));
    load(conn, "UNWIND $rows AS r MERGE (t:Tag {id: r.tag}) ON CREATE SET t.name = r.tag, t.kind = r.kind, t.embedding = CASE WHEN r.embedding IS NULL THEN null ELSE vector(r.embedding, size(r.embedding), FLOAT32) END", uniqTags);
    load(conn, "UNWIND $rows AS r MATCH (p:Photo {id: r.photo}), (t:Tag {id: r.tag}) MERGE (p)-[:TAGGED]->(t)", tagRows);

    // categories (groupings derived from tags, objects and scene)
    const catRows: { photo: string; category: string }[] = [];
    for (const r of records) for (const c of categoriesFor(r)) catRows.push({ photo: r.id, category: c });
    load(conn, "UNWIND $rows AS r MERGE (c:Category {id: r.id}) ON CREATE SET c.name = r.name, c.icon = r.icon, c.order = r.order", CATEGORIES.map((c, i) => ({ id: c.name, name: c.name, icon: c.icon, order: i })));
    load(conn, "UNWIND $rows AS r MATCH (p:Photo {id: r.photo}), (c:Category {id: r.category}) MERGE (p)-[:IN_CATEGORY]->(c)", catRows);

    // pets: individual animals recurring across the library
    const pets = await groupPets(records, opts.nameWithLlm ?? true);
    load(
      conn,
      "UNWIND $rows AS r CREATE (:Pet {id: r.id, library: r.library, name: r.name, aliasText: r.species, species: r.species, description: r.description})",
      pets.map((g) => ({ id: `${lib}:${g.key}`, library: lib, name: g.name, species: g.species, description: g.description })),
    );
    load(
      conn,
      "UNWIND $rows AS r MATCH (p:Photo {id: r.photo}), (pet:Pet {id: r.pet}) MERGE (p)-[:DEPICTS]->(pet)",
      pets.flatMap((g) => g.photos.map((photo) => ({ photo, pet: `${lib}:${g.key}` }))),
    );

    log(`  places ${placeRows.length}, events ${eventRows.length}, trips ${tripRows.length}, people ${people.length}, pets ${pets.length}, faces ${faceRows.length}, devices ${devices.length}, owned ${ownership.length}, tags ${uniqTags.length}, categorised ${catRows.length}`);
  }

  // ---------- derived relationships, computed in Cypher ----------
  conn.query(
    `MATCH (a:Person)<-[:DEPICTS]-(p:Photo)-[:DEPICTS]->(b:Person)
     WHERE a.id < b.id
     WITH a, b, count(DISTINCT p) AS photos, min(p.takenAt) AS first, max(p.takenAt) AS last
     OPTIONAL MATCH (a)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(e:Event)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(b)
     WITH a, b, photos, first, last, count(DISTINCT e) AS events
     CREATE (a)-[:APPEARS_WITH {photos: photos, events: events, first: first, last: last}]->(b)`,
  );
  conn.query(
    `MATCH (person:Person)<-[:DEPICTS]-(p:Photo)
     WITH person, count(p) AS n, min(p.takenAt) AS first, max(p.takenAt) AS last
     SET person.photoCount = n, person.firstSeen = first, person.lastSeen = last`,
  );
  conn.query(`MATCH (t:Tag)<-[:TAGGED]-(p:Photo) WITH t, count(p) AS n SET t.photoCount = n`);
  conn.query(
    `MATCH (pet:Pet)<-[:DEPICTS]-(p:Photo)
     WITH pet, count(p) AS n, min(p.takenAt) AS first, max(p.takenAt) AS last
     SET pet.photoCount = n, pet.firstSeen = first, pet.lastSeen = last`,
  );

  db.checkpoint();
  const counts: Record<string, number> = {};
  for (const row of conn.query("MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS n ORDER BY label").rows as any[]) counts[row.label] = Number(row.n);
  for (const row of conn.query("MATCH ()-[r]->() RETURN type(r) AS t, count(*) AS n ORDER BY t").rows as any[]) counts[`:${row.t}`] = Number(row.n);
  log(`store written: ${store}`);
  log(JSON.stringify(counts));
  return { store, counts, db };
}
