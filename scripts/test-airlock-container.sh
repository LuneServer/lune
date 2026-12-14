#!/usr/bin/env bash
set -euo pipefail

# End-to-end real Docker container + security attack test suite for Lune Airlock.
# Usage: ./scripts/test-airlock-container.sh [IMAGE_TAG]
IMAGE="${1:-lune-airlock-e2e:test}"
NET="lune-airlock-e2e-net"
WORK="$(mktemp -d /tmp/lune-airlock-e2e.XXXXXX)"
PASSED=0

pass() { PASSED=$((PASSED + 1)); echo "  [PASS] $1"; }
fail() { echo "  [FAIL] $1" >&2; exit 1; }
assert_eq() {
  local got="$1" want="$2" msg="$3"
  if [ "$got" != "$want" ]; then
    fail "$msg (got=$got want=$want)"
  fi
  pass "$msg"
}

cleanup() {
  docker rm -f lune-e2e-puid0 lune-e2e-proxy lune-e2e-caddy lune-e2e-acme lune-e2e-acme-pebble lune-e2e-pebble lune-e2e-challtestsrv >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  if [ -d "$WORK" ]; then
    docker run --rm -v "$WORK:/w" alpine sh -c 'rm -rf /w/*' >/dev/null 2>&1 || true
    rm -rf "$WORK" 2>/dev/null || true
  fi
}
trap cleanup EXIT

wait_http() {
  local url="$1" want="$2"
  for _ in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "$url" || true)"
    if [ "$code" = "$want" ]; then return 0; fi
    sleep 0.5
  done
  fail "timed out waiting for $url to return $want (last=$code)"
}

echo "=== 1. PUID=0 with Airlock enabled must fail closed ==="
mkdir -p "$WORK/puid0-data"
set +e
OUT="$(docker run --name lune-e2e-puid0 \
  -e PUID=0 -e PGID=0 \
  -e LUNE_EDGE_MODE=proxy -e LUNE_AIRLOCK_ENABLED=true \
  -v "$WORK/puid0-data:/data" \
  "$IMAGE" 2>&1)"
RC=$?
set -e
docker rm -f lune-e2e-puid0 >/dev/null 2>&1 || true
if [ "$RC" -eq 0 ]; then
  fail "PUID=0 with Airlock enabled should exit non-zero (output: $OUT)"
fi
pass "PUID=0 with Airlock enabled exited non-zero ($RC)"

echo "=== 2. Proxy mode with real Caddy reverse proxy ==="
docker network create --subnet=172.30.99.0/24 "$NET" >/dev/null
mkdir -p "$WORK/proxy-data" "$WORK/proxy-media"
printf 'fake-mp4-bytes-airlock-e2e' > "$WORK/proxy-media/sample.mp4"

cat > "$WORK/Caddyfile" <<'EOF'
:8080 {
  reverse_proxy 172.30.99.20:5865 {
    header_up X-Forwarded-Proto https
  }
}
:8081 {
  reverse_proxy 172.30.99.20:5863
}
EOF

docker run -d --name lune-e2e-proxy --network "$NET" --ip 172.30.99.20 \
  -p 127.0.0.1:15863:5863 -p 127.0.0.1:15865:5865 \
  -e PUID=1000 -e PGID=1000 \
  -e LUNE_HW_ACCEL=software \
  -e LUNE_EDGE_MODE=proxy \
  -e LUNE_AIRLOCK_ENABLED=true \
  -e LUNE_AIRLOCK_PROXY_IP=172.30.99.10/32 \
  -e LUNE_TRUSTED_PROXIES=172.30.99.10/32 \
  -e LUNE_PUBLIC_URL=https://lune.test.local \
  -e LUNE_SETUP_TOKEN=E2E-SETUP-9999 \
  -v "$WORK/proxy-data:/data" \
  -v "$WORK/proxy-media:/media:ro" \
  "$IMAGE" >/dev/null

docker run -d --name lune-e2e-caddy --network "$NET" --ip 172.30.99.10 \
  -p 127.0.0.1:18080:8080 -p 127.0.0.1:18081:8081 \
  -v "$WORK/Caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy:2-alpine >/dev/null

wait_http "http://127.0.0.1:15863/api/v1/system/info" "200"
wait_http "http://127.0.0.1:18080/api/v1/system/info" "404"

