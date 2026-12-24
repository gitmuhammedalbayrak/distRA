"""Renders the foliage cards of the 3D world (twigs with leaves, blossoms, needles, reeds, flowers) with Blender.

Leaves are photographs (ambientCG LeafSet/Foliage/FlowerSet, CC0); this script arranges them on twigs in 3D and
renders albedo with ambient occlusion on a transparent background.
Usage: python leafcards.py <cacheDir> <outDir> [card ...]      (python with bpy 4.x; sources from fetch.mjs)
"""

import math
import os
import random
import sys

import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

CACHE, OUT = sys.argv[1], sys.argv[2]
ONLY = sys.argv[3:]
ACG = os.path.join(CACHE, "nature_acg")
TAU = math.tau


def clear() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = 48
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 6
    sc.cycles.transparent_max_bounces = 24
    sc.render.film_transparent = True
    sc.render.threads_mode = "FIXED"
    sc.render.threads = 3
    sc.view_settings.view_transform = "Standard"
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    world = bpy.data.worlds.new("w")
    sc.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)


def camera(w: float, h: float, px: int, y0: float = 0.0) -> None:
    """Orthographic view of x in [-w/2, w/2], y in [y0, y0 + h], looking along -z."""
    cam = bpy.data.cameras.new("cam")
    cam.type = "ORTHO"
    cam.ortho_scale = max(w, h)
    cam.clip_end = 100
    ob = bpy.data.objects.new("cam", cam)
    ob.location = (0, y0 + h / 2, 20)
    sc = bpy.context.scene
    sc.collection.objects.link(ob)
    sc.camera = ob
    k = px / max(w, h)
    sc.render.resolution_x, sc.render.resolution_y = round(w * k), round(h * k)


