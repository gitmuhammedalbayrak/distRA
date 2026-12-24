"""The studio for the pictures of the ride: late morning light, a long lens, and our models in Blender's Cycles.

Our models use x forward, y up, z to the right; Blender wants z up: (x, y, z) becomes (x, -z, y).
"""

from __future__ import annotations

import math
import os
import sys
from collections import defaultdict
from collections.abc import Sequence
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "furniture"))
from kit import Model, Piece, srgb  # noqa: E402

SUN = (0.42, 0.72, 0.55)     # direction to the sun: ahead of the vehicle, high, on the side of the camera


def blend(v: np.ndarray) -> np.ndarray:
    return np.stack([v[..., 0], -v[..., 2], v[..., 1]], -1)


def reset(samples: int = 48, threads: int = 3) -> bpy.types.Scene:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    c = scene.cycles
    c.device = "CPU"
    c.samples = samples
    c.use_denoising = True
    c.denoiser = "OPENIMAGEDENOISE"
    c.max_bounces, c.diffuse_bounces, c.glossy_bounces, c.transparent_max_bounces = 6, 2, 3, 24
    c.caustics_reflective = c.caustics_refractive = False
    c.sample_clamp_indirect = 4
    scene.render.threads_mode, scene.render.threads = "FIXED", threads
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    return scene


def daylight(scene: bpy.types.Scene, panorama: str, sky: float = 1.0, sun: float = 4.0, turn: float = 0.0,
             towards: Sequence[float] = SUN, below: Sequence[float] | None = None) -> None:
    """Sun and the light of a photographed landscape all around.

    below: colour of a plain ground. Then glass and paint mirror only that and a plain sky, because what passes by them is
    laid over the picture later.
    """
    world = scene.world = bpy.data.worlds.new("day")
    world.use_nodes = True
    tree = world.node_tree
    out = tree.nodes["Background"]
    picture = tree.nodes.new("ShaderNodeTexEnvironment")
    picture.image = bpy.data.images.load(panorama)
    if picture.image.size[0] > 2048:
        picture.image.scale(2048, 1024)        # it only lights the scene
    world.cycles.sampling_method, world.cycles.sample_map_resolution = "MANUAL", 512
    where, rot = tree.nodes.new("ShaderNodeTexCoord"), tree.nodes.new("ShaderNodeMapping")
    rot.inputs["Rotation"].default_value[2] = math.radians(turn)
    tree.links.new(where.outputs["Generated"], rot.inputs["Vector"])
    tree.links.new(rot.outputs["Vector"], picture.inputs["Vector"])
    tree.links.new(picture.outputs["Color"], out.inputs["Color"])
    if below is not None:
        ray, up, ramp, mix = (tree.nodes.new(f"ShaderNode{kind}") for kind in ("LightPath", "SeparateXYZ", "ValToRGB", "Mix"))
        stops = ((0.0, [c * 0.7 for c in below]), (0.47, below), (0.54, (0.42, 0.5, 0.56)), (0.68, (0.36, 0.5, 0.72)), (1.0, (0.14, 0.27, 0.56)))
        for i, (at, color) in enumerate(stops):
            stop = ramp.color_ramp.elements[i] if i < 2 else ramp.color_ramp.elements.new(at)
            stop.position, stop.color = at, (*color, 1)
        half = tree.nodes.new("ShaderNodeMapRange")
        half.inputs["From Min"].default_value = -1
        mix.data_type = "RGBA"
        tree.links.new(where.outputs["Generated"], up.inputs["Vector"])
        tree.links.new(up.outputs["Z"], half.inputs["Value"])
        tree.links.new(half.outputs[0], ramp.inputs["Fac"])
        tree.links.new(ray.outputs["Is Glossy Ray"], mix.inputs[0])
        tree.links.new(picture.outputs["Color"], mix.inputs[6])
        tree.links.new(ramp.outputs["Color"], mix.inputs[7])
        tree.links.new(mix.outputs[2], out.inputs["Color"])
    out.inputs["Strength"].default_value = sky
    lamp = bpy.data.lights.new("sun", "SUN")
    lamp.energy, lamp.angle, lamp.color = sun, math.radians(0.6), (1.0, 0.93, 0.82)
    node = bpy.data.objects.new("sun", lamp)
    d = Vector(blend(np.array(towards, dtype=float))).normalized()
    node.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(node)


