"""What stands on a desk: screen, keyboard, mouse, laptop, telephone, tea and coffee, pens, books."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import numpy as np
from joinery import BRASS, CLEAR, PLAIN, STEEL
from kit import Model, Piece, board, edge, far, join, lathe, loft, panel, round_rect, sheet, slab, spline, tube
from paper import page_block, page_lines
from pictures import rect, save_drawing, text
from registry import model

GRAPHITE = "#1b1c1f"
ALUMINIUM = "c:#b7babf;r=0.36;m=1"
GLAZE = "c:#ffffff;r=0.14"  # porcelain, tea: colour in the vertices


def from_above(p: Piece, w: float, d: float) -> Piece:
    """Lays a picture of w x d metres on the part like a sheet; its upper edge lies at -z."""
    p.uv = [[(p.v[i][0] / w + 0.5, 0.5 - p.v[i][2] / d) for i in ids] for ids in p.f]
    return p


# ---------------------------------------------------------------- screens

def screen(shapes: Sequence[str], words: Sequence[str]) -> str:
    """Picture of a screen: sharp areas, smeared words. They keep the look of writing, but nobody can read them."""
    return ('<defs><filter id="a"><feGaussianBlur stdDeviation="0.5"/></filter>'
            '<filter id="b" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="2.8 1.6"/>'
            f'</filter></defs><g filter="url(#a)">{"".join(shapes)}</g><g filter="url(#b)">{"".join(words)}</g>')


def window_buttons(w: int, colors: Sequence[str]) -> list[str]:
    """Three round buttons in the upper right corner of a picture that is w wide."""
    return [f'<circle cx="{w - 24 - 26 * i}" cy="20" r="7" fill="{c}"/>' for i, c in enumerate(colors)]


def office_screen(w: int, h: int) -> str:
    """Somebody at work on a letter: folders on the left, the page in the middle, a chart and a table beside it."""
    ink, soft, line = "#1b2431", "#5d6878", "#d5dae1"
    out = [rect(0, 0, w, h, "#dfe4ea"), rect(0, 0, w, 40, "#17324d"), rect(0, 40, 168, h - 40, "#21415f"),
           *window_buttons(w, ("#d9604c", "#e0b04c", "#6fae72")), rect(300, 10, 330, 21, "#2c4a68", 10),
           rect(0, 97, 168, 36, "#35638c"), rect(0, 97, 4, 36, "#7fc0ee")]  # the open folder
    say = [text(20, 27, "distRA  ·  Belgeler", 17, "#ffffff", weight=600)]
    folders = (("Gelen evrak", "#7fb4dd"), ("Giden evrak", "#ffffff"), ("Taslaklar", "#c9a76a"),
               ("Görevler", "#7dc09a"), ("Takvim", "#d58a7d"), ("Arşiv", "#a99ad0"), ("Kişiler", "#7fb4dd"))
    for i, (name, color) in enumerate(folders):
        out.append(rect(20, 66 + i * 42, 15, 15, color, 4))
        say.append(text(46, 79 + i * 42, name, 14.5, "#f0f5fa", weight=500))
        if i in (0, 3):
            out.append(rect(132, 66 + i * 42, 24, 15, "#d9604c", 7.5))
    # Tools above the page.
    out += [rect(168, 40, w - 168, 38, "#f4f6f9"), rect(168, 77, w - 168, 1, line)]
    for i in range(17):
        x = 186 + i * 25 + 12 * (i // 4)
        color = ("#8a96a6", "#8a96a6", "#4d8fc4", "#8a96a6", "#c98a3b")[i % 5]
        out.append(rect(x + 5, 48, 1.2, 21, line) if i % 4 == 3 else rect(x, 51, 15, 15, color, 3))
    out += [rect(200, 98 + d, 414, h, "#aeb6c1", 2, 'opacity="0.25"') for d in (3, 6)]
    out.append(rect(196, 96, 420, h, "#ffffff", 2))
    say.append(text(406, 138, "AYLIK FAALİYET RAPORU", 18, ink, "Caladea", "middle", 700))
    say.append(text(406, 160, "Bilgi İşlem Dairesi  ·  Mayıs", 12.5, soft, "Caladea", "middle"))
    lines = ("Bu ay içinde yürütülen çalışmaların özeti aşağıda sunulmuştur.",
             "Arşiv düzenleme işi planlanan tarihte tamamlanmış, yeni",
             "dolaplar ikinci kata yerleştirilmiştir. Gelen evrakın tamamı",
             "kayda alınmış ve ilgili masalara iletilmiştir.", "",
             "1. Kütüphane kataloğu yenilendi ve salonlar açıldı.",
             "2. Toplantı odasının düzeni değiştirildi.",
             "3. Bahçe yolunun ve köprünün bakımı yapıldı.", "",
             "Önümüzdeki ay için öngörülen işler ekteki çizelgede yer",
             "almaktadır. Bilgilerinize sunulur.")
    say += [text(226, 194 + i * 23, words, 13.5, ink, "Caladea", weight=600) for i, words in enumerate(lines)]
    say.append(text(545, 496, "Birim Sorumlusu", 13.5, ink, "Caladea", "middle", 600))
    out.append('<path d="M505 478 q12 -26 20 -6 t18 -8 t20 4 t24 -8" fill="none" stroke="#24407a" stroke-width="2"/>')
    # Chart and table.
    x0, wide = 640, w - 660
    out += [rect(x0, 98, wide, 200, "#ffffff", 5), rect(x0, 312, wide, 206, "#ffffff", 5)]
    say.append(text(x0 + 16, 124, "İş yükü", 15, ink, weight=700))
    out += [rect(x0 + 16, 278 - 33 * i, wide - 32, 1, "#e6eaef") for i in range(5)]
    for i, v in enumerate((62, 88, 74, 120, 104, 138, 126, 136)):
        x = x0 + 28 + i * 40
        out.append(rect(x, 278 - v, 14, v, "#2f7f8c", 2) + rect(x + 16, 278 - v * 0.7, 14, v * 0.7, "#d98f45", 2))
    out.append(rect(x0, 312, wide, 28, "#dfe8ef", 5))
    for c, (dx, name) in enumerate(((14, "Birim"), (150, "Gelen"), (222, "Giden"), (294, "Kalan"))):
        say.append(text(x0 + dx, 331, name, 13.5, ink, weight=700))
        for r, unit in enumerate(("Yazı İşleri", "Muhasebe", "Kütüphane", "Bahçe", "Personel", "Arşiv")):
            words = unit if c == 0 else str((r * 37 + c * 53) % 90 + 12)
            say.append(text(x0 + dx, 361 + r * 28, words, 13.5, ink, weight=500))
    out += [rect(x0, 370 + r * 28, wide, 1, line) for r in range(5)]
    out.append(rect(0, h - 30, w, 30, "#101d2b"))
    out += [rect(20 + i * 34, h - 24, 18, 18, c, 4)
            for i, c in enumerate(("#4d8fc4", "#d98f45", "#6fae72", "#c9ced6", "#b8606a"))]
    return screen(out, [*say, text(w - 24, h - 10, "14:32", 14, "#ffffff", anchor="end", weight=500)])


def calendar_screen(w: int, h: int) -> str:
    """The week of somebody with many meetings."""
    ink, line = "#1b2431", "#dde2e8"
    out = [rect(0, 0, w, h, "#ffffff"), rect(0, 0, w, 40, "#0f5a50"), rect(0, 40, 176, h, "#f1f4f3")]
    say = [text(18, 27, "Takvim", 18, "#ffffff", weight=600),
           text(200, 27, "Mayıs, 3. hafta", 16, "#ffffff", weight=500)]
    out += window_buttons(w, ("#d9604c", "#e0b04c", "#8fd0a4"))
    # The month in the corner and the calendars below it.
    for i in range(35):
        x, y = 18 + (i % 7) * 21, 66 + (i // 7) * 21
        if i // 7 == 2:
            out.append(rect(x - 3, y - 3, 21, 21, "#cfe6df"))
        out.append(rect(x + 3, y + 3, 9, 9, "#0f5a50" if i == 16 else "#a5b1ae", 2))
    kinds = (("#2f7f8c", "Toplantılar"), ("#d98f45", "Ziyaretler"), ("#7a6fb8", "Eğitim"),
             ("#b8606a", "Teslim günleri"))
    for i, (color, name) in enumerate(kinds):
        out.append(rect(18, 200 + i * 30, 14, 14, color, 3))
        say.append(text(42, 212 + i * 30, name, 14, ink, weight=500))
    x0, y0, dx, dy = 226.0, 76.0, (w - 226) / 5, (h - 76) / 9
    out += [rect(x0, y0 + i * dy, w, 1, line) for i in range(10)]
    out += [rect(x0 + i * dx, 40, 1, h, line) for i in range(5)]
    out.append(rect(x0 + 2 * dx, 40, dx, h, "#e3f1ec", 0, 'opacity="0.7"'))
    for i, day in enumerate(("Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma")):
        color, weight = ("#0f5a50", 700) if i == 2 else (ink, 500)
        say.append(text(x0 + (i + 0.5) * dx, 63, day, 14, color, anchor="middle", weight=weight))
    say += [text(218, y0 + i * dy + 5, f"{9 + i:02d}", 12, "#7a8794", anchor="end", weight=500) for i in range(1, 9)]
    events = (  # column, first hour, length, kind, words
        (0, 0.5, 1, 0, "Birim toplantısı"), (0, 3, 1.5, 1, "Belediye ziyareti"), (0, 6, 1, 0, "Arşiv"),
        (1, 1, 2, 2, "Yeni düzen eğitimi"), (1, 5, 1, 0, "Bahçe"),
        (2, 0, 1, 0, "Haftalık görüşme"), (2, 2, 1.5, 3, "Rapor teslimi"), (2, 5, 2, 2, "Kütüphane"),
        (3, 1.5, 1, 1, "Konuklar"), (3, 4, 2, 0, "Bütçe"),
        (4, 0.5, 2, 0, "Değerlendirme"), (4, 5.5, 1.5, 1, "Köprü gezisi"))
    for column, at, long, kind, words in events:
        left, top, color = x0 + column * dx + 4, y0 + at * dy + 2, kinds[kind][0]
        out += [rect(left, top, dx - 9, long * dy - 4, color, 5, 'opacity="0.88"'),
                rect(left, top, 4, long * dy - 4, color, 2)]
        say.append(text(left + 10, top + 18, words, 12.5, "#ffffff", weight=600))
    out.append(rect(x0 + 2 * dx, y0 + 4.4 * dy, dx, 2, "#d9604c")
               + f'<circle cx="{x0 + 2 * dx}" cy="{y0 + 4.4 * dy + 1}" r="5" fill="#d9604c"/>')
    return screen(out, say)


GLOW = "e=0.62;r=0.16"


@model("ek-monitor", (0.56, 0.2, 0.48), "table")
def monitor(m: Model) -> None:
    """24 inch display on an aluminium stand; the picture looks toward +z."""
    w, h, y = 0.541, 0.324, 0.314
    lean = -4

    def tilt(p: Piece) -> Piece:
        return p.rx(lean).at(0, y, 0.03)

    if not far():
        save_drawing("ekran", 1024, 576, office_screen(1024, 576), quality=74)
    m.add(tilt(slab(round_rect(w, h, 0.006, 4), [*edge(0.0012, 0.009, 1)], bottom=True).rx(90)), PLAIN, GRAPHITE)
    m.add(tilt(panel(0.529, 0.2976).at(0, 0.0065, 0.0004)), f"t:ekran.webp;{GLOW}", name="ekran")
    # Behind it the housing of the electronics with its ventilation slots.
    rounded = [(0.012, 0), (0.004, 0.005), (0, 0.014), (0, 0.02)]
    hump = slab(round_rect(w - 0.1, h - 0.1, 0.02, 4), rounded, bottom=False)
    m.add(tilt(hump.rx(-90).at(0, -0.01, -0.029)), PLAIN, "#232428")
    if not far():
        for i in range(14):
            slot = board((0.012, 0.0022, 0.0006), 0, "x", skip="+z")
            m.add(tilt(slot.at((i - 6.5) * 0.02, 0.078, -0.0291)), PLAIN, "#08080a")
        badge = slab(round_rect(0.03, 0.03, 0.004, 3), [(0, 0), (0.0004, 0.0008)], bottom=False)
        m.add(tilt(badge.rx(-90).at(0, 0.035, -0.0294)), ALUMINIUM)
    m.add(board((0.07, 0.07, 0.022), 0.003, "y").at(0, y - 0.012, -0.012), PLAIN, GRAPHITE)
    neck = np.array([(0, 0.004, -0.05), (0, 0.1, -0.044), (0, 0.22, -0.034), (0, y, -0.026)])
    section = [(0.032, -0.006), (0.034, 0), (0.032, 0.006), (-0.032, 0.006), (-0.034, 0), (-0.032, -0.006)]
    m.add(tube(neck, 1, section=section, up=(0, 0, 1)), ALUMINIUM)
    # Lying flat it mirrors the bright ceiling: in the colour of the neck it would look like white cardboard.
    m.add(slab(round_rect(0.236, 0.18, 0.012, 4), edge(0.002, 0.007, 1), bottom=False).at(0, 0.007, -0.008),
          ALUMINIUM, "#c8cacd")
    if not far():
        cable = spline([(0.0, y - 0.05, -0.022), (0.012, 0.18, -0.075), (0.02, 0.06, -0.082), (0.05, 0.004, -0.094),
                        (0.1, 0.0035, -0.098)], 14)
        m.add(tube(cable, 0.0028, 6), PLAIN, "#111214")


# ---------------------------------------------------------------- keyboards

@dataclass
class Key:
    """One key: middle, size (both in key units) and what is printed on it."""

    x: float
    z: float
    w: float
    d: float = 1
    label: str = ""


ROWS: list[list[str | tuple[str, float] | float]] = [
    ["Esc", 1.0, "F1", "F2", "F3", "F4", 0.5, "F5", "F6", "F7", "F8", 0.5, "F9", "F10", "F11", "F12",
     0.25, "Yaz", "Kay", "Dur"],
    [*"\"1234567890*-", ("←", 2), 0.25, "Ek", "Baş", "PgUp", 0.25, "Num", "/", "*", "-"],
    [("Sek", 1.5), *"QWERTYUIOPĞÜ", (",", 1.5), 0.25, "Sil", "Son", "PgDn", 0.25, "7", "8", "9", "+"],
    [("Büyük", 1.75), *"ASDFGHJKLŞİ", ("Giriş", 2.25), 3.5, "4", "5", "6", " "],
    [("⇧", 1.25), "<", *"ZXCVBNMÖÇ.", ("⇧", 2.75), 1.25, "↑", 1.25, "1", "2", "3", "⏎"],
    [("Ctrl", 1.25), ("Fn", 1.25), ("Alt", 1.25), (" ", 6.25), ("AltGr", 1.25), ("Fn", 1.25), ("≡", 1.25),
     ("Ctrl", 1.25), 0.25, "←", "↓", "→", 0.25, ("0", 2), ",", " "],
]


def layout(columns: float, rows: Sequence[Sequence[str | tuple[str, float] | float]] = ROWS,
           top: float = 0.25) -> list[Key]:
    """Turkish Q layout. columns: how many key units of the rows are used (15 = without the number block)."""
    out = []
    for r, row in enumerate(rows):
        x = 0.0
        z = r + (top if r else 0) + 0.5
        for item in row:
            if isinstance(item, float):
                x += item
                continue
            label, w = item if isinstance(item, tuple) else (item, 1)
            if x + w <= columns + 1e-6:
                out.append(Key(x + w / 2, z, w, 1, label))
            x += w
    return out


def keys_drawing(keys: Sequence[Key], unit: float, x0: float, z0: float, cap: str, side: str, ink: str) -> str:
    """The keys from above in pixels; unit: pixels per key."""
    out = []
    for k in keys:
        x, z, w, d = x0 + (k.x - k.w / 2) * unit, z0 + (k.z - 0.5) * unit, k.w * unit, k.d * unit
        out.append(rect(x + unit * 0.02, z + unit * 0.02, w - unit * 0.04, d - unit * 0.04, side, unit * 0.1))
        out.append(rect(x + unit * 0.12, z + unit * 0.09, w - unit * 0.24, d - unit * 0.26, cap, unit * 0.08))
        size = unit * (0.4 if len(k.label) == 1 else 0.24)
        high = z + unit * (0.5 if len(k.label) == 1 else 0.38)
        out.append(text(x + unit * 0.2, high, k.label, size, ink, weight=500))
    return "".join(out)


def key_caps(keys: Sequence[Key], unit: float, x0: float, z0: float, tall: float) -> Piece:
    """Key caps as low pyramids without a point; unit in metres, (x0, z0) is the corner of the key field."""
    v: list[tuple[float, float, float]] = []
    f: list[tuple[int, ...]] = []
    for k in keys:
        cx, cz = x0 + k.x * unit, z0 + k.z * unit
        a, b = k.w * unit / 2 - 0.0007, k.d * unit / 2 - 0.0007
        ta, tb = a - 0.0014, b - 0.0014
        n = len(v)
        v += [(cx + sx * a, 0, cz + sz * b) for sx, sz in ((-1, -1), (-1, 1), (1, 1), (1, -1))]
        v += [(cx + sx * ta, tall, cz + sz * tb - 0.0004) for sx, sz in ((-1, -1), (-1, 1), (1, 1), (1, -1))]
        f.append((n + 4, n + 5, n + 6, n + 7))
        f += [(n + i, n + (i + 1) % 4, n + 4 + (i + 1) % 4, n + 4 + i) for i in range(4)]
    return Piece(v, f, [[(0, 0)] * 4 for _ in f])


@model("ek-klavye", (0.45, 0.14, 0.03), "table", shadow=64, reach=0.1)
def keyboard(m: Model) -> None:
    """Flat keyboard with Turkish Q layout; the person sits on the +z side."""
    w, d, unit = 0.442, 0.134, 0.019
    keys = layout(22.5)
    x0, z0 = -22.5 * unit / 2, -6.25 * unit / 2
    if not far():
        px = 1024 / w
        caps = keys_drawing(keys, unit * px, (x0 + w / 2) * px, (z0 + d / 2) * px, "#3a3b40", "#232428", "#d9dce2")
        save_drawing("klavye", 1024, round(1024 * d / w), rect(0, 0, 1024, 1024, "#2a2b2f") + caps, quality=80)
    slot = "t:klavye.webp;r=0.55"
    body = [(0.0012, 0), (0, 0.0012), (0, 0.006), (0.002, 0.008)]
    parts = [slab(round_rect(w, d, 0.008, 4), body, bottom=False).at(0, 0.008, 0)]
    if not far():
        parts.append(key_caps(keys, unit, x0, z0, 0.0055).at(0, 0.008, 0))
    for p in parts:
        from_above(p, w, d).rx(3.2).at(0, 0.0038, 0)
        m.add(p, slot)
    if not far():
        m.add(board((w - 0.06, 0.008, 0.012), 0.001, "x").at(0, 0.0045, -d / 2 + 0.014), PLAIN, "#151518")


# ---------------------------------------------------------------- mouse

@model("ek-fare", (0.07, 0.12, 0.045), "table", shadow=48, reach=0.1)
def mouse(m: Model) -> None:
    """Mouse with a wheel; the hand comes from +z."""
    length = 0.108
    # Along the mouse from its nose: place, half width and height in millimetres.
    shape = np.array([(0, 17, 7.5), (1.3, 22.5, 11.8), (4.3, 26.2, 15.8), (10.8, 28.8, 20.5), (21.6, 29.8, 26),
                      (36.7, 29.6, 32.5), (54, 30.2, 36.5), (69, 31.2, 36.8), (83, 31, 33.4), (94, 28.4, 27.4),
                      (101.5, 23.4, 20), (106, 16.6, 12.6), (108, 9, 6)]) / 1000
    if far():
        shape = shape[[0, 1, 3, 5, 7, 9, 10, 12]]
    angles = np.linspace(0, math.pi, 9 if far() else 15)
    # Full sides under a round back: the section is a circle pushed toward a square.
    around = [(math.copysign(abs(math.cos(a)) ** 0.72, math.cos(a)), math.sin(a) ** 0.86) for a in angles]
    rings = [np.array([(x * half, 0.0012 + y * tall, z - length / 2) for x, y in around]) for z, half, tall in shape]
    m.add(loft(rings), "c:#ffffff;r=0.42", GRAPHITE)
    groove = "#050506"
    y, z = 0.0272, 0.0216 - length / 2  # on the slope between the buttons
    slit = slab(round_rect(0.0075, 0.021, 0.0037, 4), [(0, 0), (0, 0.002)], bottom=False)
    m.add(slit.rx(-25).at(0, y + 0.0004, z), PLAIN, groove)
    tyre = [(0, -0.0026), (0.0088, -0.0026), (0.0095, -0.0014), (0.0095, 0.0014), (0.0088, 0.0026), (0, 0.0026)]
    m.add(lathe(tyre, 20).rz(90).at(0, y - 0.0058, z), PLAIN, "#55585e")
    if far():
        return

    def seam(path: np.ndarray, up: tuple[float, float, float]) -> None:
        m.add(tube(path, 1, section=[(0.00045, 0), (0, 0.0002), (-0.00045, 0), (0, -0.0004)], up=up), PLAIN, groove)

    middle = [ring[len(angles) // 2] for ring in rings]
    seam(np.array(middle[1:7]) + [0, 0.0002, 0], (0, 1, 0))
    bow = np.sin(np.linspace(0, math.pi, len(angles) - 2))[:, None] * [0, 0, 0.004]
    seam(rings[6][1:-1] + [0, 0.0002, 0] + bow, (0, 0, 1))  # where the buttons end
    cable = spline([(0, 0.006, -length / 2 + 0.002), (0.002, 0.0035, -0.057), (0.004, 0.002, -0.0595)], 5)
    m.add(tube(cable, 0.0017, 6), PLAIN, "#111214")


# ---------------------------------------------------------------- laptop

@model("ek-laptop", (0.33, 0.29, 0.24), "table")
def laptop(m: Model) -> None:
    """Open notebook computer; the person sits on the +z side."""
    w, d, unit = 0.322, 0.224, 0.0186
    keys = layout(15, [["Esc", *[f"F{i}" for i in range(1, 13)], "Yaz", "Sil"], *ROWS[1:]], 0)
    x0, z0 = -7.5 * unit, -0.092
    z_mid = 0.03
    if not far():
        px = 896 / w
        left, top, rim = (x0 + w / 2) * px, (z0 + d / 2) * px, 0.003 * px
        body = [rect(0, 0, 896, 896, "#b3b6bb"),
                rect(left - rim, top - rim, 15 * unit * px + 2 * rim, 6 * unit * px + 2 * rim, "#6d7076", 6),
                rect((w / 2 - 0.056) * px, (d / 2 + 0.031) * px, 0.112 * px, 0.068 * px, "#a5a8ad", 8,
                     'stroke="#8b8e94" stroke-width="1.6"'),
                keys_drawing(keys, unit * px, left, top, "#26272b", "#1b1c1f", "#d9dce2")]
        save_drawing("dizustu", 896, round(896 * d / w), "".join(body), quality=80)
        save_drawing("ekran-takvim", 832, 520, calendar_screen(832, 520), quality=74)
    base = slab(round_rect(w, d, 0.012, 5), [(0.0008, 0), (0, 0.001), (0, 0.007), (0.006, 0.014)], bottom=False)
    m.add(from_above(base, w, d).at(0, 0.0155, z_mid), "t:dizustu.webp;r=0.4;m=0.35")
    if not far():
        m.add(from_above(key_caps(keys, unit, x0, z0, 0.0013), w, d).at(0, 0.0155, z_mid),
              "t:dizustu.webp;r=0.4;m=0.35")
        for sx in (-1, 1):
            for z in (-0.08, 0.13):
                m.add(lathe([(0.006, 0), (0.007, 0.0022)], 10).at(sx * 0.13, 0, z), PLAIN, "#111214")
    # The lid turns around the hinge at the back edge.
    lid = 0.216

    def open_up(p: Piece) -> Piece:
        return p.at(0, lid / 2, 0).rx(-19).at(0, 0.0145, z_mid - d / 2 + 0.004)

    back = slab(round_rect(w, lid, 0.012, 5), [(0.0006, 0), (0, 0.0008), (0, 0.004), (0.003, 0.0062)])
    m.add(open_up(back.rx(90)), ALUMINIUM)
    front = slab(round_rect(w - 0.004, lid - 0.004, 0.0105, 5), [(0, 0), (0, 0.0002)], bottom=False)
    m.add(open_up(front.rx(90).at(0, 0, 0.0003)), PLAIN, "#0c0c0e")
    m.add(open_up(panel(0.306, 0.1912).at(0, 0.004, 0.0006)), f"t:ekran-takvim.webp;{GLOW}", name="ekran")
    m.add(lathe([(0.0048, -0.12), (0.0048, 0.12)], 10).rz(90).at(0, 0.0135, z_mid - d / 2 + 0.002), PLAIN, "#2a2b2f")


# ---------------------------------------------------------------- telephone

@model("ek-telefon", (0.22, 0.22, 0.11), "table", reach=0.2)
def telephone(m: Model) -> None:
    """Desk telephone: handset on the left, display and keys on the right, coiled cord."""
    w, d = 0.196, 0.19
    slot = "t:telefon.webp;r=0.34"
    side = [(-d / 2, 0.0), (d / 2, 0.0), (d / 2, 0.012), (d / 2 - 0.0015, 0.0165), (d / 2 - 0.006, 0.0195),
            (-d / 2 + 0.03, 0.0605), (-d / 2 + 0.022, 0.062), (-d / 2 + 0.008, 0.0605), (-d / 2 + 0.002, 0.056),
            (-d / 2, 0.048)]
    # Across the body: place, how much shorter and lower the outline is there.
    ribs = [(0, 0.0035, 0.0025), (0.001, 0.0008, 0.0006), (0.0035, 0, 0),
            (w - 0.0035, 0, 0), (w - 0.001, 0.0008, 0.0006), (w, 0.0035, 0.0025)]
    if far():
        ribs = [(0, 0, 0), (w, 0, 0)]
    rings = [np.array([(x - w / 2, y - low * (y > 0.001), z * (1 - short)) for z, y in side[::-1]])
             for x, short, low in ribs]
    m.add(from_above(loft(rings), w, d), slot, crease=30)
    slope = math.degrees(math.atan2(0.041, d - 0.036))

    def on_face(p: Piece, x: float, z: float) -> Piece:
        return p.rx(slope).at(x, 0.0195 + (d / 2 - 0.006 - z) * 0.041 / (d - 0.036), z)

    if not far():
        save_drawing("telefon", 640, 620, phone_face(w, d), quality=80)
        blocks = [(x, z, 0.003, slab(round_rect(a, b, 0.0028, 3), edge(0.001, 0.004, 1), bottom=False))
                  for x, z, a, b in phone_keys()]
        display = slab(round_rect(0.084, 0.042, 0.004, 3), edge(0.0012, 0.004, 1), bottom=False)
        for x, z, lift, p in [*blocks, (0.042, -0.043, 0.0022, display)]:
            m.add(from_above(on_face(p.at(0, lift, 0), x, z), w, d), slot, crease=30)
    # Handset: a slim bridge between two cups.
    path = spline([(0, 0.004, -0.092), (0, 0.0175, -0.083), (0, 0.027, -0.058), (0, 0.0305, -0.02), (0, 0.0305, 0.02),
                   (0, 0.027, 0.058), (0, 0.0175, 0.083), (0, 0.004, 0.092)], 17)
    t = np.linspace(-1, 1, len(path))
    # Flat below, round above; the section grows into the cups.
    bow = [(math.cos(a), 0.62 * math.sin(a) ** 0.8) for a in np.linspace(0, math.pi, 5 if far() else 9)]
    bow += [(-0.93, -0.36), (-0.6, -0.48), (0.6, -0.48), (0.93, -0.36)]
    handset = tube(path, 0.0175 + 0.0055 * np.abs(t) ** 5, section=bow, up=(0, 1, 0))
    m.add(handset.rx(slope * 0.95).at(-0.0605, 0.0575, -0.002), "c:#ffffff;r=0.42", GRAPHITE)
    if far():
        return
    for z in (-0.071, 0.071):  # the cups that lie in the hollows of the body
        cup = lathe([(0.0205, -0.012), (0.0215, -0.004), (0.02, 0.012)], 18)
        m.add(cup.rx(slope * 0.95).at(-0.0605, 0.053 - z * 0.267, z * 0.965), "c:#ffffff;r=0.42", GRAPHITE)
    turns, r = 26, 0.0036
    s = np.linspace(0, 1, turns * 8)
    middle = spline([(-0.0605, 0.022, 0.093), (-0.07, 0.0052, 0.1), (-0.09, 0.005, 0.099), (-0.1035, 0.005, 0.085),
                     (-0.1045, 0.005, 0.03), (-0.1035, 0.005, -0.03), (-0.1, 0.0065, -0.062)], len(s))
    along = np.gradient(middle, axis=0)
    along /= np.linalg.norm(along, axis=1)[:, None]
    out = np.cross(along, [0, 1, 0])
    out /= np.linalg.norm(out, axis=1)[:, None]
    ang = (s * turns * 2 * math.pi)[:, None]
    coil = middle + (np.cos(ang) * out + np.sin(ang) * np.cross(out, along)) * r
    m.add(tube(coil, 0.0011, 4, caps=False), PLAIN, "#1d1e21")


def phone_keys() -> list[tuple[float, float, float, float]]:
    """Middle (x, z) and size of the keys: twelve for dialling, then five beside them."""
    dial = [(0.012 + c * 0.0205, 0.0 + r * 0.0155, 0.0165, 0.0118) for r in range(4) for c in range(3)]
    return dial + [(0.082, 0.001 + r * 0.0145, 0.014, 0.0085) for r in range(5)]


def phone_face(w: float, d: float) -> str:
    """What is printed on the telephone, seen from above: 640 x 620 pixels."""
    k = 640 / w

    def at(x: float, z: float) -> tuple[float, float]:
        return (x + w / 2) * k, (z + d / 2) * 620 / d

    x, y = at(0.042, -0.043)
    out = [rect(0, 0, 640, 620, "#26272b"), rect(24, 22, 186, 574, "#1b1c1f", 40),
           rect(x - 145, y - 76, 290, 152, "#0c0d0f", 10), rect(x - 122, y - 52, 244, 104, "#9db3a5", 4)]
    say = [text(x - 108, y - 22, "Dahili 214", 21, "#1c2a24", weight=600),
           text(x + 108, y - 22, "14:32", 21, "#1c2a24", anchor="end", weight=600),
           text(x - 108, y + 12, "Yazı İşleri", 24, "#1c2a24", weight=600),
           text(x - 108, y + 42, "2 yeni ileti", 19, "#1c2a24", weight=500)]
    for i, (kx, kz, a, b) in enumerate(phone_keys()):
        x, y = at(kx, kz)
        tone = "#4a4d53" if i < 12 else ("#2f7d55" if i == 12 else "#7c8288")
        out.append(rect(x - a * k / 2 - 3, y - b * k / 2 - 3, a * k + 6, b * k + 6, tone))
        if i < 12:
            say.append(text(x, y + 9, "123456789*0#"[i], 27, "#eef1f4", anchor="middle", weight=600))
    return (f'{"".join(out)}<defs><filter id="a"><feGaussianBlur stdDeviation="0.7"/></filter></defs>'
            f'<g filter="url(#a)">{"".join(say)}</g>')


# ---------------------------------------------------------------- tea and coffee

METAL = "c:#ffffff;r=0.3;m=1"


def turned(points: Sequence[tuple[float, float]], seg: int, rows: int = 0) -> Piece:
    """Turned part from (radius, y) in millimetres; rows: that many rings on a smooth curve through the points."""
    p = np.array(points, dtype=float) / 1000
    if rows and not far():
        p = spline([(r, y, 0) for r, y in p], rows)[:, :2]
    return lathe([(max(0.0, float(r)), float(y)) for r, y in p], seg)


def tinted(p: Piece, color: Callable[[np.ndarray], np.ndarray]) -> Piece:
    """Paints the part by the distance of its points from the axis (in millimetres)."""
    p.col = color(np.hypot(p.v[:, 0], p.v[:, 2]) * 1000)
    return p


def blend(a: Sequence[float], b: Sequence[float], share: np.ndarray) -> np.ndarray:
    """One colour (linear RGB) per point: a where share is 0, b where it is 1."""
    s = np.clip(share, 0, 1)[:, None]
    return np.array(a) * (1 - s) + np.array(b) * s


def drink(rim: Sequence[tuple[float, float]], seg: int) -> Piece:
    """Surface of a drink. rim: where it climbs up the wall, from there inwards; the rest of it is level."""
    return join([turned(rim, seg), turned([rim[-1], (0, rim[-1][1])], seg)])


def teaspoon() -> Piece:
    """Teaspoon of 108 mm along z, the tip of the bowl at z = 0; its edge lies at y = 0."""
    #        along, half width, hollow (below 0: the handle is a little round on top), height
    rows = ((0, 0.9, 0.1, 0.0), (2, 4.6, 1.0, 0.0), (5, 7.4, 2.2, 0.0), (10, 9.7, 3.4, 0.0), (16, 10.2, 3.8, 0.0),
            (22, 8.8, 3.2, 0.0), (27, 6.0, 1.9, 0.1), (31, 3.5, 0.7, 0.4), (36, 2.2, -0.2, 1.4), (48, 1.8, -0.6, 2.6),
            (64, 2.0, -0.6, 2.2), (82, 3.0, -0.6, 0.6), (95, 4.0, -0.6, -0.9), (103, 4.0, -0.5, -1.8),
            (107, 2.8, -0.3, -2.3), (108, 1.2, 0.0, -2.4))
    across = np.linspace(-1, 1, 3 if far() else 7)
    grid = [[(half * a, lift - hollow * (1 - a * a), z) for a in across]
            for z, half, hollow, lift in (rows[1::2] if far() else rows)]
    return sheet(np.array(grid[::-1]) / 1000, 0 if far() else 0.0011)


def painted_tea(m: Model, foot: float, seg: int) -> None:
    """Light version of the glass and the tea: what one would see through the glass is painted on it."""
    m.add(turned([(19, 0), (21.6, 1.6), (23.9, 7)], seg).at(0, foot, 0), GLAZE, "#c9a88e")
    body = turned([(23.9, 7), (25.2, 17), (24, 27), (21, 37), (19.8, 45), (20.5, 53), (23.4, 65), (24.6, 71)], seg)
    # brighter where the glass is narrow
    body = tinted(body, lambda r: blend((0.4, 0.045, 0.008), (0.2, 0.014, 0.003), (r - 19.8) / 5))
    m.add(body.at(0, foot, 0), GLAZE)
    m.add(turned([(24.6, 71), (27.5, 84)], seg).at(0, foot, 0), "g:#dfe8e4;a=0.35")
    m.add(turned([(27.5, 83.7), (27.5, 84.9), (26.3, 84.9)], seg).at(0, foot, 0), GLAZE, "#cfd8d4")
    m.add(turned([(52.8, 14.7), (50.2, 13.8)], seg), GLAZE, "#a2231c")  # the line on the saucer


@model("ek-kupa", (0.13, 0.13, 0.1), "table", shadow=48, reach=0.12)
def tea_glass(m: Model) -> None:
    """Turkish tea: slim-waisted glass on a saucer with a red and a gilded line, spoon and two lumps of sugar."""
    seg = 40

    def painted(r: np.ndarray) -> np.ndarray:
        white = blend((0.9, 0.88, 0.83), (0.9, 0.7, 0.56), (40 - r) / 16)  # below the glass light comes through the tea
        return np.where(((r > 50.2) & (r < 52.8))[:, None], [0.36, 0.02, 0.02], white)

    saucer = [(0, 4), (18, 4), (21, 0), (24, 0), (25, 3), (44, 9), (57, 14), (58.4, 15.3), (57.4, 15.9), (53.0, 14.0),
              (52.7, 13.9), (50.3, 13.0), (50.0, 12.9), (45, 11), (36, 8.7), (28, 7), (26, 6), (24, 6.5), (0, 6.5)]
    m.add(tinted(turned(saucer, seg), painted), GLAZE)
    foot = 0.0066
    # From above it is dark where the glass is deep and amber along its wall.
    surface = tinted(drink([(24.2, 71), (22.6, 70.4), (19.5, 70.2)], seg),
                     lambda r: blend((0.1, 0.012, 0.002), (0.46, 0.1, 0.016), (r - 19) / 5.2))
    m.add(surface.at(0, foot, 0), GLAZE)
    if far():
        painted_tea(m, foot, seg)
    else:
        tea = [(0, 7), (18.5, 7.6), (22.6, 11), (24.4, 18), (23.2, 27), (20.2, 37), (19.0, 45), (19.8, 53), (22.6, 65),
               (24.2, 71)]
        m.add(turned(tea, seg, 11).at(0, foot, 0), "c:#5e1604;r=1;e=0.36;thin=#cf7320")
        outer = [(0, 0), (19, 0), (21.6, 1.6), (24.2, 8), (25.2, 17), (24.0, 27), (21.0, 37), (19.8, 45), (20.5, 53),
                 (23.4, 65), (26.1, 76), (27.5, 84)]
        m.add(turned(outer, seg, 17).at(0, foot, 0), CLEAR)
        rim = [(27.5, 84), (27.3, 84.8), (26.7, 84.9), (26.2, 84.2), (25.1, 77), (24.2, 71)]
        m.add(turned(rim, seg).at(0, foot, 0), CLEAR)
        m.add(turned([(58.8, 15.0), (58.8, 15.8), (57.6, 16.3), (56.4, 15.6)], seg), METAL, "#b48a45")
    m.add(teaspoon().at(0.0385, 0.0164, -0.034).ry(-5), METAL, "#b9bcc0")
    for angle, r, own in ((148, 0.0405, 12), (171, 0.041, -20)):  # lumps on the slope of the saucer
        lump = board((0.0135, 0.009, 0.0135), 0.0011, "x").ry(own).at(0, 0.0045, 0).rz(13).at(r, 0.0099, 0).ry(angle)
        m.add(lump, PLAIN, "#fbfaf6")


@model("ek-kupa-buyuk", (0.13, 0.095, 0.1), "table", shadow=48, reach=0.15)
def mug(m: Model) -> None:
    """Mug of coffee, glazed in the finish."""
    x, seg = -0.018, 40
    wall = [(0, 2), (28, 2), (29.5, 0), (33.5, 0), (37, 2.4), (39.4, 7), (40, 16), (40, 86), (39.7, 91), (38.6, 93.6),
            (37.2, 93), (36.4, 90), (36.2, 84), (36.2, 78)]
    m.add(turned(wall, seg).at(x, 0, 0), "p:paint")
    coffee = tinted(drink([(36.4, 79.6), (33.5, 79.8), (30, 80)], seg),
                    lambda r: blend((0.026, 0.009, 0.003), (0.2, 0.085, 0.03), (r - 30) / 6))
    m.add(coffee.at(x, 0, 0), GLAZE)
    grip = spline([(0.0398, 0.0768, 0), (0.0425, 0.077, 0), (0.054, 0.0785, 0), (0.0675, 0.0735, 0), (0.0745, 0.059, 0),
                   (0.073, 0.042, 0), (0.0635, 0.029, 0), (0.05, 0.022, 0), (0.0425, 0.0212, 0),
                   (0.0398, 0.0211, 0)], 400)
    length = float(np.linalg.norm(np.diff(grip, axis=0), axis=1).sum())
    ends = np.array([0, 0.0005, 0.0012, 0.0021, 0.0033, 0.005, 0.0075])  # the rings stand closer together at the wall
    along = np.concatenate([ends, np.linspace(0.0115, length - 0.0115, 19), length - ends[::-1]])
    joint = 1 + 0.75 * np.clip(1 - np.minimum(along, length - along) / 0.0055, 0, 1) ** 2.4  # it flows into the wall
    oval = [(0.0042 * math.cos(a), 0.0062 * math.sin(a))
            for a in np.linspace(0, 2 * math.pi, 8 if far() else 16, endpoint=False)]
    handle = tube(grip[np.round(along / length * 399).astype(int)], joint, section=oval, caps=False, up=(0, 0, 1))

    def on_wall(v: np.ndarray) -> np.ndarray:
        """Brings what is inside the wall, or hovers before its curve, onto the wall."""
        wall_x = np.sqrt(0.0399 ** 2 - v[:, 2] ** 2)
        near = np.clip(1 - (v[:, 0] - wall_x) / 0.004, 0, 1)
        return np.stack([np.maximum(v[:, 0] - (0.0399 - wall_x) * near, wall_x - 0.0002), v[:, 1], v[:, 2]], 1)

    m.add(handle.bend(on_wall).at(x, 0, 0), "p:paint")


# ---------------------------------------------------------------- pens

@model("ek-kalemlik", (0.1, 0.1, 0.21), "table", shadow=48, reach=0.2)
def pen_holder(m: Model) -> None:
    """Leather cup with pencils, pens, a ruler and scissors."""
    cup = [(0, 0.5), (36, 0), (38.5, 1), (39, 4), (40, 96), (39.6, 98), (38, 98.6), (36.6, 98), (36.2, 94), (35.4, 6),
           (0, 6)]
    m.add(turned(cup, 36), "m:fabric.leather#4a2c1c")
    if not far():
        for y in (8, 89):
            m.add(turned([(39.1 + y * 0.011, y), (40.2 + y * 0.011, y + 1.1), (39.1 + y * 0.011, y + 2.2)], 36), BRASS)
    pens = (((-0.02, 0.012), 144, 0.178, "#c8a13a"), ((0.004, 0.01), 55, 0.182, "#1f3566"),
            ((0.018, -0.008), -18, 0.168, "#8c1d22"), ((-0.004, -0.016), -109, 0.19, "#2f6b4b"),
            ((-0.016, -0.004), 196, 0.172, "#16171a"))
    for i, (foot, lean, length, color) in enumerate(pens):  # each leans against the rim in the direction `lean`
        a = np.array([foot[0], 0.008, foot[1]])
        b = np.array([0.031 * math.cos(math.radians(lean)), 0.095, 0.031 * math.sin(math.radians(lean))])
        u = (b - a) / np.linalg.norm(b - a)
        e = a + u * length
        if i in (0, 3):  # sharpened pencil, point up
            m.add(tube([a, e - u * 0.02], 0.0037, 6), PLAIN, color, crease=30)
            m.add(tube([e - u * 0.02, e - u * 0.0045], [0.0037, 0.0011], 6, caps=False), PLAIN, "#dcb98a")
            m.add(tube([e - u * 0.0045, e], [0.0011, 0.0003], 6), PLAIN, "#2b2b2d")
        else:
            m.add(tube([a, e - u * 0.008, e], [0.0045, 0.0045, 0.0032], 10), PLAIN, color)
            if not far():
                m.add(tube([e - u * 0.045 + [0.0052, 0, 0], e - u * 0.006 + [0.0052, 0, 0]], 0.001, 5), STEEL)

    def ruler(p: Piece) -> Piece:
        return p.rz(-5).ry(35).at(0.002, 0.103, 0.004)

    m.add(ruler(board((0.026, 0.19, 0.0022), 0.0005, "y")), PLAIN, "#d9b36a")
    if far():
        return
    for i in range(38):  # marks every two millimetres where the cup does not hide them
        long = 0.0045 if i % 5 else 0.0085
        for side in (-1, 1):
            mark = panel(long, 0.00035).ry(0 if side > 0 else 180)
            m.add(ruler(mark.at(side * (0.0126 - long / 2), 0.0935 - i * 0.002, side * 0.00118)), PLAIN, "#3a2a18")
    # Handles of the scissors: two loops on their shanks.
    oval = [(0.0032 * math.cos(a), 0.0022 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 7, endpoint=False)]
    for side in (-1, 1):
        loop = spline([(side * x, y, 0) for x, y in ((0.004, 0.092), (0.006, 0.112), (0.021, 0.128), (0.022, 0.15),
                                                     (0.009, 0.158), (0.0035, 0.14), (0.0045, 0.12))], 22)
        m.add(tube(loop, 1, section=oval, up=(0, 0, 1)).rz(7).ry(-28).at(0.012, 0, -0.026), PLAIN, "#b5481f")


# ---------------------------------------------------------------- books

BOOKS = (("KÜTÜPHANE", "TARİHİ", "#5b1f24", "#d8b468"), ("ANADOLU", "ŞEHİRLERİ", "#1f3a4d", "#e4dcc8"),
         ("SEYAHAT", "NOTLARI", "#3f5136", "#e9d9a8"), ("BAHÇE KİTABI", "", "#b7a583", "#4a2f1c"))
SPINE, STRIP = 96, 40                 # pixels: height of a spine and of the page edges below them
PRINT = len(BOOKS) * SPINE + STRIP


def spines() -> str:
    """The backs of the books below each other, 640 pixels long, and the edges of their pages."""
    out = []
    for i, (title, rest, cloth, ink) in enumerate(BOOKS):
        y = i * SPINE
        middle = y + SPINE / 2
        out += [rect(0, y, 640, SPINE, cloth), *(rect(x, y, 3, SPINE, ink) for x in (40, 47, 590, 597)),
                text(72, y + (44 if rest else 62), title, 34, ink, "Caladea", weight=700),
                text(72, y + 80, rest, 28, ink, "Caladea"),
                f'<circle cx="555" cy="{middle}" r="15" fill="none" stroke="{ink}" stroke-width="3"/>',
                f'<circle cx="555" cy="{middle}" r="5" fill="{ink}"/>']
    return "".join(out) + page_lines(0, PRINT - STRIP, 640, STRIP)


@model("ek-kitaplar", (0.26, 0.2, 0.17), "table", reach=0.2)
def books(m: Model) -> None:
    """Four cloth-bound books lying on each other, spines toward +z."""
    if not far():
        save_drawing("ciltler", 640, PRINT, spines(), quality=80)
    y = 0.0
    slot = "t:ciltler.webp;r=0.8"
    sizes = ((0.236, 0.17, 0.042, 2, 0), (0.224, 0.158, 0.034, -5, 1), (0.206, 0.148, 0.03, 6, 2),
             (0.186, 0.13, 0.024, -9, 3))
    for w, d, t, turn, i in sizes:
        cover = 0.0028
        v1, v0 = 1 - i * SPINE / PRINT, 1 - (i + 1) * SPINE / PRINT

        def put(p: Piece, *, x: float = 0.004 * i, y: float = y, turn: float = turn) -> Piece:
            return p.ry(turn).at(x, y, 0)

        for level in (0.0, t - cover):
            b = board((w, cover, d), 0.0009, "x").at(0, level + cover / 2, 0)
            m.add(put(b.fit_uv(0.005, v0 + 0.02, 0.055, v1 - 0.02)), slot)
        rings = [(math.cos(a) * 0.006, t / 2 + math.sin(a) * t / 2)
                 for a in np.linspace(-math.pi / 2, math.pi / 2, 3 if far() else 7)]
        grid = np.array([[(x, yy, d / 2 - 0.001 + zz) for x in (-w / 2, w / 2)] for zz, yy in rings])
        m.add(put(sheet(grid).fit_uv(0, v0 + 0.004, 1, v1 - 0.004)), slot)
        pages = page_block(w - 0.008, t - 2 * cover, d - 0.008, (0, 0.004, 1, STRIP / PRINT - 0.004))
        m.add(put(pages.at(0, cover, 0.001)), slot)
        y += t
