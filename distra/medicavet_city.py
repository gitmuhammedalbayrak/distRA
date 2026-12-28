"""Kent A Medicavet single-floor building, 4-person workflow, hourly mail dispatch, and palace assistant mail watch.

Spatial layout inside Kent A (e.g. turkiye/marmara/istanbul or first local city):
  saray/kat-1/<ana-oda>/posta-kutusu          (Palace mailbox where sealed envelopes arrive)
  medicavet/kat-1/
    mudur-odasi/mudur-masasi                  (staff: mudur)
    hol/posta-kutusu                          (Shared hall + outgoing mailbox)
    dis-ticaret-odasi/dis-ticaret-masasi      (staff: dis-ticaretci)
    kalite-guvence-odasi/kalite-guvence-masasi (staff: kalite-guvenceci)
    arsiv-odasi/arsiv-masasi                  (staff: arsivci)
    arsiv-odasi/arsiv-dolabi/<klasor>/<dosya> (SOP, talimat, prosedür, ihracat evrakları)
"""

from __future__ import annotations

import base64
import io
import json
import logging
import re
import threading
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .furnishing import join_room
from .kernel import DistraKernel
from .ollama_agent import DEFAULT_GEMINI_MODEL, OllamaError, generate_with_provider
from .ontology import NodeType, Role
from .paper import (
    create_envelope,
    create_letter,
    deliver_correspondence,
    enclose_in_envelope,
    read_paper_for_actor,
    seal_envelope,
)
from .records import Node, read_text, write_json
from .resmi.model import tr_lower
from .village import load_ai_providers

LOGGER = logging.getLogger("distra.medicavet_city")

MAIL_WATCH_FILE = "medicavet_mail_watch.json"
DEFAULT_INTERVAL_SECONDS = 3600
MEDICAVET_BUILDING_NAME = "medicavet"
MEDICAVET_FLOOR_NAME = "kat-1"
PALACE_MAILBOX_NAME = "posta-kutusu"
HALL_MAILBOX_NAME = "posta-kutusu"


@dataclass(frozen=True, slots=True)
class CityStaffRole:
    actor: str
    title: str
    oda_name: str
    masa_name: str
    evrak_prefix: str
    task_prompt: str


CITY_ROLES: tuple[CityStaffRole, ...] = (
    CityStaffRole(
        actor="arsivci",
        title="Arşiv Görevlisi",
        oda_name="arsiv-odasi",
        masa_name="arsiv-masasi",
        evrak_prefix="arsiv-belge-ozeti",
        task_prompt=(
            "Arşiv dolabındaki belgeleri tara ve yalnızca gerçek dosya adlarına/tarihlerine dayanarak yapılandırılmış özet çıkar:\n"
            "1) Güncel & Yeni Eklenen Belgeler (varsa SharePoint/M365 senkronundan gelenler dahil)\n"
            "2) Kalite Güvence İçin Öncelikli Dosyalar\n"
            "3) Dış Ticaret & Ruhsatlandırma İçin Öncelikli Dosyalar\n"
            "4) Eksik, Süresi Yaklaşan veya Gözden Geçirilmesi Gereken Evraklar\n"
            "Belgede olmayan bilgiyi ekleme; yoksa 'Arşivde bu başlıkta güncel kayıt yok' yaz."
        ),
    ),
    CityStaffRole(
        actor="dis-ticaretci",
        title="Dış Ticaret Uzmanı",
        oda_name="dis-ticaret-odasi",
        masa_name="dis-ticaret-masasi",
        evrak_prefix="dis-ticaret-raporu",
        task_prompt=(
            "Arşivdeki dış ticaret/ithalat/ihracat/ruhsat belgeleri ile arşivci özetini incele ve şu 3 başlıkta somut rapor yaz:\n"
            "1) Aktif İhracat, İthalat ve Ruhsat Dosyaları (belge adıyla)\n"
            "2) Hedef Pazarlar, Müşteri/Distribütör ve Sevkiyat Bulguları\n"
            "3) Gümrük/Belge Eksikleri ve Öncelikli Aksiyonlar\n"
            "Yalnızca belgelerdeki verilere dayan; hayali rakam veya ülke ekleme."
        ),
    ),
    CityStaffRole(
        actor="kalite-guvenceci",
        title="Kalite Güvence Uzmanı",
        oda_name="kalite-guvence-odasi",
        masa_name="kalite-guvence-masasi",
        evrak_prefix="kalite-guvence-raporu",
        task_prompt=(
            "Arşivdeki SOP, prosedür, talimat, sapma/DÖF ve kalite kayıtlarını incele; şu 3 başlıkta rapor yaz:\n"
            "1) İncelenen Kalite Belgeleri ve Güncellik Durumu\n"
            "2) Kritik GMP / Kalite Riskleri ve Kontrol Noktaları (kural ile fiili kaydı birbirinden ayır)\n"
            "3) Somut Revizyon ve Denetim Aksiyonları\n"
            "Belgede gerçek ölçüm/parti kaydı yoksa 'fiili ölçüm kaydı arşivde yok' diye açıkça belirt."
        ),
    ),
    CityStaffRole(
        actor="mudur",
        title="Medicavet Müdürü",
        oda_name="mudur-odasi",
        masa_name="mudur-masasi",
        evrak_prefix="saatlik-mudur-raporu",
        task_prompt=(
            "Arşivci, dış ticaretçi ve kalite güvenceciden gelen raporları önceki saatlik raporla karşılaştırarak saray sahibine net, tekrar etmeyen bir yönetici mektubu yaz:\n"
            "1) Önceki Saate Göre Değişiklikler (yeni belge/bulgu yoksa 'Değişiklik yok' de, eski cümleleri tekrarlama)\n"
            "2) Öne Çıkan Gerçek Bulgular (belge ve rakam referansıyla)\n"
            "3) Riskler ve Darboğazlar\n"
            "4) Karar Gerektiren Konular ve Sonraki Adımlar"
        ),
    ),
)

