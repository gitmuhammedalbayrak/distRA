"""Documents: loose sheets, stacks, notebooks, the official envelope. The reader stands on the +z side."""

from __future__ import annotations

import math
import random
from collections.abc import Sequence
from functools import partial

import numpy as np
from joinery import BRASS, PLAIN, STEEL
from kit import Model, Piece, board, edge, far, join, panel, round_rect, sheet, slab, spline, tube
from pictures import rect, save_drawing, text
from registry import model

PAPER = "t:evrak.webp;r=0.88;ds"
PRINT, STRIP = 1024, 58           # pixels: the square picture, and the page edges along its lower border
PAGE = (512, 724)                 # drawing units of one page; six of them share the picture
INK, SOFT, BLUE = "#23262d", "#6d747f", "#1f3f77"
Area = tuple[float, float, float, float]


def area(column: int, row: int, x: float = 0, y: float = 0, w: float = PAGE[0], h: float = PAGE[1]) -> Area:
    """Rectangle (u0, v0, u1, v1) of a page in the picture, or of a part of it in drawing units; row 0 is on top."""
    tall = (1 - STRIP / PRINT) / 2
    u, v = (column + x / PAGE[0]) / 3, 1 - (row + y / PAGE[1]) * tall
    return u, v - h / PAGE[1] * tall, u + w / PAGE[0] / 3, v


LETTER, TABLE, REPORT, NOTES, FORM = area(0, 0), area(1, 0), area(2, 0), area(0, 1), area(2, 1)
BLANK = area(0, 0, 8, 300, 30, 100)                 # a margin without print
LEDGER, TITLE = area(1, 1, 30, 30, 452, 290), area(1, 1, 30, 350, 452, 255)  # labels of the notebooks
EDGES = (0.0, 0.003, 1.0, STRIP / PRINT - 0.003)


# ---------------------------------------------------------------- what is printed on the pages

def paragraph(x: float, y: float, lines: Sequence[str], size: float = 12.5, gap: float = 19, color: str = INK) -> str:
    return "".join(text(x, y + i * gap, words, size, color, "Caladea") for i, words in enumerate(lines))


def signature(x: float, y: float) -> str:
    return (f'<path d="M{x} {y} c10 -34 20 -30 16 -4 s12 -30 22 -14 s6 18 18 -2 s16 -10 34 -12 s18 6 30 -4" '
            f'fill="none" stroke="{BLUE}" stroke-width="1.8" stroke-linecap="round"/>')


def letter_page() -> str:
    w, _ = PAGE
    star = '<rect x="-13" y="-13" width="26" height="26"'
    out = [f'<g transform="translate({w / 2} 52)" fill="none" stroke="{BLUE}" stroke-width="2">{star}/>'
           f'{star} transform="rotate(45)"/><circle r="6"/></g>',
           text(w / 2, 94, "YAZI İŞLERİ BİRİMİ", 15, INK, "Caladea", "middle", 700), rect(52, 108, w - 104, 1.2, SOFT),
           paragraph(56, 136, ("Sayı   : 2024 / 118", "Konu  : Toplantı kararları hakkında")),
           text(w - 56, 136, "14 Mayıs", 12.5, INK, "Caladea", "end"),
           text(w / 2, 196, "İLGİLİ BİRİMLERE", 13.5, INK, "Caladea", "middle", 700),
           paragraph(56, 232, (
               "        Geçen hafta yapılan toplantıda alınan kararlar aşağıda bilginize",
               "sunulmuştur. Yeni çalışma düzeni ayın ilk gününden başlayarak",
               "bütün katlarda uygulanacaktır.", "",
               "        1. Gelen evrak aynı gün kayda alınır ve ilgili masaya iletilir.",
               "        2. Arşiv dolapları her ayın son haftasında gözden geçirilir.",
               "        3. Toplantı odası için önceden yer ayrılır.",
               "        4. Kütüphaneden alınan kitaplar iki hafta içinde geri verilir.", "",
               "        Birimlerin görüş ve önerilerini ay sonuna kadar yazılı olarak",
               "bildirmeleri beklenmektedir.", "",
               "        Gereğini bilgilerinize rica ederim.")),
           signature(330, 556), text(388, 588, "Birim Sorumlusu", 12.5, INK, "Caladea", "middle"),
           paragraph(56, 632, ("Ek: Çalışma çizelgesi (1 sayfa)",), 11, color=SOFT),
           rect(52, 672, w - 104, 1, SOFT), text(w / 2, 690, "Sayfa 1 / 1", 10, SOFT, "Caladea", "middle")]
    return "".join(out)


