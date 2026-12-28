"""Interactive distRA shell and non-interactive JSON CLI for humans and AI agents."""

from __future__ import annotations

import argparse
import cmd
import errno
import json
import os
import shlex
import sqlite3
import sys
from pathlib import Path
from typing import Any

from . import apps, reports, staff_tasks, sync, timeline
from .construction import add_node, move_node, remove_node, require_builder
from .crew import dismiss, follow_desk
from .directory import directory
from .furnishing import furnish_room, join_room
from .gui import DistraGUIServer
from .history import document_history
from .kernel import DistraKernel, KernelError, Node
from .mcp_server import DistraMCPServer
from .medicavet_city import (
    get_medicavet_city_status,
    import_archive_directory,
    run_medicavet_hourly_cycle,
    set_mail_watch,
    setup_medicavet_city,
)
from .medicavet_team import run_medicavet_department
from .migrations import MigrationError, inspect_world
from .network import DistraNetClient, DistraNetServer, NetworkError
from .ollama_agent import OllamaError, run_ollama_agent
from .ontology import NodeType, OntologyError, node_type_choices, parse_node_type, parse_role, role_choices
from .operations import overview
from .realtime import RoomRealtimeHub
from .runtime import (
    LOG_LEVELS,
    configure_logging,
    ensure_utf8_stdio,
    is_loopback_host,
    resolve_log_level,
    resolve_strict_acl,
)
from .search import search_documents
from .snapshots import snapshot
from .village import all_or_nothing

DEFAULT_ROOT = os.environ.get("DISTRA_ROOT", "./distra_world")


