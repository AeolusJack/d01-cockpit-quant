#!/usr/bin/env bash
# Start the external YUANSHI model service next to D-01 (macOS / Linux).
# It never receives exchange keys and never sends orders.
set -euo pipefail

PORT="${YUANSHI_PORT:-8787}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
WORKSPACE="$(cd "$REPO_ROOT/.." && pwd)"
HARNESS="$(cd "$WORKSPACE/.." && pwd)"
YS_REPO="${YUANSHI_REPO:-$WORKSPACE/Project-YUANSHI}"

if [[ ! -f "$YS_REPO/yuanxi_service/__main__.py" ]]; then
  echo "找不到 $YS_REPO/yuanxi_service。请把两个仓库放在同一目录，或设置 YUANSHI_REPO。" >&2
  exit 1
fi

PY="${YUANSHI_PYTHON:-}"
if [[ -z "$PY" ]]; then
  for candidate in "$YS_REPO/.venv/bin/python" "$WORKSPACE/.venv/bin/python" "$HARNESS/.venv/bin/python" "$REPO_ROOT/.venv/bin/python"; do
    if [[ -x "$candidate" ]]; then PY="$candidate"; break; fi
  done
fi
if [[ -z "$PY" ]]; then PY="$(command -v python3 || true)"; fi
if [[ -z "$PY" ]]; then
  echo "找不到 Python。请设置 YUANSHI_PYTHON 指向安装了 numpy 与 torch 的解释器。" >&2
  exit 1
fi

if [[ -z "${YUANSHI_SERVICE_HOME:-}" ]]; then
  root="${D01_STATE_DIR:-$HOME/.dsh/d01-quant}"
  HOME_DIR="$root/state/yuanxi/service"
else
  HOME_DIR="$YUANSHI_SERVICE_HOME"
fi
mkdir -p "$HOME_DIR"

ARGS=(serve --host 127.0.0.1 --port "$PORT" --home "$HOME_DIR")
if [[ "${YUANSHI_NO_AUTO_TRAIN:-0}" == "1" ]]; then ARGS+=(--no-auto-train); fi
if [[ "${YUANSHI_AUTO_PROMOTE:-0}" == "1" ]]; then ARGS+=(--auto-promote); fi

echo "YUANSHI service: repo=$YS_REPO python=$PY url=http://127.0.0.1:$PORT home=$HOME_DIR"
cd "$YS_REPO"
exec "$PY" -m yuanxi_service "${ARGS[@]}"
