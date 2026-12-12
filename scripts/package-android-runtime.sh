#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$PROJECT_ROOT/out/android-runtime"
WORK_DIR="$OUT_DIR/work"
DIST_DIR="$OUT_DIR/dist"
RELEASE_VERSION=""
CHANNEL="nightly"
COMMIT="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
BUILD_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
BUILD_STAMP=""
COMMIT_TITLE="$(git -C "$PROJECT_ROOT" show -s --format=%s "$COMMIT" 2>/dev/null || echo "")"
BASE_URL="${TX5DR_ANDROID_RUNTIME_BASE_URL:-https://dl.tx5dr.com}"
OBJECT_PREFIX="${TX5DR_ANDROID_RUNTIME_OBJECT_PREFIX:-tx-5dr/android-runtime/${CHANNEL}}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release-version) RELEASE_VERSION="$2"; shift 2 ;;
    --channel) CHANNEL="$2"; shift 2 ;;
    --commit) COMMIT="$2"; shift 2 ;;
    --build-stamp) BUILD_STAMP="$2"; shift 2 ;;
    --commit-title) COMMIT_TITLE="$2"; shift 2 ;;
    --build-timestamp) BUILD_TS="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; WORK_DIR="$OUT_DIR/work"; DIST_DIR="$OUT_DIR/dist"; shift 2 ;;
    --base-url) BASE_URL="$2"; shift 2 ;;
    --object-prefix) OBJECT_PREFIX="$2"; shift 2 ;;
    --no-build) NO_BUILD=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$BUILD_STAMP" ]]; then
  BUILD_STAMP="$(TZ=UTC git -C "$PROJECT_ROOT" show -s --date=format-local:%Y%m%d%H%M --format=%cd "$COMMIT" 2>/dev/null || date -u +%Y%m%d%H%M)"
fi

rm -rf "$WORK_DIR" "$DIST_DIR"
mkdir -p "$WORK_DIR/tx5dr" "$DIST_DIR"

if [[ "${NO_BUILD:-0}" != "1" ]]; then
  BUILD_INFO_ARGS=(
    --channel "$CHANNEL"
    --commit "$COMMIT"
    --build-timestamp "$BUILD_TS"
    --build-stamp "$BUILD_STAMP"
    --distribution android-bridge
  )
  if [[ "$CHANNEL" == "release" ]]; then
    [[ -n "$RELEASE_VERSION" ]] || { echo "--release-version is required for release builds" >&2; exit 2; }
    BUILD_INFO_ARGS+=(--version "$RELEASE_VERSION")
  elif [[ -n "$RELEASE_VERSION" ]]; then
    echo "--release-version is only valid for release builds" >&2
    exit 2
  fi
  node "$PROJECT_ROOT/scripts/prepare-server-build-info.mjs" "${BUILD_INFO_ARGS[@]}"
  (cd "$PROJECT_ROOT" && yarn build)
fi

BUILD_INFO_PATH="$PROJECT_ROOT/packages/server/src/generated/buildInfo.json"
if [[ ! -f "$BUILD_INFO_PATH" ]]; then
  BUILD_INFO_PATH="$PROJECT_ROOT/packages/server/dist/generated/buildInfo.json"
fi
[[ -f "$BUILD_INFO_PATH" ]] || { echo "Canonical build info is missing" >&2; exit 1; }
VERSION="$(node -e 'const info=require(process.argv[1]); if(!info.version) throw new Error("Canonical build version is missing"); process.stdout.write(info.version)' "$BUILD_INFO_PATH")"
SAFE_VERSION="$(printf '%s' "$VERSION" | sed 's/[^A-Za-z0-9._-]/./g')"
ARTIFACT_NAME="TX-5DR-${SAFE_VERSION}-android-runtime-linux-arm64.tar.gz"

# The Android app starts packages/server/dist/scripts/server-launcher.js and
# packages/client-tools/src/proxy.js with STATIC_DIR=packages/web/dist from the
# extracted release root; the shared runtime app provides all three. Native
# modules come from the installed node_modules, so build on linux-arm64 (CI does).
APP_ROOT="$WORK_DIR/tx5dr"
node "$PROJECT_ROOT/scripts/stage-runtime-app.mjs" \
  --artifact android \
  --platform linux \
  --arch arm64 \
  --out "$APP_ROOT"
NM="$APP_ROOT/node_modules"

# wsjtx-lib 2.1.1+ no longer requires an executable stack. Keep the Android
# runtime strict: fail packaging if a stale prebuild regresses to PT_GNU_STACK X.
WSJTX_CORE="$NM/wsjtx-lib/prebuilds/linux-arm64/libwsjtx_core.so"
if [[ -f "$WSJTX_CORE" ]] && command -v readelf >/dev/null 2>&1; then
  FLAGS="$(readelf -W -l "$WSJTX_CORE" | awk '/GNU_STACK/ {print $(NF-1)}')"
  if [[ -z "$FLAGS" || "$FLAGS" == *E* ]]; then
    echo "wsjtx-lib linux-arm64 prebuild must not require executable stack: ${FLAGS:-missing}" >&2
    exit 1
  fi
fi

tar -C "$APP_ROOT" -czf "$DIST_DIR/$ARTIFACT_NAME" .
SHA256="$(shasum -a 256 "$DIST_DIR/$ARTIFACT_NAME" | awk '{print $1}')"
SIZE="$(node -e 'process.stdout.write(String(require("node:fs").statSync(process.argv[1]).size))' "$DIST_DIR/$ARTIFACT_NAME")"
cat > "$DIST_DIR/latest.json" <<JSON
{
  "product": "android-runtime",
  "channel": "$CHANNEL",
  "tag": "$VERSION-android-runtime",
  "version": "$VERSION",
  "commit": "$COMMIT",
  "commit_title": $(node -e 'process.stdout.write(JSON.stringify(process.argv[1] || ""))' "$COMMIT_TITLE"),
  "published_at": "$BUILD_TS",
  "base_url": "${BASE_URL%/}/${OBJECT_PREFIX#/}",
  "release_notes": "",
  "assets": [
    {
      "name": "$ARTIFACT_NAME",
      "url": "${BASE_URL%/}/${OBJECT_PREFIX#/}/$ARTIFACT_NAME",
      "url_cn": "${BASE_URL%/}/${OBJECT_PREFIX#/}/$ARTIFACT_NAME",
      "url_oss": "${BASE_URL%/}/${OBJECT_PREFIX#/}/$ARTIFACT_NAME",
      "url_global": "${BASE_URL%/}/${OBJECT_PREFIX#/}/$ARTIFACT_NAME",
      "sha256": "$SHA256",
      "size": $SIZE,
      "platform": "android",
      "arch": "arm64",
      "package_type": "tar.gz"
    }
  ]
}
JSON

echo "Artifact: $DIST_DIR/$ARTIFACT_NAME"
echo "Manifest: $DIST_DIR/latest.json"
