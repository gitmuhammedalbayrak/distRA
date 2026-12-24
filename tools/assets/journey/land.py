"""The land along the road, as strips that repeat: each stands at its own distance and moves at its own speed.

    <blender python> tools/assets/journey/land.py <unpacked trees> <panorama> <out dir> <quality 0..1> <strip ...>

A strip is seen straight from the side by an orthographic camera, so its two ends fit together. The page turns all strips
together and gives them their perspective. Heights in the pictures count in units of one metre at the side of the
vehicle, downwards from the horizon; a thing further away is smaller by near / distance.
x runs along the road, y up, z towards the viewer; z = 0 is the distance of the strip.
"""

from __future__ import annotations

import json
import math
import sys
import zlib
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import bpy
import numpy as np
import stage
from kit import Piece, board, join, srgb
from mathutils import Matrix, Vector

WEB = Path(__file__).resolve().parents[3] / "distra/web/assets"
EYE = 2.2                    # height of the eye over the road
NEAR = 25.0                  # distance of the side of the bus
EDGE = 16                    # pixels rendered beyond both ends, which ride.mjs cuts off: the filter against noise treats edges differently
Rng = np.random.Generator


@dataclass
class Strip:
    distance: float          # metres from the eye
    length: float            # metres until it repeats
    top: float               # upper and lower edge of the picture under the horizon, in metres at the bus
    bottom: float
    px: float                # pixels per such metre
    build: Callable[[Strip, Rng], None]

    @property
    def scale(self) -> float:
        return NEAR / self.distance


# ---------------------------------------------------------------- materials

def nodes_of(name: str) -> tuple[bpy.types.Material, bpy.types.NodeTree, bpy.types.Node]:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    return mat, tree, tree.nodes.new("ShaderNodeOutputMaterial")


def leaf_material(name: str, dye: Sequence[float] | None = None) -> bpy.types.Material:
    """Leaves from the picture of the web client: the light shines through them, each plant has its own tone.

    dye: colour that takes the place of the green.
    """
    mat, t, out = nodes_of(name)
    image = t.nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(str(WEB / "nature/leaves.webp"), check_existing=True)
    image.extension = "CLIP"
    who = t.nodes.new("ShaderNodeObjectInfo")
    tone = t.nodes.new("ShaderNodeHueSaturation")
    vary, shift = t.nodes.new("ShaderNodeMapRange"), t.nodes.new("ShaderNodeMapRange")
    vary.inputs["To Min"].default_value, vary.inputs["To Max"].default_value = 0.82, 1.25
    shift.inputs["To Min"].default_value, shift.inputs["To Max"].default_value = 0.485, 0.508
    t.links.new(who.outputs["Random"], vary.inputs["Value"])
    t.links.new(who.outputs["Random"], shift.inputs["Value"])
    t.links.new(vary.outputs[0], tone.inputs["Value"])
    t.links.new(shift.outputs[0], tone.inputs["Hue"])
    t.links.new(image.outputs["Color"], tone.inputs["Color"])
    color = tone.outputs[0]
    if dye:
        tone.inputs["Saturation"].default_value = 0
        tint = t.nodes.new("ShaderNodeMix")
        tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
        tint.inputs[0].default_value, tint.inputs[7].default_value = 1.0, (*dye, 1)
        t.links.new(color, tint.inputs[6])
        color = tint.outputs[2]
    front, through, both = t.nodes.new("ShaderNodeBsdfDiffuse"), t.nodes.new("ShaderNodeBsdfTranslucent"), t.nodes.new("ShaderNodeMixShader")
    both.inputs[0].default_value = 0.36
    t.links.new(color, front.inputs["Color"])
    t.links.new(color, through.inputs["Color"])
    t.links.new(front.outputs[0], both.inputs[1])
    t.links.new(through.outputs[0], both.inputs[2])
    clear, cut, hole = t.nodes.new("ShaderNodeBsdfTransparent"), t.nodes.new("ShaderNodeMath"), t.nodes.new("ShaderNodeMixShader")
    cut.operation = "GREATER_THAN"
    cut.inputs[1].default_value = 0.42
    t.links.new(image.outputs["Alpha"], cut.inputs[0])
    t.links.new(cut.outputs[0], hole.inputs[0])
    t.links.new(clear.outputs[0], hole.inputs[1])
    t.links.new(both.outputs[0], hole.inputs[2])
    t.links.new(hole.outputs[0], out.inputs[0])
    return mat


