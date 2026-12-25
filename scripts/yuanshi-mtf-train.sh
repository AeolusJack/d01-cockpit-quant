#!/usr/bin/env bash
# Train a YUANSHI-MTF (timeframe, horizonBars) model from Binance public klines.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" train-mtf "$@"
