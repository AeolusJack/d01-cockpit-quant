#!/usr/bin/env bash
# Train ONE YUANSHI-Unified model for all timeframes/horizons (GPU by default).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" train-unified "$@"
