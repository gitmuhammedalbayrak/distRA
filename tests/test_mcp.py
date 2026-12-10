"""Tests for the distRA stdio MCP server (AI agent integration)."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.mcp_server import DistraMCPServer


class TestDistraMCPServer(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self.tmp.name))
        self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="ana-beylik",
            egemen="hakan",
            saray="saray",
            kat="kat-1",
            oda="ana-oda",
        )
        self.server = DistraMCPServer(self.kernel)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_mcp_initialize_and_tools_list(self) -> None:
        init_resp = self.server.handle_request({"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        assert init_resp is not None
        self.assertEqual(init_resp["result"]["serverInfo"]["name"], "distra-mcp")

        list_resp = self.server.handle_request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert list_resp is not None
        names = {t["name"] for t in list_resp["result"]["tools"]}
        self.assertIn("distra_join_room", names)
        self.assertIn("distra_write_evrak", names)
        self.assertIn("distra_post_board", names)

    def test_mcp_agent_room_desk_evrak_and_board_flow(self) -> None:
        stdin = io.StringIO(
            "\n".join(
                [
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "tools/call",
                            "params": {
                                "name": "distra_join_room",
                                "arguments": {
                                    "oda_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda",
                                    "actor": "mcp-agent-1",
                                    "actor_kind": "agent",
                                    "masa_name": "mcp-masasi",
                                    "create_masa": True,
                                },
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "tools/call",
                            "params": {
                                "name": "distra_write_evrak",
                                "arguments": {
                                    "parent_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/mcp-masasi",
                                    "evrak_name": "analiz.md",
                                    "content": "# MCP Raporu\nBaşarılı.",
                                    "actor": "mcp-agent-1",
                                },
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "tools/call",
                            "params": {
                                "name": "distra_post_board",
                                "arguments": {
                                    "oda_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda",
                                    "actor": "mcp-agent-1",
                                    "kind": "done",
                                    "content": "analiz.md masaya bırakıldı.",
                                },
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 4,
                            "method": "tools/call",
                            "params": {
                                "name": "distra_create",
                                "arguments": {
                                    "node_type": "masa",
                                    "name": "ic-masa",
                                    "parent_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/mcp-masasi",
                                    "actor": "mcp-agent-1",
                                },
                            },
                        }
                    ),
                ]
            )
            + "\n"
        )
        stdout = io.StringIO()
        self.server.serve_stdio(stdin=stdin, stdout=stdout)

        lines = [json.loads(line) for line in stdout.getvalue().strip().splitlines()]
        self.assertEqual(len(lines), 4)
        self.assertFalse(lines[0]["result"]["isError"])
        self.assertFalse(lines[1]["result"]["isError"])
        self.assertFalse(lines[2]["result"]["isError"])
        # Masa içinde masa engellenmeli
        self.assertTrue(lines[3]["result"]["isError"])
        self.assertIn("Masa içinde masa olmaz", lines[3]["result"]["content"][0]["text"])


if __name__ == "__main__":
    unittest.main()