def table_page() -> str:
    """Squared paper with a filled-in table."""
    w, h = PAGE
    step = 17.0
    lines = [f"M{x * step:.1f} 0V{h}" for x in range(1, int(w / step) + 1)]
    lines += [f"M0 {y * step:.1f}H{w}" for y in range(1, int(h / step) + 1)]
    out = [f'<path d="{"".join(lines)}" stroke="#a9c3de" stroke-width="0.8" fill="none"/>']
    x0, y0, cols = 34, 68, (0, 136, 221, 306, 391, 442)
    out += [text(x0, 44, "MALZEME SAYIM ÇİZELGESİ", 16, INK, "Carlito", weight=700),
            rect(x0, y0, cols[-1], 26, "#cfdff0", 0, 'opacity="0.85"')]
    names = ("Malzeme", "Birinci kat", "İkinci kat", "Depo", "Toplam")
    goods = ("Masa", "Sandalye", "Dolap", "Kitaplık", "Lamba", "Bilgisayar", "Telefon", "Saksı", "Halı", "Perde",
             "Pano", "Çay takımı", "Klasör", "Kâğıt (koli)", "Zarf (paket)", "Kalem (kutu)")
    for r in range(len(goods) + 2):
        y = y0 + 26 * r + 18
        if r:
            out.append(rect(x0, y0 + 26 * r, cols[-1], 0.9, "#5d6a7a"))
        row = names if r == 0 else (goods[r - 1] if r <= len(goods) else "TOPLAM",
                                    *(str((r * k * 13 + k * 7) % 46 + 2) for k in (1, 2, 3)), str((r * 31) % 90 + 18))
        for c, words in enumerate(row):
            hand = r and 0 < c < 4
            out.append(text(x0 + cols[c] + 8, y, words, 14.5, BLUE if hand else INK, "Carlito",
                            weight=700 if r in (0, len(goods) + 1) else 400,
                            more='font-style="italic"' if hand else ""))
    bottom = y0 + 26 * (len(goods) + 2)
    out += [rect(x0 + c, y0, 0.9, bottom - y0, "#5d6a7a") for c in cols]
    out += [rect(x0, y, cols[-1], 1.4, "#5d6a7a") for y in (y0, bottom)]
    out.append(text(x0, bottom + 40, "Sayımı yapan:", 13, INK, "Carlito") + signature(140, bottom + 42))
    return "".join(out)


def report_page() -> str:
    w, _ = PAGE
    body = (("Çalışmanın amacı", (
                "Bu rapor, şehirler arasındaki yazışmanın nasıl hızlandırılacağını",
                "anlatır. Önce bugünkü durum incelenmiş, sonra üç farklı yol", "karşılaştırılmıştır.")),
            ("Bugünkü durum", (
                "Evrak elden ele dolaşır; bir belgenin nerede olduğu ancak sorarak",
                "öğrenilir. Aynı bilgi birkaç deftere yazıldığı için küçük farklar", "zamanla büyür.")),
            ("Öneri", (
                "Her belge bir kez kaydedilir ve bütün masalardan görülebilir. Bağlantı",
                "kesildiğinde çalışma sürer, bağlantı gelince kayıtlar birleşir.",
                "Yeni düzenin üç ayda kurulabileceği öngörülmektedir.")))
    out = [text(56, 78, "Ortak Kayıt Düzeni", 23, INK, "Caladea", weight=700),
           text(56, 102, "Ön inceleme raporu", 14, SOFT, "Caladea")]
    y = 146
    for title, lines in body:
        out.append(text(56, y, title, 14.5, BLUE, "Caladea", weight=700) + paragraph(56, y + 23, lines, 13, 20))
        y += 42 + len(lines) * 20
    out.append(rect(56, y, w - 112, 150, "#f1f3f5"))
    for i, v in enumerate((38, 52, 47, 71, 84, 96, 118)):
        out.append(rect(84 + i * 52, y + 136 - v, 30, v, "#4d7ea8" if i < 6 else "#c98a3b"))
    out.append(text(56, y + 170, "Şekil 1. Aylara göre tamamlanan işler", 11, SOFT, "Caladea"))
    out.append(text(w / 2, 694, "— 3 —", 11, SOFT, "Caladea", "middle"))
    return "".join(out)