def rolled(t: bpy.types.NodeTree, place: bpy.types.NodeSocket, length: float) -> bpy.types.NodeSocket:
    """The place with its x wound around a drum of that circumference: whatever is computed from it repeats after the length."""
    apart, joined = t.nodes.new("ShaderNodeSeparateXYZ"), t.nodes.new("ShaderNodeCombineXYZ")
    t.links.new(place, apart.inputs[0])
    for i, turn in enumerate(("COSINE", "SINE")):
        angle, wave, far = (t.nodes.new("ShaderNodeMath") for _ in range(3))
        angle.operation, wave.operation, far.operation = "MULTIPLY", turn, "MULTIPLY"
        angle.inputs[1].default_value, far.inputs[1].default_value = math.tau / length, length / math.tau
        t.links.new(apart.outputs[0], angle.inputs[0])
        t.links.new(angle.outputs[0], wave.inputs[0])
        t.links.new(wave.outputs[0], far.inputs[0])
        t.links.new(far.outputs[0], joined.inputs[i])
    t.links.new(apart.outputs[1], joined.inputs[2])
    return joined.outputs[0]


def surface(name: str, picture: str, size: float, light: Sequence[float] = (1, 1, 1), relief: float = 0.0, vary: float = 0.0,
            roughness: float = 0.9, from_uv: bool = False, calm: Sequence[float] | None = None, length: float = 0.0) -> bpy.types.Material:
    """Photographed surface, about `size` metres wide, laid from above (or along the UVs of the object, in metres).

    vary: how much lighter and darker patches of some metres are.
    calm: a colour that covers two thirds of the picture, where its cracks and spots would repeat too plainly.
    length: of the strip, for ground that has to fit together at its ends.
    """
    if length:
        size = length / round(length / size)
    mat, t, out = nodes_of(name)
    node = t.nodes.new("ShaderNodeBsdfPrincipled")
    node.inputs["Roughness"].default_value = roughness
    node.inputs["Specular IOR Level"].default_value = 0.25
    where, scale = t.nodes.new("ShaderNodeTexCoord"), t.nodes.new("ShaderNodeMapping")
    scale.inputs["Scale"].default_value = (1 / size,) * 3
    t.links.new(where.outputs["UV" if from_uv else "Object"], scale.inputs["Vector"])
    image = t.nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(str(WEB / f"{picture}_c.webp"), check_existing=True)
    t.links.new(scale.outputs[0], image.inputs[0])
    tint = t.nodes.new("ShaderNodeMix")
    tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
    tint.inputs[0].default_value = 1.0
    tint.inputs[7].default_value = (*light, 1)
    t.links.new(image.outputs["Color"], tint.inputs[6])
    color = tint.outputs[2]
    if calm:
        over = t.nodes.new("ShaderNodeMix")
        over.data_type = "RGBA"
        over.inputs[0].default_value = 0.66
        over.inputs[7].default_value = (*calm, 1)
        t.links.new(color, over.inputs[6])
        color = over.outputs[2]
    if vary:
        noise, ramp, much = t.nodes.new("ShaderNodeTexNoise"), t.nodes.new("ShaderNodeMapRange"), t.nodes.new("ShaderNodeHueSaturation")
        noise.inputs["Scale"].default_value = 0.23
        ramp.inputs["To Min"].default_value, ramp.inputs["To Max"].default_value = 1 - vary, 1 + vary
        t.links.new(rolled(t, where.outputs["Object"], length) if length else where.outputs["Object"], noise.inputs["Vector"])
        t.links.new(noise.outputs[0], ramp.inputs["Value"])
        t.links.new(ramp.outputs[0], much.inputs["Value"])
        t.links.new(color, much.inputs["Color"])
        color = much.outputs[0]
    t.links.new(color, node.inputs["Base Color"])
    if relief:
        bump = t.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = relief, 0.03
        t.links.new(image.outputs["Color"], bump.inputs["Height"])
        t.links.new(bump.outputs[0], node.inputs["Normal"])
    t.links.new(node.outputs[0], out.inputs[0])
    return mat


