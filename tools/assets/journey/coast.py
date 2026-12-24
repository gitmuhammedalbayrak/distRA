"""The other shore of the strait, seen from the ferry: wooded hills, houses down to the water, a mosque, an old castle.

    <blender python> tools/assets/journey/coast.py <unpacked trees> <panorama> <out dir> <quality 0..1>

One strip that repeats after LENGTH, seen straight from the side like the strips of the sea (sea.py). It is far away: a
house is some twenty pixels wide, so only its shape and its windows count. The haze is added when the picture is packed.
x runs along the shore, y up from the water, z = 0 is the water's edge, the land lies at negative z.
"""

from __future__ import annotations

import math
import sys
from collections import defaultdict
from collections.abc import Sequence

import bpy
import land
import numpy as np
import stage
from kit import Piece, board, lathe, srgb
from mathutils import Matrix, Vector
from vehicle import SEA_EYE, SEA_NEAR

LENGTH, DISTANCE = 1000.0, 700.0
TOP, BOTTOM = -7.6, 0.60                 # edges of the picture under the horizon, in metres at SEA_NEAR
PX = 26                                  # pixels per such metre

Finish = tuple[str, float]
TILE: tuple[Finish, ...] = (("#8c4a33", 0.85), ("#9a5a3d", 0.85), ("#7d4632", 0.85))
WALLS: tuple[Finish, ...] = (("#e4ddcd", 0.8), ("#d9c7a2", 0.8), ("#cfa97a", 0.8), ("#e9e6dd", 0.8), ("#b9c2bd", 0.8), ("#d3b9a4", 0.8))
YALI: tuple[Finish, ...] = (("#7a3527", 0.75), ("#ece8dd", 0.75), ("#c4964c", 0.75), ("#8fa3a0", 0.75), ("#d8cdb6", 0.75), ("#6f4a35", 0.75))
PANE: Finish = ("#283136", 0.2)
STONE: Finish = ("#c9bfa9", 0.85)
LEAD: Finish = ("#8f9aa0", 0.45)
QUAY: Finish = ("#a59c8b", 0.9)
CASTLE: Finish = ("#a08d72", 0.95)


