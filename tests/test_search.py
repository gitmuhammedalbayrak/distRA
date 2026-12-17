from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.mcp_server import DistraMCPServer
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
