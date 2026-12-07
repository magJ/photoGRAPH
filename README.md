<img src="web/public/brand/photoGRAPH-app-icon.svg" width="88" alt="photoGRAPH logo" />

# photoGRAPH

**A local-first photo library explorer built on [Relate](https://github.com/relatedb/relate), the embedded graph database from Neo4j.**

photoGRAPH turns a folder of photos into a graph of photos, people, faces, devices, places, events and trips, adds image embeddings, and answers questions a normal photo app can't, because the answer isn't in any single photo:

> *"Photos that look like this sunset, from trips Grandma was on, even when she isn't in the frame."*

That is one Cypher query: a vector search whose candidate set is computed by a four-hop traversal (person → photos of them or the phone they own → events → whole trips → every photo on those trips, minus the ones they're in).

![Present but not pictured: the evidence graph, photos drawn as thumbnails and people as faces](docs/img/questions.png)

![The photo viewer: faces, place hierarchy, the events before and after, and "who took this?"](docs/img/viewer.png)

Built for the **Relate by Neo4j Hackathon 2026**.

---

## Contents

- [What it does](#what-it-does)
- [How it uses Relate](#how-it-uses-relate)
- [The questions](#the-questions)
- [Does the graph help? (eval)](#does-the-graph-help)
- [Run it](#run-it)
- [Where the data lives](#where-the-data-lives)
- [How the graph is built](#how-the-graph-is-built)
- [Limits](#limits)
- [Credits, data and AI disclosure](#credits-data-and-ai-disclosure)

## What it does

A read-only web photo library that looks and works like Apple Photos, with a graph engine underneath. Three places to go:

| | |
|---|---|
| **Library** | every photo in time order, Years → Months → All Photos, with a scrubber to jump to any month; each day labelled with the event found in it ("Hotpot dinner in Hangzhou") |
| **Collections** | **People & Pets** (faces recognised locally; pets told apart by their markings), **Trips** (runs of events away from home), **Places** (map, District → City → Region → Country), **Categories** (Food & Drink, Animals, Nature, Night…), **Media Types** (Selfies, Panoramas, Screenshots, Documents) |
| **Search** | one box: search-as-you-type over people, pets, places, trips and photos (image-vector search, typically 20–100 ms), **or ask a question** in plain English. Empty, it offers the graph questions a photo app can't answer ("Photos like this one from trips Mingming was on, even when they're not in them"). Answers show photos first; **Show how** animates the evidence through the graph; **Advanced** reveals the Cypher. |
| **Photo viewer** | face boxes, place breadcrumb, the events before and after, the trip, the device and who owns it, **"Who took this?"**, visually similar photos |

A floating **Demo** panel (minimisable) holds what's there for the hackathon rather than for everyday use: a **guided tour** that drives the app through its features, the **dataset** switcher (three PhotoBench albums), and the **Relate** internals (store stats, schema, indexes, the graph explorer, every named query with its Cypher).

## How it uses Relate

Relate is embedded in the Node API process (`@relate/relate`, in-process, no server). Everything the app knows is in one store, and every screen is a Cypher query against it.

**Storage mode: a directory store** (`data/photograph/`: WAL + Parquet checkpoints). We chose the directory over a single `.rl` file for one reason: a directory store can be followed by a **live read-only reader** while the app is writing (`relate --read-only=live`), so you can inspect the exact store the app is using, as it changes. A `.rl` file refuses any second open while a writer holds it. (`npm run build-graph -- --store data/photograph.rl` still builds a single-file store if you want one.)

Relate features the project depends on:

| Feature | Where |
|---|---|
| **Vector index + `SEARCH`** (768-d image embeddings, `WITH [library, year]` pre-filter) | similar photos, search, query 1 |
| **Vector search restricted to a graph-computed set** (`SEARCH p IN (VECTOR INDEX … WHERE p IN pool …)`) | *present but not pictured* |
| **Second vector index** (128-d face embeddings) | *find this face* |
| **Full-text index** (english analyzer, fuzzy, Lucene syntax) and a second one over names (`standard-folding`) | search, *what happened before* |
| **Hybrid `SEARCH … COMBINE`** (vector + full-text, weighted reciprocal rank fusion; preview gate `hybrid-search`) | the `search` question in the demo area. The search bar itself uses vector-only: [measured](eval/SEARCH-MODES.md) no less accurate and 7× faster |
| **Point index + `point.distance`** | *near here, with them*, places |
| **Quantified path patterns** `(:Event)-[:THEN]->{1,8}(:Event)` | *what happened before/after* |
| **`SHORTEST 1` path selector** over mixed node types | *how are they connected* |
| **Variable-length containment** `[:IN*1..4]` | place hierarchy roll-ups |
| **`CALL (x) { … UNION … }`**, `EXISTS {}`, `COUNT {}`, `COLLECT {}`, pattern comprehensions | presence evidence, rosters |
| **Temporal types** (`localdatetime`, `date.ordinalDay`, `duration.inDays`) | traditions, reunions |
| **Constraints + range indexes**, `SHOW INDEXES`, `db.schema.visualization()` | build, Store page |
| **Derived relationships written in Cypher** (`APPEARS_WITH` with counts and first/last dates) | social queries |
| **Writes from the UI** (rename a person) | People page, persisted to the WAL |
| **`relate serve --mcp`** (the store as MCP tools for an agent) | [use with Claude Desktop / Claude Code](#use-the-graph-from-an-ai-agent-mcp) |
| **`result.graph()`** (de-duplicated nodes/relationships of a result) | every graph view |
| **A third vector index, on `Tag` nodes** (the tag vocabulary, pre-embedded) | search-as-you-type: a known word gets its vector from the graph, so semantic search needs no API call |

Relate does not ship embedding generation or graph algorithms; both are done outside (see [Limits](#limits)).

## The questions

Each is one parameterised Cypher query in [`src/queries/catalog.ts`](src/queries/catalog.ts), runnable from the UI or the CLI (`npm run query -- <name> --library album3`).

| Query | Question | What makes it a graph question |
|---|---|---|
| `present-not-pictured` | Photos like this one, from trips a person was on, without them in the frame | presence = pictured **or** owns the phone that shot it; widened to whole trips; vector search over that set |
| `who-took-this` | Who was holding the camera? | device ownership (inferred from selfies/usage) + who else was at the event + who appears with the people in frame |
| `what-happened-before` | Where did we eat the night before the museum? | full-text anchor → walk the `:THEN` event chain → filter by content |
| `bridges` | Who connects people who never appear together? | negated pattern + evidence photos for both sides |
| `social-graph` | Who appears with whom, how often, since when? | derived `APPEARS_WITH` edges |
| `traditions` | Places we return to at the same time of year, with whom | events × city × day-of-year across years |
| `near-here-with-them` | Photos near a point, from events with people I haven't seen since… | point index → event → people → `lastSeen` |
| `how-connected` | Shortest chain of photos/events linking two people | `SHORTEST 1` over `DEPICTS|PART_OF` |
| `places-never-with` | Places I go 3+ times but never with X | visits per place, `NONE` over presence evidence |
| `trip-roster` | Who came on each trip (in frame vs only behind the camera) | photos → events → trips, faces vs device owners |
| `reunions` | People I used to photograph and haven't for a while | derived `photoCount` / `lastSeen` |
| `find-face` | Where else does this face appear? | face vector index → photo → event → person |
| `world` | Photos per country / region / city | `[:IN*1..4]` roll-up |
| `search` | Find photos by description (demo area) | `SEARCH … COMBINE` hybrid; the search bar uses plain vector search |

## Does the graph help?

`npm run eval` answers [PhotoBench](https://github.com/LaVieEnRose365/PhotoBench) validation queries, which come with ground-truth photo sets, three ways: image-vector search only (what a "smart search" photo app does), Relate hybrid search (vector + full-text), and the graph (an LLM writes one Cypher query over people, places, time and vectors).

Results (30 questions, 10 per album, stratified by PhotoBench's query type; run 4 Dec 2026):

| Query type | n | vector recall@10 | hybrid recall@10 | **graph recall@10** | vector hit@10 | **graph hit@10** |
|---|---|---|---|---|---|---|
| all | 30 | 67% | 65% | **79%** | 77% | **90%** |
| V: visual only ("kitten sleeping") | 12 | 90% | 81% | **90%** | 92% | **92%** |
| M: time / place ("photos taken in Keqiao", "Labor Day 2023") | 9 | 69% | 68% | **83%** | 78% | **89%** |
| F: people ("night out with Hao and Chenyang") | 9 | 36% | 40% | **60%** | 56% | **89%** |

The graph ties pure vector search on purely visual questions, and wins where the answer depends on *who* and *where/when*: the facts a photo's pixels don't contain. It also finds more of the full answer set (recall over its returned set: 91% vs 65%), at lower precision, because it returns up to 50 photos where the baselines return 10.

Caveats: 30 questions is a small sample. People are identified with the help of PhotoBench's own face-ID labels (part of the dataset's provided metadata, used here as tagged seed photos, the way a user tags a few faces in a photo app), so the F row partly measures the labels. The eval costs about $0.25 per run.

Full per-question results: [`eval/REPORT.md`](eval/REPORT.md).

**Do the image embeddings earn their keep for search?** Yes, clearly. On all 270 PhotoBench validation queries with ground truth ([`eval/SEARCH-MODES.md`](eval/SEARCH-MODES.md), `npx tsx eval/search-modes.ts`):

| Search mode | hit@10 | recall@10 | Relate query time (median) |
|---|---|---|---|
| keyword only (captions, tags, OCR text) | 58% | 42% | 61 ms |
| **vector only** | **77%** | **63%** | **9 ms** |
| hybrid (`COMBINE`) | 76% | 61% | 65 ms |

Vector search beats the text labels on every query type, including time/place and people questions. Fusing the two added nothing, so the search bar is vector-only. The slowness people feel is the API call to embed *new* query text (median 700 ms), not the search. So the app avoids that call where it can: the tag vocabulary is pre-embedded and stored on the `Tag` nodes (behind a third vector index), and a query made only of known words gets its vector by summing theirs, with no network call. That is 24% of the validation queries, at 95% hit / 83% recall against 97% / 91% for the real embedding ([`eval/composed-vectors.ts`](eval/composed-vectors.ts)). Anything else shows keyword results immediately and swaps in vector results when the embedding returns.

## Run it

Requirements: Node 20+ (tested on 22), macOS or Linux (the Relate npm package ships macOS arm64/x64, Linux x64/arm64, Windows x64 binaries). No API key is needed to run the app.

```bash
git clone <this repo> && cd photoGRAPH
npm run setup            # npm ci, download + verify the data packs from the GitHub release (~720 MB), build the UI
npm start                # http://localhost:8787
```

Without an `OPENROUTER_API_KEY`, everything works except free-text **Ask** questions that aren't cached, and the search bar falls back to full-text only (the UI says so). To enable them, put a key in `.env`:

```bash
echo "OPENROUTER_API_KEY=sk-or-..." > .env
```

### Inspect the store while the app runs

```bash
# terminal 1
npm start
# terminal 2: a live read-only follower of the same store
relate -d data/photograph --read-only=live "MATCH (p:Person) RETURN p.name, p.photoCount ORDER BY p.photoCount DESC"
```

Rename someone on the People page and run the second command again: the follower sees the write. (Install the CLI with `brew install relatedb/tap/relate` or `curl -sSfL https://relatedb.ai/install.sh | bash`.)

### Use the graph from an AI agent (MCP)

Relate serves a store as MCP tools (`get_schema` and `read_cypher`; `write_cypher` too when not read-only). For Claude Desktop, add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "photograph": {
      "command": "relate",
      "args": ["serve", "--database", "/path/to/photoGRAPH/data/photograph", "--read-only=live", "--preview", "hybrid-search", "--mcp", "stdio"]
    }
  }
}
```

For Claude Code: `claude mcp add photograph -- relate serve --database "$PWD/data/photograph" --read-only=live --mcp stdio`. [`docs/graph-model.md`](docs/graph-model.md) makes a good first message. `--read-only=live` lets the agent run beside the app and see its writes.

### Browse it in Neo4j Browser

```bash
relate serve --database data/photograph --read-only=live --bolt 7687
```

Then open [browser.neo4j.io](https://browser.neo4j.io), connect to `bolt://localhost:7687` as user `relate` with the token `relate serve` prints (it is also saved to `data/photograph.auth-token`), and run any query from [`src/queries/catalog.ts`](src/queries/catalog.ts).

### CLI

```bash
npm run query -- list                                  # the named queries
npm run query -- present-not-pictured --library album3 --person "Zhang Xiaoli" --cypher
npm run ask -- "which trips was my boyfriend on?" --library album1
```

### Rebuild everything from scratch

```bash
npm run setup -- --rebuild      # downloads cached model outputs + ingest records, rebuilds the store: $0, no key
```

Or ingest your own photos (needs an OpenRouter key; about $1.50 per 1,000 photos with the default models):

```bash
bash scripts/download-models.sh                          # face models, ~39 MB
npm run ingest -- --library mine --dir ~/Pictures/some-folder --stages exif,derive,vision,embed
npm run faces -- mine                                    # local face detection, free
npx tsx scripts/pets.ts mine                             # tell pets apart (~$0.002 per animal photo)
npx tsx scripts/embed-tags.ts                            # embed the tag vocabulary for instant search (~$0.01)
PHOTOGRAPH_OSM=1 npm run build-graph                     # build the store (OSM naming is optional)
```

Any folder of JPEG/PNG/HEIC/WebP works; EXIF supplies time, GPS and camera. Without seeds, faces are clustered into "Person 1, 2, …" that you can rename in the UI.

## Where the data lives

| Path | What | In git? |
|---|---|---|
| `data/photograph/` | **the Relate store** (directory store: `manifest.json`, `wal/`, Parquet shards; ~43 MB) | no, in the data pack |
| `data/derived/thumbs`, `data/derived/previews` | 320px / 1600px WebP renditions served by the app | no, in the data pack |
| `data/ingest/<library>/<photo>.json` | per-photo ingest record: EXIF, vision output, image embedding, faces | no, in the rebuild pack |
| `data/cache/openrouter/` | every model call, keyed by request hash (so rebuilds cost nothing) | no, in the rebuild pack |
| `data/cache/cost-ledger.jsonl` | the cost of every paid call | no |
| `data/seeds/<library>.json` | known people: names, reference face embeddings, labelled photos | no, in the rebuild pack |
| `data/geo/` | GeoNames extract for offline reverse geocoding | no, in the rebuild pack |
| `data/photobench/` | the original photos (only needed to re-ingest) | no |
| `src/`, `web/`, `eval/`, `test/` | code | yes |

## How the graph is built

```
folder of photos
  └─ scan: EXIF (time, GPS, camera, lens)                      src/ingest/scan.ts
  └─ derive: rotate, 768px model JPEG, 320px/1600px WebP         src/ingest/images.ts
  └─ vision: caption, scene, objects, OCR text, people (Gemini)  src/ingest/vision.ts
  └─ embed: 768-d image embedding (gemini-embedding-2)           src/ingest/pipeline.ts
  └─ faces: YuNet detect + SFace embed, local ONNX               src/ingest/faces-onnx.ts
       ↓ per-photo JSON records
  build                                                           src/graph/build.ts
  └─ places: 200 m leader clustering → OSM / GeoNames names, CJK names translated
  └─ events: split on 3 h gaps or 25 km jumps; titled by an LLM
  └─ trips: runs of events > 60 km from home (home = most days photographed)
  └─ people: seed prototypes + nearest-prototype matching + clustering of strangers
  └─ devices: ownership from selfies (front camera + one face) or dominant usage
  └─ pets: per-animal descriptions grouped into individuals by an LLM; categories and media types from tags/EXIF
  └─ load into Relate with UNWIND batches; APPEARS_WITH etc. derived in Cypher
```

Graph model: [`docs/graph-model.md`](docs/graph-model.md). Model choices and their measured cost/quality: [`docs/model-bakeoff.md`](docs/model-bakeoff.md).

Tests: `npm test` builds a synthetic library (home, a trip with Grandma, her phone) into a real Relate store and checks the queries end to end.

## Limits

- **Faces are the weakest link.** The local SFace model identified the right person for 86% of PhotoBench's tagged faces from a single reference photo; recognition improves with the tagged photos used as seeds, but it still misses small, blurred and profile faces. Wrong or missing faces flow into every people query.
- **Events and trips are heuristics.** Time gaps and distance thresholds; a long all-day outing can split, two dinners an hour apart can merge.
- **"Present" is inferred.** Behind-the-camera presence relies on device ownership, which is inferred from selfies and usage share, and only for phones with enough evidence.
- **Face detection has false positives.** In the family album one anonymous "person" is a teddy bear, and children's faces are the hardest to keep apart.
- **Two photos have no captions.** The vision model refused them (content filter); they still have time, place, faces and embeddings.
- **Timestamps are wall-clock.** Times are compared as local time; a trip across time zones will be off by the offset.
- **No graph algorithms in Relate.** Community detection or centrality would need to run outside the database; the "bridges" query is a pattern query instead.
- **Everything is in RAM.** Fine at thousands of photos; Relate holds the whole graph in memory.
- **Node client has no `close()`.** A single-file `.rl` can't be reopened in the same process after a write; another reason the app uses a directory store.
- **Ask can be wrong.** The generated Cypher is always shown, Relate's error messages are fed back for up to two repairs, and the eval measures how often the answer is right. One of our first example questions never produced a valid query and was replaced.

## Credits, data and AI disclosure

- **Photos:** [PhotoBench](https://github.com/LaVieEnRose365/PhotoBench) (KDD 2026 Datasets & Benchmarks), three real personal albums, **CC BY-NC 4.0**. Images, metadata, face IDs and validation queries are the dataset authors'. Used here non-commercially for a hackathon demo. Person names come from the dataset's own nickname lists.
- **Place names:** © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors via Nominatim (ODbL); [GeoNames](https://www.geonames.org/) cities1000 (CC BY 4.0). Map tiles © OpenStreetMap.
- **Face models:** [OpenCV Zoo](https://github.com/opencv/opencv_zoo) YuNet (MIT) and SFace (Apache-2.0), run locally with onnxruntime.
- **AI services used by the app** (via [OpenRouter](https://openrouter.ai)): Google `gemini-3.5-flash-lite` (photo descriptions, event titles, place-name translation), `gemini-embedding-2` (image and text embeddings), `gemini-3.8-flash` (natural language → Cypher). Total model spend to index all 3,582 photos: about $6.
- **AI used to build it:** this project was written with Claude Code (Anthropic).
- **Database:** [Relate](https://github.com/relatedb/relate) (Apache-2.0).
- **UI:** React, Vite, sigma.js + graphology, Leaflet, [Lucide](https://lucide.dev) icons (ISC) plus a few custom glyphs in the same style.

License: Apache-2.0 for the code. The data pack inherits PhotoBench's CC BY-NC 4.0.
