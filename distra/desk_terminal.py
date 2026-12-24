"""Restricted desk terminal shared by the local GUI and the inter-land network server.

Non-Saray desks (and every desk reached by a remote visitor) only get a small,
ACL-checked command set: help, whoami, pwd, ls, read, write, calc.
"""

from __future__ import annotations

import ast
import operator
from collections.abc import Callable
from typing import Any

from .kernel import DistraKernel, KernelError, PermissionDeniedError
from .ontology import NodeType
from .paper import read_unsealed

WRITE_HELP = ", write <evrak> <icerik>"
RESTRICTED_HELP = (
    f"Kısıtlı Masa Terminali | İzinli komutlar: help, whoami, pwd, ls, read <evrak>{WRITE_HELP}, calc <ifade>"
)
BLOCKED_MESSAGE = (
    "[YETKİ SINIRI] Tam Linux terminali yalnızca Saray (Egemen) masasında açıktır. "
    "İzin verilenler: help, whoami, pwd, ls, read, write, calc."
)

_BIN_OPS: dict[type, Callable[[Any, Any], Any]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY_OPS: dict[type, Callable[[Any], Any]] = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_MAX_POW_EXPONENT = 64
_MAX_EXPR_LEN = 200


def safe_calc(expr: str) -> float | int:
    """Evaluate a basic arithmetic expression without eval() and with bounded exponents."""
    if len(expr) > _MAX_EXPR_LEN:
        raise ValueError("İfade çok uzun.")
    tree = ast.parse(expr, mode="eval")

    def _eval(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return node.value
        if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPS:
            return _UNARY_OPS[type(node.op)](_eval(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in _BIN_OPS:
            left, right = _eval(node.left), _eval(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > _MAX_POW_EXPONENT:
                raise ValueError("Üs çok büyük.")
            return _BIN_OPS[type(node.op)](left, right)
        raise ValueError("Yalnızca temel aritmetik desteklenir.")

    return _eval(tree)


def is_saray_desk(kernel: DistraKernel, node_id: str) -> bool:
    node = kernel.get_node(node_id)
    return any(a.node_type == NodeType.SARAY for a in [node] + kernel.get_ancestors(node_id))


def _reply(output: str, *, blocked: bool = False) -> dict[str, Any]:
    return {"mode": "restricted", "blocked": blocked, "output": output}


def run_restricted_command(kernel: DistraKernel, node_id: str, cmd: str, *, actor: str, name: str = "",
                           new: bool = False) -> dict[str, Any]:
    """Run one restricted desk-terminal command, enforcing Read/Write ACL when strict mode is on.

    For programs that `write`: `name` of the document, which may hold blanks and replaces the word in the command;
    `new` if no document of this name may be there yet.
    """
    node = kernel.get_node(node_id)
    cmd = (cmd or "").strip()
    if kernel.strict_acl:
        kernel.require_read_access(actor, node_id)

    if not cmd or cmd == "help":
        return _reply(RESTRICTED_HELP if kernel.can_write(actor, node_id) else RESTRICTED_HELP.replace(WRITE_HELP, ""))
    if cmd == "whoami":
        return _reply(f"Aktör: {actor} | Konum: {node.name} (Kısıtlı)")
    if cmd == "pwd":
        return _reply(kernel.format_path(node_id))
    if cmd == "ls":
        children = kernel.list_children(node_id)
        if kernel.strict_acl:
            children = [c for c in children if kernel.can_read(actor, c.id)]
        return _reply("\n".join(f"[{c.node_type.value}] {c.name}" for c in children) or "(boş masa)")
    if cmd.startswith("read "):
        target_name = cmd[5:].strip()
        match = next(
            (c for c in kernel.list_children(node_id) if c.name == target_name and c.node_type == NodeType.EVRAK),
            None,
        )
        if match is None or (kernel.strict_acl and not kernel.can_read(actor, match.id)):
            return _reply(f"Evrak bulunamadı: {target_name}")
        try:
            return _reply(read_unsealed(kernel, match.id, actor=actor))
        except PermissionDeniedError as exc:
            return _reply(str(exc), blocked=True)
    if cmd.startswith("write "):
        parts = cmd[6:].strip().split(" ", 1)
        if len(parts) < 2 or not parts[0]:
            return _reply("Kullanım: write <evrak-adi> <icerik>")
        target = name.strip() or parts[0]
        with kernel._tx():  # noqa: SLF001
            if new:
                try:
                    kernel.require_new(node_id, target)
                except KernelError as exc:
                    return _reply(str(exc), blocked=True)
            try:
                kernel.write_evrak(node_id, target, parts[1], owner=actor)
            except PermissionDeniedError as exc:
                return _reply(f"Yazma izni yok: {exc}", blocked=True)
        return _reply(f"Kaydedildi: {target}")
    if cmd.startswith("calc "):
        try:
            return _reply(str(safe_calc(cmd[5:].strip())))
        except (ValueError, SyntaxError, ZeroDivisionError, OverflowError) as exc:
            return _reply(f"Hesap hatası: {exc}")
    return _reply(BLOCKED_MESSAGE, blocked=True)
