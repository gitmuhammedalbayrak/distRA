"""Things on walls and floors: pictures, the task board, the clock; the plant and the carpets have their own files."""

from __future__ import annotations

import math
from collections.abc import Sequence

import bpy
import carpets  # noqa: F401  (registers its models)
import foliage  # noqa: F401
import numpy as np
from arcade import hall
from joinery import BRASS, CLEAR, PLAIN
from kit import Model, Piece, board, far, lathe, loft, panel, slab, tube
from pictures import load_photo, rect, save_drawing, save_picture, shrink, text
from registry import cache_dir, model, source


def moulding(w: float, h: float, profile: Sequence[tuple[float, float]]) -> Piece:
    """Picture frame around an opening of w x h, mitred at the corners.

    profile: (distance from the opening, height toward the viewer) from the inner edge over the front to the outer edge.
    """
    corners = ((-1, -1), (1, -1), (1, 1), (-1, 1))
    v = [(sx * (w / 2 + a), sy * (h / 2 + a), z) for a, z in profile for sx, sy in corners]
    run = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(np.array(profile), axis=0).T))])
    f, uv = [], []
    for k in range(len(profile) - 1):
        for i in range(4):
            j = (i + 1) % 4
            f.append((k * 4 + i, (k + 1) * 4 + i, (k + 1) * 4 + j, k * 4 + j))
            half = [(w if i % 2 == 0 else h) / 2 + profile[q][0] for q in (k, k + 1)]
            uv.append([(-half[0], run[k]), (-half[1], run[k + 1]), (half[1], run[k + 1]), (half[0], run[k])])
    return Piece(v, f, uv)


# ---------------------------------------------------------------- pictures

def framed_picture(m: Model, slot: str, opening: tuple[float, float], profile: Sequence[tuple[float, float]],
                   picture_z: float, frame: str = "p:wood") -> None:
    w, h = opening
    m.add(moulding(w, h, profile), frame)
    m.add(panel(w + 0.004, h + 0.004).at(0, 0, picture_z), slot)


@model("tablo-manzara", shadow=64)
def landscape(m: Model) -> None:
    """Oil painting of the Bosporus near Beykoz (Antoine van der Steen, about 1775), its deep frame gilded inside."""
    back, rail = -m.d / 2, 0.092
    w, h = m.w - 2 * rail, m.h - 2 * rail
    if not far():
        photo = load_photo(source("tablo", "beykoz.jpg"))
        rows, cols = photo.shape[:2]
        keep = round(cols * h / w)
        photo = photo[rows - keep - 8:rows - 8]  # some sky less
        save_picture("tablo-manzara", shrink(photo, 1024, round(1024 * h / w)), quality=90)
    slip = [(0, back + 0.03), (0.002, back + 0.034), (0.012, back + 0.036), (0.016, back + 0.034)]  # gilded
    outer = [(0.016, back + 0.03), (0.017, back + 0.043), (0.021, back + 0.046), (0.026, back + 0.044),
             (0.03, back + 0.04), (0.045, back + 0.043), (0.058, back + 0.052), (0.066, back + 0.062),
             (0.074, back + 0.066), (0.084, back + 0.065), (0.09, back + 0.058), (rail, back + 0.05), (rail, back)]
    if far():
        slip = [slip[0], (0.016, back + 0.036)]
        outer = [slip[1], (0.03, back + 0.042), (0.074, back + 0.066), (rail, back + 0.058), (rail, back)]
    framed_picture(m, "t:tablo-manzara.webp;r=0.2", (w, h), outer, back + 0.031)
    m.add(moulding(w, h, slip), "c:#b58e4c;r=0.36;m=1")


@model("tablo-teknoloji", shadow=64)
def technology(m: Model) -> None:
    """Backlit print in a slim metal frame."""
    back, rail = -m.d / 2, 0.016
    w, h = m.w - 2 * rail, m.h - 2 * rail
    # takes some minutes; delete the file to render it anew
    if not (cache_dir() / "tex" / "tablo-teknoloji.png").exists():
        save_picture("tablo-teknoloji", hall(1024, round(1024 * h / w)), quality=84)
    profile = [(0, back + 0.036), (0.002, back + 0.05), (rail - 0.002, back + 0.05), (rail, back + 0.048), (rail, back)]
    framed_picture(m, "t:tablo-teknoloji.webp;e=0.75;r=0.18", (w, h), profile, back + 0.038, "p:metal")


SERIF = "/usr/share/fonts/truetype/crosextra/Caladea-Bold.ttf"


