"""Desks and the meeting table."""

from __future__ import annotations

import math

from joinery import BRASS, PLAIN, bar_handle, drawer, framed, knob, plate, tapered_leg
from kit import Model, board, edge, far, round_rect, slab
from registry import model

DARK = "#1d1b1a"
WOOD = "p:wood"


@model("masa-calisma-kucuk", desk={"surface": 0.75, "knee": [
    {"side": "-z", "x": 0, "width": 0.98, "height": 0.63, "depth": 0.6},
    {"side": "+z", "x": 0, "width": 0.98, "height": 0.63, "depth": 0.6}]})
def small_desk(m: Model) -> None:
    """Oak desk on four turned legs, one flat drawer on the side of the person who works there (-z)."""
    w, d, h, top = m.w, m.d, m.h, 0.026
    profile = [*edge(0.004, top - 0.009, 2, 0.0)[:-1], (0, top - 0.009), (0.011, top)]
    m.add(slab(round_rect(w, d, 0.022, 6), profile).at(0, h, 0), WOOD)
    ax, az, ah = w / 2 - 0.075, d / 2 - 0.07, 0.082
    y = h - top - ah / 2
    m.add(board((2 * ax, ah, 0.02), 0.002, "x", [0.03, 0.12]).at(0, y, az), WOOD)
    for s in (-1, 1):
        m.add(board((0.02, ah, 2 * az), 0.002, "z", [0.03, 0.12]).at(s * ax, y, 0), WOOD)
        for z in (-az, az):
            m.add(tapered_leg((s * ax, h - top - 0.002, z), (s * (ax + 0.028), 0.0, z + math.copysign(0.022, z)),
                              0.0235, 0.0135),
                  WOOD)
    # Working side: the drawer front sits between two short pieces of the apron, with 2 mm of air around it.
    dw = 0.62
    side = (2 * ax - dw) / 2
    for s in (-1, 1):
        m.add(board((side, ah, 0.02), 0.002, "x", [0.03]).at(s * (dw + side) / 2, y, -az), WOOD)
    m.add(drawer(dw - 0.005, ah - 0.006, 0.02).ry(180).at(0, y - 0.001, -az - 0.0105), WOOD)
    m.add(board((dw, 0.012, 2 * az - 0.03), 0, "x").at(0, y - ah / 2 + 0.008, 0), WOOD)
    m.add(knob(0.013, 0.022).ry(180).at(0, y, -az - 0.0105), BRASS)
    if not far():
        m.add(board((w - 0.09, 0.003, d - 0.09), 0, "x").at(0, h - top - 0.0015, 0), PLAIN, "#6b563f")


@model("masa-yonetici", reach=0.9, desk={"surface": 0.75, "knee": [
    {"side": "-z", "x": 0, "width": 0.86, "height": 0.62, "depth": 0.68},
    {"side": "+z", "x": 0, "width": 0.86, "height": 0.64, "depth": 0.3}]})
def executive_desk(m: Model) -> None:
    """Classic desk with two pedestals. Drawers toward the person who works there (-z), panels toward the visitor."""
    w, d, h, top = m.w, m.d, m.h, 0.034
    profile = [*edge(0.007, 0.022, 3, 0.0)[:-1], (0, 0.022), (0.006, 0.026), (0.009, top)]
    m.add(slab(round_rect(w, d, 0.012, 4), profile).at(0, h, 0), WOOD)
    m.add(slab(round_rect(w - 0.05, d - 0.05, 0.008, 2), [(0, 0), (0.004, 0.014)], bottom=False).at(0, h - top, 0),
          WOOD)
    m.add(board((1.02, 0.001, 0.56), 0, "x", skip="-y").at(0, h, -0.13), "m:fabric.leather#3b241a")
    if not far():
        for s in (-1, 1):  # gold line around the leather
            m.add(board((1.034, 0.0011, 0.004), 0, "x", skip="-y").at(0, h, -0.13 + s * 0.285), BRASS)
            m.add(board((0.004, 0.0011, 0.574), 0, "z", skip="-y").at(s * 0.515, h, -0.13), BRASS)
    pw, pd = 0.43, 0.86
    y0, y1 = 0.07, h - top - 0.013
    ph = y1 - y0
    for s in (-1, 1):
        x = s * (w / 2 - 0.03 - pw / 2)
        m.add(board((pw - 0.05, y0 + 0.004, pd - 0.05), 0.002, "x", skip="-y +y").at(x, y0 / 2 + 0.002, 0), WOOD, DARK)
        m.add(board((pw - 0.02, ph, pd - 0.036), 0.001, "y", [0.05], skip="+y").at(x, y0 + ph / 2, 0), WOOD)
        m.add(board((pw, 0.028, pd), 0.006, "x").at(x, y0 + 0.014, 0), WOOD)
        for p in framed(pw - 0.004, ph - 0.03, 0.02, 0.062):
            m.add(p.at(x, y0 + 0.028 + (ph - 0.03) / 2, pd / 2), WOOD)
        for p in framed(pd - 0.044, ph - 0.03, 0.018, 0.07):
            m.add(p.ry(s * 90).at(x + s * (pw / 2 + 0.002), y0 + 0.028 + (ph - 0.03) / 2, 0), WOOD)
        y = y1 - 0.004
        for fh in (0.115, 0.17, ph - 0.032 - 0.115 - 0.17 - 0.012):
            m.add(drawer(pw - 0.01, fh, 0.018).ry(180).at(x, y - fh / 2, -pd / 2), WOOD)
            m.add(bar_handle(0.11, 0.026, 0.0045).ry(180).at(x, y - fh / 2 + (0.0 if fh < 0.13 else 0.02), -pd / 2),
                  BRASS)
            y -= fh + 0.004
    gap = w - 2 * (0.03 + pw)
    # The panel stands back from both edges, so that knees fit under the desk from either side.
    for p in framed(gap + 0.01, 0.5, 0.022, 0.075):
        m.add(p.at(0, y1 - 0.25, 0.15), WOOD)
    if not far():
        m.add(plate(gap - 0.14, 0.35).ry(180).at(0, y1 - 0.25, 0.136), WOOD)
    m.add(board((gap + 0.01, 0.07, 0.02), 0.002, "x", [0.03]).at(0, y1 - 0.035, pd / 2 - 0.03), WOOD)
    m.add(drawer(gap - 0.008, 0.068, 0.018).ry(180).at(0, y1 - 0.038, -pd / 2 + 0.012), WOOD)
    m.add(board((gap, 0.012, 0.42), 0, "x").at(0, y1 - 0.068, -pd / 2 + 0.24), WOOD)
    m.add(bar_handle(0.13, 0.024, 0.0045).ry(180).at(0, y1 - 0.038, -pd / 2 + 0.012), BRASS)


