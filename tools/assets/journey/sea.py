"""The sea of the ferry ride: strips of wind waves that repeat, each at two moments, and what the ferry does to the water.

    <blender python> tools/assets/journey/sea.py <sky panorama> <out dir> <quality 0..1> <strip|under|foam|ferry ...>

Like the strips of land (land.py) every strip is seen straight from the side by an orthographic camera and repeats after
its length. The page moves them at the speed that belongs to their distance and fades between the two moments, so the
waves roll while they pass. "under" is the ferry's own patch of water: its reflection, its shade and its bow wave.
"foam" is what streams along its side. Both are rendered with and without, and ride.mjs keeps the difference.
x runs along the way of the ferry, y up, z towards the viewer.
"""

from __future__ import annotations

import math
import sys
from collections.abc import Sequence
from dataclasses import dataclass

import bpy
import ferry
import numpy as np
import stage
from kit import srgb
from land import EDGE
from vehicle import SEA_EYE, SEA_NEAR, VIEWS, light, set_camera


class Waves:
    """Wind waves on a square of water that repeats on all sides (a sum of waves with the energy of a real sea)."""

    def __init__(self, size: float, cells: int, height: float, longest: float, seed: int, steep: float = 0.9) -> None:
        self.size, self.cells, self.steep = size, cells, steep
        k = 2 * np.pi * np.fft.fftfreq(cells, size / cells)
        self.kx, self.kz = np.meshgrid(k, k)
        self.k = np.hypot(self.kx, self.kz)
        self.k[0, 0] = 1.0
        peak = 2 * np.pi / longest
        # Waves run mostly with the wind, which comes slantwise from ahead.
        wind = np.arctan2(self.kz, self.kx) - math.radians(205)
        power = np.exp(-((peak / self.k) ** 2)) / self.k ** 4 * np.abs(np.cos(wind / 2)) ** 7 * np.exp(-((self.k * size / cells * 0.7) ** 2))
        power[0, 0] = 0
        rng = np.random.default_rng(seed)
        self.start = (rng.normal(size=power.shape) + 1j * rng.normal(size=power.shape)) * np.sqrt(power)
        self.pace = np.sqrt(9.81 * self.k)
        self.start *= height / 4 / np.std(self.at(0.0)[0])

    def at(self, t: float) -> tuple[np.ndarray, ...]:
        """Height, shift along x and z, and how strongly the surface is folded (where crests break), at a moment."""
        turn = np.exp(1j * self.pace * t)
        h = self.start * turn
        spectrum = h + np.conj(np.roll(h[::-1, ::-1], 1, (0, 1)))
        n2 = self.cells ** 2

        def back(factor: np.ndarray | complex) -> np.ndarray:
            return np.real(np.fft.ifft2(spectrum * factor)) * n2
        s = self.steep
        dx, dz = -s * back(-1j * self.kx / self.k), -s * back(-1j * self.kz / self.k)
        jxx, jzz, jxz = (1 - s * back(a * b / self.k) for a, b in ((self.kx, self.kx), (self.kz, self.kz), (self.kx, self.kz)))
        return back(1.0), dx, dz, jxx * jzz - (jxz - 1) ** 2


@dataclass
class Strip:
    distance: float              # of its middle from the eye, metres
    near: float                  # nearest and furthest water in it
    far: float
    length: float                # until it repeats
    height: float                # of its waves
    cells: int
    px: float                    # pixels per metre at SEA_NEAR
    rough: float = 0.05

    @property
    def scale(self) -> float:
        return SEA_NEAR / self.distance

    @property
    def edges(self) -> tuple[float, float]:
        """Upper and lower edge under the horizon, in metres at SEA_NEAR."""
        return SEA_EYE * SEA_NEAR / self.far, SEA_EYE * SEA_NEAR / self.near


STRIPS = {
    "sea_far": Strip(420, 190, 1500, 420, 0.42, 640, 22, 0.2),
    "sea_beyond": Strip(110, 72, 230, 150, 0.42, 1024, 22, 0.09),
    "sea_mid": Strip(54, 38, 80, 80, 0.42, 1024, 22, 0.05),
    "sea_near": Strip(30, 22.5, 42, 44, 0.44, 1024, 20, 0.04),
    "sea_front": Strip(18, 13.5, 25, 26, 0.46, 1024, 15, 0.03),
}
LONGEST = 9.0