def scrawl(rng: random.Random, x: float, y: float, width: float, size: float = 15) -> str:
    """A line of quick handwriting in blue ink."""
    out, end = [], x + width
    while x < end:
        out.append(f"M{x:.1f} {y + rng.uniform(-1, 1):.1f}")
        for _ in range(rng.randint(2, 9)):
            high = size * rng.choice((0.42, 0.42, 0.42, 0.5, 0.95, -0.45))
            step = size * rng.uniform(0.34, 0.56)
            out.append(f"q{step * 0.2:.1f} {-high:.1f} {step * 0.5:.1f} {-high * 0.7:.1f} "
                       f"t{step * 0.5:.1f} {high * 0.7:.1f}")
            x += step
        x += size * 0.62
    return f'<path d="{"".join(out)}" fill="none" stroke="{BLUE}" stroke-width="1.7" stroke-linecap="round"/>'


def notes_page() -> str:
    """Ruled sheet full of notes."""
    w, h = PAGE
    rng = random.Random(4)
    out = [rect(0, y, w, 1.1, "#b9cbe0") for y in range(92, h - 20, 26)] + [rect(62, 0, 1.4, h, "#dd9a9a")]
    lines = [0.8, 0.95, 0.9, 0.4, 0, 0.93, 0.88, 0.97, 0.6, 0, 0.5, 0.92, 0.9, 0.95, 0.3, 0, 0.9, 0.7]
    out += [scrawl(rng, 76 + rng.uniform(0, 6), 114 + i * 26, 400 * long) for i, long in enumerate(lines) if long]
    return "".join(out) + scrawl(rng, 150, 58, 170, 22)


def form_page() -> str:
    """Printed form, filled in by hand."""
    w, _ = PAGE
    rng = random.Random(9)
    out = [text(w / 2, 72, "İZİN İSTEK FORMU", 20, INK, "Carlito", "middle", 700), rect(48, 92, w - 96, 1.5, INK)]
    for i, name in enumerate(("Adı soyadı", "Birimi", "İzin türü", "Başlangıç günü", "Bitiş günü",
                              "Yerine bakacak kişi", "Telefon")):
        y = 116 + i * 44
        out += [rect(48, y, 150, 34, "#e6ebf0"),
                rect(48, y, w - 96, 34, "none", 0, 'stroke="#6b7684" stroke-width="1"'),
                text(58, y + 22, name, 14, INK, "Carlito", weight=700),
                scrawl(rng, 214, y + 23, rng.uniform(90, 200), 17)]
    out += [rect(48, 440, w - 96, 110, "none", 0, 'stroke="#6b7684" stroke-width="1"'),
            text(58, 460, "Açıklama", 14, INK, "Carlito", weight=700)]
    out += [scrawl(rng, 62, 484 + i * 24, 380 * k) for i, k in enumerate((0.95, 0.9, 0.45))]
    for x, name in ((130, "İsteyen"), (382, "Onaylayan")):
        out += [text(x, 596, name, 14, INK, "Carlito", "middle", 700), signature(x - 60, 636)]
    out.append('<g transform="translate(300 632) rotate(-14)" fill="none" stroke="#b3403a" stroke-width="2.4" '
               'opacity="0.75"><circle r="44"/><circle r="36"/></g>')
    out.append(text(300, 637, "UYGUNDUR", 11, "#b3403a", "Carlito", "middle", 700,
                    'transform="rotate(-14 300 632)" opacity="0.8"'))
    return "".join(out)


