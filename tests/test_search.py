from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.mcp_server import DistraMCPServer
from distra.ontology import NodeType, Role
from distra.paper import create_envelope, create_letter, create_minutes, enclose_in_envelope, seal_envelope
from distra.public_spaces import create_library_venue, publish_book, search_library_books
from distra.search import search_documents


class TestDocumentSearch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.kernel = DistraKernel(Path(self.tmp.name), strict_acl=True)
        self.world = self.kernel.bootstrap_world(ulke="turkiye", arazi="disk0", beylik="ana", egemen="hakan")
        self.doc = self.kernel.write_evrak(self.world["masa"].id, "Rapor.txt", "İçerik: Çağrı", owner="hakan")

    def tearDown(self):
        self.kernel.close()
        self.tmp.cleanup()

    def test_turkish_casefold_name_and_content(self):
        self.assertEqual(search_documents(self.kernel, actor="hakan", query="RAPOR")[0]["match_type"], "name")
        self.assertEqual(search_documents(self.kernel, actor="hakan", query="çağrı")[0]["match_type"], "content")
        self.assertEqual(search_documents(self.kernel, actor="hakan", query="ÇAĞRI")[0]["match_type"], "content")
        self.assertEqual(search_documents(self.kernel, actor="hakan", query="içerik")[0]["match_type"], "content")

    def test_mcp_search_tool(self):
        result = DistraMCPServer(self.kernel)._call_tool("distra_search_documents", {"actor": "hakan", "query": "ÇAĞRI"})
        self.assertEqual(result[0]["id"], self.doc.id)

    def test_owner_match_limit_and_empty_query(self):
        matches = search_documents(self.kernel, actor="hakan", query="HAKAN", limit=1)
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["match_type"], "owner")
        self.assertEqual(search_documents(self.kernel, actor="hakan", query="  "), [])

    def names(self, query, actor="hakan", **more):
        return [d["name"] for d in search_documents(self.kernel, actor=actor, query=query, **more)]

    def test_letters_as_typed_in_a_hurry(self):
        desk = self.world["masa"].id
        self.kernel.write_evrak(desk, "Kışlık-ağaçlar.txt", "Iğdır yolu", owner="hakan")
        for query in ("kislik agaclar", "KIŞLIK", "agaclar kislik", "igdir", "IĞDIR", "ığdır"):
            self.assertEqual(self.names(query), ["Kışlık-ağaçlar.txt"], query)
        self.kernel.write_evrak(desk, "kislik.txt", "", owner="hakan")
        self.assertEqual(self.names("kışlık"), ["Kışlık-ağaçlar.txt", "kislik.txt"])

    def test_every_word_counts_and_names_come_first(self):
        desk = self.world["masa"].id
        self.kernel.write_evrak(desk, "a.txt", "Liman raporu eskidir", owner="hakan")
        self.kernel.write_evrak(desk, "liman.txt", "", owner="hakan")
        self.assertEqual(self.names("liman"), ["liman.txt", "a.txt"])
        self.assertEqual(self.names("liman", limit=1), ["liman.txt"])
        self.assertEqual(self.names("liman eski"), ["a.txt"])
        self.assertEqual(self.names("rapor çağrı"), ["Rapor.txt"])          # one in the name, one in the text
        self.assertEqual(self.names("liman yok"), [])

    def test_folders_only_for_those_who_ask_for_them(self):
        cabinet = self.kernel.create_node(NodeType.DOLAP, "arsiv", owner="hakan", parent_id=self.world["masa"].parent_id)
        folder = self.kernel.create_node(NodeType.KLASOR, "2026-raporları", owner="hakan", parent_id=cabinet.id)
        file = self.kernel.create_node(NodeType.DOSYA, "ocak-raporu", owner="hakan", parent_id=folder.id)
        self.assertEqual(self.names("rapor"), ["Rapor.txt"])
        self.assertEqual(self.names("rapor", folders=True), [folder.name, file.name, "Rapor.txt"])
        self.assertEqual(self.names("rapor", folders=True, actor="guest"), [])

    def test_formatted_papers_are_found_by_what_is_written_in_them(self):
        create_minutes(self.kernel, self.world["masa"].id, "kurul.paper", owner="hakan", title="Kurul toplantısı", agenda=["Yeni liman"])
        self.assertEqual(self.names("yeni liman"), ["kurul.paper"])
        for field in ("doc_kind", "agenda", "distra.paper", "created"):
            self.assertEqual(self.names(field), [], field)

    def test_a_sealed_letter_stays_closed(self):
        desk = self.world["masa"].id
        letter, _ = create_letter(self.kernel, desk, "mektup.paper", owner="hakan", title="Davet", body="Gizli buluşma")
        envelope, _ = create_envelope(self.kernel, desk, "zarf.paper", owner="hakan", sender="hakan", recipient="ayse", subject="Davet")
        enclose_in_envelope(self.kernel, envelope.id, letter.id, actor="hakan")
        self.kernel.delete_node(letter.id, actor="hakan")
        seal_envelope(self.kernel, envelope.id, actor="hakan")
        self.kernel.grant_access(desk, "ziya", Role.ZIYARETCI, by_actor="hakan")
        self.assertEqual(self.names("davet", actor="ziya"), ["zarf.paper"])
        self.assertEqual(self.names("gizli bulusma", actor="ziya"), [])
        self.assertEqual(self.names("gizli bulusma"), ["zarf.paper"])     # whoever wrote it knows it

    def test_books_are_found_the_same_way(self):
        library = create_library_venue(self.kernel, owner="hakan")["bina"]["id"]
        publish_book(self.kernel, library, self.doc.id, actor="hakan", title="Çalışma notları", author="İpek Işık", subject="Günlük")
        def found(**query):
            return [b["title"] for b in search_library_books(self.kernel, actor="hakan", **query)]
        for query in ({"query": "calisma"}, {"query": "ipek isik"}, {"author": "IŞIK", "subject": "gunluk"}, {"title": "NOTLARI"}, {}):
            self.assertEqual(found(**query), ["Çalışma notları"], query)
        self.assertEqual(found(query="calisma", author="ayse"), [])

    def test_acl_denies_before_content_read(self):
        original = self.kernel.read_evrak
        def guarded(node_id):
            if node_id == self.doc.id:
                raise AssertionError("inaccessible document content was read")
            return original(node_id)
        self.kernel.read_evrak = guarded
        self.assertEqual(search_documents(self.kernel, actor="guest", query="Çağrı"), [])


if __name__ == "__main__":
    unittest.main()
