#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../packages/tauri-app/macos"
if [[ -d /Applications/Xcode_27.3.app && ${GITHUB_ACTIONS:-} == true ]]; then
  export DEVELOPER_DIR=/Applications/Xcode_27.3.app/Contents/Developer
  echo "DEVELOPER_DIR=$DEVELOPER_DIR" >> "$GITHUB_ENV"
fi
xcodebuild -version
sdk=$(xcrun --sdk macosx --show-sdk-version)
node --input-type=module -e 'import {includeActivity} from "../scripts/activity-policy.mjs"; includeActivity("required",process.arch === "arm64", process.argv[1])' "$sdk"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
xcrun swiftc -target arm64-apple-macosx14.0 -application-extension -typecheck Shared.swift Widget.swift
# The CI host may be older than the SDK. Exercise the runtime-neutral contract on the host.
xcrun swiftc -target arm64-apple-macosx14.0 -parse-as-library Shared.swift Bridge.swift tests/Contract.swift -o "$tmp/test"
"$tmp/test" tests/frames.json