def pixels(img: bpy.types.Image) -> np.ndarray:
    a = np.empty(img.size[0] * img.size[1] * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(img.size[1], img.size[0], 4)


def cutouts(asset: str) -> tuple:
    """Material of a photo atlas plus the uv rectangles of the single leaves in it (bottom row first)."""
    d = os.path.join(ACG, asset)
    color = bpy.data.images.load(os.path.join(d, f"{asset}_1K-PNG_Color.png"), check_existing=True)
    alpha = bpy.data.images.load(os.path.join(d, f"{asset}_1K-PNG_Opacity.png"), check_existing=True)
    alpha.colorspace_settings.name = "Non-Color"
    solid = pixels(alpha)[:, :, 0] > 0.4
    step = 4
    small = solid[::step, ::step]
    label = np.zeros(small.shape, dtype=np.int32)
    boxes = []
    for sy, sx in np.argwhere(small):
        if label[sy, sx]:
            continue
        n = len(boxes) + 1
        stack = [(sy, sx)]
        label[sy, sx] = n
        ys, xs = [], []
        while stack:
            y, x = stack.pop()
            ys.append(y)
            xs.append(x)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    v, u = y + dy, x + dx
                    if 0 <= v < small.shape[0] and 0 <= u < small.shape[1] and small[v, u] and not label[v, u]:
                        label[v, u] = n
                        stack.append((v, u))
        boxes.append((min(xs), min(ys), max(xs) + 1, max(ys) + 1, len(xs)))
    big = max(b[4] for b in boxes)
    h, w = small.shape
    rects = [(b[0] / w, b[1] / h, b[2] / w, b[3] / h) for b in boxes if b[4] > big * 0.12]
    aspect = color.size[0] / color.size[1]
    return color, alpha, rects, aspect


def leaf_material(name: str, color, alpha, hue=0.5, sat=1.0, val=1.0, spread=0.22, tint=(1, 1, 1), translucent=0.2):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    out = t.nodes.new("ShaderNodeOutputMaterial")
    tex = t.nodes.new("ShaderNodeTexImage")
    tex.image = color
    a = t.nodes.new("ShaderNodeTexImage")
    a.image = alpha
    info = t.nodes.new("ShaderNodeObjectInfo")
    hsv = t.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Hue"].default_value = hue
    hsv.inputs["Saturation"].default_value = sat
    rng = t.nodes.new("ShaderNodeMapRange")
    rng.inputs["To Min"].default_value = val * (1 - spread)
    rng.inputs["To Max"].default_value = val * (1 + spread)
    mul = t.nodes.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1
    mul.inputs[7].default_value = (*tint, 1)
    diff = t.nodes.new("ShaderNodeBsdfDiffuse")
    trl = t.nodes.new("ShaderNodeBsdfTranslucent")
    mix = t.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = translucent
    clear_ = t.nodes.new("ShaderNodeBsdfTransparent")
    cut = t.nodes.new("ShaderNodeMixShader")
    link = t.links.new
    link(info.outputs["Random"], rng.inputs["Value"])
    link(rng.outputs[0], hsv.inputs["Value"])
    link(tex.outputs["Color"], hsv.inputs["Color"])
    link(hsv.outputs[0], mul.inputs[6])
    link(mul.outputs[2], diff.inputs[0])
    link(mul.outputs[2], trl.inputs[0])
    link(diff.outputs[0], mix.inputs[1])
    link(trl.outputs[0], mix.inputs[2])
    link(a.outputs["Color"], cut.inputs[0])
    link(clear_.outputs[0], cut.inputs[1])
    link(mix.outputs[0], cut.inputs[2])
    link(cut.outputs[0], out.inputs[0])
    return m


def flat_material(name: str, rgb, spread=0.2):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    out = t.nodes.new("ShaderNodeOutputMaterial")
    info = t.nodes.new("ShaderNodeObjectInfo")
    rng = t.nodes.new("ShaderNodeMapRange")
    rng.inputs["To Min"].default_value = 1 - spread
    rng.inputs["To Max"].default_value = 1 + spread
    hsv = t.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Color"].default_value = (*rgb, 1)
    diff = t.nodes.new("ShaderNodeBsdfDiffuse")
    t.links.new(info.outputs["Random"], rng.inputs["Value"])
    t.links.new(rng.outputs[0], hsv.inputs["Value"])
    t.links.new(hsv.outputs[0], diff.inputs[0])
    t.links.new(diff.outputs[0], out.inputs[0])
    return m


def leaf_mesh(rect, aspect, mat, size, *, width=1.0, fold=0.25, droop=0.35, axis="y", flip=False, nx=4, ny=6):
    """A leaf cut from a photo: petiole at the origin, tip along +y, `size` metres long, bent like a real one."""
    u0, v0, u1, v1 = rect
    pw, ph = (u1 - u0) * aspect, v1 - v0
    along, across = (ph, pw) if axis == "y" else (pw, ph)
    k = size / along
    verts, faces, uvs = [], [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            s, t = i / nx, j / ny
            x = (s - 0.5) * across * k * width
            y = t * size
            z = fold * abs(x) - droop * size * t * t
            verts.append((x, y, z))
            a = 1 - t if flip else t
            uvs.append((u0 + (u1 - u0) * s, v0 + (v1 - v0) * a) if axis == "y" else (u0 + (u1 - u0) * a, v0 + (v1 - v0) * s))
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            faces.append((a, a + 1, a + nx + 2, a + nx + 1))
    me = bpy.data.meshes.new("leaf")
    me.from_pydata(verts, [], faces)
    layer = me.uv_layers.new()
    for poly in me.polygons:
        poly.use_smooth = True
        for li in poly.loop_indices:
            layer.data[li].uv = uvs[me.loops[li].vertex_index]
    me.materials.append(mat)
    return me


def tube(points, radii, mat, sides=6):
    """Twig along points."""
    verts, faces = [], []
    for i, p in enumerate(points):
        d = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        a = d.orthogonal().normalized()
        b = d.cross(a)
        for k in range(sides):
            t = TAU * k / sides
            verts.append(p + (a * math.cos(t) + b * math.sin(t)) * radii[i])
    for i in range(len(points) - 1):
        for k in range(sides):
            n = (k + 1) % sides
            faces.append((i * sides + k, i * sides + n, (i + 1) * sides + n, (i + 1) * sides + k))
    me = bpy.data.meshes.new("twig")
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.materials.append(mat)
    ob = bpy.data.objects.new("twig", me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def put(me, at: Vector, direction: Vector, roll: float, scale=1.0):
    """Places a mesh whose +y runs along `direction`; roll 0 turns its face (+z) to the camera."""
    y = direction.normalized()
    z = Vector((0, 0, 1)) - y * y.z
    z = z.normalized() if z.length > 1e-3 else y.orthogonal().normalized()
    x = y.cross(z)
    m = Matrix((x, y, z)).transposed().to_4x4() @ Euler((0, roll, 0)).to_matrix().to_4x4()
    ob = bpy.data.objects.new("leaf", me)
    ob.matrix_world = Matrix.Translation(at) @ m @ Matrix.Scale(scale, 4)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def path(rng, start, direction, length, wander=0.25, steps=10, pull=Vector((0, 0, 0))):
    pts = [Vector(start)]
    d = Vector(direction).normalized()
    for _ in range(steps):
        d = (d + Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1))) * wander * 0.3 + pull / steps).normalized()
        pts.append(pts[-1] + d * (length / steps))
    return pts