# ---------------------------------------------------------------- things that stand around

class Things:
    """Objects of a strip. Everything stands there three times, so that both ends of the strip have their neighbours."""

    def __init__(self, strip: Strip, unpacked: str) -> None:
        self.strip = strip
        self.parts = json.loads(Path(f"{unpacked}.json").read_text())
        self.data = Path(f"{unpacked}.bin").read_bytes()
        self.meshes: dict[str, bpy.types.Mesh] = {}
        self.leaves = leaf_material("leaves")
        plane, pine = "materials/bark_plane", "materials/bark_pine"
        self.barks = {kind: surface(f"bark {kind}", picture, size, light, relief=0.6, from_uv=True) for kind, picture, size, light in (
            ("cinar", "nature/bark", 1.3, (0.9, 0.86, 0.8)), ("cam", pine, 1.1, (0.95, 0.9, 0.85)), ("servi", pine, 1.1, (0.8, 0.78, 0.74)),
            ("zeytin", plane, 1.1, (0.8, 0.77, 0.7)), ("erguvan", plane, 1.1, (0.62, 0.58, 0.54)))}
        self.cards = json.loads((WEB / "nature/cards.json").read_text())

    def _array(self, at: Sequence[int], kind: type, size: int) -> np.ndarray:
        return np.frombuffer(self.data, dtype=kind, count=at[1], offset=at[0]).reshape(-1, size)

    def mesh(self, name: str) -> bpy.types.Mesh:
        if name not in self.meshes:
            p = self.parts[name]
            v, n, uv = self._array(p["v"], np.float32, 3), self._array(p["n"], np.float32, 3), self._array(p["uv"], np.float32, 2)
            f = self._array(p["idx"], np.uint32, 3)
            self.meshes[name] = make_mesh(name, v, f, n, uv, self.barks.get(name.removesuffix("_bark"), self.leaves))
        return self.meshes[name]

    def put(self, mesh: bpy.types.Mesh, x: float, z: float, turn: float = 0.0, size: Sequence[float] | float = 1.0, y: float = 0.0) -> None:
        s = size if isinstance(size, Sequence) else (size,) * 3
        for k in (-1, 0, 1):
            obj = bpy.data.objects.new(mesh.name, mesh)
            obj.matrix_world = Matrix.Translation(Vector(stage.blend(np.array([x + k * self.strip.length, y, z])))) @ Matrix.Rotation(turn, 4, "Z") \
                @ Matrix.Diagonal((s[0], s[2], s[1], 1))
            bpy.context.scene.collection.objects.link(obj)

    def tree(self, kind: str, x: float, z: float, rng: Rng, size: float = 1.0) -> None:
        k = size * rng.uniform(0.88, 1.12)
        turn = rng.uniform(0, math.tau)
        for part in ("leaf", "bark"):
            if f"{kind}_{part}" in self.parts:
                self.put(self.mesh(f"{kind}_{part}"), x, z, turn, k)

    def plants(self, kinds: dict[str, float], count: int, z0: float, z1: float, rng: Rng, size: float = 1.0, where: Callable | None = None,
               y: float = 0.0, dye: Sequence[float] | None = None) -> None:
        """Many small plants from the cut-out pictures, in one mesh. y: height of the ground under them."""
        names = list(kinds)
        share = np.array(list(kinds.values())) / sum(kinds.values())
        v, uv = [], []
        for _ in range(count):
            card = self.cards[names[rng.choice(len(names), p=share)]]
            x, z = rng.uniform(0, self.strip.length), rng.uniform(z0, z1)
            if where is not None and rng.uniform() > where(x, z):
                continue
            k = size * rng.uniform(0.65, 1.35)
            w, h = card["size"]
            left = card["left"]
            base = np.array([[left, 0, 0], [left + w, 0, 0], [left + w, h, 0], [left, h, 0]]) * k
            base[2:, 2] = h * k * rng.uniform(-0.3, 0.3)
            base[2:, 0] += h * k * rng.uniform(-0.2, 0.2)
            a = rng.uniform(-0.9, 0.9)
            c, s = math.cos(a), math.sin(a)
            base = np.stack([base[:, 0] * c + base[:, 2] * s, base[:, 1] - 0.015, base[:, 2] * c - base[:, 0] * s], 1) + [x, 0, z]
            u0, v0, u1, v1 = card["uv"]
            if rng.uniform() < 0.5:
                u0, u1 = u1, u0
            v.append(base)
            uv.append([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
        if not v:
            return
        pos = np.concatenate(v)
        f = np.arange(len(pos)).reshape(-1, 4)
        up = np.tile([0.0, 0.96, 0.28], (len(pos), 1))
        self.put(make_mesh("plants", pos, f, up, np.concatenate(uv), leaf_material("dyed", dye) if dye else self.leaves), 0, 0, y=y)


def make_mesh(name: str, v: np.ndarray, f: np.ndarray, n: np.ndarray | None, uv: np.ndarray | None, mat: bpy.types.Material) -> bpy.types.Mesh:
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(p) for p in stage.blend(np.asarray(v, dtype=float))], [], [tuple(int(i) for i in q) for q in f])
    if uv is not None:
        layer = mesh.uv_layers.new(name="uv")
        layer.data.foreach_set("uv", np.asarray(uv, dtype=np.float32)[np.asarray(f).ravel()].ravel())
    if n is not None:
        mesh.shade_smooth()
        mesh.normals_split_custom_set_from_vertices([tuple(p) for p in stage.blend(np.asarray(n, dtype=float))])
    mesh.materials.append(mat)
    return mesh