CITY_ROOMS: tuple[str, ...] = (
    "mudur-odasi",
    "hol",
    "dis-ticaret-odasi",
    "kalite-guvence-odasi",
    "arsiv-odasi",
)

SEED_ARCHIVE_DOCS: tuple[tuple[str, str, str, str], ...] = (
    (
        "kalite-evraklari",
        "sopler",
        "SOP-001-gmp-genel.txt",
        "SOP-001: GMP Genel Kurallar ve Temiz Oda Disiplini\n"
        "1. Üretim ve dolum alanlarında pozitif basınç ve sıcaklık kayıtları saatlik kontrol edilir.\n"
        "2. Giriş-çıkışlarda gowning ve hijyen talimatlarına eksiksiz uyulur.\n"
        "3. Sapmalar 24 saat içinde Kalite Güvence birimine bildirilir.",
    ),
    (
        "kalite-evraklari",
        "talimatlar",
        "TL-001-dokuman-kontrol.txt",
        "TL-001: Doküman Kontrol ve Revizyon Talimatı\n"
        "1. Tüm SOP, prosedür ve talimatlar arşiv dolabında güncel sürüm numarasıyla saklanır.\n"
        "2. Arşiv görevlisi talep edilen belgeleri ilgili uzman masasına iletir.\n"
        "3. Revizyon tarihleri yıllık olarak gözden geçirilir.",
    ),
    (
        "kalite-evraklari",
        "prosedurler",
        "PR-001-parti-serbest-birakma.txt",
        "PR-001: Parti Serbest Bırakma Prosedürü\n"
        "1. Her parti için kalite kontrol analizleri ve arşiv kayıtları doğrulanır.\n"
        "2. Eksik dokümanı olan parti ihracata veya satışa sevk edilmez.\n"
        "3. Son değerlendirme müdür raporuna eklenir.",
    ),
    (
        "dis-ticaret-evraklari",
        "pazarlar",
        "ihracat-hedefleri.txt",
        "Medicavet Dış Ticaret Hedef Pazarlar Özeti\n"
        "1. Öncelikli bölgeler: Orta Asya, Kafkaslar, Balkanlar ve Orta Doğu.\n"
        "2. Gerekli belgeler: GMP sertifikası, ruhsat dosyası, analiz sertifikası ve proforma fatura.\n"
        "3. Haftalık hedef: Yeni distribütör aday listesi ve teklif takibi.",
    ),
)


def _now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def _hour_stamp() -> str:
    return datetime.now(UTC).strftime("%Y%m%d-%H%M")


def _clean_path(kernel: DistraKernel, node_id: str) -> str:
    return kernel.format_path(node_id)


def _ensure_palace_and_city(kernel: DistraKernel, *, owner: str | None = None) -> tuple[Node, Node, Node, Node]:
    """Ensure the city (Kent A), palace (`saray`), main palace room, and palace mailbox exist."""
    ulke = kernel.home_country()
    if ulke is None:
        world = kernel.bootstrap_world(egemen=owner or "alice")
        beylik = world["beylik"]
        saray = world["saray"]
        saray_oda = world["oda"]
        palace_owner = owner or beylik.owner
    else:
        palace_owner = owner or ulke.owner
        arazis = kernel.list_children(ulke.id, NodeType.ARAZI)
        arazi = arazis[0] if arazis else kernel.ensure_node(NodeType.ARAZI, "marmara", owner=palace_owner, parent_id=ulke.id)
        beyliks = kernel.list_children(arazi.id, NodeType.BEYLIK)
        beylik = beyliks[0] if beyliks else kernel.ensure_node(NodeType.BEYLIK, "istanbul", owner=palace_owner, parent_id=arazi.id)
        palace_owner = owner or beylik.owner
        sarays = kernel.list_children(beylik.id, NodeType.SARAY)
        saray = sarays[0] if sarays else kernel.ensure_node(NodeType.SARAY, "saray", owner=palace_owner, parent_id=beylik.id)
        kats = kernel.list_children(saray.id, NodeType.KAT)
        saray_kat = kats[0] if kats else kernel.ensure_node(NodeType.KAT, "kat-1", owner=palace_owner, parent_id=saray.id)
        odas = kernel.list_children(saray_kat.id, NodeType.ODA)
        saray_oda = odas[0] if odas else kernel.ensure_node(NodeType.ODA, "ana-oda", owner=palace_owner, parent_id=saray_kat.id)

    palace_mailbox = kernel.ensure_node(NodeType.MASA, PALACE_MAILBOX_NAME, owner=palace_owner, parent_id=saray_oda.id)
    return beylik, saray, saray_oda, palace_mailbox