def at(pts, t):
    f = min(max(t, 0), 0.9999) * (len(pts) - 1)
    i = int(f)
    return pts[i].lerp(pts[i + 1], f - i), (pts[i + 1] - pts[i]).normalized()


def spread_dir(rng, axis: Vector, angle: float, turn: float) -> Vector:
    a = axis.orthogonal().normalized()
    b = axis.cross(a)
    return axis * math.cos(angle) + (a * math.cos(turn) + b * math.sin(turn)) * math.sin(angle)


# ---- cards ----
def cinar(rng, dense):
    """Plane tree: broad lobed leaves, alternate, on a spreading twig."""
    col, al, rects, asp = cutouts("LeafSet010")
    mat = leaf_material("cinar", col, al, hue=0.512, sat=0.84, val=0.52, spread=0.3, tint=(0.97, 1.0, 0.8))
    wood = flat_material("wood", (0.13, 0.1, 0.06))
    leaves = [leaf_mesh(r, asp, mat, s, fold=f, droop=d, width=1.05)
              for r in rects for s, f, d in ((0.185, 0.22, 0.3), (0.16, 0.1, 0.45), (0.135, 0.3, 0.2))]
    main = path(rng, (0, 0, 0), (0.0, 1, 0), 0.82, 0.26, 10)
    tube(main, [0.007 * (1 - 0.7 * i / 10) for i in range(11)], wood)
    stems = [(main, 0.12, 1.0, 13 if dense else 10)]
    count = 9 if dense else 7
    for k in range(count):
        t = 0.05 + 0.75 * k / count
        p, d = at(main, t)
        side = -1 if k % 2 else 1
        out = (d * rng.uniform(0.3, 0.8) + Vector((side * 1.0, 0, rng.uniform(-0.5, 0.5)))).normalized()
        s = path(rng, p, out, rng.uniform(0.34, 0.46) * (1.12 - 0.5 * t), 0.3, 6)
        tube(s, [0.0045 * (1 - 0.6 * i / 6) for i in range(7)], wood, 5)
        stems.append((s, 0.25, 1.0, 8 if dense else 6))
    for s, t0, t1, n in stems:
        for i in range(n):
            t = t0 + (t1 - t0) * (i + 0.3) / n
            p, d = at(s, t)
            side = 1 if i % 2 else -1
            ang = math.radians(rng.uniform(28, 75)) * (1 - 0.6 * (i == n - 1))
            flat = Vector((d.y * side, -d.x * side, rng.uniform(-0.35, 0.55))).normalized()
            out = d * math.cos(ang) + flat * math.sin(ang)
            put(rng.choice(leaves), p, out, rng.gauss(0, 0.55), rng.uniform(0.7, 1.1))


def zeytin(rng, dense):
    """Olive: narrow opposite leaves, grey green above, silver below."""
    col, al, rects, asp = cutouts("LeafSet022")
    good = [r for r in rects if (r[0] + r[2]) / 2 > 0.33]
    top = leaf_material("olive", col, al, hue=0.5, sat=0.5, val=0.6, spread=0.28, tint=(0.95, 1.0, 0.84))
    back = leaf_material("olive_back", col, al, hue=0.48, sat=0.22, val=0.95, spread=0.16, tint=(0.98, 1.0, 0.9))
    wood = flat_material("wood", (0.24, 0.21, 0.16))

    def cut(mat):
        return [leaf_mesh(r, asp, mat, 0.064, width=0.44, fold=0.25, droop=d, ny=5, nx=2) for r in good for d in (0.0, 0.2)]

    tops, backs = cut(top), cut(back)
    main = path(rng, (0, 0, 0), (0, 1, 0), 0.5, 0.25, 9)
    tube(main, [0.004 * (1 - 0.65 * i / 9) for i in range(10)], wood)
    stems = [(main, 0.05, 1.0)]
    count = 15 if dense else 11
    for k in range(count):
        t = 0.02 + 0.86 * k / count
        p, d = at(main, t)
        side = -1 if k % 2 else 1
        out = (d * rng.uniform(0.35, 0.95) + Vector((side * rng.uniform(0.6, 1.0), 0, rng.uniform(-0.6, 0.6)))).normalized()
        s = path(rng, p, out, rng.uniform(0.22, 0.33) * (1.15 - 0.5 * t), 0.3, 7, Vector((0, -0.12, 0)))
        tube(s, [0.0022 * (1 - 0.6 * i / 7) for i in range(8)], wood, 4)
        stems.append((s, 0.05, 1.0))
    for s, t0, t1 in stems:
        length = sum((s[i + 1] - s[i]).length for i in range(len(s) - 1))
        n = int(length / 0.018)
        for i in range(n):
            t = t0 + (t1 - t0) * i / n
            p, d = at(s, t)
            turn = (i % 2) * math.pi / 2 + rng.uniform(-0.4, 0.4)
            for half in (0, math.pi):
                if rng.random() < 0.1:
                    continue
                out = spread_dir(rng, d, math.radians(rng.uniform(28, 58)), turn + half)
                kind = backs if rng.random() < 0.27 else tops
                put(rng.choice(kind), p, out, rng.uniform(-0.9, 0.9), rng.uniform(0.75, 1.15))


