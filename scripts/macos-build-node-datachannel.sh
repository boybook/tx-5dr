#!/usr/bin/env bash
# Rebuilds node-datachannel from source for a given macOS deployment target.
#
# node-datachannel installs a prebuilt binary from its own CI, whose Intel
# build targets that CI's macOS (15.0), above what TX-5DR supports. Building
# it here needs a static OpenSSL; Homebrew's would carry the runner's macOS
# too, so OpenSSL is built for the same target first.
#
# Usage: scripts/macos-build-node-datachannel.sh <arm64|x64> <deps-dir> <macos-target>
set -euo pipefail

ARCH=${1:?usage: macos-build-node-datachannel.sh <arm64|x64> <deps-dir> <macos-target>}
DEPS_DIR=${2:?deps dir required}
TARGET=${3:?macOS deployment target required}

OPENSSL_VERSION=3.5.10
OPENSSL_SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03

case "$ARCH" in
  arm64) OPENSSL_CONF=darwin64-arm64-cc; CLANG_ARCH=arm64 ;;
  x64) OPENSSL_CONF=darwin64-x86_64-cc; CLANG_ARCH=x86_64 ;;
  *) echo "Unknown arch: $ARCH" >&2; exit 2 ;;
esac

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
MODULE_DIR="$REPO_ROOT/node_modules/node-datachannel"
OPENSSL_PREFIX="$DEPS_DIR/openssl-$OPENSSL_VERSION-$ARCH-$TARGET"
export MACOSX_DEPLOYMENT_TARGET="$TARGET"

[ -d "$MODULE_DIR" ] || { echo "node-datachannel is not installed at $MODULE_DIR" >&2; exit 1; }
mkdir -p "$DEPS_DIR"

if [ ! -f "$OPENSSL_PREFIX/lib/libssl.a" ]; then
  src="$DEPS_DIR/openssl-src-$ARCH"
  tarball="$DEPS_DIR/openssl-$OPENSSL_VERSION.tar.gz"
  if [ ! -f "$tarball" ]; then
    curl -fsSL -o "$tarball.part" \
      "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz"
    mv "$tarball.part" "$tarball"
  fi
  echo "$OPENSSL_SHA256  $tarball" | shasum -a 256 -c - >&2
  rm -rf "$src" && mkdir -p "$src"
  tar -xzf "$tarball" -C "$src" --strip-components 1
  (
    cd "$src"
    ./Configure "$OPENSSL_CONF" no-shared no-tests no-docs no-apps \
      "-mmacosx-version-min=$TARGET" --prefix="$OPENSSL_PREFIX" --libdir=lib >&2
    make -j"$(sysctl -n hw.ncpu)" >&2
    make install_sw >&2
  )
  rm -rf "$src"
fi

(
  cd "$MODULE_DIR"
  rm -rf build
  "$REPO_ROOT/node_modules/.bin/cmake-js" rebuild --arch="$ARCH" \
    --CDOPENSSL_ROOT_DIR="$OPENSSL_PREFIX" \
    --CDOPENSSL_USE_STATIC_LIBS=TRUE \
    --CDCMAKE_OSX_DEPLOYMENT_TARGET="$TARGET" \
    --CDCMAKE_OSX_ARCHITECTURES="$CLANG_ARCH" >&2
)

node_file="$MODULE_DIR/build/Release/node_datachannel.node"
[ -f "$node_file" ] || { echo "Build produced no $node_file" >&2; exit 1; }
echo "Built $node_file:" >&2
vtool -show-build "$node_file" | grep -E 'minos|platform' >&2
otool -L "$node_file" >&2