# Check Unix socket group inheritance (luneairlock-ipc).
SOCK_GROUPS="$(docker exec lune-e2e-proxy stat -c '%G' /run/lune/app.sock /run/lune/airlock-ctrl.sock | tr '\n' ' ')"
assert_eq "$SOCK_GROUPS" "luneairlock-ipc luneairlock-ipc " "Unix sockets inherit luneairlock-ipc group"

# Verify misconfigured reverse proxy pointing at :5863 is rejected with 404.
for p in "/" "/api/v1/system/info" "/api/v1/auth/login"; do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18081${p}" || true)"
  assert_eq "$c" "404" "proxied traffic to :5863 ($p) rejected with 404"
done

# Verify unadmitted traffic to :5865 returns stealth 404.
for p in "/" "/api/v1/system/info" "/api/v1/auth/login" "/stream/direct/abc" "/_internal/airlock-event"; do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080${p}" || true)"
  assert_eq "$c" "404" "unadmitted $p via Airlock returns 404"
done

# Forged Airlock headers rejected.
c="$(curl -s -o /dev/null -w '%{http_code}' -H 'X-Lune-Airlock-Stamp: v1|9999999999|dev|127.0.0.1|https|forged' "http://127.0.0.1:18080/api/v1/system/info" || true)"
assert_eq "$c" "404" "forged X-Lune-Airlock-Stamp rejected with 404"

# Setup admin over direct LAN :5863 (no forwarding headers).
ADMIN_JAR="$WORK/admin.cookies"
SETUP_CODE="$(curl -s -o /dev/null -w '%{http_code}' -c "$ADMIN_JAR" \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"Password123!","display_name":"Admin","setup_token":"E2E-SETUP-9999"}' \
  "http://127.0.0.1:15863/api/v1/setup" || true)"
assert_eq "$SETUP_CODE" "201" "admin created over direct LAN :5863"

# Verify Lune <-> lune-airlock control socket reports active=true.
AIRLOCK_ACTIVE="$(curl -s -b "$ADMIN_JAR" "http://127.0.0.1:15863/api/v1/airlock/status" | python3 -c 'import sys,json; print(json.load(sys.stdin)["active"])')"
assert_eq "$AIRLOCK_ACTIVE" "True" "Lune control socket reports Airlock active=True"

# Mint invite knock link over LAN.
INV_JSON="$(curl -s -b "$ADMIN_JAR" -H 'Content-Type: application/json' \
  -d '{"label":"Alice Browser","role":"member","all_libraries":true}' \
  "http://127.0.0.1:15863/api/v1/admin/invites")"
