#!/usr/bin/env bash
# Stop the paper runner and its session (and the managed service by default).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" stop-paper "$@"
