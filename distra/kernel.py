"""distRA kernel: flat-backed spatial registry, strict containment, and multi-agent sessions."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from .ontology import NodeType, OntologyError, Role, allowed_children, parse_node_type, validate_containment
from .records import AuditEntry as AuditEntry
from .records import Grant as Grant
from .records import KernelError as KernelError
from .records import Node as Node
from .records import PermissionDeniedError as PermissionDeniedError
from .records import RoomMessage as RoomMessage
from .records import Session as Session
from .records import StaffAgent as StaffAgent
from .records import UnknownNodeError as UnknownNodeError
from .records import (
    _now_iso,
    _row_to_node,
    _row_to_session,
    read_text,
    seconds_since,
    write_text,
)
from .registry import WorldRegistry


class DistraKernel(WorldRegistry):
    """Core distRA engine managing spatial nodes, access and sessions."""

    # ------------------------------------------------------------------
    # Bootstrap & Identity
    # ------------------------------------------------------------------
    def bootstrap_world(
        self,
        *,
        ulke: str = "turkiye",
        arazi: str = "disk0",
        beylik: str = "ana-beylik",
        egemen: str = "hakan",
        saray: str = "saray",
        kat: str = "kat-1",
        oda: str = "ana-oda",
        bolge: str | None = None,
        sehir: str | None = None,
        yonetim_merkezi: str | None = None,
        admin: str | None = None,
    ) -> dict[str, Node]:
        """Create a complete starter hierarchy if it does not yet exist.

        Modern names (#30) are accepted too: ``bolge`` = arazi, ``sehir`` = beylik,
        ``yonetim_merkezi`` = saray, ``admin`` = egemen.
        """
        arazi = bolge or arazi
        beylik = sehir or beylik
        saray = yonetim_merkezi or saray
        egemen = admin or egemen
        ulke_node = self.ensure_node(NodeType.ULKE, ulke, owner=egemen, parent_id=None)
        arazi_node = self.ensure_node(
            NodeType.ARAZI, arazi, owner=egemen, parent_id=ulke_node.id
        )
        beylik_node = self.ensure_node(
            NodeType.BEYLIK, beylik, owner=egemen, parent_id=arazi_node.id
        )
        saray_node = self.ensure_node(
            NodeType.SARAY, saray, owner=egemen, parent_id=beylik_node.id
        )
        kat_node = self.ensure_node(
            NodeType.KAT, kat, owner=egemen, parent_id=saray_node.id
        )
        oda_node = self.ensure_node(
            NodeType.ODA, oda, owner=egemen, parent_id=kat_node.id
        )
        dolap_node = self.ensure_node(
            NodeType.DOLAP, "ana-dolap", owner=egemen, parent_id=oda_node.id
        )
        main_masa = self.ensure_node(NodeType.MASA, "main", owner=egemen, parent_id=oda_node.id)

        # Seed welcoming onboarding items on the sovereign's main desk if empty.
        if not self.list_children(main_masa.id):
            self.write_evrak(
                main_masa.id,
                "distRA-Nedir.txt",
                (
                    "distRA'ya Hoş Geldiniz!\n\n"
                    "Şu an ülkenin egemeninin sarayındaki ana odanın baş masasının (MASA'NIN ÜSTÜ) üzerindesiniz.\n\n"
                    "Şehirde dolaşmak için:\n"
                    "- W A S D ile yürüyün, Shift ile koşun, çevrenize fareyle bakın.\n"
                    "- Koltuğa, belgeye ya da birine bakıp E tuşuna basın veya tıklayın.\n"
                    "- Enter ile yanınızdakilerle konuşun, F ile yer ve belge arayın, B ile eşya ve yapı ekleyin.\n"
                    "- Başka bir şehre duraktaki otobüsle gidilir. M tuşu 2B masaüstünü açar.\n\n"
                    "Bu işletim sisteminde klasör içinde klasör yoktur:\n"
                    "- Ülke -> Arazi (Disk) -> Beylik (Root) -> Saray / Bina (User)\n"
                    "- Kat (Çalışma Alanı) -> Oda (Oturum) -> Masa & Dolap -> Klasör -> Dosya -> Evrak\n\n"
                    "Masadaki 'Sistem-Ayrintilari' mavi klasörünü açıp sistem belgelerini inceleyebilirsiniz."
                ),
                owner=egemen,
            )
            klasor = self.create_node(
                NodeType.KLASOR, "Sistem-Ayrintilari", owner=egemen, parent_id=main_masa.id
            )
            d1 = self.create_node(
                NodeType.DOSYA, "Mimari-ve-Kurallar", owner=egemen, parent_id=klasor.id
            )
            self.write_evrak(
                d1.id,
                "12-Katman-Kurallari.txt",
                (
                    "12 Katmanlı Mekânsal Ontoloji:\n"
                    "1. Hiçbir nesne kendi türünden bir nesneyi içeremez.\n"
                    "2. Bir beylikte en fazla 1 Saray olabilir; birden fazla Bina yapılabilir.\n"
                    "3. Her oturum bir Odadır; boş, masalı veya dolaplı olabilir.\n"
                    "4. Her mekâna yalnızca oraya uyan şeyler eklenebilir; menüler buna göre değişir."
                ),
                owner=egemen,
            )
            d2 = self.create_node(
                NodeType.DOSYA, "AI-Ajan-ve-Yetkiler", owner=egemen, parent_id=klasor.id
            )
            self.write_evrak(
                d2.id,
                "Ajan-Oturum-Rehberi.txt",
                (
                    "AI Ajan ve Yetki Yönetimi:\n"
                    "- İnsanlar ve AI ajanlar aynı odaya katılıp kendi masalarını atabilir.\n"
                    "- Boş bir masada 'Personel al' ile kalıcı ajanlar işe alabilir, ülke/bina/oda yetkilerini\n"
                    "  2B masaüstündeki 'Personel & AI' sekmesinden verebilirsiniz.\n"
                    "- Yerel Ollama veya MCP (stdio) üzerinden ajanları doğrudan bağlayabilirsiniz."
                ),
                owner=egemen,
            )

        return {
            "ulke": ulke_node,
            "arazi": arazi_node,
            "beylik": beylik_node,
            "saray": saray_node,
            "kat": kat_node,
            "oda": oda_node,
            "masa": main_masa,
            "dolap": dolap_node,
        }

    # ------------------------------------------------------------------
    # Node CRUD & Containment Enforcement
    # ------------------------------------------------------------------
    def create_node(
        self,
        node_type: NodeType,
        name: str,
        *,
        owner: str,
        parent_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        create_main_desk: bool = True,
    ) -> Node:
        """Create a new spatial or document node while enforcing all invariants."""
        clean_name = name.strip()
        if not clean_name or "/" in clean_name:
            raise KernelError("İsim boş olamaz ve '/' karakteri içeremez.")

        if self.strict_acl and parent_id is not None:
            self.require_write_access(owner, parent_id)

        meta_json = json.dumps(metadata or {}, ensure_ascii=False)
        now = _now_iso()
        node_id = uuid.uuid4().hex[:12]

        with self._tx() as conn:
            parent_type: NodeType | None = None
            if parent_id is not None:
                parent_row = conn.execute(
                    "SELECT id, node_type FROM nodes WHERE id = ?", (parent_id,)
                ).fetchone()
                if parent_row is None:
                    raise UnknownNodeError(parent_id, "Üst düğüm")
                parent_type = NodeType(parent_row["node_type"])

            validate_containment(node_type, parent_type)

            # Enforce single palace per hegemony (Beylik).
            if node_type == NodeType.SARAY and parent_id is not None:
                existing_saray = conn.execute(
                    "SELECT id, name FROM nodes WHERE parent_id = ? AND node_type = ?",
                    (parent_id, NodeType.SARAY.value),
                ).fetchone()
                if existing_saray is not None:
                    raise OntologyError(
                        f"Bir hegemonyada birden fazla saray olmaz "
                        f"(mevcut saray: '{existing_saray['name']}')."
                    )

            try:
                conn.execute(
                    """
                    INSERT INTO nodes (id, parent_id, node_type, name, owner, metadata, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        node_id,
                        parent_id,
                        node_type.value,
                        clean_name,
                        owner,
                        meta_json,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Bu konumda '{clean_name}' ({node_type.value}) zaten mevcut."
                ) from exc

            # Every room (Oda) automatically gets a 'main' desk (Masa).
            if node_type == NodeType.ODA and create_main_desk:
                conn.execute(
                    """
                    INSERT INTO nodes (id, parent_id, node_type, name, owner, metadata, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        uuid.uuid4().hex[:12],
                        node_id,
                        NodeType.MASA.value,
                        "main",
                        owner,
                        json.dumps({"role": "main"}, ensure_ascii=False),
                        now,
                    ),
                )

            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert row is not None
            self._audit(conn, owner, "create", node_id, f"{node_type.value}:{clean_name}")
            return _row_to_node(row)

    def ensure_node(
        self,
        node_type: NodeType,
        name: str,
        *,
        owner: str,
        parent_id: str | None = None,
    ) -> Node:
        """Return an existing node at (parent_id, node_type, name) or create it."""
        existing = self.get_child_by_name(parent_id, name, node_type)
        if existing is not None:
            return existing
        return self.create_node(node_type, name, owner=owner, parent_id=parent_id)

    def has_node(self, node_id: str) -> bool:
        conn = self._connect_readonly()
        return conn.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone() is not None

    def get_node(self, node_id: str) -> Node:
        conn = self._connect_readonly()
        try:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise UnknownNodeError(node_id)
            return _row_to_node(row)
        finally:
            conn.close()

    def get_child_by_name(
        self,
        parent_id: str | None,
        name: str,
        node_type: NodeType | None = None,
    ) -> Node | None:
        conn = self._connect_readonly()
        try:
            if parent_id is None:
                if node_type is not None:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id IS NULL AND name = ? AND node_type = ?",
                        (name, node_type.value),
                    ).fetchone()
                else:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id IS NULL AND name = ?",
                        (name,),
                    ).fetchone()
            else:
                if node_type is not None:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id = ? AND name = ? AND node_type = ?",
                        (parent_id, name, node_type.value),
                    ).fetchone()
                else:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id = ? AND name = ?",
                        (parent_id, name),
                    ).fetchone()
            return _row_to_node(row) if row is not None else None
        finally:
            conn.close()

    def allowed_children_for(self, parent_id: str | None) -> list[NodeType]:
        """Return the exact node types that can currently be created inside `parent_id`.

        Used by both the shell and future OS/desktop context menus ('Sağ Tık -> Yeni').
        """
        if parent_id is None:
            return list(allowed_children(None))

        parent = self.get_node(parent_id)
        candidates = list(allowed_children(parent.node_type))
        if parent.node_type == NodeType.BEYLIK and NodeType.SARAY in candidates:
            has_saray = any(
                c.node_type == NodeType.SARAY for c in self.list_children(parent.id)
            )
            if has_saray:
                candidates.remove(NodeType.SARAY)
        return candidates

    def home_country(self) -> Node | None:
        """The country of the city that one sees: the first with a land in it, for a land can move to another country."""
        countries = self.list_children(None, NodeType.ULKE)
        return next((c for c in countries if self.list_children(c.id, NodeType.ARAZI)), countries[0] if countries else None)

    def list_children(
        self, parent_id: str | None, node_type: NodeType | None = None
    ) -> list[Node]:
        """By type and name. Only countries, lands, floors and rooms come in the order in which they were made.

        So home is the first land, an upper floor lies above the lower ones, and a new room is the last of its row.
        """
        conn = self._connect_readonly()
        try:
            if parent_id is None:
                query = "SELECT * FROM nodes WHERE parent_id IS NULL"
                params: tuple[Any, ...] = ()
            else:
                query = "SELECT * FROM nodes WHERE parent_id = ?"
                params = (parent_id,)

            if node_type is not None:
                query += " AND node_type = ?"
                params = (*params, node_type.value)

            query += " ORDER BY node_type, CASE WHEN node_type IN ('ulke', 'arazi', 'kat', 'oda') THEN rowid END, name"
            rows = conn.execute(query, params).fetchall()
            return [_row_to_node(r) for r in rows]
        finally:
            conn.close()

    def creation_order(self, *types: NodeType) -> dict[str, int]:
        """The ids of all nodes of these types; the newer a node, the larger its number."""
        marks = ",".join("?" * len(types))
        rows = self._connect_readonly().execute(
            f"SELECT rowid, id FROM nodes WHERE node_type IN ({marks})", [t.value for t in types])
        return {row["id"]: row["rowid"] for row in rows}

    def count_nodes(self) -> tuple[int, int]:
        """How many nodes there are and the number of the newest: a cheap look whether any program changed the world."""
        conn = self._connect_readonly()
        count, newest = conn.execute("SELECT count(*), coalesce(max(rowid), 0) FROM nodes").fetchone()
        return count, newest

    def nodes_after(self, number: int, *, limit: int) -> list[str]:
        """Ids of the nodes created after the one with this number (see `count_nodes`)."""
        conn = self._connect_readonly()
        return [row["id"] for row in conn.execute("SELECT id FROM nodes WHERE rowid > ? ORDER BY rowid LIMIT ?", (number, limit))]

    def list_nodes_by_type(
        self, node_type: NodeType, *, ancestor_id: str | None = None
    ) -> list[Node]:
        """Return all nodes matching `node_type`, optionally scoped under `ancestor_id`."""
        conn = self._connect_readonly()
        try:
            if ancestor_id is None:
                rows = conn.execute(
                    "SELECT * FROM nodes WHERE node_type = ? ORDER BY created_at, name",
                    (node_type.value,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    WITH RECURSIVE sub(id) AS (
                        SELECT id FROM nodes WHERE id = ?
                        UNION ALL
                        SELECT n.id FROM nodes n
                        JOIN sub s ON n.parent_id = s.id
                    )
                    SELECT n.* FROM nodes n
                    JOIN sub s ON n.id = s.id
                    WHERE n.node_type = ?
                    ORDER BY n.created_at, n.name
                    """,
                    (ancestor_id, node_type.value),
                ).fetchall()
            return [_row_to_node(r) for r in rows]
        finally:
            conn.close()

    def get_ancestors(self, node_id: str) -> list[Node]:
        """Return path from root (Ulke) down to `node_id`."""
        chain: list[Node] = []
        current_id: str | None = node_id
        conn = self._connect_readonly()
        try:
            while current_id is not None:
                row = conn.execute(
                    "SELECT * FROM nodes WHERE id = ?", (current_id,)
                ).fetchone()
                if row is None:
                    raise UnknownNodeError(current_id)
                node = _row_to_node(row)
                chain.append(node)
                current_id = node.parent_id
        finally:
            conn.close()
        chain.reverse()
        return chain

    def format_path(self, node_id: str) -> str:
        ancestors = self.get_ancestors(node_id)
        return "/" + "/".join(f"{n.node_type.value}:{n.name}" for n in ancestors)

    def resolve_path(self, path_expr: str, current_id: str | None = None) -> Node:
        """Resolve an absolute (/ulke/arazi/...) or relative path expression.

        Segments may be `name` or `type:name` (e.g. `ulke:turkiye` or `turkiye`).
        """
        raw = path_expr.strip()
        if not raw or raw == "/":
            roots = self.list_children(None)
            if not roots:
                raise KernelError("Henüz hiçbir ülke tanımlanmamış.")
            return roots[0]

        if raw.startswith("/"):
            cursor_id: str | None = None
            parts = [p for p in raw.split("/") if p]
        else:
            cursor_id = current_id
            parts = [p for p in raw.split("/") if p]

        node: Node | None = None
        for part in parts:
            if part == ".":
                if cursor_id is None:
                    raise KernelError("Kök dizinde '.' çözülemez.")
                node = self.get_node(cursor_id)
                continue
            if part == "..":
                if cursor_id is None:
                    raise KernelError("Zaten en üst düzeydesiniz.")
                cur = self.get_node(cursor_id)
                cursor_id = cur.parent_id
                node = self.get_node(cursor_id) if cursor_id is not None else None
                continue

            if ":" in part:
                type_str, name = part.split(":", 1)
                try:
                    ntype = parse_node_type(type_str)
                except OntologyError as exc:
                    raise KernelError(f"Bilinmeyen düğüm tipi: {type_str}") from exc
                match = self.get_child_by_name(cursor_id, name, ntype)
            else:
                matches = [
                    c for c in self.list_children(cursor_id) if c.name == part
                ]
                if len(matches) > 1:
                    types = ", ".join(m.node_type.value for m in matches)
                    raise KernelError(
                        f"'{part}' adı birden fazla tipte var ({types}); "
                        f"'{matches[0].node_type.value}:{part}' şeklinde belirtin."
                    )
                match = matches[0] if matches else None

            if match is None:
                raise KernelError(f"Konum bulunamadı: '{part}'")
            cursor_id = match.id
            node = match

        if node is None:
            raise KernelError(f"Yol çözülemedi: '{path_expr}'")
        return node

    def rename_node(
        self, node_id: str, new_name: str, *, actor: str | None = None
    ) -> Node:
        """Rename a spatial or document node while enforcing uniqueness and ACL."""
        clean_name = new_name.strip()
        if not clean_name or "/" in clean_name:
            raise KernelError("Yeni isim boş olamaz ve '/' karakteri içeremez.")
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)

        with self._tx() as conn:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise UnknownNodeError(node_id, "Yeniden adlandırılacak düğüm")
            old_path = self.format_path(node_id)
            try:
                conn.execute(
                    "UPDATE nodes SET name = ? WHERE id = ?", (clean_name, node_id)
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Bu konumda '{clean_name}' ({row['node_type']}) zaten mevcut."
                ) from exc
            self._audit(
                conn,
                actor or row["owner"],
                "rename",
                node_id,
                f"{row['name']} -> {clean_name}",
            )
            self._staff_stay(conn, old_path, self.format_path(node_id))
            updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    @staticmethod
    def _staff_stay(conn: sqlite3.Connection, old_path: str, new_path: str) -> None:
        """The staff know their room by its path. This one, with everything below it, is another one now."""
        conn.execute(
            "UPDATE staff_agents SET oda_path = ? || substr(oda_path, ?) WHERE oda_path = ? OR substr(oda_path, 1, ?) = ?",
            (new_path, len(old_path) + 1, old_path, len(old_path) + 1, old_path + "/"),
        )

    def update_node_metadata(
        self,
        node_id: str,
        patch: dict[str, Any],
        *,
        actor: str | None = None,
        merge: bool = True,
    ) -> Node:
        """Update or merge JSON metadata on a node while enforcing ACL."""
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)

        with self._tx() as conn:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise UnknownNodeError(node_id, "Güncellenecek düğüm")
            current_meta = json.loads(row["metadata"]) if merge else {}
            if not isinstance(current_meta, dict):
                current_meta = {}
            new_meta = {**current_meta, **patch} if merge else dict(patch)
            conn.execute(
                "UPDATE nodes SET metadata = ? WHERE id = ?",
                (json.dumps(new_meta, ensure_ascii=False), node_id),
            )
            self._audit(
                conn,
                actor or row["owner"],
                "update_metadata",
                node_id,
                f"{row['node_type']}:{row['name']}",
            )
            updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    def move_node(self, node_id: str, new_parent_id: str, *, name: str | None = None) -> Node:
        """Move a node to a new parent, where it may get another `name`, while enforcing all spatial invariants.

        There it is the newest: a room is the last of its row, and other programs see that something has changed.
        """
        with self._tx() as conn:
            node_row = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            if node_row is None:
                raise UnknownNodeError(node_id, "Taşınacak düğüm")
            node_type = NodeType(node_row["node_type"])

            parent_row = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (new_parent_id,)
            ).fetchone()
            if parent_row is None:
                raise UnknownNodeError(new_parent_id, "Hedef konum")
            parent_type = NodeType(parent_row["node_type"])

            validate_containment(node_type, parent_type)

            if node_type == NodeType.SARAY:
                existing_saray = conn.execute(
                    "SELECT id, name FROM nodes WHERE parent_id = ? AND node_type = ? AND id != ?",
                    (new_parent_id, NodeType.SARAY.value, node_id),
                ).fetchone()
                if existing_saray is not None:
                    raise OntologyError(
                        f"Hedef hegemonyada zaten saray var ('{existing_saray['name']}')."
                    )

            name = name or node_row["name"]
            old_path = self.format_path(node_id)
            try:
                conn.execute(
                    "UPDATE nodes SET parent_id = ?, name = ? WHERE id = ?",
                    (new_parent_id, name, node_id),
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Hedef konumda '{name}' ({node_type.value}) zaten var."
                ) from exc
            if new_parent_id != node_row["parent_id"]:
                conn.execute("UPDATE nodes SET rowid = (SELECT max(rowid) + 1 FROM nodes) WHERE id = ?", (node_id,))
            self._staff_stay(conn, old_path, self.format_path(node_id))

            updated = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    def relocate_land(self, arazi_id: str, target_ulke_name: str, *, owner: str) -> Node:
        """Relocate an Arazi (hard disk) to another Ulke (network sovereignty)."""
        ulke_node = self.ensure_node(
            NodeType.ULKE, target_ulke_name, owner=owner, parent_id=None
        )
        return self.move_node(arazi_id, ulke_node.id)

    def delete_node(self, node_id: str, *, actor: str | None = None) -> int:
        """Delete a node and its descendants, removing any flat evrak blobs."""
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)
        with self._tx() as conn:
            target = conn.execute(
                "SELECT id FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            if target is None:
                raise UnknownNodeError(node_id, "Silinecek düğüm")

            # Collect all descendants before cascade delete.
            rows = conn.execute(
                """
                WITH RECURSIVE sub(id, node_type) AS (
                    SELECT id, node_type FROM nodes WHERE id = ?
                    UNION ALL
                    SELECT n.id, n.node_type FROM nodes n
                    JOIN sub s ON n.parent_id = s.id
                )
                SELECT id, node_type FROM sub
                """,
                (node_id,),
            ).fetchall()
            conn.execute("DELETE FROM nodes WHERE id = ?", (node_id,))
            self._local.gone += [self.evrak_dir / f"{r['id']}.dat" for r in rows if r["node_type"] == NodeType.EVRAK.value]
        return len(rows)

    # ------------------------------------------------------------------
    # Evrak (Flat Blob Store)
    # ------------------------------------------------------------------
    def require_new(self, parent_id: str, name: str) -> None:
        """For whoever makes a new document: `write_evrak` writes over one of the same name."""
        if self.get_child_by_name(parent_id, name, NodeType.EVRAK) is not None:
            raise KernelError(f"Burada '{name}' adında bir belge var. Başka bir ad verin.")

    def write_evrak(
        self,
        parent_id: str,
        name: str,
        content: str,
        *,
        owner: str,
        metadata: dict[str, Any] | None = None,
    ) -> Node:
        """Create or update an Evrak inside a Dosya or directly on a Masa."""
        with self._tx() as conn:
            parent = self.get_node(parent_id)
            validate_containment(NodeType.EVRAK, parent.node_type)

            byte_len = len(content.encode("utf-8"))
            existing = self.get_child_by_name(parent_id, name, NodeType.EVRAK)
            if existing is None:
                init_meta = {**(metadata or {}), "bytes": byte_len}
                evrak_node = self.create_node(
                    NodeType.EVRAK,
                    name,
                    owner=owner,
                    parent_id=parent_id,
                    metadata=init_meta,
                )
            else:
                if self.strict_acl:
                    self.require_write_access(owner, existing.id)
                merged_meta = {**existing.metadata, **(metadata or {}), "bytes": byte_len}
                conn.execute(
                    "UPDATE nodes SET metadata = ? WHERE id = ?",
                    (
                        json.dumps(merged_meta, ensure_ascii=False),
                        existing.id,
                    ),
                )
                evrak_node = self.get_node(existing.id)

            # Last, because the text does not come back when the rest is taken back.
            write_text(self.evrak_dir / f"{evrak_node.id}.dat", content)
        return evrak_node

    def read_evrak(self, evrak_id: str) -> str:
        node = self.get_node(evrak_id)
        if node.node_type != NodeType.EVRAK:
            raise KernelError(f"'{node.name}' bir evrak değil ({node.node_type.value}).")
        return read_text(self.evrak_dir / f"{node.id}.dat")

    # ------------------------------------------------------------------
    # Sessions & Multi-Agent Room Presence (Oda = Oturum)
    # ------------------------------------------------------------------
    def join_room(
        self,
        oda_id: str,
        *,
        actor: str,
        actor_kind: str = "human",
        masa_name: str | None = "main",
        create_masa: bool = False,
    ) -> Session:
        """Enter a room (Oda = Oturum) and sit at a desk (Masa), optionally creating one."""
        if actor_kind not in ("human", "agent", "visitor"):
            raise KernelError("actor_kind 'human', 'agent' veya 'visitor' olmalıdır.")

        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError(
                f"Oturum yalnızca bir 'oda' içinde açılabilir ('{oda.node_type.value}' değil)."
            )
        if self.strict_acl:
            self.require_room_access(actor, oda_id)

        masa = self.get_child_by_name(oda_id, masa_name, NodeType.MASA) if masa_name else None
        if masa is None and masa_name == "main" and not create_masa:
            # The first desk of a room is called that until somebody renames it or carries it away. Then another one will do.
            masa = next(iter(self.list_children(oda_id, NodeType.MASA)), None)
        if masa is None:
            if create_masa and masa_name:
                masa = self.create_node(
                    NodeType.MASA,
                    masa_name,
                    owner=actor,
                    parent_id=oda_id,
                    metadata={"kind": actor_kind},
                )
            elif actor_kind == "visitor":
                masa = None
            else:
                raise KernelError(f"Odada '{masa_name}' masası bulunamadı.")

        masa_id = masa.id if masa is not None else None
        now = _now_iso()
        session_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT * FROM sessions WHERE oda_id = ? AND actor = ?",
                (oda_id, actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """
                    UPDATE sessions
                    SET actor_kind = ?, masa_id = ?, status = 'active', joined_at = ?, last_seen = ?
                    WHERE id = ?
                    """,
                    (actor_kind, masa_id, self._here_since(existing, now), now, existing["id"]),
                )
                sid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO sessions (id, oda_id, actor, actor_kind, masa_id, status, joined_at, last_seen)
                    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (session_id, oda_id, actor, actor_kind, masa_id, now, now),
                )
                sid = session_id

            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
            assert row is not None
            return _row_to_session(row)

    def leave_room(self, oda_id: str, actor: str) -> None:
        with self._tx() as conn:
            conn.execute(
                "UPDATE sessions SET status = 'left', last_seen = ? WHERE oda_id = ? AND actor = ?",
                (_now_iso(), oda_id, actor),
            )

    def list_room_sessions(self, oda_id: str, *, active_only: bool = True) -> list[Session]:
        conn = self._connect_readonly()
        try:
            if active_only:
                rows = conn.execute(
                    "SELECT * FROM sessions WHERE oda_id = ? AND status = 'active' ORDER BY joined_at",
                    (oda_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM sessions WHERE oda_id = ? ORDER BY joined_at",
                    (oda_id,),
                ).fetchall()
            return [_row_to_session(r) for r in rows]
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Live presence (humans walking around & remote visitors)
    # ------------------------------------------------------------------
    PRESENCE_TTL_SECONDS = 45.0

    def move_presence(self, oda_id: str | None, *, actor: str, actor_kind: str = "human") -> Session | None:
        """Place ``actor`` in ``oda_id`` (or nowhere when ``None``) and refresh its heartbeat.

        Any other active session of the same actor and kind is closed, so a walking
        person is only ever in one room. Agents keep using :meth:`join_room`.
        Callers are responsible for venue rules; strict Room ACL is enforced here.
        """
        if actor_kind not in ("human", "visitor"):
            raise KernelError("Canlı konum yalnızca 'human' veya 'visitor' için tutulur.")
        actor = (actor or "").strip()
        if not actor:
            raise KernelError("actor gerekli")
        if oda_id is not None:
            oda = self.get_node(oda_id)
            if oda.node_type != NodeType.ODA:
                raise KernelError("Canlı konum yalnızca bir 'oda' olabilir.")
            if self.strict_acl:
                self.require_room_access(actor, oda_id)
        now = _now_iso()
        with self._tx() as conn:
            conn.execute(
                """
                UPDATE sessions SET status = 'left', last_seen = ?
                WHERE actor = ? AND actor_kind = ? AND status = 'active' AND (? IS NULL OR oda_id != ?)
                """,
                (now, actor, actor_kind, oda_id, oda_id),
            )
            if oda_id is None:
                return None
            existing = conn.execute(
                "SELECT * FROM sessions WHERE oda_id = ? AND actor = ?",
                (oda_id, actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE sessions SET actor_kind = ?, status = 'active', joined_at = ?, last_seen = ? WHERE id = ?",
                    (actor_kind, self._here_since(existing, now), now, existing["id"]),
                )
                sid = existing["id"]
            else:
                sid = uuid.uuid4().hex[:12]
                conn.execute(
                    """
                    INSERT INTO sessions (id, oda_id, actor, actor_kind, masa_id, status, joined_at, last_seen)
                    VALUES (?, ?, ?, ?, NULL, 'active', ?, ?)
                    """,
                    (sid, oda_id, actor, actor_kind, now, now),
                )
            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
            assert row is not None
            return _row_to_session(row)

    def touch_presence(self, actor: str, actor_kind: str) -> None:
        """Refresh the heartbeat of a connected person without moving them. A session that timed out stays so."""
        now = datetime.now(UTC)
        oldest = now - timedelta(seconds=self.PRESENCE_TTL_SECONDS)
        with self._tx() as conn:
            conn.execute(
                """
                UPDATE sessions SET last_seen = ?
                WHERE actor = ? AND actor_kind = ? AND status = 'active' AND last_seen >= ?
                """,
                (now.isoformat(timespec="seconds"), actor, actor_kind, oldest.isoformat(timespec="seconds")),
            )

    @classmethod
    def session_is_live(cls, session: Session, *, now: datetime | None = None) -> bool:
        """Agents are always shown; humans/visitors only while their heartbeat is fresh."""
        if session.status != "active":
            return False
        return session.actor_kind == "agent" or seconds_since(session.last_seen, now) <= cls.PRESENCE_TTL_SECONDS

    @classmethod
    def _here_since(cls, row: sqlite3.Row, now: str) -> str:
        """When this stay in the room began, for somebody who enters it now: the same row serves every visit."""
        return str(row["joined_at"]) if cls.session_is_live(_row_to_session(row)) else now

    def list_live_presence(self) -> dict[str, list[Session]]:
        """Return live sessions grouped by room id (see :meth:`session_is_live`)."""
        conn = self._connect_readonly()
        rows = conn.execute("SELECT * FROM sessions WHERE status = 'active' ORDER BY joined_at").fetchall()
        now = datetime.now(UTC)
        out: dict[str, list[Session]] = {}
        for r in rows:
            s = _row_to_session(r)
            if self.session_is_live(s, now=now):
                out.setdefault(s.oda_id, []).append(s)
        return out

    # ------------------------------------------------------------------
    # Permissions, Sovereignty Grants & Audit Log
    # ------------------------------------------------------------------
    def _audit(
        self,
        conn: sqlite3.Connection,
        actor: str,
        action: str,
        target_id: str | None,
        details: str = "",
    ) -> None:
        conn.execute(
            """
            INSERT INTO audit_log (timestamp, actor, action, target_id, details)
            VALUES (?, ?, ?, ?, ?)
            """,
            (_now_iso(), actor, action, target_id, details),
        )

    def list_audit_log(self, limit: int = 50) -> list[AuditEntry]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            return [
                AuditEntry(
                    id=r["id"],
                    timestamp=r["timestamp"],
                    actor=r["actor"],
                    action=r["action"],
                    target_id=r["target_id"],
                    details=r["details"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def effective_role(self, actor: str, node_id: str) -> Role | None:
        """Compute the highest effective Role `actor` holds on `node_id` via ownership or grants."""
        ancestors = self.get_ancestors(node_id)
        rank = {
            Role.ZIYARETCI: 1,
            Role.ESYA_SAHIBI: 2,
            Role.SAHIP: 3,
            Role.EGEMEN: 4,
        }
        best: Role | None = None

        conn = self._connect_readonly()
        try:
            for anc in ancestors:
                if anc.owner == actor:
                    cand = (
                        Role.EGEMEN
                        if anc.node_type in (NodeType.BEYLIK, NodeType.ARAZI, NodeType.ULKE)
                        else Role.SAHIP
                    )
                    if best is None or rank[cand] > rank[best]:
                        best = cand

                row = conn.execute(
                    "SELECT role FROM grants WHERE node_id = ? AND actor = ?",
                    (anc.id, actor),
                ).fetchone()
                if row is not None:
                    cand = Role(row["role"])
                    if best is None or rank[cand] > rank[best]:
                        best = cand
        finally:
            conn.close()
        return best

    def can_write(self, actor: str, node_id: str) -> bool:
        """Whether `actor` may change `node_id` and what is in it. Without `strict_acl` everybody may."""
        return not self.strict_acl or self.effective_role(actor, node_id) not in (None, Role.ZIYARETCI)

    def require_write_access(self, actor: str, node_id: str) -> Role:
        """Ensure `actor` has write permission on `node_id`."""
        role = self.effective_role(actor, node_id)
        if role is None or role == Role.ZIYARETCI:
            raise PermissionDeniedError(
                f"'{actor}' bu konumda yazma/değiştirme yetkisine sahip değil."
            )
        return role

    def find_parent_building(self, node_id: str) -> Node | None:
        """Return the enclosing BINA or SARAY node for `node_id` (or `node_id` itself)."""
        for anc in reversed(self.get_ancestors(node_id)):
            if anc.node_type in (NodeType.BINA, NodeType.SARAY):
                return anc
        return None

    def get_public_profile(self, node_id: str) -> dict[str, Any] | None:
        """Return the `public_profile` dictionary on a building (or enclosing building), if any."""
        bnode = self.find_parent_building(node_id)
        if bnode is None:
            return None
        prof = (bnode.metadata or {}).get("public_profile")
        return prof if isinstance(prof, dict) else None

    def is_staff_only_room(self, node_id: str) -> bool:
        """Return True if `node_id` or any ancestor is marked `staff_only` or `private_archive`."""
        for anc in self.get_ancestors(node_id):
            meta = anc.metadata or {}
            if meta.get("staff_only") or meta.get("private_archive"):
                return True
        return False

    def is_actor_muted(self, actor: str, node_id: str) -> bool:
        """Return True if `actor` is muted in the enclosing public venue."""
        prof = self.get_public_profile(node_id)
        if prof is None:
            return False
        muted = prof.get("muted_actors") or []
        return actor in muted

    def is_actor_banned(self, actor: str, node_id: str) -> bool:
        """Return True if `actor` has been sent out of the enclosing house."""
        return actor in ((self.get_public_profile(node_id) or {}).get("banned_actors") or [])

    def can_read(self, actor: str, node_id: str) -> bool:
        """Evaluate whether `actor` may read/inspect `node_id` honoring staff_only, bans, grants, and public venues."""
        ancestors = self.get_ancestors(node_id)
        target = ancestors[-1]
        role = self.effective_role(actor, node_id)

        # Staff-only / private archive isolation: never open to public guests or building-level ZIYARETCI.
        restricted_anc = next(
            (
                a
                for a in reversed(ancestors)
                if (a.metadata or {}).get("staff_only") or (a.metadata or {}).get("private_archive")
            ),
            None,
        )
        if restricted_anc is not None:
            if role in (Role.EGEMEN, Role.SAHIP, Role.ESYA_SAHIBI):
                return True
            if role == Role.ZIYARETCI:
                # Only allow ZIYARETCI if granted directly at/below the restricted room itself, never from parent building.
                room_level_role = self._direct_grant_role(actor, restricted_anc.id)
                return room_level_role in (Role.ZIYARETCI, Role.ESYA_SAHIBI, Role.SAHIP, Role.EGEMEN)
            return False

        # Banned visitor on a public venue
        prof = self.get_public_profile(node_id)
        if prof is not None and actor in (prof.get("banned_actors") or []):
            if role not in (Role.EGEMEN, Role.SAHIP):
                return False

        if role in (Role.EGEMEN, Role.SAHIP, Role.ESYA_SAHIBI, Role.ZIYARETCI):
            return True

        # Public venue access (cafe, library, etc.)
        if prof is not None:
            access = str(prof.get("access", "closed"))
            if access == "closed":
                return False
            if access == "invited" and actor not in (prof.get("invited_actors") or []):
                return False
            if prof.get("kind") == "library" and target.node_type == NodeType.EVRAK:
                return bool((target.metadata or {}).get("published"))
            return True

        return False

    def _direct_grant_role(self, actor: str, node_id: str) -> Role | None:
        conn = self._connect_readonly()
        try:
            row = conn.execute(
                "SELECT role FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, actor),
            ).fetchone()
            return Role(row["role"]) if row is not None else None
        finally:
            conn.close()

    def require_read_access(self, actor: str, node_id: str) -> None:
        """Enforce read/visit permission on `node_id` when `strict_acl` is enabled."""
        if self.strict_acl and not self.can_read(actor, node_id):
            raise PermissionDeniedError(
                f"'{actor}' bu kaynağa okuma/erişim yetkisine sahip değil."
            )

    def can_enter_room(self, actor: str, oda_id: str) -> bool:
        """Return True if `oda_id` is a room and `actor` is allowed to enter it."""
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            return False
        return self.can_read(actor, oda_id)

    def require_room_access(self, actor: str, oda_id: str) -> None:
        """Ensure `actor` can enter room `oda_id` when `strict_acl` is enabled."""
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError("Geçerli bir 'oda' düğümü gerekli.")
        if self.strict_acl and not self.can_enter_room(actor, oda_id):
            raise PermissionDeniedError(
                "Bu odaya girme yetkiniz yok."          # without its name: guests may ask with any id
            )

    def grant_access(
        self,
        node_id: str,
        target_actor: str,
        role: Role,
        *,
        by_actor: str,
    ) -> Grant:
        """Grant `role` on `node_id` to `target_actor`."""
        node = self.get_node(node_id)
        if self.strict_acl:
            caller_role = self.effective_role(by_actor, node_id)
            if caller_role not in (Role.EGEMEN, Role.SAHIP):
                raise PermissionDeniedError(
                    f"'{by_actor}' '{node.name}' üzerinde yetki dağıtma hakkına sahip değil."
                )

        now = _now_iso()
        grant_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT id FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, target_actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE grants SET role = ?, granted_by = ?, created_at = ? WHERE id = ?",
                    (role.value, by_actor, now, existing["id"]),
                )
                gid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO grants (id, node_id, actor, role, granted_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (grant_id, node_id, target_actor, role.value, by_actor, now),
                )
                gid = grant_id
            self._audit(
                conn,
                by_actor,
                "grant",
                node_id,
                f"{target_actor} -> {role.value}",
            )
            row = conn.execute("SELECT * FROM grants WHERE id = ?", (gid,)).fetchone()
            assert row is not None
            return Grant(
                id=row["id"],
                node_id=row["node_id"],
                actor=row["actor"],
                role=Role(row["role"]),
                granted_by=row["granted_by"],
                created_at=row["created_at"],
            )

    def revoke_access(self, node_id: str, target_actor: str, *, by_actor: str) -> bool:
        if self.strict_acl:
            caller_role = self.effective_role(by_actor, node_id)
            if caller_role not in (Role.EGEMEN, Role.SAHIP):
                raise PermissionDeniedError(
                    f"'{by_actor}' yetki geri alma hakkına sahip değil."
                )
        with self._tx() as conn:
            cur = conn.execute(
                "DELETE FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, target_actor),
            )
            self._audit(conn, by_actor, "revoke", node_id, target_actor)
            return cur.rowcount > 0

    def list_grants(self, node_id: str) -> list[Grant]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM grants WHERE node_id = ? ORDER BY created_at",
                (node_id,),
            ).fetchall()
            return [
                Grant(
                    id=r["id"],
                    node_id=r["node_id"],
                    actor=r["actor"],
                    role=Role(r["role"]),
                    granted_by=r["granted_by"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def transfer_governance(self, sehir_id: str, new_admin: str, *, by_actor: str) -> Node:
        """Modern name (#30) for :meth:`transfer_crown`: hand a city over to a new administrator."""
        return self.transfer_crown(sehir_id, new_admin, by_actor=by_actor)

    def transfer_crown(
        self, beylik_id: str, new_egemen: str, *, by_actor: str
    ) -> Node:
        """Transfer sovereignty (taç devri) of a Beylik to `new_egemen`."""
        beylik = self.get_node(beylik_id)
        if beylik.node_type != NodeType.BEYLIK:
            raise KernelError("Taç devri yalnızca bir 'beylik' üzerinde yapılabilir.")
        if self.strict_acl and beylik.owner != by_actor:
            if self.effective_role(by_actor, beylik_id) != Role.EGEMEN:
                raise PermissionDeniedError(
                    f"'{by_actor}' bu beyliğin tacını devretme yetkisine sahip değil."
                )
        with self._tx() as conn:
            conn.execute(
                "UPDATE nodes SET owner = ? WHERE id = ?", (new_egemen, beylik_id)
            )
            self._audit(
                conn,
                by_actor,
                "transfer_crown",
                beylik_id,
                f"{beylik.owner} -> {new_egemen}",
            )
        return self.get_node(beylik_id)

    # ------------------------------------------------------------------
    # Room Message Board & Task Queue (Human + AI Agent Collaboration)
    # ------------------------------------------------------------------
    def post_room_message(
        self,
        oda_id: str,
        *,
        actor: str,
        content: str,
        actor_kind: str = "human",
        kind: str = "note",
    ) -> RoomMessage:
        """Post a note or task on a room's shared board."""
        if kind not in ("note", "task", "done"):
            raise KernelError("Mesaj türü 'note', 'task' veya 'done' olmalıdır.")
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError("Mesaj panosu yalnızca bir 'oda' içinde bulunur.")

        msg_id = uuid.uuid4().hex[:12]
        now = _now_iso()
        with self._tx() as conn:
            conn.execute(
                """
                INSERT INTO room_messages (id, oda_id, actor, actor_kind, kind, content, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (msg_id, oda_id, actor, actor_kind, kind, content, now),
            )
            self._audit(conn, actor, f"board_{kind}", oda_id, content[:120])
        return RoomMessage(
            id=msg_id,
            oda_id=oda_id,
            actor=actor,
            actor_kind=actor_kind,
            kind=kind,
            content=content,
            created_at=now,
        )

    def list_room_messages(self, oda_id: str, limit: int = 50) -> list[RoomMessage]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM room_messages WHERE oda_id = ? ORDER BY created_at DESC LIMIT ?",
                (oda_id, limit),
            ).fetchall()
            return [
                RoomMessage(
                    id=r["id"],
                    oda_id=r["oda_id"],
                    actor=r["actor"],
                    actor_kind=r["actor_kind"],
                    kind=r["kind"],
                    content=r["content"],
                    created_at=r["created_at"],
                )
                for r in reversed(rows)
            ]
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Persistent AI Staff Registry
    # ------------------------------------------------------------------
    def save_staff_agent(
        self,
        *,
        name: str,
        title: str,
        model: str,
        oda_path: str,
        masa_name: str,
        task_prompt: str,
        ollama_url: str = "http://127.0.0.1:11434",
        by_actor: str = "egemen",
    ) -> StaffAgent:
        clean_name = name.strip()
        if not clean_name:
            raise KernelError("Personel adı boş olamaz.")
        now = _now_iso()
        agent_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT id FROM staff_agents WHERE name = ?", (clean_name,)
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """
                    UPDATE staff_agents
                    SET title = ?, model = ?, ollama_url = ?, oda_path = ?, masa_name = ?, task_prompt = ?
                    WHERE id = ?
                    """,
                    (title, model, ollama_url, oda_path, masa_name, task_prompt, existing["id"]),
                )
                aid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO staff_agents (id, name, title, model, ollama_url, oda_path, masa_name, task_prompt, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (agent_id, clean_name, title, model, ollama_url, oda_path, masa_name, task_prompt, now),
                )
                aid = agent_id
            self._audit(conn, by_actor, "save_staff", aid, f"{clean_name} ({model})")
            row = conn.execute("SELECT * FROM staff_agents WHERE id = ?", (aid,)).fetchone()
            assert row is not None
            return StaffAgent(
                id=row["id"],
                name=row["name"],
                title=row["title"],
                model=row["model"],
                ollama_url=row["ollama_url"],
                oda_path=row["oda_path"],
                masa_name=row["masa_name"],
                task_prompt=row["task_prompt"],
                created_at=row["created_at"],
            )

    def list_staff_agents(self) -> list[StaffAgent]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute("SELECT * FROM staff_agents ORDER BY created_at").fetchall()
            return [
                StaffAgent(
                    id=r["id"],
                    name=r["name"],
                    title=r["title"],
                    model=r["model"],
                    ollama_url=r["ollama_url"],
                    oda_path=r["oda_path"],
                    masa_name=r["masa_name"],
                    task_prompt=r["task_prompt"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def get_staff_agent(self, name: str) -> StaffAgent:
        conn = self._connect_readonly()
        try:
            row = conn.execute("SELECT * FROM staff_agents WHERE name = ?", (name,)).fetchone()
            if row is None:
                raise KernelError(f"Kayıtlı personel bulunamadı: {name}")
            return StaffAgent(
                id=row["id"],
                name=row["name"],
                title=row["title"],
                model=row["model"],
                ollama_url=row["ollama_url"],
                oda_path=row["oda_path"],
                masa_name=row["masa_name"],
                task_prompt=row["task_prompt"],
                created_at=row["created_at"],
            )
        finally:
            conn.close()

    def delete_staff_agent(self, name: str, *, by_actor: str = "egemen") -> bool:
        with self._tx() as conn:
            cur = conn.execute("DELETE FROM staff_agents WHERE name = ?", (name,))
            self._audit(conn, by_actor, "delete_staff", None, name)
            return cur.rowcount > 0