KNOCK_PATH="$(echo "$INV_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["knock_path"])')"
INV_TOK="$(echo "$INV_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')"
[[ "$KNOCK_PATH" == /_airlock/knock/* ]] && pass "invite minted knock_path" || fail "missing knock_path: $INV_JSON"

# Preview GET does not burn token; cross-site POST rejected without burning.
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080${KNOCK_PATH}" || true)" "200" "knock preview GET #1 returns 200"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080${KNOCK_PATH}" || true)" "200" "knock preview GET #2 does not burn"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Sec-Fetch-Site: cross-site' "http://127.0.0.1:18080${KNOCK_PATH}" || true)" "404" "cross-site knock POST rejected"

# Legitimate POST admits browser through Caddy.
KNOCK_HDRS="$WORK/knock.hdrs"
KNOCK_POST_CODE="$(curl -s -D "$KNOCK_HDRS" -o /dev/null -w '%{http_code}' -X POST -H 'X-Forwarded-For: 203.0.113.77' "http://127.0.0.1:18080${KNOCK_PATH}" || true)"
assert_eq "$KNOCK_POST_CODE" "303" "knock POST returns 303"
AIRLOCK_COOKIE_HDR="$(grep -i '^Set-Cookie:' "$KNOCK_HDRS" | head -n 1 | sed -E 's/^[Ss]et-[Cc]ookie:[[:space:]]*([^;]+).*/\1/')"
[ -n "$AIRLOCK_COOKIE_HDR" ] && pass "knock POST issued Airlock cookie" || fail "missing Set-Cookie header"

# Replayed knock POST must fail 404.
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:18080${KNOCK_PATH}" || true)" "404" "replayed knock POST returns 404"

# Admitted browser reaches Lune via Airlock (200), cannot access /api/v1/users/me without login (401), cannot access admin routes (403) or /_internal (404).
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/api/v1/system/info" || true)" "200" "admitted browser reaches Lune through Airlock (200)"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/api/v1/users/me" || true)" "401" "Airlock stamp never authenticates user (401)"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/api/v1/admin/users" || true)" "403" "admin route blocked at Airlock (403)"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" --path-as-is "http://127.0.0.1:18080/api/v1/items/../admin/users" || true)" "403" "admin path traversal blocked at Airlock (403)"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/_internal/airlock-event" || true)" "404" "/_internal/airlock-event blocked at Airlock (404)"

# Accept invite through Airlock -> verify device assigned to alice and real client IP survived (not Caddy's 172.30.99.10).
ACC_JSON="$(curl -s -H "Cookie: $AIRLOCK_COOKIE_HDR" -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"Password123!","client_kind":"app"}' \
  "http://127.0.0.1:18080/api/v1/invites/${INV_TOK}/accept")"
ALICE_TOK="$(echo "$ACC_JSON" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("access_token") or d.get("token") or "")')"
[ -n "$ALICE_TOK" ] && pass "accepted invite through Airlock" || fail "accept invite failed: $ACC_JSON"

DEVS_JSON="$(curl -s -b "$ADMIN_JAR" "http://127.0.0.1:15863/api/v1/admin/airlock/devices")"
DEV_ID="$(echo "$DEVS_JSON" | python3 -c 'import sys,json; d=json.load(sys.stdin)["devices"][0]; assert d["username"]=="alice"; assert d.get("last_ip") and d["last_ip"]!="172.30.99.10"; print(d["id"])')"
[ -n "$DEV_ID" ] && pass "invite device assigned to alice with client IP preserved ($DEV_ID)" || fail "device check failed: $DEVS_JSON"

# Pairing check: bare GET /_airlock/pair, invalid /_airlock/pair/{code}, and invalid JSON POST /_airlock/pair all return stealth 404.
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080/_airlock/pair" || true)" "404" "bare GET /_airlock/pair returns stealth 404"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080/_airlock/pair/ZZZZ-9999" || true)" "404" "invalid GET /_airlock/pair/{code} returns stealth 404"
BAD_JSON_PAIR="$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"code":"ZZZZ-9999"}' "http://127.0.0.1:18080/_airlock/pair" || true)"
assert_eq "$BAD_JSON_PAIR" "404" "invalid JSON POST /_airlock/pair returns stealth 404"
PAIR_CODE="$(curl -s -b "$ADMIN_JAR" -H 'Content-Type: application/json' \
  -d '{"label":"Test TV","ttl_minutes":5}' \
  "http://127.0.0.1:15863/api/v1/admin/airlock/pair" | python3 -c 'import sys,json; print(json.load(sys.stdin)["code"])')"
[ -n "$PAIR_CODE" ] && pass "admin opened pairing window ($PAIR_CODE)" || fail "failed to open pairing window"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080/_airlock/pair" || true)" "404" "bare GET /_airlock/pair still returns 404 while window is open"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080/_airlock/pair/${PAIR_CODE}" || true)" "200" "valid GET /_airlock/pair/{code} returns 200 confirm page"
TV_JSON="$(curl -s -H 'Content-Type: application/json' -d "{\"code\":\"${PAIR_CODE}\",\"device_name\":\"Samsung TV\"}" "http://127.0.0.1:18080/_airlock/pair")"
TV_TOK="$(echo "$TV_JSON" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("device_token",""))')"
[ -n "$TV_TOK" ] && pass "TV paired via JSON POST /_airlock/pair" || fail "TV pair failed: $TV_JSON"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "X-Lune-Airlock-Token: $TV_TOK" "http://127.0.0.1:18080/api/v1/system/info" || true)" "200" "paired TV reaches Lune via X-Lune-Airlock-Token"

# One-code TV sign-in: direct LAN :5863 redeem must be refused (403); TV through Airlock succeeds, and replay is rejected (400).
LAN_REDEEM_CODE="$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
  -d "{\"code\":\"${PAIR_CODE}\",\"client_kind\":\"app\"}" \
  "http://127.0.0.1:15863/api/v1/auth/pair/redeem" || true)"
assert_eq "$LAN_REDEEM_CODE" "403" "direct LAN :5863 redeem of pairing ticket rejected (403)"

