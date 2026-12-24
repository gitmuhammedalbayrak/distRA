"""The pictures of the vehicle that stands still in the ride while the land passes.

    <blender python> tools/assets/journey/vehicle.py <panorama> <out dir> <quality 0..1> <bus|bus_home|rim ...>

One pinhole camera for everything: it stands some metres above the road, `near` metres from the side of the vehicle, and
looks level along TURN. Positions in the picture count in metres at that distance, from the point on the horizon that it
looks at. The bus becomes:
    <name>.png        the body, which sways; the sign over the windscreen is a hole, in which the page writes
    <name>_glass.png  where its panes are, so that the passing land can be mirrored in them
    <name>_under.png  shadow, tyres and everything else that stays on the road
<name>.json holds the frame of the pictures and where the wheels are.
"""

from __future__ import annotations

import json
import math
import sys
from collections.abc import Sequence
from dataclasses import dataclass

import bpy
import bus
import numpy as np
import stage
from kit import Model, Piece, board, srgb
from land import EYE, NEAR
from mathutils import Matrix

TURN = 24.0                                     # degrees between the line of sight and the straight view from the side
SEA_EYE, SEA_NEAR = 6.2, 60.0                   # the ferry (sea.py) is watched from the deck of another ship


@dataclass
class View:
    side: int                                   # 1: seen from the right (heading right), -1: from the left (heading left)
    distance: float                             # to the plane of that side
    at: float                                   # place along the vehicle in the middle of the picture
    frame: tuple[float, float, float, float]    # left, top, right, bottom of the pictures
    px: float                                   # pixels per metre
    half: float = 1.2                           # half the width of the vehicle
    eye: float = EYE
    near: float = NEAR                          # where one metre in the picture is one metre


VIEWS = {
    "bus": View(1, NEAR, 0.35, (-4.75, -1.5, 4.75, 2.75), 160),
    "bus_home": View(-1, NEAR + 3.4, 0.35, (-4.4, -1.35, 4.4, 2.5), 160),
    "ferry": View(1, SEA_NEAR, 5.6, (-24.0, -11.0, 26.4, 8.2), 34, 5.9, SEA_EYE, SEA_NEAR),
    "ferry_water": View(1, SEA_NEAR, 5.6, (-25.0, 3.2, 28.0, 12.0), 22, 5.9, SEA_EYE, SEA_NEAR),
}


