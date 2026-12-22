#!/usr/bin/env bash
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cp scripts/qa/pdf-process-cleanup.mjs src/server/print/html-to-pdf.js "$fixture/"
printf '%s\n' '{"type":"module","scripts":{"start":"node pdf-process-cleanup.mjs"}}' > "$fixture/package.json"
start=$(node -p "require('./railway.json').deploy.startCommand")
docker run --rm --network none --pids-limit 512 -v "$fixture:/qa:ro" -w /qa "$1" sh -c "exec $start"