def cam(rng, dense):
    """Stone pine: many short brushes of needles that together make a fine, dark, rounded tuft."""
    wood = flat_material("wood", (0.2, 0.125, 0.07))
    greens = [flat_material(f"needle{i}", c, 0.25)
              for i, c in enumerate(((0.075, 0.125, 0.034), (0.1, 0.16, 0.042), (0.135, 0.19, 0.055)))]
    needles = []
    for g in greens:
        for bend in (0.02, 0.09, -0.06):
            pts = [Vector((bend * t * t * 0.09, 0.088 * t, 0)) for t in (0, 0.35, 0.7, 1)]
            ob = tube(pts, [0.0012, 0.0017, 0.0015, 0.0005], g, 3)
            needles.append(ob.data)
            bpy.data.objects.remove(ob)
    main = path(rng, (0, 0, 0), (0, 1, 0), 0.62, 0.2, 9)
    tube(main, [0.008 * (1 - 0.6 * i / 9) for i in range(10)], wood)
    shoots = [(main, 0.72, 70)]
    count = 9 if dense else 7
    for k in range(count):
        t = 0.03 + 0.85 * k / count
        p, d = at(main, t)
        side = -1 if k % 2 else 1
        out = (d * 0.5 + Vector((side * rng.uniform(0.8, 1.1), 0.0, rng.uniform(-0.4, 0.4)))).normalized()
        limb = path(rng, p, out, rng.uniform(0.36, 0.46) * (1.12 - 0.6 * t), 0.25, 7, Vector((0, 0.35, 0)))
        tube(limb, [0.0045 * (1 - 0.5 * i / 7) for i in range(8)], wood, 5)
        shoots.append((limb, 0.62, 60))
        for j in range(5 if dense else 4):
            u = 0.22 + 0.7 * j / 4
            q, e = at(limb, u)
            turn = -1 if j % 2 else 1
            aside = Vector((-e.y * turn, e.x * turn, rng.uniform(-0.8, 0.8)))
            twig = path(rng, q, (e * 0.75 + aside * 0.7).normalized(), rng.uniform(0.09, 0.15), 0.2, 4, Vector((0, 0.25, 0)))
            tube(twig, [0.003, 0.0028, 0.0026, 0.0022, 0.0018], wood, 4)
            shoots.append((twig, 0.2, 62 if dense else 54))
    for s, t0, n in shoots:
        for i in range(n):
            t = t0 + (1 - t0) * (i / n) ** 0.85
            p, d = at(s, t)
            ang = math.radians(rng.uniform(16, 62) * (1.15 - 0.45 * t))
            put(rng.choice(needles), p, spread_dir(rng, d, ang, rng.uniform(0, TAU)), rng.uniform(0, TAU), rng.uniform(0.7, 1.15))