@model("masa-toplanti", reach=1.0, desk={"surface": 0.75, "knee": [
    {"side": "-z", "x": 0, "width": 2.3, "height": 0.66, "depth": 0.34},
    {"side": "+z", "x": 0, "width": 2.3, "height": 0.66, "depth": 0.34}]})
def meeting_table(m: Model) -> None:
    """Boat-shaped top with a cable flap on two panel pedestals; the legs keep to the middle, away from the knees."""
    w, d, h, top = m.w, m.d, m.h, 0.038
    ends, r = 1.12, 0.07
    along, turn = (5, 2) if far() else (10, 5)
    quarter = [(w / 2 * t, d / 2 - (d - ends) / 2 * t * t)
               for t in (i / along * (1 - 2 * r / w) for i in range(along + 1))]
    cx, cz = w / 2 - r, quarter[-1][1] - r
    quarter += [(cx + r * math.sin(a), cz + r * math.cos(a))
                for a in (math.pi / 2 * i / turn for i in range(1, turn + 1))]
    outline = quarter[1:] + [(x, -z) for x, z in quarter[::-1]]
    outline += [(-x, -z) for x, z in quarter[1:]] + [(-x, z) for x, z in quarter[::-1]]
    m.add(slab(outline, [*edge(0.004, 0.012, 2, 0.0)[:-1], (0, 0.012), (0.03, top)]).at(0, h, 0), WOOD)
    if not far():
        m.add(board((0.0025, 0.0008, d - 0.02), 0, "z", skip="-y").at(0, h, 0), PLAIN, "#241a12")
    # Cable flap: aluminium frame, lid with a brush slot.
    m.add(slab(round_rect(0.36, 0.13, 0.008, 3), edge(0.0015, 0.004, 1), bottom=False).at(0, h + 0.0012, 0),
          "c:#aeb1b5;r=0.38;m=1")
    if not far():
        m.add(board((0.335, 0.001, 0.007), 0, "x", skip="-y").at(0, h + 0.0014, 0.036), PLAIN, "#121212")
        m.add(board((0.335, 0.001, 0.0015), 0, "x", skip="-y").at(0, h + 0.0014, -0.058), PLAIN, "#121212")
    for s in (-1, 1):
        x = s * 0.88
        m.add(slab(round_rect(0.115, 0.6, 0.05, 6), [(0, 0), (0, 0.1), (0, 0.45), (0, h - top - 0.05)], "z",
                   bottom=False)
              .turn_uv().at(x, h - top - 0.02, 0), WOOD)
        m.add(slab(round_rect(0.2, 0.7, 0.03, 4), edge(0.006, 0.03), "z", bottom=False).at(x, 0.03, 0), PLAIN, DARK)
        m.add(board((0.24, 0.02, 0.66), 0.002, "z").at(x, h - top - 0.01, 0), PLAIN, DARK)
    m.add(board((1.68, 0.14, 0.036), 0.003, "x", [0.05, 0.15]).at(0, 0.46, 0), WOOD)
    m.add(board((1.68, 0.03, 0.09), 0.002, "x").at(0, h - top - 0.045, 0), PLAIN, DARK)
