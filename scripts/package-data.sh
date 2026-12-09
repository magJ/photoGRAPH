#!/usr/bin/env bash
# Package the data judges need into two release archives (run after `npm run build-graph`):
#   photograph-app-<ver>.tar.gz      the Relate store + thumbnails + previews: enough to run the app
#   photograph-rebuild-<ver>.tar.gz  ingest records, seeds, GeoNames extract, model/OSM caches:
#                                    enough to rebuild the store from scratch with no API calls
set -euo pipefail
cd "$(dirname "$0")/.."
VER=${1:-v1}
OUT=dist-data
mkdir -p "$OUT"
[ -d data/photograph ] || { echo "data/photograph missing: run npm run build-graph first"; exit 1; }
tar -czf "$OUT/photograph-app-$VER.tar.gz" --exclude ".relate.writer" --exclude "*.auth-token" data/photograph data/derived/thumbs data/derived/previews
EXTRA=(); [ -f data/libraries.json ] && EXTRA+=(data/libraries.json)
[ -f data/deleted.jsonl ] && EXTRA+=(data/deleted.jsonl)
tar -czf "$OUT/photograph-rebuild-$VER.tar.gz" data/ingest data/seeds ${EXTRA[@]+"${EXTRA[@]}"} data/geo/cities1000.txt data/geo/admin1CodesASCII.txt data/geo/countryInfo.txt data/cache
( cd "$OUT" && shasum -a 256 *.tar.gz > SHA256SUMS )
ls -lh "$OUT"
