#!/usr/bin/env bash
# Read-only post-deploy check for @240xu/dsh-websearch.
#
# Usage: scripts/verify-live.sh [EXPECTED_VERSION] [PROFILE_DIR] [UNIT]
# Exit 0 = pass (warnings allowed), 1 = a required check failed, 2 = usage.
# Never restarts the service, never writes the profile, never prints secrets.
set -u

EXPECTED="${1:-}"
PROFILE="${2:-/home/dsh/.dsh/profiles/web}"
UNIT="${3:-dsh-web}"
PKG="@240xu/dsh-websearch"
REG="https://registry.npmjs.org"
fails=0
warns=0
ok() { printf '[ok]   %s\n' "$*"; }
bad() { printf '[fail] %s\n' "$*"; fails=$((fails + 1)); }
warn() { printf '[warn] %s\n' "$*"; warns=$((warns + 1)); }

NODE=$(command -v node || true)
[ -n "$NODE" ] || { echo "node not found" >&2; exit 2; }
[ -d "$PROFILE" ] || { echo "missing profile: $PROFILE" >&2; exit 2; }

active=$(systemctl is-active "$UNIT" 2>/dev/null || true)
[ "$active" = "active" ] && ok "service $UNIT active" || bad "service $UNIT is '$active'"

pid=$(systemctl show "$UNIT" -p MainPID --value 2>/dev/null || echo 0)
[ "${pid:-0}" -gt 1 ] && kill -0 "$pid" 2>/dev/null && ok "MainPID $pid alive" || bad "MainPID '$pid' not alive"

installed=$("$NODE" -p "require('$PROFILE/node_modules/$PKG/package.json').version" 2>/dev/null || true)
pin=$("$NODE" -p "require('$PROFILE/package.json').dependencies['$PKG']" 2>/dev/null || true)
[ -n "$EXPECTED" ] || EXPECTED="$pin"
[ "$installed" = "$EXPECTED" ] && ok "installed version $installed" || bad "installed '$installed' != '$EXPECTED'"
[ "$pin" = "$installed" ] && ok "profile pin matches installed" || bad "pin '$pin' != installed '$installed'"

# A hot reload can legitimately make the installed files newer than the
# process; that is a warning, not a failure. A restart is only needed when the
# runtime module itself must be re-created and that cannot be proven otherwise.
started=$(stat -c %Y "/proc/$pid" 2>/dev/null || echo 0)
installed_at=$(stat -c %Y "$PROFILE/node_modules/$PKG/package.json" 2>/dev/null || echo 0)
if [ "${installed_at:-0}" -gt "${started:-0}" ]; then
  warn "plugin files are newer than the process (+$((installed_at - started))s); hot reload unproven, refresh the browser first"
else
  ok "process started after the installed plugin"
fi

"$NODE" -e "const d=require('$PROFILE/package.json').dsh?.profile?.bundles||[];process.exit(d.includes('$PKG')?0:1)" \
  && ok "bundle row present" || bad "bundle row missing from dsh.profile.bundles"

dump=$(mktemp /tmp/verify-live.XXXXXX)
DSH_HOME=/home/dsh/.dsh dsh --profile web --dump-config >"$dump" 2>/dev/null || true
grep -q "^# == $PKG" "$dump" && ok "dump-config carries the plugin layer" || bad "no $PKG layer in dump-config"
grep -q -- "- id: dsh-websearch" "$dump" && ok "dsh-websearch row composed" || bad "dsh-websearch row missing"
for kv in "enableDdg: false" "enableSearxng: false"; do
  grep -q -- "$kv" "$dump" && ok "config: $kv" || warn "config: '$kv' absent (deployment choice?)"
done
rm -f "$dump"

for path in /api/unified-search/health /api/unified-search/settings /api/websearch/history; do
  code=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3080$path" 2>/dev/null || echo 000)
  [ "$code" = "401" ] && ok "GET $path -> 401 (host auth required)" || bad "GET $path -> $code (expected 401)"
done
evil=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' -H 'Host: evil.example' \
  "http://127.0.0.1:3080/api/unified-search/health" 2>/dev/null || echo 000)
[ "$evil" = "403" ] && ok "untrusted Host -> 403" || bad "untrusted Host -> $evil (expected 403)"

{ [ -d "$PROFILE/node_modules/cordis" ] && bad "duplicate cordis copy present"; } || ok "single Cordis"

latest=$(npm view "$PKG" version --registry="$REG" 2>/dev/null || true)
if [ -n "$latest" ]; then
  [ "$latest" = "$installed" ] && ok "npm latest matches installed" || warn "npm latest '$latest' != installed '$installed'"
else
  warn "npm view unavailable; skipped"
fi

printf '\nsummary: %d failure(s), %d warning(s)\n' "$fails" "$warns"
[ "$fails" -eq 0 ] && exit 0 || exit 1
