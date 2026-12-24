"""4-person Medicavet department workflow for low-heat, sequential 24/7 operation.

Roles:
1. ajan-kg           (Kalite Güvence Personeli)         -> kalite-guvence / kg-masasi
2. ajan-kkl          (KKL Ar-Ge Personeli)              -> kalite-guvence / kkl-masasi
3. ajan-uretim-arge  (Üretim Ar-Ge Personeli)           -> uretim-arge    / uretim-masasi
4. ajan-ihracat      (İhracat-İthalat Geliştirme Uzm.)  -> ihracat-departmani / ihracat-masasi

Runs strictly one agent at a time with an optional thermal cooldown between
turns so local GPU/CPU hardware stays cool during continuous operation.
"""

from __future__ import annotations

import glob
import json
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .furnishing import join_room
from .kernel import DistraKernel
from .ollama_agent import generate_specialist_report
from .ontology import NodeType


def read_thermals() -> dict[str, float | None]:
    """Read current NVIDIA GPU and Linux CPU temperatures in Celsius."""
    gpu_temp: float | None = None
    cpu_temp: float | None = None
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=temperature.gpu", "--format=csv,noheader"],
            text=True,
            timeout=3,
        ).strip()
        if out:
            gpu_temp = float(out.splitlines()[0].strip())
    except Exception:
        pass

    temps: list[float] = []
    for p in glob.glob("/sys/class/thermal/thermal_zone*/temp"):
        try:
            val = int(open(p, encoding="utf-8").read().strip()) / 1000.0
            if 0 < val < 130:
                temps.append(val)
        except Exception:
            pass
    if temps:
        cpu_temp = max(temps)
    return {"gpu_temp_c": gpu_temp, "cpu_temp_c": cpu_temp}


def wait_for_thermal_cooldown(
    *,
    max_gpu_c: float = 72.0,
    max_cpu_c: float = 78.0,
    max_wait_s: float = 60.0,
    poll_interval_s: float = 3.0,
) -> dict[str, Any]:
    """Pause execution if GPU or CPU exceeds safe thermal thresholds."""
    waited = 0.0
    thermals = read_thermals()
    while waited < max_wait_s:
        g = thermals["gpu_temp_c"]
        c = thermals["cpu_temp_c"]
        if (g is None or g < max_gpu_c) and (c is None or c < max_cpu_c):
            break
        time.sleep(poll_interval_s)
        waited += poll_interval_s
        thermals = read_thermals()
    return {**thermals, "waited_s": waited}


@dataclass(frozen=True, slots=True)
class DepartmentRole:
    actor: str
    title: str
    oda_name: str
    masa_name: str
    evrak_name: str
    task_template: str


