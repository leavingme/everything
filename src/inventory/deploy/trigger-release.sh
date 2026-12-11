#!/usr/bin/env bash
set -euo pipefail
umask 027

# SSH passes an opaque command string. Parse it as data and never execute it.
raw_request=${SSH_ORIGINAL_COMMAND:-}
[[ $raw_request != *$'\n'* && $raw_request != *$'\r'* ]]
IFS=' ' read -r commit branch extra <<< "$raw_request"
[[ $commit =~ ^[0-9a-f]{40}$ && -z $extra ]]
git check-ref-format "refs/heads/$branch"

directory=/var/lib/hengtai-inventory-trigger/requests
exec 9>"$directory/.lock"
flock -w 1200 9
temporary=$(mktemp "$directory/.request.XXXXXX")
trap 'rm -f "$temporary"' EXIT
printf '%s %s\n' "$commit" "$branch" > "$temporary"
chmod 0640 "$temporary"
mv -f "$temporary" "$directory/current"
/usr/bin/sudo -n /usr/bin/systemctl start hengtai-inventory-release.service