def labels() -> str:
    """Labels of the record book and of the spiral notebook, on one page of the picture."""
    def framed(y: float, h: float, tone: str) -> list[str]:
        lines = [rect(30 + a, y + a, 452 - 2 * a, h - 2 * a, "none", 6, f'stroke="{INK}" stroke-width="{b}"')
                 for a, b in ((14, 4), (24, 1.5))]
        return [rect(30, y, 452, h, tone), *lines]

    rng = random.Random(2)
    book = [*framed(30, 290, "#f3ead2"), text(256, 122, "GELEN EVRAK", 44, INK, "Caladea", "middle", 700),
            text(256, 172, "KAYIT DEFTERİ", 38, INK, "Caladea", "middle", 700), rect(176, 196, 160, 2, SOFT),
            text(256, 248, "Cilt 3", 34, INK, "Caladea", "middle")]
    notes = [*framed(350, 255, "#f6f1e2"), text(256, 430, "TOPLANTI NOTLARI", 40, INK, "Caladea", "middle", 700),
             rect(70, 500, 372, 2, SOFT), rect(70, 560, 372, 2, SOFT),
             scrawl(rng, 90, 492, 300, 34), scrawl(rng, 90, 552, 180, 34)]
    return "".join(book + notes)


def page_lines(x: float, y: float, w: float, h: float) -> str:
    """The edges of many sheets on each other: fine lines that are not quite straight."""
    rng = random.Random(1)
    out = [rect(x, y, w, h, "#f3ecd9")]
    for i in range(int(h / 1.5)):
        at = x
        while at < x + w:
            long = rng.uniform(0.1, 0.5) * w
            out.append(rect(at, y + i * 1.5, min(long, x + w - at), rng.uniform(0.6, 1.2),
                            rng.choice(("#ddd3b9", "#e8dfc9", "#faf5e8", "#d3c8ab", "#eee6d3"))))
            at += long
    return "".join(out)


def pages() -> None:
    k, tall = PRINT / 3 / PAGE[0], (PRINT - STRIP) / 2 / PAGE[1]
    out = [rect(0, 0, PRINT, PRINT, "#fbfaf5")]
    sheets = ((letter_page(), table_page(), report_page()), (notes_page(), labels(), form_page()))
    out += [f'<g transform="translate({c * PRINT / 3:.2f} {r * (PRINT - STRIP) / 2:.1f}) scale({k:.5f} {tall:.5f})">'
            f'{page}</g>' for r, row in enumerate(sheets) for c, page in enumerate(row)]
    save_drawing("evrak", PRINT, PRINT, "".join(out) + page_lines(0, PRINT - STRIP, PRINT, STRIP), quality=70)


# ---------------------------------------------------------------- sheets

def leaf(w: float, d: float, page: Area, curls: Sequence[tuple[float, float, float]] = (), wave: float = 0.0,
         n: int = 9) -> Piece:
    """Sheet lying flat with its upper edge at -z. curls: (corner x -1|1, corner z -1|1, metres that it bends up)."""
    nx, nz = (3, 3) if far() else (n, n + 3)
    x, z = np.meshgrid(np.linspace(-0.5, 0.5, nx), np.linspace(0.5, -0.5, nz))  # rows go away from the reader
    y = wave * (np.sin(x * 4.2 + 1.1) * np.cos(z * 5.1 - 0.4) + 1) / 2
    for sx, sz, high in curls:
        t = np.clip((sx * x + sz * z * 1.1 - 0.12) / 0.93, 0, 1)   # 0 along a diagonal, 1 at the corner
        y = y + high * t ** 2.1
    u0, v0, u1, v1 = page
    uv = np.stack([u0 + (x + 0.5) * (u1 - u0), v1 - (z + 0.5) * (v1 - v0)], 2)
    return sheet(np.stack([x * w, y, z * d], 2), uv=uv)


