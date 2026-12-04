# Model bake-off (2 Dec 2026)

Small, measured comparisons on PhotoBench album1 before choosing ingest models. Script: [`scripts/bakeoff.ts`](../scripts/bakeoff.ts). All calls via OpenRouter; costs are the `usage.cost` OpenRouter reported.

## Vision (caption + tags + OCR + people, structured JSON)

8 photos × 3 models, same prompt and JSON schema.

| Model | $/photo | ≈ $/1,000 | avg latency | notes |
|---|---|---|---|---|
| `google/gemini-3.5-flash-lite` | $0.00135 | **$1.35** | 2.5 s | accurate captions and tags; occasionally misses small text |
| `google/gemini-3.8-flash` | $0.00354 | $3.54 | 8.5 s | reads more small text (e.g. a phone-case brand), notices background people |
| `google/gemini-4-hydrogen` | $0.00965 | $9.65 | 8.2 s | richest descriptions; 7× the cost |

**Chosen: flash-lite.** The image embedding carries visual similarity; captions mainly feed full-text search, tags and event naming, where flash-lite is good enough. Downscaling to 768 px didn't reduce input tokens (the prompt + schema dominate), so cost is ~60% output tokens.

## Image embeddings (text → image retrieval)

25 PhotoBench validation queries (visual type) against a pool of 150 album1 images (their ground-truth photos + random distractors). Text query embedded with the same model; cosine ranking.

| Model | dims | hit@1 | hit@5 | MRR | ≈ $/1,000 images |
|---|---|---|---|---|---|
| `google/gemini-embedding-2` | 3072 | **0.96** | **1.00** | **0.98** | $0.10 |
| `google/gemini-embedding-2` @ `dimensions: 768` | 768 | **0.96** | **1.00** | **0.98** | $0.10 |
| `mongodb/voyage-multimodal-3.5` | 1024 | 0.84 | 0.96 | 0.89 | $0.19 |
| `cohere/embed-5-fast` | 2048 | 0.80 | 0.96 | 0.88 | $0.13 |
| `nvidia/nemotron-3.5-embed-1b:free` | 2048 | 0.60 | 0.88 | 0.72 | free |

**Chosen: gemini-embedding-2 at 768 dimensions**: no measurable loss against 3072-d on this test, a quarter of the store size.

## Faces (local, free)

OpenRouter has no face-identity embedding models, so faces run locally: OpenCV Zoo **YuNet** (detection, 5 landmarks) and **SFace** (128-d identity embedding) through onnxruntime-node, ~0.1 s/photo on an M2 Pro.

Check: for PhotoBench album1's tagged photos, match each tagged person to the best face in the photo using only one reference crop per person, and count how often that face's nearest reference is the right person: **75 / 87 = 86%** (`scripts/eval-face-refs.ts`).

## Totals

Indexing all three albums (3,582 photos): vision ≈ $5.30, embeddings ≈ $0.35, event titles + place-name translation ≈ $0.10. About **$6** in all, recorded per call in `data/cache/cost-ledger.jsonl`.