MEDICAVET_ROLES: tuple[DepartmentRole, ...] = (
    DepartmentRole(
        actor="ajan-kg",
        title="KG Personeli (Kalite Güvence)",
        oda_name="kalite-guvence",
        masa_name="kg-masasi",
        evrak_name="gmp-parti-onay.txt",
        task_template=(
            "Parti: MV-2026-041 (Enjeksiyonluk Antibiyotik, İTOSB Tuzla).\n"
            "Doğrudan '1.' maddeden başla, her satırı somut değerle doldur (ör. +16 Pa, Lot #H-412, 2.1 ppm, Onaylı):\n"
            "1. Temiz Oda Pozitif Basınç Farkı (Pa)\n"
            "2. Hammadde Lot İzlenebilirliği (Lot No)\n"
            "3. ISO 9001 / ISO 22000 Çapraz Bulaşma (ppm)\n"
            "4. Parti Serbest Bırakma Ön Kararı"
        ),
    ),
    DepartmentRole(
        actor="ajan-kkl",
        title="KKL Ar-Ge Personeli",
        oda_name="kalite-guvence",
        masa_name="kkl-masasi",
        evrak_name="kkl-stabilite-raporu.txt",
        task_template=(
            "Parti: MV-2026-041 ({prev_brief}).\n"
            "Doğrudan '1.' maddeden başla, her satırı gerçek ölçüm değerleriyle doldur (ör. %99.4, pH 6.8 / Berrak, Steril / <0.15 EU/mL, %97.8 Uygun):\n"
            "1. HPLC Etken Madde Saflık Oranı (%)\n"
            "2. Çözelti pH ve Berraklık Testi\n"
            "3. Mikrobiyolojik Sterilite & Endotoksin (EU/mL)\n"
            "4. 40°C / %75 RH 3 Aylık Stabilite"
        ),
    ),
    DepartmentRole(
        actor="ajan-uretim-arge",
        title="Üretim Ar-Ge Personeli",
        oda_name="uretim-arge",
        masa_name="uretim-masasi",
        evrak_name="uretim-recete-notu.txt",
        task_template=(
            "Parti: MV-2026-041 ({prev_brief}).\n"
            "Doğrudan '1.' maddeden başla, her satırı somut proses değerleriyle doldur (ör. 1.8 bar / 120 L/dk, 21°C / %0.8 O2, 220 RPM / 45 dk, ±%3):\n"
            "1. 0.22 Mikron Steril Filtrasyon (bar / L/dk)\n"
            "2. Dolum Sıcaklığı (°C) ve Azot Başlık Gazı (% O2)\n"
            "3. Reaktör Karıştırma Devri (RPM) ve Süresi (dk)\n"
            "4. Hat Dezenfektan (İTOSB CIP/SIP) Dozaj Toleransı (%)"
        ),
    ),
    DepartmentRole(
        actor="ajan-ihracat",
        title="İhracat-İthalat Geliştirme Uzmanı",
        oda_name="ihracat-departmani",
        masa_name="ihracat-masasi",
        evrak_name="ihracat-ithalat-plani.txt",
        task_template=(
            "Parti: MV-2026-041 ({prev_brief}).\n"
            "Doğrudan '1.' maddeden başla; her maddeye tek satır somut değer yaz "
            "(ör. Azerbaycan/Irak/Sırbistan, CTD Modül 1-5 hazır, 7 gün, 250 kg / her ayın 15'i):\n"
            "1. Hedef Bölgeler ve Öncelikli Ülkeler\n"
            "2. GMP Sertifikalı İhracat Ruhsat Dosyası (CTD/ACTD)\n"
            "3. Soğuk Zincir (2-8°C) Lojistik ve Gümrük Süresi (gün)\n"
            "4. Etken Madde (API) İthalat Miktarı (kg) ve Stok Takvimi"
        ),
    ),
)


def ensure_medicavet_building(kernel: DistraKernel, *, owner: str = "fedg") -> dict[str, str]:
    """Ensure the Medicavet building, floor, and department rooms exist."""
    ulke = kernel.home_country()
    if ulke is None:
        world = kernel.bootstrap_world(egemen=owner)
        beylik = world["beylik"]
    else:
        arazis = kernel.list_children(ulke.id, NodeType.ARAZI)
        arazi = arazis[0] if arazis else kernel.ensure_node(NodeType.ARAZI, "disk0", owner=owner, parent_id=ulke.id)
        beyliks = kernel.list_children(arazi.id, NodeType.BEYLIK)
        beylik = beyliks[0] if beyliks else kernel.ensure_node(NodeType.BEYLIK, "ana-beylik", owner=owner, parent_id=arazi.id)

    bina = kernel.ensure_node(NodeType.BINA, "medicavet", owner=owner, parent_id=beylik.id)
    kat = kernel.ensure_node(NodeType.KAT, "kat-1", owner=owner, parent_id=bina.id)
    paths: dict[str, str] = {}
    for room_name in ("kalite-guvence", "uretim-arge", "ihracat-departmani"):
        oda = kernel.ensure_node(NodeType.ODA, room_name, owner=owner, parent_id=kat.id)
        paths[room_name] = kernel.format_path(oda.id).replace("ulke:", "").replace("arazi:", "").replace("beylik:", "").replace("bina:", "").replace("kat:", "").replace("oda:", "")
    return paths


