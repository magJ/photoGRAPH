/**
 * Named queries: questions a normal photo app can't answer, because the answer is
 * spread across photos, people, devices, places and time. Each one is plain Cypher
 * run by Relate, parameterised, and tagged with the Relate features it exercises.
 *
 * Conventions: every query takes $library; queries that return `photos` return a list
 * of photo maps (id, thumb, caption, takenAt) for the UI grid; queries that return
 * `path`/`paths` feed the animated graph view.
 */

export type ParamType = "person" | "photo" | "text" | "number" | "year" | "place" | "event" | "trip" | "vector-text";

export interface ParamSpec {
  name: string;
  type: ParamType;
  label: string;
  default?: unknown;
  /** for vector-text: the Cypher parameter that receives the embedding of this text */
  vectorParam?: string;
}

export interface NamedQuery {
  name: string;
  title: string;
  question: string;
  description: string;
  features: string[];
  params: ParamSpec[];
  cypher: string;
  /** used when a vector-text param can't be embedded (no API key, not cached) */
  offlineCypher?: string;
}

/** A photo as the UI wants it. Use as `photoMap(p)` inside Cypher via string templating. */
const PHOTO = (v: string) =>
  `{id: ${v}.id, thumb: ${v}.thumb, preview: ${v}.preview, caption: ${v}.caption, takenAt: ${v}.takenAt, file: ${v}.file}`;

