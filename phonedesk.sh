#!/usr/bin/env bash
# Menjalankan server PhoneDesk (bila belum jalan) lalu membuka jendela aplikasinya.
set -euo pipefail
DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
PORT="${PHONEDESK_PORT:-27184}"
CONFIG="${PHONEDESK_CONFIG:-$HOME/.config/phonedesk}"
LOG="$CONFIG/server.log"

# Dari menu aplikasi, node milik nvm tidak ada di PATH.
NODE="$(command -v node || ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$NODE" ] || { notify-send PhoneDesk "Node.js tidak ditemukan" || true; echo "Node.js tidak ditemukan" >&2; exit 1; }

running() { curl -sf -o /dev/null "http://127.0.0.1:$PORT/"; }

mkdir -p "$CONFIG"
chmod 700 "$CONFIG"
if ! running; then
  PHONEDESK_PORT="$PORT" nohup "$NODE" "$DIR/server/index.js" --auto-exit >"$LOG" 2>&1 &
  for _ in $(seq 50); do running && break; sleep 0.1; done
  running || { notify-send PhoneDesk "Server gagal jalan, lihat $LOG" || true; cat "$LOG" >&2; exit 1; }
fi

URL="http://127.0.0.1:$PORT/#$(cat "$CONFIG/token")"
for browser in google-chrome chromium chromium-browser; do
  if command -v "$browser" >/dev/null; then
    "$browser" --app="$URL" >/dev/null 2>&1 &
    exit 0
  fi
done
xdg-open "$URL"