def from_piece(name: str, p: Piece, mat: bpy.types.Material, crease: float = 40) -> bpy.types.Mesh:
    obj = stage.solid(name, [p], mat, crease)
    mesh = obj.data
    bpy.data.objects.remove(obj)
    return mesh


def ground(strip: Strip, z0: float, z1: float, mat: bpy.types.Material, y: float = 0.0, bumps: float = 0.0, rng: Rng | None = None) -> None:
    """Ground between two distances (z towards the viewer); with bumps it is gently uneven and still fits its neighbour."""
    x = np.linspace(-strip.length, 2 * strip.length, 151)
    z = np.linspace(z0, z1, 25)
    gx, gz = np.meshgrid(x, z)
    gy = np.full_like(gx, y)
    if bumps and rng is not None:
        for k in (1, 2, 3, 5):
            gy += bumps / k * np.sin(math.tau * k * gx / strip.length + rng.uniform(0, 6)) * np.sin(gz * 0.4 * k + rng.uniform(0, 6))
    v = np.stack([gx, gy, gz], -1).reshape(-1, 3)
    n = len(x)
    f = [(r * n + c, r * n + c + 1, (r + 1) * n + c + 1, (r + 1) * n + c) for r in range(len(z) - 1) for c in range(n - 1)]
    mesh = make_mesh("ground", v, np.array(f)[:, ::-1], None, None, mat)
    mesh.shade_smooth()
    bpy.context.scene.collection.objects.link(bpy.data.objects.new("ground", mesh))


# ---------------------------------------------------------------- strips

def road(s: Strip, rng: Rng, t: Things) -> None:
    ground(s, -5.0, 6.5, surface("asphalt", "materials/ground_asphalt", 3.0, vary=0.1, roughness=0.8, calm=(0.17, 0.168, 0.165), length=s.length))
    white = stage.finish(srgb("#d9d8d2"), 0.7, 0.0)

    def line(distance: float, x0: float, x1: float) -> None:
        for k in range(-1, 2):
            stage.solid("line", [board((x1 - x0, 0.004, 0.13)).at((x0 + x1) / 2 + k * s.length, 0.003, s.distance - distance)], white)
    # Edge lines on both sides, dashes in the middle.
    line(24.1, 0, s.length)
    line(30.75, 0, s.length)
    for x in np.arange(0, s.length, 12.0):
        line(27.55, float(x) + 1, float(x) + 5)