def setup_medicavet_city(
    kernel: DistraKernel,
    *,
    owner: str | None = None,
    model: str = DEFAULT_GEMINI_MODEL,
) -> dict[str, Any]:
    """Build Kent A's single-floor Medicavet building, palace mailbox, 5 rooms, archive docs, and 4 staff."""
    beylik, saray, saray_oda, palace_mailbox = _ensure_palace_and_city(kernel, owner=owner)
    city_owner = owner or beylik.owner

    bina = kernel.ensure_node(NodeType.BINA, MEDICAVET_BUILDING_NAME, owner=city_owner, parent_id=beylik.id)
    kat = kernel.ensure_node(NodeType.KAT, MEDICAVET_FLOOR_NAME, owner=city_owner, parent_id=bina.id)

    rooms: dict[str, Node] = {}
    room_paths: dict[str, str] = {}
    for room_name in CITY_ROOMS:
        oda = kernel.ensure_node(NodeType.ODA, room_name, owner=city_owner, parent_id=kat.id)
        rooms[room_name] = oda
        room_paths[room_name] = _clean_path(kernel, oda.id)

    # Hall outgoing mailbox
    hall_mailbox = kernel.ensure_node(NodeType.MASA, HALL_MAILBOX_NAME, owner=city_owner, parent_id=rooms["hol"].id)

    # Archive cabinet and sample SOP / instruction / procedure documents
    arsiv_dolabi = kernel.ensure_node(NodeType.DOLAP, "arsiv-dolabi", owner=city_owner, parent_id=rooms["arsiv-odasi"].id)
    seeded_docs: list[str] = []
    for klasor_name, dosya_name, evrak_name, content in SEED_ARCHIVE_DOCS:
        klasor = kernel.ensure_node(NodeType.KLASOR, klasor_name, owner=city_owner, parent_id=arsiv_dolabi.id)
        dosya = kernel.ensure_node(NodeType.DOSYA, dosya_name, owner=city_owner, parent_id=klasor.id)
        existing = kernel.get_child_by_name(dosya.id, evrak_name, NodeType.EVRAK)
        if existing is None:
            existing = kernel.write_evrak(dosya.id, evrak_name, content, owner=city_owner)
        seeded_docs.append(_clean_path(kernel, existing.id))

    # Assign 4 staff members to their rooms & desks
    staff_info: list[dict[str, Any]] = []
    for role in CITY_ROLES:
        oda = rooms[role.oda_name]
        kernel.grant_access(oda.id, role.actor, Role.SAHIP, by_actor=city_owner)
        join_room(kernel, oda.id, actor=role.actor, actor_kind="agent", masa_name=role.masa_name, by=city_owner)
        # Ensure manager can deliver to hall mailbox and palace mailbox
        if role.actor == "mudur":
            kernel.grant_access(hall_mailbox.id, role.actor, Role.SAHIP, by_actor=city_owner)
            kernel.grant_access(palace_mailbox.id, role.actor, Role.SAHIP, by_actor=city_owner)
        staff = kernel.save_staff_agent(
            name=role.actor,
            title=role.title,
            model=model,
            ollama_url="http://127.0.0.1:11434",
            task_prompt=role.task_prompt,
            oda_path=_clean_path(kernel, oda.id),
            masa_name=role.masa_name,
            by_actor=city_owner,
        )
        staff_info.append(staff.to_dict())

    # Ensure mail watch state file exists with auto-watch ON by default
    mail_watch = get_mail_watch_status(kernel.root_dir)
    if not _mail_watch_path(kernel.root_dir).exists():
        save_mail_watch_state(kernel.root_dir, mail_watch)

    return {
        "city": beylik.name,
        "owner": city_owner,
        "saray_path": _clean_path(kernel, saray.id),
        "saray_oda_path": _clean_path(kernel, saray_oda.id),
        "palace_mailbox_id": palace_mailbox.id,
        "palace_mailbox_path": _clean_path(kernel, palace_mailbox.id),
        "building_path": _clean_path(kernel, bina.id),
        "floor": MEDICAVET_FLOOR_NAME,
        "hall_mailbox_id": hall_mailbox.id,
        "hall_mailbox_path": _clean_path(kernel, hall_mailbox.id),
        "rooms": room_paths,
        "archive_cabinet_id": arsiv_dolabi.id,
        "archive_docs": seeded_docs,
        "staff": staff_info,
        "mail_watch": mail_watch,
    }


def _collect_archive_texts(kernel: DistraKernel, cabinet_id: str, *, max_docs: int = 30) -> list[dict[str, str]]:
    docs: list[dict[str, str]] = []
    stack = list(kernel.list_children(cabinet_id))
    while stack and len(docs) < max_docs:
        node = stack.pop()
        if node.node_type == NodeType.EVRAK:
            try:
                content = kernel.read_evrak(node.id)
                docs.append({
                    "id": node.id,
                    "name": node.name,
                    "path": _clean_path(kernel, node.id),
                    "content": content,
                })
            except Exception:
                pass
        else:
            stack.extend(kernel.list_children(node.id))
    docs.sort(key=lambda d: d["name"])
    return docs


# --------------------------------------------------------------------------- Real document import (SharePoint / Drive / Email exports)

SUPPORTED_TEXT_EXTS = frozenset({".txt", ".md", ".csv", ".tsv", ".json"})
SUPPORTED_OFFICE_EXTS = frozenset({".docx", ".xlsx"})
MAX_IMPORT_BYTES = 8 * 1024 * 1024
MAX_EXTRACTED_CHARS = 40_000


