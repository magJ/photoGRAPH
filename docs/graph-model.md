# photoGRAPH graph model

One Relate store holds several photo libraries; every node except shared geography and tags carries a `library` property.

```
                         (:Library)-[:HOME]->(:City)
                             │ ▲
                  [:OWNED_BY]│ │[:IN_LIBRARY]
                             ▼ │
 (:Person)<-[:DEPICTS]-(:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(:Trip)-[:VISITED]->(:City)
    ▲  │                 │  │                 │  ▲ [:THEN {gapHours}] (next event in time)
    │  │[:OWNS]          │  │[:TAKEN_AT]      │[:AT]
    │  ▼                 │  ▼                 ▼
    │ (:Device)<─[:SHOT_WITH]  (:Place)-[:IN]->(:District)-[:IN]->(:City)-[:IN]->(:Region)-[:IN]->(:Country)
    │                    │
    │[:OF]               │[:HAS_FACE]              (:Photo)-[:TAGGED]->(:Tag)
 (:Face)<────────────────┘                         (:Person)-[:APPEARS_WITH {photos, events, first, last}]-(:Person)
```

## Nodes

| Label | Key properties |
|---|---|
| `Library` | `id`, `name`, `homeLat`, `homeLon` |
| `Photo` | `id`, `library`, `file`, `files` (duplicates), `takenAt` (LOCAL DATETIME), `ts` (wall-clock epoch s), `year`, `month`, `hour`, `location` (POINT), `caption`, `scene`, `setting`, `placeType`, `timeOfDay`, `weather`, `mood`, `kind`, `landmark`, `text` (OCR), `tags`, `objects`, `peopleCount`, `selfie` (front camera), `camera`, `thumb`, `preview`, `embedding` (768-d FLOAT32 vector), `searchText` |
| `Person` | `id`, `library`, `name`, `aliases`, `relation` (`mom`, `wife`, …), `isOwner`, `anonymous`, `photoCount`, `firstSeen`, `lastSeen` |
| `Face` | `id`, `library`, `x`, `y`, `w`, `h` (0–1 box in the photo), `score`, `embedding` (128-d FLOAT32 vector, SFace) |
| `Event` | `id`, `library`, `name`, `start`, `end`, `startTs`, `endTs`, `date`, `photoCount`, `city`, `awayFromHomeKm`, `location` |
| `Trip` | `id`, `library`, `name`, `destination`, `cities`, `start`, `end`, `startTs`, `endTs`, `days`, `eventCount` |
| `Place` | `id`, `library`, `name`, `localName`, `kind`, `osmType`, `category`, `address`, `location`, `radius`, `photoCount` |
| `District`, `City`, `Region`, `Country` | `id`, `name` (+ `population`, `location` on City; `code` on Country) |
| `Device` | `id`, `library`, `name`, `make`, `model` |
| `Tag` | `id` (= name), `name`, `kind` (`tag`, `object`, `animal`, `food`, `activity`), `photoCount`, `embedding` (768-d FLOAT32 vector, same space as photos) |
| `Pet` | `id`, `library`, `name` (a description, e.g. "Calico cat with striped tail"), `species`, `description`, `photoCount`, `firstSeen`, `lastSeen` |
| `Category` | `id` (= name), `name`, `icon`, `order`: Food & Drink, Animals, Nature, Beach & Water, Night… |

## Relationships

| Pattern | Meaning |
|---|---|
| `(:Photo)-[:PART_OF]->(:Event)-[:PART_OF]->(:Trip)` | time/space segmentation |
| `(:Event)-[:THEN {gapHours}]->(:Event)` | the next event in the library |
| `(:Photo)-[:TAKEN_AT]->(:Place)`, `(:Event)-[:AT]->(:Place)` | where |
| `(:Place)-[:IN]->(:District|City)-[:IN]->…->(:Country)` | containment; use `[:IN*1..4]` |
| `(:Photo)-[:DEPICTS]->(:Person)` | a recognised face of that person is in the photo |
| `(:Photo)-[:HAS_FACE]->(:Face)-[:OF {similarity, source}]->(:Person)` | face-level detail; `source` is `label`, `match` or `cluster` |
| `(:Photo)-[:SHOT_WITH]->(:Device)<-[:OWNS {confidence, evidence}]-(:Person)` | who was holding the camera |
| `(:Person)-[:APPEARS_WITH]-(:Person)` | derived: photographed together (stored once per pair) |
| `(:Photo)-[:TAGGED]->(:Tag)` | vision-model tags, objects, animals, food, activities |
| `(:Photo)-[:DEPICTS]->(:Pet)` | an individual pet is in the photo |
| `(:Photo)-[:IN_CATEGORY]->(:Category)` | content category; `Photo.mediaTypes` lists Selfies / Panoramas / Screenshots / Documents |
| `(:Library)-[:OWNED_BY]->(:Person)`, `(:Library)-[:HOME]->(:City)` | the library owner ("me") and home city |

## Indexes

- `VECTOR INDEX photo_embedding ON Photo.embedding WITH [library, year]` (768-d, cosine)
- `VECTOR INDEX face_embedding ON Face.embedding WITH [library]` (128-d, cosine)
- `FULLTEXT INDEX photo_text ON Photo [caption, searchText]` (english analyzer)
- `FULLTEXT INDEX name_text ON Person|Place|City|District|Event|Trip [name, aliasText]` (standard-folding)
- `POINT INDEX` on `Photo.location` and `Place.location`
- uniqueness constraints on every `id`; range indexes on `Photo.ts`, `Photo.file`, `Person.name`, `Tag.name`, `City.name`, `Event.start`

## Storing vectors

Embeddings are written as typed `FLOAT32` vectors (`vector($list, size($list), FLOAT32)`), not as plain lists of numbers. Relate 1.6 stores a typed vector as a packed buffer; a plain list is stored as one JSON object per number (about 26 bytes of text each), which made the store 54 MB and slow to open. Typed, the same store is 39 MB and opens about 4.5 times faster. Needs Relate 1.6 or newer.

## Conventions

- "me" is `(:Person {isOwner: true})` in the library.
- Someone was **at** an event if a photo in it `DEPICTS` them **or** was `SHOT_WITH` a device they `OWN`.
- `ts`/`startTs` are wall-clock seconds (local time treated as UTC): good for ordering and gaps within a library.
- Image embeddings and text queries share one space (gemini-embedding-2), so a text query embedded with the same model can be used with `photo_embedding`.
