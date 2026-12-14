"""Document flow inside an institution (#54): number, registers, referral, initials, signature, seal, archive.

This is distRA's own office workflow. The seal is an HMAC integrity mark over the
document content, kept with a secret in the world's root folder: it shows whether a
signed document was changed inside this world. It is NOT a legal electronic signature
(5070 sayılı Kanun anlamında güvenli elektronik imza değildir) and must never be
presented as one.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
from datetime import UTC, datetime
from typing import Any

from .kernel import DistraKernel, Node, PermissionDeniedError
from .ontology import NodeType, Role, validate_containment
from .paper import (
    PaperError,
    PaperValidationError,
    _load_paper_doc,
    _save_paper_doc,
    paper_content_digest,
)

REFERRAL_PURPOSES = {"geregi": "Gereği için", "bilgi": "Bilgi için"}
SEAL_ALGORITHM = "HMAC-SHA256"
SEAL_NOTICE = "distRA iç bütünlük mührü; yasal elektronik imza değildir."


class FlowError(PaperError):
    """Raised when a document flow step is not allowed."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _conn(kernel: DistraKernel) -> sqlite3.Connection:
    return kernel._get_conn()  # noqa: SLF001


def _log(kernel: DistraKernel, conn: sqlite3.Connection, evrak_id: str, action: str, actor: str, detail: str = "") -> None:
    conn.execute(
        "INSERT INTO evrak_flow (evrak_id, action, actor, detail, at) VALUES (?, ?, ?, ?, ?)",
        (evrak_id, action, actor, detail, _now()),
    )
    kernel._audit(conn, actor, f"evrak_{action}", evrak_id, detail)  # noqa: SLF001


def _flow(doc: dict[str, Any]) -> dict[str, Any]:
    flow = doc.setdefault("flow", {})
    flow.setdefault("events", [])
    return flow


def _save(kernel: DistraKernel, node: Node, doc: dict[str, Any], *, owner: str | None = None) -> dict[str, Any]:
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=owner or node.owner)
    return saved


def _subject(doc: dict[str, Any]) -> str:
    for key in ("subject", "konu"):
        if doc.get(key):
            return str(doc[key])
    cover = doc.get("cover") or {}
    return str(cover.get("title") or doc.get("title") or "")


def _require_write(kernel: DistraKernel, actor: str, evrak_id: str) -> None:
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)


# ----------------------------------------------------------------------------
# Number and registers
# ----------------------------------------------------------------------------
def _clean_unit(unit_code: str) -> str:
    code = unit_code.strip().upper()
    if not code or len(code) > 32 or any(ch.isspace() for ch in code):
        raise PaperValidationError("Birim kodu boş olamaz, boşluk içeremez ve en çok 32 karakter olabilir.")
    return code