TV_AUTH_JSON="$(curl -s -H "X-Lune-Airlock-Token: $TV_TOK" -H 'Content-Type: application/json' \
  -d "{\"code\":\"${PAIR_CODE}\",\"client_kind\":\"app\",\"client_name\":\"Samsung TV\"}" \
  "http://127.0.0.1:18080/api/v1/auth/pair/redeem")"
TV_SESS_TOK="$(echo "$TV_AUTH_JSON" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("access_token") or d.get("token") or "")')"
[ -n "$TV_SESS_TOK" ] && pass "TV signed into Lune with the same pairing code" || fail "one-code TV redeem failed: $TV_AUTH_JSON"
TV_ME_CODE="$(curl -s -o /dev/null -w '%{http_code}' -H "X-Lune-Airlock-Token: $TV_TOK" -H "Authorization: Bearer $TV_SESS_TOK" "http://127.0.0.1:18080/api/v1/users/me" || true)"
assert_eq "$TV_ME_CODE" "200" "TV session authenticates /api/v1/users/me"
REPLAY_CODE="$(curl -s -o /dev/null -w '%{http_code}' -H "X-Lune-Airlock-Token: $TV_TOK" -H 'Content-Type: application/json' \
  -d "{\"code\":\"${PAIR_CODE}\",\"client_kind\":\"app\"}" \
  "http://127.0.0.1:18080/api/v1/auth/pair/redeem" || true)"
assert_eq "$REPLAY_CODE" "400" "replayed one-code sign-in ticket rejected (400 pair_ticket_invalid)"

# The TV forgets itself with only its device token; afterwards that token gets a distinct device_revoked.
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -H "X-Lune-Airlock-Token: $TV_TOK" "http://127.0.0.1:18080/_airlock/device" || true)" "204" "TV self-forget via DELETE /_airlock/device (204)"
FORGOT_BODY="$(curl -s -w ' %{http_code}' -H "X-Lune-Airlock-Token: $TV_TOK" "http://127.0.0.1:18080/api/v1/system/info" || true)"
case "$FORGOT_BODY" in
  *device_revoked*" 410") pass "forgotten TV token returns 410 device_revoked" ;;
  *) fail "forgotten TV token expected 410 device_revoked, got: $FORGOT_BODY" ;;
esac
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "X-Lune-Airlock-Token: not-a-real-token" "http://127.0.0.1:18080/api/v1/system/info" || true)" "404" "unknown device token still gets stealth 404"

# Revoke device -> immediately blocked (404), and persists across container restart!
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -b "$ADMIN_JAR" "http://127.0.0.1:15863/api/v1/admin/airlock/devices/${DEV_ID}" || true)" "200" "admin revoked Airlock device"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/api/v1/system/info" || true)" "404" "revoked device immediately returns 404"

docker restart lune-e2e-proxy >/dev/null
wait_http "http://127.0.0.1:15863/api/v1/system/info" "200"
wait_http "http://127.0.0.1:18080/api/v1/system/info" "404"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $AIRLOCK_COOKIE_HDR" "http://127.0.0.1:18080/api/v1/system/info" || true)" "404" "revocation survives container restart"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:18080${KNOCK_PATH}" || true)" "404" "used knock link still burned after restart"

# Console toggle: disable Airlock via API -> persists to /data/airlock-runtime.env -> survives restart.
TOGGLE_CODE="$(curl -s -o /dev/null -w '%{http_code}' -X PUT -b "$ADMIN_JAR" -H 'Content-Type: application/json' \
  -d '{"edge_mode":"proxy","public_url":"https://lune.test.local","trusted_proxies":"172.30.99.10/32","airlock_enabled":false}' \
  "http://127.0.0.1:15863/api/v1/admin/network/config" || true)"
assert_eq "$TOGGLE_CODE" "200" "Console network config saved airlock_enabled=false"
grep -q "AIRLOCK_ENABLED=false" "$WORK/proxy-data/airlock-runtime.env" && pass "airlock-runtime.env written cleanly" || fail "airlock-runtime.env missing AIRLOCK_ENABLED=false"

docker restart lune-e2e-proxy >/dev/null
wait_http "http://127.0.0.1:15863/api/v1/system/info" "200"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18081/api/v1/system/info" || true)" "200" "Airlock stayed off after restart (:5863 serves proxy directly)"

