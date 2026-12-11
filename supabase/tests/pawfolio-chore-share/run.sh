#!/usr/bin/env bash
# Local contract test for pawfolio-chore-share + migrations 0014 and 0015. Never touches the live project.
# Runs the real index.ts under Deno with a fake supabase-js backed by PGlite (real
# Postgres in WASM: prelude.sql, migration 0014, grants.sql), then drives it with
# e2e.mjs under Node: owner RPCs as a signed-in user with RLS on, and the family
# link actions through the function.
#   ./run.sh            all three passes (below)
#   SERVE_ONLY=1 ./run.sh   just runs the server (new SQL + new function), for browser tests
# Passes, each on a fresh database:
#   1. new SQL + new function, e2e.mjs (v3.62.0 clients) and e2e-skip.mjs (skips, v3.63.0)
#   2. new SQL + the v3.62.0 function (legacy/), e2e.mjs: SQL applied, function not yet updated
#      (0015 is applied twice here, as if pasted again)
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
MIG=../../migrations/0014_pawfolio_chores.sql,../../migrations/0015_pawfolio_chores_skip.sql
serve() { # serve <port> <fn file> <log> [migrations]
  SUPABASE_URL=http://local SUPABASE_SERVICE_ROLE_KEY=test \
    PRELUDE=prelude.sql MIGRATION="${4:-$MIG}" GRANTS=grants.sql PORT="$1" FN_FILE="$2" \
    deno run -A --import-map=import_map.json serve.ts > "$3" 2>&1 & PIDS+=($!)
  for _ in $(seq 60); do grep -q "fn up" "$3" 2>/dev/null && break; sleep 1; done
  grep -q "fn up" "$3" || { cat "$3"; exit 1; }
}
NEW=../../functions/pawfolio-chore-share/index.ts
OLD=./legacy/pawfolio-chore-share-v3.62.0.ts
if [ -n "${SERVE_ONLY:-}" ]; then serve "$FN_PORT" "$NEW" fn.log; echo "server up on $FN_PORT (Ctrl-C to stop)"; wait; exit; fi
P2=$((FN_PORT + 1)); P3=$((FN_PORT + 2))
serve "$FN_PORT" "$NEW" fn.log
serve "$P2" "$NEW" fn-skip.log
serve "$P3" "$OLD" fn-legacy.log "$MIG,../../migrations/0015_pawfolio_chores_skip.sql"
u() { echo "http://127.0.0.1:$1/functions/v1/pawfolio-chore-share http://127.0.0.1:$1"; }
echo "== pass 1a: new SQL + new function, v3.62.0 clients (e2e.mjs)"; node e2e.mjs $(u "$FN_PORT")
echo "== pass 1b: new SQL + new function, skips (e2e-skip.mjs)"; node e2e-skip.mjs $(u "$P2")
echo "== pass 2: new SQL (0015 twice) + v3.62.0 function (e2e.mjs)"; node e2e.mjs $(u "$P3")