def _slug_name(raw: str, *, fallback: str = "belge") -> str:
    cleaned = re.sub(r"[^\w.\- ]+", "-", (raw or "").strip(), flags=re.UNICODE)
    cleaned = re.sub(r"\s+", "-", cleaned).strip("-.")
    return cleaned or fallback


def _extract_docx_text(raw_bytes: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        xml_data = zf.read("word/document.xml")
    root = ET.fromstring(xml_data)
    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    paragraphs: list[str] = []
    for para in root.iter(f"{ns}p"):
        texts = [node.text for node in para.iter(f"{ns}t") if node.text]
        line = "".join(texts).strip()
        if line:
            paragraphs.append(line)
    return "\n".join(paragraphs)[:MAX_EXTRACTED_CHARS]


def _extract_xlsx_text(raw_bytes: bytes, *, max_rows_per_sheet: int = 120) -> str:
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            ns_s = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
            for si in sroot.iter(f"{ns_s}si"):
                shared.append("".join(t.text or "" for t in si.iter(f"{ns_s}t")))
        sheet_names = sorted(
            n for n in zf.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)
        )[:4]
        ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
        out_lines: list[str] = []
        for sname in sheet_names:
            out_lines.append(f"[{sname.rsplit('/', 1)[-1]}]")
            root = ET.fromstring(zf.read(sname))
            for row_idx, row in enumerate(root.iter(f"{ns}row")):
                if row_idx >= max_rows_per_sheet:
                    break
                cells: list[str] = []
                for c in row.findall(f"{ns}c"):
                    val_el = c.find(f"{ns}v")
                    if val_el is None or val_el.text is None:
                        continue
                    raw_val = val_el.text
                    if c.attrib.get("t") == "s" and raw_val.isdigit():
                        idx = int(raw_val)
                        cells.append(shared[idx] if idx < len(shared) else raw_val)
                    else:
                        cells.append(raw_val)
                if cells:
                    out_lines.append(" | ".join(cells))
        return "\n".join(out_lines)[:MAX_EXTRACTED_CHARS]


def extract_document_text(name: str, raw_bytes: bytes) -> str:
    """Extract plain text from .txt/.md/.csv/.tsv/.json/.docx/.xlsx using pure stdlib."""
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        raise ValueError(f"Dosya boyutu çok büyük (en fazla {MAX_IMPORT_BYTES // (1024 * 1024)} MB).")
    ext = Path(name).suffix.lower()
    if ext in SUPPORTED_TEXT_EXTS or not ext:
        return raw_bytes.decode("utf-8", errors="replace").strip()[:MAX_EXTRACTED_CHARS]
    if ext == ".docx":
        return _extract_docx_text(raw_bytes).strip()
    if ext == ".xlsx":
        return _extract_xlsx_text(raw_bytes).strip()
    raise ValueError(f"Desteklenmeyen dosya türü: {ext}. Desteklenenler: .txt, .md, .csv, .tsv, .json, .docx, .xlsx")


def classify_archive_folder(name: str) -> tuple[str, str]:
    """Choose archive (folder, subfolder) from document filename."""
    low = tr_lower(name)
    if any(k in low for k in ("sop", "gmp")):
        return "kalite-evraklari", "sopler"
    if any(k in low for k in ("talimat", "tl-")):
        return "kalite-evraklari", "talimatlar"
    if any(k in low for k in ("prosedur", "prosedür", "kalite", "kg", "kkl", "pr-")):
        return "kalite-evraklari", "prosedurler"
    if any(k in low for k in ("ihracat", "ithalat", "export", "ticaret", "pazar", "tesvik", "teşvik", "satis", "satış")):
        return "dis-ticaret-evraklari", "pazarlar"
    if any(k in low for k in ("uretim", "üretim", "urun", "ürün", "depo", "parti")):
        return "uretim-ve-urunler", "genel"
    if any(k in low for k in ("kpi", "rapor", "not", "yonetim", "yönetim", "gorev", "görev")):
        return "yonetim-ve-kpi", "raporlar"
    return "genel-belgeler", "gelen"


def import_archive_document(
    kernel: DistraKernel,
    *,
    name: str,
    content: str = "",
    data_base64: str = "",
    folder: str | None = None,
    subfolder: str | None = None,
    owner: str | None = None,
) -> dict[str, Any]:
    """Import a real document into Kent A Medicavet's archive cabinet."""
    city = setup_medicavet_city(kernel, owner=owner)
    doc_owner = owner or city["owner"]
    clean_name = _slug_name(name)
    if data_base64:
        raw_bytes = base64.b64decode(data_base64)
        text = extract_document_text(clean_name, raw_bytes)
    else:
        text = (content or "").strip()[:MAX_EXTRACTED_CHARS]
    if not text:
        raise ValueError(f"'{clean_name}' dosyasından okunabilir metin çıkarılamadı.")

    auto_folder, auto_sub = classify_archive_folder(clean_name)
    klasor_name = _slug_name(folder or auto_folder, fallback="genel-belgeler")
    dosya_name = _slug_name(subfolder or auto_sub, fallback="gelen")
    evrak_name = clean_name if clean_name.endswith(".txt") else f"{Path(clean_name).stem}.txt"

    klasor = kernel.ensure_node(NodeType.KLASOR, klasor_name, owner=doc_owner, parent_id=city["archive_cabinet_id"])
    dosya = kernel.ensure_node(NodeType.DOSYA, dosya_name, owner=doc_owner, parent_id=klasor.id)
    evrak = kernel.write_evrak(dosya.id, evrak_name, text, owner=doc_owner)
    return {
        "id": evrak.id,
        "name": evrak.name,
        "folder": klasor_name,
        "subfolder": dosya_name,
        "path": _clean_path(kernel, evrak.id),
        "chars": len(text),
    }