docker rm -f lune-e2e-proxy lune-e2e-caddy >/dev/null

echo "=== 3. ACME mode: wildcard cert + SNI guard, Host guard, :80 ACME-only, and fail-closed Airlock death ==="
mkdir -p "$WORK/acme-data/airlock/tls"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -pkeyopt ec_param_enc:named_curve -nodes \
  -keyout "$WORK/acme-data/airlock/tls/key.pem" \
  -out "$WORK/acme-data/airlock/tls/cert.pem" \
  -days 1 -subj "/CN=*.test.local" \
  -addext "subjectAltName=DNS:*.test.local" >/dev/null 2>&1
# Keep a runner-readable copy: once the container starts, the entrypoint takes ownership of airlock/tls.
cp "$WORK/acme-data/airlock/tls/cert.pem" "$WORK/wildcard-ca.pem"

docker run -d --name lune-e2e-acme \
  -p 127.0.0.1:18443:443 -p 127.0.0.1:18088:80 -p 127.0.0.1:15864:5863 \
  -e PUID=1000 -e PGID=1000 \
  -e LUNE_HW_ACCEL=software \
  -e LUNE_EDGE_MODE=acme \
  -e LUNE_AIRLOCK_ENABLED=true \
  -e LUNE_DOMAIN=lune.test.local \
  -v "$WORK/acme-data:/data" \
  "$IMAGE" >/dev/null

wait_http "http://127.0.0.1:15864/api/v1/system/info" "200"
sleep 1

# Bare-IP (no SNI) and wrong/sibling SNI (even matching *.test.local) must fail TLS handshake without presenting cert.
if echo | openssl s_client -connect 127.0.0.1:18443 -noservername 2>/dev/null | grep -q "BEGIN CERTIFICATE"; then
  fail "bare-IP TLS handshake leaked certificate"
fi
pass "bare-IP TLS handshake rejected without leaking cert"

if echo | openssl s_client -connect 127.0.0.1:18443 -servername evil.test.local 2>/dev/null | grep -q "BEGIN CERTIFICATE"; then
  fail "sibling-subdomain SNI TLS handshake leaked wildcard certificate"
fi
pass "sibling-subdomain SNI rejected without leaking wildcard cert"

# Valid SNI validates against the wildcard cert (*.test.local) and returns stealth 404 when unadmitted.
TLS_CODE="$(curl -s --cacert "$WORK/wildcard-ca.pem" -o /dev/null -w '%{http_code}' --resolve lune.test.local:18443:127.0.0.1 "https://lune.test.local:18443/api/v1/system/info" || true)"
assert_eq "$TLS_CODE" "404" "valid SNI verified against *.test.local wildcard cert and returned stealth 404"

# Port :80: bare-IP/wrong Host returns 404 (no domain leak); matching Host redirects non-ACME to HTTPS and passes valid ACME challenges to Lune.
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18088/" || true)" "404" "port :80 bare-IP returns 404 without leaking domain"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.test.local' "http://127.0.0.1:18088/" || true)" "404" "port :80 wrong Host returns 404"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: lune.test.local' "http://127.0.0.1:18088/" || true)" "308" "port :80 matching Host / redirects 308 to HTTPS"
assert_eq "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: lune.test.local' --path-as-is "http://127.0.0.1:18088/.well-known/acme-challenge/../secret" || true)" "308" "port :80 traversal redirects 308"
ACME_CODE="$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: lune.test.local' "http://127.0.0.1:18088/.well-known/acme-challenge/testtoken123" || true)"
if [ "$ACME_CODE" = "308" ]; then
  fail "port :80 valid ACME path should pass through, not redirect 308"
fi
pass "port :80 valid ACME challenge passed through (status=$ACME_CODE)"

# Fail-closed check: killing lune-airlock must make the container exit non-zero!
docker exec -u 0 lune-e2e-acme sh -c 'for p in /proc/[0-9]*/comm; do [ "$(cat "$p" 2>/dev/null)" = "lune-airlock" ] || continue; pid="${p#/proc/}"; kill -9 "${pid%/comm}" 2>/dev/null || true; done'
EXIT_CODE="$(docker wait lune-e2e-acme)"
if [ "$EXIT_CODE" -eq 0 ]; then
  fail "container exited 0 after lune-airlock died (must fail closed non-zero)"
