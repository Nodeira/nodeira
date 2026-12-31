#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../ui"
if [[ ! -x node_modules/.bin/esbuild || ! -x node_modules/.bin/tsc || package-lock.json -nt node_modules/.package-lock.json ]]; then
    npm ci --ignore-scripts --no-audit --no-fund
fi
npm run build