class Shore:
    def __init__(self) -> None:
        self.rng = np.random.default_rng(23)
        self.parts: dict[Finish, list[Piece]] = defaultdict(list)
        waves = [(k, self.rng.uniform(0.4, 1) / k ** 1.1, self.rng.uniform(0, 6.3), self.rng.uniform(0.004, 0.014), self.rng.uniform(0, 6.3)) for k in range(1, 15)]
        self.waves = waves
        self.taken: list[tuple[float, float, float]] = []            # x, z, radius of what stands there

    def height(self, x: float | np.ndarray, z: float | np.ndarray) -> np.ndarray:
        """Hills behind a narrow flat strip; they fit together after LENGTH."""
        x, z = np.asarray(x, dtype=float), np.asarray(z, dtype=float)
        along = sum(a * np.sin(math.tau * k * x / LENGTH + p) for k, a, p, _, _ in self.waves)
        rough = sum(a * np.sin(math.tau * k * x / LENGTH + p) * np.sin(q * z * 3 + r) for k, a, p, q, r in self.waves[3:])
        back = np.clip((-z - 16) / 330, 0, 1)
        rise = back ** 1.15 * (3 - 2 * back) / 1.0
        return 1.6 + rise * np.clip(50 + 13 * along + 9 * rough, 14, 82)

    def add(self, finish: Finish, piece: Piece) -> None:
        self.parts[finish].append(piece)

    def free(self, x: float, z: float, r: float) -> bool:
        return all((min(abs(x - a), LENGTH - abs(x - a))) ** 2 + (z - b) ** 2 > (r + c) ** 2 for a, b, c in self.taken)

    def house(self, x: float, z: float, w: float, d: float, floors: int, wall: Finish, turn: float = 0.0, foot: float | None = None) -> None:
        """Walls, rows of windows, a hipped roof with wide eaves."""
        self.taken.append((x, z, max(w, d) * 0.5))
        y = float(self.height(x, z)) - 1.0 if foot is None else foot
        h = floors * 3.1 + (1.4 if foot is None else 0.4)
        a, b = w / 2 + 0.7, d / 2 + 0.7
        rise = min(a, b) * 0.55
        ridge = max(0.0, a - b), max(0.0, b - a)
        v = [(-a, 0, b), (a, 0, b), (a, 0, -b), (-a, 0, -b), (-ridge[0], rise, ridge[1]), (ridge[0], rise, ridge[1]), (ridge[0], rise, -ridge[1]), (-ridge[0], rise, -ridge[1])]
        roof = Piece(v, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (3, 2, 1, 0)], [[(0, 0)] * 4] * 5)
        rows = [(wall, board((w, h, d), 0).at(0, h / 2, 0)), (TILE[int(self.rng.integers(3))], roof.at(0, h, 0))]
        n = max(2, round(w / 2.3))
        for floor in range(floors):
            up = h - 3.1 * (floors - floor) + 1.75
            rows += [(PANE, board((1.05, 1.7, 0.1), 0).at((i - (n - 1) / 2) * w / n, up, d / 2)) for i in range(n)]
        for finish, piece in rows:
            self.add(finish, piece.ry(turn).at(x, y, z))

    def dome(self, x: float, y: float, z: float, r: float, drum: float, flat: float = 0.82) -> None:
        """A dome of lead on a drum with windows."""
        self.add(STONE, lathe([(r * 1.04, 0), (r * 1.04, drum), (r * 1.1, drum + 0.15), (0, drum + 0.16)], 32).at(x, y, z))
        arc = [(r * math.cos(a), drum + 0.1 + r * flat * math.sin(a)) for a in np.linspace(0, math.pi / 2, 12)]
        self.add(LEAD, lathe(arc, 32).at(x, y, z))
        self.add(("#c9a24a", 0.3), lathe([(0.22, 0), (0.3, 0.8), (0.1, 1.2), (0.16, 1.7), (0.0, 2.6)], 8).at(x, y + drum + r * flat, z))
        for a in np.linspace(-1.3, 1.3, max(3, int(r * 1.2))):
            self.add(PANE, board((r * 0.13, drum * 0.55, 0.2), 0).at(0, 0, r * 1.04).ry(math.degrees(a)).at(x, y + drum * 0.5, z))

    def minaret(self, x: float, y: float, z: float, high: float) -> None:
        profile = [(1.9, 0), (1.9, high * 0.2), (1.25, high * 0.24)]
        for k in (0.56, 0.74):
            profile += [(1.2, high * (k - 0.03)), (2.0, high * k), (2.0, high * (k + 0.022)), (1.1, high * (k + 0.022))]
        self.add(STONE, lathe([*profile, (1.05, high * 0.84), (1.3, high * 0.85)], 14).at(x, y, z))
        self.add(LEAD, lathe([(1.35, high * 0.85), (0.0, high)], 14).at(x, y, z))

    def mosque(self, x: float, z: float) -> None:
        """Central dome with half domes around it, a court in front, four slender towers."""
        y = 2.2
        self.taken.append((x, z, 34))
        self.add(STONE, board((46, 13, 40), 0).at(x, y + 6.5, z))
        for row, count in ((3.4, 11), (8.6, 11)):
            for i in range(count):
                self.add(PANE, board((1.5, 3.0, 0.2), 0).at(x + (i - 5) * 3.9, y + row, z + 20))
        self.add(STONE, board((28, 9, 28), 0).at(x, y + 17, z))
        self.dome(x, y + 21.0, z, 11.6, 3.4)
        for dx, dz in ((-13, 0), (13, 0), (0, 13), (0, -13)):
            self.dome(x + dx, y + 13, z + dz, 8.6, 1.6, 0.85)
        for dx in (-19, 19):
            for dz in (-15, 15):
                self.dome(x + dx, y + 13, z + dz, 3.4, 1.3)
        for dx, high in ((-26, 56), (26, 56)):
            for dz in (-20, 20):
                self.minaret(x + dx, y, z + dz, high)
        for i in range(9):
            self.dome(x - 20 + i * 5, y + 6.4, z + 25, 2.2, 0.5)
        self.add(STONE, board((46, 6.4, 5), 0).at(x, y + 3.2, z + 24.5))

    def castle(self, x: float, z: float) -> None:
        """Three round towers on the slope and the walls between them."""
        towers = ((x, z, 11.5, 27), (x + 78, z - 62, 11.0, 27), (x + 62, z + 4, 9.5, 21), (x + 20, z - 58, 6.0, 15), (x + 34, z + 9, 5.0, 13))
        walls = ((0, 4), (4, 2), (0, 3), (3, 1), (1, 2))
        for tx, tz, r, h in towers:
            y = float(self.height(tx, tz)) - 3
            self.taken.append((tx, tz, r + 2))
            self.add(CASTLE, lathe([(r * 1.04, 0), (r, h), (r * 0.72, h), (r * 0.72, h + 5), (0, h + 5)], 28).at(tx, y, tz))
            for i in range(18):
                a = math.tau * i / 18
                self.add(CASTLE, board((1.6, 1.8, 0.9), 0).ry(90 - math.degrees(a)).at(tx + r * 0.95 * math.cos(a), y + h + 0.8, tz + r * 0.95 * math.sin(a)))
        for i, j in walls:
            (x0, z0, *_), (x1, z1, *_) = towers[i], towers[j]
            run = math.hypot(x1 - x0, z1 - z0)
            turn = -math.degrees(math.atan2(z1 - z0, x1 - x0))
            for k in np.arange(0.5, run / 3.0):
                t = k * 3.0 / run
                px, pz = x0 + (x1 - x0) * t, z0 + (z1 - z0) * t
                y = float(self.height(px, pz))
                self.taken.append((px, pz, 2.5))
                self.add(CASTLE, board((3.05, 12, 2.6), 0).ry(turn).at(px, y + 3.0, pz))
                self.add(CASTLE, board((1.6, 1.4, 1.0), 0).ry(turn).at(px, y + 9.6, pz))

    def palace(self, x: float, z: float) -> None:
        """Long white front on the water with a taller middle."""
        white: Finish = ("#ebe7db", 0.7)
        for dx, w, floors in ((-39, 48, 2), (0, 30, 3), (39, 48, 2)):
            self.house(x + dx, z, w, 20 if floors == 3 else 15, floors, white, foot=1.8)
        for i in range(8):
            self.add(white, lathe([(0.55, 0), (0.5, 9.2), (0.8, 9.8)], 8).at(x - 12.6 + i * 3.6, 1.8, z + 11.6))
        self.add(white, board((28.5, 1.6, 3.2), 0).at(x, 12.2, z + 11))


