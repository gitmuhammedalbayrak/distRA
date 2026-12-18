# distRA stable API (1.0 freeze)

This page lists the surfaces that distRA promises not to break within a major version, and the
rules for changing them. It is checked by `tests/test_api_contract.py` against the snapshot in
`tests/contracts/stable_api.json`.

## Versioning policy

distRA follows [Semantic Versioning](https://semver.org/).

| Change | Version |
|---|---|
| Bug fix, no surface change | patch (`1.0.x`) |
| New endpoint, tool, command, optional field or optional parameter | minor (`1.x.0`) |
| Removing or renaming anything listed here, a new required parameter, a changed meaning or type | major (`x.0.0`) |

**Deprecation.** A stable surface is first marked deprecated in `CHANGELOG.md` and in this page.
It keeps working for at least **two minor releases and at least six months**, whichever is
longer, and is removed only in the next major version.

**Additive changes are always allowed.** Clients must ignore unknown response fields.

**Data.** Every registry schema change ships as a numbered migration (`distra migrate`), with a
backup taken before it runs. Stored documents carry their schema name (`distra.paper.v1`); a
new schema version is read alongside the old one, never instead of it.

## What is stable

1. The federation and visit API under `/api/v1/*`.
2. The MCP tools served by `distra mcp` (`distra/mcp_server.py`).
3. The CLI commands and flags of `distra`.
4. The paper document schema `distra.paper.v1` (`distra/paper.py`).

## What is not stable

- **`/api/gui/*` is internal.** It serves distRA's own web interface and can change in any
  release. Do not build integrations on it; use `/api/v1/*` or MCP.
- Python module internals (names starting with `_`, and modules not listed here).
- The layout of the data folder other than through the CLI and the APIs.
- Log and audit message wording.

## 1. `/api/v1/*` (federation and visits)

Served by `distra serve` (`DistraNetServer`). JSON in and out, UTF-8.

**Errors.** Every error is `{"error": "<message>"}` with these status codes:

| Status | Meaning |
|---|---|
| 400 | Bad request, invalid path or spatial rule broken |
| 401 | Missing, invalid or expired visitor token |
| 403 | Permission denied |
| 404 | Unknown endpoint or node |

**Authentication.** `POST /api/v1/auth/visitor` returns a visitor token. Send it as
`Authorization: Bearer <token>` (or `X-Distra-Token: <token>`). The token is
`<base64url(JSON payload)>.<hex HMAC-SHA256>`; the payload holds `actor`, `origin_land`,
`scope_node_id` and `exp` (Unix seconds, default one hour). Clients must treat the token as
opaque. In strict-ACL lands most endpoints require it.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/identity` | Countries and lands of this world; `strict_acl` flag |
| GET | `/api/v1/public/places` | Public places a visitor may travel to |
| GET | `/api/v1/presence` | Who is where (live sessions by room) |
| POST | `/api/v1/presence` | Move the visitor's presence to a room (`room_id`) |
| GET | `/api/v1/world-map` | Buildings, floors and rooms for 2D/3D views |
| GET | `/api/v1/ls` | List a spatial path (`?path=`) |
| GET | `/api/v1/evrak` | Read a document (`?path=`) |
| POST | `/api/v1/evrak/receive` | Receive a document sent from another land |
| GET | `/api/v1/realtime/events` | Room event stream |
| POST | `/api/v1/auth/visitor` | Issue a visitor token |
| POST | `/api/v1/travel/arrive` | Arrive as a visitor; returns the arrival room |
| POST | `/api/v1/travel/depart` | Leave; the visitor's presence ends |
| POST | `/api/v1/desk/terminal` | Run a restricted desk terminal command at a remote desk |
| POST | `/api/v1/chat/send` | Send a room chat message |
| GET | `/api/v1/chat/history` | Room chat history |
| POST | `/api/v1/voice/state` | Publish voice state (muted, speaking) |
| POST | `/api/v1/voice/signal` | Send a WebRTC signalling message |
| GET | `/api/v1/voice/signals` | Fetch pending signalling messages |
| POST | `/api/v1/pose` | Share the visitor's position inside a room (room-local metres, heading); see `LIVE_POSE.md` |
| GET | `/api/v1/library/books` | Published books of the library |
| GET | `/api/v1/library/book` | One published book (`?evrak_id=`) |

Health endpoints `/healthz` and `/readyz` are stable too (`{"status": ...}`).

## 2. MCP tools

Served over stdio JSON-RPC 2.0 by `distra mcp`, protocol `2024-11-05`. Parameters marked
required stay required; new parameters are optional.

| Tool | Required parameters |
|---|---|
| `distra_ls` | — |
| `distra_allowed` | — |
| `distra_join_room` | `actor`, `oda_path` |
| `distra_who` | `oda_path` |
| `distra_create` | `actor`, `name`, `node_type` |
| `distra_write_evrak` | `actor`, `content`, `evrak_name`, `parent_path` |
| `distra_read_evrak` | `evrak_path` |
| `distra_paper_read` | `evrak_path` |
| `distra_paper_suggest` | `actor`, `evrak_path`, `note` |
| `distra_post_board` | `actor`, `content`, `oda_path` |
| `distra_read_board` | `oda_path` |
| `distra_grant` | `by_actor`, `node_path`, `role`, `target_actor` |
| `distra_audit` | — |

Node types and roles accept both the classic names (`beylik`, `egemen`, …) and the modern
aliases (`sehir`, `admin`, …); both stay accepted.

## 3. CLI

`distra [--root DIR] [--actor NAME] [--kind human|agent] [--json] <command>`.
With `--json`, output is a JSON document; its keys follow the same additive rule.

Commands: `init`, `shell`, `ls`, `create`, `write`, `read`, `mv`, `relocate`, `join`, `who`,
`allowed`, `grant`, `audit`, `say`, `board`, `mcp`, `migrate`, `gui`, `serve`, `peer-ls`,
`send`, `agent`, `medicavet-run`.

The exact flags of each command are frozen in `tests/contracts/stable_api.json`. Exit code `0`
means success; any other code is an error with a message on stderr.

## 4. Paper document schema `distra.paper.v1`

Documents are JSON objects with `"schema": "distra.paper.v1"` and a `doc_kind`. Readers must
accept unknown keys. Kinds: `table_notebook`, `notebook`, `sheet`, `book`, `letter`,
`envelope`, `postcard`, `petition`, `minutes`, `checklist`, `leaf`, `workbook`, `document`,
`resmi_yazi`, `resmi_zarf`, `kayit_defteri`. Fields named in `docs/EVRAK_MODELI.tr.md` keep their
meaning. `flow` holds workflow metadata (number, approvals, seal) and is not part of the content
digest.

## Changing this page

Any pull request that changes a stable surface updates this page, `CHANGELOG.md` and, for a
deliberate change, the snapshot (`python -m tests.test_api_contract --update`), and explains the
version impact in its description.

## Local operations and recovery

`apps` discovers installed applications by metadata. `app` runs one explicitly selected trusted
application with a JSON object passed through `--payload`. See [application plugins](APPS.md).

`timeline` records verified copies of a world to a dedicated directory and skips unchanged
copies. Use `--every 300` for a foreground recorder with a five-minute interval. Without the
flag it records once. A recording stops at `--limit` (48 by default) without deleting old data.
`timeline-list` returns the paths in chronological order. Each can be used with `restore`
or `history`. A detected concurrent write skips a scheduled sample and triggers a retry
at the next interval. External files and SQLite have no shared transaction. Stop writers
for an authoritative recovery point. Treat the archive as secret. A stale `.recording`
directory requires checking that the recorder has stopped before moving it aside.

`sync-push`, `sync-log`, `sync-follow` and `sync-pull` exchange whole-world revisions using a dedicated
trusted shared directory. Stop writers before pushing. Pull into a new local directory.
See [synchronization and conflict handling](SYNC.md).

`search` and MCP `distra_search_documents` match document names, owners and text for the
specified actor. They return up to 30 matches by default, capped at 100. `operations`
shows readable rooms, current sessions and wall tasks. Use `--json` before the command.

`assign` creates a card for registered staff with write access to the board's room.
`complete` records a result from the assignee or room manager. Neither starts a model.
`draft-task` explicitly sends the assigned card title and staff instructions to the configured
Ollama server for a text proposal. It neither executes tools nor changes the card status.
The MCP equivalents are `distra_operations`, `distra_assign_task` and `distra_complete_task`.
As with other local tools, the actor is supplied by the trusted caller.
`directory` sends the actor name to the public-places endpoint of each configured route
only when explicitly invoked. Unavailable routes are marked individually.
`report` lists installed reports. `report workload` counts visible cards by assignee.
For custom reports register a Python callable under the `distra.reports` entry point group.
It receives the operations dictionary and returns a JSON-serializable value. Only run
trusted plugins. They execute with the permissions of the CLI process.

For example, a separately installed package can declare this entry in its `pyproject.toml`.

```toml
[project.entry-points."distra.reports"]
room_count = "my_reports:room_count"
```

In `my_reports.py`, implement `def room_count(data): return len(data["rooms"])`.
Invoke the installed plugin with `distra --root ./world --actor eda report room_count`.

`history` compares a document ID across trusted snapshots, skipping unreadable, missing
or invalid versions. A missing row does not establish that the document never existed.

Stop all writers before running `backup`. SQLite and external files do not share a transaction.
Store the resulting directory privately. It contains unencrypted signing keys, network secrets,
provider settings and documents when present. SHA-256 checks detect accidental damage only.
Use `restore` only with trusted snapshots and a new destination. Keep the original world intact.

```sh
distra --root ./world --actor eda --json search rapor --limit 10
distra --root ./world --actor eda operations
distra --root ./world --actor eda assign BOARD_ID analyst "Check totals" --deadline 2027-01-12
distra --root ./world --actor analyst draft-task BOARD_ID CARD_ID
distra --root ./world --actor analyst complete BOARD_ID CARD_ID "Totals match"
distra --root ./world backup ./snapshot-01
distra --root ./world --actor eda history DOCUMENT_ID ./snapshot-01
distra --root ./recovered restore ./snapshot-01
```
