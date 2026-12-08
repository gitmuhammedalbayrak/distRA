"""Technology Village multi-land seeder, Sims-style room decor, and AI provider config."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from .furniture_catalog import FURNITURE_CATALOG, get_furniture_spec
from .kernel import DistraKernel
from .ontology import NodeType, Role

DECOR_CATALOG = {
    "bitki": {"label": "Saksı Bitkisi", "kind": "floor"},
    "lamba": {"label": "Ayaklı Lamba", "kind": "floor"},
    "kahve": {"label": "Kahve Makinesi", "kind": "floor"},
    "raf": {"label": "Kitap / Arşiv Rafı", "kind": "floor"},
    "tablo-manzara": {"label": "Duvar Tablosu: Doğa", "kind": "wall"},
    "tablo-teknoloji": {"label": "Duvar Tablosu: Tekno", "kind": "wall"},
    "tablo-arma": {"label": "Duvar Tablosu: distRA", "kind": "wall"},
}


def _ensure_child(kernel: DistraKernel, parent_id: str | None, name: str, node_type: NodeType, owner: str) -> Any:
    existing = kernel.get_child_by_name(parent_id, name, node_type)
    if existing is not None:
        return existing
    return kernel.create_node(node_type, name, owner=owner, parent_id=parent_id)


def ensure_tech_village(kernel: DistraKernel) -> dict[str, Any]:
    """Ensure multi-land Technology Village with sample buildings, cabinet-only room, and agents."""
    countries = kernel.list_children(None, NodeType.ULKE)
    if not countries:
        return {"created": False, "lands": []}
    ulke = countries[0]
    owner = ulke.owner

    lands_spec = [
        {
            "arazi": "ar-ge-koyu",
            "beylik": "tekno-koy",
            "bina": "ai-laboratuvari",
            "rooms": [
                {"name": "veri-odasi", "masa": "veri-masasi", "dolap": None, "agent": "ajan-veri", "evrak": "veri-ozeti.txt", "text": "1. Veri Kümesi: İTOSB Sensör Akışı\n2. Model: qwen2.5:3b yerel çıkarım aktif\n3. Günlük İşlenen Kayıt: 14.200 satır"},
                {"name": "robotik-odasi", "masa": "robotik-masasi", "dolap": None, "agent": "ajan-robotik", "evrak": "kol-kalibrasyon.txt", "text": "1. Eksen Hassasiyeti: ±0.04 mm\n2. Konveyör Hızı: 1.2 m/sn\n3. Durum: Aktif devriye"},
                {"name": "arsiv-kasasi", "masa": None, "dolap": "arsiv-dolabi", "agent": None, "evrak": None, "text": ""},
            ],
        },
        {
            "arazi": "uretim-vadisi",
            "beylik": "vadi-beyligi",
            "bina": "akilli-atolye",
            "rooms": [
                {"name": "prototip-odasi", "masa": "prototip-masasi", "dolap": "takim-dolabi", "agent": "ajan-prototip", "evrak": "prototip-plani.txt", "text": "1. Hedef: Fedora Kutular & Live ISO\n2. 3D Motor: Three.js FPS/TPS/WebXR\n3. Sonraki Adım: Donanım testi"},
            ],
        },
    ]

    created_lands = []
    for spec in lands_spec:
        arazi = _ensure_child(kernel, ulke.id, spec["arazi"], NodeType.ARAZI, owner)
        beylik = _ensure_child(kernel, arazi.id, spec["beylik"], NodeType.BEYLIK, owner)
        bina = _ensure_child(kernel, beylik.id, spec["bina"], NodeType.BINA, owner)
        kat = _ensure_child(kernel, bina.id, "kat-1", NodeType.KAT, owner)
        for rspec in spec["rooms"]:
            oda = _ensure_child(kernel, kat.id, rspec["name"], NodeType.ODA, owner)
            if rspec["masa"]:
                masa = _ensure_child(kernel, oda.id, rspec["masa"], NodeType.MASA, owner)
                if rspec["agent"]:
                    kernel.grant_access(oda.id, rspec["agent"], Role.SAHIP, by_actor=owner)
                    kernel.join_room(oda.id, actor=rspec["agent"], actor_kind="agent", masa_name=rspec["masa"])
                    if rspec["evrak"] and not kernel.get_child_by_name(masa.id, rspec["evrak"], NodeType.EVRAK):
                        kernel.write_evrak(masa.id, rspec["evrak"], rspec["text"], owner=rspec["agent"])
            if rspec["dolap"]:
                _ensure_child(kernel, oda.id, rspec["dolap"], NodeType.DOLAP, owner)
        created_lands.append(arazi.name)
    return {"created": True, "lands": created_lands}


def _decor_path(root: Path) -> Path:
    return root / "room_decor.json"


def load_decor(root: Path) -> dict[str, list[dict[str, Any]]]:
    p = _decor_path(root)
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}


def add_room_decor(
    root: Path,
    room_id: str,
    item_type: str,
    x: float = 0.0,
    y: float = 0.0,
    z: float = 0.0,
    *,
    material: str | None = None,
    rot_y: float = 0.0,
    support_id: str | None = None,
    model_id: str | None = None,
) -> list[dict[str, Any]]:
    chosen_model = model_id or item_type
    if chosen_model in FURNITURE_CATALOG:
        fspec = get_furniture_spec(chosen_model)
        label = fspec["label"]
        surface = fspec["surface"]
        default_mat = fspec["default_material"]
    elif item_type in DECOR_CATALOG:
        meta = DECOR_CATALOG[item_type]
        label = meta["label"]
        surface = meta["kind"]
        default_mat = "ceviz"
    else:
        raise ValueError(f"Bilinmeyen eşya tipi: {item_type}")

    data = load_decor(root)
    items = data.setdefault(room_id, [])
    items.append({
        "id": f"dec-{uuid.uuid4().hex[:8]}",
        "type": item_type,
        "model_id": chosen_model,
        "material": material or default_mat,
        "label": label,
        "kind": surface,
        "surface": surface,
        "support_id": support_id,
        "rot_y": round(float(rot_y) % 360.0, 2),
        "x": round(float(x), 3),
        "y": round(float(y), 3),
        "z": round(float(z), 3),
    })
    _decor_path(root).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return items


def _providers_path(root: Path) -> Path:
    return root / "ai_providers.json"


def load_ai_providers(root: Path, *, mask_keys: bool = True) -> dict[str, Any]:
    p = _providers_path(root)
    defaults = {
        "active_provider": "ollama",
        "ollama": {"url": "http://127.0.0.1:11434", "model": "qwen2.5:3b"},
        "openai": {"api_key": "", "model": "gpt-4o-mini"},
        "gemini": {"api_key": "", "model": "gemini-2.5-flash"},
    }
    if p.exists():
        try:
            saved = json.loads(p.read_text(encoding="utf-8"))
            for k in ("active_provider", "ollama", "openai", "gemini"):
                if k in saved:
                    if isinstance(defaults[k], dict) and isinstance(saved[k], dict):
                        defaults[k].update(saved[k])
                    else:
                        defaults[k] = saved[k]
        except Exception:
            pass
    if mask_keys:
        out = json.loads(json.dumps(defaults))
        for prov in ("openai", "gemini"):
            key = out[prov].get("api_key", "")
            out[prov]["configured"] = bool(key)
            out[prov]["api_key"] = (key[:4] + "..." + key[-4:]) if len(key) > 8 else ("****" if key else "")
        return out
    return defaults


def save_ai_providers(root: Path, payload: dict[str, Any]) -> dict[str, Any]:
    current = load_ai_providers(root, mask_keys=False)
    if payload.get("active_provider") in ("ollama", "openai", "gemini"):
        current["active_provider"] = payload["active_provider"]
    for prov in ("ollama", "openai", "gemini"):
        if prov in payload and isinstance(payload[prov], dict):
            for k, v in payload[prov].items():
                if k == "api_key" and isinstance(v, str) and ("..." in v or v == "****"):
                    continue
                current[prov][k] = v
    _providers_path(root).write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    return load_ai_providers(root, mask_keys=True)


def collect_recent_agent_outputs(kernel: DistraKernel, limit: int = 12) -> list[dict[str, Any]]:
    """Collect latest Evrak documents written by AI agents across all rooms/desks."""
    results: list[dict[str, Any]] = []
    stack = list(kernel.list_children(None))
    while stack:
        node = stack.pop()
        if node.node_type == NodeType.EVRAK:
            owner = node.owner or ""
            if owner.startswith("ajan-") or owner == "ollama-ajan":
                try:
                    content = kernel.read_evrak(node.id)
                    path = kernel.format_path(node.id)
                    results.append({
                        "id": node.id,
                        "name": node.name,
                        "owner": owner,
                        "path": path,
                        "updated_at": node.created_at,
                        "preview": content[:260].strip(),
                        "content": content,
                    })
                except Exception:
                    pass
        else:
            stack.extend(kernel.list_children(node.id))
    results.sort(key=lambda r: r.get("updated_at", ""), reverse=True)
    return results[:limit]
