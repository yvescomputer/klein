#!/usr/bin/env bash
# test/ui/studio/tour.sh <out-dir> [<earlier out-dir>]: the parts of the tour at once, then what the earlier one had that this one lacks.
set -euo pipefail
here=$(dirname "$(realpath "$0")"); out=$1 before=${2:-}; mkdir -p "$out"; pids=()
for part in chat start settings dialogs panels surfaces; do
  scenario=$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/klein-redesign/runs/tour.$$.XXXX"); cp "$here/tour.cjs" "$scenario/tour.cjs"
  demo=; [[ $part == surfaces ]] && demo=files,document,computer,checklist,review,run
  DEMO=$demo TOUR_PART=$part DATA=fixture SCALE=1 "$here/run.sh" "$scenario/tour.cjs" "$out" & pids+=($!)
done; trap 'rm -rf "${XDG_CACHE_HOME:-$HOME/.cache}"/klein-redesign/runs/tour.$$.*' EXIT
status=0; for pid in "${pids[@]}"; do wait "$pid" || status=1; done
[[ -z $before ]] || node "$here/tour-diff.mjs" "$before" "$out"
exit $status
