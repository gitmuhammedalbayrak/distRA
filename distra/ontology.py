"""distRA spatial ontology and strict containment rules.

Defines the non-recursive spatial hierarchy where no entity can ever contain
another entity of the same type, and every parent-child relationship is
explicitly typed.
"""

from __future__ import annotations

from enum import StrEnum


class NodeType(StrEnum):
    """All valid spatial and document node types in distRA."""

    ULKE = "ulke"
    ARAZI = "arazi"
    BEYLIK = "beylik"
    SARAY = "saray"
    BINA = "bina"
    KAT = "kat"
    ODA = "oda"
    MASA = "masa"
    DOLAP = "dolap"
    KLASOR = "klasor"
    DOSYA = "dosya"
    EVRAK = "evrak"


# Explicit allowed parent types for each node type.
# Self-nesting is impossible by construction because no type lists itself.
ALLOWED_PARENTS: dict[NodeType, tuple[NodeType, ...]] = {
    NodeType.ULKE: (),
    NodeType.ARAZI: (NodeType.ULKE,),
    NodeType.BEYLIK: (NodeType.ARAZI,),
    NodeType.SARAY: (NodeType.BEYLIK,),
    NodeType.BINA: (NodeType.BEYLIK,),
    NodeType.KAT: (NodeType.SARAY, NodeType.BINA),
    NodeType.ODA: (NodeType.KAT,),
    NodeType.MASA: (NodeType.ODA,),
    NodeType.DOLAP: (NodeType.ODA,),
    NodeType.KLASOR: (NodeType.DOLAP, NodeType.MASA),
    NodeType.DOSYA: (NodeType.MASA, NodeType.KLASOR, NodeType.DOLAP),
    NodeType.EVRAK: (NodeType.DOSYA, NodeType.MASA),
}

SELF_NESTING_MESSAGES: dict[NodeType, str] = {
    NodeType.ULKE: "Ülke içinde ülke olmaz.",
    NodeType.ARAZI: "Arazi içinde arazi olmaz.",
    NodeType.BEYLIK: "Beylik içinde beylik olmaz.",
    NodeType.SARAY: "Saray içinde saray olmaz.",
    NodeType.BINA: "Bina içine bina olmaz.",
    NodeType.KAT: "Kat içinde kat olmaz.",
    NodeType.ODA: "Oda içinde oda olmaz.",
    NodeType.MASA: "Masa içinde masa olmaz.",
    NodeType.DOLAP: "Dolap içinde dolap olmaz.",
    NodeType.KLASOR: "Klasör içinde klasör olmaz.",
    NodeType.DOSYA: "Dosya içinde dosya olmaz.",
    NodeType.EVRAK: "Evrak içinde evrak olmaz.",
}


def allowed_children(parent_type: NodeType | None) -> tuple[NodeType, ...]:
    """Return all node types permitted directly inside `parent_type`."""
    if parent_type is None:
        return (NodeType.ULKE,)
    return tuple(
        child_type
        for child_type, parents in ALLOWED_PARENTS.items()
        if parent_type in parents
    )


class Role(StrEnum):
    """Spatial sovereignty and permission roles in distRA."""

    EGEMEN = "egemen"          # Full sovereignty (beylik/arazi root)
    SAHIP = "sahip"            # Owner of a bina, kat, or oda
    ESYA_SAHIBI = "esya_sahibi"  # Owner of a masa or dolap inside a room
    ZIYARETCI = "ziyaretci"    # Read/participate visitor access


class OntologyError(ValueError):
    """Raised when an operation violates distRA spatial containment rules."""


# ----------------------------------------------------------------------
# Modern country-city governance vocabulary (#30)
# ----------------------------------------------------------------------
# Stored values never change (old registry.db files stay valid); these aliases are
# accepted on input (CLI, MCP, GUI, paths) and the labels are used for display.
NODE_TYPE_ALIASES: dict[str, NodeType] = {
    "bolge": NodeType.ARAZI,
    "sehir": NodeType.BEYLIK,
    "yonetim_merkezi": NodeType.SARAY,
    "yonetim-merkezi": NodeType.SARAY,
    "belge": NodeType.EVRAK,
}

ROLE_ALIASES: dict[str, Role] = {
    "admin": Role.EGEMEN,
    "yonetici": Role.SAHIP,
    "sorumlu": Role.ESYA_SAHIBI,
    "misafir": Role.ZIYARETCI,
}

MODERN_TYPE_LABELS: dict[NodeType, str] = {
    NodeType.ULKE: "Ülke",
    NodeType.ARAZI: "Bölge",
    NodeType.BEYLIK: "Şehir (Kök Yönetim)",
    NodeType.SARAY: "Yönetim Merkezi",
    NodeType.BINA: "Bina",
    NodeType.KAT: "Kat",
    NodeType.ODA: "Oda",
    NodeType.MASA: "Masa",
    NodeType.DOLAP: "Dolap",
    NodeType.KLASOR: "Klasör",
    NodeType.DOSYA: "Dosya",
    NodeType.EVRAK: "Belge",
}

MODERN_ROLE_LABELS: dict[Role, str] = {
    Role.EGEMEN: "Sistem Yöneticisi",
    Role.SAHIP: "Yönetici",
    Role.ESYA_SAHIBI: "Sorumlu",
    Role.ZIYARETCI: "Misafir",
}


def parse_node_type(value: str | NodeType) -> NodeType:
    """Accept a canonical node type (`beylik`) or its modern alias (`sehir`)."""
    if isinstance(value, NodeType):
        return value
    key = str(value).strip().lower()
    if key in NODE_TYPE_ALIASES:
        return NODE_TYPE_ALIASES[key]
    try:
        return NodeType(key)
    except ValueError as exc:
        raise OntologyError(f"Bilinmeyen öğe türü: {value!r}") from exc


def parse_role(value: str | Role) -> Role:
    """Accept a canonical role (`egemen`) or its modern alias (`admin`)."""
    if isinstance(value, Role):
        return value
    key = str(value).strip().lower()
    if key in ROLE_ALIASES:
        return ROLE_ALIASES[key]
    try:
        return Role(key)
    except ValueError as exc:
        raise OntologyError(f"Bilinmeyen rol: {value!r}") from exc


def node_type_choices() -> list[str]:
    return [t.value for t in NodeType] + list(NODE_TYPE_ALIASES)


def role_choices() -> list[str]:
    return [r.value for r in Role] + list(ROLE_ALIASES)


def validate_containment(child_type: NodeType, parent_type: NodeType | None) -> None:
    """Validate that `child_type` may reside directly inside `parent_type`."""
    if parent_type is None:
        if child_type != NodeType.ULKE:
            raise OntologyError(
                f"'{child_type.value}' köksüz olamaz; yalnızca 'ulke' en üst düzeydedir."
            )
        return

    if child_type == parent_type:
        msg = SELF_NESTING_MESSAGES.get(
            child_type, f"'{child_type.value}' kendi içinde barınamaz."
        )
        raise OntologyError(msg)

    allowed = ALLOWED_PARENTS[child_type]
    if parent_type not in allowed:
        allowed_names = ", ".join(t.value for t in allowed) or "yok"
        raise OntologyError(
            f"'{child_type.value}' doğrudan '{parent_type.value}' içine konulamaz. "
            f"İzin verilen üst katmanlar: {allowed_names}."
        )
