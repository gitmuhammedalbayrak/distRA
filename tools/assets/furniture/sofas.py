"""Sofas: loose cushions on a padded frame, with piping in the seams. Seats are so far in front that shins stay free."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
from joinery import tapered_leg
from kit import Model, Piece, board, far
from registry import model
from soft import Cloth, Folds, Panel, box_cushion, pillow, piping

LEG = "m:wood.walnut"
LINEN = "m:fabric.linen#d9cdb6"
UPRIGHT = [(1, 0, 0), (0, 0, -1), (0, 1, 0)]     # a cushion made lying down stands up, its upper face to the front
SIDEWAYS = [(0, 1, 0), (0, 0, -1), (-1, 0, 0)]   # ... or on its side: face to +x, its left end to the front
SEAT = Cloth(pressure=6, slack=0.022, gather=0.02, frames=30, quality=5)
BACK = Cloth(pressure=5, slack=0.03, gather=0.025, frames=30, quality=5)
TAUT = Cloth(pressure=0.5, slack=0.002, gather=0.012, frames=24, quality=6, stiff=30, crease=0.5)
SOFT = Cloth(pressure=4.5, slack=0.025, gather=0.05, frames=30, quality=5)


def named(prefix: str, panels: dict[str, Panel]) -> dict[str, Panel]:
    return {f"{prefix}.{k}": p for k, p in panels.items()}


def rail(panels: dict[str, Panel], prefix: str, sides: Sequence[str], line: str) -> np.ndarray:
    """The seam that runs over several parts of a boxing strip."""
    lines = [panels[f"{prefix}.{s}"].line(line) for s in sides]
    return np.concatenate([lines[0], *(x[1:] for x in lines[1:])])


class Sofa:
    """The parts that a sofa is put together from. All sofas share the cushions, so each is made once."""

    ARM_W, ARM_H, LEG_H, SEAT_Y = 0.165, 0.62, 0.115, 0.3

    def __init__(self, m: Model, seat_w: float, extra: dict[str, Panel], arm_d: float):
        self.m = m
        self.seat_w = seat_w
        seat = box_cushion(seat_w, 0.6, 0.155, SEAT, 0.016, 0.03, 0.026, dent=(0, -0.04, 0.2, 0.02))
        back = box_cushion(seat_w, 0.44, 0.165, BACK, 0.016, 0.035, 0.032)
        arm = box_cushion(arm_d, self.ARM_H - self.LEG_H, self.ARM_W, TAUT, 0.018, 0.02, 0.008)
        shapes = {**named("seat", seat), **named("back", back), **named("arm", arm),
                  **named("pillow", pillow(0.43, 0.43, 0.15, SOFT, 0.0135))}
        unseen = ("seat.bottom", "seat.back", "back.front", "arm.front")
        self.f = Folds(m, {**{k: p for k, p in shapes.items() if k not in unseen}, **extra}, 768)

    def add(self, piece: Piece, slot: str | None = None) -> None:
        self.m.add(piece, slot or self.f.slot, wander=False)

    def cut(self, name: str, rows: int, cols: int) -> Piece:
        """Side of a part whose outline one sees: a light version keeps its round rims, with wide cells between."""
        def lines(n: int, k: int) -> list[int]:
            return [round(t * (n - 1)) for t in ((0, 0.07, 0.5, 0.93, 1) if k > 3 else (0, 1))]

        nr, nc = self.f.panels[name].hi.shape[:2]
        return self.f.piece(name, lines(nr, rows), lines(nc, cols)) if far() else self.f.piece(name, rows, cols)

    def cushion(self, x: float, z: float, turn: float = 0, flipped: bool = False) -> None:
        """Seat cushion with its middle at x, z; turn: degrees around y."""
        p = self.f.panels
        # Here and below strips are cut where the faces are, so that the seams stay closed.
        parts = [self.f.piece("seat.top", 8, 8), self.f.piece("seat.front", 3, 8), self.f.piece("seat.left", 3, 8),
                 self.f.piece("seat.right", 3, 8)]
        near = rail(p, "seat", ("left", "front", "right"), "t")
        near = near[(near[:, 2] > 0.1)]  # the rest of the seam is hidden between the cushions
        parts += [self.f.plain(piping(near)), self.f.plain(piping(rail(p, "seat", ("front",), "b")))]
        for q in parts:
            self.add((q.mirror(0) if flipped else q).at(0, self.SEAT_Y + 0.078, 0).ry(turn).at(x, 0, z))

    def back_cushion(self, x: float, z: float, turn: float = 0, flipped: bool = False) -> None:
        p = self.f.panels
        parts = [self.cut("back.top", 6, 8), self.cut("back.back", 3, 8), self.cut("back.left", 3, 6),
                 self.cut("back.right", 3, 6), self.cut("back.bottom", 2, 8)]
        parts.append(self.f.plain(piping(rail(p, "back", ("right", "back", "left"), "t"))))
        parts.append(self.f.plain(piping(rail(p, "back", ("back",), "b"))))
        for q in parts:
            self.add((q.mirror(0) if flipped else q).turn(UPRIGHT).rx(-11).at(0, 0.652, 0).ry(turn).at(x, 0, z))

    def arm(self, x: float, z: float, turn: float = 0, flipped: bool = False) -> None:
        """Arm with its outer face toward +x (flipped: -x)."""
        p = self.f.panels
        parts = [self.cut("arm.top", 4, 6), self.cut("arm.bottom", 4, 6), self.cut("arm.back", 3, 6),
                 self.cut("arm.left", 3, 4), self.cut("arm.right", 3, 4)]
        for s in "tb":
            parts.append(self.f.plain(piping(rail(p, "arm", ("back", "left"), s))))
        for q in parts:
            q.turn(SIDEWAYS)
            self.add((q.mirror(0) if flipped else q).at(0, (self.ARM_H + self.LEG_H) / 2, 0).ry(turn).at(x, 0, z))

    def base(self, w: float, x: float, z: float, turn: float = 0) -> None:
        """Padded rail under the seat with the deck that carries the cushions behind it; z: front of the rail."""
        h = self.SEAT_Y - self.LEG_H
        parts = [board((w, h, 0.05), 0.012, "x", [0.03], skip="-z").at(0, self.LEG_H + h / 2, -0.025),
                 piping(np.array([(-w / 2, self.LEG_H + 0.006, 0), (w / 2, self.LEG_H + 0.006, 0)])),
                 board((w, 0.1, 0.62), 0, "x", skip="-y").at(0, self.SEAT_Y, -0.34)]
        for q in parts:
            self.add(self.f.plain(q).ry(turn).at(x, 0, z))

    def frame(self, x: float, z: float, turn: float = 0, prefix: str = "frame") -> None:
        """Back of the sofa from its own panels; x, z: middle of its rear side."""
        for name, rows, cols in (("top", 3, 8), ("bottom", 3, 8), ("back", 2, 8), ("left", 2, 3), ("right", 2, 3)):
            q = self.cut(f"{prefix}.{name}", rows, cols).turn(UPRIGHT).rx(-3)
            self.add(q.at(0, (0.8 + self.LEG_H) / 2, 0.062).ry(turn).at(x, 0, z))

    def underside(self, w: float, d: float, x: float = 0, z: float = 0) -> None:
        self.m.add(board((w, 0.02, d), 0, "x").at(x, self.LEG_H + 0.012, z), "c:#ffffff;r=0.5", "#2a2623")

    def leg(self, x: float, z: float, out_x: float, out_z: float) -> None:
        self.m.add(tapered_leg((x, self.LEG_H + 0.01, z), (x + out_x, 0, z + out_z), 0.022, 0.013, 12, 4), LEG)

    def cushion_on_arm(self, x: float, z: float, turn: float, lean: float, slot: str) -> None:
        """Throw pillow. Those at an arm stand close to it, as somebody sits beside them."""
        for name in ("pillow.front", "pillow.back"):
            self.add(self.f.piece(name, 6, 6, 0.5).rz(4).rx(-lean).at(0, 0.655, 0).ry(turn).at(x, 0, z),
                     self.f.on(slot))


def frame_panels(w: float, prefix: str = "frame") -> dict[str, Panel]:
    p = box_cushion(w, 0.8 - Sofa.LEG_H, 0.1, TAUT, 0.022, 0.02, 0.006)
    return {f"{prefix}.{k}": p[k] for k in ("top", "bottom", "back", "left", "right")}


@model("koltuk-ikili", reach=0.7, seats=[{"x": -0.3, "z": 0.06, "yaw": 0, "height": 0.44, "kind": "sofa"},
                                        {"x": 0.3, "z": 0.06, "yaw": 0, "height": 0.44, "kind": "sofa"}])
def loveseat(m: Model) -> None:
    w, d = m.w - 0.02, m.d - 0.03
    inner = w - 2 * Sofa.ARM_W
    s = Sofa(m, inner / 2 - 0.002, frame_panels(inner + 0.02), d - 0.02)
    for side in (-1, 1):
        s.cushion(side * inner / 4, 0.105, flipped=side < 0)
        s.back_cushion(side * inner / 4, -0.215, flipped=side < 0)
        s.arm(side * (w - Sofa.ARM_W) / 2, 0, flipped=side < 0)
        s.cushion_on_arm(side * (inner / 2 - 0.115), -0.05, side * -74, 13, LINEN)
        for z in (-1, 1):
            s.leg(side * (w / 2 - 0.09), z * (d / 2 - 0.08), side * 0.02, z * 0.02)
    s.base(inner + 0.01, 0, d / 2 - 0.02)
    s.frame(0, -d / 2)
    s.underside(w - 0.1, d - 0.1)
    s.f.save()


@model("koltuk-kose", reach=0.7, seats=[{"x": -0.02, "z": -0.31, "yaw": 0, "height": 0.44, "kind": "sofa"},
                                       {"x": 0.56, "z": -0.31, "yaw": 0, "height": 0.44, "kind": "sofa"},
                                       {"x": -0.62, "z": 0.33, "yaw": 1.5708, "height": 0.44, "kind": "sofa"}])
def corner_sofa(m: Model) -> None:
    """The long side stands along -z, the wing along -x; the wing's seat looks toward +x."""
    x0, x1, z0, z1 = -m.w / 2 + 0.01, m.w / 2 - 0.01, -m.d / 2 + 0.015, m.d / 2 - 0.015
    aw, seat, deep = Sofa.ARM_W, 0.592, 0.805
    s = Sofa(m, seat, {**frame_panels(x1 - x0 - aw + 0.01), **frame_panels(z1 - z0 - aw + 0.01, "wing")}, deep)
    front_z, front_x = z0 + deep + 0.012, x0 + deep + 0.012   # front edges of the cushions
    mid = 0.1975 + 0.6 / 2 + 0.02                              # from the rear side to the middle of a seat cushion
    xs = [front_x + seat * 0.5 + 0.004, front_x + seat * 1.5 + 0.008]
    for i, x in enumerate(xs):
        s.cushion(x, z0 + mid, flipped=bool(i))
        s.back_cushion(x, z0 + 0.1975, flipped=bool(i))
    s.cushion(front_x - seat / 2, z0 + mid)
    s.back_cushion(front_x - seat / 2 + 0.035, z0 + 0.1975)
    wing_z = front_z + seat / 2 + 0.002
    s.cushion(x0 + mid, wing_z, 90, flipped=True)
    s.back_cushion(x0 + 0.1975, wing_z, 90)
    s.back_cushion(x0 + 0.1975, front_z - seat / 2 + 0.035, 90, flipped=True)
    s.arm(x1 - aw / 2, z0 + deep / 2)
    s.arm(x0 + deep / 2, z1 - aw / 2, 90, flipped=True)
    s.frame((x0 + x1 - aw) / 2, z0)
    s.frame(x0, (z0 + z1 - aw) / 2, 90, "wing")
    s.base(x1 - aw - front_x + 0.05, (front_x + x1 - aw) / 2 - 0.02, front_z - 0.02)
    s.base(z1 - aw - front_z + 0.03, front_x - 0.02, (front_z + z1 - aw) / 2 - 0.01, 90)
    s.cushion_on_arm(x1 - aw - 0.115, z0 + 0.36, -74, 13, LINEN)
    s.cushion_on_arm(x0 + 0.42, z0 + 0.42, 45, 20, LINEN)
    s.underside(x1 - x0 - 0.1, deep - 0.08, 0, z0 + deep / 2)
    s.underside(deep - 0.08, z1 - z0 - 0.1, x0 + deep / 2, 0)
    for x, z, a, b in ((x0, z0, -1, -1), (x1, z0, 1, -1), (x0, z1, -1, 1), (x1, z0 + deep, 1, 1), (x0 + deep, z1, 1, 1),
                       (x0 + deep, z0 + deep, 1, 1)):
        s.leg(x - 0.08 * a, z - 0.08 * b, 0.02 * a, 0.02 * b)
    s.f.save()
