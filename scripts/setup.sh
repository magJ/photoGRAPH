#!/usr/bin/env bash
# One-shot setup for a fresh clone: install dependencies and build the UI.
# The Relate store is in the repo (data/photograph), and photos load from the shared bucket (datasets/media.json),
# so there is nothing to download.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "› installing dependencies"
npm ci

echo "› building the web UI"
npm -w web run build
echo
echo "Done. Start it with:  npm start     then open http://localhost:8787"
