#!/usr/bin/env bash
# sunpulse-deploy.sh - deploy a SUN Pulse worker bundle to Cloudflare over the API, no editor.
#
#   sunpulse-deploy.sh deploy   <bundle.js>   <token-file>
#   sunpulse-deploy.sh verify   <bundle.js>   <token-file>
#   sunpulse-deploy.sh rollback <version-id>  <token-file>
#   sunpulse-deploy.sh loads    <url> <expected-tag> [count]
#
# <token-file> holds a Cloudflare API token scoped to deploying this Worker (created from the
# Worker's Settings page: "Create an account API token that can deploy only this Worker").
# Never commit it, and delete the file when the command finishes.
#
# The date gate runs before the token is even read, so a bundle that cannot pass it never
# reaches the Worker. A red gate is never bypassed and a missing gate is a refusal, not a skip.
#
# Two things that make the difference between a 400 and a clean deploy:
#   - the seven secret_text bindings must NOT be re-sent; metadata carries keep_bindings:["secret_text"]
#   - the module part needs an explicit filename=worker.js, or the API answers "No such module: worker.js"
set -euo pipefail

ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-}"
SCRIPT_NAME="sun-pulse-private-trial"
[ -n "$ACCOUNT_ID" ] || { echo "set CLOUDFLARE_ACCOUNT_ID to the account that owns the Worker" >&2; exit 2; }
API="https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${SCRIPT_NAME}"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

need() { [ -n "${1:-}" ] || { echo "missing argument: $2" >&2; exit 2; }; }

cmd="${1:-}"; shift || true

case "$cmd" in
deploy)
  file="${1:-}"; tokf="${2:-}"; need "$file" "<bundle.js>"; need "$tokf" "<token-file>"
  GATE="$(cd "$(dirname "$0")" && pwd)/check-dates.mjs"
  if [ ! -f "$GATE" ]; then
    echo "REFUSED: check-dates.mjs is not next to this script ($GATE). The date gate is mandatory." >&2
    exit 1
  fi
  echo "gate   check-dates.mjs"
  if ! node "$GATE" "$file"; then
    echo "REFUSED: the date gate failed. Nothing was uploaded." >&2
    exit 1
  fi
  TOKEN="$(cat "$tokf")"
  echo "file   $file"
  echo "sha256 $(sha256sum "$file" | cut -d' ' -f1)"
  curl -sf -H "Authorization: Bearer $TOKEN" "$API/settings" -o "$TMP/settings.json"
  jq '.result | {main_module:"worker.js", compatibility_date, compatibility_flags, usage_model,
        logpush, placement, tags, tail_consumers, annotations,
        keep_bindings:["secret_text"],
        bindings: [.bindings[] | select(.type=="durable_object_namespace")]}' \
     "$TMP/settings.json" > "$TMP/meta.json"
  echo "bindings kept: $(jq -r '.result.bindings | map(.name) | join(",")' "$TMP/settings.json")"
  code=$(curl -s -X PUT "$API" -H "Authorization: Bearer $TOKEN" \
      -F "metadata=<$TMP/meta.json;type=application/json" \
      -F "worker.js=@$file;filename=worker.js;type=application/javascript+module" \
      -o "$TMP/put.json" -w '%{http_code}')
  echo "PUT    HTTP $code"
  if [ "$code" != "200" ]; then jq -c '.errors' "$TMP/put.json"; exit 1; fi
  jq -c '{etag:.result.etag}' "$TMP/put.json"
  "$0" verify "$file" "$tokf"
  ;;

verify)
  file="${1:-}"; tokf="${2:-}"; need "$file" "<bundle.js>"; need "$tokf" "<token-file>"
  TOKEN="$(cat "$tokf")"
  curl -sf -H "Authorization: Bearer $TOKEN" "$API/deployments" -o "$TMP/dep.json"
  echo "deployment $(jq -r '.result.deployments[0].id' "$TMP/dep.json")  version $(jq -r '.result.deployments[0].versions[0].version_id' "$TMP/dep.json")  at $(jq -r '.result.deployments[0].versions[0].percentage' "$TMP/dep.json")%  $(jq -r '.result.deployments[0].created_on' "$TMP/dep.json")"
  curl -sf -H "Authorization: Bearer $TOKEN" "$API" -o "$TMP/live.raw"
  python3 - "$TMP/live.raw" "$file" <<'PY'
import re, sys, hashlib
raw = open(sys.argv[1], 'rb').read()
m = re.match(rb'--([0-9a-zA-Z]+)\r\n', raw)
if not m:
    print("readback is not multipart - inspect " + sys.argv[1]); raise SystemExit(1)
b = m.group(1)
want = hashlib.sha256(open(sys.argv[2], 'rb').read()).hexdigest()
for p in raw.split(b'--' + b)[1:-1]:
    nm = re.search(rb'name="([^"]+)"', p)
    name = nm.group(1).decode() if nm else '?'
    body = p.split(b'\r\n\r\n', 1)[1][:-2]
    h = hashlib.sha256(body).hexdigest()
    print(f"readback {name}  {len(body)} bytes  {body.count(chr(10).encode())} lines  {h}  {'MATCH' if h == want else 'NO-MATCH'}")
    if h != want: raise SystemExit(1)
PY
  curl -sf -H "Authorization: Bearer $TOKEN" "$API/settings" -o "$TMP/settings2.json"
  echo "bindings after: $(jq -r '.result.bindings | map(.name + ":" + .type) | join(",")' "$TMP/settings2.json")"
  echo "do namespace:   $(jq -r '.result.bindings[] | select(.type=="durable_object_namespace") | .namespace_id' "$TMP/settings2.json")"
  ;;

rollback)
  vid="${1:-}"; tokf="${2:-}"; need "$vid" "<version-id>"; need "$tokf" "<token-file>"
  TOKEN="$(cat "$tokf")"
  jq -nc --arg v "$vid" '{strategy:"percentage", versions:[{version_id:$v, percentage:100}]}' > "$TMP/rb.json"
  code=$(curl -s -X POST "$API/deployments" -H "Authorization: Bearer $TOKEN" \
      -H 'content-type: application/json' --data-binary "@$TMP/rb.json" \
      -o "$TMP/rbout.json" -w '%{http_code}')
  echo "ROLLBACK to $vid  HTTP $code"
  jq -c '{success, errors, id:.result.id, versions:.result.versions}' "$TMP/rbout.json"
  ;;

loads)
  url="${1:-}"; tag="${2:-}"; n="${3:-3}"; need "$url" "<url>"; need "$tag" "<expected-tag>"
  for i in $(seq 1 "$n"); do
    cb="$RANDOM$i"
    code=$(curl -s -o "$TMP/l.html" -w '%{http_code}' "$url/?cb=$cb")
    sz=$(wc -c < "$TMP/l.html")
    got=$(grep -o "SCRIPT_BUILD = '[^']*'" "$TMP/l.html" | head -1)
    pw=$(grep -c 'type="password"' "$TMP/l.html" || true)
    echo "load $i: HTTP $code  $sz bytes  $got  password_field=$pw"
  done
  ;;

*)
  sed -n '2,20p' "$0"; exit 2
  ;;
esac