def build(shore: Shore, trees: land.Things) -> None:
    rng = shore.rng
    shore.castle(95.0, -52.0)
    shore.mosque(352.0, -46.0)
    shore.palace(842.0, -18.0)
    # Wooden mansions right on the water, shoulder to shoulder with gardens between them.
    x = 8.0
    while x < LENGTH - 8:
        w = float(rng.uniform(9, 19))
        if shore.free(x + w / 2, -11, w / 2) and rng.uniform() < 0.62:
            shore.house(x + w / 2, -11, w, float(rng.uniform(9, 13)), int(rng.integers(2, 4)), YALI[int(rng.integers(len(YALI)))], foot=1.6)
        x += w + float(rng.uniform(1.5, 9))
    # Two quarters climb the slope; single houses stand between the trees elsewhere.
    for middle, wide, count, high in ((330, 175, 210, 190), (640, 120, 120, 150), (500, 480, 60, 230)):
        for _ in range(count * 3):
            x, back = float(rng.normal(middle, wide * 0.55)) % LENGTH, float(rng.uniform(0, 1) ** 1.3)
            z = -30 - back * high
            w = float(rng.uniform(8, 15))
            if count and shore.free(x, z, w * 0.42):
                shore.house(x, z, w, float(rng.uniform(8, 11)), int(rng.integers(1, 4)), WALLS[int(rng.integers(len(WALLS)))], float(rng.uniform(-22, 22)))
                count -= 1
    kinds = (("cinar", 0.4), ("cam", 0.24), ("servi", 0.13), ("zeytin", 0.14), ("erguvan", 0.09))
    names, share = [k for k, _ in kinds], [s for _, s in kinds]
    for _ in range(5200):
        x, z = float(rng.uniform(0, LENGTH)), -float(rng.uniform(17, 380))
        if shore.free(x, z, 1.5):
            tree(trees, shore, names[int(rng.choice(len(names), p=share))], x, z, rng)
    # Plane trees and cypresses at the mosque and along the quay.
    for x in (308, 316, 389, 397, 404, 742, 755, 768, 918, 930, 944):
        tree(trees, shore, "servi" if x % 3 else "cinar", x, -12 - float(rng.uniform(0, 5)), rng, 1.25)


