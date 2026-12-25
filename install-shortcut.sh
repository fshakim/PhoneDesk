#!/usr/bin/env bash
# Menambahkan PhoneDesk ke menu aplikasi. Hapus file .desktop-nya untuk membatalkan.
set -euo pipefail
DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
TARGET="$HOME/.local/share/applications/phonedesk.desktop"
mkdir -p "$(dirname "$TARGET")"
cat >"$TARGET" <<DESKTOP
[Desktop Entry]
Type=Application
Name=PhoneDesk
Comment=Tampilkan dan kendalikan HP Android dari laptop
Exec=bash "$DIR/phonedesk.sh"
Icon=$DIR/public/icon.svg
Categories=Utility;
Terminal=false
DESKTOP
echo "Terpasang: $TARGET"