def _load_private_context() -> dict[str, Any]:
    """Load optional gitignored company/product knowledge base from medicavet_private/."""
    kb_file = Path(__file__).resolve().parent.parent / "medicavet_private" / "medicavet_context.json"
    if not kb_file.exists():
        return {}
    try:
        return json.loads(kb_file.read_text(encoding="utf-8"))
    except Exception:
        return {}


def run_medicavet_department(
    kernel: DistraKernel,
    *,
    model: str = "qwen2.5:7b",
    ollama_url: str = "http://127.0.0.1:11434",
    cooldown_seconds: float = 2.0,
) -> list[dict[str, Any]]:
    """Run all 4 Medicavet specialists sequentially with thermal cooldown."""
    room_paths = ensure_medicavet_building(kernel)
    private_ctx = _load_private_context()
    results: list[dict[str, Any]] = []
    prev_brief = "Parti MV-2026-041 işleme alındı."

    for idx, role in enumerate(MEDICAVET_ROLES):
        oda_path = room_paths[role.oda_name]
        oda_node = kernel.resolve_path(oda_path)
        join_room(kernel, oda_node.id, actor=role.actor, actor_kind="agent", masa_name=role.masa_name)
        task = role.task_template.format(
            oda_path=oda_path,
            masa_name=role.masa_name,
            evrak_name=role.evrak_name,
            prev_brief=prev_brief,
        )
        if private_ctx:
            extra = []
            prods = [p.strip() for p in private_ctx.get("products_sample", "").split(",") if p.strip()]
            if prods:
                focus_product = prods[int(time.time() // 60) % len(prods)]
                extra.append(f"Odak Ürün: {focus_product}")
                extra.append(f"Ürün Portföyü: {', '.join(prods[:8])}")
            if role.actor in ("ajan-kg", "ajan-kkl") and private_ctx.get("lab_brief"):
                extra.append(f"Lab/Kalite: {private_ctx['lab_brief'][:260]}")
            elif role.actor == "ajan-ihracat" and private_ctx.get("export_brief"):
                extra.append(f"İhracat: {private_ctx['export_brief'][:260]}")
            elif private_ctx.get("company_brief"):
                extra.append(f"Kurumsal: {private_ctx['company_brief'][:260]}")
            if extra:
                task = "Gerçek Şirket Bağlamı:\n" + "\n".join(extra) + "\n\n" + task
        thermals_before = wait_for_thermal_cooldown()
        report_text = generate_specialist_report(
            role_title=role.title,
            prompt=task,
            model=model,
            ollama_url=ollama_url,
        )
        masa_node = kernel.get_child_by_name(oda_node.id, role.masa_name, NodeType.MASA)
        assert masa_node is not None
        evrak_node = kernel.write_evrak(
            masa_node.id, role.evrak_name, report_text, owner=role.actor
        )
        kernel.post_room_message(
            oda_node.id,
            actor=role.actor,
            actor_kind="agent",
            kind="done",
            content=f"{role.evrak_name} masaya bırakıldı ({len(report_text)} karakter).",
        )
        thermals_after = read_thermals()
        evrak_path = f"{oda_path}/{role.masa_name}/{role.evrak_name}"
        first_line = next((ln.strip() for ln in report_text.splitlines() if ln.strip()), "")
        prev_brief = f"{role.title} ({role.evrak_name}) tamamlandı: {first_line[:120]}"
        results.append(
            {
                "actor": role.actor,
                "title": role.title,
                "oda_path": oda_path,
                "masa": role.masa_name,
                "evrak_path": evrak_path,
                "content": report_text,
                "trace": [{"step": 1, "type": "report", "evrak_id": evrak_node.id}],
                "thermals_before": thermals_before,
                "thermals_after": thermals_after,
            }
        )
        if cooldown_seconds > 0 and idx < len(MEDICAVET_ROLES) - 1:
            time.sleep(cooldown_seconds)

    return results
