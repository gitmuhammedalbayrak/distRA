from __future__ import annotations

import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.network import DistraNetClient, DistraNetServer, NetworkError
from distra.paper import (
    add_suggestion,
    create_table_notebook,
    read_paper_doc,
    resolve_suggestion,
    upsert_table_row,
)
from distra.public_spaces import (
    create_cafe_venue,
    create_library_venue,
    publish_book,
    unpublish_book,
)
from distra.realtime import RoomRealtimeHub
from distra.travel import add_route, embark_travel, get_travel_state, return_from_travel


def _http_get_text(url: str) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(url, timeout=5.0) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8")


class TestTwoNodeStabilizationAndPerf(unittest.TestCase):
    def test_two_node_notebook_publish_travel_disconnect_restart_and_unpublish(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            root_a = Path(tmp) / "host_a"
            root_b = Path(tmp) / "host_b"

            k_a = DistraKernel(root_a, strict_acl=True)
            world_a = k_a.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")
            lib_a = create_library_venue(k_a, name="merkez-kutuphane", access="open", owner="alice")
            cafe_a = create_cafe_venue(k_a, name="galata-kafe", access="open", owner="alice")

            # 1. Host A creates Table Notebook, rejects first AI suggestion, approves second
            ev_node, doc = create_table_notebook(
                k_a,
                world_a["masa"].id,
                "butce-defteri.json",
                owner="alice",
                title="Bütçe Defteri",
                columns=[
                    {"key": "item", "label": "Kalem", "type": "text", "required": True},
                    {"key": "unit_price", "label": "Birim Fiyat", "type": "number"},
                ],
            )
            doc = upsert_table_row(
                k_a,
                ev_node.id,
                1,
                actor="alice",
                cells={"item": "Sunucu", "unit_price": 100},
            )
            row_id = doc["pages"][0]["rows"][0]["id"]
            doc = add_suggestion(
                k_a,
                ev_node.id,
                actor="alice",
                page_no=1,
                row_id=row_id,
                col_key="unit_price",
                proposed_value=999,
                note="Reddedilecek öneri",
            )
            doc = resolve_suggestion(k_a, ev_node.id, doc["suggestions"][-1]["id"], actor="alice", accept=False)
            self.assertEqual(doc["pages"][0]["rows"][0]["cells"]["unit_price"], 100)

            doc = add_suggestion(
                k_a,
                ev_node.id,
                actor="alice",
                page_no=1,
                row_id=row_id,
                col_key="unit_price",
                proposed_value=140,
                note="Onaylanacak öneri",
            )
            doc = resolve_suggestion(k_a, ev_node.id, doc["suggestions"][-1]["id"], actor="alice", accept=True)
            self.assertEqual(doc["pages"][0]["rows"][0]["cells"]["unit_price"], 140)

            # 2. Publish separate copy to library while keeping original draft protected
            pub = publish_book(
                k_a,
                lib_a["bina"]["id"],
                ev_node.id,
                actor="alice",
                title="Yayımlı Bütçe",
                author="alice",
                subject="finans",
            )
            pub_id = pub["book"]["id"]

            k_b = DistraKernel(root_b, strict_acl=True)
            world_b = k_b.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
            k_b.join_room(world_b["oda"].id, actor="bob", actor_kind="human", masa_name="main")

            hub_a = RoomRealtimeHub()
            srv_a = DistraNetServer(k_a, port=0, realtime_hub=hub_a)
            gui_a = DistraGUIServer(k_a, port=0, realtime_hub=hub_a)
            srv_a.start_background()
            gui_a.start_background()
            try:
                net_url = f"http://127.0.0.1:{srv_a.port}"
                route = add_route(
                    k_b,
                    name="İstanbul Hattı",
                    endpoint=net_url,
                    vehicle="otobus",
                    target_bina="merkez-kutuphane",
                    target_oda="okuma-salonu",
                )

                # Repeated travel + read + SSE snapshot + return leaves zero duplicate sessions or SSE subscribers
                for _ in range(5):
                    emb = embark_travel(k_b, route["id"], actor="bob")
                    self.assertTrue(emb["ok"])
                    token = emb["state"]["token"]
                    client = DistraNetClient(net_url, token=token)
                    book_payload = client.library_book(pub_id)
                    self.assertIn("140", book_payload["content"])
                    self.assertTrue(book_payload["read_only"])

                    # Draft notebook and staff office stay forbidden to guest
                    with self.assertRaises(NetworkError) as draft_ctx:
                        client.read_evrak(k_a.format_path(ev_node.id))
                    self.assertEqual(draft_ctx.exception.status_code, 403)
                    with self.assertRaises(NetworkError) as priv_ctx:
                        client.ls(f"{cafe_a['path']}/kat-1/personel-ofisi")
                    self.assertEqual(priv_ctx.exception.status_code, 403)

                    code, body = _http_get_text(
                        f"http://127.0.0.1:{gui_a.port}/api/gui/realtime/events?room_id={cafe_a['salon']['id']}&actor=alice&once=1"
                    )
                    self.assertEqual(code, 200)
                    self.assertIn("event: snapshot", body)

                    ret = return_from_travel(k_b)
                    self.assertEqual(ret["travel_status"], "home")

                self.assertEqual(len(k_a.list_room_sessions(lib_a["okuma_salonu"]["id"], active_only=True)), 0)
                self.assertEqual(len(hub_a._subscribers), 0)  # noqa: SLF001

                # 3. Simulated host disconnect preserves origin disk and active session
                saved_port = srv_a.port
                gui_a.stop()
                srv_a.stop()

                offline_res = embark_travel(k_b, route["id"], actor="bob", timeout=0.6)
                self.assertFalse(offline_res["ok"])
                self.assertEqual(offline_res["travel_status"], "offline")
                self.assertTrue(offline_res["origin_preserved"])
                self.assertFalse(get_travel_state(k_b)["active"])
                self.assertEqual(len(k_b.list_room_sessions(world_b["oda"].id, active_only=True)), 1)

                # 4. Restart Host A on the same persistent root -> saved notebook & library copy survive
                k_a.close()
                k_a2 = DistraKernel(root_a, strict_acl=True)
                srv_a2 = DistraNetServer(k_a2, host="127.0.0.1", port=saved_port)
                srv_a2.start_background()
                try:
                    self.assertEqual(read_paper_doc(k_a2, ev_node.id)["pages"][0]["rows"][0]["cells"]["unit_price"], 140)
                    re_emb = embark_travel(k_b, route["id"], actor="bob")
                    self.assertTrue(re_emb["ok"])
                    client2 = DistraNetClient(f"http://127.0.0.1:{srv_a2.port}", token=re_emb["state"]["token"])
                    self.assertEqual(client2.library_book(pub_id)["read_only"], True)

                    # Unpublish removes shelf copy while original notebook stays intact
                    unpublish_book(k_a2, lib_a["bina"]["id"], pub_id, actor="alice")
                    self.assertEqual(client2.library_books(actor="bob"), [])
                    self.assertEqual(read_paper_doc(k_a2, ev_node.id)["pages"][0]["rows"][0]["cells"]["unit_price"], 140)
                finally:
                    return_from_travel(k_b)
                    srv_a2.stop()
                    k_a2.close()
            finally:
                try:
                    gui_a.stop()
                except Exception:
                    pass
                try:
                    srv_a.stop()
                except Exception:
                    pass
                k_a.close()
                k_b.close()


if __name__ == "__main__":
    unittest.main()
