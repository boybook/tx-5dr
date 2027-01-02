#!/bin/bash
set -eu
umask 077
test "$(id -un)" = tx5drci
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export PATH="$HOME/tx5dr/node/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
dir=$(mktemp -d "$HOME/tx5dr/job.XXXXXXXX")
trap 'rm -rf "$dir"' EXIT
cd "$dir"
tar -xzf "$HOME/tx5dr/mac-runner/runner.tar.gz"
read -r config
./run.sh --jitconfig "$config"
