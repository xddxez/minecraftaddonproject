#!/usr/bin/env sh
# Builds dist/Hunter_AI.mcaddon from the two pack folders.
set -e
cd "$(dirname "$0")/.."
mkdir -p dist
rm -f dist/Hunter_AI.mcaddon
zip -r -q dist/Hunter_AI.mcaddon "Hunter AI BP" "Hunter AI RP" -x "*.DS_Store"
echo "Wrote dist/Hunter_AI.mcaddon"
