#!/bin/bash
# TX-5DR Linux Package Builder
# Generates deb and/or rpm packages for native Linux deployment (no Electron).
#
# Prerequisites:
#   - fpm: gem install fpm (or: apt install ruby-dev && gem install fpm)
#   - Node.js 22+, yarn
#
# Usage:
#   scripts/package-linux.sh [deb|rpm|both]        # default: both
#   scripts/package-linux.sh deb --no-build         # skip yarn build
#   scripts/package-linux.sh deb --target-arch arm64 # package arch label
#
# The application directory (/usr/share/tx5dr) is the shared runtime app staged
# by scripts/stage-runtime-app.mjs --artifact linux (server, Host contracts,
# builtin plugins, web/, resources/ and an allowlisted native node_modules for
# linux-<arch>). This script only adds the system integration files and runs fpm.
# Native modules come from the installed node_modules, so build each
# architecture on a Linux host of that architecture (CI does); --target-arch
# must match it.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VERSION=$(TX5DR_PROJECT_ROOT="$PROJECT_ROOT" node -e '
const fs = require("fs");
const path = require("path");
const root = process.env.TX5DR_PROJECT_ROOT;
const generated = path.join(root, "packages/server/src/generated/buildInfo.json");
if (!fs.existsSync(generated)) throw new Error(`Missing canonical build info: ${generated}`);
const version = JSON.parse(fs.readFileSync(generated, "utf8")).version;
if (typeof version !== "string" || !version) throw new Error("Canonical build version is missing");
process.stdout.write(version);
')
FORMAT="${1:-both}"
SKIP_BUILD=false
TARGET_ARCH=""

# Parse flags
shift || true
while [[ $# -gt 0 ]]; do
    case "$1" in
        --no-build) SKIP_BUILD=true ;;
        --target-arch) TARGET_ARCH="$2"; shift ;;
    esac
    shift
done

# Determine architecture
if [[ -n "$TARGET_ARCH" ]]; then
    ARCH="$TARGET_ARCH"
elif command -v dpkg &>/dev/null; then
    ARCH="$(dpkg --print-architecture)"
else
    ARCH="$(uname -m)"
fi

# Normalize arch for fpm
case "$ARCH" in
    x86_64)  ARCH="amd64" ;;
    aarch64) ARCH="arm64" ;;
esac

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log()  { echo -e "${GREEN}[package]${NC} $1"; }
warn() { echo -e "${YELLOW}[package]${NC} $1"; }
err()  { echo -e "${RED}[package]${NC} $1" >&2; }

# Warn if not building on Linux
if [[ "$(uname -s)" != "Linux" ]]; then
    warn "Building on $(uname -s). Native modules (audify, hamlib, etc.) will be"
    warn "for the current platform, NOT Linux. The resulting package may not work"
    warn "on Linux unless you build on a Linux machine or in Docker/CI."
    echo ""
fi

# --- Preflight checks ---
if ! command -v fpm &>/dev/null; then
    err "fpm not found. Install with: gem install fpm"
    err "On Debian/Ubuntu: sudo apt install ruby-dev build-essential && sudo gem install fpm"
    exit 1
fi

# --- Build ---
if [[ "$SKIP_BUILD" == "false" ]]; then
    log "Building project (yarn build)..."
    cd "$PROJECT_ROOT"
    yarn build
else
    log "Skipping build (--no-build flag)."
fi

# Verify build outputs exist
if [[ ! -d "$PROJECT_ROOT/packages/server/dist" ]]; then
    err "Server build output not found at packages/server/dist/"
    err "Run 'yarn build' first or remove --no-build flag."
    exit 1
fi
if [[ ! -d "$PROJECT_ROOT/packages/web/dist" ]]; then
    err "Web build output not found at packages/web/dist/"
    exit 1
fi

# Node.js architecture of the native prebuilds to keep.
case "$ARCH" in
    amd64) NODE_ARCH="x64" ;;
    arm64) NODE_ARCH="arm64" ;;
    *)
        err "Unsupported package architecture: $ARCH (expected amd64 or arm64)"
        exit 1
        ;;
esac

# --- Stage files ---
STAGING=$(mktemp -d)
trap 'rm -rf "$STAGING"' EXIT

log "Staging package files..."

# Application root: the shared runtime app. stage-runtime-app.mjs fails if any
# bundled import cannot resolve inside it.
APP_ROOT="$STAGING/usr/share/tx5dr"
log "Staging runtime app for linux-${NODE_ARCH}..."
node "$PROJECT_ROOT/scripts/stage-runtime-app.mjs" \
    --artifact linux \
    --platform linux \
    --arch "$NODE_ARCH" \
    --out "$APP_ROOT"