def import_archive_directory(
    kernel: DistraKernel,
    source_dir: Path | str,
    *,
    owner: str | None = None,
) -> dict[str, Any]:
    """Bulk-import supported real documents from a local directory into the archive cabinet."""
    root_path = Path(source_dir)
    if not root_path.is_dir():
        raise ValueError(f"Dizin bulunamadı: {root_path}")
    allowed = SUPPORTED_TEXT_EXTS | SUPPORTED_OFFICE_EXTS
    imported: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for file_path in sorted(root_path.rglob("*")):
        if not file_path.is_file() or file_path.suffix.lower() not in allowed:
            continue
        try:
            text = extract_document_text(file_path.name, file_path.read_bytes())
            if not text:
                skipped.append({"file": file_path.name, "reason": "empty"})
                continue
            imported.append(import_archive_document(kernel, name=file_path.name, content=text, owner=owner))
        except Exception as exc:
            skipped.append({"file": file_path.name, "reason": str(exc)})
    return {"imported_count": len(imported), "imported": imported, "skipped": skipped}


def _select_docs_for_role(docs: list[dict[str, str]], actor: str, *, limit_chars: int = 4500) -> str:
    if not docs:
        return "Arşivde belge bulunamadı."

    def score(doc: dict[str, str]) -> int:
        key = tr_lower(doc["name"] + " " + doc["path"])
        if actor == "dis-ticaretci":
            return 2 if any(w in key for w in ("ihracat", "ticaret", "pazar", "tesvik", "teşvik", "satis", "satış", "urun", "ürün", "kpi")) else 1
        if actor == "kalite-guvenceci":
            return 2 if any(w in key for w in ("sop", "gmp", "talimat", "prosedur", "prosedür", "kalite", "uretim", "üretim", "tl-", "pr-")) else 1
        return 1

    ordered = sorted(docs, key=lambda d: (-score(d), d["name"]))
    parts: list[str] = []
    used = 0
    for d in ordered:
        chunk = f"Belge: {d['name']} ({d['path']})\n{d['content'][:1500]}"
        if used + len(chunk) > limit_chars and parts:
            break
        parts.append(chunk)
        used += len(chunk)
    return "\n\n".join(parts)


def _resolve_provider_config(
    kernel: DistraKernel,
    *,
    provider: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
) -> dict[str, str]:
    cfg = load_ai_providers(kernel.root_dir, mask_keys=False)
    active = (provider or cfg.get("active_provider") or "gemini").strip().lower()
    if active == "ollama" and not provider and cfg.get("gemini", {}).get("api_key"):
        active = "gemini"
    info = cfg.get(active, {}) if isinstance(cfg.get(active), dict) else {}
    resolved_model = model or info.get("model") or (
        DEFAULT_GEMINI_MODEL if active == "gemini" else ("gpt-4o-mini" if active == "openai" else "qwen2.5:3b")
    )
    resolved_key = api_key if api_key is not None else info.get("api_key", "")
    return {
        "provider": active,
        "model": resolved_model,
        "api_key": resolved_key,
        "ollama_url": info.get("url", "http://127.0.0.1:11434"),
    }


def _latest_evrak_content(kernel: DistraKernel, parent_id: str, prefix: str) -> str:
    """Return the most recent evrak text on a desk matching prefix, or empty string."""
    matches = [
        n for n in kernel.list_children(parent_id, NodeType.EVRAK)
        if n.name.startswith(prefix)
    ]
    if not matches:
        return ""
    matches.sort(key=lambda n: (n.updated_at or n.created_at or "", n.name), reverse=True)
    try:
        return kernel.read_evrak(matches[0].id)
    except Exception:
        return ""


def _generate_role_text(
    *,
    role: CityStaffRole,
    prompt: str,
    provider_cfg: dict[str, str],
) -> str:
    sys_prompt = (
        f"Sen Kent A'daki Medicavet binasında çalışan '{role.title}' ({role.actor}) görevlisisin. "
        "Kısa, net, kanıta dayalı kurumsal Türkçe kullan. "
        "Yalnızca verilen belge içeriklerine ve uzman raporlarına dayan; belgede geçmeyen sayı, ölçüm, parti no veya durum uydurma. "
        "Prosedür/SOP kuralını gerçekleşmiş saha ölçümü gibi sunma."
    )
    return generate_with_provider(
        provider=provider_cfg["provider"],
        model=provider_cfg["model"],
        prompt=prompt,
        system_prompt=sys_prompt,
        api_key=provider_cfg["api_key"],
        ollama_url=provider_cfg["ollama_url"],
    )


