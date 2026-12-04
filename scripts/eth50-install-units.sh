#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
project=/opt/unique-ai-trading-studio
units=(eth50-paper.service eth50-paper-health.service eth50-paper-health.timer)

if [[ $# == 2 && $1 == --stage && -n $2 && -d $2 ]]; then
  destination=$(realpath -- "$2")
  if [[ $destination == /etc/systemd/system || $destination == /usr/lib/systemd/system ]]; then
    printf 'Use --install for the live systemd directory.\n' >&2
    exit 1
  fi
elif [[ $# == 1 && $1 == --install ]]; then
  if [[ $EUID != 0 || $(pwd -P) != "$project" ]]; then
    printf 'Run --install as root from %s.\n' "$project" >&2
    exit 1
  fi
  systemctl is-system-running
  systemd-analyze verify "${units[@]/#/deploy/}"
  destination=/etc/systemd/system
else
  printf 'Usage: bash scripts/eth50-install-units.sh --install | --stage EXISTING_DIRECTORY\n' >&2
  exit 1
fi

# Check all conflicts before placing any files.
for unit in "${units[@]}"; do
  target="$destination/$unit"
  if [[ -L $target ]] || { [[ -e $target ]] && { [[ ! -f $target ]] || ! cmp -s -- "deploy/$unit" "$target"; }; }; then
    printf 'Unit conflict: %s\n' "$target" >&2
    exit 1
  fi
done

for unit in "${units[@]}"; do
  target="$destination/$unit"
  if [[ ! -e $target ]]; then
    # Link a completed file into place without replacing an existing entry.
    temporary=$(mktemp -- "$destination/.eth50-unit.XXXXXXXX")
    trap 'rm -f -- "$temporary"' EXIT
    install -m 0644 -- "deploy/$unit" "$temporary"
    ln -T -- "$temporary" "$target"
    rm -f -- "$temporary"
    trap - EXIT
  fi
  printf 'OK %s\n' "$target"
done

if [[ $1 == --install ]]; then
  systemctl daemon-reload
fi