def _print_json(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def _why_no_server(exc: Exception, host: str, port: int) -> str:
    """Why `distra gui` or `distra serve` could not begin to listen, for whoever has started it."""
    if isinstance(exc, OverflowError):
        return f"{port} bir port numarası değil; --port ile 1 ile 65535 arasında bir sayı verin."
    if isinstance(exc, PermissionError):
        return f"{port} portunu açma izni yok; --port ile 1024'ten büyük başka bir port verin."
    if isinstance(exc, OSError) and exc.errno == errno.EADDRINUSE:
        return (f"{port} portu kullanımda; başka bir distRA çalışıyor olabilir. "
                "Onu kapatın ya da --port ile başka bir port verin.")
    return f"{host} adresinde sunucu açılamadı; --host ile bu bilgisayarın bir adresini verin. ({exc})"


def _format_node_line(node: Node) -> str:
    return f"  [{node.node_type.value:<6}] {node.name:<24} (sahip: {node.owner}, id: {node.id})"


def _carry(kernel: DistraKernel, node_id: str, parent_id: str, actor: str) -> Node:
    """Moves something; with a desk comes who works at it."""
    with all_or_nothing(kernel):
        moved = move_node(kernel, node_id, parent_id, actor=actor)
        if moved.node_type == NodeType.MASA:
            follow_desk(kernel, moved.id, by=actor)
    return moved


class DistraShell(cmd.Cmd):
    """Interactive spatial shell for distRA."""

    intro = (
        "distRA Çekirdek Kabuğu'na hoş geldiniz. "
        "Yardım için 'yardim' veya 'help', çıkmak için 'cikis' yazın."
    )

    def __init__(
        self,
        kernel: DistraKernel,
        *,
        actor: str = "hakan",
        actor_kind: str = "human",
        start_path: str | None = None,
    ) -> None:
        super().__init__()
        self.kernel = kernel
        self.actor = actor
        self.actor_kind = actor_kind
        self.current_id: str | None = None

        if start_path:
            try:
                self.current_id = self.kernel.resolve_path(start_path).id
            except (KernelError, OntologyError):
                pass
        else:
            roots = self.kernel.list_children(None)
            if roots:
                self.current_id = roots[0].id

        self._old_completer_delims: str | None = None
        self._refresh_prompt()

    def preloop(self) -> None:
        try:
            import readline

            self._old_completer_delims = readline.get_completer_delims()
            readline.set_completer_delims(" \t\n")
        except ImportError:
            pass

    def postloop(self) -> None:
        if self._old_completer_delims is not None:
            try:
                import readline

                readline.set_completer_delims(self._old_completer_delims)
            except ImportError:
                pass
            self._old_completer_delims = None

    def _refresh_prompt(self) -> None:
        if self.current_id is None:
            loc = "/"
        else:
            ancestors = self.kernel.get_ancestors(self.current_id)
            loc = "/".join(f"{n.node_type.value}:{n.name}" for n in ancestors)
        self.prompt = f"\n[{self.actor} ({self.actor_kind}) | {loc}]\n> "

    def _run_safe(self, fn: Any) -> Any:
        try:
            return fn()
        except (KernelError, OntologyError) as exc:
            print(f"[HATA] {exc}")
            return None

    def _extract_raw_token(self, line: str, endidx: int) -> str:
        prefix = line[:endidx]
        if not prefix or prefix[-1].isspace():
            return ""
        # Scan backwards to the last unquoted whitespace so paths with '/', '-', ':' stay intact.
        idx = len(prefix)
        while idx > 0 and not prefix[idx - 1].isspace():
            idx -= 1
        return prefix[idx:]

    def _complete_spatial_path(
        self,
        text: str,
        line: str,
        _begidx: int,
        endidx: int,
        *,
        allowed_types: set[NodeType] | None = None,
        mark_containers_for_evrak: bool = False,
        include_nav: bool = True,
    ) -> list[str]:
        raw_token = self._extract_raw_token(line, endidx)
        consumed = max(0, len(raw_token) - len(text))

        if "/" in raw_token:
            dir_part, leaf_prefix = raw_token.rsplit("/", 1)
            try:
                if dir_part == "":
                    parent_id: str | None = None
                else:
                    parent_id = self.kernel.resolve_path(dir_part, self.current_id).id
            except (KernelError, OntologyError):
                return []
            prefix_base = f"{dir_part}/"
        else:
            leaf_prefix = raw_token
            parent_id = self.current_id
            prefix_base = ""

        try:
            children = self.kernel.list_children(parent_id)
        except (KernelError, OntologyError):
            return []

        type_filter: str | None = None
        name_prefix = leaf_prefix
        if ":" in leaf_prefix:
            type_filter, name_prefix = leaf_prefix.split(":", 1)

        candidates: list[str] = []
        for child in children:
            if type_filter is not None and child.node_type.value != type_filter:
                continue
            if not child.name.startswith(name_prefix):
                continue
            if allowed_types is not None and child.node_type not in allowed_types:
                continue

            leaf_out = f"{type_filter}:{child.name}" if type_filter is not None else child.name
            if mark_containers_for_evrak and child.node_type != NodeType.EVRAK:
                leaf_out = f"{leaf_out}/"
            full_candidate = f"{prefix_base}{leaf_out}"
            candidates.append(full_candidate[consumed:])

        if include_nav and not prefix_base and type_filter is None:
            for special in ("..", "/"):
                if special.startswith(leaf_prefix):
                    candidates.append(special[consumed:])

        return sorted(dict.fromkeys(candidates))

    # ------------------------------------------------------------------
    # Navigation & Inspection
    # ------------------------------------------------------------------
    def do_neredeyim(self, _arg: str) -> None:
        """Bulunduğunuz tam mekânsal yolu gösterir."""
        if self.current_id is None:
            print("/")
            return
        print(self.kernel.format_path(self.current_id))

    do_pwd = do_neredeyim

    def do_bak(self, arg: str) -> None:
        """Bulunduğunuz yerin (veya belirtilen yolun) içindekileri listeler."""
        def _act() -> None:
            target_id = (
                self.kernel.resolve_path(arg, self.current_id).id
                if arg.strip()
                else self.current_id
            )
            children = self.kernel.list_children(target_id)
            if not children:
                print("  (boş)")
                return
            for child in children:
                print(_format_node_line(child))

        self._run_safe(_act)

    do_ls = do_bak

    def do_yeni(self, arg: str) -> None:
        """Bulunulan yerde (sağ tık -> Yeni gibi) oluşturulabilecek türleri listeler."""
        def _act() -> None:
            target_id = (
                self.kernel.resolve_path(arg, self.current_id).id
                if arg.strip()
                else self.current_id
            )
            allowed = self.kernel.allowed_children_for(target_id)
            if not allowed:
                print("  Burada yeni bir öğe oluşturulamaz.")
                return
            print("  Oluşturulabilir öğeler: " + ", ".join(t.value for t in allowed))

        self._run_safe(_act)

    do_allowed = do_yeni

    def do_harita(self, arg: str) -> None:
        """Mekânsal hiyerarşiyi ağaç görünümünde gösterir."""
        def _print_tree(node_id: str | None, indent: int = 0) -> None:
            for child in self.kernel.list_children(node_id):
                prefix = "  " * indent + ("├─ " if indent > 0 else "")
                print(f"{prefix}[{child.node_type.value}] {child.name}")
                _print_tree(child.id, indent + 1)

        def _act() -> None:
            start_id = (
                self.kernel.resolve_path(arg, self.current_id).id
                if arg.strip()
                else self.current_id
            )
            if start_id is not None:
                node = self.kernel.get_node(start_id)
                print(f"[{node.node_type.value}] {node.name}")
                _print_tree(start_id, 1)
            else:
                _print_tree(None, 0)

        self._run_safe(_act)

    do_tree = do_harita

    def do_gir(self, arg: str) -> None:
        """Belirtilen mekâna girer (ör. 'gir kat-1', 'gir ..', 'gir /turkiye/disk0')."""
        target = arg.strip()
        if not target:
            print("Kullanım: gir <yol>")
            return

        def _act() -> None:
            if target == "..":
                if self.current_id is None:
                    print("Zaten en üst düzeydesiniz.")
                    return
                cur = self.kernel.get_node(self.current_id)
                self.current_id = cur.parent_id
            elif target == "/":
                self.current_id = None
            else:
                node = self.kernel.resolve_path(target, self.current_id)
                self.current_id = node.id
            self._refresh_prompt()

        self._run_safe(_act)

    do_cd = do_gir

    def do_kimlik(self, arg: str) -> None:
        """Aktif kullanıcıyı/ajanı gösterir veya değiştirir: kimlik <ad> [human|agent]."""
        parts = shlex.split(arg)
        if not parts:
            print(f"Aktif kimlik: {self.actor} ({self.actor_kind})")
            return
        self.actor = parts[0]
        if len(parts) > 1:
            if parts[1] not in ("human", "agent"):
                print("[HATA] Tür 'human' veya 'agent' olmalıdır.")
                return
            self.actor_kind = parts[1]
        self._refresh_prompt()

    # ------------------------------------------------------------------
    # Spatial Creation Helpers
    # ------------------------------------------------------------------
    def _create_here(self, node_type: NodeType, arg: str) -> None:
        parts = shlex.split(arg)
        if not parts:
            print("Kullanım: <komut> <ad>")
            return
        name = parts[0]

        def _act() -> None:
            node = add_node(self.kernel, node_type, name, owner=self.actor, parent_id=self.current_id)
            print(f"Oluşturuldu: [{node.node_type.value}] {node.name} (id: {node.id})")

        self._run_safe(_act)

    def do_ulke_ekle(self, arg: str) -> None:
        """Yeni bir Ülke (ağ/aidiyet alanı) ekler."""
        parts = shlex.split(arg)
        if not parts:
            print("Kullanım: ulke_ekle <ad>")
            return

        def _act() -> None:
            node = self.kernel.create_node(
                NodeType.ULKE, parts[0], owner=self.actor, parent_id=None
            )
            print(f"Oluşturuldu: [ulke] {node.name} (id: {node.id})")

        self._run_safe(_act)

    def do_arazi_ekle(self, arg: str) -> None:
        """Bulunulan Ülke içinde yeni bir Arazi (disk) tanımlar."""
        self._create_here(NodeType.ARAZI, arg)

    def do_beylik_kur(self, arg: str) -> None:
        """Bulunulan Arazi üzerinde yeni bir Beylik/Hegemonya kurar."""
        self._create_here(NodeType.BEYLIK, arg)

    def do_saray_kur(self, arg: str) -> None:
        """Bulunulan Beylik'te Saray kurar (en fazla 1 saray)."""
        self._create_here(NodeType.SARAY, arg)

    def do_bina_yap(self, arg: str) -> None:
        """Bulunulan Beylik'te yeni bir Bina yapar."""
        self._create_here(NodeType.BINA, arg)

    def do_kat_cik(self, arg: str) -> None:
        """Bulunulan Saray veya Bina'ya Kat ekler."""
        self._create_here(NodeType.KAT, arg)

    def do_oda_ac(self, arg: str) -> None:
        """Bulunulan Kat'ta yeni bir Oda (Oturum) açar. '--bos' verilirse boş oda açar."""
        parts = shlex.split(arg)
        if not parts:
            print("Kullanım: oda_ac <ad> [--bos]")
            return
        empty = "--bos" in parts
        name = next((p for p in parts if p != "--bos"), "")
        if not name:
            print("Kullanım: oda_ac <ad> [--bos]")
            return

        def _act() -> None:
            node = add_node(
                self.kernel,
                NodeType.ODA,
                name,
                owner=self.actor,
                parent_id=self.current_id,
                create_main_desk=not empty,
            )
            durum = "boş oda" if empty else "main masalı oda"
            print(f"Oluşturuldu ({durum}): [oda] {node.name} (id: {node.id})")

        self._run_safe(_act)

    def do_masa_at(self, arg: str) -> None:
        """Bulunulan Oda'ya yeni bir Masa atar."""
        self._create_here(NodeType.MASA, arg)

    def do_dolap_koy(self, arg: str) -> None:
        """Bulunulan Oda'ya bir Dolap koyar."""
        self._create_here(NodeType.DOLAP, arg)

    def do_klasor_ac(self, arg: str) -> None:
        """Bulunulan Dolap veya Masa'da yeni bir Klasör açar."""
        self._create_here(NodeType.KLASOR, arg)

    def do_dosya_ac(self, arg: str) -> None:
        """Bulunulan Masa, Klasör veya Dolap'ta yeni bir Dosya açar."""
        self._create_here(NodeType.DOSYA, arg)

    # ------------------------------------------------------------------
    # Evrak (Documents)
    # ------------------------------------------------------------------
    def do_evrak_yaz(self, arg: str) -> None:
        """Evrak yazar: evrak_yaz <dosya_yolu> <evrak_adi> <icerik...>"""
        parts = shlex.split(arg)
        if len(parts) < 3:
            print("Kullanım: evrak_yaz <dosya_yolu> <evrak_adi> <icerik>")
            return
        dosya_path, evrak_name = parts[0], parts[1]
        content = " ".join(parts[2:])

        def _act() -> None:
            dosya = self.kernel.resolve_path(dosya_path, self.current_id)
            evrak = self.kernel.write_evrak(
                dosya.id, evrak_name, content, owner=self.actor
            )
            print(f"Evrak yazıldı: {evrak.name} ({evrak.metadata.get('bytes', 0)} bayt)")

        self._run_safe(_act)

    def do_evrak_oku(self, arg: str) -> None:
        """Evrak içeriğini okur: evrak_oku <evrak_yolu>"""
        target = arg.strip()
        if not target:
            print("Kullanım: evrak_oku <evrak_yolu>")
            return

        def _act() -> None:
            node = self.kernel.resolve_path(target, self.current_id)
            print(self.kernel.read_evrak(node.id))

        self._run_safe(_act)

    # ------------------------------------------------------------------
    # Move, Relocate, Delete
    # ------------------------------------------------------------------
    def do_tasi(self, arg: str) -> None:
        """Bir düğümü başka bir üst düğüme taşır: tasi <kaynak> <hedef>"""
        parts = shlex.split(arg)
        if len(parts) != 2:
            print("Kullanım: tasi <kaynak_yol> <hedef_yol>")
            return

        def _act() -> None:
            src = self.kernel.resolve_path(parts[0], self.current_id)
            dst = self.kernel.resolve_path(parts[1], self.current_id)
            moved = _carry(self.kernel, src.id, dst.id, self.actor)
            print(f"Taşındı: [{moved.node_type.value}] {moved.name} -> {dst.name}")

        self._run_safe(_act)

    do_mv = do_tasi

    def do_ulke_degistir(self, arg: str) -> None:
        """Araziyi başka bir ülkeye konumlandırır: ulke_degistir <arazi_yolu> <yeni_ulke>"""
        parts = shlex.split(arg)
        if len(parts) != 2:
            print("Kullanım: ulke_degistir <arazi_yolu> <yeni_ulke>")
            return

        def _act() -> None:
            arazi = self.kernel.resolve_path(parts[0], self.current_id)
            require_builder(self.kernel, self.actor, arazi.id)
            moved = self.kernel.relocate_land(
                arazi.id, parts[1], owner=self.actor
            )
            print(f"Arazi '{moved.name}' artık '{parts[1]}' ülkesinde.")

        self._run_safe(_act)

    def do_sil(self, arg: str) -> None:
        """Düğümü ve altındakileri siler: sil <yol>"""
        target = arg.strip()
        if not target:
            print("Kullanım: sil <yol>")
            return

        def _act() -> None:
            node = self.kernel.resolve_path(target, self.current_id)
            if node.id == self.current_id:
                self.current_id = node.parent_id
            gone = remove_node(self.kernel, node.id, actor=self.actor)
            for name in gone["staff"]:
                dismiss(RoomRealtimeHub(), self.kernel, name, by=self.actor)
            print(f"Silindi ({gone['nodes']} öğe).")
            self._refresh_prompt()

        self._run_safe(_act)

    do_rm = do_sil

    # ------------------------------------------------------------------
    # Room Sessions (Oda = Oturum) & Multi-Agent Presence
    # ------------------------------------------------------------------
    def do_oturum_katil(self, arg: str) -> None:
        """Bulunulan Oda oturumuna katılır: oturum_katil [masa_adi]"""
        parts = shlex.split(arg)
        masa_name = parts[0] if parts else "main"

        def _act() -> None:
            if self.current_id is None:
                raise KernelError("Önce bir 'oda' içine girmelisiniz.")
            sess = join_room(
                self.kernel,
                self.current_id,
                actor=self.actor,
                actor_kind=self.actor_kind,
                masa_name=masa_name,
                create_masa=(masa_name != "main"),
            )
            masa = self.kernel.get_node(sess.masa_id).name if sess.masa_id else "yok"
            print(f"Oturum aktif: {sess.actor} ({sess.actor_kind}) -> masa: {masa}")

        self._run_safe(_act)

    def do_kimler(self, _arg: str) -> None:
        """Bulunulan odadaki aktif insan ve AI ajan oturumlarını listeler."""
        def _act() -> None:
            if self.current_id is None:
                raise KernelError("Önce bir 'oda' içine girmelisiniz.")
            sessions = self.kernel.list_room_sessions(self.current_id)
            if not sessions:
                print("  Odada aktif oturum yok.")
                return
            for s in sessions:
                masa_label = "-"
                if s.masa_id:
                    try:
                        masa_label = self.kernel.get_node(s.masa_id).name
                    except KernelError:
                        masa_label = s.masa_id
                print(
                    f"  * {s.actor:<16} [{s.actor_kind:<5}] masa: {masa_label:<16} (son görülme: {s.last_seen})"
                )

        self._run_safe(_act)

    do_who = do_kimler

    def do_yardim(self, arg: str) -> None:
        """Komut listesini gösterir."""
        self.do_help(arg)

    def do_cikis(self, _arg: str) -> bool:
        """Kabuktan çıkar."""
        print("Görüşmek üzere.")
        return True

    do_exit = do_cikis
    do_quit = do_cikis
    do_EOF = do_cikis

    # ------------------------------------------------------------------
    # Readline Tab-Completion (#4)
    # ------------------------------------------------------------------
    def _arg_index(self, line: str, endidx: int) -> int:
        """Return 0-based argument index being completed (0 = first arg after command)."""
        prefix = line[:endidx]
        if not prefix.strip():
            return 0
        parts = prefix.split()
        if prefix[-1].isspace():
            return max(0, len(parts) - 1)
        return max(0, len(parts) - 2)

    def complete_gir(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        non_leaf = {t for t in NodeType if t != NodeType.EVRAK}
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=non_leaf, include_nav=True
        )

    complete_cd = complete_gir

    def complete_bak(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=None, include_nav=True
        )

    complete_ls = complete_bak

    def complete_evrak_oku(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        return self._complete_spatial_path(
            text,
            line,
            begidx,
            endidx,
            allowed_types=None,
            mark_containers_for_evrak=True,
            include_nav=False,
        )

    def complete_harita(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=None, include_nav=True
        )

    complete_tree = complete_harita

    def complete_yeni(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=None, include_nav=True
        )

    complete_allowed = complete_yeni

    def complete_sil(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 0:
            return []
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=None, include_nav=False
        )

    complete_rm = complete_sil

    def complete_tasi(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) > 1:
            return []
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=None, include_nav=False
        )

    complete_mv = complete_tasi

    def complete_evrak_yaz(
        self, text: str, line: str, begidx: int, endidx: int
    ) -> list[str]:
        if self._arg_index(line, endidx) != 0:
            return []
        non_leaf = {t for t in NodeType if t != NodeType.EVRAK}
        return self._complete_spatial_path(
            text, line, begidx, endidx, allowed_types=non_leaf, include_nav=False
        )



# ----------------------------------------------------------------------
# Non-Interactive CLI (for AI Agents & Automation)
# ----------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="distra",
        description="distRA: Gerçeğe öykünen, iç içe klasörsüz OS çekirdeği ve dosya sistemi arayüzü.",
    )
    parser.add_argument(
        "--root",
        default=DEFAULT_ROOT,
        help=f"distRA veri kökü (varsayılan: {DEFAULT_ROOT})",
    )
    parser.add_argument("--actor", default=os.environ.get("USER", "hakan"), help="Kullanıcı veya ajan adı")
    parser.add_argument(
        "--kind",
        choices=("human", "agent"),
        default="human",
        help="Aktör türü (human veya agent)",
    )
    parser.add_argument("--json", action="store_true", help="Çıktıyı JSON olarak ver")

    sub = parser.add_subparsers(dest="command")

    sub.add_parser("apps", help="Kurulu uygulamaları kod yüklemeden listele")
    app = sub.add_parser("app", help="Güvenilir bir uygulamayı çalıştır")
    app.add_argument("name")
    app.add_argument("--payload", default="{}", help="Uygulama girdisi (JSON nesnesi)")
    for command, label in (("sync-push", "Durdurulmuş dünyayı paylaşıma gönder"),
                           ("sync-log", "Paylaşımdaki doğrulanmış sürümleri listele"),
                           ("sync-pull", "Paylaşımdan yeni bir dünya dizinine al")):
        transfer = sub.add_parser(command, help=label)
        transfer.add_argument("remote", type=Path)
        if command == "sync-pull":
            transfer.add_argument("--revision")
    mirror = sub.add_parser("sync-follow", help="Paylaşımdaki eksik sürümleri yerel arşive kopyala")
    mirror.add_argument("remote", type=Path)
    mirror.add_argument("destination", type=Path)
    mirror.add_argument("--every", type=int, default=0, help="Saniye cinsinden aralık (0 tek sefer)")
    record = sub.add_parser("timeline", help="Dünya değiştiğinde doğrulanmış sürümler kaydet")
    record.add_argument("archive", type=Path)
    record.add_argument("--every", type=int, default=0, help="Saniye cinsinden aralık (0 tek sefer)")
    record.add_argument("--limit", type=int, default=48, help="Arşivdeki en fazla sürüm sayısı")
    sub.add_parser("timeline-list", help="Kayıtları eskiden yeniye listele").add_argument("archive", type=Path)

    sub.add_parser("backup", help="Durdurulmuş dünyayı yeni bir dizine yedekle").add_argument("destination", type=Path)
    sub.add_parser("restore", help="Yedeği yeni --root dizinine geri yükle").add_argument("source", type=Path)
    search = sub.add_parser("search", help="Okunabilen evraklarda ad, sahip veya içerik ara")
    search.add_argument("query")
    search.add_argument("--limit", type=int, default=30)
    sub.add_parser("operations", help="Erişilebilir odalardaki oturumları ve görevleri göster")
    sub.add_parser("directory", help="Kayıtlı rotalarda görülebilen mekânları sorgula")
    report = sub.add_parser("report", help="Raporları listele veya belirtilen güvenilir raporu çalıştır")
    report.add_argument("name", nargs="?")
    history = sub.add_parser("history", help="Bir evrakın doğrulanmış yedeklerdeki sürümlerini karşılaştır")
    history.add_argument("document_id")
    history.add_argument("snapshots", type=Path, nargs="+")
    assign = sub.add_parser("assign", help="Oda panosunda kayıtlı personele görev ata")
    assign.add_argument("board_id")
    assign.add_argument("staff")
    assign.add_argument("title")
    assign.add_argument("--deadline", default="")
    complete = sub.add_parser("complete", help="Görev sonucunu kaydet")
    complete.add_argument("board_id")
    complete.add_argument("card_id")
    complete.add_argument("result")
    draft = sub.add_parser("draft-task", help="Görev için personelin Ollama sunucusundan metin taslağı iste")
    draft.add_argument("board_id")
    draft.add_argument("card_id")

    # init
    init_p = sub.add_parser("init", help="Başlangıç dünyasını (ülke/arazi/beylik/saray/kat/oda) kur")
    init_p.add_argument("--ulke", default="turkiye")
    init_p.add_argument("--arazi", default="disk0")
    init_p.add_argument("--beylik", default="ana-beylik")
    init_p.add_argument("--saray", default="saray")
    init_p.add_argument("--kat", default="kat-1")
    init_p.add_argument("--oda", default="ana-oda")

    # shell
    shell_p = sub.add_parser("shell", help="Etkileşimli distRA kabuğunu başlat")
    shell_p.add_argument("--path", default=None, help="Başlangıç yolu")

    # ls
    ls_p = sub.add_parser("ls", help="Belirtilen konumdaki öğeleri listele")
    ls_p.add_argument("path", nargs="?", default="/")

    # create
    cr_p = sub.add_parser("create", help="Yeni mekânsal öğe oluştur")
    cr_p.add_argument("type", choices=[c for c in node_type_choices() if parse_node_type(c) != NodeType.EVRAK])
    cr_p.add_argument("name")
    cr_p.add_argument("--in", dest="parent", default=None, help="Üst düğüm yolu")
    cr_p.add_argument("--empty", action="store_true", help="Oda için main masa olmadan boş oda oluştur")

    # write
    wr_p = sub.add_parser("write", help="Bir dosya içine evrak yaz")
    wr_p.add_argument("dosya_path", help="Hedef dosya yolu")
    wr_p.add_argument("evrak_name", help="Evrak adı")
    wr_p.add_argument("content", help="Evrak içeriği")

    # read
    rd_p = sub.add_parser("read", help="Bir evrakı oku")
    rd_p.add_argument("evrak_path", help="Evrak yolu")

    # mv
    mv_p = sub.add_parser("mv", help="Bir öğeyi başka bir konuma taşı")
    mv_p.add_argument("src_path")
    mv_p.add_argument("dst_path")

    # relocate
    rel_p = sub.add_parser("relocate", help="Araziyi (diski) başka bir ülkeye taşı")
    rel_p.add_argument("arazi_path")
    rel_p.add_argument("ulke_name")

    # join
    jn_p = sub.add_parser("join", help="Bir oda oturumuna katıl ve masa seç/at")
    jn_p.add_argument("oda_path")
    jn_p.add_argument("--masa", default="main")
    jn_p.add_argument("--create-masa", action="store_true")

    # who
    wh_p = sub.add_parser("who", help="Odadaki aktif insan ve ajan oturumlarını göster")
    wh_p.add_argument("oda_path")

    # allowed (right-click -> New contract)
    al_p = sub.add_parser("allowed", help="Belirtilen konumda oluşturulabilecek türleri listele")
    al_p.add_argument("path", nargs="?", default="/")

    # grant
    gr_p = sub.add_parser("grant", help="Bir düğüm üzerinde aktöre rol/yetki ver")
    gr_p.add_argument("node_path")
    gr_p.add_argument("target_actor")
    gr_p.add_argument("role", choices=role_choices())

    # audit
    au_p = sub.add_parser("audit", help="Son denetim kayıtlarını listele")
    au_p.add_argument("--limit", type=int, default=30)

    # say (room board)
    say_p = sub.add_parser("say", help="Oda panosuna not veya görev bırak")
    say_p.add_argument("oda_path")
    say_p.add_argument("content")
    say_p.add_argument("--type", dest="msg_kind", choices=("note", "task", "done"), default="note")

    # board
    bd_p = sub.add_parser("board", help="Oda panosundaki mesaj ve görevleri oku")
    bd_p.add_argument("oda_path")
    bd_p.add_argument("--limit", type=int, default=50)

    # mcp
    sub.add_parser("mcp", help="AI ajanlar için stdio MCP sunucusunu başlat")

    # gui
    mig_p = sub.add_parser("migrate", help="Dünya kayıt defterini (registry.db) güncel şemaya taşı")
    mig_p.add_argument("--dry-run", action="store_true", help="Hiçbir şeyi değiştirmeden yapılacakları göster")

    gui_p = sub.add_parser("gui", help="Sağ-tık kontratlı web masaüstü arayüzünü başlat")
    gui_p.add_argument("--host", default="127.0.0.1")
    gui_p.add_argument("--port", type=int, default=8484)

    # serve (inter-land federation)
    srv_p = sub.add_parser("serve", help="Ülke/Arazi ağ federasyon sunucusunu başlat")
    srv_p.add_argument("--host", default="127.0.0.1")
    srv_p.add_argument("--port", type=int, default=7474)

    # peer-ls
    pls_p = sub.add_parser("peer-ls", help="Uzak bir distRA arazisinin içeriğini listele")
    pls_p.add_argument("remote_url")
    pls_p.add_argument("path", nargs="?", default="/")

    # send
    snd_p = sub.add_parser("send", help="Yerel bir evrakı uzak bir araziye gönder")
    snd_p.add_argument("evrak_path")
    snd_p.add_argument("remote_url")
    snd_p.add_argument("remote_parent_path")

    # agent (Ollama LLM agent)
    ag_p = sub.add_parser("agent", help="Yerel Ollama modeli ile otonom AI ajan çalıştır")
    ag_p.add_argument("task", help="Ajana verilecek görev")
    ag_p.add_argument("--model", default="qwen2.5:7b")
    ag_p.add_argument("--ollama-url", default="http://127.0.0.1:11434")

    # medicavet-run (4-person sequential department)
    mv_p = sub.add_parser("medicavet-run", help="4 kişilik Medicavet departmanını sırayla (düşük ısı) çalıştır")
    mv_p.add_argument("--model", default="qwen2.5:7b")
    mv_p.add_argument("--ollama-url", default="http://127.0.0.1:11434")
    mv_p.add_argument("--cooldown", type=float, default=2.0, help="Ajanlar arası soğuma süresi (sn)")

    # Kent A Medicavet building, hourly mail cycle, and palace assistant mail watch
    mvs_p = sub.add_parser("medicavet-setup", help="Kent A için tek katlı Medicavet binasını, odaları ve saray posta kutusunu kur")
    mvs_p.add_argument("--model", default="gemini-3.5-flash-lite")

    mvc_p = sub.add_parser("medicavet-cycle", help="Medicavet saatlik döngüsünü çalıştırıp mühürlü zarfı saray posta kutusuna gönder")
    mvc_p.add_argument("--provider", default=None, help="gemini | openai | ollama")
    mvc_p.add_argument("--model", default=None, help="Örn. gemini-3.5-flash-lite veya gemini-3.8-flash")

    sub.add_parser("medicavet-status", help="Kent A Medicavet binası, posta kutusu ve asistan takip durumunu göster")

    mvw_p = sub.add_parser("medicavet-watch", help="Saray asistanının otomatik posta takibini aç veya durdur")
    mvw_g = mvw_p.add_mutually_exclusive_group(required=True)
    mvw_g.add_argument("--on", action="store_true", help="Otomatik posta takibini aç")
    mvw_g.add_argument("--off", action="store_true", help="Otomatik posta takibini durdur")

    mvi_p = sub.add_parser("medicavet-import", help="Gerçek belgeleri (.txt/.md/.csv/.docx/.xlsx) Medicavet arşivine aktar")
    mvi_p.add_argument("source_dir", help="Belgelerin bulunduğu dizin yolu")

    sub.add_parser("medicavet-m365-sync", help="Microsoft 365 (SharePoint ve Outlook) belgelerini Medicavet arşivine senkronize et")

    parser.add_argument("--strict", action="store_true", help="Zorunlu yetki kontrolünü (ACL) etkinleştir")
    parser.add_argument(
        "--no-strict",
        action="store_true",
        help="Ağa açık sunucuda otomatik açılan yetki kontrolünü kapat (güvensiz)",
    )
    parser.add_argument(
        "--log-level",
        choices=LOG_LEVELS,
        default=None,
        help="Sunucu log seviyesi (varsayılan: DISTRA_LOG_LEVEL veya info)",
    )

    return parser


