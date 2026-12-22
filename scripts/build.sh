#!/usr/bin/env bash
# Genera el sitio completo en dist/.
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf dist
cp -R web dist
mkdir dist/python
cp python/*.py dist/python/
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" dist/assets/

for dir in cmd/*/; do
  lab="$(basename "$dir")"
  GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o "dist/$lab/$lab.wasm" "./$dir"
done