def page_block(w: float, t: float, d: float, strip: Area = EDGES, top: Area | None = None, shift: float = 0.0) -> Piece:
    """The four sides of a stack of paper standing on y = 0, and its upper side if `top` says where the picture is
    blank. strip: where the picture shows edges, for 0.32 m x 0.05 m. shift: how far the lowest sheet lies askew.
    """
    u0, v0, u1, v1 = strip
    v1 = v0 + (v1 - v0) * min(1, t / 0.05)
    sides = [panel(a, t, (u0, v0, u0 + (u1 - u0) * a / 0.32, v1)).at(0, t / 2, b / 2).ry(turn)
             for a, b, turn in ((w, d, 0), (d, w, 90), (w, d, 180), (d, w, 270))]
    if top:
        sides.append(panel(w, d, top).rx(-90).at(0, t, 0))
    low = [1, 0, 0.6]
    return join(sides).bend(lambda v: v + np.outer((1 - v[:, 1] / t) * shift, low))


# Every plain document is shown as loose sheets, and several of them often lie side by side. So there is a stack for each
# printed page on top; the program picks one by the id of the document.
Stack = list[tuple[Area, list[tuple[float, float, float]], float, float, float]]  # upwards: page, curls, turn, x, z
STACKS: dict[str, Stack] = {
    "evrak-yaprak": [
        (TABLE, [(1, 1, 0.005)], -9, 0.048, 0.002), (FORM, [(-1, -1, 0.004)], 7, -0.034, -0.004),
        (LETTER, [(1, 1, 0.02), (-1, -1, 0.004)], -2.5, -0.004, 0)],
    "evrak-yaprak-2": [
        (LETTER, [(1, -1, 0.007)], -10, 0.05, 0), (NOTES, [], 3, -0.036, 0.002),
        (REPORT, [(1, 1, 0.022)], 3.6, -0.035, 0)],
    "evrak-yaprak-3": [
        (NOTES, [(-1, 1, 0.005)], -7, -0.056, 0.004), (REPORT, [(1, -1, 0.003)], -1.5, 0.05, -0.008),
        (FORM, [(-1, 1, 0.006), (1, 1, 0.018)], 2.5, 0.002, 0.004)],
    "evrak-yaprak-4": [
        (TABLE, [(-1, 1, 0.004)], 8, -0.048, 0), (NOTES, [(1, 1, 0.021), (-1, -1, 0.005)], -5, 0.034, 0)],
    "evrak-yaprak-5": [
        (REPORT, [(-1, -1, 0.005)], 9, -0.042, 0), (LETTER, [(1, 1, 0.003)], 2, 0.055, -0.008),
        (TABLE, [(-1, 1, 0.019), (1, 1, 0.003)], -3.5, 0.018, 0.002)],
}


def loose_sheets(name: str, m: Model) -> None:
    if not far():
        pages()
    w, d = 0.206, 0.284
    stack = STACKS[name]
    for i, (page, curls, turn, x, z) in enumerate(stack):
        fine = 12 if i == len(stack) - 1 else 9  # the top sheet is seen in full
        m.add(leaf(w, d, page, curls, 0.0014, fine).ry(turn).at(x, 0.002 + 0.0023 * i, z), PAPER)
    if name == "evrak-yaprak-2" and not far():
        _, _, turn, x, z = stack[-1]
        m.add(paper_clip().at(-0.07, 0.0081, 0.0125 - d / 2).ry(turn).at(x, 0, z), STEEL)


def paper_clip() -> Piece:
    """Bent wire, lying flat."""
    bends = ((0.0028, 0.006), (0.0028, -0.0085), (0, -0.0115), (-0.0028, -0.0085), (-0.0028, 0.012), (0.0004, 0.0155),
             (0.0038, 0.012), (0.0038, -0.0105), (-0.0002, -0.0145), (-0.0042, -0.0105), (-0.0042, 0.007))
    return tube(spline([(x, 0, z) for x, z in bends], 34), 0.0005, 4)


