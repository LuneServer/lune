#!/bin/sh
set -eu

# Allow passing flags directly (e.g. `docker run ghcr.io/luneserver/lune --version`)
if [ "$#" -eq 0 ] || [ "${1#-}" != "$1" ]; then
  set -- /usr/local/bin/lune "$@"
fi

# Apply UMASK if set (default 002 for friendly shared-group permissions on Unraid/NAS)
umask "${UMASK:-002}"

# If the container was started with an explicit non-root `--user` / `user:` directive,
# skip privilege dropping and ownership changes, but warn if /dev/dri is inaccessible.
if [ "$(id -u)" -ne 0 ]; then
  if [ -d /dev/dri ]; then
    for dev in /dev/dri/renderD*; do
      [ -e "$dev" ] || continue
      if [ ! -r "$dev" ] || [ ! -w "$dev" ]; then
        echo "lune entrypoint: warning: GPU device '$dev' is not readable/writable by uid=$(id -u) gid=$(id -g); use PUID/PGID env vars instead of --user or pass --group-add $(stat -c '%g' "$dev" 2>/dev/null || echo video)" >&2
      fi
    done
  fi
  exec "$@"
fi

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
DATA_DIR="${LUNE_DATA_DIR:-/data}"

# Validate PUID/PGID are non-negative integers
case "$PUID" in
  ''|*[!0-9]*) echo "lune entrypoint: invalid PUID '$PUID'" >&2; exit 1 ;;
esac
case "$PGID" in
  ''|*[!0-9]*) echo "lune entrypoint: invalid PGID '$PGID'" >&2; exit 1 ;;
esac

# Only activate Airlock supervision when executing the main lune binary (not --version, etc.).
IS_MAIN_LUNE=0
if [ "$1" = "/usr/local/bin/lune" ] && [ "$#" -eq 1 ]; then
  IS_MAIN_LUNE=1
fi

# Read sanitized Airlock runtime settings (saved by Console -> Network) if present.
EDGE_MODE="${LUNE_EDGE_MODE:-local}"
AIRLOCK_ENABLED="${LUNE_AIRLOCK_ENABLED:-false}"
AIRLOCK_DOMAIN="${LUNE_DOMAIN:-}"
AIRLOCK_BLOCK_ADMIN="${LUNE_AIRLOCK_BLOCK_ADMIN:-true}"
AIRLOCK_REQUIRE_APPROVAL="${LUNE_AIRLOCK_REQUIRE_APPROVAL:-false}"
AIRLOCK_MAX_DEVICES="${LUNE_AIRLOCK_MAX_DEVICES_PER_USER:-8}"
AIRLOCK_PROXY_IP="${LUNE_AIRLOCK_PROXY_IP:-}"

RUNTIME_ENV="$DATA_DIR/airlock-runtime.env"
if [ -f "$RUNTIME_ENV" ]; then
  while IFS='=' read -r k v; do
    case "$k" in
      EDGE_MODE) [ -n "$v" ] && EDGE_MODE="$v" ;;
      AIRLOCK_ENABLED) [ -n "$v" ] && AIRLOCK_ENABLED="$v" ;;
      DOMAIN) AIRLOCK_DOMAIN="$v" ;;
      BLOCK_ADMIN) [ -n "$v" ] && AIRLOCK_BLOCK_ADMIN="$v" ;;
      REQUIRE_APPROVAL) [ -n "$v" ] && AIRLOCK_REQUIRE_APPROVAL="$v" ;;
      MAX_DEVICES) [ -n "$v" ] && AIRLOCK_MAX_DEVICES="$v" ;;
      PROXY_IP) [ -z "$AIRLOCK_PROXY_IP" ] && AIRLOCK_PROXY_IP="$v" ;;
    esac
  done < "$RUNTIME_ENV"
fi

# Airlock is strictly off for local/dev/tailscale modes.
RUN_AIRLOCK=0
if [ "$IS_MAIN_LUNE" -eq 1 ]; then
  case "$AIRLOCK_ENABLED" in
    true|TRUE|1|yes|YES)
      case "$EDGE_MODE" in
        acme|ACME|proxy|PROXY) RUN_AIRLOCK=1 ;;
      esac
      ;;
  esac
fi

# Fail closed if PUID=0 is combined with Airlock enabled (lune and lune-airlock must use separate UIDs).
if [ "$PUID" -eq 0 ]; then
  if [ "$RUN_AIRLOCK" -eq 1 ]; then
    echo "lune entrypoint: refusing to start with PUID=0 while Airlock is enabled; use a non-zero PUID so lune and lune-airlock run under separate UIDs" >&2
    exit 1
  fi
  mkdir -p "$DATA_DIR"
  exec "$@"
fi

# Ensure lune and luneairlock always run under distinct UIDs.
if [ "$PUID" -eq 1001 ] && id -u luneairlock >/dev/null 2>&1; then
  usermod -o -u 65530 luneairlock 2>/dev/null || true
