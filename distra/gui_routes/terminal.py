"""GUI routes: terminal (split out of gui.py, #43)."""

from __future__ import annotations

import subprocess
from typing import Any

from ..desk_terminal import is_saray_desk, run_restricted_command
from ..gui_common import REMOTE_SHELL_NOTICE, full_shell_allowed
from ..network import NetworkError
from ..realtime import room_of
from ..travel import get_travel_state, remote_desk_terminal
from ._context import RouteContext


def post_terminal(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/terminal"""
    data = ctx.data
    kernel = ctx.kernel
    node_id = str(data.get("node_id") or "")
    if not node_id:
        raise ValueError("node_id gerekli")
    cmd = (data.get("cmd") or "").strip()
    about: dict[str, Any] = {"name": str(data.get("name") or ""), "new": bool(data.get("new"))}
    actor = data.get("actor", "egemen")
    tstate = get_travel_state(kernel)
    if tstate.get("active") and (data.get("remote") or not kernel.has_node(node_id)):
        # Desk belongs to the land we are visiting: run it there, always restricted.
        try:
            self._send_json(200, remote_desk_terminal(kernel, node_id, cmd, **about))
        except NetworkError as exc:
            code = exc.status_code if exc.status_code in (401, 403, 404) else 502
            self._send_json(code, {"error": exc.words})
        return
    saray_desk = is_saray_desk(kernel, node_id)
    if saray_desk and not full_shell_allowed(self.client_address[0]):
        # Never hand a raw shell to a network client; fall back to the restricted desk.
        res = run_restricted_command(kernel, node_id, cmd, actor=actor, **about)
        if not cmd or cmd == "help" or res.get("blocked"):
            res["output"] = f"{REMOTE_SHELL_NOTICE}\n{res['output']}"
        self._send_json(200, res)
        return
    if saray_desk:
        if not cmd or cmd == "help":
            self._send_json(200, {
                "mode": "full",
                "blocked": False,
                "output": "Saray Tam Linux Terminali aktif. Herhangi bir bash/Linux komutu çalıştırabilirsiniz (ör. pwd, uname -a, ls, python3 --version).",
            })
            return
        try:
            proc = subprocess.run(
                ["bash", "-lc", cmd],
                cwd=str(kernel.root_dir),
                capture_output=True,
                text=True,
                timeout=8,
            )
        except subprocess.TimeoutExpired:
            self._send_json(200, {"mode": "full", "blocked": False, "exit_code": None, "output": "(zaman aşımı: 8 sn)"})
            return
        except OSError as exc:
            self._send_json(200, {"mode": "full", "blocked": True, "exit_code": None, "output": f"Kabuk başlatılamadı: {exc}"})
            return
        out = (proc.stdout or "") + (proc.stderr or "")
        self._send_json(200, {
            "mode": "full",
            "blocked": False,
            "exit_code": proc.returncode,
            "output": out.strip() or f"(exit {proc.returncode})",
        })
        return
    res = run_restricted_command(kernel, node_id, cmd, actor=actor, **about)
    if cmd.startswith("write ") and not res["blocked"]:
        ctx.hub.publish_layout(kernel, room_of(kernel, node_id))
    self._send_json(200, res)
    return


GET_ROUTES = {
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/terminal": post_terminal,
}