def servi(rng, dense):
    """Cypress: dark sprays that all point upwards."""
    col, al, rects, asp = cutouts("LeafSet019")
    mat = leaf_material("servi", col, al, hue=0.478, sat=0.8, val=0.62, spread=0.34, tint=(1.0, 0.98, 0.8), translucent=0.05)
    wood = flat_material("wood", (0.12, 0.085, 0.05))
    sprays = [leaf_mesh(r, asp, mat, s, axis="x", flip=True, fold=f, droop=d, width=0.85, ny=8)
              for r in rects for s, f, d in ((0.34, 0.35, 0.1), (0.27, 0.2, -0.12))]
    stems = []
    for x in (-0.2, -0.11, -0.02, 0.09, 0.19) if dense else (-0.16, -0.04, 0.06, 0.17):
        s = path(rng, (x * 0.35, 0, rng.uniform(-0.06, 0.06)), (x * 1.0, 1, 0), 0.82 - 0.9 * abs(x), 0.14, 9)
        tube(s, [0.006 * (1 - 0.7 * i / 9) for i in range(10)], wood, 5)
        stems.append(s)
    for s in stems:
        n = 17
        for i in range(n):
            t = 0.02 + 0.9 * i / n
            p, d = at(s, t)
            side = 1 if i % 2 else -1
            out = (d + Vector((side * rng.uniform(0.15, 0.5), 0, rng.uniform(-0.4, 0.5)))).normalized()
            put(rng.choice(sprays), p, out, rng.gauss(0, 0.7), rng.uniform(0.75, 1.15) * (1.05 - 0.3 * t))


def erguvan(rng, dense):
    """Judas tree in April: pink pea flowers in clusters straight on the twigs, first heart shaped leaves."""
    col, al, rects, asp = cutouts("LeafSet023")
    young = leaf_material("young", col, al, hue=0.49, sat=0.75, val=0.75, spread=0.2, tint=(1.0, 0.95, 0.7))
    leaves = [leaf_mesh(r, asp, young, 0.05, axis="x", fold=0.4, droop=0.3) for r in rects]
    wood = flat_material("wood", (0.075, 0.05, 0.045))
    pinks = [flat_material(f"pink{i}", c, 0.16)
             for i, c in enumerate(((0.6, 0.13, 0.33), (0.7, 0.21, 0.43), (0.48, 0.08, 0.26), (0.78, 0.33, 0.54)))]
    flowers = []
    for m in pinks:
        for _ in range(3):
            verts, faces = [], []
            # Two wings, a standard and a keel: enough to read as a pea flower at this size.
            for ang, tilt, s in ((0.6, 0.5, 1.0), (-0.6, 0.5, 1.0), (0.0, 1.05, 1.05), (0.25, -0.2, 0.8), (-0.25, -0.2, 0.8)):
                b = len(verts)
                e = Euler((tilt + rng.uniform(-0.2, 0.2), 0, ang + rng.uniform(-0.15, 0.15)))
                for x, y, z in ((0, 0, 0), (-0.42, 0.45, 0.12), (0, 0.55, -0.06), (0.42, 0.45, 0.12), (0, 1, 0.1)):
                    verts.append(tuple(e.to_matrix() @ Vector((x, y, z)) * 0.0135 * s))
                faces += [(b, b + 1, b + 2), (b, b + 2, b + 3), (b + 1, b + 4, b + 2), (b + 2, b + 4, b + 3)]
            me = bpy.data.meshes.new("flower")
            me.from_pydata(verts, [], faces)
            me.materials.append(m)
            flowers.append(me)
    main = path(rng, (0, 0, 0), (0, 1, 0), 0.62, 0.3, 11)
    tube(main, [0.006 * (1 - 0.65 * i / 11) for i in range(12)], wood)
    stems = [main]
    count = 11 if dense else 8
    for k in range(count):
        t = 0.06 + 0.8 * k / count
        p, d = at(main, t)
        side = -1 if k % 2 else 1
        out = (d * rng.uniform(0.5, 0.9) + Vector((side * rng.uniform(0.7, 1.0), 0, rng.uniform(-0.5, 0.5)))).normalized()
        s = path(rng, p, out, rng.uniform(0.24, 0.37) * (1.15 - 0.55 * t), 0.4, 7)
        tube(s, [0.0035 * (1 - 0.6 * i / 7) for i in range(8)], wood, 5)
        stems.append(s)
    for s in stems:
        length = sum((s[i + 1] - s[i]).length for i in range(len(s) - 1))
        n = int(length / 0.021)
        for i in range(n):
            p, d = at(s, 0.05 + 0.95 * i / n)
            if rng.random() < 0.1:
                continue
            turn = rng.uniform(0, TAU)
            for _ in range(rng.randint(8, 13) if dense else rng.randint(6, 11)):
                out = spread_dir(rng, d, math.radians(rng.uniform(40, 125)), turn + rng.gauss(0, 1.1))
                put(rng.choice(flowers), p + out * rng.uniform(0.004, 0.022), out, rng.uniform(0, TAU), rng.uniform(0.8, 1.3))
        if not dense:
            p, d = at(s, 0.97)
            for side in (-1, 1):
                put(rng.choice(leaves), p, (d + Vector((side * 0.6, 0, 0.3))).normalized(), rng.gauss(0, 0.5), rng.uniform(0.7, 1.1))


