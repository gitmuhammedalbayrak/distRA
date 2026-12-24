"""Coffee corner: a small cabinet with an espresso machine, a grinder and cups."""

from __future__ import annotations

import numpy as np
from joinery import PLAIN, STEEL, add_all, bar_handle, drawer, framed, knob
from kit import Model, Piece, board, far, lathe, round_rect, rounded, sheet, slab, spline, tube
from registry import model

WOOD = "p:wood"
BLACK, CREAM, STONE = "#161618", "#f0ebe1", "#3b3835"
GLOSS = "c:#ffffff;r=0.16"      # porcelain and glass, coloured in the vertices


def cup() -> list[Piece]:
    """Espresso cup with its ear."""
    h = 0.052
    body = lathe([(0.0, 0.0), (0.017, 0.0), (0.018, 0.004), (0.026, 0.018), (0.031, h - 0.004), (0.032, h), (0.0305, h),
                  (0.0285, h - 0.006), (0.022, 0.014), (0.0, 0.008)], 18)
    ear = tube(spline([(0.029, h - 0.012, 0), (0.046, h - 0.01, 0), (0.049, h - 0.026, 0), (0.028, 0.018, 0)], 10),
               0.0034, 6)
    return [body] if far() else [body, ear]


def saucer() -> Piece:
    r = 0.058
    return lathe([(0.0, 0.0), (r * 0.55, 0.0), (r * 0.6, 0.003), (r, 0.011), (r, 0.013), (r * 0.6, 0.006),
                  (0.0, 0.004)], 22)


@model("kahve", reach=0.35)
def coffee_corner(m: Model) -> None:
    w, d, top = m.w, m.d, 0.78
    # Cabinet: plinth, body, a drawer above two doors, a worktop that stands out a little.
    m.add(board((w - 0.06, 0.07, d - 0.08), 0, "x", skip="-y +y").at(0, 0.035, -0.01), WOOD, BLACK)
    m.add(board((w - 0.02, top - 0.1, d - 0.05), 0.002, "y", [0.05], skip="+y").at(0, 0.07 + (top - 0.1) / 2, -0.01),
          WOOD)
    m.add(slab(round_rect(w, d, 0.006, 3), [(0.003, 0.0), (0.0, 0.003), (0.0, 0.026), (0.003, 0.03)]).at(0, top, 0),
          PLAIN, STONE)
    if not far():
        # Its surface is cut close beside the things on it, so that they shade it.
        xs = [0.006 - w / 2, -0.276, -0.25, 0.02, 0.046, 0.064, 0.09, 0.125, 0.16, 0.18, 0.2, 0.235, 0.268,
              w / 2 - 0.006]
        zs = [0.006 - d / 2, -0.186, -0.16, -0.05, 0.02, 0.05, 0.075, 0.105, 0.135, 0.165, 0.19, 0.21, d / 2 - 0.006]
        m.add(sheet(np.array([[(x, top + 0.0004, z) for x in xs] for z in zs[::-1]])), PLAIN, STONE)
    front, dw = d / 2 - 0.016, (w - 0.03) / 2
    m.add(drawer(w - 0.026, 0.13, 0.018).at(0, top - 0.03 - 0.008 - 0.065, front), WOOD)
    m.add(bar_handle(0.18, 0.026, 0.005).at(0, top - 0.1, front), STEEL)
    dh = top - 0.03 - 0.008 - 0.13 - 0.006 - 0.075
    for s in (-1, 1):
        add_all(m, [p.at(s * (dw + 0.004) / 2, 0.075 + dh / 2, front) for p in framed(dw, dh, 0.018, 0.055)], WOOD)
        m.add(knob(0.011, 0.024).at(s * 0.03, 0.075 + dh * 0.72, front), STEEL)

    machine(m, -0.115, top, 0.0)
    grinder(m, 0.165, top, -0.08)
    # Cups beside the machine: a small pile, one ready on its saucer.
    for i in range(1 if far() else 3):
        m.add(saucer().at(0.125, top + 0.0065 * i, 0.135), GLOSS, CREAM)
    for p in cup():
        m.add(p.ry(-40).at(0.125, top + 0.0195, 0.135), GLOSS, CREAM)
    m.add(lathe([(0.0, 0.04), (0.027, 0.04), (0.0, 0.0401)], 16).at(0.125, top + 0.0195, 0.135), PLAIN, "#2c170c")
    m.add(lathe([(0.0, 0.0), (0.036, 0.0), (0.038, 0.004), (0.038, 0.075), (0.034, 0.084),
                 (0.0, 0.086)], 18).at(0.235, top, 0.165), GLOSS, "#e3dccd")
    m.add(lathe([(0.0, 0.086), (0.035, 0.085), (0.036, 0.092), (0.008, 0.098), (0.01, 0.108),
                 (0.0, 0.112)], 18).at(0.235, top, 0.165), PLAIN, "#7a5432")