def camera(scene: bpy.types.Scene, look_at: Sequence[float], yaw: float, pitch: float, width: float, size: tuple[int, int],
           distance: float = 0.0, shift: tuple[float, float] = (0.0, 0.0)) -> bpy.types.Object:
    """Looks at a point from the right side of the bus. yaw: degrees towards its front; pitch: degrees downwards.

    width: metres across the picture at that point. distance 0: orthographic, otherwise a long lens that far away.
    """
    cam = bpy.data.cameras.new("camera")
    node = bpy.data.objects.new("camera", cam)
    a, b = math.radians(yaw), math.radians(pitch)
    back = np.array([math.sin(a) * math.cos(b), math.sin(b), math.cos(a) * math.cos(b)])
    far = distance or 1000.0                    # in front of everything that a flat picture shows
    node.location = Vector(blend(np.array(look_at, dtype=float) + back * far))
    node.rotation_euler = Vector(blend(back)).to_track_quat("Z", "Y").to_euler()
    cam.clip_end = 5000
    if distance:
        cam.sensor_width = 36
        cam.lens = 36 * distance / width
    else:
        cam.type = "ORTHO"
        cam.ortho_scale = width if size[0] >= size[1] else width * size[1] / size[0]
    cam.shift_x, cam.shift_y = shift
    scene.collection.objects.link(node)
    scene.camera = node
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    return node


# ---------------------------------------------------------------- materials

_made: dict[tuple, bpy.types.Material] = {}


def _principled(name: str) -> tuple[bpy.types.Material, bpy.types.Node]:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    return mat, mat.node_tree.nodes["Principled BSDF"]


def finish(color: Sequence[float], roughness: float, metallic: float, coat: bool = False) -> bpy.types.Material:
    key = ("paint", tuple(round(c, 4) for c in color), round(roughness, 3), round(metallic, 3), coat)
    if key not in _made or _made[key].name not in bpy.data.materials:
        mat, node = _principled("finish")
        node.inputs["Base Color"].default_value = (*color, 1)
        node.inputs["Roughness"].default_value = max(0.02, roughness)
        node.inputs["Metallic"].default_value = metallic
        if coat:
            node.inputs["Coat Weight"].default_value = 1.0
            node.inputs["Coat Roughness"].default_value = 0.02
        _made[key] = mat
    return _made[key]


def glass(name: str, tint: Sequence[float], ior: float = 1.52) -> bpy.types.Material:
    """Thin pane: lets through what `tint` leaves and mirrors like glass, without bending the light."""
    if name in _made:
        return _made[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    t = mat.node_tree
    t.nodes.clear()
    clear, shine = t.nodes.new("ShaderNodeBsdfTransparent"), t.nodes.new("ShaderNodeBsdfGlossy")
    clear.inputs["Color"].default_value = (*tint, 1)
    shine.inputs["Roughness"].default_value = 0.0
    fresnel, twice = t.nodes.new("ShaderNodeFresnel"), t.nodes.new("ShaderNodeMath")
    fresnel.inputs["IOR"].default_value = ior
    twice.operation, twice.use_clamp = "MULTIPLY", True
    twice.inputs[1].default_value = 1.7        # a pane mirrors on both of its faces
    mix, out = t.nodes.new("ShaderNodeMixShader"), t.nodes.new("ShaderNodeOutputMaterial")
    t.links.new(fresnel.outputs[0], twice.inputs[0])
    t.links.new(twice.outputs[0], mix.inputs[0])
    t.links.new(clear.outputs[0], mix.inputs[1])
    t.links.new(shine.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], out.inputs[0])
    _made[name] = mat
    return mat


def shine(name: str, color: Sequence[float], strength: float) -> bpy.types.Material:
    if name not in _made:
        mat, node = _principled(name)
        node.inputs["Base Color"].default_value = (*color, 1)
        node.inputs["Emission Color"].default_value = (*color, 1)
        node.inputs["Emission Strength"].default_value = strength
        _made[name] = mat
    return _made[name]


def hole() -> bpy.types.Material:
    """The picture is clear here, whatever stands behind: the page lays something under it. What stands before it stays."""
    if "hole" not in _made:
        mat = _made["hole"] = bpy.data.materials.new("hole")
        mat.use_nodes = True
        t = mat.node_tree
        t.nodes.clear()
        t.links.new(t.nodes.new("ShaderNodeHoldout").outputs[0], t.nodes.new("ShaderNodeOutputMaterial").inputs[0])
    return _made["hole"]


# ---------------------------------------------------------------- models