def lettering(words: str, tall: float, thick: float) -> Piece:
    """Raised letters facing +z, centred on x with their feet on y = 0; tall: height of a capital."""
    text_data = bpy.data.curves.new("words", "FONT")
    text_data.body, text_data.font = words, bpy.data.fonts.load(SERIF)
    text_data.align_x, text_data.size = "CENTER", tall / 0.64
    text_data.resolution_u, text_data.bevel_resolution = 1 if far() else 3, 0
    text_data.extrude, text_data.bevel_depth, text_data.offset = thick / 2, thick * 0.25, -thick * 0.2
    ob = bpy.data.objects.new("words", text_data)
    bpy.context.scene.collection.objects.link(ob)
    mesh = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    faces = [tuple(p.vertices) for p in mesh.polygons if p.normal.z > (0.9 if far() else -0.9)]
    piece = Piece([tuple(v.co) for v in mesh.vertices], faces, [[(0, 0)] * len(f) for f in faces])
    bpy.data.objects.remove(ob)
    return piece.at(0, 0, -float(piece.v[:, 2].min()))


def strap(path: Sequence[tuple[float, float, float]], half: float, tall: float, bevel: float) -> Piece:
    """Closed flat band along points in the plane of the wall, with mitred corners; z of a point lifts the band."""
    p = np.array(path, dtype=float)
    ahead = np.roll(p, -1, 0)[:, :2] - p[:, :2]
    ahead /= np.linalg.norm(ahead, axis=1)[:, None]
    before = np.roll(ahead, 1, 0)
    side = np.stack([ahead[:, 1] + before[:, 1], -ahead[:, 0] - before[:, 0]], 1)
    side /= np.linalg.norm(side, axis=1)[:, None]
    side /= np.abs(side[:, :1] * ahead[:, 1:] - side[:, 1:] * ahead[:, :1])  # the corner is wider than the band
    section = [(-half, -0.004), (half, -0.004), (half, tall - bevel), (half - bevel, tall), (-half + bevel, tall),
               (-half, tall - bevel)]
    rings = [np.array([(x + a * sx, y + a * sy, z + b) for a, b in section])
             for (x, y, z), (sx, sy) in zip(p, side, strict=True)]
    return loft(rings, caps=False, closed=True).flip()


def woven_square(r: float, turn: float, lift: float) -> list[tuple[float, float, float]]:
    """Square with corners at distance r whose sides pass over the first and under the second band they meet."""
    corner = [np.array([r * math.sin(math.radians(turn + 90 * k)), r * math.cos(math.radians(turn + 90 * k))])
              for k in range(5)]
    out = []
    for a, b in zip(corner, corner[1:], strict=False):
        for t, z in ((0, 0), (0.17, lift), (0.4, lift), (0.6, -lift), (0.83, -lift)):
            x, y = a + (b - a) * t
            out.append((float(x), float(y), z))
    return out


def laurel(size: float) -> Piece:
    """Leaf lying on the wall, stalk in the origin, tip toward +y, with a ridge along the middle."""
    if far():
        flat = [(0, 0, 0.002), (0.2 * size, 0.5 * size, 0.002), (0, size, 0.002), (-0.2 * size, 0.5 * size, 0.002)]
        return Piece(flat, [(0, 1, 2, 3)], [[(0, 0)] * 4])
    rim = [(0, 0), (0.17, 0.25), (0.21, 0.52), (0.13, 0.8), (0, 1), (-0.13, 0.8), (-0.21, 0.52), (-0.17, 0.25)]
    v = [(x * size, y * size, 0.001) for x, y in rim] + [(0, 0.3 * size, 0.15 * size), (0, 0.72 * size, 0.13 * size)]
    f = [(0, 1, 8), (1, 2, 9, 8), (2, 3, 9), (3, 4, 9), (4, 5, 9), (5, 6, 9), (6, 7, 8, 9), (7, 0, 8)]
    return Piece(v, f, [[(0, 0)] * len(x) for x in f])


