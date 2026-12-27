#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
sources=()
while IFS= read -r -d '' file; do
  sources+=("$file")
done < <(find Sources -name '*.swift' -print0)

swiftc -frontend -parse -swift-version 5 -D DEBUG "${sources[@]}"
swiftc -swift-version 5 -warnings-as-errors -o "$scratch/check-components" \
  Sources/Design/Metrics.swift \
  Sources/Models/{ComposerOptions,IssueReport,Wire,ModelList,AgentEvent,Appearance,Changes,Markdown,FileLink}.swift \
  Sources/Remote/{RemoteWire,ScreenPlace,KeyLayouts,KeyHands,TypingEngine,PointerEngine,ScreenLayout}.swift \
  Tests/{RemoteChecks,ComponentChecks}.swift
"$scratch/check-components" "${sources[@]}"