def grid(waves: Waves, t: float, x0: float, x1: float, z0: float, z1: float, bump=None) -> bpy.types.Object:
    """A piece of the sea as a mesh. bump(x, z) may add height and foam of its own."""
    step = waves.size / waves.cells
    ix, iz = np.arange(math.floor(x0 / step), math.ceil(x1 / step) + 1), np.arange(math.floor(z0 / step), math.ceil(z1 / step) + 1)
    h, dx, dz, fold = (a[np.ix_(iz % waves.cells, ix % waves.cells)] for a in waves.at(t))
    gx, gz = np.meshgrid(ix * step, iz * step)
    foam = np.clip((0.42 - fold) / 0.35, 0, 1)
    if bump is not None:
        extra, white = bump(gx, gz)
        h, foam = h + extra, np.maximum(foam, white)
    v = stage.blend(np.stack([gx + dx, h, gz + dz], -1)).reshape(-1, 3).astype(np.float32)
    rows, cols = gx.shape
    corner = (np.arange(rows - 1)[:, None] * cols + np.arange(cols - 1)[None]).reshape(-1)
    quads = np.stack([corner, corner + cols, corner + cols + 1, corner + 1], 1).astype(np.int32)
    mesh = bpy.data.meshes.new("sea")
    mesh.vertices.add(len(v))
    mesh.vertices.foreach_set("co", v.ravel())
    mesh.loops.add(quads.size)
    mesh.loops.foreach_set("vertex_index", quads.ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype=np.int32))
    mesh.update(calc_edges=True)
    mesh.shade_smooth()
    look = mesh.attributes.new("look", "FLOAT_VECTOR", "POINT")
    crest = np.clip(h / 0.5 + 0.5, 0, 1)
    look.data.foreach_set("vector", np.stack([foam, crest, np.zeros_like(crest)], -1).reshape(-1, 3).astype(np.float32).ravel())
    obj = bpy.data.objects.new("sea", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


CRESTS = ((0.31, 0.0), (0.73, 1.0))
THREADS = ((0.42, 0.0), (0.47, 0.05), (0.5, 0.8), (0.53, 0.07), (0.63, 0.16), (0.75, 1.0))


def water(rough: float, lace: Sequence[Sequence[float]] = CRESTS, grain: float = 5.0) -> bpy.types.Material:
    """Deep green blue, lighter where a crest lets light through, white where it breaks.

    lace: how white the foam is over the values of a noise, whose patches are about 1 / grain metres wide.
    """
    mat = bpy.data.materials.new("water")
    mat.use_nodes = True
    t = mat.node_tree
    node = t.nodes["Principled BSDF"]
    node.inputs["Roughness"].default_value = rough
    node.inputs["IOR"].default_value = 1.333
    look, split, deep, foam, noise, white = (t.nodes.new(f"ShaderNode{kind}") for kind in ("Attribute", "SeparateXYZ", "ValToRGB", "Mix", "TexNoise", "ValToRGB"))
    look.attribute_name = "look"
    t.links.new(look.outputs["Vector"], split.inputs[0])
    deep.color_ramp.elements[0].position, deep.color_ramp.elements[0].color = 0.3, (0.004, 0.026, 0.040, 1)
    deep.color_ramp.elements[1].position, deep.color_ramp.elements[1].color = 1.0, (0.008, 0.047, 0.060, 1)
    t.links.new(split.outputs["Y"], deep.inputs["Fac"])
    where = t.nodes.new("ShaderNodeTexCoord")
    noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = grain, 5.0
    t.links.new(where.outputs["Object"], noise.inputs["Vector"])
    for i, (at, value) in enumerate(lace):
        stop = white.color_ramp.elements[i] if i < 2 else white.color_ramp.elements.new(at)
        stop.position, stop.color = at, (value, value, value, 1)
    t.links.new(noise.outputs[0], white.inputs[0])
    much = t.nodes.new("ShaderNodeMath")
    much.operation = "MULTIPLY"
    t.links.new(white.outputs[0], much.inputs[0])
    t.links.new(split.outputs["X"], much.inputs[1])
    foam.data_type = "RGBA"
    foam.inputs[7].default_value = (0.78, 0.82, 0.83, 1)
    t.links.new(much.outputs[0], foam.inputs[0])
    t.links.new(deep.outputs[0], foam.inputs[6])
    t.links.new(foam.outputs[2], node.inputs["Base Color"])
    return mat


def draw_strip(name: str, panorama: str, out: str, quality: float) -> None:
    s = STRIPS[name]
    waves = Waves(s.length, max(256, round(s.cells * min(1.0, 0.4 + quality))), s.height, min(LONGEST, s.length / 3), 5)
    for moment, t in (("a", 3.0), ("b", 3.75)):
        path = f"{out}/{name}_{moment}.png"
        if not stage.done(path):
            view_strip(s, waves, t, panorama, quality)
            stage.render(path)
    print(name, "edges", [round(e, 2) for e in s.edges], flush=True)


def view_strip(s: Strip, waves: Waves, t: float, panorama: str, quality: float, bump=None, **look) -> None:
    """Puts the sea and the camera of a strip up."""
    pitch = math.atan(SEA_EYE / s.distance)
    top, bottom = s.edges
    k = max(0.35, quality)
    size = (round(s.length * s.scale * s.px * k) + 2 * EDGE, round((bottom - top) * s.px * k))
    wide = s.length * size[0] / (size[0] - 2 * EDGE)
    deep = (bottom - top) / s.scale / math.sin(pitch)
    scene = stage.reset(max(8, round(64 * quality)))
    stage.daylight(scene, panorama, sky=1.0, sun=4.4)
    # Seen from the side at one angle: as much depth as fills the picture, a little more on both ends.
    obj = grid(waves, t, -wide * 0.04 - 1, wide * 1.04 + 1, -deep / 2 - 2, deep / 2 + 3, bump)
    obj.data.materials.append(water(s.rough, **look))
    stage.camera(scene, (s.length / 2, 0, 0), 0, math.degrees(pitch), wide, size)
    scene.render.film_transparent = False


# ---------------------------------------------------------------- what the ferry does to the water

def bow_wave(x: np.ndarray, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The steady wave that runs from the bow outwards and stays with the ship: added height and foam.

    Foam over 1 is white without gaps. That is how the wave breaks at the stem; along the side it falls to pieces.
    """
    height, foam = np.zeros_like(x), np.zeros_like(x)
    aft = 27.0 - x
    out = np.abs(z)
    for n, (start, tall, wide) in enumerate(((0.0, 0.8, 0.75), (9.0, 0.32, 1.0), (19.0, 0.22, 1.3))):
        run = aft - start
        crest = 0.6 + run * 0.34 + ferry.BEAM * 0.72 * np.clip(run / 14, 0, 1) ** 0.6
        away = (out - crest) / (wide * (1 + np.clip(run, 0, 60) * 0.03))
        rise, late = np.clip(run / 1.5, 0, 1), np.clip(run, 0, None)
        height += tall * rise * np.exp(-late / 26 - away ** 2)
        if n == 0:
            much = rise * (1.7 * np.exp(-late / 6) + 0.95 * np.exp(-late / 24))
            foam = much * np.where(away > -0.1, np.exp(-((away + 0.1) / 1.15) ** 2), 0.4 + 0.6 * np.exp(-((away + 0.1) / 0.8) ** 2))
    return height, foam


def draw_under(panorama: str, out: str, quality: float) -> None:
    """The same water with and without the ferry, seen like the ferry itself."""
    view = VIEWS["ferry_water"]
    waves = Waves(80, 1024, 0.42, LONGEST, 5)
    for name in ("with", "without"):
        if stage.done(f"{out}/ferry_water_{name}.png"):
            continue
        stage._made.clear()
        scene = stage.reset(max(12, round(72 * quality)))
        stage.daylight(scene, panorama, sky=1.0, sun=4.4)
        set_camera(scene, view, max(0.35, quality))
        obj = grid(waves, 3.0, -85, 45, -26, 40, bow_wave if name == "with" else None)
        obj.data.materials.append(water(0.05))
        if name == "with":
            for (color, rough, metal), pieces in ferry.make().items():
                part = stage.solid("ferry", pieces, stage.finish(srgb(color), rough, metal, coat=False), 35)
                part.visible_camera = False
        stage.render(f"{out}/ferry_water_{name}.png")


FOAM = Strip(60, 50.3, 71.5, 40, 0.3, 640, 24)


def draw_foam(panorama: str, out: str, quality: float) -> None:
    """Foam that the ship leaves on the water, drawn out along its way."""
    waves = Waves(FOAM.length, FOAM.cells, FOAM.height, 7.0, 9)
    for name, much in (("with", 1.0), ("without", 0.0)):
        path = f"{out}/foam_{name}.png"
        if not stage.done(path):
            view_strip(FOAM, waves, 3.0, panorama, quality, lambda x, z, m=much: (np.zeros_like(x), np.full_like(x, m)), lace=THREADS, grain=0.7)
            stage.render(path)
    print("foam edges", [round(e, 2) for e in FOAM.edges], flush=True)


def draw_ferry(panorama: str, out: str, quality: float) -> None:
    """The ship itself; the waves cut it off at the water."""
    if stage.done(f"{out}/ferry.png"):
        return
    view = VIEWS["ferry"]
    stage._made.clear()
    scene = stage.reset(max(12, round(40 * quality)))
    light(scene, panorama, view.side, (0.045, 0.1, 0.12))
    set_camera(scene, view, max(0.4, quality))
    for (color, rough, metal), pieces in ferry.make().items():
        stage.solid("ferry", pieces, stage.finish(srgb(color), rough, metal, coat=rough < 0.45 and metal < 0.5), 35)
    sea = grid(Waves(80, 512, 0.42, LONGEST, 5), 3.0, -60, 45, -30, 60, bow_wave)
    # The paint of the hull mirrors it. Foam and glints of the sun would stand still there like dirt, so this water has neither.
    sea.data.materials.append(water(0.45, lace=((0, 0), (1, 0))))
    sea.is_holdout = True
    stage.render(f"{out}/ferry.png")


if __name__ == "__main__":
    panorama_, out_, quality_ = sys.argv[1], sys.argv[2], float(sys.argv[3])
    others = {"under": draw_under, "foam": draw_foam, "ferry": draw_ferry}
    for one in sys.argv[4:] or [*STRIPS, *others]:
        if one in others:
            others[one](panorama_, out_, quality_)
        else:
            draw_strip(one, panorama_, out_, quality_)
