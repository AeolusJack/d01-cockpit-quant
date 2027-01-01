#!/usr/bin/env bash
# Stop the headless paper runner (if any) and the managed YUANSHI service.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" stop "$@"