fi

# Remap the built-in lune group/user to the requested PGID/PUID.
# -o permits matching pre-existing Debian IDs (e.g. GID 100 'users' on Unraid).
groupmod -o -g "$PGID" lune
usermod -o -u "$PUID" -g "$PGID" -d "$DATA_DIR" lune
if getent group luneairlock-ipc >/dev/null 2>&1; then
  usermod -aG luneairlock-ipc lune
fi

# If /dev/dri is passed through for VAAPI/QuickSync hardware transcoding,
# grant the lune user supplementary group access to the host GPU device nodes.
if [ -d /dev/dri ]; then
  for dev in /dev/dri/renderD* /dev/dri/card*; do
    [ -e "$dev" ] || continue
    dev_gid="$(stat -c '%g' "$dev" 2>/dev/null || true)"
    [ -n "$dev_gid" ] || continue
    if [ "$dev_gid" = "0" ]; then
      if ! gosu lune test -r "$dev" || ! gosu lune test -w "$dev"; then
        chmod a+rw "$dev" 2>/dev/null || echo "lune entrypoint: warning: '$dev' is owned by gid 0 and could not be made accessible to PUID=${PUID}; hardware transcoding may fall back to software" >&2
      fi
      continue
    fi
    grp_name="$(getent group "$dev_gid" | cut -d: -f1 | head -n 1 || true)"
    if [ -z "$grp_name" ]; then
      grp_name="lune-dri-${dev_gid}"
      groupadd -o -g "$dev_gid" "$grp_name"
    fi
    usermod -aG "$grp_name" lune
  done
fi

# Ensure the persistent data directory exists and is owned by PUID:PGID,
# skipping $DATA_DIR/airlock which belongs to the unprivileged luneairlock process.
mkdir -p "$DATA_DIR"
find "$DATA_DIR" -path "$DATA_DIR/airlock" -prune -o \( ! -uid "$PUID" -o ! -gid "$PGID" \) -exec chown -h "${PUID}:${PGID}" {} + \
  || echo "lune entrypoint: warning: could not update ownership on '$DATA_DIR' to ${PUID}:${PGID}" >&2

export HOME="$DATA_DIR"

if [ "$RUN_AIRLOCK" -ne 1 ]; then
  exec gosu lune "$@"
fi

# --- Airlock: one container, two processes, two UIDs, fail-closed ---
RUN_DIR="/run/lune"
AIRLOCK_DIR="$DATA_DIR/airlock"
TLS_DIR="$AIRLOCK_DIR/tls"
SECRET_FILE="${LUNE_AIRLOCK_SECRET_FILE:-$AIRLOCK_DIR/secret}"
APP_SOCK="$RUN_DIR/app.sock"
CTRL_SOCK="$RUN_DIR/airlock-ctrl.sock"

# Allow luneairlock to traverse $DATA_DIR to reach $DATA_DIR/airlock without listing $DATA_DIR
# or reading $DATA_DIR/lune.db (0600) or $DATA_DIR/certs (0700).
chmod 0751 "$DATA_DIR" || true
[ -f "$DATA_DIR/lune.db" ] && chmod 0600 "$DATA_DIR/lune.db" || true
[ -d "$DATA_DIR/certs" ] && chmod 0700 "$DATA_DIR/certs" || true

# Setgid (2770 / 2750) ensures unix sockets created by lune or luneairlock in $RUN_DIR
# and PEM certs exported by lune in $TLS_DIR inherit group luneairlock-ipc automatically.
mkdir -p "$RUN_DIR" "$AIRLOCK_DIR" "$TLS_DIR"
chown lune:luneairlock-ipc "$RUN_DIR" "$TLS_DIR"
chmod 2770 "$RUN_DIR"
chmod 2750 "$TLS_DIR"
chown luneairlock:luneairlock-ipc "$AIRLOCK_DIR"
chmod 0750 "$AIRLOCK_DIR"
for pem in "$TLS_DIR"/cert.pem "$TLS_DIR"/key.pem; do
  [ -f "$pem" ] || continue
  chown lune:luneairlock-ipc "$pem"
  chmod 0640 "$pem"
done

if [ ! -f "$SECRET_FILE" ]; then
  od -An -tx1 -N32 /dev/urandom | tr -d ' \n' > "${SECRET_FILE}.tmp"
  printf '\n' >> "${SECRET_FILE}.tmp"
  mv "${SECRET_FILE}.tmp" "$SECRET_FILE"
fi
chown luneairlock:luneairlock-ipc "$SECRET_FILE"
chmod 0640 "$SECRET_FILE"

if [ -f "$AIRLOCK_DIR/state.json" ]; then
  chown luneairlock:luneairlock-ipc "$AIRLOCK_DIR/state.json"
  chmod 0600 "$AIRLOCK_DIR/state.json"
fi