def tree(trees: land.Things, shore: Shore, kind: str, x: float, z: float, rng: np.random.Generator, size: float = 1.0) -> None:
    k = size * float(rng.uniform(0.9, 1.5))
    trees.put(trees.mesh(f"{kind}_leaf"), x, z, float(rng.uniform(0, math.tau)), k, float(shore.height(x, z)) - 0.4)
    trees.put(trees.mesh(f"{kind}_bark"), x, z, 0.0, k, float(shore.height(x, z)) - 0.4)


def terrain(shore: Shore) -> None:
    x, z = np.linspace(-LENGTH * 0.1, LENGTH * 1.1, 361), np.linspace(-420, 0, 90)
    gx, gz = np.meshgrid(x, z)
    v = np.stack([gx, shore.height(gx, gz), gz], -1).reshape(-1, 3)
    n = len(x)
    f = np.array([(r * n + c, r * n + c + 1, (r + 1) * n + c + 1, (r + 1) * n + c) for r in range(len(z) - 1) for c in range(n - 1)])[:, ::-1]
    mesh = land.make_mesh("hills", v, f, None, None, land.surface("hills", "nature/grass", 45, (0.62, 0.72, 0.42), vary=0.45))
    mesh.shade_smooth()
    bpy.context.scene.collection.objects.link(bpy.data.objects.new("hills", mesh))
    stage.solid("quay", [board((LENGTH * 1.3, 3.0, 4), 0).at(LENGTH / 2, 0.3, 0)], stage.finish(srgb(QUAY[0]), QUAY[1], 0.0))


def link(objects: Sequence[bpy.types.Object]) -> None:
    """The houses once more on both sides, so that the ends of the strip fit together."""
    for obj in objects:
        for k in (-1, 1):
            twin = bpy.data.objects.new(obj.name, obj.data)
            twin.matrix_world = Matrix.Translation(Vector((k * LENGTH, 0, 0)))
            bpy.context.scene.collection.objects.link(twin)


def draw(unpacked: str, panorama: str, out: str, quality: float) -> None:
    if stage.done(f"{out}/coast.png"):
        return
    scene = stage.reset(max(8, round(32 * quality)))
    stage.daylight(scene, panorama, sky=1.0, sun=4.4)
    strip = land.Strip(DISTANCE, LENGTH, TOP, BOTTOM, PX, terrain)
    shore = Shore()
    build(shore, land.Things(strip, unpacked))
    terrain(shore)
    link([stage.solid("shore", pieces, stage.finish(srgb(color), rough, 0.0)) for (color, rough), pieces in shore.parts.items()])
    scale = SEA_NEAR / DISTANCE
    k = max(0.5, quality)
    size = (round(LENGTH * scale * PX * k) + 2 * land.EDGE, round((BOTTOM - TOP) * PX * k))
    wide = LENGTH * size[0] / (size[0] - 2 * land.EDGE)
    stage.camera(scene, (LENGTH / 2, SEA_EYE - (TOP + BOTTOM) / 2 / scale, 0), 0, 0.5, wide, size)
    stage.render(f"{out}/coast.png")
    print("coast", size, len(shore.taken), flush=True)


if __name__ == "__main__":
    draw(sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4]))
