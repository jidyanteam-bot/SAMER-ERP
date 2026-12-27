#!/usr/bin/env bash
# Builds SAM-ERP.apk without Gradle. Needs: JDK 17+, zip, Android platform 36 and build-tools 36.
# Usage: ANDROID_JAR=…/android.jar BUILD_TOOLS=…/build-tools KEYSTORE=key.p12 KEYSTORE_PASSWORD=… packaging/android/build.sh OUTPUT_DIR
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); out=$(realpath -m "$1"); mkdir -p "$out"; w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
"$BUILD_TOOLS/aapt2" compile --dir "$here/res" -o "$w/res.zip"
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest "$here/AndroidManifest.xml" --java "$w/gen" -o "$w/app.apk" "$w/res.zip"
javac -nowarn --release 17 -encoding UTF-8 -classpath "$ANDROID_JAR" -d "$w/classes" $(find "$here/src" "$w/gen" -name '*.java')
"$BUILD_TOOLS/d8" --release --min-api 24 --lib "$ANDROID_JAR" --output "$w" $(find "$w/classes" -name '*.class')
(cd "$w" && zip -q app.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 "$w/app.apk" "$w/aligned.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASSWORD --out "$out/SAM-ERP.apk" "$w/aligned.apk"
rm -f "$out/SAM-ERP.apk.idsig"