def stones(length: float, rng: Rng) -> Piece:
    """Dry stone wall: courses of rough blocks, and a row of upright ones on top."""
    parts = []
    y = 0.0
    heights = [0.20, 0.17, 0.16, 0.15, 0.13]
    for row, h in enumerate(heights):
        x = rng.uniform(-0.2, 0.0)
        while x < length:
            w = rng.uniform(0.2, 0.52) if row < 3 else rng.uniform(0.18, 0.4)
            parts.append(_stone(w * 0.99, h * 0.99, rng.uniform(0.3, 0.42), rng).at(x + w / 2, y + h / 2, rng.uniform(-0.03, 0.03)))
            x += w
        y += h
    x = 0.0
    while x < length:
        w = rng.uniform(0.08, 0.16)
        h = rng.uniform(0.15, 0.24)
        parts.append(_stone(w, h, 0.38, rng).rz(rng.uniform(-14, 2)).at(x + w / 2, y + h / 2 - 0.01, 0))
        x += w * 0.97
    return join(parts)


def _stone(w: float, h: float, d: float, rng: Rng) -> Piece:
    n = 3
    lin = np.linspace(-1, 1, n + 1)
    v, f = [], []
    for axis in range(3):
        for side in (-1, 1):
            start = len(v)
            for a in lin:
                for b in lin:
                    p = [0.0, 0.0, 0.0]
                    p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3] = side, a, b
                    v.append(p)
            for i in range(n):
                for j in range(n):
                    q = (start + i * (n + 1) + j, start + (i + 1) * (n + 1) + j, start + (i + 1) * (n + 1) + j + 1, start + i * (n + 1) + j + 1)
                    f.append(q if side > 0 else q[::-1])
    p = np.array(v)
    # A cube whose corners are worn off, with a few dents that belong to this stone alone.
    p = p / (np.abs(p) ** 5).sum(1, keepdims=True) ** (1 / 5)
    for _ in range(5):
        way = rng.normal(size=3)
        way /= np.linalg.norm(way)
        p += way * (0.07 * np.sin(p @ rng.normal(size=3) * 2.2 + rng.uniform(0, 6)))[:, None]
    p *= np.array([w, h, d]) / 2
    shift = rng.uniform(0, 3, 2)
    uv = [[(p[i][0] + shift[0], p[i][1] + p[i][2] + shift[1]) for i in q] for q in f]
    return Piece(p, f, uv)


GRASS = {"cim_b": 6, "cim_a": 6, "ot": 0.6, "papatya": 0.3, "gelincik": 0.2, "mor": 0.12}


def wall(s: Strip, rng: Rng, t: Things) -> None:
    """The far side of the road: grass, a dry stone wall, reeds in the ditch behind it."""
    ground(s, -3.0, 3.5, surface("verge", "nature/grass", 2.2, (0.9, 1.0, 0.8), vary=0.25, length=s.length), bumps=0.04, rng=rng)
    ground(s, 1.5, 2.6, surface("gravel", "materials/ground_pebbles", 1.6, (0.9, 0.87, 0.8), vary=0.2, length=s.length), y=0.035)
    rock = surface("rock", "nature/rock", 1.1, (1.25, 1.2, 1.1), relief=0.8, vary=0.35, from_uv=True, length=s.length)
    body = from_piece("wall", stones(s.length, rng), rock, 55)
    for k in (-1, 0, 1):
        obj = bpy.data.objects.new("wall", body)
        obj.matrix_world = Matrix.Translation((k * s.length, 0, 0))
        bpy.context.scene.collection.objects.link(obj)
    t.plants(GRASS, int(s.length * 46), 0.25, 1.75, rng, 1.0)
    t.plants({"ot": 2, "cim_b": 3}, int(s.length * 9), -1.6, -0.3, rng, 1.5)
    t.plants({"saz": 1}, 90, -1.7, -0.7, rng, 0.95, where=lambda x, z: float(abs(x - 15.0) < 2.4 or abs(x - 3.5) < 1.5))
    for x in (7.2, 9.0, 21.5, 24.8):
        t.tree("cali", x, rng.uniform(-1.5, -0.9), rng, rng.uniform(0.7, 1.0))