def assign_number(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    unit_code: str,
    year: int | None = None,
    counterpart: str = "",
) -> dict[str, Any]:
    """Give an outgoing document its number (`BIRIM-YIL-SIRA`) and enter it in the outgoing register."""
    _require_write(kernel, actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    if flow.get("number"):
        raise FlowError(f"Bu belgenin zaten sayısı var: {flow['number']}")
    if flow.get("locked") and doc.get("doc_kind") == "document":
        raise FlowError("İmzalanmış yazıya sayı verilemez; sayı imzadan önce alınır.")
    unit = _clean_unit(unit_code)
    yr = int(year or datetime.now(UTC).year)
    conn = _conn(kernel)
    with kernel._tx():  # noqa: SLF001
        row = conn.execute("SELECT last_seq FROM evrak_counters WHERE unit_code = ? AND year = ?", (unit, yr)).fetchone()
        seq = (row[0] if row else 0) + 1
        conn.execute(
            "INSERT INTO evrak_counters (unit_code, year, last_seq) VALUES (?, ?, ?) "
            "ON CONFLICT(unit_code, year) DO UPDATE SET last_seq = excluded.last_seq",
            (unit, yr, seq),
        )
        number = f"{unit}-{yr}-{seq:05d}"
        conn.execute(
            "INSERT INTO evrak_register (direction, number, evrak_id, subject, counterpart, actor, recorded_at) "
            "VALUES ('giden', ?, ?, ?, ?, ?, ?)",
            (number, evrak_id, _subject(doc), counterpart, actor, _now()),
        )
        _log(kernel, conn, evrak_id, "number", actor, number)
    flow["number"] = number
    flow["unit_code"] = unit
    if doc.get("doc_kind") == "document":
        from .documents import apply_document_number

        apply_document_number(doc, number)
    flow["events"].append({"action": "number", "actor": actor, "at": _now(), "number": number})
    return _save(kernel, node, doc)


def record_delivery(
    kernel: DistraKernel,
    source_id: str,
    delivered_id: str,
    *,
    actor: str,
    recipient: str,
    subject: str,
    number: str | None,
) -> None:
    """Enter a delivery in the outgoing register (sender) and the incoming register (recipient)."""
    conn = _conn(kernel)
    now = _now()
    with kernel._tx():  # noqa: SLF001
        conn.execute(
            "INSERT INTO evrak_register (direction, number, evrak_id, subject, counterpart, actor, recorded_at) "
            "VALUES ('giden', ?, ?, ?, ?, ?, ?)",
            (number, source_id, subject, recipient, actor, now),
        )
        conn.execute(
            "INSERT INTO evrak_register (direction, number, evrak_id, subject, counterpart, actor, recorded_at) "
            "VALUES ('gelen', ?, ?, ?, ?, ?, ?)",
            (number, delivered_id, subject, actor, recipient, now),
        )
        _log(kernel, conn, delivered_id, "received", recipient, f"from={actor} number={number or '-'}")


def list_register(
    kernel: DistraKernel,
    direction: str,
    *,
    query: str | None = None,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """Rows of the incoming (`gelen`) or outgoing (`giden`) register, newest first."""
    if direction not in ("gelen", "giden"):
        raise PaperValidationError("Kayıt defteri 'gelen' veya 'giden' olmalıdır.")
    sql = "SELECT * FROM evrak_register WHERE direction = ?"
    params: list[Any] = [direction]
    if query:
        like = f"%{query}%"
        sql += " AND (IFNULL(number, '') LIKE ? OR subject LIKE ? OR counterpart LIKE ?)"
        params += [like, like, like]
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(int(limit))
    conn = _conn(kernel)
    conn.row_factory = sqlite3.Row
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def flow_history(kernel: DistraKernel, evrak_id: str) -> list[dict[str, Any]]:
    conn = _conn(kernel)
    conn.row_factory = sqlite3.Row
    return [dict(r) for r in conn.execute("SELECT * FROM evrak_flow WHERE evrak_id = ? ORDER BY id", (evrak_id,))]


# ----------------------------------------------------------------------------
# Referral (havale) and receipt
# ----------------------------------------------------------------------------
def refer(
    kernel: DistraKernel,
    evrak_id: str,
    target_parent_id: str,
    *,
    actor: str,
    recipient: str,
    purpose: str = "geregi",
    note: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Send a copy of a document to another desk or file 'for action' or 'for information'."""
    if purpose not in REFERRAL_PURPOSES:
        raise PaperValidationError(f"Havale amacı {', '.join(REFERRAL_PURPOSES)} olmalıdır.")
    if kernel.strict_acl and kernel.effective_role(actor, evrak_id) is None:
        raise PermissionDeniedError(f"'{actor}' bu belgeyi havale edemez.")
    src_node, doc = _load_paper_doc(kernel, evrak_id)
    target = kernel.get_node(target_parent_id)
    validate_containment(NodeType.EVRAK, target.node_type)
    if not recipient.strip():
        raise PaperValidationError("Havalede alıcı belirtilmelidir.")

    copy = json.loads(json.dumps(doc))
    flow = _flow(copy)
    referral = {
        "from": actor,
        "to": recipient.strip(),
        "purpose": purpose,
        "purpose_label": REFERRAL_PURPOSES[purpose],
        "note": note.strip(),
        "referred_at": _now(),
        "source_id": src_node.id,
        "received_at": None,
    }
    flow["referral"] = referral
    flow["events"].append({"action": "refer", "actor": actor, "at": referral["referred_at"], "to": referral["to"]})

    name = src_node.name
    if kernel.get_child_by_name(target_parent_id, name, NodeType.EVRAK) is not None:
        stem, dot, ext = name.rpartition(".")
        suffix = secrets.token_hex(3)
        name = f"{stem}-havale-{suffix}.{ext}" if dot else f"{name}-havale-{suffix}"
    new_node, saved = _save_paper_doc(kernel, target_parent_id, name, copy, owner=target.owner)
    if referral["to"] != target.owner:
        kernel.grant_access(new_node.id, referral["to"], Role.SAHIP, by_actor=target.owner)
    conn = _conn(kernel)
    with kernel._tx():  # noqa: SLF001
        _log(kernel, conn, src_node.id, "refer", actor, f"to={referral['to']} purpose={purpose} copy={new_node.id}")
        _log(kernel, conn, new_node.id, "referred_in", actor, f"to={referral['to']} purpose={purpose}")
    return new_node, saved


def acknowledge(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """The recipient of a referral confirms receipt (teslim alma)."""
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    referral = flow.get("referral")
    if not referral:
        raise FlowError("Bu belge havale ile gelmedi.")
    if referral.get("to") != actor:
        raise PermissionDeniedError(f"Teslim alma yalnızca alıcı ({referral.get('to')}) tarafından yapılabilir.")
    if referral.get("received_at"):
        raise FlowError("Belge zaten teslim alındı.")
    referral["received_at"] = _now()
    flow["events"].append({"action": "acknowledge", "actor": actor, "at": referral["received_at"]})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, _conn(kernel), node.id, "acknowledge", actor)
    return _save(kernel, node, doc)


# ----------------------------------------------------------------------------
# Initials (paraf), signature (imza) and seal (mühür)
# ----------------------------------------------------------------------------
def _seal_secret(kernel: DistraKernel) -> bytes:
    path = kernel.root_dir / ".seal_secret"
    if not path.exists():
        path.write_text(secrets.token_hex(32), encoding="utf-8")
        try:
            path.chmod(0o600)
        except OSError:
            pass
    return bytes.fromhex(path.read_text(encoding="utf-8").strip())


def _seal_value(kernel: DistraKernel, evrak_id: str, digest: str, signer: str, signed_at: str) -> str:
    message = f"{evrak_id}|{digest}|{signer}|{signed_at}".encode()
    return hmac.new(_seal_secret(kernel), message, hashlib.sha256).hexdigest()


def set_approval_chain(kernel: DistraKernel, evrak_id: str, *, actor: str, chain: list[str]) -> dict[str, Any]:
    """Define who initials in order and who signs last. The last name in `chain` signs."""
    _require_write(kernel, actor, evrak_id)
    names = [c.strip() for c in chain if c and c.strip()]
    if not names:
        raise PaperValidationError("Onay zincirinde en az bir imzacı olmalıdır.")
    if len(set(names)) != len(names):
        raise PaperValidationError("Onay zincirinde aynı kişi iki kez yer alamaz.")
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    if flow.get("approvals"):
        raise FlowError("Paraf başladıktan sonra onay zinciri değiştirilemez.")
    flow["chain"] = names
    flow["approvals"] = []
    flow["events"].append({"action": "chain", "actor": actor, "at": _now(), "chain": names})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, _conn(kernel), node.id, "chain", actor, ",".join(names))
    return _save(kernel, node, doc)


def _next_in_chain(flow: dict[str, Any]) -> str | None:
    chain = flow.get("chain") or []
    done = len(flow.get("approvals") or [])
    return chain[done] if done < len(chain) else None


def initial(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """Put initials (paraf) on the document; only the next person in the chain, never the signer."""
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    if flow.get("locked"):
        raise FlowError("Belge imzalandı; paraf atılamaz.")
    chain = flow.get("chain") or []
    if not chain:
        raise FlowError("Önce onay zinciri belirlenmelidir.")
    expected = _next_in_chain(flow)
    if expected != actor:
        raise PermissionDeniedError(f"Sıradaki paraf '{expected}' kişisine ait.")
    if actor == chain[-1]:
        raise FlowError("Zincirin son kişisi paraf değil imza atar.")
    at = _now()
    flow["approvals"].append({"actor": actor, "kind": "paraf", "at": at, "digest": paper_content_digest(doc)})
    flow["events"].append({"action": "paraf", "actor": actor, "at": at})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, _conn(kernel), node.id, "paraf", actor)
    return _save(kernel, node, doc)


def sign(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """Final signature: locks the content and attaches the integrity seal."""
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    if flow.get("locked"):
        raise FlowError("Belge zaten imzalı.")
    chain = flow.get("chain") or []
    if not chain:
        raise FlowError("Önce onay zinciri belirlenmelidir.")
    if _next_in_chain(flow) != actor or actor != chain[-1]:
        raise PermissionDeniedError("İmza, bütün paraflar tamamlandıktan sonra zincirin son kişisine aittir.")
    digest = paper_content_digest(doc)
    for step in flow.get("approvals") or []:
        if step.get("digest") != digest:
            raise FlowError(f"'{step.get('actor')}' parafından sonra içerik değişti; paraflar yenilenmelidir.")
    at = _now()
    flow["approvals"].append({"actor": actor, "kind": "imza", "at": at, "digest": digest})
    flow["locked"] = True
    flow["seal"] = {
        "algorithm": SEAL_ALGORITHM,
        "digest": digest,
        "signer": actor,
        "signed_at": at,
        "value": _seal_value(kernel, node.id, digest, actor, at),
        "notice": SEAL_NOTICE,
    }
    flow["events"].append({"action": "imza", "actor": actor, "at": at})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, _conn(kernel), node.id, "imza", actor, f"digest={digest[:16]}")
    return _save(kernel, node, doc)


def verify_seal(kernel: DistraKernel, evrak_id: str) -> dict[str, Any]:
    """Check the seal against the document as it is stored now."""
    node, doc = _load_paper_doc(kernel, evrak_id)
    seal = (doc.get("flow") or {}).get("seal")
    if not seal:
        return {"sealed": False, "valid": False, "reason": "Belgede mühür yok."}
    digest = paper_content_digest(doc)
    expected = _seal_value(kernel, node.id, seal.get("digest", ""), seal.get("signer", ""), seal.get("signed_at", ""))
    if not hmac.compare_digest(expected, str(seal.get("value", ""))):
        return {"sealed": True, "valid": False, "reason": "Mühür değeri tutmuyor (mühür kaydı değiştirilmiş)."}
    if digest != seal.get("digest"):
        return {"sealed": True, "valid": False, "reason": "Belge imzadan sonra değiştirilmiş; mühür bozuk."}
    return {"sealed": True, "valid": True, "signer": seal.get("signer"), "signed_at": seal.get("signed_at"),
            "notice": SEAL_NOTICE}


# ----------------------------------------------------------------------------
# Archive
# ----------------------------------------------------------------------------
def archive(kernel: DistraKernel, evrak_id: str, *, actor: str, retention_years: int) -> dict[str, Any]:
    """Move a document to the archive state with a retention period (years)."""
    _require_write(kernel, actor, evrak_id)
    if not 1 <= int(retention_years) <= 200:
        raise PaperValidationError("Saklama süresi 1 ile 200 yıl arasında olmalıdır.")
    node, doc = _load_paper_doc(kernel, evrak_id)
    flow = _flow(doc)
    if flow.get("archive"):
        raise FlowError("Belge zaten arşivde.")
    now = datetime.now(UTC)
    until = now.replace(year=now.year + int(retention_years)).date().isoformat() if not (
        now.month == 2 and now.day == 29) else now.replace(day=28, year=now.year + int(retention_years)).date().isoformat()
    flow["archive"] = {"archived_at": now.isoformat(), "archived_by": actor, "retention_years": int(retention_years),
                       "retain_until": until}
    flow["events"].append({"action": "archive", "actor": actor, "at": now.isoformat()})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, _conn(kernel), node.id, "archive", actor, f"retain_until={until}")
    return _save(kernel, node, doc)


def search_archive(kernel: DistraKernel, query: str = "") -> list[dict[str, Any]]:
    """Archived documents whose number, subject or name matches `query`."""
    conn = _conn(kernel)
    rows = conn.execute("SELECT DISTINCT evrak_id FROM evrak_flow WHERE action = 'archive'").fetchall()
    out: list[dict[str, Any]] = []
    needle = query.strip().lower()
    for (evrak_id,) in rows:
        try:
            node, doc = _load_paper_doc(kernel, evrak_id)
        except Exception:  # noqa: BLE001 - deleted or not a paper doc any more
            continue
        flow = doc.get("flow") or {}
        hay = " ".join([node.name, _subject(doc), str(flow.get("number") or "")]).lower()
        if needle and needle not in hay:
            continue
        out.append({"evrak_id": node.id, "name": node.name, "number": flow.get("number"), "subject": _subject(doc),
                    "archive": flow.get("archive")})
    return out