@model("tablo-arma", shadow=64)
def emblem(m: Model) -> None:
    """Arms of distRA in brass on dark velvet: an eight-pointed Seljuk star whose corners are the nodes of a network."""
    back, rail = -m.d / 2, 0.07
    w, h = m.w - 2 * rail, m.h - 2 * rail
    profile = [(0, back + 0.022), (0.002, back + 0.034), (0.012, back + 0.037), (0.016, back + 0.034),
               (0.03, back + 0.036), (0.05, back + 0.05), (0.062, back + 0.052), (rail, back + 0.044), (rail, back)]
    m.add(moulding(w, h, profile if not far() else [profile[0], profile[5], profile[7], profile[8]]), "p:wood")
    face, y = back + 0.022, 0.072
    m.add(panel(w + 0.004, h + 0.004).at(0, 0, face), "m:fabric.velvet#141c33", wander=False)

    def on(p: Piece, dx: float = 0.0, dy: float = 0.0, z: float = 0.0, crease: float = 40) -> None:
        m.add(p.at(dx, y + dy, face + z), BRASS, crease=crease)

    r = 0.172
    for turn in (0, 45):
        path = woven_square(r, turn, 0.0032)
        on(strap(path[::5] if far() else path, 0.0105, 0.012, 0.003), z=0.004, crease=30)
    boss = [(0.052, 0), (0.052, 0.006), (0.047, 0.011), (0.041, 0.011), (0.037, 0.007), (0.034, 0.013), (0.022, 0.022),
            (0.009, 0.026), (0, 0.0265)]
    on(lathe(boss, 28).rx(90))
    ball = [(0.0125, 0), (0.0125, 0.006), (0.0098, 0.013), (0.0045, 0.0165), (0, 0.017)]
    for k in range(8):
        a = math.radians(45 * k)
        on(lathe(ball, 12).rx(90), r * 1.12 * math.sin(a), r * 1.12 * math.cos(a))
        on(board((0.0055, 0.068, 0.005), 0.0012, "y", skip="-z").at(0, 0.084, 0.0025).rz(-45 * k - 22.5))
    arc = 0.253
    for side in (-1, 1):
        def at(deg: float, reach: float, side: int = side) -> tuple[float, float]:
            return side * reach * math.sin(math.radians(deg)), reach * math.cos(math.radians(deg))
        on(tube([(*at(d, arc), 0.004) for d in np.linspace(176, 48, 18)], 0.0036, 5, caps=False), crease=60)
        for k, deg in enumerate(np.linspace(171, 50, 15)):
            for lean, reach in ((34, arc - 0.003), (-34, arc + 0.003)):  # inside and outside of the stem
                leaf = laurel(0.05 - 0.0007 * k).rx(12).rz(side * (90 - float(deg) + lean))
                on(leaf, *at(float(deg), reach), z=0.004, crease=25)
        on(laurel(0.046).rx(12).rz(side * (90 - 48)), *at(48, arc), z=0.004, crease=25)
    on(lettering("distRA", 0.062, 0.009), 0, -0.352, crease=35)


# ---------------------------------------------------------------- task board

def marker(color: str) -> list[tuple[Piece, str]]:
    """Whiteboard pen lying along x: white barrel, coloured cap and end."""
    parts = (([(0, 0), (0.0062, 0.0006), (0.0066, 0.004), (0.0066, 0.012)], color),
             ([(0.0063, 0.012), (0.0063, 0.074)], "#eceef0"),
             ([(0.0063, 0.074), (0.0071, 0.0745), (0.0069, 0.112), (0.0058, 0.116), (0, 0.1165)], color))
    return [(lathe(profile, 12).rz(90).at(0.058, 0, 0), tone) for profile, tone in parts]


@model("gorev-panosu", shadow=64)
def task_board(m: Model) -> None:
    """Whiteboard in a wooden frame with pens on its tray; the program draws the cards on the mesh "pano-yuz"."""
    back, rail, slip = -m.d / 2, 0.034, 0.007
    w, h = m.w - 2 * rail, m.h - 2 * rail
    face = back + 0.014
    # Flat slopes lead down to the white: the sides of steps would be broken hairlines from across the room.
    frame = [(slip, face + 0.004), (slip + 0.004, face + 0.011), (slip + 0.009, face + 0.0155),
             (slip + 0.014, back + 0.031), (rail - 0.004, back + 0.031), (rail, back + 0.027), (rail, back)]
    if far():
        frame = [frame[0], frame[2], (rail, back + 0.031), frame[-1]]
    m.add(moulding(w, h, frame), "p:wood")
    m.add(moulding(w, h, [(-0.0005, face), (slip, face + 0.0045)]), PLAIN, "#b4b7ba")
    m.add(panel(w + 0.002, h + 0.002).at(0, 0, face), "c:#f1f3f2;r=0.3", name="pano-yuz")
    y, front, long = -h / 2 - 0.012, back + 0.031, 0.62
    tray = [(front - 0.002, y - 0.009), (front + 0.006, y - 0.009), (front + 0.03, y - 0.004),
            (front + 0.041, y - 0.003), (front + 0.043, y - 0.001), (front + 0.043, y + 0.0055),
            (front + 0.0415, y + 0.0055), (front + 0.04, y - 0.001), (front + 0.006, y - 0.001),
            (front + 0.004, y + 0.007), (front - 0.002, y + 0.007)]
    ends = [np.array([(x, yy, z) for z, yy in tray]) for x in (-long / 2, long / 2)]
    m.add(loft(ends).flip(), "c:#ffffff;r=0.36;m=1", "#b9bcc0", crease=30)
    for x, turn, color in ((0.2, 2, "#1d1e21"), (0.066, -3, "#1f4e9c"), (-0.066, 1, "#b3261e")):
        for part, tone in marker(color):
            m.add(part.ry(turn).at(x, y + 0.0062, front + 0.021), PLAIN, tone)
    m.add(board((0.094, 0.013, 0.031), 0.0025, "x").ry(4).at(-0.225, y + 0.0165, front + 0.022), PLAIN, "#2b3f5c")
    m.add(board((0.09, 0.011, 0.028), 0.001, "x").ry(4).at(-0.225, y + 0.0047, front + 0.022), PLAIN, "#8d9096")
    # spare magnets in the corner that the cards leave free
    for i, color in enumerate(("#b3261e", "#1f4e9c", "#e0a92e", "#2f7d55")):
        button = lathe([(0.0105, 0), (0.0105, 0.004), (0.0092, 0.0062), (0, 0.0068)], 18)
        m.add(button.rx(90).at(w / 2 - 0.02, h / 2 - 0.02 - 0.029 * i, face), PLAIN, color)


