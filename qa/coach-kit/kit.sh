#!/bin/bash
# Runs the kit with its own Python and packages, all inside .work/. Nothing is installed anywhere else.
set -euo pipefail
cd "$(dirname "$0")"
W="$PWD/.work"; export UV_CACHE_DIR="$W/uv-cache" UV_PYTHON_INSTALL_DIR="$W/python" UV_NO_CONFIG=1
UV=0.11.32
if [ "${1:-}" = setup ]; then
  mkdir -p "$W"
  if [ ! -x "$W/uv" ]; then
    case "$(uname -sm)" in
      "Darwin arm64") f=uv-aarch64-apple-darwin; s=ed336d0ba49db8ef89b2b41fffa372ce63bd032f22a56f001c265891aec32829 ;;
      "Linux x86_64") f=uv-x86_64-unknown-linux-gnu; s=aab924fd522efd06f1c5f3b93a243864fc453132c94b2dc49f1371b528a4b967 ;;
      *) echo "STOP: the kit is made for a Mac with an Apple chip."; exit 1 ;;
    esac
    curl -fsSL --retry 3 -o "$W/uv.tgz" "https://github.com/astral-sh/uv/releases/download/$UV/$f.tar.gz"
    echo "$s  $W/uv.tgz" | shasum -a 256 -c - >/dev/null || { echo "STOP: uv is not the file this kit was made for."; exit 1; }
    tar -xzf "$W/uv.tgz" -C "$W" --strip-components 1; rm "$W/uv.tgz"
  fi
  [ -d "$W/venv" ] || "$W/uv" venv -q --python 3.13.14 --managed-python "$W/venv"
  "$W/uv" pip sync -q --python "$W/venv/bin/python" --require-hashes requirements.txt
fi
[ -x "$W/venv/bin/python" ] || { echo "First: ./kit.sh setup"; exit 1; }
exec "$W/venv/bin/python" -I kit.py "$@"
