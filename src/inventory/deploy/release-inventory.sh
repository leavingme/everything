#!/usr/bin/env bash
set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0

origin=https://inventory.hengtai.shop
remote=https://github.com/leavingme/everything.git
image=node:24.14.1-bookworm-slim
pilot=$HOME/hengtai-puter-pilot
releases=$HOME/hengtai-inventory-releases
mirror=$releases/source.git
caddyfile=$pilot/caddy/Caddyfile
network=hengtai-puter-pilot_default
request=/var/lib/hengtai-inventory-trigger/requests/current

read -r requested_commit branch extra < "$request"
[[ $requested_commit =~ ^[0-9a-f]{40}$ && -z $extra ]]
git check-ref-format "refs/heads/$branch"

mkdir -p "$releases"
exec 9>"$releases/.release.lock"
flock -n 9 || exit 0

previous=$(sed -nE 's/^[[:space:]]*reverse_proxy inventory-feishu-prod-([0-9a-f]{8}):5175[[:space:]]*$/\1/p' "$caddyfile")
[[ $previous =~ ^[0-9a-f]{8}$ ]]
grep -Fq "root * /srv/apps/inventory-public/inventory-feishu-$previous" "$caddyfile"

if [[ ! -d $mirror ]]; then git init --bare "$mirror"; fi
git -C "$mirror" fetch --no-tags "$remote" "+refs/heads/$branch:refs/remotes/github/$branch"
commit=$(git -C "$mirror" rev-parse 'FETCH_HEAD^{commit}')
if [[ $requested_commit != "$commit" ]]; then
  printf 'Push %s was superseded on %s by %s\n' "$requested_commit" "$branch" "$commit"
  exit 0
fi
version=${commit:0:8}
if [[ $version == "$previous" ]]; then
  printf 'Inventory already serves %s\n' "$version"
  exit 0
fi
release=$releases/$version
app=$release/src/inventory
static=$pilot/apps/inventory-public/inventory-feishu-$version
old_service=inventory-feishu-prod-$previous
service=inventory-feishu-prod-$version
backup=$release/rollback/Caddyfile.before
candidate=$release/Caddyfile.candidate
docker=(sudo -n docker)

mkdir -p "$release/rollback"
git -C "$mirror" archive "$commit" src/inventory | tar -xf - -C "$release"
printf '%s\n' "$commit" > "$release/commit"
printf 'Building Inventory %s from %s (currently %s)\n' "$version" "$branch" "$previous"
if ! "${docker[@]}" run --rm --user "$(id -u):$(id -g)" --cap-drop ALL \
  -e npm_config_cache=/tmp/npm -v "$app:/app" -w /app "$image" \
  sh -ec 'npm ci --no-audit --no-fund && npm test -- --maxWorkers=2 --testTimeout=20000 && npm run build' \
  > "$release/build.log" 2>&1; then
  tail -60 "$release/build.log" >&2
  exit 1
fi
grep -E 'Test Files|Tests |built in' "$release/build.log"

install -d -m 755 "$static"
cp -a "$app/dist/." "$static/"
asset=$(find "$app/dist/assets" -maxdepth 1 -type f -name 'index-*.js' -exec basename {} \;)
[[ $asset =~ ^index-[A-Za-z0-9_-]+\.js$ ]]

cp -p "$caddyfile" "$backup"
sed -e "s/$old_service:5175/$service:5175/" \
    -e "s|/srv/apps/inventory-public/inventory-feishu-$previous|/srv/apps/inventory-public/inventory-feishu-$version|" \
    "$backup" > "$candidate"
"${docker[@]}" exec -i puter-caddy caddy validate --config /dev/stdin --adapter caddyfile < "$candidate"

