#!/usr/bin/env bash
# Local contract test for pawfolio-chore-share + migration 0014. Never touches the live project.
# Runs the real index.ts under Deno with a fake supabase-js backed by PGlite (real
# Postgres in WASM: prelude.sql, migration 0014, grants.sql), then drives it with
# e2e.mjs under Node: owner RPCs as a signed-in user with RLS on, and the family
# link actions through the function.
#   ./run.sh            (SERVE_ONLY=1 ./run.sh just runs the server, for browser tests)
# Needs: deno, node 20+, npm (installs @electric-sql/pglite into this folder).
set -euo pipefail
FN_PORT="${FN_PORT:-8799}"
cd "$(dirname "$0")"
[ -d node_modules/@electric-sql/pglite ] || npm i --no-save --silent @electric-sql/pglite
cat > deno.json <<'J'
{ "nodeModulesDir": "manual" }
J
PIDS=()
trap 'kill ${PIDS[@]} 2>/dev/null || true; rm -f deno.json' EXIT
SUPABASE_URL=http://local SUPABASE_SERVICE_ROLE_KEY=test \
  PRELUDE=prelude.sql MIGRATION=../../migrations/0014_pawfolio_chores.sql GRANTS=grants.sql PORT="$FN_PORT" \
  deno run -A --import-map=import_map.json serve.ts > fn.log 2>&1 & PIDS+=($!)
for _ in $(seq 60); do grep -q "fn up" fn.log 2>/dev/null && break; sleep 1; done
grep -q "fn up" fn.log || { cat fn.log; exit 1; }
if [ -n "${SERVE_ONLY:-}" ]; then echo "server up on $FN_PORT (Ctrl-C to stop)"; wait; fi
node e2e.mjs "http://127.0.0.1:$FN_PORT/functions/v1/pawfolio-chore-share" "http://127.0.0.1:$FN_PORT"
