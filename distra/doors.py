"""The doors between the rooms of a floor: one in each wall, as near to the street as the furniture allows.

Pure numbers: the box of a thing is seen from the wall (x) and from the middle of the house (z). Who has a kernel asks
`door_between()` of spatial_layout.py. A browser is told where the doors are; `planBuilding()` of
web/js/world3d/layout.js has this rule as well, for cities of an older version that do not tell it.
"""

from __future__ import annotations

import math
from collections.abc import Sequence

Rect = tuple[float, float, float, float]  # left, right, back and front edge

WIDTH = 1.25   # metres
SPACE = 0.8    # of free floor on both sides of the wall ...
TOUCH = 0.02   # ... into which nothing reaches farther than this
FRAME = 0.1    # between a door and what hangs beside it


def door_spots(depth: float) -> list[float]:
    """Where a door can be in a house that is `depth` deep, the best place first: metres from the front to its middle."""
    return [round(1.3 + 0.4 * i, 3) for i in range(max(1, math.ceil((depth - 2.5) / 0.4 - 1e-6)))]


def in_doorway(depth: float, spot: float, box: Rect) -> bool:
    """Does something on the floor stand where people go through the door?"""
    z = depth / 2 - spot
    return (box[0] < SPACE - TOUCH and box[1] > TOUCH - SPACE
            and box[2] < z + WIDTH / 2 - TOUCH and box[3] > z - WIDTH / 2 + TOUCH)


def in_opening(depth: float, spot: float, box: Rect) -> bool:
    """Does something hang on the wall where the door is?"""
    z = depth / 2 - spot
    return max(box[0], -box[1]) < SPACE / 2 and box[2] < z + WIDTH / 2 + FRAME and box[3] > z - WIDTH / 2 - FRAME


def find_door(depth: float, standing: Sequence[Rect], hanging: Sequence[Rect], kept: object = None) -> tuple[float, bool]:
    """The place of the door, and whether nothing is in it. It stays where it was `kept` as long as that is free."""
    spots = door_spots(depth)
    spots = [spot for spot in spots if spot == kept] + spots
    for spot in spots:
        if not (any(in_doorway(depth, spot, box) for box in standing) or any(in_opening(depth, spot, box) for box in hanging)):
            return spot, True
    return spots[0], False
