# Wall-resize benchmark — v0.8.0 (#27)

`python scripts/benchmark_wall_resize.py --iterations 10`, Windows 11 developer laptop, 2026-12-14.
Server-side only: the same HTTP calls the top-down editor makes while dragging a wall corner
(`/api/gui/layout/building/validate`) and on drop (`validate` + `resize`).

## Correctness (all runs)

| Scenario | Positions kept after expand / reopen | Conflicting shrink rejected, nothing changed |
|---|---|---|
| empty room | yes | n/a |
| empty desk near the east wall | yes | yes |
| loaded desk (document + lamp) near the east wall | yes | yes |
| loaded desk far from the wall | yes | n/a |

The "loaded desk near the wall" hypothesis does not reproduce on the server: expansion succeeds,
the desk and the objects on it keep their world positions, and an overlapping shrink is refused
with a reason and leaves the plan untouched. This is now a regression test
(`tests/test_v080_security_ops.py::WallResizeRegressionTests`).

## Latency (drop → save, ms, p50 / p95; two runs each)

| World / scenario | main (v0.7.0) | v0.8.0 branch |
|---|---|---|
| small / loaded desk near wall | 54.8 / 95.5 · 39.7 / 78.5 | 22.1 / 52.9 · 52.3 / 68.1 |
| large / loaded desk near wall | 58.0 / 284.4 · 111.4 / 154.0 | 78.6 / 405.8 · 42.0 / 122.2 |
| large / loaded desk far | 84.4 / 282.5 · 36.7 / 1479.5 | 42.9 / 9841.8 · 38.5 / 117.4 |

Medians are tens of milliseconds on both versions. **Both versions show occasional multi-second
save outliers** (1.4–9.8 s) in random scenarios; they are not caused by this branch. Likely
suspects are SQLite write-lock waits on Windows (antivirus or file-lock contention) — still to be
isolated. That stall would feel exactly like the reported "takılma", so #27 stays open for it.