def machine(m: Model, x: float, y: float, z: float) -> None:
    """Espresso machine: base with drip tray, body at the back, head with one group, cups warming on top."""
    w, h = 0.31, 0.3

    def add(p: Piece, slot: str = STEEL, color: str | None = None) -> None:
        m.add(p.at(x, y, z), slot, color)

    for sx in (-1, 1):
        for sz in (-0.15, 0.13):
            add(lathe([(0.0, 0.0), (0.014, 0.0), (0.016, 0.012), (0.012, 0.014)], 12).at(sx * (w / 2 - 0.03), 0, sz),
                PLAIN, BLACK)
    add(board((w, 0.055, 0.36), 0.008, "x").at(0, 0.0395, 0.0))
    add(board((w - 0.05, 0.004, 0.15), 0.001, "x", skip="-y").at(0, 0.0685, 0.095), PLAIN, "#1b1c1e")
    if not far():
        for i in range(9):
            add(board((w - 0.06, 0.003, 0.005), 0, "x", skip="-y").at(0, 0.0715, 0.035 + i * 0.0148))
    add(board((w, h - 0.05, 0.2), 0.01, "x").at(0, 0.055 + (h - 0.05) / 2, -0.08))
    add(board((w - 0.03, h - 0.12, 0.006), 0.002, "x").at(0, 0.16, 0.021), PLAIN, "#232427")
    add(board((w, 0.105, 0.34), 0.012, "x").at(0, h - 0.0475, 0.0))
    add(board((w - 0.024, 0.07, 0.004), 0.0015, "x", skip="-z").at(0, h - 0.046, 0.172), PLAIN, "#1d1e21")
    # Gauge, switches, lamp.
    add(lathe([(0.0, 0.008), (0.021, 0.008), (0.024, 0.004), (0.024, 0.0)][::-1], 20).rx(90).at(0, h - 0.046, 0.174))
    add(lathe([(0.0, 0.0086), (0.0195, 0.0086), (0.0195, 0.0)][::-1], 18).rx(90).at(0, h - 0.046, 0.174), PLAIN, CREAM)
    if not far():
        add(board((0.0016, 0.014, 0.001), 0, "y").rz(-38).at(0.003, h - 0.043, 0.1834), PLAIN, "#a3221d")
    for sx in (-1, 1):
        add(lathe([(0.0, 0.03), (0.013, 0.03), (0.016, 0.024), (0.0165, 0.004),
                   (0.02, 0.0)][::-1], 16).rx(90).at(sx * 0.085, h - 0.046, 0.174), PLAIN, BLACK)
        add(board((0.002, 0.012, 0.001), 0, "y").at(sx * 0.085, h - 0.04, 0.2045), PLAIN, CREAM)
    # Group head and the filter holder with its two spouts.
    add(lathe([(0.0, 0.17), (0.036, 0.17), (0.038, 0.176), (0.038, 0.2), (0.03, 0.206)], 20).at(0, 0, 0.09))
    add(lathe([(0.0, 0.142), (0.026, 0.142), (0.03, 0.148), (0.0325, 0.169), (0.0, 0.17)], 18).at(0, 0, 0.09))
    add(tube([(0, 0.156, 0.115), (0, 0.153, 0.16), (0, 0.147, 0.235)], [0.007, 0.0115, 0.0135], 10), PLAIN, BLACK)
    for sx in (-1, 1):
        add(tube([(0, 0.142, 0.09), (sx * 0.013, 0.13, 0.092), (sx * 0.015, 0.116, 0.092)], 0.0052, 8))
    # Steam pipe.
    add(tube(spline([(0.128, 0.205, 0.13), (0.137, 0.19, 0.16), (0.142, 0.15, 0.175), (0.137, 0.095, 0.165)], 10),
             0.0042, 7))
    # Rail on top and the cups inside it.
    rail = rounded([(-0.13, h + 0.032, -0.15), (-0.13, h + 0.032, 0.145), (0.13, h + 0.032, 0.145),
                    (0.13, h + 0.032, -0.15)], 0.03)
    add(tube(rail, 0.0034, 6))
    if not far():
        for px, pz in ((-0.13, 0.0), (0.13, 0.0), (0.0, 0.145), (-0.13, -0.15), (0.13, -0.15)):
            add(lathe([(0.0032, h), (0.0032, h + 0.032)], 6).at(px, 0, pz))
        for i, (px, pz) in enumerate(((-0.085, 0.09), (-0.008, 0.095), (0.075, 0.09), (-0.045, 0.02), (0.035, 0.025))):
            for p in cup():
                add(p.rx(180).ry(40 * i).at(px, h + 0.053, pz), GLOSS, CREAM)


def grinder(m: Model, x: float, y: float, z: float) -> None:
    def add(p: Piece, slot: str = PLAIN, color: str | None = None) -> None:
        m.add(p.at(x, y, z), slot, color)

    add(slab(round_rect(0.13, 0.17, 0.03, 4),
             [(0.004, 0.0), (0.0, 0.004), (0.0, 0.02), (0.003, 0.024)]).at(0, 0.024, 0.02), color=BLACK)
    add(slab(round_rect(0.115, 0.12, 0.035, 4), [(0.006, 0.0), (0.0, 0.006), (0.0, 0.165)],
             bottom=False).at(0, 0.189, -0.005), STEEL)
    add(tube([(0, 0.13, 0.05), (0, 0.115, 0.075), (0, 0.1, 0.082)], [0.012, 0.013, 0.01], 10), color=BLACK)
    add(lathe([(0.03, 0.189), (0.034, 0.2), (0.056, 0.232), (0.058, 0.238), (0.058, 0.288),
               (0.0, 0.289)], 18).at(0, 0, -0.005), GLOSS, "#3a2416")
    add(lathe([(0.0605, 0.286), (0.061, 0.296), (0.05, 0.302), (0.0, 0.303)], 18).at(0, 0, -0.005), color=BLACK)
    add(lathe([(0.0, 0.012), (0.011, 0.012), (0.013, 0.006), (0.013, 0.0)][::-1], 12).rx(90).at(0, 0.075, 0.055),
        color="#8d2a22")