def run_medicavet_hourly_cycle(
    kernel: DistraKernel,
    *,
    owner: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
) -> dict[str, Any]:
    """Execute one full hourly cycle: optional M365 sync -> archive -> foreign trade -> QA -> manager -> letter -> sealed envelope -> mailboxes -> assistant."""
    city = setup_medicavet_city(kernel, owner=owner, model=model or DEFAULT_GEMINI_MODEL)
    m365_result: dict[str, Any] = {"configured": False, "imported_count": 0}
    try:
        from .m365_sync import load_m365_config, sync_m365_to_medicavet_archive

        if load_m365_config().configured:
            m365_result = sync_m365_to_medicavet_archive(kernel, owner=owner)
    except Exception as exc:
        LOGGER.warning("M365 sync before hourly cycle failed: %s", exc)
        m365_result = {"ok": False, "configured": True, "error": str(exc), "imported_count": 0}
    provider_cfg = _resolve_provider_config(kernel, provider=provider, model=model, api_key=api_key)
    stamp = _hour_stamp()
    archive_docs = _collect_archive_texts(kernel, city["archive_cabinet_id"])
    archive_summary = _select_docs_for_role(archive_docs, "arsivci")

    reports: dict[str, dict[str, Any]] = {}
    for role in CITY_ROLES:
        oda_node = kernel.resolve_path(city["rooms"][role.oda_name])
        masa_node = kernel.get_child_by_name(oda_node.id, role.masa_name, NodeType.MASA)
        assert masa_node is not None

        if role.actor == "arsivci":
            sync_note = (
                f"M365/SharePoint Senkron Özeti: yapılandırıldı={bool(m365_result.get('configured'))}, "
                f"içe aktarılan={m365_result.get('imported_count', 0)}"
            )
            prompt = f"{sync_note}\n\nArşiv Dolabı Belgeleri:\n{archive_summary}\n\nGörev: {role.task_prompt}"
        elif role.actor == "dis-ticaretci":
            role_docs = _select_docs_for_role(archive_docs, "dis-ticaretci")
            prompt = (
                f"İlgili Arşiv Belgeleri:\n{role_docs}\n\n"
                f"Arşivciden Gelen Özet:\n{reports['arsivci']['content'][:1500]}\n\n"
                f"Görev: {role.task_prompt}"
            )
        elif role.actor == "kalite-guvenceci":
            role_docs = _select_docs_for_role(archive_docs, "kalite-guvenceci")
            prompt = (
                f"Arşivdeki Evraklar:\n{role_docs}\n\n"
                f"Arşivciden Gelen Özet:\n{reports['arsivci']['content'][:1500]}\n\n"
                f"Görev: {role.task_prompt}"
            )
        else:  # mudur
            prev_mudur = _latest_evrak_content(kernel, masa_node.id, role.evrak_prefix)
            prev_block = f"Önceki Saatlik Müdür Raporu (tekrarlama, yalnızca farkları vurgula):\n{prev_mudur[:1200]}\n\n" if prev_mudur else ""
            prompt = (
                f"{prev_block}"
                f"Arşivci Raporu:\n{reports['arsivci']['content'][:1500]}\n\n"
                f"Dış Ticaretçi Raporu:\n{reports['dis-ticaretci']['content'][:1800]}\n\n"
                f"Kalite Güvenceci Raporu:\n{reports['kalite-guvenceci']['content'][:1800]}\n\n"
                f"Görev: {role.task_prompt}"
            )

        content = _generate_role_text(role=role, prompt=prompt, provider_cfg=provider_cfg)
        doc_name = f"{role.evrak_prefix}-{stamp}.txt"
        evrak = kernel.write_evrak(masa_node.id, doc_name, content, owner=role.actor)
        kernel.post_room_message(
            oda_node.id,
            actor=role.actor,
            actor_kind="agent",
            kind="done",
            content=f"{doc_name} hazırlandı.",
        )
        reports[role.actor] = {
            "actor": role.actor,
            "title": role.title,
            "evrak_id": evrak.id,
            "evrak_name": evrak.name,
            "evrak_path": _clean_path(kernel, evrak.id),
            "content": content,
        }

    # Manager writes a formal Letter, places it into an Envelope, seals it,
    # drops a copy in Medicavet hall mailbox, and delivers it to Palace mailbox.
    mudur_oda = kernel.resolve_path(city["rooms"]["mudur-odasi"])
    mudur_masa = kernel.get_child_by_name(mudur_oda.id, "mudur-masasi", NodeType.MASA)
    assert mudur_masa is not None

    recipient = city["owner"]
    subject = f"Medicavet Saatlik Raporu ({stamp})"
    letter_node, _ = create_letter(
        kernel,
        mudur_masa.id,
        f"saatlik-rapor-mektubu-{stamp}.paper",
        owner="mudur",
        salutation=f"Sayın {recipient},",
        body=reports["mudur"]["content"],
        signature="Medicavet Müdürü",
        title=subject,
    )
    envelope_node, _ = create_envelope(
        kernel,
        mudur_masa.id,
        f"medicavet-zarf-{stamp}.paper",
        owner="mudur",
        sender="mudur",
        recipient=recipient,
        subject=subject,
    )
    enclose_in_envelope(kernel, envelope_node.id, letter_node.id, actor="mudur")
    seal_envelope(kernel, envelope_node.id, actor="mudur")

    hall_env, _ = deliver_correspondence(
        kernel,
        envelope_node.id,
        city["hall_mailbox_id"],
        actor="mudur",
        recipient=recipient,
    )
    palace_env, _ = deliver_correspondence(
        kernel,
        envelope_node.id,
        city["palace_mailbox_id"],
        actor="mudur",
        recipient=recipient,
    )
    kernel.post_room_message(
        mudur_oda.id,
        actor="mudur",
        actor_kind="agent",
        kind="done",
        content=f"Saatlik rapor zarfa konulup mühürlendi ve sarayın posta kutusuna gönderildi ({palace_env.name}).",
    )

    assistant_pickup: dict[str, Any] = {"auto_enabled": is_mail_watch_enabled(kernel.root_dir), "collected": []}
    if assistant_pickup["auto_enabled"]:
        collected = collect_saray_mail(kernel, actor="Asistan Ajan")
        assistant_pickup["collected"] = collected["newly_collected"]

    # Record cycle timestamp
    state = get_mail_watch_status(kernel.root_dir)
    state["last_cycle_at"] = _now_iso()
    state["last_envelope_id"] = palace_env.id
    state["last_envelope_name"] = palace_env.name
    save_mail_watch_state(kernel.root_dir, state)

    return {
        "ok": True,
        "stamp": stamp,
        "provider": provider_cfg["provider"],
        "model": provider_cfg["model"],
        "reports": reports,
        "letter_id": letter_node.id,
        "source_envelope_id": envelope_node.id,
        "hall_envelope_id": hall_env.id,
        "palace_envelope_id": palace_env.id,
        "palace_envelope_name": palace_env.name,
        "palace_mailbox_path": city["palace_mailbox_path"],
        "assistant_pickup": assistant_pickup,
        "m365_sync": m365_result,
    }