# Configure Lune as upstream behind lune-airlock: Unix socket + LAN-only :5863.
export LUNE_UNIX_LISTEN_PATH="$APP_SOCK"
export LUNE_LAN_LISTEN_ADDR="${LUNE_LAN_LISTEN_ADDR:-:5863}"
export LUNE_AIRLOCK_CONTROL_SOCK="$CTRL_SOCK"
export LUNE_AIRLOCK_SECRET_FILE="$SECRET_FILE"

AIRLOCK_LISTEN_ADDR="${LUNE_AIRLOCK_LISTEN_ADDR:-:5865}"
AIRLOCK_HTTP_ADDR=""
AIRLOCK_TLS_CERT=""
AIRLOCK_TLS_KEY=""
case "$EDGE_MODE" in
  acme|ACME)
    export LUNE_ACME_CERT_EXPORT_DIR="$TLS_DIR"
    AIRLOCK_LISTEN_ADDR="${LUNE_AIRLOCK_LISTEN_ADDR:-:443}"
    AIRLOCK_HTTP_ADDR="${LUNE_AIRLOCK_HTTP_ADDR:-:80}"
    AIRLOCK_TLS_CERT="$TLS_DIR/cert.pem"
    AIRLOCK_TLS_KEY="$TLS_DIR/key.pem"
    ;;
esac

LUNE_PID=""
AIRLOCK_PID=""
SHUTTING_DOWN=0

shutdown_both() {
  SHUTTING_DOWN=1
  [ -n "$AIRLOCK_PID" ] && kill -TERM "$AIRLOCK_PID" 2>/dev/null || true
  [ -n "$LUNE_PID" ] && kill -TERM "$LUNE_PID" 2>/dev/null || true
}
trap shutdown_both INT TERM

gosu lune "$@" &
LUNE_PID=$!

# Wait for Lune's Unix socket (fail closed if Lune exits early).
WAIT_TRIES=0
while [ ! -S "$APP_SOCK" ]; do
  if ! kill -0 "$LUNE_PID" 2>/dev/null; then
    echo "lune entrypoint: lune exited before opening $APP_SOCK" >&2
    exit 1
  fi
  WAIT_TRIES=$((WAIT_TRIES + 1))
  if [ "$WAIT_TRIES" -ge 150 ]; then
    echo "lune entrypoint: timed out waiting for $APP_SOCK" >&2
    shutdown_both
    exit 1
  fi
  sleep 0.1
done

LUNE_AIRLOCK_LISTEN_ADDR="$AIRLOCK_LISTEN_ADDR" \
LUNE_AIRLOCK_HTTP_ADDR="$AIRLOCK_HTTP_ADDR" \
LUNE_AIRLOCK_UPSTREAM_SOCK="$APP_SOCK" \
LUNE_AIRLOCK_CONTROL_SOCK="$CTRL_SOCK" \
LUNE_AIRLOCK_STATE_FILE="$AIRLOCK_DIR/state.json" \
LUNE_AIRLOCK_SECRET_FILE="$SECRET_FILE" \
LUNE_AIRLOCK_TLS_CERT="$AIRLOCK_TLS_CERT" \
LUNE_AIRLOCK_TLS_KEY="$AIRLOCK_TLS_KEY" \
LUNE_AIRLOCK_DOMAIN="$AIRLOCK_DOMAIN" \
LUNE_AIRLOCK_PROXY_IP="$AIRLOCK_PROXY_IP" \
LUNE_AIRLOCK_BLOCK_ADMIN="$AIRLOCK_BLOCK_ADMIN" \
LUNE_AIRLOCK_REQUIRE_APPROVAL="$AIRLOCK_REQUIRE_APPROVAL" \
LUNE_AIRLOCK_MAX_DEVICES_PER_USER="$AIRLOCK_MAX_DEVICES" \
gosu luneairlock /usr/local/bin/lune-airlock &
AIRLOCK_PID=$!

# Fail-closed supervision loop: if either lune-airlock or lune exits, stop the other immediately.
EXIT_CODE=0
while true; do
  if ! kill -0 "$AIRLOCK_PID" 2>/dev/null; then
    if [ "$SHUTTING_DOWN" -eq 0 ]; then
      echo "lune entrypoint: lune-airlock exited unexpectedly — failing closed and stopping lune" >&2
      EXIT_CODE=1
      shutdown_both
    fi
    break
  fi
  if ! kill -0 "$LUNE_PID" 2>/dev/null; then
    if [ "$SHUTTING_DOWN" -eq 0 ]; then
      echo "lune entrypoint: lune exited — stopping lune-airlock" >&2
      wait "$LUNE_PID" || EXIT_CODE=$?
      shutdown_both
    fi
    break
  fi
  sleep 1 &
  wait $! || true
done

wait "$AIRLOCK_PID" 2>/dev/null || true
wait "$LUNE_PID" 2>/dev/null || true
exit "$EXIT_CODE"
