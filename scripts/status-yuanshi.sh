#!/usr/bin/env bash
# Show service / runner / session / paper state.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${YUANSHI_NODE:-node}" "$SCRIPT_DIR/yuanshi-control.mjs" status "$@"