def cali(rng, dense):
    """Box / privet twigs for bushes and hedges."""
    col, al, rects, asp = cutouts("LeafSet002")
    mat = leaf_material("cali", col, al, hue=0.5, sat=1.08, val=0.6, spread=0.3, tint=(0.88, 1.0, 0.68))
    wood = flat_material("wood", (0.15, 0.11, 0.07))
    twigs = [leaf_mesh(r, asp, mat, s, fold=f, droop=d, ny=8, width=1.1) for r in rects for s, f, d in ((0.135, 0.5, 0.15), (0.115, 0.3, -0.1))]
    count = 15 if dense else 12
    for k in range(count):
        a = (k / (count - 1) - 0.5) * 2.0
        long = 0.42 * (1.0 - 0.33 * abs(a) ** 1.5) * rng.uniform(0.8, 1.05)
        s = path(rng, (0, 0, rng.uniform(-0.03, 0.03)), (math.sin(a), math.cos(a) * 1.1, rng.uniform(-0.35, 0.35)), long, 0.3, 7)
        tube(s, [0.0035 * (1 - 0.6 * i / 7) for i in range(8)], wood, 4)
        for i in range(9):
            p, d = at(s, 0.12 + 0.86 * i / 9)
            side = 1 if i % 2 else -1
            out = (d + Vector((side * rng.uniform(0.3, 0.9), 0, rng.uniform(-0.5, 0.6)))).normalized()
            put(rng.choice(twigs), p, out, rng.gauss(0, 0.8), rng.uniform(0.7, 1.15))


def blades(rng, asset, mat_opts, count, height, spread, width=1.0, lean=0.35):
    """Fan of grass or reed blades from photographs, rooted along the bottom edge."""
    col, al, rects, asp = cutouts(asset)
    mat = leaf_material(asset, col, al, **mat_opts)
    long = [r for r in rects if (r[3] - r[1]) > 0.25]
    made = [leaf_mesh(r, asp, mat, 1.0, width=width, fold=0.0, droop=d, ny=9, nx=2) for r in long for d in (0.05, 0.25, -0.15)]
    for _ in range(count):
        x = rng.gauss(0, 0.45) * spread
        out = Vector((rng.gauss(x / max(spread, 0.01) * 0.25, lean), 1, rng.gauss(0, lean)))
        put(rng.choice(made), Vector((x, 0, rng.uniform(-0.08, 0.08))), out, rng.gauss(0, 0.5), height * rng.uniform(0.55, 1.05))


def saz(rng, dense):
    """Reeds and cattails for the river bank."""
    blades(rng, "Foliage001", {"hue": 0.49, "sat": 0.75, "val": 0.62, "tint": (1.0, 1.0, 0.8)}, 34 if dense else 26, 1.45, 0.26, 1.0, 0.16)
    brown = flat_material("cattail", (0.13, 0.06, 0.028))
    green = flat_material("stalk", (0.17, 0.2, 0.07))
    for _ in range(5 if dense else 3):
        s = path(rng, (rng.uniform(-0.2, 0.2), 0, rng.uniform(-0.1, 0.1)), (rng.uniform(-0.12, 0.12), 1, 0), rng.uniform(1.25, 1.6), 0.05, 8)
        tube(s, [0.006 - 0.0004 * i for i in range(9)], green, 5)
        p, d = at(s, 0.86)
        tube([p + d * (0.17 * i / 6) for i in range(7)], [0.004, 0.013, 0.0145, 0.0145, 0.0145, 0.013, 0.003], brown, 8)


def ot(rng, dense):
    """Tuft of long meadow grass with seed heads."""
    blades(rng, "Foliage001", {"hue": 0.49, "sat": 0.72, "val": 0.72, "tint": (1.0, 1.0, 0.72)}, 46 if dense else 32, 0.36, 0.13, 0.7, 0.3)
    blades(rng, "Foliage002", {"hue": 0.5, "sat": 0.7, "val": 0.8, "tint": (1.0, 0.95, 0.75)}, 9 if dense else 5, 0.5, 0.1, 1.0, 0.2)


