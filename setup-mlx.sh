#!/bin/sh
set -eu

if [ "$(uname -s)/$(uname -m)" != 'Darwin/arm64' ]; then
  printf '%s\n' 'Qwen3-ASR MLX setup requires an Apple Silicon Mac.' >&2
  exit 1
fi
runtime="$PWD/.mlx-runtime"
mkdir -p "$runtime"
export UV_CACHE_DIR="$runtime/uv-cache" UV_PYTHON_INSTALL_DIR="$runtime/python"
uv venv --allow-existing --python 3.12 "$runtime/venv"
uv pip sync --python "$runtime/venv/bin/python" requirements-mlx.txt
