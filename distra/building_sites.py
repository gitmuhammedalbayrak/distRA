"""Where the buildings of a city stand: on plots along both sides of its streets, with a river behind the first street.

Not everybody may see every building, but all have to see them at the same place. So the host works the places out,
from all buildings in the order in which they were built. `fallbackSites()` in `web/js/world3d/layout.js` has the same
rules, for hosts of older versions.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from typing import Any

OUTER_WALL = 0.3  # stands outside the floor plan
STAIRS = 2.5 + 2 * OUTER_WALL  # at the right side of every building with more than one floor


def plot_width(width: float, floors: int) -> float:
    """Room for a building of this width with its stairs and a garden, in steps, so that it can grow a little."""
    return 12 * math.ceil((width + (STAIRS if floors > 1 else 0) + 6) / 12)


def beyond_plot(min_x: float, max_x: float, floors: int) -> str | None:
    """Which side of a building ("sol" or "sağ") stands outside its plot. The plot has its middle where x is 0."""
    half = plot_width(max_x - min_x, floors) / 2
    if OUTER_WALL - min_x > half:
        return "sol"
    return "sağ" if max_x + (STAIRS if floors > 1 else OUTER_WALL) > half else None


def place_buildings(buildings: list[dict[str, Any]]) -> dict[str, float]:
    """Give each building its `site` and return the terrain: where the river is and where the first street begins.

    The buildings need `land_index` (each land has a street of its own), `floorplan` and `floors`.
    """
    streets: dict[int, list[dict[str, Any]]] = {}
    for building in buildings:
        streets.setdefault(building["land_index"], []).append(building)
    first = streets.get(0, [])
    river_z = -max(15, 5 * math.ceil((_reach(-b["floorplan"]["min_z"] for b in first) + 8) / 5))
    z = back = 0.0
    for index, street in sorted(streets.items()):
        front = _reach(b["floorplan"]["max_z"] for b in street)
        if index > 0:
            z = min(river_z - 3.25 - 12 - front, z - back - 14 - front)
        back = _reach(-b["floorplan"]["min_z"] for b in street)
        ends = [-4.0, 4.0]  # of the row at the left and of the one at the right
        for i, building in enumerate(street):
            side = i % 2
            plot = plot_width(building["floorplan"]["width"], len(building["floors"])) * (1 if side else -1)
            building["site"] = {"x": ends[side] + plot / 2, "z": z}
            ends[side] += plot
    return {"river_z": river_z, "front_z": max([4.4] + [b["floorplan"]["max_z"] for b in first])}


def _reach(distances: Iterable[float]) -> float:
    """How far the buildings of a street reach to one side of it, in steps of five metres."""
    return 5 * math.ceil(max([4.4, *distances]) / 5)
