#!/usr/bin/env bash
# Stage a lean copy (no ML/devDeps) and deploy to Vercel project "pit-table".
# Run on PD2 from the repo root:  deploy/deploy.sh [--prod]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$PWD"
STAGE=/mnt/storage/projects/pit-table-deploy
VERCEL="${VERCEL:-$(ls -d /home/dg/.npm/_npx/*/node_modules/.bin/vercel | head -1)}"
export HTTPS_PROXY="${HTTPS_PROXY:-http://192.168.1.46:8888}"

[ -z "$(git status --porcelain -- api lib public vercel.json middleware.js)" ] || { echo "dirty tree; commit first" >&2; exit 1; }
for f in public/index/meta.json public/vendor/opencv.js public/models/Xenova/dinov2-small/onnx/model_quantized.onnx; do
  [ -f "$f" ] || { echo "missing $f (run index build / scripts/vendor.mjs)" >&2; exit 1; }
done

mkdir -p "$STAGE"
rsync -a --delete --exclude .vercel --exclude package.json "$REPO/api" "$REPO/lib" "$REPO/public" "$REPO/vercel.json" "$REPO/middleware.js" "$STAGE/"
UPSTASH_VER=$(node -p "require('$REPO/node_modules/@upstash/redis/package.json').version")
cat > "$STAGE/package.json" <<JSON
{ "name": "pit-table", "private": true, "type": "module", "engines": { "node": "22.x" },
  "dependencies": { "@upstash/redis": "$UPSTASH_VER" } }
JSON
cd "$STAGE"
[ -d .vercel ] || "$VERCEL" link --yes --project pit-table --scope dgolbornes-projects
"$VERCEL" deploy --yes ${1:-} | tee /tmp/pit-deploy.log
echo "commit: $(git -C "$REPO" rev-parse --short HEAD)"
