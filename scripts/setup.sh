#!/usr/bin/env bash
# One-shot setup for a fresh clone: install deps, download the data pack, build the UI.
#   PHOTOGRAPH_DATA_URL  base URL of the release assets (default: the GitHub release below)
#   --rebuild            rebuild the store from the cached ingest records and model outputs (no API calls)
set -euo pipefail
cd "$(dirname "$0")/.."
BASE=${PHOTOGRAPH_DATA_URL:-https://github.com/magJ/photoGRAPH/releases/download/data-v1}
VER=${PHOTOGRAPH_DATA_VERSION:-v1}

echo "› installing dependencies"
npm ci

fetch() {
  local name=$1
  if [ ! -f "dist-data/$name" ]; then
    mkdir -p dist-data
    echo "› downloading $name"
    curl -fL --progress-bar -o "dist-data/$name" "$BASE/$name"
  fi
  echo "› verifying $name"
  ( cd dist-data && grep " $name\$" SHA256SUMS | shasum -a 256 -c - ) || { echo "checksum mismatch for $name: delete dist-data/$name and re-run"; exit 1; }
  echo "› extracting $name"
  tar -xzf "dist-data/$name"
}

mkdir -p dist-data
curl -fsSL -o dist-data/SHA256SUMS "$BASE/SHA256SUMS"

fetch "photograph-app-$VER.tar.gz"
# ingest records + model-call cache: needed for offline Ask examples/search and for --rebuild
fetch "photograph-rebuild-$VER.tar.gz"
if [[ "${1:-}" == "--rebuild" ]]; then
  echo "› rebuilding the Relate store from cached ingest records (no API calls)"
  npm run build-graph
fi

echo "› building the web UI"
npm -w web run build
echo
echo "Done. Start it with:  npm start     then open http://localhost:8787"
