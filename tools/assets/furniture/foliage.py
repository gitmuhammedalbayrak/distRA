"""Pot plant from scanned leaves (Calathea orbifolia of Poly Haven, CC0): the blades are cut out of the scan, made
lighter and set on new stalks, so that the plant is as dense, as wide and as tall as the catalogue wants it.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import bpy
import numpy as np
from joinery import PLAIN
from kit import Model, Piece, far, lathe, spline, tube
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree
from pictures import load_photo, save_picture, shrink
from registry import model, source

SCAN = "calathea_orbifolia_01"
LEAF = "t:bitki.webp;n=bitki-n.webp;r=0.46;ds"
STALK = 0.92                                        # u of the stalks in the picture


def read_scan(folder: Path, name: str) -> list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]]:
    """Connected parts of all meshes: positions, normals, uv (v up) and triangles."""
    doc = json.loads((folder / f"{name}.gltf").read_text())
    blob = (folder / f"{name}.bin").read_bytes()
    kinds = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}

    def data(i: int) -> np.ndarray:
        a = doc["accessors"][i]
        start = doc["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)
        n = width[a["type"]]
        return np.frombuffer(blob, kinds[a["componentType"]], a["count"] * n, start).reshape(-1, n)

    out = []
    for mesh in doc["meshes"]:
        prim = mesh["primitives"][0]
        pos, nrm, uv = (data(prim["attributes"][k]).astype(float) for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
        tri = data(prim["indices"]).reshape(-1, 3).astype(int)
        _, weld = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_inverse=True)
        weld = weld.reshape(-1)
        label, corner = np.arange(weld.max() + 1), weld[tri]
        while True:  # the smallest number wins in every triangle until nothing changes
            new = label.copy()
            np.minimum.at(new, corner.reshape(-1), np.repeat(label[corner].min(1), 3))
            new = new[new]
            if (new == label).all():
                break
            label = new
        part = label[weld]
        for p in np.unique(part):
            t = tri[part[tri[:, 0]] == p]
            used, index = np.unique(t, return_inverse=True)
            out.append((pos[used], nrm[used], np.stack([uv[used][:, 0], 1 - uv[used][:, 1]], 1), index.reshape(-1, 3)))
    return out


def lighter(pos: np.ndarray, uv: np.ndarray, tri: np.ndarray, count: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The same surface with about `count` triangles; one uv per corner."""
    _, first, weld = np.unique(np.round(pos / 1e-5).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    weld = weld.reshape(-1)
    mesh = bpy.data.meshes.new("leaf")
    mesh.from_pydata(pos[first].tolist(), [], weld[tri].tolist())
    layer = mesh.uv_layers.new(name="uv")
    corner = np.array([v for t in mesh.polygons for v in t.vertices])
    if len(corner) != tri.size:
        raise ValueError("the scan has degenerate triangles")
    layer.data.foreach_set("uv", uv[tri.reshape(-1)].astype(np.float32).ravel())
    ob = bpy.data.objects.new("leaf", mesh)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("d", "DECIMATE")
    mod.ratio = count / len(tri)
    done = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    done.calc_loop_triangles()
    v = np.array([x.co for x in done.vertices])
    f = np.array([t.vertices for t in done.loop_triangles])
    c = np.array([[done.uv_layers[0].data[i].uv for i in t.loops] for t in done.loop_triangles])
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(mesh)
    return v, f, c


@lru_cache(maxsize=2)
def blades(count: int) -> list[Piece]:
    """Leaf blades lying flat: stalk end in the origin, tip toward +z, upper side up."""
    parts = read_scan(source(SCAN), SCAN)
    leaves = [p for p in parts if np.ptp(p[2][:, 0]) > 0.2 and np.ptp(p[2][:, 1]) > 0.2 and len(p[3]) < 500]
    stalks = [p for p in parts if min(np.ptp(p[2][:, 0]), np.ptp(p[2][:, 1])) < 0.05]
    out = []
    for pos, nrm, uv, tri in leaves:
        ends = [s[0][s[0][:, 1] > s[0][:, 1].max() - 0.004].mean(0) for s in stalks]
        near = [float(np.linalg.norm(pos - e, axis=1).min()) for e in ends]
        root = pos[int(np.linalg.norm(pos - ends[int(np.argmin(near))], axis=1).argmin())]
        along = pos[int(np.linalg.norm(pos - root, axis=1).argmax())] - root
        size = float(np.linalg.norm(along))
        if size < 0.11:
            continue
        along /= size
        up = nrm.mean(0)
        up -= along * (up @ along)
        up /= np.linalg.norm(up)
        turn = np.stack([np.cross(up, along), up, along])  # rows: new x, y, z
        v, f, c = lighter(pos, uv, tri, count)
        tree = KDTree(len(pos))
        for i, p in enumerate(pos):
            tree.insert(p, i)
        tree.balance()
        n = np.array([nrm[tree.find(p)[1]] for p in v])
        leaf = Piece((v - root) @ turn.T / size, f.tolist(), c.tolist())
        leaf.nrm = n @ turn.T
        out.append(leaf)
    return out


def leaf_pictures() -> None:
    """The leaves of the scan, as bright as in a room with windows, and their relief."""
    folder = source(SCAN, "textures")
    colour = shrink(load_photo(folder / f"{SCAN}_diff_1k.jpg"), 768, 768)
    save_picture("bitki", np.clip(1.32 * colour ** 0.94, 0, 1), quality=84)
    save_picture("bitki-n", shrink(load_photo(folder / f"{SCAN}_nor_gl_1k.jpg"), 512, 512), quality=76)


def on_stalk(p: Piece, start: float, pace: float) -> Piece:
    """Lays a tube on the strip of the picture that shows a stalk, brown at the foot and green further up."""
    p.uv = [[(STALK + 0.4 * around, start + pace * along) for along, around in c] for c in p.uv]
    return p


def stalk(path: np.ndarray, thick: float, thin: float) -> Piece:
    p = tube(path, np.linspace(thick, thin, len(path)), 3 if far() else 4, caps=False)
    return on_stalk(p, 0.48, 0.75)


def shade(light: float, warm: float) -> str:
    """Tint of a leaf: light 0..1, warm 0 = bluish old leaf, 1 = yellowish young one."""
    rgb = light * (np.array([0.84, 0.95, 0.9]) * (1 - warm) + np.array([1.0, 1.0, 0.82]) * warm)
    return "#" + "".join(f"{round(255 * min(1.0, float(c))):02x}" for c in rgb)


def facing(turn: float, pitch: float = 0) -> np.ndarray:
    """Direction with this compass angle and height above the horizon, in degrees."""
    a, p = math.radians(turn), math.radians(pitch)
    return np.array([math.sin(a) * math.cos(p), math.sin(p), math.cos(a) * math.cos(p)])


@dataclass
class Leaf:
    kind: int
    size: float
    turn: float
    pitch: float
    roll: float
    root: np.ndarray       # where the stalk ends and the blade begins
    age: float             # 0 = young, on top; 1 = old, over the rim of the pot

    def blade(self, triangles: int) -> Piece:
        kinds = blades(triangles)
        p = kinds[self.kind % len(kinds)].copy().scale(self.size)
        return (p.scale(-1, 1, 1) if self.kind % 2 else p).rz(self.roll).rx(-self.pitch).ry(self.turn).at(*self.root)


def suggestion(rng: np.random.Generator, i: int, count: int) -> Leaf:
    """A place for leaf i: like shingles on a dome, upright on top and hanging at the bottom."""
    age = (i + 0.5) / count
    inner = i % 4 == 1                              # some blades stand deeper, that hides the stalks
    polar = math.acos(0.95 - 1.46 * age) + float(rng.uniform(-0.12, 0.12))
    turn = i * 137.508 + float(rng.uniform(-20, 20))
    size = (0.15 + 0.055 * math.sin(math.pi * min(1.0, 0.2 + age))) * float(rng.uniform(0.88, 1.06))
    pitch = 34 - 100 * (polar / 2.05) ** 0.85 + float(rng.uniform(-12, 12)) + (14 if inner else 0)
    deep = float(rng.uniform(0.56, 0.7)) if inner else float(rng.uniform(0.92, 1.04))
    high = 0.51 + (0.32 if polar < math.pi / 2 else 0.24) * math.cos(polar) * deep
    root = facing(turn) * 0.174 * math.sin(polar) * deep + [0, high, 0] - facing(turn, pitch) * size * 0.5
    return Leaf(i * 7 + 2, size, turn, pitch, float(rng.uniform(-18, 18)), root, age)


@lru_cache(maxsize=1)
def crown(count: int, triangles: int) -> list[Leaf]:
    """All blades. Each is tried in several places and stays where it cuts through the fewest others; in the next rounds
    those that still cut through one look for a better place.
    """
    rng = np.random.default_rng(11)
    placed: dict[int, tuple[Leaf, BVHTree]] = {}

    def cuts(tree: BVHTree, i: int) -> int:
        return sum(len(tree.overlap(other)) for k, (_, other) in placed.items() if k != i)

    for sweep in range(25):
        for i in range(count):
            least = cuts(placed[i][1], i) if sweep else math.inf
            for _ in range(30):
                if not least:
                    break
                leaf = suggestion(rng, i, count)
                p = leaf.blade(triangles)
                tree = BVHTree.FromPolygons([tuple(v) for v in p.v], [tuple(f) for f in p.f])
                n = cuts(tree, i)
                if n < least:
                    least, placed[i] = n, (leaf, tree)
    return [placed[i][0] for i in range(count)]


@model("bitki", reach=0.3)
def potted_plant(m: Model) -> None:
    """Calathea in a round pot. The pot takes the finish: glazed, or wood for the wood finishes."""
    if not far():
        leaf_pictures()
    rng = np.random.default_rng(5)
    tall, rim = 0.292, 0.146
    glazed = [(0, 0.014), (0.088, 0.014), (0.098, 0.017), (0.107, 0.026), (0.114, 0.045), (0.124, 0.11), (0.135, 0.19),
              (rim - 0.002, tall - 0.006), (rim, tall - 0.002), (rim - 0.002, tall), (rim - 0.007, tall),
              (rim - 0.0095, tall - 0.003), (rim - 0.012, tall - 0.045)]
    m.add(lathe(glazed[1::4] + [(rim - 0.004, tall), glazed[-1]] if far() else glazed, 40, "y"), "p:wood")
    saucer = [(0, 0), (0.128, 0), (0.142, 0.012), (0.144, 0.0165), (0.141, 0.0165), (0.128, 0.006), (0.1, 0.006)]
    m.add(lathe(saucer[1::2] + saucer[-1:] if far() else saucer, 36), PLAIN, "#8a6446")
    soil = tall - 0.03
    potting_soil(m, rng, soil)

    up = np.array([0.0, 1.0, 0.0])
    for i, leaf in enumerate(crown(38, 106)):
        young = max(0.0, 0.9 - 1.3 * leaf.age)
        m.add(leaf.blade(14 if far() else 106), LEAF,
              shade(0.98 - 0.16 * leaf.age + float(rng.uniform(-0.05, 0.04)), young + float(rng.uniform(0, 0.25))))
        if far() and i % 3:
            continue
        out, ahead = facing(leaf.turn), facing(leaf.turn, leaf.pitch)
        lean = facing(leaf.turn + float(rng.uniform(-60, 60)))
        foot = lean * float(rng.uniform(0.012, 0.07)) + up * (soil + 0.004)
        span = float(np.linalg.norm(leaf.root - foot))
        path = spline([foot, foot + (up + lean * 0.2) * span * 0.42, leaf.root - (up * 0.86 + out * 0.5) * span * 0.2,
                       leaf.root, leaf.root + ahead * 0.014], 3 if far() else 7)
        m.add(stalk(path, 0.0034, 0.0021), LEAF, shade(float(rng.uniform(0.6, 0.88)), float(rng.uniform(0.2, 0.7))))
    if not far():
        for turn, high in ((40, 0.86), (215, 0.8)):  # new leaves, still rolled up
            out = facing(turn)
            path = spline([out * 0.012 + up * soil, out * 0.02 + up * (high - 0.24), out * 0.034 + up * (high - 0.13),
                           out * 0.042 + up * (high - 0.05), out * 0.05 + up * high], 11)
            new = tube(path, np.interp(np.linspace(0, 1, len(path)), [0, 0.45, 0.6, 0.8, 1],
                                       [0.0032, 0.0028, 0.0075, 0.0068, 0.0006]), 6, caps=False)
            m.add(on_stalk(new, 0.62, 0.45), LEAF, "#fdffcf")


def potting_soil(m: Model, rng: np.random.Generator, y: float) -> None:
    """Uneven earth with a few chips of bark on it."""
    rings = [(0.0, 0.016), (0.04, 0.013), (0.075, 0.009), (0.105, 0.004), (0.133, 0.0)]
    ground = lathe([(r, y + h) for r, h in rings[::-1]], 20)
    if far():
        m.add(ground, PLAIN, "#46352a")
        return
    lumps = np.where(np.hypot(ground.v[:, 0], ground.v[:, 2]) < 0.13, rng.uniform(-0.007, 0.007, len(ground.v)), 0)
    m.add(ground.bend(lambda v: v + np.stack([0 * lumps, lumps, 0 * lumps], 1)), PLAIN, "#46352a", crease=20)
    for _ in range(46):
        r, a = 0.125 * math.sqrt(float(rng.uniform(0.02, 1))), float(rng.uniform(0, 2 * math.pi))
        size = float(rng.uniform(0.006, 0.013))
        around = np.sort(rng.uniform(0, 2 * math.pi, 5))
        rim = [(size * math.cos(q) * 1.3, float(rng.uniform(-0.004, 0)), size * math.sin(q) * 0.8) for q in around]
        chip = Piece([(0, size * 0.45, 0), *rim], [(0, k % 5 + 1, (k + 4) % 5 + 1) for k in range(1, 6)],
                     [[(0, 0)] * 3] * 5)
        chip.rx(float(rng.uniform(-20, 20))).ry(float(rng.uniform(0, 360)))
        m.add(chip.at(r * math.sin(a), y + 0.012 - 0.09 * r, r * math.cos(a)), PLAIN,
              str(rng.choice(["#6b4a31", "#54402e", "#7d5c40", "#3b2d22", "#8b7257"])), crease=20)
