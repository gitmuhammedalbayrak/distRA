"""Pictures that the models carry: photographs, drawings (.svg) and computed images. pack.mjs turns them into .webp."""

from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path
from typing import TypeAlias
from xml.sax.saxutils import escape

import bpy
import numpy as np
from registry import cache_dir

Pixels: TypeAlias = np.ndarray  # [rows][columns][channels] with display values 0..1, row 0 on top


def _keep(name: str, ending: str, data: bytes, options: dict[str, int]) -> Path:
    folder = cache_dir() / "tex"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}.{ending}"
    path.write_bytes(data)
    (folder / f"{name}.json").write_text(json.dumps(options))
    return path


def save_picture(name: str, pixels: Pixels, **options: int) -> Path:
    """pixels: [rows][columns][1, 3 or 4] with values 0..1, row 0 on top. options: quality, size."""
    data = (np.clip(pixels, 0, 1) * 255 + 0.5).astype(np.uint8)
    h, w, n = data.shape
    lines = np.concatenate([np.zeros((h, 1), np.uint8), data.reshape(h, w * n)], 1).tobytes()

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    head = struct.pack(">IIBBBBB", w, h, 8, {1: 0, 3: 2, 4: 6}[n], 0, 0, 0)
    return _keep(name, "png", b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head)
                 + chunk(b"IDAT", zlib.compress(lines, 6)) + chunk(b"IEND", b""), options)


def save_drawing(name: str, w: int, h: int, body: str, **options: int) -> Path:
    """Vector drawing of w x h pixels: text, screens, dials. body: SVG elements."""
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{body}</svg>'
    return _keep(name, "svg", svg.encode(), options)


def text(x: float, y: float, words: str, size: float, color: str = "#222", font: str = "Inter", anchor: str = "start",
         weight: int = 400, more: str = "") -> str:
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-family="{font}" font-size="{size:.1f}" font-weight="{weight}" '
            f'text-anchor="{anchor}" fill="{color}" {more}>{escape(words)}</text>')


def rect(x: float, y: float, w: float, h: float, color: str, r: float = 0, more: str = "") -> str:
    return f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{r:.1f}" fill="{color}" {more}/>'


def load_photo(path: Path) -> Pixels:
    """Colours as they are in the file."""
    image = bpy.data.images.load(str(path), check_existing=False)
    image.colorspace_settings.name = "Non-Color"
    w, h = image.size
    flat = np.empty(w * h * image.channels, dtype=np.float32)
    image.pixels.foreach_get(flat)
    bpy.data.images.remove(image)
    return flat.reshape(h, w, -1)[::-1, :, :3].astype(float)


def sample(photo: Pixels, x: np.ndarray, y: np.ndarray) -> Pixels:
    """Colours at fractional pixel positions (bilinear)."""
    h, w = photo.shape[:2]
    x, y = np.clip(x, 0, w - 1.001), np.clip(y, 0, h - 1.001)
    i, j = x.astype(int), y.astype(int)
    a, b = (x - i)[..., None], (y - j)[..., None]
    return ((photo[j, i] * (1 - a) + photo[j, i + 1] * a) * (1 - b)
            + (photo[j + 1, i] * (1 - a) + photo[j + 1, i + 1] * a) * b)


def shrink(photo: Pixels, w: int, h: int) -> Pixels:
    """Smaller copy; every new pixel is the mean of the old ones under it."""
    def along(a: np.ndarray, n: int) -> np.ndarray:
        total = np.concatenate([np.zeros_like(a[:1]), np.cumsum(a, 0)])
        at = np.linspace(0, len(a), n + 1)
        i = np.minimum(at.astype(int), len(a) - 1)
        edge = total[i] + a[i] * (at - i)[:, None, None]
        return np.diff(edge, axis=0) * n / len(a)

    return along(along(photo, h).swapaxes(0, 1), w).swapaxes(0, 1)
