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
# only libraries that are enabled in the store go into the archives (see `npm run libraries`)
npx tsx scripts/pack-list.ts app > "$OUT/app.list"
echo data/photograph >> "$OUT/app.list"
tar -czf "$OUT/photograph-app-$VER.tar.gz" --exclude ".relate.writer" --exclude "*.auth-token" -T "$OUT/app.list"
npx tsx scripts/pack-list.ts rebuild > "$OUT/rebuild.list"
EXTRA=(); [ -f data/libraries.json ] && EXTRA+=(data/libraries.json)
[ -f data/deleted.jsonl ] && EXTRA+=(data/deleted.jsonl)
tar -czf "$OUT/photograph-rebuild-$VER.tar.gz" -T "$OUT/rebuild.list" ${EXTRA[@]+"${EXTRA[@]}"} data/geo/cities1000.txt data/geo/admin1CodesASCII.txt data/geo/countryInfo.txt data/cache
rm -f "$OUT/app.list" "$OUT/rebuild.list"
( cd "$OUT" && shasum -a 256 *.tar.gz > SHA256SUMS )
ls -lh "$OUT"