def cim(rng, dense):
    """Strip of lawn: short blades in several rows, a few longer ones, some dry; cut off straight at both ends."""
    fresh = {"hue": 0.485, "sat": 0.8, "val": 0.95, "tint": (1.0, 1.0, 0.72), "spread": 0.34}
    dry = {"hue": 0.46, "sat": 0.62, "val": 1.25, "tint": (1.0, 0.93, 0.66), "spread": 0.3}
    col, al, rects, asp = cutouts("Foliage001")
    long = [r for r in rects if (r[3] - r[1]) > 0.25]
    made = []
    for opts in (fresh, dry):
        mat = leaf_material("lawn", col, al, **opts)
        made.append([leaf_mesh(r, asp, mat, 1.0, width=w, fold=0.0, droop=d, ny=7, nx=2) for r in long for w, d in ((0.9, 0.15), (1.15, 0.45), (0.8, -0.35))])
    half = 0.3
    for row in range(5):
        z = -0.05 + 0.025 * row
        for _ in range(78 if dense else 54):
            x = rng.uniform(-half, half)
            tall = rng.triangular(0.045, 0.15, 0.085) * (1.1 - 0.09 * row) if dense else rng.triangular(0.05, 0.24, 0.1) * (1.1 - 0.09 * row)
            out = Vector((rng.gauss(0, 0.3) - 0.35 * (x / half) ** 3, 1, rng.gauss(0, 0.3)))
            put(rng.choice(made[rng.random() < 0.09]), Vector((x, -0.006, z)), out, rng.gauss(0, 0.7), tall)


def heads(rng, count, spread, height, stalk):
    """Stalks of flowers: end point and direction of each."""
    out = []
    for k in range(count):
        x = (k / max(count - 1, 1) - 0.5) * spread + rng.uniform(-0.02, 0.02)
        s = path(rng, (x * 0.35, 0, rng.uniform(-0.04, 0.04)), (x * 1.5, 1, rng.uniform(-0.2, 0.3)), height * rng.uniform(0.62, 1.0), 0.16, 7)
        tube(s, [0.0021 - 0.0001 * i for i in range(8)], stalk, 4)
        out.append((s[-1], (s[-1] - s[-2]).normalized()))
    return out


def papatya(rng, dense):
    """Daisies."""
    stalk = flat_material("stalk", (0.1, 0.17, 0.045))
    blades(rng, "Foliage001", {"hue": 0.49, "sat": 0.75, "val": 0.6, "tint": (1.0, 1.0, 0.75)}, 26, 0.17, 0.12, 0.6, 0.4)
    col, al, rects, asp = cutouts("FlowerSet001")
    mat = leaf_material("daisy", col, al, val=0.92, spread=0.06, translucent=0.1)
    made = [leaf_mesh(r, asp, mat, 0.058, fold=0.12, droop=0.0, ny=4) for r in rects]
    for p, _ in heads(rng, 9 if dense else 6, 0.3, 0.27, stalk):
        face = Vector((rng.uniform(-0.3, 0.3), 0.62, 0.75)).normalized()
        up = (Vector((0, 1, 0)) - face * face.y).normalized()
        put(rng.choice(made), p - up * 0.029, up, 0, rng.uniform(0.75, 1.1)).matrix_world = (
            Matrix.Translation(p) @ Matrix((up.cross(face), up, face)).transposed().to_4x4()
            @ Matrix.Rotation(rng.uniform(0, TAU), 4, "Z") @ Matrix.Translation((0, -0.029, 0)))


def petals(rng, mats, count, rows, length, wide, open_, cup):
    """Bowl of overlapping petals around +y, centre at the origin."""
    verts, faces = [], []
    for row in range(rows):
        for k in range(count):
            b = len(verts)
            turn = TAU * (k + 0.5 * row) / count + rng.uniform(-0.08, 0.08)
            e = Matrix.Rotation(turn, 3, "Y")
            n = 5
            for j in range(n + 1):
                t = j / n
                r = length * (open_ + rng.uniform(-0.03, 0.03)) * math.sin(t * math.pi * cup) * (1 - 0.14 * row)
                y = length * (1 - math.cos(t * math.pi * cup)) * 0.62
                w = wide * math.sin(math.pi * min(1, 0.12 + t * 0.86)) ** 0.7
                for i in (-1, 0, 1):
                    verts.append(tuple(e @ Vector((w * i, y + 0.12 * wide * abs(i) + rng.uniform(-1, 1) * 0.04 * wide, r + 0.18 * wide * (1 - abs(i))))))
            for j in range(n):
                for i in range(2):
                    q = b + j * 3 + i
                    faces.append((q, q + 1, q + 4, q + 3))
    me = bpy.data.meshes.new("bloom")
    me.from_pydata(verts, [], faces)
    for poly in me.polygons:
        poly.use_smooth = True
    me.materials.append(rng.choice(mats))
    return me


