#!/usr/bin/env bash
# Builds SAMER-ERP.apk without Gradle: the complete system with Node.js and its database for phones.
# Needs: Node 22, JDK 17+, zip, dpkg-deb, Android platform 36 and build-tools 36.
# Usage: ANDROID_JAR=…/android.jar BUILD_TOOLS=…/build-tools KEYSTORE=key.p12 KEYSTORE_PASSWORD=… packaging/android/build.sh OUTPUT_DIR
# ABIS="x86_64" builds for an emulator. ENGINE_CACHE keeps the downloaded packages between builds.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd); out=$(realpath -m "$1"); mkdir -p "$out"; w=$(mktemp -d /tmp/sam-apk.XXXXXX)
export LC_ALL=C.UTF-8
cache=$(realpath -m "${ENGINE_CACHE:-$w/debs}"); mkdir -p "$cache" "$w/assets" "$w/lib"

# ── the engine: Node.js for Android and its libraries, built by the Termux project; versions and checksums are in engine.txt
for abi in ${ABIS:-arm64-v8a armeabi-v7a}; do
  d="$w/x/$abi"; mkdir -p "$d" "$w/lib/$abi" "$w/so/$abi"
  while read -r a sum path; do
    [ "$a" = "$abi" ] || continue
    f="$cache/$(basename "$path")"
    [ -f "$f" ] || curl -fsS --retry 3 -o "$f" "https://packages.termux.dev/apt/termux-main/${path//:/%3A}"
    echo "$sum  $f" | sha256sum -c --quiet
    dpkg-deb -x "$f" "$d"
  done < "$here/engine.txt"
  u="$d/data/data/com.termux/files/usr"
  cp "$u/bin/node" "$w/lib/$abi/libnode.so"
  # every library under the name the program asks for
  todo=("$u/bin/node"); declare -A have=()
  while [ ${#todo[@]} -gt 0 ]; do
    f=${todo[0]}; todo=("${todo[@]:1}")
    for n in $(readelf -d "$f" | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p'); do
      [ -z "${have[$n]:-}" ] || continue; have[$n]=1
      if [ -e "$u/lib/$n" ]; then cp -L "$u/lib/$n" "$w/so/$abi/$n"; todo+=("$u/lib/$n"); fi
    done
  done; unset have
  (cd "$w/so/$abi" && zip -q9 -X "$w/assets/lib-$abi.zip" ./*)
done

# ── the system
s="$w/stage/app"; mkdir -p "$s/apps/web" "$s/apps/api"
(cd "$repo" && npm run build >/dev/null)
cp "$repo"/package*.json "$repo/LICENSE" "$here/ENGINE-LICENSES.txt" "$s/"
cp -r "$repo"/apps/api/{package.json,src,migrations} "$s/apps/api/"; cp -r "$repo"/apps/web/{package.json,dist} "$s/apps/web/"
(cd "$s" && npm ci --omit=dev -w @nasaq/api --silent)
(cd "$w/stage" && zip -qr9 -X "$w/assets/app.zip" app -x 'app/node_modules/@nasaq/*' '*/.bin/*' '*/test/*' '*/tests/*' '*.map' '*.d.ts' '*.d.cts' '*.d.mts' '*.md')

# an empty database with every table in place, so the first start on a phone has little left to do
(cd "$s" && TEMPLATE=1 DATA_DIR="$w/template" node --input-type=module -e "
  import { startDatabase } from './apps/api/src/embedded.ts'
  const base = await startDatabase(process.env.DATA_DIR, process.env.DATA_DIR + '/database')
  await (await import('./apps/api/src/migrate.ts')).migrate()
  await (await import('./apps/api/src/db.ts')).db.end()
  await base.stop()")
rm -f "$w/template/database/postmaster.pid"
(cd "$w/template" && zip -qr9 -X "$w/assets/database.zip" database)

# the screen that scans the code of a computer
mkdir "$w/assets/scan"; cp "$here/scan/"* "$w/assets/scan/"
cp "$repo/node_modules/zxing-wasm/dist/iife/reader/index.js" "$w/assets/scan/reader.js"; cp "$repo/node_modules/zxing-wasm/dist/reader/zxing_reader.wasm" "$w/assets/scan/reader.wasm"

# ── the package
"$BUILD_TOOLS/aapt2" compile --dir "$here/res" -o "$w/res.zip"
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest "$here/AndroidManifest.xml" --java "$w/gen" -A "$w/assets" -0 zip -o "$w/app.apk" "$w/res.zip"
javac -nowarn --release 17 -encoding UTF-8 -classpath "$ANDROID_JAR" -d "$w/classes" $(find "$here/src" "$w/gen" -name '*.java')
"$BUILD_TOOLS/d8" --release --min-api 24 --lib "$ANDROID_JAR" --output "$w" $(find "$w/classes" -name '*.class')
(cd "$w" && zip -q app.apk classes.dex && zip -qr app.apk lib)
"$BUILD_TOOLS/zipalign" -f -p 4 "$w/app.apk" "$w/aligned.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASSWORD --out "$w/signed.apk" "$w/aligned.apk"
cp "$w/signed.apk" "$out/${APK_NAME:-SAMER-ERP.apk}"
echo "Built $out/${APK_NAME:-SAMER-ERP.apk}; working files are in $w"
