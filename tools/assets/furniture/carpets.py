"""Knotted carpets after two old Anatolian ones of the Metropolitan Museum (photographs in the public domain).

The photograph is laid flat: the outline of the carpet is traced on the light ground, and a net between its four sides
says which spot of the photograph belongs to which spot of the new carpet.
"""

from __future__ import annotations

import numpy as np
from joinery import PLAIN
from kit import Model, far, sheet, tube
from pictures import Pixels, load_photo, rect, sample, save_drawing, save_picture, shrink
from registry import model, source


def trace(photo: Pixels, ground: tuple[float, float]) -> list[np.ndarray]:
    """Left, right, upper and lower edge of the carpet as curves of 65 points (x, y) in shares of the picture.

    ground: a pixel that is brighter than ground[0] and whose colours differ less than ground[1] is background.
    """
    small = shrink(photo, 400, round(400 * photo.shape[0] / photo.shape[1]))
    h, w = small.shape[:2]
    cloth = (small.min(2) < ground[0]) | (np.ptp(small, axis=2) > ground[1])
    # A pixel counts when most of its neighbourhood does: loose threads and dust fall out.
    total = np.pad(cloth, 3).astype(float)
    near = sum(np.roll(np.roll(total, a, 0), b, 1) for a in range(-3, 4) for b in range(-3, 4))[3:-3, 3:-3] / 49
    cloth = near > 0.55
    rows = np.arange(round(h * 0.08), round(h * 0.92))
    cols = np.arange(round(w * 0.12), round(w * 0.88))
    left = np.array([np.argmax(cloth[r]) for r in rows]) / w
    right = np.array([w - np.argmax(cloth[r][::-1]) for r in rows]) / w
    upper = np.array([np.argmax(cloth[:, c]) for c in cols]) / h
    lower = np.array([h - np.argmax(cloth[::-1, c]) for c in cols]) / h
    y, x = (rows + 0.5) / h, (cols + 0.5) / w

    def curve(at: np.ndarray, value: np.ndarray) -> np.poly1d:
        fit = np.poly1d(np.polyfit(at, value, 7))
        for _ in range(4):  # torn spots and fringes must not pull the line
            good = np.abs(value - fit(at)) < 1.6 * np.std(value - fit(at)) + 1e-4
            fit = np.poly1d(np.polyfit(at[good], value[good], 7))
        return fit

    fl, fr, fu, fo = curve(y, left), curve(y, right), curve(x, upper), curve(x, lower)

    def corner(side: np.poly1d, end: np.poly1d, px: float, py: float) -> tuple[float, float]:
        for _ in range(40):
            px, py = float(side(py)), float(end(px))
        return px, py

    tl, tr = corner(fl, fu, 0.05, 0.05), corner(fr, fu, 0.95, 0.05)
    bl, br = corner(fl, fo, 0.05, 0.95), corner(fr, fo, 0.95, 0.95)
    t = np.linspace(0, 1, 65)

    def between(a: tuple[float, float], b: tuple[float, float], upright: bool, line: np.poly1d) -> np.ndarray:
        if upright:
            ys = a[1] + (b[1] - a[1]) * t
            return np.stack([line(ys), ys], 1)
        xs = a[0] + (b[0] - a[0]) * t
        return np.stack([xs, line(xs)], 1)

    return [between(tl, bl, True, fl), between(tr, br, True, fr),
            between(tl, tr, False, fu), between(bl, br, False, fo)]


