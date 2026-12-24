#!/usr/bin/env bash
# sunpulse-release.sh <client.html> <token-file> [--dry-run] [--onepage] [--with-auth]
#
# One command for a SUN Pulse release: take the live worker as the base, splice the new client
# into it, apply the Worker patches you asked for, run every check, then deploy and verify.
#
#   --onepage    serve the app document at / always and drop the gate document (LIVE since v54;
#                a client built on 54 does not need it, and the patch refuses to run twice)
#   --with-auth  the passcode patch (3 strikes / 5-minute block / 6-digit rule)
#   --dry-run    stop after the checks, upload nothing
#
# Patches are opt-in. Nothing is applied unless its flag is on, and the script asserts the
# final bundle matches the flags: no LOGIN_MAX_FAILS unless --with-auth, no SP_GATE unless
# --onepage. It refuses at the first failed check, and nothing here bypasses the date gate.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-}"
SCRIPT_NAME="sun-pulse-private-trial"
[ -n "$ACCOUNT_ID" ] || { echo "set CLOUDFLARE_ACCOUNT_ID to the account that owns the Worker" >&2; exit 2; }
API="https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${SCRIPT_NAME}"
URL="https://sun-pulse-private-trial.ahmededreesoo1996.workers.dev/"
CLIENT="${1:-}"; TOKF="${2:-}"; shift 2 2>/dev/null || true
DRY=0; ONEPAGE=0; WITHAUTH=0
for a in "$@"; do case "$a" in
  --dry-run) DRY=1;; --onepage) ONEPAGE=1;; --with-auth) WITHAUTH=1;;
  *) echo "unknown flag: $a"; exit 2;;
esac; done
[ -n "$CLIENT" ] && [ -n "$TOKF" ] || { sed -n '2,15p' "$0"; exit 2; }
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
TOKEN="$(cat "$TOKF")"
say() { printf '\n== %s\n' "$*"; }

say "1. live base"
curl -sf -H "Authorization: Bearer $TOKEN" "$API" -o "$TMP/live.raw"
python3 - "$TMP/live.raw" "$TMP/base.js" <<'PY'
import re, sys, hashlib
raw = open(sys.argv[1], 'rb').read()
b = re.match(rb'--([0-9a-zA-Z]+)\r\n', raw).group(1)
body = raw.split(b'--' + b)[1].split(b'\r\n\r\n', 1)[1][:-2]
open(sys.argv[2], 'wb').write(body)
print(f"   {len(body)} bytes  {body.count(chr(10).encode())} lines  sha256 {hashlib.sha256(body).hexdigest()}")
PY
curl -sf -H "Authorization: Bearer $TOKEN" "$API/deployments" -o "$TMP/dep.json"
echo "   served version $(jq -r '.result.deployments[0].versions[0].version_id' "$TMP/dep.json") at $(jq -r '.result.deployments[0].versions[0].percentage' "$TMP/dep.json")%"

say "2. splice the client"
node "$DIR/sunpulse-splice-client.mjs" "$TMP/base.js" "$CLIENT" "$TMP/out.js"

say "3. worker patches"
if [ "$ONEPAGE" = 1 ]; then node "$DIR/sunpulse-onepage-patch.mjs" "$TMP/out.js" "$TMP/o1.js" && mv "$TMP/o1.js" "$TMP/out.js"; else echo "   one-page patch: not requested"; fi
if [ "$WITHAUTH" = 1 ]; then node "$DIR/sunpulse-auth-patch.mjs" "$TMP/out.js" "$TMP/o2.js" && mv "$TMP/o2.js" "$TMP/out.js"; else echo "   auth patch: not requested"; fi

say "4. checks"
node --check "$TMP/out.js" && echo "   node --check clean"
TAG=$(grep -o "SCRIPT_BUILD = 'v[0-9.]*'" "$TMP/out.js" | head -1 | sed "s/.*'\(v[0-9.]*\)'.*/\1/")
echo "   build tag $TAG (count $(grep -c "SCRIPT_BUILD = '$TAG'" "$TMP/out.js"))"
AUTHN=$(grep -c 'LOGIN_MAX_FAILS' "$TMP/out.js" || true)
GATEN=$(grep -c 'SP_GATE' "$TMP/out.js" || true)
echo "   LOGIN_MAX_FAILS occurrences: $AUTHN   SP_GATE occurrences: $GATEN"
if [ "$WITHAUTH" = 1 ] && [ "$AUTHN" = 0 ]; then echo "REFUSED: --with-auth was asked for but the bundle has no auth patch"; exit 1; fi
if [ "$WITHAUTH" = 0 ] && [ "$AUTHN" != 0 ]; then echo "REFUSED: the bundle carries the auth patch but --with-auth was not given"; exit 1; fi
if [ "$ONEPAGE" = 1 ] && [ "$GATEN" != 0 ]; then echo "REFUSED: --onepage was asked for but the gate document is still there"; exit 1; fi
if [ "$ONEPAGE" = 0 ] && [ "$GATEN" = 0 ]; then echo "REFUSED: the gate document is gone but --onepage was not given"; exit 1; fi
node - "$TMP/out.js" "$CLIENT" <<'JS'
import fs from 'node:fs';
const [outP, clientP] = process.argv.slice(2);
const out = fs.readFileSync(outP, 'utf8'), client = fs.readFileSync(clientP, 'utf8');
const key = 'var client_generated_default = `';
const i = out.indexOf(key); if (i < 0) { console.log('   LITERAL NOT FOUND'); process.exit(1); }
let j = i + key.length, body = '';
while (j < out.length) { const ch = out[j]; if (ch === '\\') { body += out.slice(j, j + 2); j += 2; continue; } if (ch === '`') break; body += ch; j++; }
const html = eval('`' + body + '`');
console.log('   client literal contains the file byte-for-byte:', html.includes(client));
if (!html.includes(client)) process.exit(1);
JS
node "$DIR/check-dates.mjs" "$TMP/out.js" || { echo "REFUSED: date gate"; exit 1; }
echo "   sha256 $(sha256sum "$TMP/out.js" | cut -d' ' -f1)"

if [ "$DRY" = 1 ]; then
  say "dry run: nothing uploaded"
  cp "$TMP/out.js" /tmp/sunpulse-release-candidate.js
  echo "   candidate kept at /tmp/sunpulse-release-candidate.js"
  exit 0
fi

say "5. deploy"
bash "$DIR/sunpulse-deploy.sh" deploy "$TMP/out.js" "$TOKF"

say "6. outside check"
sleep 30
bash "$DIR/sunpulse-deploy.sh" loads "$URL" "$TAG" 3
curl -s -X POST -H 'content-type: application/json' -d '{}' -o /dev/null -w "   POST /rpc HTTP %{http_code}\n" "${URL}rpc"
curl -s -X POST -H 'content-type: application/json' -H 'cookie: __Host-sun-session=forged.jwt.value' -d '{}' -o /dev/null -w "   POST /rpc forged cookie HTTP %{http_code}\n" "${URL}rpc"