def solid(name: str, pieces: Sequence[Piece], mat: bpy.types.Material, crease: float = 40) -> bpy.types.Object:
    """Pieces that share a material as one object; normals that a piece brings along are kept."""
    from kit import corners
    pos, nrm, uv = [], [], []
    for p in pieces:
        a, b, c, *_ = corners(p, (1, 1, 1), crease)
        pos.append(a)
        nrm.append(b)
        uv.append(c)
    v, n, w = blend(np.concatenate(pos)), blend(np.concatenate(nrm)), np.concatenate(uv)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(x) for x in v], [], [(i, i + 1, i + 2) for i in range(0, len(v), 3)])
    layer = mesh.uv_layers.new(name="uv")
    layer.data.foreach_set("uv", w.astype(np.float32).ravel())
    mesh.shade_smooth()
    mesh.normals_split_custom_set([tuple(x) for x in n])
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def place(model: Model, at: Sequence[float] = (0, 0, 0), turn: float = 0.0, skip: Sequence[str] = ()) -> list[bpy.types.Object]:
    """All parts of a model, one object per finish. turn: degrees around the upright axis."""
    groups: dict[tuple, list] = defaultdict(list)
    for piece, slot, color, _, _crease in model.parts:
        if slot in skip:
            continue
        key: tuple = (slot,)
        if slot == "paint":
            key = (slot, tuple(color), *piece.uv[0][0])
        elif slot == "lamp":
            key = (slot, tuple(color))
        elif slot == "print":
            key = (slot, max(v for f in piece.uv for _, v in f) > 0.5)
        groups[key].append(piece)
    made = []
    m = Matrix.Translation(Vector(blend(np.array(at, dtype=float)))) @ Matrix.Rotation(math.radians(turn), 4, "Z")
    for key, pieces in groups.items():
        obj = solid(f"{model.name}-{key[0]}", pieces, material(key))
        obj.matrix_world = m
        made.append(obj)
    return made


def material(key: tuple) -> bpy.types.Material:
    slot = key[0]
    if slot == "paint":
        _, color, rough, metal = key
        return finish(color, rough, metal, coat=rough < 0.36 and metal < 0.7)
    if slot == "glass":
        return glass("dark pane", (0.30, 0.36, 0.35))
    if slot == "clear":
        return glass("clear pane", (0.80, 0.88, 0.86))
    if slot == "lamp":
        return shine(f"lamp {key[1]}", key[1], 1.6 if key[1][0] > 0.9 else 0.25)
    if slot == "print":
        return hole() if key[1] else finish(srgb("#e9e9e6"), 0.5, 0.0)
    raise KeyError(slot)


BAND = 3e6               # samples in one band: less than a minute of work, also behind many leaves
LAP = 12                 # rows that a band has more on both sides: the filter against noise needs neighbours


def done(*paths: str) -> bool:
    """Nothing to do: these pictures are there already."""
    return all(Path(p).exists() for p in paths)


def render(path: str) -> None:
    """Renders the scene. A picture that is there already stays as it is, and a large one is made in bands that are kept:
    a run that was stopped goes on where it was."""
    if done(path):
        return
    target = Path(path)
    scene = bpy.context.scene
    r = scene.render
    w, h = r.resolution_x, r.resolution_y
    count = max(1, round(w * h * scene.cycles.samples / BAND))
    edges = [round(h * i / count) for i in range(count + 1)]
    bands = []
    r.use_border = r.use_crop_to_border = True
    for i in range(count):                                          # from the bottom to the top, as Blender counts
        low, high = max(0, edges[i] - LAP), min(h, edges[i + 1] + LAP)
        # A quarter of a pixel more, because Blender cuts off what follows the point.
        r.border_min_y, r.border_max_y = (low + 0.25) / h, min(1.0, (high + 0.25) / h)
        # The name says what the band shows: one of a run with another division or size must not be taken for it.
        band = target.with_suffix(f".{w}x{h}_{low}-{high}.png")
        if not band.exists():
            _draw(band)
        bands.append(_pixels(band)[edges[i] - low:edges[i + 1] - low])
    r.use_border = r.use_crop_to_border = False
    _save(np.concatenate(bands), target)
    for band in target.parent.glob(f"{target.stem}.*.png"):
        band.unlink()


def _draw(target: Path) -> None:
    part = target.with_suffix(".part.png")        # half a file must not look like a finished one
    bpy.context.scene.render.filepath = str(part)
    # Blender reports every step on the console.
    sys.stdout.flush()
    keep, quiet = os.dup(1), os.open(os.devnull, os.O_WRONLY)
    os.dup2(quiet, 1)
    try:
        bpy.ops.render.render(write_still=True)
    finally:
        os.dup2(keep, 1)
        os.close(keep)
        os.close(quiet)
    part.replace(target)


def _pixels(file: Path) -> np.ndarray:
    """Rows from the bottom to the top, as they are stored: colours are not converted."""
    image = bpy.data.images.load(str(file))
    image.colorspace_settings.name = "Non-Color"
    w, h = image.size
    px = np.empty(w * h * 4, dtype=np.float32)
    image.pixels.foreach_get(px)
    bpy.data.images.remove(image)
    return px.reshape(h, w, 4)


def _save(px: np.ndarray, target: Path) -> None:
    h, w, _ = px.shape
    image = bpy.data.images.new("whole", w, h, alpha=True)
    image.colorspace_settings.name = "Non-Color"
    image.alpha_mode = "STRAIGHT"
    image.pixels.foreach_set(px.ravel())
    part = target.with_suffix(".part.png")
    image.filepath_raw, image.file_format = str(part), "PNG"
    image.save()
    bpy.data.images.remove(image)
    part.replace(target)