def grove(s: Strip, rng: Rng, t: Things) -> None:
    """Olive trees behind the wall, a Judas tree in flower, bushes."""
    ground(s, -18.0, 20.0, surface("meadow", "nature/grass", 2.4, (0.95, 1.05, 0.72), vary=0.3, length=s.length), bumps=0.08, rng=rng)
    for i, x in enumerate(np.arange(0, s.length, 6.5)):
        if i in (2, 6):
            continue
        t.tree("erguvan" if i == 4 else "zeytin", float(x) + rng.uniform(-1.2, 1.2), rng.uniform(-5, 3), rng, rng.uniform(0.85, 1.1))
    for _ in range(7):
        t.tree("cali", rng.uniform(0, s.length), rng.uniform(-3, 7), rng, rng.uniform(0.6, 1.1))
    t.plants(GRASS, int(s.length * 70), -10, 16, rng, 1.25)


def farmhouse(x: float, z: float) -> None:
    """Whitewashed house with a tiled roof, green shutters and a lower wing."""
    plaster = surface("plaster", "materials/wall_stucco", 2.6, (1.0, 0.95, 0.85), relief=0.4, vary=0.1, from_uv=True)
    tiles = surface("tiles", "materials/roof_clay", 1.6, (1.0, 0.92, 0.86), relief=1.0, vary=0.3, from_uv=True)
    white, dark, green, wood = (stage.finish(srgb(c), r, 0.0) for c, r in (("#d9d6cb", 0.6), ("#1d2529", 0.15), ("#4f6b5c", 0.7), ("#5a4632", 0.7)))
    for w, d, h, dx, dz in ((9.0, 6.5, 5.4, 0.0, 0.0), (5.0, 5.0, 2.9, 7.0, 0.6)):
        at = (x + dx, 0, z + dz)
        front = at[2] + d / 2
        stage.solid("walls", [board((w, h, d), 0).at(at[0], h / 2, at[2])], plaster)
        # Hipped roof with wide eaves; its rows of tiles run along the eaves.
        a, b, rise = w / 2 + 0.55, d / 2 + 0.55, 1.75 if h > 4 else 1.2
        up = math.hypot(b, rise)
        v = [(-a, 0, b), (a, 0, b), (a, 0, -b), (-a, 0, -b), (-(a - b), rise, 0), (a - b, rise, 0)]
        long, short = [(-a, 0), (a, 0), (a - b, up), (b - a, up)], [(-b, 0), (b, 0), (0, up)]
        roof = Piece(v, [(0, 1, 5, 4), (1, 2, 5), (2, 3, 4, 5), (3, 0, 4)], [long, short, long, short])
        stage.solid("roof", [roof.at(at[0], h, at[2])], tiles)
        stage.solid("eaves", [board((2 * a, 0.14, 2 * b), 0).at(at[0], h - 0.07, at[2])], white)
        for i, wx in enumerate(np.arange(-w / 2 + 1.4, w / 2 - 0.6, 2.05)):
            for floor in ((1.5, 4.0) if h > 4 else (1.5,)):
                if i == 1 and floor < 2 and h > 4:
                    stage.solid("door", [board((1.0, 2.2, 0.08), 0).at(at[0] + wx, 1.1, front)], wood)
                    continue
                stage.solid("frame", [board((1.02, 1.42, 0.08), 0).at(at[0] + wx, floor, front), board((0.05, 1.34, 0.13), 0).at(at[0] + wx, floor, front)], white)
                stage.solid("pane", [board((0.86, 1.26, 0.11), 0).at(at[0] + wx, floor, front)], dark)
                stage.solid("shutters", [board((0.44, 1.4, 0.05), 0).at(at[0] + wx + side * 0.76, floor, front + 0.03) for side in (-1, 1)], green)
    stage.solid("chimney", [board((0.6, 1.5, 0.6), 0).at(x - 2.0, 6.8, z - 0.8)], plaster)