def _run_migrate(args: argparse.Namespace) -> int:
    try:
        if args.dry_run:
            info = inspect_world(args.root)
        else:
            kernel = DistraKernel(Path(args.root))
            info = kernel.schema_info
            kernel.close()
    except MigrationError as exc:
        print(f"[HATA] {exc}", file=sys.stderr)
        return 2
    if args.json:
        _print_json(info)
        return 0
    if args.dry_run and not info.get("exists", True):
        print(f"Bu konumda dünya yok: {args.root}")
        return 0
    print(f"Şema: v{info['current']} -> v{info['target']}")
    steps = info.get("applied") if not args.dry_run else [p["name"] for p in info["pending"]]
    if not steps:
        print("Güncel; yapılacak geçiş yok.")
    else:
        label = "Yapılacak" if args.dry_run else "Uygulandı"
        for name in steps:
            print(f"  {label}: {name}")
        if args.dry_run and info.get("backup"):
            print(f"  Önce yedek alınacak: registry.db.bak-v{info['current']}")
        if not args.dry_run and info.get("backup_file"):
            print(f"  Yedek: {info['backup_file']}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ensure_utf8_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        strict_acl, acl_notice = resolve_strict_acl(
            command=args.command,
            host=getattr(args, "host", None),
            strict=args.strict,
            no_strict=args.no_strict,
        )
        log_level = resolve_log_level(args.log_level)
    except ValueError as exc:
        parser.error(str(exc))
    if args.command in ("gui", "serve"):
        configure_logging(log_level)
    if acl_notice:
        print(acl_notice, file=sys.stderr)
    if args.command == "migrate":
        return _run_migrate(args)
    if args.command == "apps":
        _print_json(apps.list_apps())
        return 0
    if args.command in ("sync-push", "sync-pull", "sync-log", "sync-follow", "timeline", "timeline-list"):
        try:
            if args.command == "sync-follow":
                for event in sync.mirror(args.remote, args.destination, every=args.every):
                    print(json.dumps(event, ensure_ascii=False), flush=True)
            elif args.command == "timeline":
                for event in timeline.record(Path(args.root), args.archive, every=args.every, limit=args.limit):
                    print(json.dumps(event, ensure_ascii=False), flush=True)
            elif args.command == "timeline-list":
                _print_json([str(p) for p in timeline.checkpoints(args.archive.expanduser().resolve())])
            elif args.command == "sync-push":
                _print_json(sync.push(Path(args.root), args.remote))
            elif args.command == "sync-pull":
                _print_json(sync.pull(args.remote, Path(args.root), args.revision))
            else:
                _print_json(sync.history(args.remote))
        except KeyboardInterrupt:
            return 130
        except (ValueError, OSError, sqlite3.Error) as exc:
            print(f"[HATA] {exc}", file=sys.stderr)
            return 2
        return 0
    if args.command in ("backup", "restore"):
        try:
            if args.command == "restore":
                result = snapshot(args.source, Path(args.root), restore=True)
            else:
                result = snapshot(Path(args.root), args.destination)
        except (ValueError, OSError, sqlite3.Error) as exc:
            print(f"[HATA] {exc}", file=sys.stderr)
            return 2
        if args.json:
            _print_json(result)
        else:
            print(f"{result['files']} dosya doğrulandı: {result['path']}")
        return 0
    kernel = DistraKernel(Path(args.root), strict_acl=strict_acl)

    try:
        if args.command is None or args.command == "shell":
            start_path = getattr(args, "path", None)
            DistraShell(kernel, actor=args.actor, actor_kind=args.kind, start_path=start_path).cmdloop()
            return 0

        if args.command == "app":
            payload = json.loads(args.payload)
            if not isinstance(payload, dict):
                raise apps.AppError("Uygulama girdisi JSON nesnesi olmalıdır")
            _print_json(apps.run_app(kernel, actor=args.actor, name=args.name, payload=payload))
            return 0

        if args.command == "report":
            if args.name:
                _print_json(reports.run_report(args.name, overview(kernel, actor=args.actor)))
            else:
                _print_json(reports.list_reports())
            return 0

        if args.command == "directory":
            entries = directory(kernel, actor=args.actor)
            if args.json:
                _print_json(entries)
            else:
                for entry in entries:
                    print(f"{entry['route_name']} [{entry['status']}]")
                    for place in entry["places"]:
                        print(f"  {place['title'] or place['name']} ({place['access']})")
            return 0

        if args.command == "history":
            versions = document_history(kernel, actor=args.actor, document_id=args.document_id, snapshots=args.snapshots)
            if args.json:
                _print_json(versions)
            else:
                for version in versions:
                    print(f"{version['snapshot']} {version['path']} {version['size_bytes']} B {version['sha256']}")
            return 0

        if args.command == "draft-task":
            proposal = staff_tasks.draft(kernel, actor=args.actor, board_id=args.board_id, card_id=args.card_id)
            if args.json:
                _print_json({"draft": proposal})
            else:
                print(proposal)
            return 0

        if args.command in ("assign", "complete"):
            if args.command == "assign":
                card = staff_tasks.assign(kernel, actor=args.actor, board_id=args.board_id, staff=args.staff,
                                          title=args.title, deadline=args.deadline)
            else:
                card = staff_tasks.complete(kernel, actor=args.actor, board_id=args.board_id,
                                            card_id=args.card_id, result=args.result)
            if args.json:
                _print_json(card)
            else:
                print(f"{card['id']} [{card['sutun']}] {card['baslik']} ({card['sorumlu']})")
            return 0

        if args.command == "search":
            matches = search_documents(kernel, actor=args.actor, query=args.query, limit=args.limit)
            if args.json:
                _print_json(matches)
            else:
                for match in matches:
                    print(f"{match['path']} ({match['owner']}, {match['match_type']})")
            return 0

        if args.command == "operations":
            report = overview(kernel, actor=args.actor)
            if args.json:
                _print_json(report)
            else:
                for room in report["rooms"]:
                    print(f"{room['name']} [{room['id']}]")
                    for board in room["boards"]:
                        print(f"  Pano {board['id']}")
                    for session in room["sessions"]:
                        print(f"  {session['actor']} ({session['actor_kind']}) {session['last_seen']}")
                    for task in room["tasks"]:
                        late = " (gecikti)" if task["overdue"] else ""
                        print(f"  {task['id']} [{task['status']}] {task['title']} / {task['assignee']} {task['deadline']}{late}")
            return 0

        if args.command == "init":
            new = not kernel.list_nodes_by_type(NodeType.ODA)
            world = kernel.bootstrap_world(
                ulke=args.ulke,
                arazi=args.arazi,
                beylik=args.beylik,
                egemen=args.actor,
                saray=args.saray,
                kat=args.kat,
                oda=args.oda,
            )
            if new:
                furnish_room(kernel, world["oda"].id, actor=args.actor)
            payload = {k: v.to_dict() for k, v in world.items()}
            if args.json:
                _print_json(payload)
            else:
                print(
                    f"distRA başlatıldı: /{args.ulke}/{args.arazi}/{args.beylik}/{args.saray}/{args.kat}/{args.oda}"
                )
            return 0

        if args.command == "ls":
            if args.path == "/":
                parent_id = None
            else:
                parent_id = kernel.resolve_path(args.path).id
            items = kernel.list_children(parent_id)
            if args.json:
                _print_json([i.to_dict() for i in items])
            else:
                for item in items:
                    print(_format_node_line(item))
            return 0

        if args.command == "create":
            ntype = parse_node_type(args.type)
            parent_id = (
                kernel.resolve_path(args.parent).id
                if args.parent and args.parent != "/"
                else None
            )
            node = add_node(
                kernel,
                ntype,
                args.name,
                owner=args.actor,
                parent_id=parent_id,
                create_main_desk=not args.empty,
            )
            if args.json:
                _print_json(node.to_dict())
            else:
                print(f"Oluşturuldu: {kernel.format_path(node.id)}")
            return 0

        if args.command == "write":
            dosya = kernel.resolve_path(args.dosya_path)
            evrak = kernel.write_evrak(
                dosya.id, args.evrak_name, args.content, owner=args.actor
            )
            if args.json:
                _print_json(evrak.to_dict())
            else:
                print(f"Evrak yazıldı: {kernel.format_path(evrak.id)}")
            return 0

        if args.command == "read":
            evrak = kernel.resolve_path(args.evrak_path)
            content = kernel.read_evrak(evrak.id)
            if args.json:
                _print_json({"evrak": evrak.to_dict(), "content": content})
            else:
                print(content)
            return 0

        if args.command == "mv":
            src = kernel.resolve_path(args.src_path)
            dst = kernel.resolve_path(args.dst_path)
            moved = _carry(kernel, src.id, dst.id, args.actor)
            if args.json:
                _print_json(moved.to_dict())
            else:
                print(f"Taşındı: {kernel.format_path(moved.id)}")
            return 0

        if args.command == "relocate":
            arazi = kernel.resolve_path(args.arazi_path)
            require_builder(kernel, args.actor, arazi.id)
            moved = kernel.relocate_land(arazi.id, args.ulke_name, owner=args.actor)
            if args.json:
                _print_json(moved.to_dict())
            else:
                print(f"Konumlandırıldı: {kernel.format_path(moved.id)}")
            return 0

        if args.command == "join":
            oda = kernel.resolve_path(args.oda_path)
            sess = join_room(
                kernel,
                oda.id,
                actor=args.actor,
                actor_kind=args.kind,
                masa_name=args.masa,
                create_masa=args.create_masa,
            )
            if args.json:
                _print_json(sess.to_dict())
            else:
                masa = kernel.get_node(sess.masa_id).name if sess.masa_id else "yok"
                print(f"Oturum aktif: {sess.actor} ({sess.actor_kind}) -> masa:{masa}")
            return 0

        if args.command == "who":
            oda = kernel.resolve_path(args.oda_path)
            sessions = kernel.list_room_sessions(oda.id)
            if args.json:
                _print_json([s.to_dict() for s in sessions])
            else:
                for s in sessions:
                    print(f"{s.actor} [{s.actor_kind}] masa_id={s.masa_id}")
            return 0

        if args.command == "allowed":
            target_id = None if args.path == "/" else kernel.resolve_path(args.path).id
            allowed = [t.value for t in kernel.allowed_children_for(target_id)]
            if args.json:
                _print_json({"path": args.path, "allowed": allowed})
            else:
                print(", ".join(allowed) if allowed else "(yok)")
            return 0

        if args.command == "grant":
            node = kernel.resolve_path(args.node_path)
            grant = kernel.grant_access(
                node.id, args.target_actor, parse_role(args.role), by_actor=args.actor
            )
            if args.json:
                _print_json(grant.to_dict())
            else:
                print(f"Yetki verildi: {grant.actor} -> {grant.role.value} ({node.name})")
            return 0

        if args.command == "audit":
            entries = kernel.list_audit_log(limit=args.limit)
            if args.json:
                _print_json([e.to_dict() for e in entries])
            else:
                for e in entries:
                    print(f"[{e.timestamp}] {e.actor}: {e.action} ({e.details})")
            return 0

        if args.command == "say":
            oda = kernel.resolve_path(args.oda_path)
            msg = kernel.post_room_message(
                oda.id,
                actor=args.actor,
                actor_kind=args.kind,
                kind=args.msg_kind,
                content=args.content,
            )
            if args.json:
                _print_json(msg.to_dict())
            else:
                print(f"Panoya yazıldı [{msg.kind}]: {msg.content}")
            return 0

        if args.command == "board":
            oda = kernel.resolve_path(args.oda_path)
            msgs = kernel.list_room_messages(oda.id, limit=args.limit)
            if args.json:
                _print_json([m.to_dict() for m in msgs])
            else:
                for m in msgs:
                    print(f"[{m.created_at}] {m.actor} ({m.actor_kind}) [{m.kind}]: {m.content}")
            return 0

        if args.command == "mcp":
            DistraMCPServer(kernel).serve_stdio()
            return 0

        if args.command == "gui":
            try:
                gui_srv = DistraGUIServer(kernel, host=args.host, port=args.port)
            except (OSError, OverflowError) as exc:
                print(f"[HATA] {_why_no_server(exc, args.host, args.port)}", file=sys.stderr)
                return 1
            if not is_loopback_host(args.host) and not gui_srv.gui_token:
                print(
                    "UYARI: GUI ağa açık bir adrese bağlandı ve DISTRA_GUI_TOKEN tanımlı değil; "
                    "ağdaki herkes arayüz API'sini kullanabilir.",
                    file=sys.stderr,
                )
            print(f"distRA Spatial Desktop: http://{gui_srv.host}:{gui_srv.port}", flush=True)
            if gui_srv.gui_token:
                print("GUI belirteci etkin: sayfayı bir kez /?token=<DISTRA_GUI_TOKEN> ile açın.")
            try:
                gui_srv.serve_forever()
            except KeyboardInterrupt:
                gui_srv.stop()
            return 0

        if args.command == "serve":
            try:
                net_srv = DistraNetServer(kernel, host=args.host, port=args.port)
            except (OSError, OverflowError) as exc:
                print(f"[HATA] {_why_no_server(exc, args.host, args.port)}", file=sys.stderr)
                return 1
            print(f"distRA Arazi Ağ Sunucusu: http://{net_srv.host}:{net_srv.port}", flush=True)
            try:
                net_srv.serve_forever()
            except KeyboardInterrupt:
                net_srv.stop()
            return 0

        if args.command == "peer-ls":
            client = DistraNetClient(args.remote_url)
            items = client.ls(args.path)
            if args.json:
                _print_json(items)
            else:
                for it in items:
                    print(f"  [{it['node_type']:<6}] {it['name']} (sahip: {it['owner']})")
            return 0

        if args.command == "send":
            client = DistraNetClient(args.remote_url)
            res = client.send_evrak(
                kernel, args.evrak_path, args.remote_parent_path, actor=args.actor
            )
            if args.json:
                _print_json(res)
            else:
                print(f"Uzak araziye gönderildi: {res['received']['name']}")
            return 0

        if args.command == "agent":
            res = run_ollama_agent(
                kernel,
                task=args.task,
                model=args.model,
                actor=args.actor,
                ollama_url=args.ollama_url,
            )
            if args.json:
                _print_json(res)
            else:
                for step in res["trace"]:
                    if step["type"] == "tool":
                        print(f"[{step['step']}] {step['tool']} -> ok={step['ok']}")
                    else:
                        print(f"\n[Ajan Yanıtı]\n{step['content']}")
            return 0

        if args.command == "medicavet-run":
            results = run_medicavet_department(
                kernel,
                model=args.model,
                ollama_url=args.ollama_url,
                cooldown_seconds=args.cooldown,
            )
            if args.json:
                _print_json(results)
            else:
                for r in results:
                    tb = r.get("thermals_before", {})
                    ta = r.get("thermals_after", {})
                    print(f"=== {r['title']} ({r['actor']}) ===")
                    print(
                        f"Isı: GPU {tb.get('gpu_temp_c')}°C -> {ta.get('gpu_temp_c')}°C | "
                        f"CPU {tb.get('cpu_temp_c')}°C -> {ta.get('cpu_temp_c')}°C "
                        f"(dinlenme: {tb.get('waited_s', 0)}s)"
                    )
                    print(f"Evrak: {r['evrak_path']}")
                    print(r["content"] or "(evrak oluşturulamadı)")
                    print()
            return 0

        if args.command == "medicavet-setup":
            res = setup_medicavet_city(kernel, owner=args.actor, model=args.model)
            if args.json:
                _print_json(res)
            else:
                print(f"Kent A Medicavet binası hazır: {res['building_path']} ({res['floor']})")
                print(f"Saray posta kutusu: {res['palace_mailbox_path']}")
                print(f"Odalar: {', '.join(res['rooms'].keys())}")
                print(f"Personel: {', '.join(s['name'] for s in res['staff'])}")
            return 0

        if args.command == "medicavet-cycle":
            res = run_medicavet_hourly_cycle(
                kernel,
                owner=args.actor,
                provider=args.provider,
                model=args.model,
            )
            if args.json:
                _print_json(res)
            else:
                print(f"Saatlik döngü tamamlandı ({res['provider']}:{res['model']})")
                print(f"Saray posta kutusuna teslim edilen zarf: {res['palace_envelope_name']}")
                picked = res["assistant_pickup"]
                if picked["auto_enabled"]:
                    print(f"Asistan otomatik posta alımı: {len(picked['collected'])} yeni zarf alındı.")
                else:
                    print("Asistan otomatik posta takibi kapalı; zarf posta kutusunda bekliyor.")
            return 0

        if args.command == "medicavet-status":
            res = get_medicavet_city_status(kernel)
            if args.json:
                _print_json(res)
            else:
                print(f"Kurulu: {res['configured']} | Otomatik posta takibi: {res['mail_watch']['auto_enabled']}")
                if res["configured"]:
                    print(f"Bina: {res['building_path']} | Bekleyen zarf: {res['uncollected_count']}/{len(res['mail'])}")
            return 0

        if args.command == "medicavet-watch":
            state = set_mail_watch(kernel.root_dir, enabled=bool(args.on))
            if args.json:
                _print_json(state)
            else:
                print("Otomatik posta takibi:", "AÇIK" if state["auto_enabled"] else "DURDURULDU")
            return 0

        if args.command == "medicavet-import":
            res = import_archive_directory(kernel, args.source_dir, owner=args.actor)
            if args.json:
                _print_json(res)
            else:
                print(f"{res['imported_count']} gerçek belge arşiv dolabına aktarıldı.")
                for item in res["imported"]:
                    print(f"  + {item['folder']}/{item['subfolder']}/{item['name']} ({item['chars']} karakter)")
                for sk in res["skipped"]:
                    print(f"  - atlandı: {sk['file']} ({sk['reason']})")
            return 0

        if args.command == "medicavet-m365-sync":
            from .m365_sync import sync_m365_to_medicavet_archive

            res = sync_m365_to_medicavet_archive(kernel, owner=args.actor)
            if args.json:
                _print_json(res)
            elif not res["configured"]:
                print(res["reason"])
            else:
                print(f"Microsoft 365 senkronizasyonu tamamlandı: {res['imported_count']} belge aktarıldı.")
            return 0

    except (KernelError, OntologyError, NetworkError, OllamaError, apps.AppError, json.JSONDecodeError) as exc:
        if args.json:
            _print_json({"error": str(exc)})
        else:
            print(f"[HATA] {exc}", file=sys.stderr)
        return 1
    finally:
        kernel.close()

    return 0
