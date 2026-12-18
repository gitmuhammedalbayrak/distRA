"""Opt-in reporting plugins exposed through installed entry points."""

from __future__ import annotations

import json
from importlib.metadata import entry_points
from typing import Any

from .kernel import KernelError


def _plugins() -> list[Any]:
    return list(entry_points(group="distra.reports"))


def list_reports() -> list[str]:
    """List available report names without importing report implementations."""
    return sorted({"workload", *(ep.name for ep in _plugins())})


def _workload(data: dict[str, Any]) -> dict[str, Any]:
    counts: dict[str, int] = {}
    for room in data.get("rooms", []):
        for task in room.get("tasks", []):
            assignee = str(task.get("assignee") or "(unassigned)")
            counts[assignee] = counts.get(assignee, 0) + 1
    return {"tasks_by_assignee": dict(sorted(counts.items())), "total_tasks": sum(counts.values())}


def run_report(name: str, data: dict[str, Any]) -> Any:
    """Explicitly load and run one uniquely named installed report."""
    if name == "workload":
        result = _workload(data)
    else:
        matches = [ep for ep in _plugins() if ep.name == name]
        if len(matches) != 1:
            raise KernelError(f"Report name must identify exactly one installed plugin: {name}")
        try:
            report = matches[0].load()
            result = report(data)
        except Exception as exc:
            raise KernelError(f"Report plugin failed: {name}") from exc
    try:
        return json.loads(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except (TypeError, ValueError) as exc:
        raise KernelError(f"Report returned a non-JSON value: {name}") from exc
