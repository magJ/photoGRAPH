# Eval: vector search vs. hybrid vs. graph

PhotoBench validation queries with ground truth, 10 per album (seed 7, stratified by query type), 30 total. Run on 2026-12-04 against `data/photograph`. Model spend for this run: $0.106.

| Query type | n | System | hit@10 | recall@10 | precision | recall | F1 |
|---|---|---|---|---|---|---|---|
| all | 30 | vector | 77% | 67% | 20% | 65% | 25% |
| all | 30 | hybrid | 77% | 65% | 20% | 62% | 25% |
| all | 30 | graph | 90% | 79% | 12% | 91% | 17% |
| V (visual only) | 12 | vector | 92% | 90% | 26% | 89% | 34% |
| V (visual only) | 12 | hybrid | 83% | 81% | 24% | 80% | 32% |
| V (visual only) | 12 | graph | 92% | 90% | 6% | 100% | 11% |
| M (time/place) | 9 | vector | 78% | 69% | 17% | 65% | 21% |
| M (time/place) | 9 | hybrid | 78% | 68% | 16% | 64% | 20% |
| M (time/place) | 9 | graph | 89% | 83% | 12% | 94% | 20% |
| F (people) | 9 | vector | 56% | 36% | 17% | 32% | 17% |
| F (people) | 9 | hybrid | 67% | 40% | 20% | 36% | 21% |
| F (people) | 9 | graph | 89% | 60% | 18% | 77% | 22% |

Systems: **vector** = image-embedding search only (top 10); **hybrid** = Relate `SEARCH … COMBINE` of the vector index and the full-text index (top 10); **graph** = an LLM writes one Cypher query over people, places, time, events, trips, devices and the vector index (up to 50 photos).

Precision and F1 favour systems that return small exact sets; the two search baselines always return 10, so read recall@10 and hit@10 as the like-for-like columns.

## Per question

| album | type | query | gt | vector R@10 | hybrid R@10 | graph R@10 | graph F1 |
|---|---|---|---|---|---|---|---|
| album1 | V | beautifully lit cat lying sideways | 1 | 1.00 | 0.00 | 1.00 | 0.04 |
| album1 | V | lying on the dorm bed | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album1 | V | pig-like museum exhibit | 3 | 1.00 | 1.00 | 1.00 | 0.11 |
| album1 | V | golden ginkgo | 8 | 1.00 | 1.00 | 1.00 | 0.28 |
| album1 | M | celebrating Labor Day in 2023 | 1 | 0.00 | 0.00 | 1.00 | 0.50 |
| album1 | VM | driving through a toll booth | 2 | 0.50 | 0.50 | 0.50 | 0.04 |
| album1 | VM | hotel room in Zunyi | 20 | 0.70 | 0.60 | 1.00 | 0.57 |
| album1 | VMF | night visit to the old town with Hao and Chenyang | 11 | 0.20 | 0.20 | 0.20 | 0.23 |
| album1 | VF | chatting with friends at night | 5 | 0.00 | 0.20 | 0.00 | 0.15 |
| album1 | VF | close-up of Chenyang | 12 | 0.20 | 0.30 | 0.20 | 0.13 |
| album2 | V | cocoa croissant | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album2 | V | Black Myth Four Sisters life-size statue | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album2 | V | art studio wall decor | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album2 | V | handmade noodles | 1 | 0.00 | 0.00 | 0.00 | 0.04 |
| album2 | VM | authentic spicy tteokbokki in Seoul | 1 | 1.00 | 1.00 | 1.00 | 0.08 |
| album2 | VM | driving over bridge at sunset | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album2 | VM | Hangzhou Qingchun Road subway sunset | 2 | 1.00 | 1.00 | 1.00 | 0.08 |
| album2 | VF | me and boyfriend pics with sun necklace | 3 | 0.00 | 0.00 | 0.33 | 0.08 |
| album2 | VMF | subway photo with boyfriend | 14 | 0.80 | 0.90 | 0.70 | 0.28 |
| album2 | MF | Fall 2024 my photos | 2 | 0.00 | 0.00 | 1.00 | 1.00 |
| album3 | V | handmade dough bunny | 2 | 1.00 | 1.00 | 1.00 | 0.08 |
| album3 | V | mopping floor at home | 3 | 1.00 | 1.00 | 1.00 | 0.11 |
| album3 | V | dam machinery stretching to the horizon | 12 | 0.80 | 0.70 | 0.80 | 0.39 |
| album3 | V | passport check queue at airport | 2 | 1.00 | 1.00 | 1.00 | 0.08 |
| album3 | M | 2023 Chinese New Year photos | 3 | 0.00 | 0.00 | 0.00 | 0.33 |
| album3 | VM | Nandaihe cable car | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
| album3 | VM | picking tomatoes | 2 | 1.00 | 1.00 | 1.00 | 0.08 |
| album3 | F | Mingming, Zhang Xiaoli, Xiaole, dad photos | 1 | 0.00 | 0.00 | 1.00 | 0.04 |
| album3 | VF | three brothers in the kitchen | 2 | 1.00 | 1.00 | 1.00 | 0.08 |
| album3 | VMF | Huawei store kids with fake dinosaur | 1 | 1.00 | 1.00 | 1.00 | 0.04 |
