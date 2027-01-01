"""Build build/icon.ico for the Windows package from build/icon.icns.

The macOS icon is an Apple ICNS container whose large entries are plain PNG
files. We pull the largest PNG out of it and let Pillow resample it into a
multi-resolution Windows ICO (256/128/64/48/32/24/16). No SVG renderer or
network access is needed; Pillow is only required at icon-generation time.

Usage (any Python with Pillow):
    python scripts/make-win-icon.py
"""

from __future__ import annotations

import io
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "build" / "icon.icns"
TARGET = ROOT / "build" / "icon.ico"
SIZES = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)]


def png_chunks(path: Path):
    data = path.read_bytes()
    if data[:4] != b"icns":
        raise SystemExit(f"not an ICNS file: {path}")
    total = struct.unpack(">I", data[4:8])[0]
    best = None
    pos = 8
    while pos + 8 <= min(total, len(data)):
        kind = data[pos : pos + 4]
        length = struct.unpack(">I", data[pos + 4 : pos + 8])[0]
        if length < 8:
            break
        payload = data[pos + 8 : pos + length]
        pos += length
        if payload[:8] != b"\x89PNG\r\n\x1a\n" or len(payload) < 24:
            continue
        width, height = struct.unpack(">II", payload[16:24])
        if best is None or width * height > best[0] * best[1]:
            best = (width, height, payload)
    if best is None:
        raise SystemExit(f"no PNG entry found inside {path}")
    return best


def main() -> int:
    try:
        from PIL import Image
    except ImportError:
        print("Pillow is required to build icon.ico (pip install Pillow)", file=sys.stderr)
        return 1
    width, height, payload = png_chunks(SOURCE)
    image = Image.open(io.BytesIO(payload)).convert("RGBA")
    if image.size != (width, height):
        print(f"unexpected PNG size {image.size}, expected {(width, height)}", file=sys.stderr)
        return 1
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    image.save(TARGET, format="ICO", sizes=SIZES)
    print(f"wrote {TARGET} ({TARGET.stat().st_size} bytes) from {width}x{height} source, sizes={SIZES}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
