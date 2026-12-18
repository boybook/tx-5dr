#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../packages/tauri-app"
node scripts/tauri.mjs activity-build
app="$PWD/src-tauri/target/ft8-preview/FT8 Preview.app"
ext="$app/Contents/PlugIns/RadioWidget.appex"
mkdir -p "$app/Contents/MacOS" "$app/Contents/PlugIns"
ditto src-tauri/target/ft8/Build/Products/Release/RadioWidget.appex "$ext"
plutil -replace CFBundleIdentifier -string com.tx5dr.preview.RadioWidget "$ext/Contents/Info.plist"
codesign -f -s - --entitlements macos/Sandbox.plist "$ext"
cat > "$app/Contents/Info.plist" <<'PLIST'
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.tx5dr.preview</string>
<key>CFBundleExecutable</key><string>Preview</string>
<key>CFBundleName</key><string>FT8 Preview</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSSupportsLiveActivities</key><true/>
</dict></plist>
PLIST
xcrun swiftc -target arm64-apple-macosx27.3 -parse-as-library macos/{Bridge,Shared}.swift macos/tests/Preview.swift -o "$app/Contents/MacOS/Preview"
codesign -f -s - "$app"
/usr/bin/pluginkit -a "$ext"
result=$(mktemp)
trap 'rm -f "$result"' EXIT
open -W -n --stdout "$result" --stderr "$result" "$app" --args "$@"
cat "$result"
grep -q 'finished 1' "$result"