def basis(view: View) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Place of the eye, line of sight, and what is right in the picture, in the axes of the vehicle."""
    a = math.radians(TURN)
    out = np.array([math.sin(a), 0, view.side * math.cos(a)])
    eye = np.array([view.at, view.eye, view.side * view.half]) + out * view.distance
    right = np.cross(-out, [0, 1, 0])
    return eye, -out, right


def seen(view: View, p: np.ndarray) -> np.ndarray:
    """Where a point is in the picture: right and down from the point the eye looks at, in metres at view.near."""
    eye, ahead, right = basis(view)
    d = np.asarray(p, dtype=float) - eye
    depth = d @ ahead
    return np.stack([d @ right, -d[..., 1]], -1) * (view.near / depth)[..., None]


def set_camera(scene: bpy.types.Scene, view: View, k: float) -> None:
    eye, ahead, _ = basis(view)
    left, top, right, bottom = view.frame
    wide = right - left
    size = (round(wide * view.px * k), round((bottom - top) * view.px * k))
    yaw = math.degrees(math.atan2(-ahead[0], -ahead[2]))
    node = stage.camera(scene, eye + ahead * view.near, yaw, 0, wide, size, view.near)
    node.data.sensor_fit = "HORIZONTAL"
    node.data.shift_x, node.data.shift_y = (left + right) / 2 / wide, -(top + bottom) / 2 / wide


def is_under(part: tuple) -> bool:
    """Wells, axles and the shaded underside do not belong to the body: they stay while it sways."""
    return part[1] == "paint" and np.allclose(part[2], srgb(bus.SHADE[0]), atol=1e-6) and part[0].v[:, 1].max() < 1.0


def number() -> list[bpy.types.Object]:
    """What stands on the front plate, as journey/bus.js prints it in the city."""
    middle = bus.point(np.array(0.0), np.array(0.617)) + [0.017, 0, 0]
    text = bpy.data.curves.new("number", "FONT")
    text.body, text.size, text.space_character = "00 DRA 26", 0.083, 0.92
    text.align_x, text.align_y = "CENTER", "CENTER"
    text.materials.append(stage.finish(srgb("#16181a"), 0.6, 0.0))
    letters = bpy.data.objects.new("number", text)
    # It lies on the plate and is read from the front.
    letters.matrix_world = Matrix(((0, 0, 1, middle[0]), (1, 0, 0, 0.024), (0, 1, 0, middle[1]), (0, 0, 0, 1)))
    bpy.context.scene.collection.objects.link(letters)
    return [letters, stage.solid("country", [board((0.001, 0.105, 0.046)).at(middle[0], middle[1], 0.232)], stage.finish(srgb("#1f4fa3"), 0.6, 0.0))]


def build_bus() -> tuple[list, list, list]:
    """Objects of the body, of what stays on the road, and the four wheels."""
    parts = bus.make()
    body, below = Model("body", (8, 2.4, 3.2)), Model("under", (8, 2.4, 3.2))
    for part in parts["govde"].parts:
        (below if is_under(part) else body).parts.append(part)
    hull = [*stage.place(body), *stage.place(parts["sofor"]), *stage.place(parts["kapi"], bus.DOOR_AT), *number()]
    wheels = [stage.place(parts["teker"], p, 180 if p[2] < 0 else 0) for p in bus.PLACES.values()]
    return hull, stage.place(below), wheels


def spin(objects: Sequence, axle: Sequence[float], degrees: float) -> None:
    """Turns a wheel around its axle while the shutter is open."""
    pivot = bpy.data.objects.new("axle", None)
    bpy.context.scene.collection.objects.link(pivot)
    pivot.location = stage.blend(np.array(axle, dtype=float))
    bpy.context.view_layer.update()
    for obj in objects:
        world = obj.matrix_world.copy()
        obj.parent = pivot
        obj.matrix_parent_inverse = pivot.matrix_world.inverted()
        obj.matrix_world = world
        obj.cycles.use_motion_blur = True
        obj.cycles.motion_steps = 4
    pivot.rotation_mode = "XYZ"
    for frame, a in ((0, 0.0), (2, degrees)):
        pivot.rotation_euler[1] = math.radians(a)
        pivot.keyframe_insert("rotation_euler", index=1, frame=frame)
    for curve in pivot.animation_data.action.fcurves:
        for key in curve.keyframe_points:
            key.interpolation = "LINEAR"


def road() -> bpy.types.Object:
    slab = Piece([(-80, 0, 80), (80, 0, 80), (80, 0, -80), (-80, 0, -80)], [(0, 1, 2, 3)], [[(0, 0)] * 4])
    return stage.solid("road", [slab], stage.finish((0.15, 0.145, 0.14), 0.9, 0.0))


def light(scene: bpy.types.Scene, panorama: str, side: int, below: Sequence[float] = (0.1, 0.11, 0.085)) -> None:
    x, y, z = stage.SUN
    stage.daylight(scene, panorama, sky=1.25, sun=4.4, turn=200 if side > 0 else 20, towards=(x, y, z * side), below=below)


def draw_bus(name: str, panorama: str, out: str, quality: float) -> None:
    if stage.done(f"{out}/{name}.png", f"{out}/{name}_under.png", f"{out}/{name}_glass.png", f"{out}/{name}.json"):
        return
    view = VIEWS[name]
    k = max(0.4, quality)
    stage._made.clear()
    scene = stage.reset(max(12, round(48 * quality)))
    light(scene, panorama, view.side)
    set_camera(scene, view, k)
    hull, below, wheels = build_bus()
    lower = [*below, *(o for w in wheels for o in w)]
    ground = road()
    ground.visible_camera = False
    for obj in lower:
        obj.is_holdout = True                   # a hole in the body where a wheel stands before its well
    stage.render(f"{out}/{name}.png")

    # Shadow, wheels and wells. The body is there for the light, but the eye does not see it.
    for obj in hull:
        obj.visible_camera = False
    for obj in lower:
        obj.is_holdout = False
    ground.visible_camera = True
    ground.is_shadow_catcher = True
    scene.render.use_motion_blur = True
    scene.render.motion_blur_shutter = 1.0
    scene.frame_set(1)
    for objects, axle in zip(wheels, bus.PLACES.values(), strict=True):
        spin(objects, axle, 72)
    stage.render(f"{out}/{name}_under.png")

    glass_mask(scene, view, hull, [*lower, ground], f"{out}/{name}_glass.png")
    facts(name, view, out)


def glass_mask(scene: bpy.types.Scene, view: View, hull: Sequence, others: Sequence, path: str) -> None:
    white, black = stage.shine("mask white", (1, 1, 1), 1.0), stage.shine("mask black", (0, 0, 0), 0.0)
    white.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0, 0, 0, 1)
    scene.render.use_motion_blur = False
    for obj in others:
        obj.hide_render = True
    for obj in hull:
        obj.visible_camera = True
        obj.data.materials[0] = white if obj.data.materials[0].name.startswith(("dark pane", "clear pane")) else black
    scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0
    for lamp in bpy.data.lights:
        lamp.energy = 0
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    stage.render(path)


def facts(name: str, view: View, out: str) -> None:
    """Where the page finds the wheels: middle of each rim and the slanted circle it became."""
    wheels = []
    for axle in bus.PLACES.values():
        if axle[2] * view.side < 0:
            continue
        mid = np.array([axle[0], axle[1], view.side * (bus.TRACK + 0.04)])
        at = seen(view, mid)
        x, y = seen(view, mid + [0.1 * view.side, 0, 0]) - at, seen(view, mid + [0, 0.1, 0]) - at
        wheels.append({"at": at.round(4).tolist(), "matrix": (np.concatenate([x, -y]) * 10).round(4).tolist()})
    with open(f"{out}/{name}.json", "w") as fh:
        json.dump({"frame": view.frame, "wheels": wheels}, fh)
    print(name, wheels, flush=True)


def draw_wheel(out: str, quality: float) -> None:
    """The rim from the front in even light, a little blurred by its turning: the page lays it over the wheels and turns it."""
    if stage.done(f"{out}/rim.png"):
        return
    stage._made.clear()
    scene = stage.reset(max(16, round(200 * quality)))
    world = scene.world = bpy.data.worlds.new("even")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (1, 1, 1, 1)
    objects = stage.place(bus.make()["teker"])
    spin(objects, (0, 0, 0), 26)
    scene.render.use_motion_blur, scene.render.motion_blur_shutter = True, 1.0
    scene.frame_set(1)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    stage.camera(scene, (0, 0, 0), 0, 0, 0.52, (128, 128))
    stage.render(f"{out}/rim.png")


if __name__ == "__main__":
    panorama_, out_, quality_ = sys.argv[1], sys.argv[2], float(sys.argv[3])
    for one in sys.argv[4:] or ("bus", "bus_home", "rim"):
        if one == "rim":
            draw_wheel(out_, quality_)
        else:
            draw_bus(one, panorama_, out_, quality_)
