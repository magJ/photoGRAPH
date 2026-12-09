<img src="web/public/brand/photoGRAPH-app-icon.svg" width="72" alt="photoGRAPH logo" />

# photoGRAPH

A photo library on Relate that answers questions no single photo can, such as which photos came from trips Grandma was on, even when she isn't in them.

Made for the Relate by Neo4j Hackathon 2026. Live demo: <https://photograph.magj.io>

![A question answered with the graph behind it](docs/img/answer.png)

## Use case

Photo apps are good at finding what is *in* a picture. Many of the questions people actually have are about how pictures relate to each other:

> Photos that look like this sunset, from trips Grandma was on, even when she isn't in the frame.

> What did we do the night before the museum?

> Which places do I go often, but never with Sam? Who have I stopped photographing?

The answers aren't in any one photo. They come from the relationships between photos, people, places, events, trips and phones, so photoGRAPH reads a folder of photos, works out those relationships, and stores them as a graph in [Relate](https://github.com/relatedb/relate), the embedded graph database from Neo4j.

The relationships that matter most:

- **Photo → person** (a recognised face) and **person ↔ person** (photographed together)
- **Photo → event → trip**, and **event → next event**, built from timestamps and GPS
- **Photo → place → city → country**
- **Photo → phone ← person**: who owns the phone that took the photo, so someone counts as on a trip even when they only held the camera

## How it uses Relate

- **Mode:** directory store (`data/photograph/`: write-ahead log plus Parquet checkpoints), opened in-process by the Node API through `@relate/relate`. There is no separate database server.
- **Why this mode:** the store is persistent, so the slow, paid part (describing and embedding photos) happens once, and the app just opens the result. A directory store can also be read by a second process while the app runs, which a single `.rl` file can't (one process only, even read-only). That makes it possible to watch the live store from a terminal:

  ```bash
  npm start
  # in another terminal (install the CLI: brew install relatedb/tap/relate)
  relate -d data/photograph --read-only=live "MATCH (p:Person) RETURN p.name, p.photoCount ORDER BY p.photoCount DESC"
  ```

  Rename someone in the app and run the query again to see the write. `npm run build-graph -- --store data/photograph.rl` builds a single-file store instead.
- **What the graph models:** photos, people, pets, places, events, trips, phones, categories and tags, with relationships such as `DEPICTS`, `PART_OF`, `THEN`, `TAKEN_AT`, `SHOT_WITH`, `OWNS` and `APPEARS_WITH`. Every screen in the app is a Cypher query against it. The full model is in [docs/graph-model.md](docs/graph-model.md).

Relate features the app uses:

- Vector indexes on photos and faces, with the embeddings stored as typed `FLOAT32` vectors (Relate 1.6 packs them compactly: the store is 39 MB and opens in about a quarter of a second); `SEARCH` with a `WHERE` that restricts the search to a set computed by a graph traversal (the "present but not pictured" question)
- Full-text indexes, a point index for radius queries, and a hybrid `search` question that fuses the vector and full-text rankings by reciprocal rank, written in Cypher
- Quantified path patterns for "what happened before", `SHORTEST` paths for "how are they connected", variable-length `[:IN*]` for place hierarchies
- `CALL` subqueries with `UNION`, `EXISTS {}`, `COUNT {}`, `COLLECT {}`, pattern comprehensions, and temporal types
- Constraints and indexes, derived relationships written in Cypher, `db.schema.visualization()`, `result.graph()` for the graph views, and live read-only followers

Relate has no built-in embedding generation or graph algorithms, so embeddings come from an API and the graph is queried with patterns.

## Setup and run

Needs Node 20 or later (tested on 22) on macOS, Linux or Windows x64.

```bash
git clone https://github.com/magJ/photoGRAPH
cd photoGRAPH
npm run setup    # installs dependencies and builds the UI
npm start        # http://localhost:8787
```