def corn(s: Strip, near: float, far: float, rng: Rng, t: Things) -> None:
    """Ripe corn between two distances: ears that the wind has parted, with stalks along an uneven edge."""
    def bend(x: np.ndarray | float) -> np.ndarray:
        return near + sum(wide * np.sin(math.tau * k * np.asarray(x) / s.length + k) for k, wide in ((2, 1.4), (5, 0.8), (13, 0.3)))
    x = np.linspace(0, s.length, round(s.length / 0.2) + 1)
    behind = np.concatenate([[0, 0.12, 0.35], np.arange(0.8, near - far, 0.4)])
    gx, gz = np.meshgrid(x, behind)
    swell = 0.09 * np.sin(math.tau * 3 * gx / s.length + gz * 0.21) + 0.06 * np.sin(math.tau * 8 * gx / s.length - gz * 0.33)
    ears = rng.normal(0, 0.055, gx.shape)
    ears[:, -1] = ears[:, 0]                      # both ends meet
    tall = np.interp(gz, [0, 0.12, 0.35], [0, 0.55, 1]) * (0.8 + swell + ears)
    v = np.stack([gx, tall, bend(gx) - gz], -1).reshape(-1, 3)
    n = len(x)
    corner = (np.arange(len(behind) - 1)[:, None] * n + np.arange(n - 1)[None]).reshape(-1)
    mesh = make_mesh("corn", v, np.stack([corner, corner + 1, corner + n + 1, corner + n], 1), None, None,
                     surface("corn", "nature/grass", 4.0, (1.5, 1.05, 0.42), vary=0.3, length=s.length, calm=(0.44, 0.3, 0.105)))
    mesh.shade_smooth()
    t.put(mesh, 0, 0)
    straw = (2.5, 1.8, 0.78)
    t.plants({"cim_b": 1, "ot": 1}, 16000, near - 2.6, near + 2.8, rng, 2.2, where=lambda x, z: float(-0.5 < z - bend(x) < 0.35), dye=straw)
    t.plants({"cim_b": 1}, 9000, near - 26, near - 1.5, rng, 0.9, y=0.72, dye=straw)
    # The meadow grows taller where nobody mows it.
    t.plants({"cim_b": 6, "ot": 0.5, "gelincik": 0.8, "papatya": 0.3}, 6000, near - 2.0, near + 4.4, rng, 1.6, where=lambda x, z: float(0.2 < z - bend(x) < 1.5))


def field(s: Strip, rng: Rng, t: Things) -> None:
    """Farmland: a meadow, ripe corn behind it, a cypress avenue that leads to a farm, pines on their own."""
    ground(s, -95.0, 60.0, surface("field", "nature/grass", 3.5, (1.05, 1.12, 0.62), vary=0.3, length=s.length), bumps=0.2, rng=rng)
    corn(s, -24.0, -80.0, rng, t)
    farmhouse(33.0, -13.0)
    for i in range(8):
        t.tree("servi", 3.0 + 2.9 * i + rng.uniform(-0.25, 0.25), -7 + rng.uniform(-0.5, 0.5), rng, rng.uniform(0.82, 1.02))
    for x, z, kind, size in ((27.5, -17, "cinar", 0.8), (44.5, -16, "cinar", 0.95), (48.5, -9, "zeytin", 1.0), (58.0, -12, "cam", 0.9), (63.5, -8, "cam", 0.86),
                             (75.0, -20, "zeytin", 1.2), (79.0, -18, "zeytin", 1.1), (83.5, -21, "cinar", 0.7), (89.5, -9, "cam", 0.95)):
        t.tree(kind, x, z, rng, size)
    # Bushes along the edge of the corn, some in groups, and gaps between them.
    for x in rng.uniform(0, s.length, 13):
        for k in range(int(rng.integers(1, 4))):
            kind, size = (("cali", rng.uniform(0.8, 1.9)), ("zeytin", rng.uniform(0.32, 0.5)))[k % 2]
            t.tree(kind, float(x) + rng.uniform(-2.2, 2.2), -21.5 + rng.uniform(-1.2, 1.2), rng, size)
    for _ in range(16):
        t.tree("zeytin", rng.uniform(0, s.length), rng.uniform(-90, -80), rng, rng.uniform(0.9, 1.2))
    t.plants(GRASS, int(s.length * 26), -20, 40, rng, 1.7)


