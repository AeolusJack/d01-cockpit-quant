#!/usr/bin/env bash
# Start the model service and a headless D-01 paper session (paper only).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" start-paper "$@"