# size: the catalogue only knows round heights, but what lies on top of a document needs the true one.
for version in STACKS:
    model(version, size=(0.35, 0.28, 0.011), stands="table", shadow=48, reach=0.1, versions=list(STACKS))(
        partial(loose_sheets, version))


@model("evrak-kareli", size=(0.34, 0.26, 0.013), shadow=48, reach=0.1)
def squared_paper(m: Model) -> None:
    """Pad of squared paper with a table, a pencil on it and a sheet of notes beside it."""
    if not far():
        pages()
    w, d, t = 0.19, 0.262, 0.011
    x = -0.05
    m.add(leaf(w * 0.98, d * 0.96, NOTES, [(1, 1, 0.012)], 0.001).ry(-11).at(0.055, 0.002, 0.0), PAPER)
    m.add(page_block(w, t, d, top=BLANK, shift=0.002).at(x, 0, 0), PAPER)
    m.add(leaf(w, d, TABLE, [(1, 1, 0.016), (-1, 1, 0.004)], 0.001, 10).at(x, t + 0.0004, 0), PAPER)
    if far():
        return
    a, b = np.array([-0.012, t + 0.0056, 0.078]), np.array([0.02, t + 0.0056, -0.085])
    along = (b - a) / np.linalg.norm(b - a)
    for start, end, r0, r1, color in ((0.012, 0.166, 0.0036, 0.0036, "#1f5c45"),
                                      (0.0035, 0.012, 0.0011, 0.0036, "#dcb98a"),
                                      (0, 0.0035, 0.0003, 0.0011, "#2b2b2d")):
        m.add(tube([a + along * start, a + along * end], [r0, r1], 6), PLAIN, color, crease=30)


@model("evrak-yazi", size=(0.3, 0.24, 0.0075), shadow=48, reach=0.1)
def typed_report(m: Model) -> None:
    """Stapled report, its first sheets a little lifted, on a card folder."""
    if not far():
        pages()
    w, d = 0.172, 0.237
    m.add(slab(round_rect(0.296, 0.24, 0.006, 3), [(0, 0), (0, 0.0012)], bottom=False).at(0, 0.0013, 0), PLAIN,
          "#c9a877")
    m.add(page_block(w, 0.0045, d, top=BLANK).ry(3).at(-0.024, 0.0013, 0), PAPER)
    m.add(leaf(w, d, REPORT, [(1, 1, 0.014)], 0.0008, 10).ry(3).at(-0.024, 0.0062, 0), PAPER)
    if not far():
        m.add(board((0.012, 0.0006, 0.0008), 0, "x", skip="-y").ry(38).at(-0.096, 0.0068, -0.108), STEEL)


# ---------------------------------------------------------------- notebooks

@model("evrak-defter-ciltli", size=(0.24, 0.32, 0.0445), shadow=48, reach=0.1)
def bound_book(m: Model) -> None:
    """Record book: leather boards, round spine with raised bands, gilded frame, paper label and a ribbon."""
    if not far():
        pages()
    w, d, t, c = m.w, m.d - 0.004, 0.044, 0.0032
    leather = "m:fabric.leather#5a1f1c"
    for y in (c, t):
        m.add(slab(round_rect(w - 0.012, d, 0.003, 3), edge(0.001, c, 1)).at(0.006, y, 0), leather)
    spine = [(-w / 2 + 0.012 - 0.016 * math.cos(a), t / 2 + (t / 2) * math.sin(a))
             for a in np.linspace(-math.pi / 2, math.pi / 2, 4 if far() else 9)]
    m.add(sheet(np.array([[(x, y, z) for z in (-d / 2, d / 2)] for x, y in spine]), 0.0028), leather)
    m.add(page_block(w - 0.026, t - 2 * c, d - 0.012).at(0.002, c, 0), PAPER)
    m.add(label(0.13, 0.0834, LEDGER).at(0.006, t + 0.0004, -0.05), PAPER)
    if far():
        return
    for z in (-0.105, -0.045, 0.045, 0.105):
        ring = [(x - 0.0008, y, z) for x, y in spine[1:-1]]
        m.add(tube(np.array(ring), 0.0022, 6), leather)
    for x0, z0, x1, z1 in ((-0.092, -0.142, 0.102, -0.142), (-0.092, 0.142, 0.102, 0.142),
                           (-0.092, -0.142, -0.092, 0.142), (0.102, -0.142, 0.102, 0.142)):
        line = board((abs(x1 - x0) + 0.0012, 0.0004, abs(z1 - z0) + 0.0012), 0, "x", skip="-y")
        m.add(line.at((x0 + x1) / 2, t, (z0 + z1) / 2), BRASS)
    m.add(tube(spline([(0.03, t / 2, 0.13), (0.032, t / 2 - 0.002, 0.158), (0.036, 0.012, 0.166),
                       (0.034, 0.002, 0.168)], 7), 1,
               section=[(0.0035, 0), (0, 0.0003), (-0.0035, 0), (0, -0.0003)], up=(0, 1, 0)), PLAIN, "#a8842f")


