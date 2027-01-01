#!/usr/bin/env bash
# Builds SAMER-ERP-Setup.exe on Linux. Needs: node 22, unzip, makensis (apt install nsis).
# Usage: packaging/windows/build.sh OUTPUT_DIR [node-vXX-win-x64.zip] [vc_redist.x64.exe]
# If OUTPUT_DIR already holds SAMER-ERP.apk, it goes into the installer so phones can get it from the computer.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd); out=$(realpath -m "$1"); mkdir -p "$out"
NODE=v22.24.0; PG=18.7.0-beta.19 # the npm wrapper is "beta"; the binaries are PostgreSQL 18.7
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT; s="$w/stage"; mkdir -p "$s/app/apps/web"
zip=${2:-$w/node.zip}
if [ ! -f "$zip" ]; then
  curl -fsSo "$zip" "https://nodejs.org/dist/$NODE/node-$NODE-win-x64.zip"
fi
want=$(curl -fsS "https://nodejs.org/dist/$NODE/SHASUMS256.txt" | grep "node-$NODE-win-x64.zip" | cut -d' ' -f1)
echo "$want  $zip" | sha256sum -c
mkdir "$s/node"; unzip -qj "$zip" "node-$NODE-win-x64/node.exe" "node-$NODE-win-x64/LICENSE" -d "$s/node"
(cd "$w" && npm pack --silent "@embedded-postgres/windows-x64@$PG" >/dev/null && tar xzf embedded-postgres-windows-x64-*.tgz && mv package/native "$s/pgsql")
(cd "$repo" && npm run build)
cp "$repo"/package*.json "$repo/LICENSE" "$s/app/"; cp -r "$repo/apps/api" "$s/app/apps/"; rm -rf "$s/app/apps/api/test"
cp "$repo/apps/web/package.json" "$s/app/apps/web/"
(cd "$s/app" && npm ci --omit=dev -w @nasaq/api --silent)
rm -rf "$s"/app/node_modules/@nasaq # workspace symlinks
# not needed at run time; one of the test fixtures even has a name that breaks makensis
find "$s/app/node_modules" -type d \( -name .bin -o -name test -o -name tests \) -prune -exec rm -rf {} +
find "$s/app/node_modules" -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' -o -name '*.md' \) -delete
export LC_ALL=C.UTF-8
cp -r "$repo/apps/web/dist" "$s/app/apps/web/dist"
cp "$here/launcher.mjs" "$s/"
if [ -f "$out/SAMER-ERP.apk" ]; then mkdir "$s/phone"; cp "$out/SAMER-ERP.apk" "$s/phone/"; else echo "note: no SAMER-ERP.apk in $out, the installer will not offer the phone app"; fi
# Visual C++ runtime: PostgreSQL needs it and a fresh Windows may not have it
VC=cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b
vc=${3:-$w/vc_redist.x64.exe}
if [ ! -f "$vc" ]; then curl -fsSLo "$vc" "https://download.visualstudio.microsoft.com/download/pr/ced55bd0-7b56-4221-832d-ba87f2f40e8c/${VC^^}/VC_redist.x64.exe"; fi
echo "$VC  $vc" | sha256sum -c
makensis -V2 "-DOUT=$s/SAMER ERP.exe" "-DICON=$here/icon.ico" "$here/launcher.nsi"
makensis -V2 "-DOUT=$s/network.exe" "-DICON=$here/icon.ico" "$here/network.nsi"
makensis -V2 "-DOUT=$out/SAMER-ERP-Setup.exe" "-DICON=$here/icon.ico" "-DSIDE=$here/side.bmp" "-DSRC=$s" "-DVC=$vc" "$here/installer.nsi"
