#!/usr/bin/env bash
# Worker を Cloudflare にアップロードする（API トークンは環境側で付与される前提）
set -euo pipefail
A=f3bd9477a9182980140ae81637e55fe5
DB=8900be18-47f0-449c-9ca7-0ae9d67a3a0f
NAME=suisei-droptune-api
cd "$(dirname "$0")"
META=$(printf '{"main_module":"worker.js","compatibility_date":"2026-12-01","bindings":[{"type":"d1","name":"DB","id":"%s"}],"observability":{"enabled":true}}' "$DB")
curl -sS -X PUT "https://api.cloudflare.com/client/v4/accounts/$A/workers/scripts/$NAME" \
  -F "metadata=$META;type=application/json" \
  -F "worker.js=@worker.js;type=application/javascript+module" | python3 -c "import sys,json;d=json.load(sys.stdin);print('deploy', d['success'], d.get('errors'))"
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$A/workers/scripts/$NAME/subdomain" \
  -H 'Content-Type: application/json' -d '{"enabled":true,"previews_enabled":false}' | python3 -c "import sys,json;d=json.load(sys.stdin);print('subdomain', d['success'], d.get('errors'))"
