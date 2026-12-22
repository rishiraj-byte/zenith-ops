#!/usr/bin/env bash
# Build ZenithOps.apk with the Android SDK on this PC. No Gradle and no downloads needed.
# Uses: <sdk>/build-tools/<latest>/{aapt2,d8,zipalign,apksigner}, <sdk>/platforms/<latest>/android.jar, a JDK 17+.
#   ./build_apk.sh                 # auto-detect ~/Android/Sdk and ~/Android/jdk-17
#   ANDROID_HOME=/path/to/sdk JAVA_HOME=/path/to/jdk ./build_apk.sh
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
[ -d "$SDK" ] || { echo "Android SDK not found at $SDK (set ANDROID_HOME)"; exit 1; }
BT="$(ls -d "$SDK"/build-tools/*/ 2>/dev/null | sort -V | tail -1)"; BT="${BT%/}"
PLAT="$(ls -d "$SDK"/platforms/android-*/ 2>/dev/null | sort -V | tail -1)"; PLAT="${PLAT%/}"
[ -n "$BT" ] && [ -x "$BT/aapt2" ] || { echo "No build-tools in $SDK/build-tools (install with sdkmanager \"build-tools;34.0.0\")"; exit 1; }
[ -n "$PLAT" ] && [ -f "$PLAT/android.jar" ] || { echo "No platform in $SDK/platforms (install with sdkmanager \"platforms;android-34\")"; exit 1; }

if [ -z "${JAVA_HOME:-}" ]; then
  for j in "$HOME/Android/jdk-17" "$HOME/android-studio/jbr" /usr/lib/jvm/java-17-openjdk-amd64 /usr/lib/jvm/java-21-openjdk-amd64; do
    [ -x "$j/bin/javac" ] && { JAVA_HOME="$j"; break; }
  done
fi
JAVAC="${JAVA_HOME:+$JAVA_HOME/bin/}javac"; KEYTOOL="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$PATH"
command -v "$JAVAC" >/dev/null || { echo "javac not found (set JAVA_HOME to a JDK 17)"; exit 1; }

VERSION_CODE="${VERSION_CODE:-13}"; VERSION_NAME="${VERSION_NAME:-5.3.1}"
echo "SDK build-tools: $BT"; echo "Platform:        $PLAT"; echo "JDK:             $("$JAVAC" -version 2>&1)"

APP=app/src/main
B=build/apk
rm -rf "$B" && mkdir -p "$B/gen" "$B/classes" "$B/dex"

echo "[1/6] Copy web app into assets"
rm -rf "$APP/assets/www" && mkdir -p "$APP/assets" && cp -r ../www "$APP/assets/www" && find "$APP/assets/www" -name '*.map' -delete

echo "[2/6] Compile + link resources"
"$BT/aapt2" compile --dir "$APP/res" -o "$B/res.zip"
"$BT/aapt2" link -o "$B/base.apk" -I "$PLAT/android.jar" --manifest "$APP/AndroidManifest.xml" \
  -A "$APP/assets" "$B/res.zip" --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" --auto-add-overlay

echo "[3/6] Compile Java"
"$JAVAC" -nowarn -source 1.8 -target 1.8 -encoding UTF-8 -bootclasspath "$PLAT/android.jar" -classpath "$PLAT/android.jar" \
  -d "$B/classes" $(find "$B/gen" "$APP/java" -name '*.java') 2>&1 | grep -v "bootstrap class path\|^warning\|^1 warning\|^Note:" || true
[ -f "$B/classes/com/rj/zenithops/MainActivity.class" ] || { echo "Java compile failed"; exit 1; }

echo "[4/6] Dex"
"$BT/d8" --min-api 24 --release --lib "$PLAT/android.jar" --output "$B/dex" $(find "$B/classes" -name '*.class')

echo "[5/6] Package + align"
cp "$B/base.apk" "$B/unsigned.apk"
(cd "$B/dex" && zip -q -j "$ROOT/$B/unsigned.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$B/unsigned.apk" "$B/aligned.apk"

echo "[6/6] Sign"
mkdir -p keys
KS=keys/zenithops.jks
PASS="${KS_PASS:-zenithops}"
if [ ! -f "$KS" ]; then
  echo "  creating signing key $KS (KEEP THIS FILE: Play Store updates need the same key)"
  "$KEYTOOL" -genkeypair -keystore "$KS" -storepass "$PASS" -keypass "$PASS" -alias zenithops -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Zenith Ops, O=Rj, C=IN" >/dev/null
fi
mkdir -p ../dist
"$BT/apksigner" sign --ks "$KS" --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --ks-key-alias zenithops --out ../dist/ZenithOps.apk "$B/aligned.apk"
"$BT/apksigner" verify --print-certs ../dist/ZenithOps.apk | head -3
ls -la ../dist/ZenithOps.apk
echo
echo "Done: dist/ZenithOps.apk"
echo "Install on a USB-connected phone:  $SDK/platform-tools/adb install -r ../dist/ZenithOps.apk"