# --------------------------------------------------------------------------- Palace assistant mail watch

def _mail_watch_path(root: Path) -> Path:
    return root / MAIL_WATCH_FILE


def get_mail_watch_status(root: Path) -> dict[str, Any]:
    defaults: dict[str, Any] = {
        "auto_enabled": True,
        "collected_ids": [],
        "last_checked_at": None,
        "last_collected_at": None,
        "last_cycle_at": None,
        "last_envelope_id": None,
        "last_envelope_name": None,
        "interval_seconds": DEFAULT_INTERVAL_SECONDS,
    }
    try:
        saved = json.loads(read_text(_mail_watch_path(root)) or "{}")
        if isinstance(saved, dict):
            defaults.update(saved)
    except Exception:
        pass
    if not isinstance(defaults.get("collected_ids"), list):
        defaults["collected_ids"] = []
    defaults["auto_enabled"] = bool(defaults.get("auto_enabled", True))
    return defaults


def save_mail_watch_state(root: Path, state: dict[str, Any]) -> dict[str, Any]:
    write_json(_mail_watch_path(root), state)
    return state


def is_mail_watch_enabled(root: Path) -> bool:
    return bool(get_mail_watch_status(root).get("auto_enabled", True))


def set_mail_watch(root: Path, *, enabled: bool) -> dict[str, Any]:
    state = get_mail_watch_status(root)
    state["auto_enabled"] = bool(enabled)
    state["updated_at"] = _now_iso()
    return save_mail_watch_state(root, state)


def list_palace_mail(kernel: DistraKernel) -> list[dict[str, Any]]:
    """List envelopes currently inside the palace mailbox."""
    _, _, _, palace_mailbox = _ensure_palace_and_city(kernel)
    state = get_mail_watch_status(kernel.root_dir)
    collected_set = set(state.get("collected_ids") or [])
    items: list[dict[str, Any]] = []
    for child in kernel.list_children(palace_mailbox.id, NodeType.EVRAK):
        paper = read_paper_for_actor(kernel, child.id, actor=palace_mailbox.owner)
        if paper and paper.get("doc_kind") == "envelope":
            items.append({
                "id": child.id,
                "name": child.name,
                "path": _clean_path(kernel, child.id),
                "sender": paper.get("sender", ""),
                "recipient": paper.get("recipient", ""),
                "subject": paper.get("subject", child.name),
                "sealed": bool(paper.get("sealed", False)),
                "delivered_at": paper.get("delivered_at"),
                "collected": child.id in collected_set,
            })
    items.sort(key=lambda x: x.get("delivered_at") or "", reverse=True)
    return items


def collect_saray_mail(kernel: DistraKernel, *, actor: str = "Asistan Ajan") -> dict[str, Any]:
    """Have the palace assistant pick up any uncollected envelopes from the palace mailbox."""
    _, _, saray_oda, _ = _ensure_palace_and_city(kernel)
    state = get_mail_watch_status(kernel.root_dir)
    collected_set = set(state.get("collected_ids") or [])
    all_mail = list_palace_mail(kernel)
    newly = [m for m in all_mail if m["id"] not in collected_set]
    now = _now_iso()
    state["last_checked_at"] = now
    if newly:
        for item in newly:
            collected_set.add(item["id"])
        state["collected_ids"] = sorted(collected_set)
        state["last_collected_at"] = now
        summary = ", ".join(m["subject"] or m["name"] for m in newly[:3])
        kernel.post_room_message(
            saray_oda.id,
            actor=actor,
            actor_kind="agent",
            kind="note",
            content=f"Posta kutusundan {len(newly)} yeni mühürlü zarf alındı: {summary}.",
        )
    save_mail_watch_state(kernel.root_dir, state)
    return {
        "auto_enabled": state["auto_enabled"],
        "total_mail": len(all_mail),
        "newly_collected": newly,
        "mail": all_mail,
    }


