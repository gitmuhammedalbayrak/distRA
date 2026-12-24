"""List of all models with their size and facts (seats, desk, light) that the program needs."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from kit import Model

from distra.furniture_catalog import FURNITURE_CATALOG
from distra.spatial_layout import DEFAULT_PRIMITIVE_SPECS

STANDS = {"floor": "floor", "tabletop": "table", "wall": "wall"}


@dataclass
class Spec:
    make: Callable[[Model], None]
    size: tuple[float, float, float]
    stands: str
    facts: dict[str, Any] = field(default_factory=dict)
    shadow: int = 96    # pixels of the contact shadow, 0 = none
    reach: float = 0.8  # how far away things still take light


MODELS: dict[str, Spec] = {}
_cache = Path(".")


def set_cache(path: Path) -> None:
    global _cache
    _cache = path


def cache_dir() -> Path:
    return _cache


def source(*parts: str) -> Path:
    """File downloaded by fetch.py."""
    return _cache.joinpath("src", *parts)


def model(model_id: str, size: tuple[float, float, float] | None = None, stands: str = "", shadow: int = 96,
          reach: float = 0.8, like: str = "", **facts: Any) -> Callable[[Callable[[Model], None]], Callable[[Model], None]]:
    """Registers a model function. Catalogue models take size and surface from the server's own tables; a size given for
    them must stay inside that one. like: the catalogue model that this is another version of."""
    known = FURNITURE_CATALOG.get(like or model_id) or DEFAULT_PRIMITIVE_SPECS.get(model_id)
    if model_id == "evrak-yaprak":
        known = DEFAULT_PRIMITIVE_SPECS["evrak"]
    if known:
        room = (float(known["width"]), float(known["depth"]), float(known["height"]))
        fits = size is None or all(a <= b for a, b in zip(size, room, strict=True))
        assert fits, f"{model_id} is larger than in the catalogue"
        size = size or room
        stands = STANDS[known["surface"]]
    assert size, f"{model_id} is not in the catalogue and needs a size"

    def register(make: Callable[[Model], None]) -> Callable[[Model], None]:
        MODELS[model_id] = Spec(make, size, stands or "floor", facts, shadow, reach)
        return make

    return register
