"""Chairs and the armchair."""

from __future__ import annotations

import math
from collections.abc import Callable

import numpy as np
from joinery import PLAIN, STEEL, tapered_leg
from kit import Model, Piece, board, edge, far, lathe, round_rect, rounded, sheet, slab, spline, stack, tube
from registry import model
from sofas import LEG, SEAT, UPRIGHT
from soft import Cloth, Folds, Panel, box_cushion, piping, rim, rim_lines

BLACK, SHELL = "#1c1d1f", "#41454a"
PAD = Cloth(pressure=2.0, slack=0.003, gather=0.01, frames=26, quality=6, stiff=30, crease=0.16)


@model("koltuk-tekli", reach=0.6, seats=[{"x": 0, "z": 0.03, "yaw": 0, "height": 0.44, "kind": "armchair"}])
def barrel_chair(m: Model) -> None:
    """Wide-armed armchair: one padded shell runs from arm to arm around the back, its inner side sewn in channels."""
    channels, per = 18, 20
    nu = channels * per + 1
    plan = spline([(-0.352, 0.4), (-0.374, 0.13), (-0.356, -0.11), (-0.245, -0.27), (0, -0.315), (0.245, -0.27),
                   (0.356, -0.11),
                   (0.374, 0.13), (0.352, 0.4)], nu)
    along = np.gradient(plan, axis=0)
    out = np.stack([along[:, 1], -along[:, 0]], 1)  # away from the person who sits here
    out /= np.linalg.norm(out, axis=1)[:, None]
    z = plan[:, 1]
    rise = np.clip((0.1 - z) / 0.3, 0, 1)
    rise = rise * rise * (3 - 2 * rise)             # 0 on the arms, 1 on the back
    high = 0.605 + 0.27 * rise + 0.02 * np.cos(plan[:, 0] / 0.37 * math.pi / 2) * rise
    half = 0.066 - 0.012 * rise                      # half the thickness
    lean = 0.02 + 0.09 * rise
    y_in, y_out = 0.29, 0.155

    def point(n: np.ndarray, y: np.ndarray) -> np.ndarray:
        """n: across the shell, y: height; both [rows][columns]."""
        n = n + lean * np.maximum(0, y - 0.4)
        return np.stack([plan[:, 0] + out[:, 0] * n, y, plan[:, 1] + out[:, 1] * n], 2)

    t = np.linspace(0, 1, 46)[:, None]
    a = np.linspace(0, math.radians(140), 26)[1:, None]
    ch = np.abs(np.sin(math.pi * channels * np.linspace(0, 1, nu)))
    # flat where the front of the arm is sewn on
    ends = np.clip(np.minimum(np.linspace(0, 1, nu), np.linspace(1, 0, nu)) / 0.018, 0, 1)
    groove = 0.013 * (1 - ch ** 0.42) * ends
    fade = np.concatenate([np.ones(46), np.cos(np.linspace(0, math.pi / 2, 25)) ** 0.7])[:, None]
    n_in = np.concatenate([-half - 0.016 * ends * np.sin(math.pi * np.clip(t * 1.15, 0, 1)), -half * np.cos(a)])
    y_all = np.concatenate([y_in + (high - half - y_in) * t, high - half + half * np.sin(a)])
    shrink = np.concatenate([np.ones((46, 1)), np.cos(a)])
    drop = np.concatenate([np.zeros((46, 1)), np.sin(a)])
    inner = point(n_in + groove * fade * shrink, y_all - groove * fade * drop)
    end = np.array([n_in[-1], y_all[-1]])
    seam = 0 if far() else 0.004                     # room for the cord
    back_out = point(np.linspace(half * 0.98, end[0] + seam, 40), np.linspace(np.full(nu, y_out), end[1], 40))[:, ::-1]
    # Front of an arm: the shape of the shell's cross-section, slightly domed.
    turn = np.linspace(0, math.radians(86), 26)[1:]
    y = np.concatenate([np.linspace(y_out, high[-1] - half[-1], 24), high[-1] - half[-1] + half[-1] * np.sin(turn)])
    wide = half[-1] * np.concatenate([np.ones(24), np.cos(turn)])
    s = np.linspace(-1, 1, 17)
    dome = 0.014 * (1 - s[None, :] ** 4) * np.clip((high[-1] - y) / 0.05, 0, 1)[:, None] ** 0.5
    cap = np.stack([plan[-1, 0] + s * wide[:, None] + lean[-1] * np.maximum(0, y - 0.4)[:, None],
                    np.broadcast_to(y[:, None], (len(y), 17)), plan[-1, 1] + dome], 2)

    def metric(g: np.ndarray) -> np.ndarray:
        u = np.cumsum(np.linalg.norm(np.diff(g[len(g) // 2], axis=0, prepend=g[len(g) // 2][:1]), axis=1))
        v = np.cumsum(np.linalg.norm(np.diff(g[:, g.shape[1] // 2], axis=0, prepend=g[:1, g.shape[1] // 2]), axis=1))
        return np.stack(np.broadcast_arrays(u[None, :], v[:, None]), 2)

    def fit(v: np.ndarray) -> np.ndarray:
        """The loose cushion follows the round back."""
        w = v.copy()
        w[:, 0] *= np.interp(v[:, 2], [-0.33, -0.22, -0.08], [0.62, 0.86, 1])
        return w

    seat = box_cushion(0.61, 0.65, 0.15, SEAT, 0.016, 0.03, 0.028, dent=(0, -0.03, 0.2, 0.02), shape=fit)
    f = Folds(m, {"inner": Panel(inner, metric(inner)), "outer": Panel(back_out, metric(back_out)),
                  "cap": Panel(cap, metric(cap)),
                  **{f"seat.{k}": seat[k] for k in ("top", "front", "left", "right")}}, 768, "p:velvet")

    def add(p: Piece) -> None:
        m.add(p, f.slot, wander=False)

    cols = list(range(0, channels * per + 1, per if far() else per // 2))
    rows = [0, 23, 45, 50, 56, 63, 70] if far() else [0, 12, 24, 36, 45, 52, 59, 65, 70]
    add(f.piece("inner", rows, cols))
    add(f.piece("outer", 2, [nu - 1 - c for c in cols[::-1]]))
    # From afar the front of an arm is a plain lid with the outline of the shell: no light shines through between them.
    ends_at = np.array([back_out[0, 0], *inner[rows[::-1], -1], cap[0, 0]])
    lid = Piece(ends_at, [tuple(range(len(ends_at)))], [[(p[0], p[1]) for p in ends_at]])
    for side in (1, -1):
        parts = [f.plain(lid.copy())] if far() else [
            f.piece("cap", [0, 12, 23, 27, 31, 35, 39, 43, 48], [0, 3, 8, 13, 16]),
            f.plain(piping(np.concatenate([cap[:, 0], cap[-1:, 8], cap[::-1, -1]]), step=0.022))]
        for p in parts:
            add(p if side > 0 else p.mirror(0))
    add(f.plain(piping(back_out[-1, ::per // 2], 0.0045, 0.035)))
    for name, r, c in (("top", 7, 7), ("front", 3, 7), ("left", 2, 7), ("right", 2, 7)):
        add(f.piece(f"seat.{name}", r, c).at(0, 0.383, 0.075))
    add(f.plain(piping(seat["front"].line("t"))).at(0, 0.383, 0.075))
    add(f.plain(piping(seat["front"].line("b"))).at(0, 0.383, 0.075))
    add(f.plain(board((0.64, 0.155, 0.05), 0.012, "x", [0.045, 0.1], skip="-z").at(0, 0.232, 0.35)))
    add(f.plain(piping(np.array([(-0.31, 0.16, 0.374), (0.31, 0.16, 0.374)]))))
    add(f.plain(board((0.6, 0.05, 0.6), 0, "x", skip="-y").at(0, 0.29, 0.03)))
    m.add(slab(round_rect(0.7, 0.62, 0.2, 5), [(0, 0), (0, 0.012)]).at(0, 0.166, 0.03), PLAIN, "#2a2623")
    for sx in (-1, 1):
        m.add(tapered_leg((sx * 0.3, 0.17, 0.3), (sx * 0.325, 0, 0.335), 0.024, 0.012, 14, 4), LEG)
        m.add(tapered_leg((sx * 0.24, 0.17, -0.2), (sx * 0.27, 0, -0.27), 0.024, 0.012, 14, 4), LEG)
    f.save()


@model("sandalye-ofis", reach=0.5, seats=[{"x": 0, "z": -0.01, "yaw": 0, "height": 0.46, "kind": "chair"}])
def office_chair(m: Model) -> None:
    """Swivel chair: five-star base on casters, gas lift, moulded seat, curved back in a shell, arm rests."""
    for i in range(5):
        a = 90 + 72 * i
        r = 0.262
        path = spline([(0.02, 0.104, 0), (0.09, 0.108, 0), (0.18, 0.096, 0), (r, 0.071, 0)], 7)
        section = [(0.62, -1), (0.62, 0.35), (0.3, 0.8), (-0.3, 0.8), (-0.62, 0.35), (-0.62, -1)]
        around = None if far() else [(x, -y) for x, y in section[::-1]]
        arm = tube(path, np.linspace(0.034, 0.0175, 7), section=around, sides=8)
        m.add(arm.ry(a), STEEL)
        at = (r * math.cos(math.radians(a)), 0, -r * math.sin(math.radians(a)))
        for s in (0,) if far() else (-1, 1):
            wide = 1 if s else 2.4
            wheel = lathe([(0.0, -0.008 * wide), (0.0215, -0.009 * wide), (0.0275, -0.0045 * wide),
                           (0.0275, 0.0045 * wide), (0.0215, 0.009 * wide), (0.0, 0.008 * wide)], 15)
            m.add(wheel.rz(90).at(s * 0.0125, 0.0275, -0.014).ry(35 * i).ry(a).at(*at), PLAIN, BLACK)
        if not far():
            m.add(lathe([(0.0, 0.03), (0.019, 0.034), (0.019, 0.05), (0.008, 0.062), (0.008, 0.075)], 10).at(*at),
                  PLAIN, BLACK)
    m.add(lathe([(0.03, 0.07), (0.036, 0.078), (0.036, 0.118), (0.03, 0.128), (0.026, 0.128)], 18), STEEL)
    m.add(lathe([(0.0255, 0.12), (0.0255, 0.262), (0.02, 0.268), (0.014, 0.268)], 16), PLAIN, BLACK)
    m.add(lathe([(0.0135, 0.26), (0.0135, 0.39)], 12), STEEL)
    m.add(board((0.17, 0.05, 0.25), 0.012, "z").at(0, 0.392, -0.03), PLAIN, BLACK)
    m.add(tube(rounded([(0.06, 0.395, 0.03), (0.2, 0.39, 0.035), (0.245, 0.383, 0.04)], 0.02), 0.0045, 6), PLAIN, BLACK)

    def seat_shape(v: np.ndarray) -> np.ndarray:
        """Hollow in the middle, falling away at the front so that it does not press into the legs; two seams."""
        w = v.copy()
        x, z = v[:, 0], v[:, 2]
        up = np.clip((v[:, 1] - 0.005) / 0.004, 0, 1)
        w[:, 1] += 0.012 * (x / 0.24) ** 2 - 0.04 * (np.maximum(0, z - 0.05) / 0.18) ** 2
        w[:, 1] -= 0.008 * up * np.exp(-((z + 0.06) ** 2 + x ** 2) / 0.018)
        w[:, 1] -= 0.0045 * up * np.maximum(np.exp(-((np.abs(x) - 0.158 + 0.05 * z) / 0.0045) ** 2),
                                            np.exp(-((z + 0.02 - 0.5 * x ** 2) / 0.0045) ** 2) * (np.abs(x) < 0.158))
        w[:, 0] *= 1 - 0.075 * np.clip(-z / 0.23, 0, 1) - 0.02 * np.clip(z / 0.23, 0, 1) ** 2
        return w

    def back_shape(v: np.ndarray) -> np.ndarray:
        """Lying flat: x across, -z up, y toward the person. Wraps around the back and supports the loins."""
        w, up = v.copy(), -v[:, 2]
        front = np.clip(v[:, 1] / 0.004, 0, 1)
        w[:, 0] *= np.interp(up, [-0.24, -0.12, 0.06, 0.16, 0.24], [0.8, 0.9, 1.0, 0.985, 0.93])
        w[:, 1] += 0.055 * (w[:, 0] / 0.23) ** 2 + 0.024 * np.exp(-((up + 0.1) / 0.095) ** 2)
        w[:, 1] -= 0.02 * np.clip(up / 0.23, 0, 1) ** 2
        for seam in (-0.012, 0.104):
            w[:, 1] -= 0.0055 * front * np.exp(-((up - seam - 0.25 * v[:, 0] ** 2) / 0.0048) ** 2)
        return w

    seat = box_cushion(0.5, 0.475, 0.066, PAD, 0.0125, 0.095, 0.01, roll=0.024, shape=seat_shape)
    back = box_cushion(0.46, 0.49, 0.046, PAD, 0.0125, 0.09, 0.009, roll=0.018, shape=back_shape)
    f = Folds(m, {**{f"seat.{k}": seat[k] for k in ("top", "front", "left", "right", "back")},
                  **{f"back.{k}": back[k] for k in ("top", "front", "left", "right", "back")}}, 512)

    def place(p: Piece) -> Piece:
        return p.turn(UPRIGHT).rx(-9).at(0, 0.7, -0.222)

    for name, panels in (("seat", seat), ("back", back)):
        rs, cs = (rim_lines(n, 8, 4) for n in panels["top"].hi.shape[:2])
        parts = [f.piece(f"{name}.top", rs, cs), *(f.piece(f"{name}.{k}", 1, cs) for k in ("front", "back")),
                 *(f.piece(f"{name}.{k}", 1, rs) for k in ("left", "right"))]
        seam = np.concatenate([panels[k].line("t")[:-1] for k in ("left", "front", "right", "back")])
        parts.append(f.plain(piping(seam, 0.0026, 0.045, closed=True)))
        for q in parts:
            m.add(place(q) if name == "back" else q.at(0, 0.466, 0.012), f.slot, wander=False)

    def shell(w: float, h: float, r: float, thick: float, shape: Callable[[np.ndarray], np.ndarray]) -> list[Piece]:
        """Plastic tray behind padding of this thickness: its rim closes around the padding's rear edge, and a collar
        leads from the rim into the padding."""
        inset = np.array([0, 0.09] if far() else [0, 0.002, 0.007, 0.02, 0.038, 0.058, 0.08, 0.115, 0.17])
        across, up = (np.concatenate([inset - v / 2, [] if far() else [0], (v / 2 - inset)[::-1]]) for v in (w, h))
        gx, gz = np.meshgrid(across, -up)
        deep = np.interp(np.minimum(w / 2 - np.abs(gx), h / 2 - np.abs(gz)), [0, 0.002, 0.007, 0.02, 0.09],
                         [0 if far() else 0.013, 0, -0.006, -0.008, -0.01])
        px, pz = np.maximum(np.abs(gx) - (w / 2 - r), 0) / r, np.maximum(np.abs(gz) - (h / 2 - r), 0) / r
        k = np.where((px > 0) & (pz > 0), np.maximum(px, pz) / (np.hypot(px, pz) + 1e-9), 1.0)
        gx = np.sign(gx) * (np.minimum(np.abs(gx), w / 2 - r) + px * r * k)
        gz = np.sign(gz) * (np.minimum(np.abs(gz), h / 2 - r) + pz * r * k)
        tray = np.stack([gx, deep - thick / 2, gz], 2)
        ring = rim(*gx.shape)
        edge_line = tray.reshape(-1, 3)[[*ring, ring[0]]]
        collar = np.stack([edge_line, edge_line * [0.96, 1, 0.96]])
        return [sheet(shape(g.reshape(-1, 3)).reshape(g.shape)) for g in (tray[:, ::-1], collar)]

    for p in shell(0.466, 0.496, 0.09, 0.046, back_shape):
        m.add(place(p), PLAIN, SHELL)
    for p in shell(0.504, 0.479, 0.093, 0.066, seat_shape):
        m.add(p.at(0, 0.466, 0.012), PLAIN, SHELL)
    spine = [(0, 0.392, -0.12), (0, 0.388, -0.22), (0, 0.42, -0.284), (0, 0.52, -0.286), (0, 0.64, -0.276),
             (0, 0.73, -0.28)]
    bar = [(1, -0.26), (1, 0.26), (0.72, 0.42), (-0.72, 0.42), (-1, 0.26), (-1, -0.26)]
    m.add(tube(spline(spine, 14), np.linspace(0.04, 0.03, 14), section=bar), PLAIN, BLACK)
    for s in (-1, 1):
        post = spline([(s * 0.12, 0.414, -0.03), (s * 0.225, 0.412, -0.03), (s * 0.266, 0.44, -0.03),
                       (s * 0.271, 0.54, -0.022), (s * 0.268, 0.662, -0.012)], 12)
        m.add(tube(post, np.linspace(0.024, 0.021, 12), section=[(x * 0.42, y * 2.3) for x, y in bar]), PLAIN, BLACK)
        pad = slab(round_rect(0.074, 0.25, 0.032, 6), edge(0.009, 0.026, 2))
        m.add(pad.at(s * 0.262, 0.686, 0.01), PLAIN, SHELL)
    f.save()


@model("sandalye-ahsap", reach=0.45, seats=[{"x": 0, "z": 0.01, "yaw": 0, "height": 0.445, "kind": "chair"}])
def wooden_chair(m: Model) -> None:
    """Dining and guest chair: hollowed seat, turned legs, back posts bent backward with a curved top rail."""
    def add(p: Piece) -> None:
        m.add(p.at(0, 0, 0.033), "p:wood")  # the footprint is centred between front feet and top rail

    top = 0.452
    outline = [(x * (1 + 0.055 * (z / 0.21)), z + 0.018 * (1 - (x / 0.23) ** 2) * (1 if z > 0 else 0))
               for x, z in round_rect(0.44, 0.42, 0.055, 7)]
    levels = [(0.18, top - 0.012), (0.45, top - 0.011), (0.7, top - 0.006), (0.88, top - 0.001), (0.965, top),
              (0.99, top - 0.003), (1, top - 0.009),
              (1, top - 0.02), (0.975, top - 0.03)]
    add(stack(outline, [levels[i] for i in (0, 4, 6, 8)] if far() else levels, bottom=True).at(0, 0, 0.012))
    for s in (-1, 1):
        add(tapered_leg((s * 0.182, top - 0.028, 0.175), (s * 0.212, 0, 0.222), 0.0185, 0.0125, 12))
        post = spline([(s * 0.206, 0, -0.243), (s * 0.19, 0.2, -0.212), (s * 0.183, 0.44, -0.196),
                       (s * 0.186, 0.64, -0.218), (s * 0.19, 0.868, -0.262)], 11)
        add(tube(post, np.interp(np.linspace(0, 1, 11), [0, 0.5, 1], [0.0125, 0.0185, 0.0115]), 12))
        rail = board((0.36, 0.05, 0.018), 0.003, "x", [0.03]).ry(90)
        add(rail.at(s * 0.182, top - 0.054, -0.01))
        add(tube([(s * 0.198, 0.2, 0.197), (s * 0.197, 0.2, -0.212)], 0.0085, 8, caps=False))
    add(board((0.35, 0.05, 0.018), 0.003, "x", [0.03]).at(0, top - 0.054, 0.175))
    add(board((0.35, 0.05, 0.018), 0.003, "x", [0.03]).at(0, top - 0.054, -0.19))
    add(tube([(-0.197, 0.2, 0.0), (0.197, 0.2, 0.0)], 0.0085, 8, caps=False))

    def steam_bent(p: Piece, deep: float, y: float, z: float) -> Piece:
        def bend(v: np.ndarray) -> np.ndarray:
            w = v.copy()
            w[:, 2] += -deep * (1 - (v[:, 0] / 0.2) ** 2)
            return w
        return p.bend(bend).rx(-11).at(0, y, z)

    cuts = [0.05, 0.1, 0.15, 0.2]
    add(steam_bent(board((0.415, 0.085, 0.017), 0.005, "x", cuts), 0.034, 0.828, -0.252))
    add(steam_bent(board((0.372, 0.042, 0.014), 0.004, "x", cuts), 0.03, 0.668, -0.22))
