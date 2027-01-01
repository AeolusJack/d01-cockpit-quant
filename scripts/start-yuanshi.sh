#!/usr/bin/env bash
# Start the external YUANSHI model service in the background.
# Use start-yuanshi-paper.sh for the model service plus a paper trading runner.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

NODE="${YUANSHI_NODE:-}"
if [[ -z "$NODE" ]]; then
  NODE="$(command -v node || true)"
fi
if [[ -z "$NODE" ]]; then
  for candidate in \
    "$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node" \
    "/usr/local/bin/node" "/opt/homebrew/bin/node"; do
    if [[ -x "$candidate" ]]; then NODE="$candidate"; break; fi
  done
fi
if [[ -z "$NODE" ]]; then
  echo "找不到 Node.js（需要 >= 22.5）。请设置 YUANSHI_NODE。" >&2
  exit 1
fi
exec "$NODE" "$SCRIPT_DIR/yuanshi-control.mjs" start "$@"
