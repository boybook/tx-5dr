#!/bin/bash
set -euo pipefail
umask 077
curl -fsSL --retry 2 -o runner.tar.gz https://github.com/actions/runner/releases/download/v2.339.1/actions-runner-linux-arm64-2.339.1.tar.gz
echo 'e281e58381a03c67a5f4387b0323ac57c879e24872a46e14570b1ef0690f49d0  runner.tar.gz' | shasum -a 256 -c -
curl -fsSL --retry 2 -o oss.zip https://gosspublic.alicdn.com/ossutil/v2/2.2.1/ossutil-2.2.1-linux-arm64.zip
echo 'b7680e79aec0adc9d42a12b795612680a58efec1fad24b0ceb9e13b2390c6652  oss.zip' | shasum -a 256 -c -
unzip -p oss.zip '*/ossutil' >ossutil
docker compose build
