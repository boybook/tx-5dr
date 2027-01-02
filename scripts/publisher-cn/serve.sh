#!/bin/bash
# Launched periodically on the host. No host credentials enter the job.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:$HOME/.orbstack/bin:/usr/bin:/bin
cd "$(dirname "$0")"
repo=boybook/tx-5dr
api="repos/$repo"
main=$(gh api "$api/git/ref/heads/main" --jq .object.sha)
runs=$(gh api "$api/actions/workflows/release.yml/runs?branch=main&head_sha=$main&per_page=20" \
  --jq '.workflow_runs[] | select((.event=="schedule" or .event=="workflow_dispatch") and (.status=="queued" or .status=="in_progress") and .head_repository.full_name=="boybook/tx-5dr" and .path==".github/workflows/release.yml") | .id')
for id in $runs; do
  [[ "$id" =~ ^[0-9]+$ ]] || exit 1
  label="tx5dr-mac-$id"
  ready=$(gh api "$api/actions/runs/$id/jobs?per_page=100" --jq ".jobs[] | select(.status==\"queued\" and .labels==[\"$label\"] and (.name==\"activity\" or .name==\"app / build (xcode-27, darwin, arm64, tx-5dr-macos-arm64)\")) | .id")
  if [[ "$ready" =~ ^[0-9]+$ ]]; then
    gh api -X POST "$api/actions/runners/generate-jitconfig" -f name="$label-$ready" \
      -F runner_group_id=1 -f "labels[]=$label" --jq .encoded_jit_config |
      ssh -4 -o BatchMode=yes -o IdentitiesOnly=yes -i "$HOME/tx5dr-ci-prep/ci-login" tx5drci@localhost 'bash ~/tx5dr/start.sh'
    exit 0
  fi
  label="tx5dr-cn-$id"
  ready=$(gh api "$api/actions/runs/$id/jobs?per_page=100" --jq ".jobs[] | select(.name==\"transfer\" and .status==\"queued\" and .labels==[\"$label\"]) | .id")
  [[ -n "$ready" ]] || continue
  draft=$(mktemp -d)
  trap 'rm -rf "$draft"' EXIT
  gh api "$api/releases?per_page=100" --jq ".[] | select(.target_commitish==\"$main\" and (.tag_name|startswith(\"build-\"))) | .assets[].id" > "$draft/ids"
  test -s "$draft/ids"
  while read -r asset; do
    [[ "$asset" =~ ^[0-9]+$ ]] || exit 1
    gh api "$api/releases/assets/$asset" -H 'Accept: application/octet-stream' > "$draft/$asset"
  done < "$draft/ids"
  gh api -X POST "$api/actions/runners/generate-jitconfig" -f name="$label-$ready" \
    -F runner_group_id=1 -f "labels[]=$label" --jq .encoded_jit_config |
    docker compose run --rm -v "$draft:/draft:ro" -T --name tx5dr-cn-transfer publisher bash -ec \
      'read -r config; test -n "$config"; exec timeout -k 15s 65m ./run.sh --jitconfig "$config"'
  exit 0
done