def handle_assistant_mail_command(kernel: DistraKernel, question: str, *, actor: str = "Asistan Ajan") -> str | None:
    """Intercept explicit Turkish palace assistant commands about mail tracking."""
    low = tr_lower(question or "").strip()
    if not low:
        return None
    mentions_mail = any(k in low for k in ("posta", "mektup", "zarf"))
    if not mentions_mail:
        return None

    stop_words = ("durdur", "kapat", "bırak", "birak", "iptal", "pasif", "kes", "istemiyorum", "alma")
    start_words = ("başlat", "baslat", "aç", "ac", "aktif", "devam", "takip et")
    check_words = ("var mı", "var mi", "kontrol", "getir", "al gel", "listele", "oku", "ne geldi", "durum")

    if any(w in low for w in stop_words) and ("takib" in low or "takip" in low or "otomatik" in low or "getirm" in low or "alma" in low):
        set_mail_watch(kernel.root_dir, enabled=False)
        return (
            "Tamamdır, otomatik posta takibini durdurdum. Artık posta kutusuna kendi başıma gitmeyeceğim. "
            "Tekrar başlatmamı isterseniz 'otomatik posta takibini başlat' demeniz yeterli."
        )
    if any(w in low for w in start_words) and ("takib" in low or "takip" in low or "otomatik" in low):
        set_mail_watch(kernel.root_dir, enabled=True)
        picked = collect_saray_mail(kernel, actor=actor)
        count = len(picked["newly_collected"])
        if count:
            return f"Otomatik posta takibini yeniden başlattım ve bekleyen {count} yeni zarfı saray posta kutusundan aldım."
        return "Otomatik posta takibini yeniden başlattım. Yeni posta geldiğinde gidip alacağım."
    if any(w in low for w in check_words):
        picked = collect_saray_mail(kernel, actor=actor)
        new_items = picked["newly_collected"]
        status_txt = "açık" if picked["auto_enabled"] else "durdurulmuş"
        if new_items:
            names = "; ".join(f"{m['subject']} (gönderen: {m['sender']})" for m in new_items[:5])
            return f"Sarayın posta kutusundan {len(new_items)} yeni mühürlü zarf getirdim: {names}. (Otomatik takip: {status_txt}.)"
        if picked["total_mail"]:
            latest = picked["mail"][0]
            return f"Yeni posta yok. Posta kutusunda toplam {picked['total_mail']} zarf var; son gelen: {latest['subject']}. (Otomatik takip: {status_txt}.)"
        return f"Sarayın posta kutusunda henüz mektup veya zarf yok. (Otomatik takip: {status_txt}.)"
    return None


def get_medicavet_city_status(kernel: DistraKernel) -> dict[str, Any]:
    """Return full status of Kent A Medicavet building, staff, palace mailbox, and mail watch."""
    ulke = kernel.home_country()
    state = get_mail_watch_status(kernel.root_dir)
    if ulke is None:
        return {"configured": False, "mail_watch": state, "mail": []}
    arazis = kernel.list_children(ulke.id, NodeType.ARAZI)
    if not arazis:
        return {"configured": False, "mail_watch": state, "mail": []}
    beyliks = kernel.list_children(arazis[0].id, NodeType.BEYLIK)
    if not beyliks:
        return {"configured": False, "mail_watch": state, "mail": []}
    beylik = beyliks[0]
    bina = kernel.get_child_by_name(beylik.id, MEDICAVET_BUILDING_NAME, NodeType.BINA)
    if bina is None:
        return {"configured": False, "city": beylik.name, "mail_watch": state, "mail": []}
    kat = kernel.get_child_by_name(bina.id, MEDICAVET_FLOOR_NAME, NodeType.KAT)
    rooms = {r.name: _clean_path(kernel, r.id) for r in (kernel.list_children(kat.id, NodeType.ODA) if kat else [])}
    staff_names = {r.actor for r in CITY_ROLES}
    staff = [s.to_dict() for s in kernel.list_staff_agents() if s.name in staff_names]
    mail = list_palace_mail(kernel)
    return {
        "configured": True,
        "city": beylik.name,
        "building_path": _clean_path(kernel, bina.id),
        "floor": MEDICAVET_FLOOR_NAME,
        "rooms": rooms,
        "staff": staff,
        "mail_watch": state,
        "mail": mail,
        "uncollected_count": sum(1 for m in mail if not m["collected"]),
    }


# --------------------------------------------------------------------------- Hourly background scheduler

class MedicavetHourlyScheduler:
    """Optional daemon loop that runs the Medicavet hourly cycle automatically."""

    def __init__(self, kernel: DistraKernel, *, interval_seconds: float = DEFAULT_INTERVAL_SECONDS) -> None:
        self.kernel = kernel
        self.interval_seconds = max(60.0, float(interval_seconds))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.last_error: str | None = None
        self.last_result: dict[str, Any] | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> bool:
        if self.running:
            return False
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="medicavet-hourly", daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def _loop(self) -> None:
        while not self._stop.is_set():
            if self._stop.wait(self.interval_seconds):
                break
            try:
                self.last_result = run_medicavet_hourly_cycle(self.kernel)
                self.last_error = None
            except OllamaError as exc:
                self.last_error = str(exc)
                LOGGER.warning("Medicavet hourly cycle skipped: %s", exc)
            except Exception as exc:
                self.last_error = str(exc)
                LOGGER.exception("Medicavet hourly cycle failed")
            finally:
                self.kernel.release()

    def status(self) -> dict[str, Any]:
        return {
            "running": self.running,
            "interval_seconds": self.interval_seconds,
            "last_error": self.last_error,
        }