# --- Copy nginx template (for postinstall) ---
cp "$PROJECT_ROOT/linux/nginx-site.conf" "$APP_ROOT/nginx-site.conf"
# --- Shared library and install script ---
mkdir -p "$APP_ROOT/lib"
cp "$PROJECT_ROOT/linux/lib/"*.sh "$APP_ROOT/lib/"
cp "$PROJECT_ROOT/linux/install.sh" "$APP_ROOT/install.sh"
chmod 755 "$APP_ROOT/install.sh"

# --- Version file ---
echo "$VERSION" > "$APP_ROOT/version"
node - "$PROJECT_ROOT" "$APP_ROOT/build-info.json" <<'NODE'
const fs = require("fs");
const path = require("path");
const root = process.argv[2];
const output = process.argv[3];
const sourcePath = path.join(root, "packages/server/src/generated/buildInfo.json");
if (!fs.existsSync(sourcePath)) throw new Error(`Missing canonical build info: ${sourcePath}`);
const info = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
fs.writeFileSync(output, `${JSON.stringify(info, null, 2)}\n`);
NODE

# --- CLI script ---
mkdir -p "$STAGING/usr/bin"
cp "$PROJECT_ROOT/linux/tx5dr-cli.sh" "$STAGING/usr/bin/tx5dr"
chmod 755 "$STAGING/usr/bin/tx5dr"

# --- systemd service ---
mkdir -p "$STAGING/lib/systemd/system"
cp "$PROJECT_ROOT/linux/tx5dr.service" "$STAGING/lib/systemd/system/tx5dr.service"

# --- Default config ---
mkdir -p "$STAGING/etc/tx5dr"
cp "$PROJECT_ROOT/linux/config.env" "$STAGING/etc/tx5dr/config.env"
# Also ship a pristine copy as restore template
cp "$PROJECT_ROOT/linux/config.env" "$APP_ROOT/config.env.default"

# --- Data directory (must exist in staging for RPM --directories to work) ---
mkdir -p "$STAGING/var/lib/tx5dr"

# --- Calculate size ---
STAGING_SIZE=$(du -sh "$STAGING" | cut -f1)
log "Staged package size: $STAGING_SIZE"

# --- Output directory ---
OUTPUT_DIR="$PROJECT_ROOT/dist"
mkdir -p "$OUTPUT_DIR"

# --- Build packages ---
build_package() {
    local format=$1
    log "Building $format package (v${VERSION}, ${ARCH})..."

    # Remove existing package to allow overwrite
    rm -f "$OUTPUT_DIR"/tx5dr*"${VERSION}"*"${ARCH}"*."${format}" 2>/dev/null || true

    # Package names differ between deb (Debian/Ubuntu) and rpm (Fedora/RHEL)
    local alsa_dep nginx_dep hamlib_dep pulse_dep
    if [[ "$format" == "rpm" ]]; then
        alsa_dep="alsa-lib"
        hamlib_dep="hamlib"
        pulse_dep="pulseaudio-libs"
    else
        alsa_dep="libasound2"
        hamlib_dep="libhamlib4"
        pulse_dep="libpulse0"
    fi

    local extra_flags=()
    [[ "$format" == "deb" ]] && extra_flags+=(--deb-no-default-config-files)

    fpm -s dir -t "$format" \
        --name tx5dr \
        --version "$VERSION" \
        --architecture "$ARCH" \
        --description "TX-5DR Digital Radio Server - Ham Radio FT8 Application" \
        --maintainer "BG5DRB <bg5drb@example.com>" \
        --url "https://tx5dr.com" \
        --license "GPL-3.0-only AND AGPL-3.0-only" \
        --category "hamradio" \
        --depends "nodejs >= 22" \
        --depends "nginx" \
        --depends "$alsa_dep" \
        --depends "$pulse_dep" \
        --depends "$hamlib_dep" \
        --depends "unzip" \
        --after-install "$PROJECT_ROOT/linux/postinstall.sh" \
        --before-remove "$PROJECT_ROOT/linux/preremove.sh" \
        --config-files /etc/tx5dr/config.env \
        "${extra_flags[@]}" \
        --directories /var/lib/tx5dr \
        --package "$OUTPUT_DIR/" \
        -C "$STAGING" \
        .

    log "$format package created in $OUTPUT_DIR/"
}

case "$FORMAT" in
    deb)
        build_package deb
        ;;
    rpm)
        build_package rpm
        ;;
    both)
        build_package deb
        build_package rpm
        ;;
    *)
        err "Unknown format: $FORMAT (use: deb, rpm, or both)"
        exit 1
        ;;
esac

# --- Summary ---
echo ""
log "Done! Packages:"
ls -lh "$OUTPUT_DIR"/tx5dr* 2>/dev/null || true
echo ""
log "Install with:"
log "  Debian/Ubuntu: sudo dpkg -i dist/tx5dr_${VERSION}_${ARCH}.deb && sudo apt-get install -f"
log "  RHEL/Fedora:   sudo rpm -i dist/tx5dr-${VERSION}-1.${ARCH}.rpm"
echo ""
log "After install: tx5dr start"
