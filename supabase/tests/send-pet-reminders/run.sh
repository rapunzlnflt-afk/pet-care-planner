#!/usr/bin/env bash
# Local test of dose reminders and repeats (0016). Never touches the live
# project and sends no real push. Needs: deno, npm.
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules/@electric-sql/pglite ] || npm i --prefix . --no-save --silent @electric-sql/pglite
echo '{ "nodeModulesDir": "manual" }' > deno.json; trap 'rm -f deno.json' EXIT
SUPABASE_URL=http://local SUPABASE_SERVICE_ROLE_KEY=x VAPID_PUBLIC_KEY=x VAPID_PRIVATE_KEY=x \
  deno run -A --no-check --import-map=import_map.json test.ts
