#!/usr/bin/env bash
# Membangun APK pendamping langsung dengan alat Android SDK (tanpa Gradle).
set -euo pipefail
DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
# Cari JDK: JAVA_HOME, javac di PATH, lalu JDK bawaan Android Studio.
if [ -z "${JAVA_HOME:-}" ]; then
  if command -v javac >/dev/null; then
    JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
  else
    for candidate in "$HOME"/android-studio/jbr "$HOME"/Downloads/android-studio/jbr /opt/android-studio/jbr /snap/android-studio/current/jbr; do
      [ -x "$candidate/bin/javac" ] && JAVA_HOME="$candidate" && break
    done
  fi
fi
[ -n "${JAVA_HOME:-}" ] || { echo "JDK tidak ditemukan, atur JAVA_HOME" >&2; exit 1; }
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
TOOLS="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
JAR="$SDK/platforms/android-34/android.jar"
CONFIG="${PHONEDESK_CONFIG:-$HOME/.config/phonedesk}"
KEYSTORE="$CONFIG/android.keystore"
OUT="$DIR/../vendor/phonedesk-companion.apk"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Kunci tanda tangan harus tetap sama agar APK bisa diperbarui di HP.
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$CONFIG"
  keytool -genkeypair -keystore "$KEYSTORE" -storepass android -keypass android -alias phonedesk \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=PhoneDesk" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
fi

"$TOOLS/aapt2" compile --dir "$DIR/res" -o "$WORK/res.zip"
"$TOOLS/aapt2" link -o "$WORK/app.apk" -I "$JAR" --manifest "$DIR/AndroidManifest.xml" \
  --min-sdk-version 28 --target-sdk-version 34 --version-code "$(date +%y%j%H%M)" --version-name 1.0 \
  --java "$WORK/gen" "$WORK/res.zip"
mapfile -d '' SOURCES < <(find "$DIR/src" "$WORK/gen" -name '*.java' -print0)
javac -Xlint:-options -encoding utf-8 -source 8 -target 8 -classpath "$JAR" -d "$WORK/classes" "${SOURCES[@]}"
"$TOOLS/d8" --lib "$JAR" --min-api 28 --release --output "$WORK" $(find "$WORK/classes" -name '*.class')
(cd "$WORK" && zip -q app.apk classes.dex)
"$TOOLS/zipalign" -f 4 "$WORK/app.apk" "$WORK/aligned.apk"
"$TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android --out "$OUT" "$WORK/aligned.apk"
rm -f "$OUT.idsig"
echo "APK siap: $OUT"