def verge(s: Strip, rng: Rng, t: Things) -> None:
    """The near side of the road: gravel, then grass with a few flowers."""
    ground(s, -3.2, 9.5, surface("near grass", "nature/grass", 2.0, (0.86, 1.0, 0.74), vary=0.25, length=s.length), bumps=0.05, rng=rng)
    ground(s, -3.9, -2.6, surface("near gravel", "materials/ground_pebbles", 1.5, (0.92, 0.88, 0.8), vary=0.2, length=s.length), y=0.05)
    t.plants({"cim_a": 5, "cim_b": 2}, int(s.length * 40), -2.9, -1.0, rng, 0.8)
    t.plants(GRASS, int(s.length * 120), -1.0, 9.0, rng, 1.0)


def front(s: Strip, rng: Rng, t: Things) -> None:
    """Tufts right in front of the eye, on ground that hides what lies behind it."""
    ground(s, -2.2, 3.4, surface("front grass", "nature/grass", 2.0, (0.8, 0.95, 0.68), vary=0.25, length=s.length), bumps=0.05, rng=rng)
    for x0 in np.sort(rng.uniform(0, s.length, 5)):
        t.plants({"ot": 2, "cim_b": 4, "gelincik": 0.35, "papatya": 0.5}, 46, -0.6, 0.9, rng, 1.25,
                 where=lambda x, z, at=float(x0): max(0.0, 1 - abs((x - at + s.length / 2) % s.length - s.length / 2) / 1.1))
    t.plants({"cim_a": 3, "cim_b": 2}, int(s.length * 60), -2.4, -1.2, rng, 0.9)
    t.plants({"cim_b": 4, "ot": 0.6}, int(s.length * 60), -1.4, 2.6, rng, 1.0)


STRIPS = {
    "road": Strip(27.55, 24, 1.70, 2.50, 110, road),
    "wall": Strip(33.0, 27, 0.0, 1.86, 110, wall),
    "grove": Strip(58.0, 52, -1.55, 1.25, 140, grove),
    "field": Strip(105.0, 92, -2.45, 1.0, 140, field),
    "verge": Strip(19.0, 19, 1.35, 4.05, 74, verge),
    "front": Strip(12.5, 14, 2.9, 5.0, 60, front),
}


def draw(name: str, unpacked: str, panorama: str, out: str, quality: float) -> None:
    if stage.done(f"{out}/{name}.png"):
        return
    s = STRIPS[name]
    stage._made.clear()
    scene = stage.reset(max(8, round(30 * quality)))      # the page shows it blurred by the speed
    stage.daylight(scene, panorama, sky=1.0, sun=4.4)
    rng = np.random.default_rng(zlib.crc32(name.encode()))
    s.build(s, rng, Things(s, unpacked))
    pitch = math.atan(EYE / s.distance)
    middle = EYE - (s.top + s.bottom) / 2 / s.scale           # height of the middle of the picture over the ground at z = 0
    k = max(0.35, quality)
    size = (round(s.length * s.scale * s.px * k) + 2 * EDGE, round((s.bottom - s.top) * s.px * k))
    wide = s.length * size[0] / (size[0] - 2 * EDGE)
    up = np.array([0, math.cos(pitch), -math.sin(pitch)])
    stage.camera(scene, np.array([s.length / 2, 0, 0]) + up * middle, 0, math.degrees(pitch), wide, size)
    scene.render.pixel_aspect_x = 1.0
    stage.render(f"{out}/{name}.png")
    print(name, size, flush=True)


if __name__ == "__main__":
    for strip in sys.argv[5:] or STRIPS:
        draw(strip, sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4]))
