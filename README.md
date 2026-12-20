<div align="center">

# distRA

**A spatial digital world for people and AI agents to organize work, documents, and shared sessions.**

*A Python 3.11+ project with a typed, non-recursive spatial model, CLI and web desktop, document workflows, federation, and an optional bootable Linux image.*

[![CI](https://github.com/gitmuhammedalbayrak/distRA/actions/workflows/ci.yml/badge.svg)](https://github.com/gitmuhammedalbayrak/distRA/actions/workflows/ci.yml)
[![License: MIT](https://github.com/gitmuhammedalbayrak/distRA/blob/main/LICENSE)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/downloads/)
[![MCP Compatible](https://img.shields.io/badge/MCP-stdio%20JSON--RPC-purple.svg)](distra/mcp_server.py)

[English](README.md) | [Türkçe](README.tr.md)

</div>

---

## Why distRA?

Traditional operating systems force everything into a single recursive abstraction: **infinite nested directories**. That blurs ownership, separates *sessions* from *workspaces*, and turns human + AI agent collaboration into folder chaos.

**distRA** builds a **spatial digital twin of organizations and IT governance**, replacing nested directories with a **typed, non-recursive hierarchy** modeled after physical reality:

- **Nothing can ever contain itself** — no folder inside a folder, no file inside a file, no room inside a room, no desk inside a desk.
- **Every session is a Room (`oda`)** — humans and AI agents enter a room, drop their own **Desk (`masa`)**, collaborate on a shared room board, and leave **Documents (`evrak`)** on desks or inside binders.
- **Persistent AI Personnel & Governance UI** — create AI staff members from the **Personnel & AI** tab, bind them to local Ollama models (`qwen2.5:1.5b` / `qwen2.5:7b`) or MCP clients, and assign exact spatial permissions (`egemen`, `sahip`, `esya_sahibi`, `ziyaretci`) over countries, lands, buildings, floors, rooms, or individual desks.
- **Flat physical storage** — underneath, `evrak_store/` is completely flat (`<id>.dat` blobs + SQLite WAL registry). Zero nested directories exist on disk.
- **OS-level right-click contract** — `allowed_children_for` tells any shell or desktop UI exactly what can be created in each space, alongside object-level right-click editing (`Rename`, `Delete`, `Open`).

## Current status (v1.3.0)

The project is under active development (PyPI metadata classifies it as **Alpha**). Current functionality includes the spatial kernel and flat document storage; CLI, browser desktop and 3D scene; MCP and HTTP federation; paper-native documents and initial official-correspondence workflows; task/staff operations; and offline backup, recovery and shared-directory replication. See the [v1.3.0 release notes](docs/releases/v1.3.0.md) for the latest release scope.

The practical module map and data flow are in [ARCHITECTURE.md](ARCHITECTURE.md); the detailed ontology and permission specification remains in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Architecture at a glance

The CLI, MCP server and GUI/network HTTP routes are adapters around `DistraKernel`. The kernel enforces ontology, permission and workflow rules through `WorldRegistry`; SQLite stores registry data and document payloads live as flat files under `evrak_store/`. The web UI is served from packaged assets in `distra/web/`. Runtime code uses the Python standard library; optional integrations include Ollama, trusted Python plugins, Playwright-based browser tests and the `distro/` QEMU image.

---

## Spatial Ontology

```mermaid
flowchart TD
    U["ulke (Country / Network Sovereignty)"] --> A["arazi (Land / Disk)"]
    A --> B["beylik (Hegemony / OS Root)"]
    B --> S["saray (Palace / Root User - max 1)"]
    B --> BN["bina (Building / Normal User - 0..N)"]
    S --> K["kat (Floor / Workarea)"]
    BN --> K
    K --> O["oda (Room / Session)"]
    O --> M["masa (Desk / Desktop Surface)"]
    O --> D["dolap (Cabinet / Archive)"]
    M --> KL["klasor (Binder)"]
    D --> KL
    M --> DS["dosya (File)"]
    D --> DS
    KL --> DS
    M --> EV["evrak (Document Blob)"]
    DS --> EV
```

### Modern governance names (v0.9)

Stored type names never change, so existing worlds keep working. Every input surface (CLI, MCP, GUI, paths such as `sehir:istanbul`) also accepts the modern country–city vocabulary:

| Stored | Modern alias | Shown as |
|---|---|---|
| `arazi` | `bolge` | Region |
| `beylik` | `sehir` | City (root administration) |
| `saray` | `yonetim_merkezi` | Administration Centre |
| `evrak` | `belge` | Document |
| role `egemen` | `admin` | System administrator |
| role `sahip` | `yonetici` | Manager |
| role `esya_sahibi` | `sorumlu` | Custodian |
| role `ziyaretci` | `misafir` | Guest |

`kernel.transfer_governance()` is the modern name of `transfer_crown()`, and `bootstrap_world()` accepts `bolge=`, `sehir=`, `yonetim_merkezi=` and `admin=`.

For the full specification (sovereignty, visitor permissions, crown transfer, desk/cabinet ownership vs. room ownership, and Debian OS roadmap), see **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** ([Türkçe](docs/ARCHITECTURE.tr.md)).

Stable integration surfaces (`/api/v1`, MCP tools, CLI, paper schema) and the versioning and deprecation policy: **[docs/API.md](docs/API.md)**. `/api/gui/*` is internal and not a stable API.

---

## Quick Start

```bash
git clone https://github.com/gitmuhammedalbayrak/distRA.git
cd distRA

# Optional: install the package and CLI entry points
python3 -m pip install -e .

# 1. Bootstrap a starter world (Country -> Land -> Hegemony -> Palace -> Floor -> Room)
./bin/distra --root ./distra_world init

# 2. Launch the interactive spatial shell
./bin/distra --root ./distra_world shell
```

Inside the interactive shell:
```text
harita                                              # Inspect the spatial tree
gir disk0/ana-beylik/saray/kat-1/ana-oda            # Enter the Room (Session)
yeni                                                # Query allowed types (masa, dolap)
kimlik ajan-1 agent                                 # Switch identity to an AI agent
oturum_katil ajan-masasi                            # Drop a desk and join the room
gir ajan-masasi                                     # Sit at the desk
evrak_yaz . plan.txt "Ship distRA v0.2"             # Write a document directly on the desk
gir ..                                              # Step back to the room
kimler                                              # List active humans & AI agents in the room
```

---

## AI Agent Integration (CLI & MCP Server)

### JSON CLI
Every command supports `--json` for scripts and autonomous agents:
```bash
./bin/distra --root ./distra_world --actor ajan-1 --kind agent --json \
  join /turkiye/disk0/ana-beylik/saray/kat-1/ana-oda --masa ajan-1-masasi --create-masa
```

### Model Context Protocol (MCP)
Connect any MCP-compatible AI agent (Antigravity, Claude, Cursor, Codex) directly to `distRA` via `stdio`:

```json
{
  "mcpServers": {
    "distra": {
      "command": "/path/to/distRA/bin/distra-mcp",
      "env": {
        "DISTRA_ROOT": "/path/to/distRA/distra_world",
        "DISTRA_STRICT_ACL": "0"
      }
    }
  }
}
```

Exposed MCP tools: `distra_ls`, `distra_allowed`, `distra_join_room`, `distra_who`, `distra_create`, `distra_write_evrak`, `distra_read_evrak`, `distra_post_board`, `distra_read_board`, `distra_grant`, `distra_audit`.

---

## Running Tests

```bash
python3 -m unittest discover -s tests -v
node --test tests/js/*.test.mjs
```

The browser end-to-end suite is optional and currently runs on Chromium in CI; see [CONTRIBUTING.md](CONTRIBUTING.md) for targeted lint, type-check and E2E commands.

---

## Bootable Debian / QEMU Distro (`distro/`)

The ISO workflow uses `distro/build_fedora_box.sh` to package the Debian image for
GNOME Boxes and convert the data disk to QCOW2. For the desktop operations panel,
staff tasks, report plugins and offline snapshots see the [operations guide](docs/API.md#local-operations-and-recovery).

Build a minimal Debian Bookworm kernel + `initramfs` image that boots straight into the `distRA` spatial shell (mounting a persistent `arazi.img` disk at `/arazi`) without touching your host OS:

```bash
# 1. Build vmlinuz + initramfs.cpio.gz inside Podman
./distro/build_image.sh

# 2. Boot in QEMU/KVM with persistent Arazi disk, live GUI (18484), and Federation Net (17474)
./distro/run_qemu.sh
# Open http://127.0.0.1:18484 in your browser to interact with the VM's Spatial Desktop GUI!
```

---

## Spatial Desktop GUI & Inter-Land Networking

```bash
# Launch the spatial desktop GUI (right-click -> New driven by allowed_children_for)
./bin/distra --root ./distra_world gui --port 8484

# Start inter-land federation server on a land
./bin/distra --root ./distra_world serve --port 7474

# Send a local Evrak document to a remote land's desk
./bin/distra --root ./distra_world send /turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main/plan.txt \
  http://127.0.0.1:7474 /amerika/disk-us/newyork/saray/kat-1/ana-oda/main
```

---

## Roadmap

Current work is tracked in [open GitHub milestones](https://github.com/gitmuhammedalbayrak/distRA/milestones?state=open) and [open issues](https://github.com/gitmuhammedalbayrak/distRA/issues). They include wall-resize stabilization, in-world sleep and transport features, and the official correspondence model. Use those trackers as the source of truth rather than this summary.

---

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
Licensed under the [MIT License](LICENSE).