def flatten(photo: Pixels, edges: list[np.ndarray], w: int, h: int, inset: tuple[float, float]) -> Pixels:
    """The carpet as a rectangle. inset: how much of its width and length is left away at every side."""
    left, right, upper, lower = edges
    s = np.linspace(inset[0], 1 - inset[0], w)
    t = np.linspace(inset[1], 1 - inset[1], h)
    at = np.linspace(0, 1, 65)

    def on(line: np.ndarray, u: np.ndarray) -> np.ndarray:
        return np.stack([np.interp(u, at, line[:, k]) for k in (0, 1)], 1)

    lt, rt, us, ls = on(left, t)[:, None], on(right, t)[:, None], on(upper, s)[None], on(lower, s)[None]
    s2, t2 = s[None, :, None], t[:, None, None]
    corners = (1 - t2) * ((1 - s2) * upper[0] + s2 * upper[-1]) + t2 * ((1 - s2) * lower[0] + s2 * lower[-1])
    net = (1 - s2) * lt + s2 * rt + (1 - t2) * us + t2 * ls - corners
    return sample(photo, net[..., 0] * photo.shape[1], net[..., 1] * photo.shape[0])


FRINGE = "hali-sacak"
STRIP = 0.088    # metres that the picture of the fringe covers, from the pile to the last thread


def fringe_drawing(seed: int = 4) -> str:
    """One metre of carpet end, a pixel for a millimetre: a band of flat weave, then the warp threads in knots."""
    rng = np.random.default_rng(seed)
    out = [rect(0, 0, 1024, 15, "#d5cab0"), rect(0, 3.5, 1024, 2.2, "#8d3328"), rect(0, 8.5, 1024, 1.8, "#2f4560")]
    out += [rect(0, y, 1024, 0.7, "#6e5a36", more='opacity="0.4"') for y in range(1, 15, 2)]
    tones = ("#e9e2d1", "#dcd2ba", "#cbbfa3", "#f1ebdd", "#b8ab8d")
    step = 1024 / 118
    for i in range(118):
        x = (i + 0.5) * step + float(rng.uniform(-0.9, 0.9))
        lean, long = float(rng.normal(0, 4.5)), float(rng.uniform(74, 86))
        for k in range(8):
            side = (k - 3.5) * float(rng.uniform(0.55, 1.15))
            end = float(long - rng.uniform(0, 9))
            bow = float(rng.normal(0, 2.4))
            color = "#968868" if k in (0, 7) else tones[int(rng.integers(5))]
            out.append(f'<path d="M{x + side * 0.35:.1f} 14 L{x + side * 0.2:.1f} 21 C{x + side * 0.7 + bow:.1f} 36 '
                       f'{x + side + lean * 0.4 - bow:.1f} 54 {x + side * 1.25 + lean:.1f} {end:.1f}" fill="none" '
                       f'stroke="{color}" stroke-width="{float(rng.uniform(1.2, 1.9)):.1f}"/>')
        out.append(f'<ellipse cx="{x:.1f}" cy="21.5" rx="2.9" ry="3.6" fill="#e4dcc8" stroke="#8f8161" '
                   'stroke-width="0.8"/>')
    return "".join(out)