fi
pass "killing lune-airlock caused container to exit non-zero ($EXIT_CODE)"
docker rm -f lune-e2e-acme >/dev/null 2>&1 || true

echo "=== 4. Real ACME HTTP-01 issuance via Pebble (empty /data, zero port-80 conflict) ==="
mkdir -p "$WORK/pebble-data"
cat > "$WORK/pebble-config.json" <<'EOF'
{
  "pebble": {
    "listenAddress": "0.0.0.0:14000",
    "managementListenAddress": "0.0.0.0:15000",
    "certificate": "/test/certs/localhost/cert.pem",
    "privateKey": "/test/certs/localhost/key.pem",
    "httpPort": 80,
    "tlsPort": 443,
    "ocspResponderURL": "",
    "externalAccountBindingRequired": false
  }
}
EOF

docker run -d --name lune-e2e-challtestsrv --network "$NET" --ip 172.30.99.31 \
  ghcr.io/letsencrypt/pebble-challtestsrv:latest \
  -defaultIPv4 172.30.99.22 -defaultIPv6 "" -dnsserver :8053 -http01 "" -https01 "" -tlsalpn01 "" -management :8055 >/dev/null

docker run -d --name lune-e2e-pebble --network "$NET" --network-alias pebble --ip 172.30.99.30 \
  -p 127.0.0.1:15000:15000 \
  -e PEBBLE_VA_NOSLEEP=1 \
  -v "$WORK/pebble-config.json:/pebble-config.json:ro" \
  ghcr.io/letsencrypt/pebble:latest \
  -config /pebble-config.json -dnsserver 172.30.99.31:8053 >/dev/null

# Wait for Pebble management API & copy its bundled minica root CA for Lune's ACME client.
for _ in $(seq 1 40); do
  if curl -sk "https://127.0.0.1:15000/roots/0" -o "$WORK/pebble-issued-root.pem" && grep -q "BEGIN CERTIFICATE" "$WORK/pebble-issued-root.pem"; then
    break
  fi
  sleep 0.5
done
grep -q "BEGIN CERTIFICATE" "$WORK/pebble-issued-root.pem" || fail "Pebble failed to start"
docker cp lune-e2e-pebble:/test/certs/pebble.minica.pem "$WORK/pebble-data/pebble-ca.pem"
chmod 0644 "$WORK/pebble-data/pebble-ca.pem"

# Start Lune + Airlock with NO pre-seeded cert: CertMagic must obtain a real HTTP-01 cert via lune-airlock :80.
docker run -d --name lune-e2e-acme-pebble --network "$NET" --ip 172.30.99.22 \
  -p 127.0.0.1:18444:443 -p 127.0.0.1:15866:5863 \
  -e PUID=1000 -e PGID=1000 \
  -e LUNE_HW_ACCEL=software \
  -e LUNE_EDGE_MODE=acme \
  -e LUNE_AIRLOCK_ENABLED=true \
  -e LUNE_DOMAIN=lune.pebble.test \
  -e LUNE_ACME_EMAIL=test@pebble.test \
  -e LUNE_ACME_CA=https://pebble:14000/dir \
  -e LUNE_ACME_CA_ROOT=/data/pebble-ca.pem \
  -v "$WORK/pebble-data:/data" \
  "$IMAGE" >/dev/null

wait_http "http://127.0.0.1:15866/api/v1/system/info" "200"

# Poll until lune-airlock serves HTTPS on :443 with a real certificate signed by Pebble's root CA!
# Allow ~2 minutes: if the first attempt fails, CertMagic retries with backoff.
PEBBLE_TLS_CODE=""
for _ in $(seq 1 240); do
  PEBBLE_TLS_CODE="$(curl -s --cacert "$WORK/pebble-issued-root.pem" -o /dev/null -w '%{http_code}' \
    --resolve lune.pebble.test:18444:127.0.0.1 "https://lune.pebble.test:18444/api/v1/system/info" 2>/dev/null || true)"
  if [ "$PEBBLE_TLS_CODE" = "404" ]; then
    break
  fi
  sleep 0.5
done
assert_eq "$PEBBLE_TLS_CODE" "404" "first-boot ACME HTTP-01 via Pebble issued verified TLS cert and returned 404"

echo "=== All $PASSED container E2E + security checks passed! ==="
