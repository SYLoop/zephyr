#!/bin/bash
# The libraries that turn speech into text on a Mac (src/speech.rs), into hud/speech-libs: the
# sherpa-onnx release the crate wants, with a newer ONNX Runtime in it. The release's own (1.28.2) is
# built without cpuinfo, which makes it two to three times slower on Apple silicon, and takes twice the
# memory (k2-fsa/sherpa-onnx#4552, #4557); its C interface is the same in the newer one. Each file is
# checked against the digest here. Run it once before `cargo build` in hud/.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f speech-libs/done-2.0.4-1.32.0 ] && exit 0
if [ -e speech-libs ]; then
  echo "hud/speech-libs is of another version: delete it and run this again"
  exit 1
fi
WORK=$(mktemp -d)
get() { # URL SHA256 FILE
  curl -fsSL --retry 5 --proto '=https' -o "$WORK/$3" "$1"
  echo "$2  $WORK/$3" | shasum -a 256 -c - >/dev/null
}
SHERPA=https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4
if [ "$(uname)" = Linux ]; then # for the checks alone (`--features listen`): as they are
  get $SHERPA/sherpa-onnx-v2.0.4-linux-x64-static-lib.tar.bz2 26b2dcc7d07885bf3d0662c656bd6f8bdd24f83dad024fead68b1571aba052ed sherpa.tar.bz2
  tar -xjf "$WORK/sherpa.tar.bz2" -C "$WORK"
  mkdir "$WORK/out"
  cp "$WORK"/sherpa-onnx-*/lib/*.a "$WORK/out/"
  touch "$WORK/out/done-2.0.4-1.32.0"
  mv "$WORK/out" speech-libs
  exit 0
fi
get $SHERPA/sherpa-onnx-v2.0.4-osx-universal2-static-lib.tar.bz2 \
  01472b216a893aca2f05f4d51b8c6c5f3a33e6cfe6df172bcf05a33595b73b07 sherpa.tar.bz2
ORT=https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.32.0
get $ORT/onnxruntime-osx-arm64-static_lib-1.32.0.zip 29a8e32619a9b2b227d4e19429d0c2a50dafa3f1b624b125a63fcab3d162ba7a arm64.zip
get $ORT/onnxruntime-osx-x86_64-static_lib-1.32.0.zip 505e3b4944a24628d0f0416f72d9114713838bc6f4b215cbf5ae72620bb16f51 x86_64.zip
tar -xjf "$WORK/sherpa.tar.bz2" -C "$WORK"
for arch in arm64 x86_64; do
  mkdir "$WORK/$arch"
  unzip -q "$WORK/$arch.zip" -d "$WORK/$arch"
done
one() { find "$WORK/$1" -name libonnxruntime.a | head -1; }
if ! nm "$(one arm64)" 2>/dev/null | grep -c cpuinfo_initialize >/dev/null; then
  echo "this ONNX Runtime is the slow kind"
  exit 1
fi
mkdir "$WORK/out"
cp "$WORK"/sherpa-onnx-*/lib/*.a "$WORK/out/"
# In place of the release's own.
lipo -create "$(one arm64)" "$(one x86_64)" -output "$WORK/out/libonnxruntime.a"
touch "$WORK/out/done-2.0.4-1.32.0"
mv "$WORK/out" speech-libs
ls speech-libs