def label(w: float, d: float, print_area: Area) -> Piece:
    """Paper label lying on a cover, its writing toward the reader at +z."""
    return panel(w, d, print_area).rx(-90)


@model("evrak-defter-spiral", size=(0.24, 0.32, 0.0185), shadow=48, reach=0.1)
def spiral_notebook(m: Model) -> None:
    """Notebook with a wire binding on the left side."""
    if not far():
        pages()
    w, d, t = 0.222, m.d - 0.01, 0.017
    x = m.w / 2 - w / 2 - 0.001
    m.add(slab(round_rect(w, d, 0.008, 3), [(0, 0), (0, 0.0012)]).at(x, 0.0012, 0), PLAIN, "#1f4d4a")
    m.add(page_block(w - 0.004, t - 0.0026, d - 0.004).at(x - 0.001, 0.0012, 0), PAPER)
    m.add(slab(round_rect(w, d, 0.008, 3), [(0.0004, 0), (0, 0.0005), (0, 0.0014)]).at(x, t, 0), "c:#ffffff;r=0.42",
          "#1f5c58")
    m.add(label(0.12, 0.0677, TITLE).at(x + 0.008, t + 0.0004, -0.055), PAPER)
    if far():
        m.add(board((0.012, t, d - 0.03), 0, "z").at(x - w / 2, t / 2 + 0.001, 0), PLAIN, "#7d8187")
        return
    turns, r = 24, t / 2 + 0.0035
    a = np.linspace(0, turns * 2 * math.pi, turns * 9)
    mid = x - w / 2 + 0.0055
    coil = np.stack([mid - np.cos(a) * 0.0095, np.maximum(0.0011, t / 2 + 0.001 + np.sin(a) * r),
                     np.linspace(-d / 2 + 0.012, d / 2 - 0.012, len(a))], 1)
    m.add(tube(coil, 0.0011, 4, caps=False), STEEL)


# ---------------------------------------------------------------- envelope

@model("evrak-zarf-resmi", size=(0.33, 0.23, 0.01), shadow=48, reach=0.1)
def envelope(m: Model) -> None:
    """Official envelope with something inside; the program writes on the mesh "zarf-yuz"."""
    w, d, low = m.w - 0.004, m.d - 0.004, 0.0022
    nx, nz = (4, 3) if far() else (17, 13)
    x, z = np.meshgrid(np.linspace(-0.5, 0.5, nx), np.linspace(0.5, -0.5, nz))
    rim = np.minimum(np.minimum(0.5 - np.abs(x), (0.5 - np.abs(z)) * d / w) * w / 0.05, 1)
    y = low + 0.0068 * (1 - (1 - rim) ** 2) + 0.0009 * np.sin(x * 9 + z * 4) * rim
    uv = np.stack([x + 0.5, 0.5 - z], 2)
    m.add(sheet(np.stack([x * w, y, z * d], 2), uv=uv), "c:#f1e6cb;r=0.88", name="zarf-yuz")
    m.add(page_block(w, low, d), PLAIN, "#e6d9ba")
