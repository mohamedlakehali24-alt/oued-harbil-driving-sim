#!/usr/bin/env bash
set -euo pipefail

ROOT="/home/antigravity/oued-harbil-sim"
ANDROID_DIR="$ROOT/android"
SDK="/opt/android-sdk"
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-35/android.jar"
BUILD="$ANDROID_DIR/build"
OUT_APK="$ROOT/dist/oued-harbil-driving-sim.apk"
KEYSTORE="$ANDROID_DIR/debug.keystore"

echo "[1/7] Preparing build directories and offline web assets..."
rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/obj" "$BUILD/dex" "$BUILD/res_zip" "$ANDROID_DIR/assets"
cp "$ROOT/web/index.html" "$ANDROID_DIR/assets/"
cp "$ROOT/web/style.css" "$ANDROID_DIR/assets/"
cp "$ROOT/web/three.min.js" "$ANDROID_DIR/assets/"
cp "$ROOT/web/scene_data.js" "$ANDROID_DIR/assets/"
cp "$ROOT/web/game.js" "$ANDROID_DIR/assets/"
cp "$ROOT/web/features_v11.js" "$ANDROID_DIR/assets/"

echo "[2/7] Compiling Android resources with aapt2..."
"$BT/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD/res_zip/res.zip"

echo "[3/7] Linking resources, manifest, and assets..."
"$BT/aapt2" link \
  -I "$PLATFORM" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  -A "$ANDROID_DIR/assets" \
  -o "$BUILD/base-unsigned.apk" \
  --java "$BUILD/gen" \
  --auto-add-overlay \
  "$BUILD/res_zip/res.zip"

echo "[4/7] Compiling Java sources..."
javac -source 11 -target 11 \
  -classpath "$PLATFORM" \
  -d "$BUILD/obj" \
  "$ANDROID_DIR/src/com/ouedharbil/drivingsim/MainActivity.java" \
  "$BUILD/gen/com/ouedharbil/drivingsim/R.java"

echo "[5/7] Converting bytecode to DEX with d8..."
"$BT/d8" --lib "$PLATFORM" --output "$BUILD/dex" \
  $(find "$BUILD/obj" -name '*.class')

echo "[6/7] Packaging DEX and zipaligning APK..."
cp "$BUILD/base-unsigned.apk" "$BUILD/with-dex.apk"
(cd "$BUILD/dex" && zip -q -u "$BUILD/with-dex.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$BUILD/with-dex.apk" "$BUILD/aligned.apk"

echo "[7/7] Signing APK with debug keystore and verifying..."
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass android -alias androiddebugkey -keypass android \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Oued Harbil Sim,O=OuedHarbil,C=DZ" >/dev/null 2>&1
fi
"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:android \
  --ks-key-alias androiddebugkey \
  --key-pass pass:android \
  --out "$OUT_APK" \
  "$BUILD/aligned.apk"

"$BT/apksigner" verify --print-certs "$OUT_APK"
"$BT/aapt2" dump badging "$OUT_APK" | head -n 12
ls -lh "$OUT_APK"
echo "SUCCESS: $OUT_APK"
