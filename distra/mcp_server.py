"""Model Context Protocol (MCP) stdio server for distRA.

Allows AI agents (Antigravity, Claude, Cursor, Codex, etc.) to natively join
rooms (Oda), drop desks (Masa), enforce spatial rules, write/read documents
(Evrak), and coordinate on the room board over JSON-RPC 2.0 stdio.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, TextIO

from . import staff_tasks
from .construction import add_node
from .furnishing import join_room
from .kernel import DistraKernel, KernelError
from .ontology import NodeType, OntologyError, node_type_choices, parse_node_type, parse_role, role_choices
from .operations import overview
from .paper import add_suggestion, parse_paper_doc, read_paper_doc
from .search import search_documents

SERVER_NAME = "distra-mcp"
SERVER_VERSION = "1.4.0"
PROTOCOL_VERSION = "2024-11-05"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "distra_operations",
        "description": "List accessible rooms, live sessions and wall tasks.",
        "inputSchema": {"type": "object", "properties": {"actor": {"type": "string"}}, "required": ["actor"]},
    },
    {
        "name": "distra_assign_task",
        "description": "Assign a wall card to registered room staff without starting the agent.",
        "inputSchema": {"type": "object", "properties": {
            key: {"type": "string"} for key in ("actor", "board_id", "staff", "title", "deadline")
        }, "required": ["actor", "board_id", "staff", "title"]},
    },
    {
        "name": "distra_complete_task",
        "description": "Record the result of an assigned wall task.",
        "inputSchema": {"type": "object", "properties": {
            key: {"type": "string"} for key in ("actor", "board_id", "card_id", "result")
        }, "required": ["actor", "board_id", "card_id", "result"]},
    },
    {
        "name": "distra_search_documents",
        "description": "Search accessible document names, owners, and text content.",
        "inputSchema": {"type": "object", "properties": {
            "query": {"type": "string"}, "actor": {"type": "string"},
            "limit": {"type": "integer", "default": 30}}, "required": ["query", "actor"]},
    },
    {
        "name": "distra_ls",
        "description": "List spatial items inside a distRA path (use '/' for countries).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "default": "/"},
            },
        },
    },
    {
        "name": "distra_allowed",
        "description": "List node types permitted inside a distRA path (right-click -> New contract).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "default": "/"},
            },
        },
    },
    {
        "name": "distra_join_room",
        "description": "Join a room (Oda = Session) as an AI agent or human and sit at or create a desk (Masa).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "oda_path": {"type": "string"},
                "actor": {"type": "string"},
                "actor_kind": {"type": "string", "enum": ["agent", "human"], "default": "agent"},
                "masa_name": {"type": "string", "default": "main"},
                "create_masa": {"type": "boolean", "default": False},
            },
            "required": ["oda_path", "actor"],
        },
    },
    {
        "name": "distra_who",
        "description": "List all active humans and AI agents currently in a room (Oda).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "oda_path": {"type": "string"},
            },
            "required": ["oda_path"],
        },
    },
    {
        "name": "distra_create",
        "description": "Create a spatial node (bina, kat, oda, masa, dolap, klasor, dosya) enforcing strict non-nesting rules.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_type": {
                    "type": "string",
                    "enum": [c for c in node_type_choices() if parse_node_type(c) != NodeType.EVRAK],
                },
                "name": {"type": "string"},
                "parent_path": {"type": "string", "default": "/"},
                "actor": {"type": "string"},
                "empty_room": {"type": "boolean", "default": False},
            },
            "required": ["node_type", "name", "actor"],
        },
    },
    {
        "name": "distra_write_evrak",
        "description": "Write or update an Evrak (document) inside a Dosya or directly on a Masa.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "parent_path": {"type": "string"},
                "evrak_name": {"type": "string"},
                "content": {"type": "string"},
                "actor": {"type": "string"},
            },
            "required": ["parent_path", "evrak_name", "content", "actor"],
        },
    },
    {
        "name": "distra_read_evrak",
        "description": "Read the text content of an Evrak.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "evrak_path": {"type": "string"},
            },
            "required": ["evrak_path"],
        },
    },
    {
        "name": "distra_paper_read",
        "description": "Read a paper-native structured Evrak (Table Notebook, Notebook, Book, etc.) with totals and pending suggestions.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "evrak_path": {"type": "string"},
            },
            "required": ["evrak_path"],
        },
    },
    {
        "name": "distra_paper_suggest",
        "description": "Leave a non-destructive margin note or cell change suggestion on a paper document without modifying source cells.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "evrak_path": {"type": "string"},
                "actor": {"type": "string"},
                "page_no": {"type": "integer", "default": 1},
                "note": {"type": "string"},
                "row_id": {"type": "string"},
                "col_key": {"type": "string"},
                "proposed_value": {},
                "kind": {"type": "string", "enum": ["cell_suggestion", "margin_note"], "default": "cell_suggestion"},
            },
            "required": ["evrak_path", "actor", "note"],
        },
    },
    {
        "name": "distra_post_board",
        "description": "Post a note, task, or done update on a room's shared board.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "oda_path": {"type": "string"},
                "actor": {"type": "string"},
                "actor_kind": {"type": "string", "enum": ["agent", "human"], "default": "agent"},
                "kind": {"type": "string", "enum": ["note", "task", "done"], "default": "note"},
                "content": {"type": "string"},
            },
            "required": ["oda_path", "actor", "content"],
        },
    },
    {
        "name": "distra_read_board",
        "description": "Read recent notes and tasks from a room's shared board.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "oda_path": {"type": "string"},
                "limit": {"type": "integer", "default": 50},
            },
            "required": ["oda_path"],
        },
    },
    {
        "name": "distra_grant",
        "description": "Grant a spatial role (egemen, sahip, esya_sahibi, ziyaretci) on a node.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_path": {"type": "string"},
                "target_actor": {"type": "string"},
                "role": {"type": "string", "enum": role_choices()},
                "by_actor": {"type": "string"},
            },
            "required": ["node_path", "target_actor", "role", "by_actor"],
        },
    },
    {
        "name": "distra_audit",
        "description": "Read recent immutable audit log entries from distRA.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "default": 30},
            },
        },
    },
]


class DistraMCPServer:
    """Pure-stdlib JSON-RPC 2.0 MCP server backed by `DistraKernel`."""

    def __init__(self, kernel: DistraKernel) -> None:
        self.kernel = kernel

    def _call_tool(self, name: str, args: dict[str, Any]) -> Any:
        if name == "distra_operations":
            return overview(self.kernel, actor=args["actor"])
        if name == "distra_assign_task":
            return staff_tasks.assign(self.kernel, actor=args["actor"], board_id=args["board_id"],
                                      staff=args["staff"], title=args["title"], deadline=args.get("deadline", ""))
        if name == "distra_complete_task":
            return staff_tasks.complete(self.kernel, actor=args["actor"], board_id=args["board_id"],
                                        card_id=args["card_id"], result=args["result"])
        if name == "distra_search_documents":
            return search_documents(self.kernel, actor=args["actor"], query=args["query"],
                                    limit=int(args.get("limit", 30)))
        if name == "distra_ls":
            path = args.get("path", "/")
            pid = None if path == "/" else self.kernel.resolve_path(path).id
            return [n.to_dict() for n in self.kernel.list_children(pid)]

        if name == "distra_allowed":
            path = args.get("path", "/")
            pid = None if path == "/" else self.kernel.resolve_path(path).id
            return {
                "path": path,
                "allowed": [t.value for t in self.kernel.allowed_children_for(pid)],
            }

        if name == "distra_join_room":
            oda = self.kernel.resolve_path(args["oda_path"])
            sess = join_room(
                self.kernel,
                oda.id,
                actor=args["actor"],
                actor_kind=args.get("actor_kind", "agent"),
                masa_name=args.get("masa_name", "main"),
                create_masa=bool(args.get("create_masa", False)),
            )
            return sess.to_dict()

        if name == "distra_who":
            oda = self.kernel.resolve_path(args["oda_path"])
            return [s.to_dict() for s in self.kernel.list_room_sessions(oda.id)]

        if name == "distra_create":
            parent_path = args.get("parent_path", "/")
            pid = None if parent_path == "/" else self.kernel.resolve_path(parent_path).id
            node = add_node(
                self.kernel,
                parse_node_type(args["node_type"]),
                args["name"],
                owner=args["actor"],
                parent_id=pid,
                create_main_desk=not bool(args.get("empty_room", False)),
            )
            return node.to_dict()

        if name == "distra_write_evrak":
            parent = self.kernel.resolve_path(args["parent_path"])
            evrak = self.kernel.write_evrak(
                parent.id,
                args["evrak_name"],
                args["content"],
                owner=args["actor"],
            )
            return evrak.to_dict()

        if name == "distra_read_evrak":
            evrak = self.kernel.resolve_path(args["evrak_path"])
            return {"evrak": evrak.to_dict(), "content": self.kernel.read_evrak(evrak.id)}

        if name == "distra_paper_read":
            evrak = self.kernel.resolve_path(args["evrak_path"])
            raw = self.kernel.read_evrak(evrak.id)
            parsed = parse_paper_doc(raw)
            if parsed is None:
                return {"evrak": evrak.to_dict(), "paper": None, "content": raw}
            return {"evrak": evrak.to_dict(), "paper": read_paper_doc(self.kernel, evrak.id)}

        if name == "distra_paper_suggest":
            evrak = self.kernel.resolve_path(args["evrak_path"])
            doc = add_suggestion(
                self.kernel,
                evrak.id,
                actor=args["actor"],
                page_no=int(args.get("page_no", 1)),
                note=args["note"],
                row_id=args.get("row_id"),
                col_key=args.get("col_key"),
                proposed_value=args.get("proposed_value"),
                kind=args.get("kind", "cell_suggestion"),
            )
            return {"evrak": evrak.to_dict(), "paper": doc}

        if name == "distra_post_board":
            oda = self.kernel.resolve_path(args["oda_path"])
            msg = self.kernel.post_room_message(
                oda.id,
                actor=args["actor"],
                actor_kind=args.get("actor_kind", "agent"),
                kind=args.get("kind", "note"),
                content=args["content"],
            )
            return msg.to_dict()

        if name == "distra_read_board":
            oda = self.kernel.resolve_path(args["oda_path"])
            limit = int(args.get("limit", 50))
            return [m.to_dict() for m in self.kernel.list_room_messages(oda.id, limit=limit)]

        if name == "distra_grant":
            node = self.kernel.resolve_path(args["node_path"])
            grant = self.kernel.grant_access(
                node.id,
                args["target_actor"],
                parse_role(args["role"]),
                by_actor=args["by_actor"],
            )
            return grant.to_dict()

        if name == "distra_audit":
            limit = int(args.get("limit", 30))
            return [e.to_dict() for e in self.kernel.list_audit_log(limit=limit)]

        raise KernelError(f"Bilinmeyen MCP aracı: {name}")

    def handle_request(self, req: dict[str, Any]) -> dict[str, Any] | None:
        method = req.get("method")
        req_id = req.get("id")
        params = req.get("params") or {}

        if method == "notifications/initialized":
            return None

        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "initialize":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                },
            }

        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}

        if method == "tools/call":
            tool_name = params.get("name", "")
            tool_args = params.get("arguments") or {}
            try:
                result = self._call_tool(tool_name, tool_args)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [
                            {
                                "type": "text",
                                "text": json.dumps(result, ensure_ascii=False, indent=2),
                            }
                        ],
                        "isError": False,
                    },
                }
            except (KernelError, OntologyError, ValueError, KeyError) as exc:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": str(exc)}],
                        "isError": True,
                    },
                }

        if req_id is None:
            return None
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }

    def serve_stdio(
        self,
        stdin: TextIO = sys.stdin,
        stdout: TextIO = sys.stdout,
    ) -> None:
        for line in stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
            except json.JSONDecodeError as exc:
                err = {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": f"Parse error: {exc}"},
                }
                stdout.write(json.dumps(err, ensure_ascii=False) + "\n")
                stdout.flush()
                continue

            resp = self.handle_request(req)
            if resp is not None:
                stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
                stdout.flush()


def main() -> int:
    root = Path(os.environ.get("DISTRA_ROOT", "./distra_world"))
    strict = os.environ.get("DISTRA_STRICT_ACL", "0") == "1"
    kernel = DistraKernel(root, strict_acl=strict)
    DistraMCPServer(kernel).serve_stdio()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
