"""Picture for the technology panel: a hall of pointed arches drawn in light, rendered with Blender's Cycles.

The arches are those of a Seljuk portal, the star at the end is the one of the distRA emblem.
"""

from __future__ import annotations

import math

import bpy
import numpy as np
from kit import Piece, board, loft, tube
from pictures import Pixels
from registry import cache_dir

NEAR, MIDDLE, FAR = np.array([0.42, 0.07, 1.0]), np.array([0.07, 0.2, 1.0]), np.array([0.04, 0.72, 1.0])


def arch(half: float, spring: float, rise: float, n: int = 22) -> np.ndarray:
    """Outline of a pointed opening from the left foot over the top to the right foot."""
    r = (half * half + rise * rise) / (2 * half)
    end = math.asin(rise / r)
    left = [(-half, 0.0)] + [(-half + r - r * math.cos(a), spring + r * math.sin(a)) for a in np.linspace(0, end, n)]
    return np.array(left + [(-x, y) for x, y in left[-2::-1]])


def glow(t: float) -> np.ndarray:
    """Colour of the light at depth t (0 near, 1 far)."""
    return NEAR + (MIDDLE - NEAR) * t * 2 if t < 0.5 else MIDDLE + (FAR - MIDDLE) * (t - 0.5) * 2


class Stage:
    """A scene of its own, y up and seen along -z like everything else here."""

    def __init__(self) -> None:
        self.scene = bpy.data.scenes.new("picture")
        self.scene.world = bpy.data.worlds.new("night")
        self.scene.world.use_nodes = True
        self.scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.0012, 0.0014, 0.005, 1)

    def material(self, color, rough: float = 0.4, metal: float = 0.0, light: float = 0.0,
                 uneven: float = 0.0) -> bpy.types.Material:
        mat = bpy.data.materials.new("m")
        mat.use_nodes = True
        tree = mat.node_tree
        p = tree.nodes["Principled BSDF"]
        p.inputs["Base Color"].default_value = (*color, 1)
        p.inputs["Roughness"].default_value = rough
        p.inputs["Metallic"].default_value = metal
        if light:
            p.inputs["Emission Color"].default_value = (*color, 1)
            p.inputs["Emission Strength"].default_value = light
        if uneven:
            noise, bump = tree.nodes.new("ShaderNodeTexNoise"), tree.nodes.new("ShaderNodeBump")
            noise.inputs["Scale"].default_value = 1.6
            bump.inputs["Strength"].default_value = uneven
            tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
            tree.links.new(bump.outputs["Normal"], p.inputs["Normal"])
        return mat

    def put(self, piece: Piece, mat: bpy.types.Material, smooth: bool = False) -> None:
        mesh = bpy.data.meshes.new("p")
        mesh.from_pydata(piece.v.tolist(), [], [list(f) for f in piece.f])
        mesh.materials.append(mat)
        if smooth:
            mesh.shade_smooth()
        self.scene.collection.objects.link(bpy.data.objects.new("p", mesh))

    def shoot(self, eye: tuple[float, float, float], tilt: float, lens: float, w: int, h: int, samples: int) -> Pixels:
        """The picture in linear light, row 0 on top."""
        cam = bpy.data.cameras.new("c")
        cam.lens = lens
        ob = bpy.data.objects.new("c", cam)
        ob.location, ob.rotation_euler = eye, (math.radians(tilt), 0, 0)
        self.scene.collection.objects.link(ob)
        self.scene.camera = ob
        r = self.scene.render
        r.engine, r.resolution_x, r.resolution_y, r.resolution_percentage = "CYCLES", w, h, 100
        self.scene.cycles.samples, self.scene.cycles.use_denoising = samples, True
        self.scene.cycles.sample_clamp_indirect = 4
        r.image_settings.file_format, r.image_settings.color_depth = "OPEN_EXR", "16"
        path = cache_dir() / "render.exr"
        r.filepath = str(path)
        bpy.ops.render.render(write_still=True, scene=self.scene.name)
        img = bpy.data.images.load(str(path))
        px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1, :, :3]
        path.unlink()
        return px


def hall(w: int, h: int, samples: int = 110) -> Pixels:
    """The finished picture with display values 0..1."""
    stage = Stage()
    dark = stage.material((0.03, 0.03, 0.045), 0.3, 0.85)
    floor = stage.material((0.012, 0.012, 0.018), 0.1, uneven=0.035)
    count, step = 11, 2.4
    outer, inner = arch(2.35, 2.35, 2.6), arch(1.75, 2.35, 1.95)
    for i in range(-1, count):  # the first arch stands at the border of the picture
        z, t = -i * step, max(0, i) / (count - 1)
        rings = [[(x, y, z + d) for d in (0.0,) for x, y in ring] for ring in (outer, inner)]
        front = np.array(rings)
        back = front - [0, 0, 0.5]
        stage.put(loft([back[0], front[0], front[1], back[1]], caps=False), dark)
        color = glow(t)
        lamp = stage.material(color, light=16)
        stage.put(tube([(x * 0.985, y, z + 0.03) for x, y in inner], 0.021, 8), lamp, True)
        thin = stage.material(color, light=5)
        stage.put(tube([(x * 1.012, y * 1.004, z + 0.02) for x, y in outer], 0.008, 6), thin, True)
        for side in (-1, 1):
            for k in range(3):  # slits of light in the walls between the arches
                x = side * (2.5 + 0.02 * k)
                stage.put(board((0.02, 1.5 - 0.35 * k, 0.03), 0, "y").at(x, 1.5, z - 0.95 - 0.35 * k), thin)
            stage.put(board((0.3, 6.5, step), 0, "y").at(side * 2.68, 3.2, z - step / 2), dark)
    for ix in range(-3, 3):
        for iz in range(-1, count * 2 + 4):
            stage.put(board((1.19, 0.06, 1.19), 0.004, "x").at((ix + 0.5) * 1.2, -0.03, -iz * 1.2 + 0.6), floor)
    # The star: two squares, one turned by 45 degrees, with a disc of light behind them.
    end = -(count - 1) * step - 2.2
    white = stage.material((0.5, 0.88, 1.0), light=8)
    for turn in (0, 45):
        a = [math.radians(turn + 45 + 90 * k) for k in range(5)]
        stage.put(tube([(1.2 * math.cos(q), 2.45 + 1.2 * math.sin(q), end) for q in a], 0.04, 8), white, True)
    stage.put(board((9, 9, 0.1), 0, "x").at(0, 3, end - 1.6), stage.material((0.02, 0.16, 0.34), 0.9, light=0.35))
    light = stage.shoot((0, 1.62, 5.4), 5.2, 27, w, h, samples)
    return develop(light)


def develop(light: Pixels) -> Pixels:
    """Haze around the lights, then the curve of a film."""
    bright = np.clip(light - 0.55, 0, 9)
    haze = np.zeros_like(light)
    for wide, share in ((3, 0.16), (10, 0.12), (34, 0.09)):
        haze += share * blur(bright, wide)
    x = (light + haze) * 1.25
    film = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
    return np.clip(film, 0, 1) ** (1 / 2.2)


def blur(field: np.ndarray, wide: int) -> np.ndarray:
    """Three running means: nearly a Gaussian."""
    for _ in range(3):
        for axis in (0, 1):
            n = 2 * wide + 1
            pad = [(wide + 1, wide) if a == axis else (0, 0) for a in range(field.ndim)]
            total = np.cumsum(np.pad(field, pad, mode="edge"), axis)
            field = (np.take(total, range(n, total.shape[axis]), axis)
                     - np.take(total, range(total.shape[axis] - n), axis)) / n
    return field