def carpet(m: Model, motif: str, seed: int, warp: str, cord: str) -> None:
    """Pile with an edge that is never quite straight, overcast long sides and fringed ends."""
    rng = np.random.default_rng(seed)
    w, long = m.w - 0.03, m.d - 2 * STRIP + 0.004
    nx, nz = (4, 6) if far() else (13, 19)
    edge = np.array([0.0, 0.004, 0.014])

    def cuts(size: float, n: int) -> np.ndarray:
        if far():
            return np.linspace(0, size, n)
        return np.concatenate([edge, np.linspace(0.06, size - 0.06, n), size - edge[::-1]])

    x, z = cuts(w, nx), cuts(long, nz)
    gx, gz = np.meshgrid(x, z)
    wave = [np.interp(np.linspace(0, 1, 60), np.linspace(0, 1, 9), rng.uniform(-1, 1, 9)) for _ in range(4)]
    soft = [np.convolve(np.pad(q, 4, mode="edge"), np.ones(9) / 9, "valid") for q in wave]
    sx, sz = gx / w, gz / long
    side = [np.interp(p.ravel(), np.linspace(0, 1, 60), q).reshape(p.shape)
            for p, q in zip((sz, sz, sx, sx), soft, strict=True)]
    dx = 0.012 * (side[0] * (1 - sx) ** 3 + side[1] * sx ** 3)
    dz = 0.01 * (side[2] * (1 - sz) ** 3 + side[3] * sz ** 3)
    rim = np.minimum(np.minimum(gx, w - gx), np.minimum(gz, long - gz))
    tall = np.interp(rim, [0, 0.004, 0.014, 0.05], [0.0008, 0.0058, 0.0075, 0.008])
    bumps = np.abs(side[0] * np.exp(-sx * 9) + side[1] * np.exp(-(1 - sx) * 9)
                   + side[2] * np.exp(-sz * 14) + side[3] * np.exp(-(1 - sz) * 14))
    # rows go away from the viewer
    grid = np.stack([gx - w / 2 + dx, tall + 0.004 * bumps * (rim > 0.002), long / 2 - gz + dz], 2)
    picture = np.stack([sx, sz], 2)
    if far():
        m.add(sheet(grid, uv=picture), f"t:{motif}.webp;r=0.95")
    else:
        pile = sheet(grid, uv=np.stack([gx, gz], 2))
        pile.uv1 = [[(float(sx.flat[i]), float(sz.flat[i])) for i in ids] for ids in pile.f]
        m.add(pile, f"m:fabric.carpet;motif={motif}.webp", wander=False)
        for column in (0, -1):  # wool wound around the outermost warp threads
            path = grid[:, column] * [1, 0, 1] + [0, 0.0042, 0]
            m.add(tube(path, 0.0045, 6), PLAIN, cord)

    for end in (-1, 1):
        n = 3 if far() else 17
        row = grid[0 if end > 0 else -1]
        px = np.linspace(-w / 2, w / 2, n)
        pz = np.interp(px, row[:, 0], row[:, 2]) - end * 0.003
        drop = np.array([1.0, 0.0]) if far() else np.array([1.0, 0.62, 0.2, 0.0])
        lift = np.array([0.0, 0.0032]) if far() else np.array([0.0018, 0.0024, 0.0034, 0.004])
        g = np.array([[(a, y + (float(rng.uniform(0, 0.0022)) if 0 < t else 0), b + end * STRIP * t)
                       for a, b in zip(px, pz, strict=True)]
                      for t, y in zip(drop, lift, strict=True)])
        along = np.abs((px + w / 2 + 1) % 2 - 1)  # the picture runs forth and back
        uv = np.stack(np.broadcast_arrays(along[None], 1 - drop[:, None]), 2)
        strip = sheet(g, uv=uv) if end > 0 else sheet(g[:, ::-1], uv=uv[:, ::-1])
        m.add(strip, f"t:{FRINGE}.webp;r=0.95;a=0.42", warp)


@model("ek-hali", (2.0, 3.0, 0.02), "floor", shadow=0, reach=0.05)
def large_carpet(m: Model) -> None:
    """Star Uşak carpet, 16th or 17th century, red ground with blue stars."""
    if not far():
        photo = load_photo(source("hali", "star-usak.jpg"))
        save_picture("hali-usak", flatten(photo, trace(photo, (0.55, 0.11)), 696, 1024, (0.01, 0.013)) ** 0.9,
                     quality=76)
        save_drawing(FRINGE, 1024, 88, fringe_drawing(), quality=80)
    carpet(m, "hali-usak", 3, "#f1e8d2", "#4a2320")


@model("ek-hali-kucuk", (1.4, 2.0, 0.02), "floor", shadow=0, reach=0.05)
def small_carpet(m: Model) -> None:
    """Village carpet from the Konya region, 18th century, with a star-shaped medallion."""
    if not far():
        photo = load_photo(source("hali", "konya.jpg"))
        save_picture("hali-konya", flatten(photo, trace(photo, (0.86, 0.12)), 740, 1024, (0.013, 0.018)), quality=76)
    carpet(m, "hali-konya", 5, "#fbf5e8", "#5b2a20")