check_api() {
  "${docker[@]}" exec -i "$1" node --input-type=module <<'NODE'
import { setTimeout } from 'node:timers/promises';
const root = 'http://127.0.0.1:5175/api/feishu/';
for (let attempt = 0; attempt < 15; attempt++) {
  try {
    const config = await fetch(root + 'config', { signal: AbortSignal.timeout(1000) });
    if (config.ok && (await config.json()).appId) {
      const scan = await fetch(root + 'scan-config', {
        method: 'POST', headers: { Origin: process.env.INVENTORY_ORIGIN },
        signal: AbortSignal.timeout(1000),
      });
      if (scan.status === 401) process.exit(0);
    }
  } catch {}
  await setTimeout(1000);
}
throw new Error('Inventory API did not pass its readiness check');
NODE
}

# Exercise candidate startup before giving it access to the live inventory database.
preflight=inventory-preflight-$version
preflight_id=''
stop_preflight() {
  if [[ -n $preflight_id ]]; then "${docker[@]}" rm -f "$preflight_id" >/dev/null || true; fi
}
trap stop_preflight EXIT
preflight_id=$("${docker[@]}" run -d --name "$preflight" --network none --cap-drop ALL \
  --user "$(id -u):$(id -g)" \
  -w /app -v "$app:/app:ro" -e INVENTORY_SHARED_DB=/tmp/inventory.sqlite \
  -e INVENTORY_ORIGIN=https://inventory.example -e INVENTORY_FEISHU_APP_ID=cli_preflight \
  -e INVENTORY_FEISHU_TENANT=preflight -e INVENTORY_FEISHU_APP_SECRET=preflight \
  "$image" node server/start.js)
if ! check_api "$preflight_id"; then
  "${docker[@]}" logs --tail 30 "$preflight_id" >&2 || true
  exit 1
fi
stop_preflight
trap - EXIT

env_file=$(mktemp "$release/.container-env.XXXXXX")
started=0
switched=0
cleanup() {
  local result=$?
  rm -f "$env_file"
  if (( result != 0 )); then
    if (( switched )); then
      if cat "$backup" > "$caddyfile" &&
        "${docker[@]}" exec puter-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
        printf 'Restored production version %s\n' "$previous" >&2
      else
        printf 'Failed to restore Caddy. Inspect %s\n' "$backup" >&2
        exit "$result"
      fi
    fi
    if (( started )); then "${docker[@]}" rm -f "$service" >/dev/null || true; fi
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

"${docker[@]}" inspect "$old_service" --format '{{range .Config.Env}}{{println .}}{{end}}' |
  awk '/^INVENTORY_(SHARED_DB|FEISHU_TENANT|ORIGIN|FEISHU_APP_ID|FEISHU_APP_SECRET_FILE|SHARED_PORT|SHARED_HOST)=/' > "$env_file"
test "$(grep -cE '^INVENTORY_(SHARED_DB|FEISHU_TENANT|ORIGIN|FEISHU_APP_ID|FEISHU_APP_SECRET_FILE)=' "$env_file")" = 5
if "${docker[@]}" container inspect "$service" >/dev/null 2>&1; then
  "${docker[@]}" rm -f "$service" >/dev/null
fi
"${docker[@]}" run -d --name "$service" --restart unless-stopped --network "$network" \
  --env-file "$env_file" -w /app -v "$app:/app:ro" \
  -v "$pilot/inventory-shared-4a7b4c98f/data:/data" \
  -v "$pilot/feishu-auth/app-secret:/run/secrets/feishu-app-secret:ro" \
  "$image" node server/start.js >/dev/null
started=1

check_api "$service"

cmp "$caddyfile" "$backup"
switched=1
cat "$candidate" > "$caddyfile"
"${docker[@]}" exec puter-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
curl -fsS --max-time 15 "$origin/?release=$version" -o "$release/production-probe.html"
grep -Fq "$asset" "$release/production-probe.html"
curl -fsS --max-time 15 "$origin/assets/$asset" | cmp - "$static/assets/$asset"
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X POST -H "Origin: $origin" "$origin/api/feishu/scan-config")" = 401
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://external.example' "$origin/api/feishu/scan-config")" = 403
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$origin/api/shared-inventory/session")" = 401
printf 'Production verified: Inventory %s (%s)\n' "$commit" "$asset"

"${docker[@]}" stop "$old_service" >/dev/null ||
  printf 'Previous container %s is still running\n' "$old_service" >&2
