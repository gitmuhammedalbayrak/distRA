"""Backs of books and ring files: one picture that holds all of them, for the bookshelves and the open cabinet.

`SPINES` says where each back lies in the picture and how large the book is; one pixel is one millimetre. It is worked
out without any library, so the model scripts (Blender's Python) and the painter below agree. The painter needs Pillow
and the free fonts Caladea, Carlito, Inter and Liberation Serif:

    python3 tools/assets/furniture/library.py <cache dir>
"""

from __future__ import annotations

import random
import sys
from dataclasses import dataclass
from pathlib import Path

SIZE = 1024
PAGES = (984, 4, 36, 300)    # x, y, width, height of the place that shows the cut edges of the pages


@dataclass
class Spine:
    kind: str                 # "file" | "set" | "cloth" | "paper"
    x: int
    y: int
    w: int
    h: int
    base: str
    ink: str
    title: str
    note: str = ""
    patch: str = ""           # colour of a label or band
    row: int = 0


LEATHER = ["#4a1715", "#18273c", "#17332a", "#3a2214", "#1d1b1c", "#4b2f16"]
CLOTH = ["#7b2a24", "#24425f", "#2f5644", "#8a6a34", "#3d3a44", "#5e2741", "#8c8470", "#2a5c66", "#a0522d", "#4c5a34"]
PAPER = ["#efe9db", "#e9e2d0", "#d9d5cb", "#c94f3a", "#e0a63d", "#33658a", "#3f7d6b", "#22262b", "#b9c4c9", "#7a4b6d",
         "#f3efe6", "#d8734b"]
FILES = [("#23262b", "FATURALAR", "2024"), ("#23262b", "BORDRO", "2023-24"), ("#2b3f5c", "GELEN EVRAK", "1. cilt"),
         ("#2b3f5c", "GİDEN EVRAK", "1. cilt"), ("#5f6469", "SÖZLEŞMELER", "A - K"),
         ("#5f6469", "SÖZLEŞMELER", "L - Z"), ("#6a2126", "PERSONEL", "Özlük"), ("#23262b", "İHALE", "Teklifler"),
         ("#28493c", "PROJELER", "Tamamlanan"), ("#23262b", "ARŞİV", "Meclis"), ("#8a6a34", "TAPU", "Arazi ve bina"),
         ("#2b3f5c", "BANKA", "Dekontlar")]
SETS = [("TÜRKİYE TARİHİ", 5), ("BÜYÜK ANSİKLOPEDİ", 8), ("KANUNLAR", 4), ("OSMANLI SANATI", 4), ("DÜNYA ATLASI", 2)]
TALL = ["Mimar Sinan", "İznik Çinileri", "Hat Sanatı", "Boğaziçi", "Anadolu Kilimleri", "Kapadokya", "Türkçe Sözlük"]
CLASSICS = ["Safahat", "Nutuk", "Mesnevî", "Seyahatname", "Kutadgu Bilig", "Gülistan", "Leylâ ile Mecnun", "Hüsn ü Aşk",
            "Dede Korkut", "Yunus Emre", "Divan", "Keloğlan", "Nasreddin Hoca", "Çalıkuşu", "Âşık Veysel",
            "Marifetname"]
MODERN = ["Dağıtık Sistemler", "Ağlar", "Veri Yapıları", "Yönetim Bilimi", "Proje Yönetimi", "Muhasebe", "İş Hukuku",
          "Algoritmalar", "Şehir ve Su", "Mutfak Defteri", "Kuş Rehberi", "Bahçe", "Işık ve Gölge", "Uzun Yol",
          "Deniz Feneri", "Kış Bahçesi", "Taş Köprü", "Rüzgârın Adı Yok", "Kısa Öyküler", "Mektuplar", "Bir Yaz Günü",
          "İstasyon", "Harita", "Zaman Ölçüsü", "Kıyı", "Sabahçı Kahvesi", "Yağmur Sonrası", "Gök Bilimi", "Mantık",
          "Felsefeye Giriş", "Ekonomi", "Coğrafya", "Çay Vakti", "Eski Harita", "Sokak Kedileri", "Ustalar",
          "Demir ve Kömür", "Saat Kulesi", "İnce Ayar", "Üç Mevsim"]


