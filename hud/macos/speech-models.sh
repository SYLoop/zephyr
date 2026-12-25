#!/bin/bash
# For the checks (hud.yml): the models of src/speech.rs, by the digests there, into the folder named.
set -euo pipefail
OUT=$1
cd "$(dirname "$0")/.."
mkdir -p "$OUT"
WORK=$(mktemp -d)
grep -A1 'name: "' src/speech.rs | tr -d ' ",' | sed -n 's/^name://p; s/^sha256://p' | while read -r name && read -r sha; do
  [ -e "$OUT/$name" ] && continue
  file=$name
  [[ $name == *.onnx ]] || file=$name.tar.bz2
  curl -fsSL --retry 5 --proto '=https' -o "$WORK/$file" "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$file"
  echo "$sha  $WORK/$file" | shasum -a 256 -c -
  if [ "$file" = "$name" ]; then mv "$WORK/$file" "$OUT/$name"; else tar -xjf "$WORK/$file" -C "$OUT"; fi
done
ls "$OUT"
