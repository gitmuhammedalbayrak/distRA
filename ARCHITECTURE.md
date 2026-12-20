# distRA Architecture

This page describes the implemented v1.3.0 code layout. The domain model and its full
containment/permission rules are specified separately in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Module map

| Area | Main files | Responsibility |
|---|---|---|
| Domain and persistence | `distra/ontology.py`, `kernel.py`, `registry.py`, `records.py`, `migrations.py`, `connections.py` | Typed nodes and containment rules; kernel operations, ACL checks, SQLite registry, flat `evrak_store/` blobs, schema upgrades |
| CLI and runtime | `distra/__main__.py`, `shell.py`, `runtime.py`, `bin/distra` | Python and shell entry points, command parsing, logging, UTF-8 streams, HTTP defaults |
| Browser desktop | `distra/gui.py`, `gui_common.py`, `gui_routes/`, `web/`, `spatial_layout.py`, `furniture_catalog.py` | Static web assets and route adapters; 2D/3D layout and furniture operations |
| MCP and agents | `distra/mcp_server.py`, `ollama_agent.py`, `staff_tasks.py`, `apps.py`, `reports.py` | Stdio JSON-RPC tools, optional local model requests, staff tasks, trusted plugin discovery/invocation |
| Federation and live features | `network.py`, `travel.py`, `public_spaces.py`, `realtime.py`, `village.py` | HTTP federation, visitor and travel flows, public places, room events and presence |
| Documents and operations | `paper.py`, `evrak_flow.py`, `resmi/`, `muhasebe.py`, `workbook.py`, `search.py`, `operations.py` | Structured documents, correspondence, workflow, accounting, search and operational views |
| Recovery and packaging | `snapshots.py`, `sync.py`, `timeline.py`, `Dockerfile`, `deploy/`, `distro/` | Offline copies and replication, container/deployment assets, optional QEMU image |
| Verification | `tests/`, `.github/workflows/ci.yml`, `scripts/` | Unit, contract, JavaScript, browser E2E, packaging, lint/type and benchmark checks |

## Entry points

- `distra` maps to `distra.shell:main`; `python -m distra` reaches the same CLI.
- `distra-mcp` maps to `distra.mcp_server:main`; `distra mcp` starts stdio JSON-RPC.
- `./bin/distra` and `./bin/distra-mcp` run the checkout without installation.
- `distra gui` serves the browser desktop (default `127.0.0.1:8484`).
- `distra serve` runs the federation HTTP API (default `127.0.0.1:7474`).
- `python -m distra.cluster_bootstrap` starts the configured multi-service deployment.

## Data flow

1. A CLI command, MCP tool, or GUI/network route parses external input and resolves an actor.
2. Adapters call `DistraKernel` for domain operations and authorization. The kernel delegates
   registry access to `WorldRegistry` and applies ontology, ownership, strict-ACL and workflow
   rules; GUI routes are internal adapters, not a stable integration API.
3. `registry.db` holds structured world state in SQLite (WAL mode). Document payloads are
   separate flat `<id>.dat` files in `evrak_store/`; schema evolution uses numbered migrations.
4. The GUI serves packaged HTML/CSS/JavaScript from `distra/web/`. Federation uses JSON over
   HTTP; MCP uses JSON-RPC over stdio. Network visitors use time-limited HMAC tokens.
5. Snapshots and replication verify manifests and file hashes. They are offline operations:
   stop writers for an authoritative copy because SQLite and external document files do not
   participate in one shared transaction.

## Dependencies and runtime assumptions

The installed application declares no runtime Python dependencies and targets Python 3.11+.
Setuptools is the build backend. Optional development/CI tools include Ruff, mypy, Node.js 22,
Playwright/Chromium, Docker and PyYAML. Ollama is an optional external service for explicitly
requested model drafts/agent runs; Python report/application plugins are trusted code executed
with the caller's permissions.

The `distro/` scripts build and boot a separate Linux/QEMU image; they are not required to run
the Python application. Network-facing GUI and federation use the standard-library HTTP server.
Strict ACL is enabled automatically for non-loopback listeners; the GUI token is optional for
the direct `distra gui` command (which warns if omitted), but required by cluster bootstrap.
See [SECURITY.md](SECURITY.md) before exposing any service.

## Key technical decisions

- The ontology is typed and deliberately non-recursive; legal parent/child types are enforced
  centrally rather than inferred from filesystem paths.
- SQLite is the transactional registry; document bodies remain flat external blobs to keep
  physical storage separate from the spatial graph.
- The runtime stays standard-library-only for minimal Linux deployments. Optional integrations
  are invoked explicitly and are not implicit kernel dependencies.
- Stable public interfaces are `/api/v1/*`, CLI commands, MCP tools and `distra.paper.v1`.
  `/api/gui/*` and Python module internals may change; changes to a stable surface require the
  contract snapshot and compatibility documentation to be reviewed.
- Tests and CI cover Python 3.11–3.13, Windows unit tests, JavaScript, Chromium E2E, packaging,
  container health, lint/type checks and selected performance correctness cases.
