"""Tests for the Ollama LLM agent loop using a local mock Ollama server."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from distra.kernel import DistraKernel
from distra.ollama_agent import run_ollama_agent


class TestOllamaAgent(unittest.TestCase):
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

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_ollama_agent_tool_calling_loop(self) -> None:
        turns = iter(
            [
                {
                    "message": {
                        "role": "assistant",
                        "tool_calls": [
                            {
                                "function": {
                                    "name": "distra_join_room",
                                    "arguments": {
                                        "oda_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda",
                                        "actor": "ollama-test",
                                        "masa_name": "ollama-masasi",
                                        "create_masa": True,
                                    },
                                }
                            }
                        ],
                    }
                },
                {
                    "message": {
                        "role": "assistant",
                        "tool_calls": [
                            {
                                "function": {
                                    "name": "distra_write_evrak",
                                    "arguments": {
                                        "parent_path": "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/ollama-masasi",
                                        "evrak_name": "ollama-notu.txt",
                                        "content": "Ollama ajanından merhaba!",
                                        "actor": "ollama-test",
                                    },
                                }
                            }
                        ],
                    }
                },
                {
                    "message": {
                        "role": "assistant",
                        "content": "Odaya girdim, masamı kurdum ve ollama-notu.txt evrakını yazdım.",
                    }
                },
            ]
        )

        class MockOllamaHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                self.rfile.read(length)
                resp = json.dumps(next(turns)).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp)))
                self.end_headers()
                self.wfile.write(resp)

        srv = HTTPServer(("127.0.0.1", 0), MockOllamaHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            res = run_ollama_agent(
                self.kernel,
                task="Ana odaya gir, masa kur ve evrak yaz.",
                model="qwen2.5:7b",
                actor="ollama-test",
                ollama_url=f"http://127.0.0.1:{srv.server_port}",
            )
            self.assertEqual(len(res["trace"]), 3)
            self.assertTrue(res["trace"][0]["ok"])
            self.assertTrue(res["trace"][1]["ok"])
            evrak = self.kernel.resolve_path(
                "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/ollama-masasi/ollama-notu.txt"
            )
            self.assertEqual(self.kernel.read_evrak(evrak.id), "Ollama ajanından merhaba!")
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
