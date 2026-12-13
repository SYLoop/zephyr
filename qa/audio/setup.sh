#!/usr/bin/env bash
# Puts Piper (deploy/voice's locked packages, the image's own pins) and the English voice the image
# ships (en_US-lessac-medium, sha256-checked against deploy/Dockerfile's ARGs) under $PIPER_HOME.
# Idempotent. Run it inside a container (the zmeet runner image has python3.12, which the lock needs),
# with $PIPER_HOME on a named volume, never on the host: see qa/README.md.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
home=${PIPER_HOME:-/piper}
arg() { sed -n "s/^ARG $1=//p" "$repo/deploy/Dockerfile" | head -1; }
rev=$(arg PIPER_VOICES_REV); onnx_sha=$(arg EN_VOICE_SHA256); json_sha=$(arg EN_VOICE_JSON_SHA256)
if [ -z "$rev" ] || [ -z "$onnx_sha" ] || [ -z "$json_sha" ]; then
  echo "setup: pins not found in deploy/Dockerfile" >&2
  exit 1
fi
mkdir -p "$home/voices"
lock_sum=$(sha256sum "$repo/deploy/voice/uv.lock" | cut -d' ' -f1)
if [ "$(cat "$home/py/.lock-sha256" 2>/dev/null)" != "$lock_sum" ]; then
  rm -rf "$home/py" "$home/uv"
  python3 -m venv "$home/uv"
  "$home/uv/bin/pip" install --quiet --disable-pip-version-check 'uv==0.11.*'
  UV_PROJECT_ENVIRONMENT="$home/py" UV_PYTHON="$(command -v python3)" UV_PYTHON_DOWNLOADS=never UV_CACHE_DIR="$home/uv-cache" \
    "$home/uv/bin/uv" sync --project "$repo/deploy/voice" --frozen --no-install-project --quiet
  echo "$lock_sum" > "$home/py/.lock-sha256"
fi
base="https://huggingface.co/rhasspy/piper-voices/resolve/$rev/en/en_US/lessac/medium/en_US-lessac-medium"
get() { # file url sha
  if ! echo "$3  $1" | sha256sum -c --status - 2>/dev/null; then
    curl -fsSLo "$1.part" "$2" && echo "$3  $1.part" | sha256sum -c --quiet - && mv "$1.part" "$1"
  fi
}
get "$home/voices/en_US-lessac-medium.onnx" "$base.onnx" "$onnx_sha"
get "$home/voices/en_US-lessac-medium.onnx.json" "$base.onnx.json" "$json_sha"
echo "setup: piper ready in $home"