export const QUERIES: NamedQuery[] = [
  {
    name: "present-not-pictured",
    title: "Present but not pictured",
    question: "Photos that look like this one, from trips this person was on, even when they aren't in the frame.",
    description:
      "A person counts as present at an event if a face in any photo of that event is theirs, or if the photos were shot " +
      "on a phone they own (they were behind the camera). Events are widened to whole trips. The vector search is then " +
      "restricted to that graph-derived candidate set, and photos that already show the person are dropped.",
    features: ["vector SEARCH restricted by a graph-computed set (WHERE p IN pool)", "CALL subquery with UNION", "4-hop traversal", "ownership inference"],
    params: [
      { name: "person", type: "person", label: "Person" },
      { name: "photoId", type: "photo", label: "Looks like this photo" },
      { name: "limit", type: "number", label: "Results", default: 24 },
    ],
    cypher: `
MATCH (person:Person {library: $library, name: $person})
MATCH (ref:Photo {id: $photoId})
CALL (person) {
  MATCH (person)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(e:Event) RETURN e, 'pictured' AS how
  UNION
  MATCH (person)-[:OWNS]->(:Device)<-[:SHOT_WITH]-(:Photo)-[:PART_OF]->(e:Event) RETURN e, 'behind the camera' AS how
}
WITH ref, person, collect(DISTINCT e) AS attended
UNWIND attended AS e
OPTIONAL MATCH (e)-[:PART_OF]->(t:Trip)<-[:PART_OF]-(sibling:Event)
WITH ref, person, collect(DISTINCT e) + collect(DISTINCT sibling) AS scope
UNWIND scope AS ev
MATCH (cand:Photo)-[:PART_OF]->(ev)
WHERE cand <> ref AND NOT (cand)-[:DEPICTS]->(person)
WITH ref, person, collect(DISTINCT cand) AS pool
MATCH (p:Photo)
SEARCH p IN (VECTOR INDEX photo_embedding FOR ref.embedding WHERE p IN pool LIMIT $limit)
SCORE AS similarity
MATCH (p)-[:PART_OF]->(ev:Event)
OPTIONAL MATCH (ev)-[:PART_OF]->(trip:Trip)
// evidence: how we know the person was there (a photo of them in this event or trip, or their phone shot this one)
CALL (person, p, ev, trip) {
  OPTIONAL MATCH e1 = (person)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(ev)<-[:PART_OF]-(p)
  OPTIONAL MATCH e2 = (person)-[:OWNS]->(:Device)<-[:SHOT_WITH]-(p)
  OPTIONAL MATCH e3 = (person)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(trip)<-[:PART_OF]-(ev)<-[:PART_OF]-(p)
  RETURN coalesce(e2, e1, e3) AS evidence LIMIT 1
}
RETURN ${PHOTO("p")} AS photo, round(similarity * 1000) / 1000 AS similarity, ev.name AS event, trip.name AS trip,
       CASE WHEN evidence IS NULL THEN null WHEN length(evidence) = 2 THEN 'their phone took it'
            WHEN length(evidence) = 3 THEN 'pictured at this event' ELSE 'pictured on this trip' END AS how,
       evidence
ORDER BY similarity DESC`,
  },
  {
    name: "who-took-this",
    title: "Who took this?",
    question: "Who was holding the camera for this photo?",
    description:
      "Combines three kinds of evidence: the owner of the device that shot it (inferred from selfies and usage), people " +
      "who appear elsewhere in the same event but not in this photo, and how often each candidate appears with the people " +
      "who are in it. A front-camera shot is a selfie, so the photographer is in frame.",
    features: ["OPTIONAL MATCH evidence gathering", "COUNT {} subqueries", "relationship properties (OWNS.confidence)"],
    params: [{ name: "photoId", type: "photo", label: "Photo" }],
    cypher: `
MATCH (p:Photo {id: $photoId})
OPTIONAL MATCH (p)-[:PART_OF]->(e:Event)
OPTIONAL MATCH (p)-[:SHOT_WITH]->(d:Device)
OPTIONAL MATCH (p)-[:DEPICTS]->(inFrame:Person)
WITH p, e, d, collect(DISTINCT inFrame) AS inFrame
MATCH (cand:Person {library: p.library})
WHERE NOT cand IN inFrame OR p.selfie
OPTIONAL MATCH (cand)-[own:OWNS]->(d)
WITH p, e, d, inFrame, cand, own,
     COUNT { (cand)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(e) } AS atEvent,
     reduce(s = 0, x IN [(cand)-[w:APPEARS_WITH]-(o) WHERE o IN inFrame | w.photos] | s + x) AS withSubjects
WITH p, d, inFrame, cand, own, atEvent, withSubjects,
     CASE WHEN p.selfie AND cand IN inFrame THEN 1.0 ELSE 0.0 END
       + CASE WHEN own IS NULL THEN 0.0 ELSE 0.6 * own.confidence END
       + CASE WHEN atEvent > 0 THEN 0.25 + 0.02 * atEvent ELSE 0.0 END
       + 0.01 * withSubjects AS score
WHERE score > 0
CALL (cand, p, d) {
  OPTIONAL MATCH ev1 = (cand)-[:OWNS]->(d)<-[:SHOT_WITH]-(p)
  OPTIONAL MATCH ev2 = (cand)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(:Event)<-[:PART_OF]-(p)
  RETURN coalesce(ev1, ev2) AS evidence LIMIT 1
}
RETURN cand.name AS person, round(score * 100) / 100 AS score,
       CASE WHEN p.selfie AND cand IN inFrame THEN 'front camera: a selfie' END AS selfie,
       CASE WHEN own IS NULL THEN null ELSE d.name + ' (' + own.evidence + ')' END AS ownsDevice,
       atEvent AS photosOfThemAtThisEvent, withSubjects AS photosWithPeopleInFrame,
       [x IN inFrame | x.name] AS inFrame, d.name AS device, evidence
ORDER BY score DESC LIMIT 5`,
  },
  {
    name: "what-happened-before",
    title: "What happened before/after…",
    question: "Where did we eat the night before the museum?",
    description:
      "Finds the anchor event by full-text search over captions, walks the :THEN chain of events backwards (or forwards) " +
      "with a quantified path pattern, and keeps events within the time window that contain photos matching the second search.",
    features: ["FULLTEXT SEARCH", "quantified path pattern (:THEN){1,8}", "list predicates over a path"],
    params: [
      { name: "anchor", type: "text", label: "Anchor (e.g. museum)", default: "museum" },
      { name: "what", type: "text", label: "Looking for (e.g. dinner restaurant food)", default: "dinner restaurant food meal hotpot" },
      { name: "direction", type: "text", label: "before | after", default: "before" },
      { name: "withinHours", type: "number", label: "Within hours", default: 36 },
    ],
    cypher: `
MATCH (m:Photo)
SEARCH m IN (FULLTEXT INDEX photo_text FOR $anchor LIMIT 30)
SCORE AS anchorScore
WHERE m.library = $library
MATCH (m)-[:PART_OF]->(anchor:Event)
WITH anchor, max(anchorScore) AS anchorScore
ORDER BY anchorScore DESC LIMIT 5
MATCH path = (a:Event)-[:THEN]->{1,8}(b:Event)
WHERE ($direction = 'before' AND b = anchor AND anchor.startTs - a.endTs <= $withinHours * 3600)
   OR ($direction = 'after' AND a = anchor AND b.startTs - anchor.endTs <= $withinHours * 3600)
WITH anchor, CASE WHEN $direction = 'before' THEN a ELSE b END AS other, path
MATCH (hit:Photo)-[:PART_OF]->(other)
WHERE hit.searchText IS NOT NULL
  AND any(w IN split(toLower($what), ' ') WHERE w <> '' AND toLower(hit.searchText) CONTAINS w)
WITH anchor, other, path, collect(${PHOTO("hit")})[..8] AS photos
RETURN anchor.name AS anchorEvent, toString(anchor.start) AS anchorTime, other.name AS event, toString(other.start) AS time,
       other.city AS city, [(other)-[:AT]->(pl:Place) | pl.name][0] AS place, photos, path
ORDER BY anchorTime, time`,
  },
  {
    name: "bridges",
    title: "Who connects whom",
    question: "Who appears with people who never appear together, and which photos prove it?",
    description:
      "Every pair of people photographed together has an :APPEARS_WITH edge (built in Cypher during load). A bridge is a " +
      "person who has photos with A and with B, where A and B have none together. Evidence photos are returned for both sides.",
    features: ["pattern negation NOT (a)-[:APPEARS_WITH]-(c)", "pattern comprehension for evidence", "derived relationships"],
    params: [{ name: "limit", type: "number", label: "Results", default: 10 }],
    cypher: `
MATCH (a:Person {library: $library})-[:APPEARS_WITH]-(b:Person)-[:APPEARS_WITH]-(c:Person)
WHERE a.id < c.id AND NOT (a)-[:APPEARS_WITH]-(c) AND NOT a.anonymous AND NOT c.anonymous
WITH b, collect(DISTINCT [a, c]) AS pairs
WITH b, pairs, size(pairs) AS bridged
ORDER BY bridged DESC LIMIT $limit
UNWIND pairs[..3] AS pair
WITH b, bridged, pair[0] AS a, pair[1] AS c
CALL (a, b, c) {
  MATCH e = (a)<-[:DEPICTS]-(:Photo)-[:DEPICTS]->(b)<-[:DEPICTS]-(:Photo)-[:DEPICTS]->(c)
  RETURN e AS evidence LIMIT 1
}
RETURN b.name AS bridge, bridged AS pairsBridged, a.name AS personA, c.name AS personB, evidence,
  [(a)<-[:DEPICTS]-(p:Photo)-[:DEPICTS]->(b) | ${PHOTO("p")}][..2] AS withA,
  [(c)<-[:DEPICTS]-(p:Photo)-[:DEPICTS]->(b) | ${PHOTO("p")}][..2] AS withB`,
  },
  {
    name: "social-graph",
    title: "Who appears with whom",
    question: "Who appears together, how often, and since when?",
    description: "The co-appearance network: people as nodes, :APPEARS_WITH edges weighted by shared photos and events.",
    features: ["derived relationships with properties", "graph() result for visualisation"],
    params: [{ name: "minPhotos", type: "number", label: "Min shared photos", default: 1 }],
    cypher: `
MATCH path = (a:Person {library: $library})-[w:APPEARS_WITH]-(b:Person)
WHERE a.id < b.id AND w.photos >= $minPhotos
RETURN a.name AS personA, b.name AS personB, w.photos AS photos, w.events AS events,
       toString(w.first) AS first, toString(w.last) AS last, path
ORDER BY photos DESC`,
  },
  {
    name: "traditions",
    title: "Traditions",
    question: "Which places do we return to at the same time of year, year after year, and with whom?",
    description:
      "Pairs of events at the same place (or in the same city away from home) in different years whose dates fall within " +
      "a window of each other's day-of-year, grouped into recurring traditions, with the people who showed up.",
    features: ["CALL subquery with UNION (place level + city level)", "temporal accessors (date.ordinalDay, date.year)", "[:IN*1..2] containment hierarchy", "list reduce"],
    params: [
      { name: "windowDays", type: "number", label: "± days", default: 21 },
      { name: "minYears", type: "number", label: "Min years", default: 2 },
    ],
    cypher: `
MATCH (lib:Library {id: $library})
OPTIONAL MATCH (lib)-[:HOME]->(home:City)
CALL (home) {
  // the same spot (a restaurant, a relative's home) ...
  MATCH (e:Event {library: $library})-[:AT]->(pl:Place)
  RETURN pl.name AS spot, 'place' AS level, e
  UNION
  // ... or the same city away from home
  MATCH (e:Event {library: $library})-[:AT]->(:Place)-[:IN*1..2]->(c:City)
  WHERE home IS NULL OR c <> home
  RETURN c.name AS spot, 'city' AS level, e
}
WITH spot, level, collect(e) AS evs
UNWIND evs AS a
UNWIND evs AS b
WITH spot, level, a, b
WHERE a.date.year < b.date.year
  AND abs(a.date.ordinalDay - b.date.ordinalDay) <= $windowDays
WITH spot, level, collect(DISTINCT a) + collect(DISTINCT b) AS hits
UNWIND hits AS h
WITH spot, level, collect(DISTINCT h) AS events
WITH spot, level, events, reduce(acc = [], e IN events | CASE WHEN e.date.year IN acc THEN acc ELSE acc + e.date.year END) AS years
WHERE size(years) >= $minYears
UNWIND events AS e
OPTIONAL MATCH (e)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(who:Person)
WITH spot, level, years, e, collect(DISTINCT who.name) AS people,
     [(e)<-[:PART_OF]-(p:Photo) | ${PHOTO("p")}][..2] AS photos
ORDER BY e.start
WITH spot, level, years, collect({event: e.name, date: toString(e.date), people: people, photos: photos}) AS occurrences
RETURN spot, level, years, size(occurrences) AS times,
       reduce(acc = [], o IN occurrences | acc + [n IN o.people WHERE NOT n IN acc]) AS people, occurrences
ORDER BY size(years) DESC, times DESC`,
  },
  {
    name: "near-here-with-them",
    title: "Near here, with them",
    question: "Photos within 2 km of here, from events with people I haven't photographed since a given year.",
    description:
      "A point-index radius search finds nearby photos; the graph then walks to the event and to the people in it, " +
      "keeping people whose last photo is before the cutoff.",
    features: ["POINT INDEX + point.distance radius", "derived person.lastSeen", "multi-hop from geography to people"],
    params: [
      { name: "lat", type: "number", label: "Latitude", default: 30.0 },
      { name: "lon", type: "number", label: "Longitude", default: 120.58 },
      { name: "radiusKm", type: "number", label: "Radius km", default: 2 },
      { name: "notSinceYear", type: "year", label: "Not seen since", default: 2025 },
    ],
    cypher: `
MATCH (p:Photo {library: $library})
WHERE point.distance(p.location, point({latitude: $lat, longitude: $lon})) < $radiusKm * 1000
MATCH (p)-[:PART_OF]->(e:Event)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(friend:Person)
WHERE NOT friend.isOwner AND friend.lastSeen < localdatetime({year: $notSinceYear, month: 1, day: 1})
WITH friend, e, collect(DISTINCT ${PHOTO("p")})[..6] AS photos,
     min(point.distance(p.location, point({latitude: $lat, longitude: $lon}))) AS metres
RETURN friend.name AS person, toString(friend.lastSeen) AS lastSeen, e.name AS event, toString(e.date) AS date,
       round(metres) AS metresAway, photos
ORDER BY lastSeen, date`,
  },
  {
    name: "how-connected",
    title: "How are they connected?",
    question: "What's the shortest chain of shared photos and events linking two people?",
    description: "A SHORTEST path search across Person, Photo and Event nodes. Every hop is a photo or an event, so the path is its own evidence.",
    features: ["SHORTEST 1 path selector", "quantified relationship pattern -[...]-+", "path results for animation"],
    params: [
      { name: "personA", type: "person", label: "From" },
      { name: "personB", type: "person", label: "To" },
    ],
    cypher: `
MATCH (a:Person {library: $library, name: $personA}), (b:Person {library: $library, name: $personB})
MATCH path = SHORTEST 1 (a)-[:DEPICTS|PART_OF]-+(b)
RETURN length(path) AS hops,
       [n IN nodes(path) | CASE WHEN n:Photo THEN 'photo: ' + coalesce(n.caption, n.file) WHEN n:Event THEN 'event: ' + n.name ELSE n.name END] AS chain,
       path`,
  },
  {
    name: "search",
    title: "Search",
    question: "Find photos by description, fusing vector and keyword search.",
    description:
      "Relate's COMBINE fuses an image-embedding vector search (the text query embedded into the same space as the photos) " +
      "with a full-text search over captions, tags and visible text, using weighted reciprocal rank fusion.",
    features: ["SEARCH ... COMBINE (preview: hybrid-search)", "VECTOR INDEX WITH [library] filter", "FULLTEXT english analyzer"],
    params: [
      { name: "text", type: "vector-text", label: "Search", default: "sunset over water", vectorParam: "vector" },
      { name: "limit", type: "number", label: "Results", default: 48 },
    ],
    cypher: `
MATCH (p:Photo)
SEARCH p IN (
  COMBINE (
    VECTOR INDEX photo_embedding FOR $vector WHERE p.library = $library LIMIT 100 WEIGHT 0.75,
    FULLTEXT INDEX photo_text FOR $text LIMIT 100 WEIGHT 0.25
  ) USING WRRF WITH CONSTANT 60
  LIMIT $limit
) SCORE AS score
WHERE p.library = $library
RETURN ${PHOTO("p")} AS photo, score
ORDER BY score DESC`,
    offlineCypher: `
// offline fallback: no embedding available for the text, so full-text only
MATCH (p:Photo)
SEARCH p IN (FULLTEXT INDEX photo_text FOR $text LIMIT $limit)
SCORE AS score
WHERE p.library = $library
RETURN ${PHOTO("p")} AS photo, score
ORDER BY score DESC`,
  },
  {
    name: "places-never-with",
    title: "Favourite places, never with them",
    question: "Places I've been to 3+ times, but never with this person.",
    description: "Counts distinct visits (events) per place and excludes places where the person was ever pictured or their phone ever shot.",
    features: ["aggregation over events", "EXISTS subquery negation", "device-based presence"],
    params: [
      { name: "person", type: "person", label: "Never with" },
      { name: "minVisits", type: "number", label: "Min visits", default: 3 },
    ],
    cypher: `
MATCH (person:Person {library: $library, name: $person})
MATCH (pl:Place {library: $library})<-[:AT]-(e:Event)
WITH person, pl, collect(e) AS visits
WHERE size(visits) >= $minVisits
  AND NONE(v IN visits WHERE EXISTS { (v)<-[:PART_OF]-(:Photo)-[:DEPICTS]->(person) }
                          OR EXISTS { (v)<-[:PART_OF]-(:Photo)-[:SHOT_WITH]->(:Device)<-[:OWNS]-(person) })
RETURN pl.name AS place, size(visits) AS visits, [v IN visits | toString(v.date)] AS dates,
       [(pl)<-[:TAKEN_AT]-(p:Photo) | ${PHOTO("p")}][..6] AS photos
ORDER BY visits DESC`,
  },
  {
    name: "trip-roster",
    title: "Who came on each trip",
    question: "For every trip: who was there (pictured or behind the camera), and the best photos.",
    description: "Rolls people up from photos to events to trips, distinguishing people in frame from device owners.",
    features: ["two-level PART_OF rollup", "UNION-style evidence via list concatenation", "pattern comprehension"],
    params: [],
    cypher: `
MATCH (t:Trip {library: $library})<-[:PART_OF]-(e:Event)<-[:PART_OF]-(p:Photo)
WITH t, collect(DISTINCT p) AS photos, collect(DISTINCT e) AS events
WITH t, photos, events,
     [x IN photos | [(x)-[:DEPICTS]->(who:Person) | who.name]] AS pictured,
     [x IN photos | [(x)-[:SHOT_WITH]->(:Device)<-[:OWNS]-(who:Person) | who.name]] AS shooters
WITH t, photos, events,
     reduce(acc = [], l IN pictured | acc + [n IN l WHERE NOT n IN acc]) AS inFrame,
     reduce(acc = [], l IN shooters | acc + [n IN l WHERE NOT n IN acc]) AS behindCamera
RETURN t.id AS id, t.name AS trip, toString(t.start) AS start, t.days AS days, size(events) AS events, size(photos) AS photoCount,
       inFrame, [n IN behindCamera WHERE NOT n IN inFrame] AS onlyBehindCamera,
       [x IN photos | ${PHOTO("x")}][..4] AS photos
ORDER BY start`,
  },
  {
    name: "find-face",
    title: "Find this face",
    question: "Where else does this (possibly unnamed) face appear?",
    description: "Vector search over the 128-d face embeddings index, then back to photos, events and any named person.",
    features: ["second VECTOR INDEX (faces)", "graph hop from face to photo to event"],
    params: [
      { name: "photoId", type: "photo", label: "Photo with the face" },
      { name: "faceIndex", type: "number", label: "Face # (0 = largest)", default: 0 },
      { name: "limit", type: "number", label: "Results", default: 24 },
    ],
    cypher: `
MATCH (src:Photo {id: $photoId})-[:HAS_FACE]->(f:Face)
WITH f ORDER BY f.w * f.h DESC
WITH collect(f)[$faceIndex] AS face
MATCH (g:Face)
SEARCH g IN (VECTOR INDEX face_embedding FOR face.embedding WHERE g.library = $library LIMIT $limit)
SCORE AS similarity
MATCH (p:Photo)-[:HAS_FACE]->(g)
OPTIONAL MATCH (g)-[:OF]->(who:Person)
OPTIONAL MATCH (p)-[:PART_OF]->(e:Event)
RETURN ${PHOTO("p")} AS photo, round(similarity * 1000) / 1000 AS similarity, who.name AS person, e.name AS event,
       {x: g.x, y: g.y, w: g.w, h: g.h} AS box
ORDER BY similarity DESC`,
  },
  {
    name: "reunions",
    title: "It's been a while",
    question: "People I used to photograph often but haven't for a long time.",
    description: "Uses the derived photo counts and lastSeen on each person plus their shared history with the library owner.",
    features: ["derived node properties", "duration between temporals", "OPTIONAL MATCH on relationship"],
    params: [{ name: "minPhotos", type: "number", label: "Min photos", default: 3 }],
    cypher: `
MATCH (lib:Library {id: $library})
MATCH (p:Person {library: $library}) WHERE NOT p.isOwner AND p.photoCount >= $minPhotos
OPTIONAL MATCH (lib)-[:OWNED_BY]->(me:Person)
OPTIONAL MATCH (me)-[w:APPEARS_WITH]-(p)
WITH p, w, duration.inDays(date(p.lastSeen), date()).days AS daysSince
RETURN p.name AS person, p.relation AS relation, p.photoCount AS photos, toString(p.firstSeen) AS firstSeen,
       toString(p.lastSeen) AS lastSeen, daysSince, coalesce(w.photos, 0) AS photosWithMe,
       [(p)<-[:DEPICTS]-(x:Photo) WHERE x.takenAt = p.lastSeen | ${PHOTO("x")}][..1] AS lastPhoto
ORDER BY daysSince DESC`,
  },
  {
    name: "world",
    title: "Where in the world",
    question: "How many photos per country, region and city?",
    description: "Rolls photo counts up the containment hierarchy with a variable-length [:IN*] path.",
    features: ["variable-length path [:IN*1..4]", "label predicates in WHERE"],
    params: [],
    cypher: `
MATCH (p:Photo {library: $library})-[:TAKEN_AT]->(:Place)-[:IN*1..4]->(area)
WHERE area:City OR area:Region OR area:Country
WITH area, labels(area)[0] AS level, count(DISTINCT p) AS photos
RETURN level, area.name AS name, photos
ORDER BY CASE level WHEN 'Country' THEN 0 WHEN 'Region' THEN 1 ELSE 2 END, photos DESC`,
  },
];

export function getQuery(name: string): NamedQuery | undefined {
  return QUERIES.find((q) => q.name === name);
}