The sample data is three real personal photo collections, already indexed: one album from [PhotoBench](https://github.com/LaVieEnRose365/PhotoBench) and the public photos of two Flickr photographers, each under its own Creative Commons licence. The indexed graph is in this repo, so there is nothing to download. The photos themselves are not: thumbnails and previews load from a public Cloudflare R2 bucket, so the app needs an internet connection to show images (without one the layout and graph still work, but pictures are blank).

No API key is needed to run the app. Without one, search uses keyword matching for text it hasn't seen before, and only the example questions on the Search page work in "ask" mode (their answers are cached in `datasets/ask-cache`). To enable the rest, put an [OpenRouter](https://openrouter.ai) key in `.env`:

```
OPENROUTER_API_KEY=sk-or-...
```

When it starts, an introduction lets you pick a sample collection and take a two-minute tour, which is the quickest way to see the questions the graph can answer.

## Where the data lives

The persistent Relate store is **`data/photograph/`**, and it is committed to this repo (about 55 MB, a directory store). Thumbnails, previews and face crops are in a public Cloudflare R2 bucket, `photograph-media`, which the app reads directly when `data/derived/` is missing (see `datasets/media.json`; `PHOTOGRAPH_MEDIA_URL` overrides it). Running locally depends only on that bucket, not on the hosted demo. Your own ingested photos keep their images, ingest records and caches under `data/` on your machine; only the store is tracked by git. If the store file is changed by a build or a rename, git will show it as modified.

## What it does

The app is read-only. It has three sections:

- **Library**: every photo in time order, as Years, Months or All Photos, with a scrubber to jump to any month.
- **Collections**: People & Pets, Trips, Places (on a map), Categories such as Food or Nature, and Media Types such as Selfies.
- **Search**: one box. It searches people, places, trips and photos as you type, and answers plain-English questions. Behind "Show how" is the path through the graph that produced the answer, and behind "Advanced" is the Cypher.

Opening a photo shows its faces, place, the events before and after it, the trip it belongs to, and the phone it was taken on.

The first time you open it, an introduction lets you pick a sample collection and start the tour. After that, a floating **Hackathon Demo Tour** panel has the parts that exist for the demo: a guided tour, the dataset switcher, and Relate internals (store statistics, schema, a graph explorer, and every named query with its Cypher).

![Photo view](docs/img/viewer.png)

## Use your own photos

```bash
npm run ingest -- ~/Pictures/holiday
```

This adds the folder as a library, whatever its size. It reads EXIF, makes thumbnails, describes and embeds each photo, finds faces, and rebuilds the store. Any folder of JPEG, PNG, HEIC, WebP or TIFF works, and sub-folders are included. The command is safe to re-run; only missing work is done.

Describing and embedding costs about $1.60 per 1,000 photos with the default models (Gemini 3.5 Flash Lite and Gemini Embedding 2, through OpenRouter). The command shows an estimate and asks before spending. Try a small batch first with `--limit 50`. Face detection runs locally and is free.

| Option | |
|---|---|
| `--library <id>` | library id (default: the folder name) |
| `--label <name>` | name shown in the app |
| `--seeds <file>` | people you already know, see below |
| `--limit <n>` | only the first n photos |
| `--yes` | don't ask before spending |
| `--local` | no API calls: EXIF, thumbnails and faces only |
| `--no-llm` | skip event titles, place-name translation and pet grouping |
| `--osm` | name places using OpenStreetMap (sends photo coordinates to openstreetmap.org) |
| `--no-build` | don't rebuild the store; run `npm run build-graph` later |

Rebuilding the store replaces `data/photograph`, so stop `npm start` first. Relate allows only one writer per store.

**Naming people.** Without help, faces are grouped into "Person 1, 2, …" which you can rename in the app. To name them up front, pass a seeds file with one or more photos of each person:

```json
{ "people": [
  { "name": "Me", "isOwner": true, "images": ["faces/me.jpg"] },
  { "name": "Anna", "relation": "wife", "images": ["faces/anna1.jpg", "faces/anna2.jpg"] }
] }
```

Paths are relative to the seeds file. Marking one person as `isOwner` lets the app infer which phones are theirs.

**New datasets.** Dataset-specific preparation lives in `datasets/`. `datasets/photobench-seeds.ts` shows an adapter that turns PhotoBench's face labels into a seeds file. `datasets/names/<library>.json` can give invented display names to the unnamed face clusters of a library that has no labels (the Flickr sets use it, with names that fit where the photos were taken; without a file they stay "Person 1, 2, …"). `npm run libraries` lists the ingested libraries; `npm run libraries -- disable <id>` leaves one out of the store (its data stays on disk) and `enable` brings it back, after a `npm run build-graph`. `datasets/sources.json` records where each library came from (name, link, license, credit line, and a one-line description) and which library the app starts on (`default`); the intro and the demo panel show this, so add an entry for each new dataset. Libraries without an entry, such as your own photos, are shown without attribution.

## How it works

```
photos ──► EXIF, thumbnails ──► vision description + image embedding (OpenRouter)
                          └──► faces: YuNet detect + SFace recognise (local, ONNX)
                                      │
                                      ▼
            places (GPS clusters, named via GeoNames/OSM), events (time gaps), trips (away from home),
            people (seeds + clustering), phone ownership (selfies, usage), pets, categories
                                      │
                                      ▼
                         Relate store (data/photograph)  ◄── Node API ◄── React app
```

The node and relationship types are described in [docs/graph-model.md](docs/graph-model.md). Choices of models, with measured cost and quality, are in [docs/model-bakeoff.md](docs/model-bakeoff.md).

## Search and how well it works

Two measurements on PhotoBench's validation queries, which come with ground-truth photo sets:

| | hit@10 | recall@10 | Relate time |
|---|---|---|---|
| keyword search over captions and tags | 58% | 42% | 61 ms |
| **vector search over image embeddings** | **77%** | **63%** | **9 ms** |
| keyword and vector fused (measured with Relate 1.5's `COMBINE`) | 76% | 61% | 65 ms |

The search bar uses vector search alone, since fusing added no accuracy. Embedding *new* query text needs an API call (about 700 ms), so the tag vocabulary is pre-embedded and a query made only of known words is composed locally with no network call. If the embedding service is unreachable, search falls back to keyword results and says so. See [eval/SEARCH-MODES.md](eval/SEARCH-MODES.md).

For people and place questions, letting a language model write Cypher over the graph beats image search alone: on 30 sampled questions, recall@10 was 79% against 67% overall, and 60% against 36% for questions about people. Details, including where it doesn't help, are in [eval/REPORT.md](eval/REPORT.md). Run it with `npm run eval`.

## Deploying

`npm start` serves everything from one Node process. The hosted demo runs on Cloudflare (see `cloudflare/`):

- the UI is served as static assets and every image from R2, so neither wakes a container;
- `/api/*` goes to a read-only Node container with the store baked in. There are three instances, in the eastern US (Newark), Frankfurt and Sydney, and each visitor gets the nearest. An instance starts on the first request and stops after ten idle minutes, and is billed only while it runs. The container is 0.5 vCPU, 1 GiB, 2 GB disk: the server uses about 260 MB under load.

```bash
npm run build-web
npm run face-crops            # pre-cut avatar crops (the container has no previews to cut them from)
npm run upload-media -- photograph-media
cd cloudflare && npm install && cf deploy      # needs Docker running and a Workers Paid plan (Containers)
```

The first API request after a quiet period waits for the container to start, which takes about 2 to 10 seconds (the UI shows a notice after 2.5 s); after that, requests take a fraction of a second. Pages and images never wait, since they don't use the container.

To change how many instances there are, or where, edit `INSTANCES` in `cloudflare/src/index.ts`: each name is at most one container. A location hint only picks a Cloudflare region, and a name keeps wherever it first landed, so to move one, give it a new name and check where it ended up with `cf containers applications instances list --application-id <id>`.

The image needs Node 22.18 or newer on the machine running `cf`, and Relate's Linux library needs glibc 2.39 or newer (the image uses Debian trixie).

## Development

```bash
npm run dev          # API on :8787 and the Vite dev server on :5173
npm test             # unit tests, plus an end-to-end test on a synthetic library in a real Relate store
npm run typecheck
```

| Path | |
|---|---|
| `src/ingest/` | photo scanning, vision, embeddings, faces, pets |
| `src/graph/` | events, trips, places, people, and the store builder |
| `src/queries/` | the named graph questions and their parameters |
| `src/server/` | the API, search, and media serving |
| `src/llm/` | OpenRouter client (cached, with a spend ledger) and natural-language-to-Cypher |
| `web/` | the React app |
| `eval/` | the evaluations referenced above |
| `scripts/` | setup, uploading media to R2, screenshots |
| `cloudflare/` | the Cloudflare Worker, container image and config |
| `datasets/` | per-dataset adapters |

Settings come from environment variables or `.env`: `OPENROUTER_API_KEY`, `PHOTOGRAPH_BUDGET_USD` (hard stop on spend, default 10), `PHOTOGRAPH_DATA` (default `./data`), `PHOTOGRAPH_STORE`, `PHOTOGRAPH_READ_ONLY=1`, `PHOTOGRAPH_ALLOW_DELETE=1`, `PORT`, `HOST`, and `PHOTOGRAPH_VISION_MODEL`, `PHOTOGRAPH_EMBED_MODEL`, `PHOTOGRAPH_ASK_MODEL` to change models. Every model call is cached in `data/cache/openrouter`, so rebuilds cost nothing, and every paid call is logged to `data/cache/cost-ledger.jsonl`.

## Deleting photos

The photo view has a **Delete photo** button, but only when the server is started with `PHOTOGRAPH_ALLOW_DELETE=1` (or `npm start -- --allow-delete`) and the store isn't read-only. Deleting removes the photo from the store, its ingest record and its thumbnails, and appends it to `data/deleted.jsonl`. Ingest and build skip anything in that log, so re-ingesting the original folders won't bring deleted photos back. Counts on the people, places and events it touched are recounted straight away; run `npm run build-graph` afterwards to tidy up the rest.

## Limits

- Face recognition is the weakest part. A single reference photo identifies the right person 86% of the time on PhotoBench; small, blurred or profile faces are missed, and detection occasionally finds faces that aren't (one "person" in the family album is a teddy bear).
- Events and trips come from time gaps and distance thresholds. A long outing can split in two, and two dinners an hour apart can merge.
- Who was "present" at an event is inferred from faces and from phone ownership, which itself is inferred from selfies and usage.
- Timestamps are treated as local wall-clock time, so trips across time zones are off by the offset.
- The whole graph lives in memory, which is fine for thousands of photos.
- Natural-language questions are translated to Cypher by a model and can be wrong. The query is always available under "Advanced".
- The vision model refused two photos from the sample data, so they have no captions.

## Credits

- Photos: [PhotoBench](https://github.com/LaVieEnRose365/PhotoBench), CC BY-NC 4.0, used non-commercially; person names there are the dataset's own. Two Flickr photographers: [Tim Regan](https://www.flickr.com/photos/dumbledad/) (CC BY 2.0) and [Kalboz](https://www.flickr.com/photos/kalboz/) (CC BY-NC-SA 4.0). People in the Flickr sets have invented names.
- Place names: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL) via Nominatim, and [GeoNames](https://www.geonames.org/) (CC BY 4.0). Map tiles are from OpenStreetMap.
- Models: Google Gemini (descriptions, embeddings, question answering) through [OpenRouter](https://openrouter.ai); [YuNet and SFace](https://github.com/opencv/opencv_zoo) (MIT, Apache-2.0) for faces, run locally.
- [Relate](https://github.com/relatedb/relate) (Apache-2.0), React, Vite, sigma.js, Leaflet, and [Lucide](https://lucide.dev) icons.
- Written with Claude Code.

Code license: Apache-2.0. The sample photos keep their own licences, listed above and in `datasets/sources.json`.