def gelincik(rng, dense):
    """Corn poppies."""
    stalk = flat_material("stalk", (0.13, 0.18, 0.06))
    reds = [flat_material(f"red{i}", c, 0.12) for i, c in enumerate(((0.62, 0.035, 0.015), (0.72, 0.06, 0.02), (0.55, 0.025, 0.015)))]
    dark = flat_material("dark", (0.02, 0.018, 0.022))
    blades(rng, "Foliage001", {"hue": 0.49, "sat": 0.7, "val": 0.6, "tint": (1.0, 1.0, 0.78)}, 24, 0.2, 0.11, 0.6, 0.4)
    for p, d in heads(rng, 6 if dense else 4, 0.3, 0.37, stalk):
        me = petals(rng, reds, 4, 1, 0.036, 0.031, 1.05, 0.52)
        out = (d + Vector((rng.uniform(-0.4, 0.4), 0.2, rng.uniform(0.1, 0.9)))).normalized()
        put(me, p, out, rng.uniform(0, TAU), rng.uniform(0.75, 1.15))
        tube([p + out * 0.001, p + out * 0.007, p + out * 0.012], [0.004, 0.0075, 0.004], dark, 8)


def mor(rng, dense):
    """Sage and lavender spikes, violet."""
    stalk = flat_material("stalk", (0.12, 0.17, 0.07))
    violets = [flat_material(f"violet{i}", c, 0.2) for i, c in enumerate(((0.19, 0.1, 0.42), (0.27, 0.16, 0.55), (0.14, 0.08, 0.34)))]
    blades(rng, "Foliage001", {"hue": 0.48, "sat": 0.5, "val": 0.62, "tint": (0.95, 1.0, 0.85)}, 30, 0.17, 0.11, 0.6, 0.45)
    for _ in range(9 if dense else 6):
        s = path(rng, (rng.gauss(0, 0.035), 0, rng.uniform(-0.04, 0.04)), (rng.gauss(0, 0.28), 1, rng.gauss(0, 0.2)), rng.uniform(0.24, 0.36), 0.12, 8)
        tube(s, [0.0018] * 9, stalk, 4)
        for i in range(34):
            p, d = at(s, 0.5 + 0.5 * i / 34)
            out = spread_dir(rng, d, 1.1, rng.uniform(0, TAU))
            tube([p, p + out * 0.006, p + out * 0.0115], [0.0018, 0.0042, 0.0012], rng.choice(violets), 4)


CARDS = {
    # name: (builder, dense, seed, width, height)
    "cinar_a": (cinar, True, 3, 1.1, 1.1),
    "cinar_b": (cinar, False, 11, 1.1, 1.1),
    "zeytin_a": (zeytin, True, 5, 0.7, 0.7),
    "zeytin_b": (zeytin, False, 9, 0.7, 0.7),
    "cam_a": (cam, True, 2, 1.05, 1.05),
    "cam_b": (cam, False, 7, 1.05, 1.05),
    "servi_a": (servi, True, 4, 1.1, 1.1),
    "servi_b": (servi, False, 8, 1.1, 1.1),
    "erguvan_a": (erguvan, True, 6, 0.8, 0.8),
    "erguvan_b": (erguvan, False, 12, 0.8, 0.8),
    "cali_a": (cali, True, 1, 0.8, 0.8),
    "cali_b": (cali, False, 10, 0.8, 0.8),
    "saz": (saz, True, 3, 1.8, 1.8),
    "ot": (ot, True, 4, 0.75, 0.75),
    "cim_a": (cim, True, 5, 0.72, 0.72),
    "cim_b": (cim, False, 8, 0.72, 0.72),
    "papatya": (papatya, True, 5, 0.5, 0.5),
    "gelincik": (gelincik, True, 6, 0.55, 0.55),
    "mor": (mor, True, 7, 0.5, 0.5),
}
PIXELS = 1024


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    for name in ONLY or CARDS:
        make, dense, seed, w, h = CARDS[name]
        clear()
        make(random.Random(seed), dense)
        camera(w, h, PIXELS)
        bpy.context.scene.render.filepath = os.path.join(OUT, f"{name}.png")
        bpy.ops.render.render(write_still=True)


main()
