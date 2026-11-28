#!/usr/bin/env bash
#
# Installs the Lightning address service on a bare Linux box.
#
# Installs Node.js (official build, checksum-verified) if a recent one is not
# already present, builds the app, generates SECRET, installs a systemd unit,
# and starts the service on localhost. There is no database.
#
# TLS is not handled here: put a reverse proxy in front (see the end of this
# script's output).
#
# Usage:  sudo ./install.sh [--secret <existing SECRET>]
#
#   --secret  Reuse the SECRET from a previous deployment, so every address
#             file already published keeps working. Without it a new one is
#             generated.
#
set -euo pipefail

APP_USER="lite"
APP_DIR="/opt/lite"
ENV_FILE="/etc/lite/lite.env"
SERVICE="lite"
NODE_DIR="/opt/node"
NODE_MAJOR="22"
EXISTING_SECRET=""

while [ $# -gt 0 ]; do
  case "$1" in
    --secret) EXISTING_SECRET="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[31mxx %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run with sudo"
[ -f "$(dirname "$0")/package.json" ] || die "run this from inside the application source directory"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"

# --- prompts -----------------------------------------------------------------

say "Configuration"
cat <<'EOF'
The public URL is baked into every address file you publish. Pick one you
intend to keep; moving later means re-issuing every file.
EOF
read -rp "Public URL of this server (e.g. https://pay.example.com): " BASE_URL
[ -n "$BASE_URL" ] || die "a public URL is required"
case "$BASE_URL" in
  https://*) ;;
  http://localhost*|http://127.0.0.1*) warn "plain http: wallets will refuse this in production" ;;
  *) die "the URL must start with https:// (or http://localhost for testing)" ;;
esac

# --- Node.js -----------------------------------------------------------------

node_ok() {
  command -v "$1" >/dev/null 2>&1 || return 1
  local major
  major="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
  [ "$major" -ge "$NODE_MAJOR" ]
}

if node_ok node; then
  NODE_BIN="$(command -v node)"
  NPM_BIN="$(command -v npm)"
  say "Using existing Node.js $("$NODE_BIN" -v)"
elif node_ok "$NODE_DIR/bin/node"; then
  NODE_BIN="$NODE_DIR/bin/node"
  NPM_BIN="$NODE_DIR/bin/npm"
  say "Using Node.js $("$NODE_BIN" -v) from $NODE_DIR"
else
  say "Installing Node.js ${NODE_MAJOR} (official build)"
  command -v curl >/dev/null || die "curl is required"
  case "$(uname -m)" in
    x86_64) ARCH="x64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) die "unsupported architecture: $(uname -m)" ;;
  esac
  BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  TMP="$(mktemp -d)"
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  TARBALL="$(grep -oE "node-v[0-9.]+-linux-${ARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
  [ -n "$TARBALL" ] || die "could not find a Node.js build for linux-${ARCH}"
  curl -fsSL "$BASE/$TARBALL" -o "$TMP/$TARBALL"
  (cd "$TMP" && grep " ${TARBALL}\$" SHASUMS256.txt | sha256sum -c --quiet -) \
    || die "Node.js download failed its checksum"
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xJf "$TMP/$TARBALL" -C "$NODE_DIR" --strip-components=1
  rm -rf "$TMP"
  NODE_BIN="$NODE_DIR/bin/node"
  NPM_BIN="$NODE_DIR/bin/npm"
  echo "Installed $("$NODE_BIN" -v)"
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"

# --- application -------------------------------------------------------------

say "Building application in ${APP_DIR}"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" "$(dirname "$ENV_FILE")"
cp -r "$SRC_DIR/." "$APP_DIR/"
rm -rf "$APP_DIR/node_modules" "$APP_DIR/dist"
(cd "$APP_DIR" && "$NPM_BIN" ci --no-audit --no-fund --loglevel=error \
  && "$NPM_BIN" run build --silent \
  && "$NPM_BIN" prune --omit=dev --no-audit --no-fund --loglevel=error)
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# --- secret ------------------------------------------------------------------

say "Configuring SECRET"
if [ -n "$EXISTING_SECRET" ]; then
  SECRET="$EXISTING_SECRET"
  echo "Using the SECRET you supplied."
else
  SECRET="$("$NODE_BIN" "$APP_DIR/scripts/secret.mjs")"
  echo "Generated a new SECRET."
fi

umask 077
cat > "$ENV_FILE" <<ENV
SECRET=${SECRET}
BASE_URL=${BASE_URL}
HOST=127.0.0.1
PORT=8080
LOG_LEVEL=INFO
ENV
chown root:"$APP_USER" "$ENV_FILE"
chmod 640 "$ENV_FILE"

# --- service -----------------------------------------------------------------

say "Installing systemd service"
cat > "/etc/systemd/system/${SERVICE}.service" <<UNIT
[Unit]
Description=Lightning address service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${NODE_BIN} ${APP_DIR}/dist/entry/node.js
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable "${SERVICE}" >/dev/null
systemctl restart "${SERVICE}"
sleep 2
systemctl is-active --quiet "${SERVICE}" || die "service failed to start: journalctl -u ${SERVICE} -n 50"

# --- done --------------------------------------------------------------------

cat <<DONE

$(printf '\033[1m')Installed.$(printf '\033[0m')

  Service    systemctl status ${SERVICE}
  Logs       journalctl -u ${SERVICE} -f
  Env file   ${ENV_FILE}   (root:${APP_USER}, mode 640)
  Listening  http://127.0.0.1:8080

$(printf '\033[1m')Your SECRET (save it in a password manager now):$(printf '\033[0m')

    ${SECRET}

  It is the admin login, and it is the key to every address file this server
  issues. Run this service anywhere with the same SECRET at the same URL and
  every published file keeps working. Lose it and every file must be re-issued.

$(printf '\033[1m')Remaining step: TLS.$(printf '\033[0m')

  The service listens on localhost only. Wallets refuse non-HTTPS callbacks and
  the admin cookie requires a secure connection, so put a reverse proxy in
  front. With Caddy that is two lines:

    apt-get install -y caddy
    printf '%s {\n  reverse_proxy 127.0.0.1:8080\n}\n' "${BASE_URL#https://}" > /etc/caddy/Caddyfile
    systemctl reload caddy

  Caddy obtains and renews the certificate automatically. Point the domain's
  DNS at this server first.

  Then open ${BASE_URL}/admin

DONE
