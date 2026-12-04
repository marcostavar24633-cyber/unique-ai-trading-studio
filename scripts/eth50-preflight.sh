#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

failed=0
check() {
  local name=$1
  shift
  if "$@"; then
    printf 'OK %s\n' "$name"
  else
    printf 'FAIL %s\n' "$name" >&2
    failed=1
  fi
}

check_rest() {
  local state="$scratch/eth50.json"
  node --input-type=module - "$state" <<'NODE' || return
import { writeFile } from 'node:fs/promises';
import { createForward } from './trading/forward.mjs';
const state = createForward({ startedAt: Date.now() - 20 * 60_000 });
await writeFile(process.argv[2], JSON.stringify(state), { flag: 'wx', mode: 0o600 });
NODE
  node --use-env-proxy scripts/paper-forward.mjs --once "$state" || return
  node scripts/paper-status.mjs "$state" | node --input-type=module -e '
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const status = JSON.parse(input);
    if (!status.lastBarOpen || status.trades !== 0) process.exitCode = 1;
  '
}

check 'systemd' systemctl is-system-running
check 'flock' flock -n "$scratch/probe.lock" true
if node --use-env-proxy -e 'process.exitCode = Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0'; then
  printf 'OK Node.js %s\n' "$(node --version)"
  check 'Bybit ETHUSDT Spot REST' check_rest
  check 'Bybit ETHUSDT Spot WebSocket' timeout 135s node --use-env-proxy scripts/bybit-ws-probe.mjs spot ETHUSDT
else
  printf 'FAIL Node.js 24+ with --use-env-proxy\n' >&2
  failed=1
fi
printf 'Persistent disk and journald storage require host verification.\n'
exit "$failed"