# ---------------------------------------------------------------- clock

def dial(size: int) -> str:
    """Face of the wall clock with upright numerals."""
    c = size / 2
    out = [rect(0, 0, size, size, "#f4f1e8")]
    for i in range(60):
        a = math.pi * i / 30
        r0, r1 = c * (0.86 if i % 5 else 0.82), c * 0.915
        x0, y0, x1, y1 = (c + v for r in (r0, r1) for v in (r * math.sin(a), -r * math.cos(a)))
        out.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x1:.1f}" y2="{y1:.1f}" stroke="#23262b" '
                   f'stroke-width="{size * (0.0045 if i % 5 else 0.012):.1f}"/>')
    for i in range(1, 13):
        a = math.pi * i / 6
        s = size * 0.088
        out.append(text(c + c * 0.68 * math.sin(a), c - c * 0.68 * math.cos(a) + s * 0.36, str(i), s, "#23262b",
                        "Inter", "middle", 600))
    out.append(text(c, c + c * 0.34, "distRA", size * 0.042, "#5b6068", "Inter", "middle", 600))
    return "".join(out)


@model("ek-saat", (0.32, 0.05, 0.32), "wall", shadow=64)
def wall_clock(m: Model) -> None:
    """Round office clock. The hands are meshes of their own ("akrep", "yelkovan") that turn around the middle; as built
    both show 12."""
    back = -m.d / 2
    if not far():
        save_drawing("saat", 512, 512, dial(512), quality=82)

    def on_wall(p: Piece, z: float = 0) -> Piece:
        return p.rx(90).at(0, 0, back + z)

    seg = 70 if far() else 48  # of which the kit keeps 28
    ring = [(0.15, 0), (0.158, 0.004), (0.16, 0.02), (0.157, 0.033), (0.152, 0.0375), (0.148, 0.036), (0.146, 0.03),
            (0.145, 0.022)]
    m.add(on_wall(lathe(ring, seg)), "p:metal")
    disc = on_wall(lathe([(0.146, 0.022), (0, 0.022)], seg))
    disc.uv = [[(0.5 + p[0] / 0.292, 0.5 + p[1] / 0.292) for p in disc.v[list(ids)]] for ids in disc.f]
    m.add(disc, "t:saat.webp;r=0.13")
    hands = (("akrep", 0.074, 0.0085, 0.0246), ("yelkovan", 0.112, 0.006, 0.0262))
    for name, long, wide, z in hands:
        outline = [(-wide * 0.6, 0.022), (wide * 0.6, 0.022), (wide / 2, -long * 0.9), (0, -long),
                   (-wide / 2, -long * 0.9)]
        m.add(on_wall(slab(outline, [(0, 0), (0, 0.0012)], bottom=False), z), "c:#ffffff;r=0.3", "#17181b", name=name)
    axle = lathe([(0.0075, 0), (0.0075, 0.004), (0.005, 0.0055), (0, 0.0055)], 16)
    m.add(on_wall(axle, 0.0245), "c:#ffffff;r=0.3", "#17181b")
    if not far():
        m.add(on_wall(lathe([(0.1465, 0.0315), (0.11, 0.0345), (0.06, 0.0362), (0, 0.037)], seg)), CLEAR)