def layout() -> list[Spine]:
    rng = random.Random(1453)
    out: list[Spine] = []
    x = 0
    for base, title, note in FILES:
        out.append(Spine("file", x, 0, 78, 318, base, "#1d2430", title, note, row=0))
        x += 81
    x, y = 0, 320
    for k, (title, volumes) in enumerate(SETS):
        w, h = rng.randint(34, 44), rng.randint(262, 284)
        for i in range(volumes):
            if x + w > SIZE:
                break
            out.append(Spine("set", x, y, w, h, LEATHER[k], "#d8b25e", title, str(i + 1), LEATHER[(k + 3) % 6], row=1))
            x += w + 2
    for title in TALL:
        w = rng.randint(18, 34)
        if x + w > SIZE:
            break
        out.append(Spine("paper", x, y, w, rng.randint(255, 284), rng.choice(PAPER), "", title, row=1))
        x += w + 2
    x, y = 0, 607
    for k, title in enumerate(CLASSICS * 2):
        w = rng.randint(20, 38)
        if x + w > SIZE:
            break
        kind, base = ("cloth", CLOTH[(k * 3) % len(CLOTH)]) if k % 3 else ("set", LEATHER[k % len(LEATHER)])
        out.append(Spine(kind, x, y, w, rng.randint(205, 232), base, rng.choice(["#d9b765", "#e8dcc0"]), title, "",
                         CLOTH[(k + 4) % len(CLOTH)], row=2))
        x += w + 2
    x, y = 0, 841
    modern = MODERN[:]
    for k in range(60):
        w = rng.choice([13, 15, 17, 19, 22, 24, 27, 30])
        if x + w > SIZE:
            break
        out.append(Spine("paper", x, y, w, rng.randint(165, 181), PAPER[(k * 5 + k // 12) % len(PAPER)], "",
                         modern[k % len(modern)],
                         "", PAPER[(k * 7 + 3) % len(PAPER)], row=3))
        x += w + 2
    return out


SPINES = layout()


# ---------------------------------------------------------------- painter

UP = 4  # drawn at this scale and reduced, which gives clean small letters


def paint(folder: Path) -> None:
    import json

    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    fonts = {"serif": "/usr/share/fonts/truetype/crosextra/Caladea-Bold.ttf",
             "book": "/usr/share/fonts/truetype/crosextra/Caladea-Regular.ttf",
             "italic": "/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf",
             "sans": "/usr/share/fonts/truetype/crosextra/Carlito-Bold.ttf",
             "light": "/usr/share/fonts/opentype/inter/Inter-Medium.otf"}
    noise = np.random.default_rng(7)
    rng = random.Random(29)
    sheet = Image.new("RGB", (SIZE * UP, SIZE * UP), "#4a4038")

    def rgb(color: str) -> tuple[int, int, int]:
        return int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)

    def mix(a: str, b: str, t: float) -> tuple[int, int, int]:
        red, green, blue = (round(p + (q - p) * t) for p, q in zip(rgb(a), rgb(b), strict=True))
        return red, green, blue

    def light(color: str) -> bool:
        r, g, b = rgb(color)
        return 0.3 * r + 0.59 * g + 0.11 * b > 135

    def fitted(text: str, font: str, w: float, h: float) -> ImageFont.FreeTypeFont:
        size = max(6, int(h))
        while size > 6:
            f = ImageFont.truetype(fonts[font], size)
            a, b, c, d = f.getbbox(text)
            if c - a <= w and d - b <= h:
                break
            size -= 1
        return ImageFont.truetype(fonts[font], size)

    def words(img: Image.Image, text: str, font: str, box: tuple[float, float, float, float], ink,
              turned: int = 0) -> None:
        """Text in the middle of a box (x0, y0, x1, y1), turned by 90 or -90 degrees if asked."""
        x0, y0, x1, y1 = box
        w, h = (y1 - y0, x1 - x0) if turned else (x1 - x0, y1 - y0)
        f = fitted(text, font, w, h)
        a, b, c, d = f.getbbox(text)
        layer = Image.new("L", (c - a + 4, d - b + 4), 0)
        ImageDraw.Draw(layer).text((2 - a, 2 - b), text, font=f, fill=255)
        if turned:
            layer = layer.rotate(turned, expand=True)
        at = (round((x0 + x1 - layer.width) / 2), round((y0 + y1 - layer.height) / 2))
        img.paste(Image.new("RGB", layer.size, ink), at, layer)

    for s in SPINES:
        w, h = s.w * UP, s.h * UP
        im = Image.new("RGB", (w, h), s.base)
        d = ImageDraw.Draw(im)
        if s.kind == "set":
            # Leather with raised bands, gold lines and a title field.
            for t in (0.05, 0.2, 0.46, 0.72, 0.93):
                y = round(t * h)
                d.rectangle([0, y - 7, w, y + 7], fill=mix(s.base, "#ffffff", 0.07))
                d.rectangle([0, y + 8, w, y + 13], fill=mix(s.base, "#000000", 0.45))
                for k in (-14, 20):
                    d.line([0, y + k, w, y + k], fill=mix(s.base, s.ink, 0.85), width=3)
            d.rectangle([w * 0.06, h * 0.225, w * 0.94, h * 0.44], fill=mix(s.base, s.patch, 0.7))
            lines = s.title.split(" ")
            for i, line in enumerate(lines):
                y0 = h * (0.235 + 0.195 * i / len(lines))
                words(im, line, "serif", (w * 0.1, y0 + 6, w * 0.9, y0 + h * 0.195 / len(lines) - 6), s.ink)
            if s.note:
                words(im, s.note, "serif", (w * 0.2, h * 0.54, w * 0.8, h * 0.64), s.ink)
            else:
                d.ellipse([w * 0.36, h * 0.585 - w * 0.14, w * 0.64, h * 0.585 + w * 0.14], outline=s.ink, width=4)
        elif s.kind == "cloth":
            for t in (0.06, 0.075, 0.925, 0.94):
                d.line([0, t * h, w, t * h], fill=mix(s.base, s.ink, 0.8), width=4)
            words(im, s.title, rng.choice(["serif", "book"]), (w * 0.24, h * 0.13, w * 0.76, h * 0.8), s.ink, 90)
        elif s.kind == "paper":
            style = rng.randint(0, 3)
            band = s.patch or rng.choice(PAPER)
            if style == 0:
                d.rectangle([0, 0, w, h * 0.24], fill=band)
            elif style == 1:
                d.rectangle([0, h * 0.82, w, h], fill=band)
            elif style == 2:
                d.rectangle([0, h * 0.1, w, h * 0.13], fill=band)
            ink = "#23211f" if light(s.base) else "#f2ece0"
            room = (0.28, 0.8) if style == 0 else (0.1, 0.78) if style == 1 else (0.17, 0.8)
            words(im, s.title, rng.choice(["sans", "light", "book", "italic", "sans"]),
                  (w * 0.24, h * room[0], w * 0.76, h * room[1]), ink,
                  rng.choice([90, 90, -90]))
            mark = "#23211f" if light(band if style == 1 else s.base) else "#f2ece0"
            r = min(w * 0.2, 14)
            d.ellipse([w / 2 - r, h * 0.92 - r, w / 2 + r, h * 0.92 + r], outline=mark, width=3)
        else:
            # Ring file: clouded paper over board, white label, finger hole with a metal ring.
            cloud = noise.normal(0, 1, (h // 10 + 1, w // 10 + 1))
            grey = Image.fromarray(((cloud - cloud.min()) / np.ptp(cloud) * 255).astype(np.uint8))
            smooth = grey.resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(5))
            veins = np.abs(np.asarray(smooth, dtype=float) / 255 - 0.5)[..., None]
            tone = np.asarray(im, dtype=float)
            im = Image.fromarray(np.clip(tone + (0.05 - np.clip(veins, 0, 0.05)) / 0.05 * 34, 0, 255).astype(np.uint8))
            d = ImageDraw.Draw(im)
            d.rectangle([w * 0.13, h * 0.1, w * 0.87, h * 0.53], fill="#f1eee6", outline="#b9b4a8", width=3)
            d.rectangle([w * 0.13, h * 0.1, w * 0.87, h * 0.135], fill=s.base)
            words(im, s.title, "sans", (w * 0.3, h * 0.16, w * 0.62, h * 0.51), s.ink, 90)
            words(im, s.note, "italic", (w * 0.66, h * 0.17, w * 0.82, h * 0.5), "#3c4c74", 90)
            r, cy = w * 0.17, h * 0.7
            d.ellipse([w / 2 - r, cy - r, w / 2 + r, cy + r], fill="#c9ccd0", outline="#7e8287", width=4)
            d.ellipse([w / 2 - r * 0.72, cy - r * 0.72, w / 2 + r * 0.72, cy + r * 0.72], fill="#0c0c0d")
            d.rectangle([0, h - 14, w, h], fill="#a7abb0")
        # Weave or grain, wear at head and foot, and the roundness of the back.
        a = np.asarray(im, dtype=float) / 255
        grain = {"set": 0.05, "cloth": 0.065, "paper": 0.018, "file": 0.02}[s.kind]
        cell = 2 if s.kind == "cloth" else 3
        n = noise.normal(0, grain, (h // cell + 1, w // cell + 1)).repeat(cell, 0).repeat(cell, 1)[:h, :w, None]
        worn = noise.normal(0, 1, (h // 12 + 1, w // 12 + 1)).repeat(12, 0).repeat(12, 1)[:h, :w]
        yy, xx = np.mgrid[0:h, 0:w]
        rim = np.exp(-np.minimum(yy, h - 1 - yy) / 12.0) * np.clip(worn, 0, 1.5) * (0.28 if s.kind != "file" else 0.0)
        round_ = 1 - 0.34 * np.abs(2 * (xx + 0.5) / w - 1) ** 3.2 if s.kind != "file" else np.ones((h, w))
        a = np.clip((a * (1 + n) + (0.72 - a) * rim[..., None]) * round_[..., None], 0, 1)
        sheet.paste(Image.fromarray((a * 255).astype(np.uint8)), (s.x * UP, s.y * UP))
        # The neighbours in the picture must not shine through at the borders.
        edge = Image.fromarray((a[:, -1:] * 255).astype(np.uint8)).resize((2 * UP, h))
        sheet.paste(edge, ((s.x + s.w) * UP, s.y * UP))
    x, y, w, h = PAGES
    lines = 1 - np.abs(noise.normal(0, 0.09, w * UP // 2)).repeat(2)[None, :, None]
    paper = np.array([0.9, 0.85, 0.72])[None, None, :] * lines * (1 + noise.normal(0, 0.012, (h * UP, 1, 1)))
    sheet.paste(Image.fromarray((np.clip(paper, 0, 1) * 255).astype(np.uint8)), (x * UP, y * UP))
    small = sheet.resize((SIZE, SIZE), Image.LANCZOS)
    (folder / "tex").mkdir(parents=True, exist_ok=True)
    small.save(folder / "tex" / "kitaplar.png")
    (folder / "tex" / "kitaplar.json").write_text(json.dumps({"quality": 80}))


if __name__ == "__main__":
    paint(Path(sys.argv[1]))
