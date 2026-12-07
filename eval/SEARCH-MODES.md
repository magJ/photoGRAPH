# Search modes: keyword vs vector vs hybrid

All 270 PhotoBench validation queries with ground truth (3 albums), top 10 each.

| Query type | n | mode | hit@10 | recall@10 | Relate query (median ms) |
|---|---|---|---|---|---|
| all | 270 | keyword | 58% | 42% | 61.2 |
| all | 270 | vector | 77% | 63% | 9.1 |
| all | 270 | hybrid | 76% | 61% | 65.2 |
| V visual | 95 | keyword | 85% | 69% | 60.2 |
| V visual | 95 | vector | 98% | 90% | 8.8 |
| V visual | 95 | hybrid | 96% | 88% | 65.6 |
| M time/place | 93 | keyword | 44% | 28% | 61.1 |
| M time/place | 93 | vector | 57% | 43% | 9.1 |
| M time/place | 93 | hybrid | 56% | 39% | 64.8 |
| F people | 82 | keyword | 41% | 27% | 61.9 |
| F people | 82 | vector | 74% | 55% | 9.9 |
| F people | 82 | hybrid | 76% | 55% | 67.0 |

Embedding the query text (network, uncached): median 704 ms, p90 1424 ms (8 in flight). Spend: $0.0003.

Queries where keyword hits and vector misses: 5; vector hits and keyword misses: 56; hybrid hits where keyword misses: 53; hybrid hits where vector misses: 2.
