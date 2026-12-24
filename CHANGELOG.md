# Changelog

All notable changes to **distRA** are documented in this file.

## [Unreleased]

## [1.4.0] - 2026-12-24

The 3D view is new: people, rooms and streets look real, everybody sees everybody else where they are, and talking
happens in the room. The page now opens in 3D, and what used to need the 2D desktop can be done there. How it works:
`docs/WORLD3D.md`.

### Changed: live positions (fixes "the other person still sees me at the door")
- A person's position is live everywhere in the city: in every room, on the stairs, outdoors, from the first moment. The old
  view showed people only inside the room the viewer stood in and put everyone else at a fixed place.
- `distra gui` and `distra serve` of one world share their live state, also as separate processes. Before, a host with both
  running did not see visitors move at all.
- Two people with the same name from two cities ("egemen" is the default owner everywhere) are two people: a visitor whose
  name is taken in the city, or looks like one that is taken ("ayse" beside "Ayşe"), is `name@city` there.
- Movements are replayed with the sender's clock, so that they stay smooth on bad connections and end at the same place.
  Sitting, gestures, writing and talking are part of the same stream.
- Host and visitors see the same city: houses, rooms, doors, windows and trees are where the host has them. What a visitor may
  not enter is there too, with its doors locked and without its name; before, it was missing and people walked through walls.
- Doors stay where they are when furniture is moved.
- A visitor's connection to the host stays open between two messages and works through HTTP proxies. A visit that ends says why,
  and while the connection is lost the page says so until it is back.

### Added: a realistic world
- People with faces, clothes and natural movement: walking, running, climbing stairs, stopping, turning, sitting down, typing,
  reading, talking, listening, waving and more. Everybody can choose how they look.
- **Sitting**: click a chair, sofa, bed or bench or press `E`. Everybody sees who sits where, and nobody else can take the
  same seat.
- Physically based materials, daylight and room light, detailed furniture, windows one can look through, trees, a river,
  streets. Three quality levels; the lowest one runs without a graphics card.
- Travel by a bus that comes to the stop, or by ferry, through a landscape to the other city.
- New worlds, rooms and buildings are furnished to suit their names. Old bare rooms offer it ("Odayı döşe"); one step undoes it.
- Models and animations from Microsoft Rocketbox (MIT) and textures from Poly Haven and ambientCG (CC0) are part of the
  package; the 3D view still works offline.

### Added: conversation
- Write with `Enter` where you stand. The people near you read it above your head; `/f` whispers to one person, `/b` calls
  through the building. Everybody sees who is writing and who can hear them. What was said there while the connection was
  gone can be read afterwards.
- Opt-in voice gets quieter with distance and comes from where the person stands.
- People turn to the one who speaks; gestures are one key away.
- AI staff answer in the same conversation when you speak to them.

### Added: work in 3D
- Build rooms, floors, houses, cafés and libraries, rename them and take them down again (`B`). The city changes while
  everybody stays where they are.
- Hire AI staff, give them work and read what they have written at their desk.
- Write new documents at a desk, open cabinets and folders, read and publish books in a library.
- Search the whole city for rooms, people and documents and walk there.
- Walking, sitting, talking and furnishing also work without a mouse: the arrows turn the view and `E` uses what is in front.
- `distra mv` and `tasi` in the shell take along what lies on a desk and who works there, and ask for the same rights as building.

### Security
- Names and documents of other people and of other cities are shown as text everywhere. Before, HTML in them could run as a
  script in the page of the reader.
- The page may only run its own scripts (Content-Security-Policy).
- In a strict city (`distra serve` on an address that others can reach) only the owner, or who was made master of the first
  province, changes what holds for the whole city: the AI provider, the bus lines, the settings of official letters, the filing
  plan, the seal of a day and the founding of another country. Incoming letters are also registered by who may write on the
  desk of the document service. Nobody files, copies or sends on a document that they may not read.
- Whoever was sent out of a café or library is not heard there any more, also in a city without strict rules, and strangers
  cannot read who is invited, silenced or sent out there.
- Without `DISTRA_GUI_TOKEN`, `distra gui` answers 403 to every request to its API that a browser sends for another web page,
  and answers a browser on the same computer only under an IP address, `localhost` or the name of the computer. `distra serve`
  answers 403 to every POST that a browser sends for another web page.

### Fixed
- Restarting a container (`cluster_bootstrap.py seed`) no longer resets cafés and libraries: bans, muted people and staff stay.
  It also starts again after its palace got another name.
- Texts that are not saved yet are kept for every document, not only for the last one.
- Saving a document no longer moves the cursor or takes away the letters typed meanwhile, and what is on the page is saved
  before a note, a new page, a number, a signature or a seal.
- A visitor who changes a document of the host that has a space in its name changes that document, not a copy of it.
- Browsers show a new version of the page without emptying their cache.
- Keys go by the letter they type, also on a Turkish F keyboard and others where the letters lie elsewhere.
- A request or a file that gets lost on the way is asked for again, so that nobody stays on the bus and no person or chair is missing.
- Several desks in one room keep a way between them; furniture that would block a door or a desk is refused, and a new desk
  finds a free place.
- Two people who change the same café or library at the same moment do not take back each other's ban or book.
- What is read at the moment at which somebody saves it (documents, decorations, task boards, routes, AI settings) is complete,
  on Windows too. Before, it could come back empty, and the next change then lost the rest.
- A second country in the world does not hide the city of the first one.
- A room or a floor that goes to another floor or house with `distra mv` stands there with its furniture inside its walls, and
  its staff still find it. Open pages show the change at once.
- What is made on the first screen of the 2D page comes to the desk that it shows; before, one had to click on a place first.
- On a phone the parts of the 2D page stand one below the other; before, documents had a column of 32 pixels.
- `distra gui` and `distra serve` say in one sentence why they cannot start, for example because the port is in use.

### Removed
- The old 3D modules with box-shaped people and furniture.

## [1.3.1] - 2026-12-21

- Spawn hosts and visitors in a room to register live presence immediately.
- Retry rejected position updates and verify bidirectional movement in browser tests.
- Add explicit browser pointer capture and keep the lock during rapid mouse movement.

## [1.3.0] - 2026-12-18

- Record periodic world snapshots and replicate verified, append-only revisions through a trusted file share.
- Discover and run explicitly selected Python applications using the local actor context.
- Separate registry and record handling from the kernel and split 3D interactions into browser modules.

- Include nested 3D modules in wheels, test the installed desktop and fail CI on readiness timeout.
- Release thread-local SQLite handles and tear down the 3D scene on exit.
- Add document search, a room and task overview, staff assignments and recorded results to local tools.
- Add offline snapshots, verified restore, document history, public route discovery and opt-in reports.

## [1.2.0] - 2026-12-14

First release since 0.7.0; covers the v0.8.0 to v1.2.0 milestones. Release notes: `docs/releases/v1.2.0.md`.

### Added (v1.2.0 — 3D interface)
- One camera button replaces the separate desktop and 3D tabs: each click goes 2B → 3B → top-down → 2B; the tooltip and accessible label say the current and next view; it works from the keyboard and floats at the top left over the 3D scene. Top-down switches the camera in the same scene, so layouts and positions stay as they are (#29).
- Live positions inside a room: about 8 updates a second over the room's event stream, room-local coordinates, smoothing in the 3D scene; only people in the room may publish, faster updates are dropped. Visitors publish through the host (`POST /api/v1/pose`, a new stable endpoint). Cost measured with `scripts/benchmark_live_pose.py` and documented in `docs/LIVE_POSE.md` (#47).
- Task board on a room wall: hang "Görev Panosu" from the furniture catalog; its face in the 3D room shows the cards of each column, and clicking it opens the board. Cards have a title, an optional person and due date, and move between **Yapılacak / Yapılıyor / Bitti** by dragging or with the arrow buttons. The board follows the room's permissions: whoever may only look sees it but cannot change it. Cards are kept with the world and every change is in the audit log (#28).

### Added (v1.1.0 — classic and Ottoman-inspired templates)
- `distra/klasik.py`: three books (rûznâmçe, tahrir defteri, mühimme-style decision book) and three letters (arzuhal, tezkire, ferman/berat-style layout) as written-document templates, each with a short description and sources (TDV İslâm Ansiklopedisi articles; Kütükoğlu, *Osmanlı Belgelerinin Dili*). They are inspired by the tradition, not copies of historical documents; the data model is the same as modern documents and the classic look is a view layer (`page_setup.gorunum`). Seal and tughra areas are reserved, never drawn (#52).
- Right-to-left writing (`page_setup.yon: "rtl"`): entry and display in the desk view, DOCX with bidi paragraphs and tables. PDF export of Arabic-script text is refused with a clear message (the built-in font cannot draw it) instead of printing question marks.

### Added (v1.1.0 — accounting books)
- `distra/muhasebe.py`: journal (yevmiye), general ledger (kebir), trial balance (mizan), cash, inventory and business books in one bound document (`doc_kind: "muhasebe"`). Unbalanced entries, one-sided or empty lines, unknown accounts, out-of-order dates and a negative cash balance are refused. The ledger, trial balance and cash book are produced from the journal. Nothing is deleted or changed: corrections are reversing entries, and every entry is chained by hash so a changed or removed entry is reported. Uniform Chart of Accounts main accounts with user sub-accounts. Export to CSV, XLSX and PDF. Desk view with an entry form and live balance check; the books sit on the desk as a bound notebook in 3D. Not an e-Defter (GİB) integration (#51).

### Added (browser end-to-end tests)
- `tests/e2e/test_ui_e2e.py` drives two local worlds in headless Chromium (Playwright): the 3D scene draws; a visitor travels from A to B; host and visitor see each other in the 3D scene; the visitor uses a remote desk terminal, which stays restricted; returning home removes the visitor from the host's scene; a document is written, opened and edited at a desk. New CI job `e2e`. Playwright is a test-only dependency; the tests skip without it (#46).
- `window.__distraScene`: read-only inspection of the 3D scene (people, meshes, desks) and `openDesk(id)`, used by the tests.
### Changed (GitHub Pages)
- `docs/index.html` is now a bilingual (EN/TR) product page: what distRA is, a world diagram, feature cards (3D editor, room board, paper notebooks, travel, agents, Rancher), documents and official correspondence with an honesty note, the stable API, getting started and image build scripts. The Turkish technical report moved to `docs/paper.html` with a link back (#32).

### Added (v1.0.0 preparation — API freeze)
- `docs/API.md`: the stable surfaces (`/api/v1/*`, MCP tools, CLI commands and flags, the `distra.paper.v1` schema), the error and token format, SemVer rules and the deprecation period (two minor releases and at least six months). `/api/gui/*` is documented as internal (#42).
- Contract tests against a frozen snapshot (`tests/contracts/stable_api.json`): nothing may be removed, MCP tools may not gain required parameters, the docs must list every stable surface, and live `/api/v1` responses keep their keys and error format (#42).

### Fixed
- Official letters and envelopes print the state header ("T.C.") only when the institution settings configure it (`ust_baslik`); example worlds no longer show it (#55 honesty rules).

### Added (v0.12.0 — official correspondence: carriers, electronic medium, archive)
- Physical carriers (#60): the envelope face is produced from the letter (top left: header, address, date and number; middle: recipient; top right: ACELE / GÜNLÜDÜR / KİŞİYE ÖZEL in red capitals), drawn as PDF, in the desk view and as a 3D envelope on the desk. Envelope size (DL, C5, C4, bag) is suggested from the page count. A physical document reaches its recipient only through a courier standing in the recipient's room; every hand-over is recorded. A 'kişiye özel' envelope is opened only by its addressee. 'Hizmete özel' documents are not put in envelopes.
- Electronic medium (#61): letter metadata (sender, recipient, subject, date, number, classification, urgency, references, attachments, file plan code, initial chain), always equal to the page. Verification by code looks the document up and checks its seal. The flow log is a hash chain sealed daily; deleted or changed rows are reported. Viewing a PDF is logged.
- Archive (#62): file plan with retention periods and final action, CSV import and export; weeding list for files whose retention has run out; transfer from the unit to the institution archive with a hand-over list; destruction only with a commission decision and a signed record, logged; filing into the cabinet folder of the file plan code; search by number, date, subject, recipient, code and full text.
- Migration 5 (resmi-eortam): verification codes and daily log seals.

### Added (v0.11.0 — official correspondence)
- `distra.resmi`: official letters as structured fields; the page (PDF) is always produced from them, so the printed number and date equal the metadata. A4, 1,5 cm margins, Arial-metric 11 pt, sections in the Yönetmelik order; contact block, verification lines and `n/N` page numbers on every page; urgency only on the first page, signature, attachments and distribution only on the last (#56).
- Rule checker: each finding names its article (md. 10–19, 24, 26); errors block signing (#56).
- Types with required fields and rules: üst yazı, olur, dağıtımlı, talep, tekit, tutanak, dilekçe, ret/iade, aslı gibidir, genelge, bilgi notu (#57).
- Numbers `E|Z|O-<kurum no>-<dosya planı>-<kayıt no>` from one counter per medium, unique under parallel requests; incoming and outgoing registers, referral, working-day deadlines with holidays, overdue warnings and reminder (tekit) drafts; bound register books on the registry desk, visible in 3D (#58).
- Initial chain, coordination, signature authority table, delegation ("a.") and proxy ("V."), 'olur' with intermediate opinions; every step in the flow log and audit log; the recipient copy never carries initials (#59).
- Institution numbers are distRA unit ids (default `DST00001`), not DETSİS numbers; the seal is distRA's integrity mark and the page says it is not a legal electronic signature.
- Desk UI: new official letter, check findings, number, route, step buttons, PDF (recipient / institution copy), registry service panel and register book view.

### Added (v0.10.0 — document system)
- **Document flow (#54)**: document numbers (`BIRIM-YIL-SIRA`), incoming/outgoing registers filled automatically on delivery, referral for action or information with receipt, ordered initials and a final signature that locks the content, an HMAC integrity seal (an internal mark, not a legal e-signature), archive with retention and search. Registry migration 3.
- **Work sheets with formulas (#50)**: safe formula engine (no `eval`) with Turkish and English function names, cross-sheet references, cycle detection and dependency-based recalculation (one change in a 10,000-cell sheet recalculates in well under 100 ms); number/currency/percent/date formats; XLSX export and import keep formulas.
- **Loose leaves and binding (#49, API)**: lined/grid/dotted/blank/ledger leaves in A4/A5/A6 with margins; stack ordering, numbering, shuffling and moving; binding into spiral or bound notebooks; bound notebooks refuse tearing and reordering; certified notebooks accept only addenda.
- **Written documents (#53)**: rich text (headings, bold/italic/underline, lists, tables, footnotes, page breaks, header/footer, page numbers), page setup, templates (official letter, report, contract, offer, minutes, internal memo), pure-Python PDF and DOCX export and DOCX import; suggestions work on rich text.
- GUI API endpoints for all of the above under `/api/gui/leaf`, `/api/gui/workbook`, `/api/gui/document` and `/api/gui/evrak-flow`.

### Security
- **Secure defaults on the network (#38)**: `serve`/`gui` on a non-loopback address enable strict ACL automatically; `--no-strict` opts out with a warning.
- **GUI API token (#33)**: `DISTRA_GUI_TOKEN` protects `/api/gui/*` (Bearer, `X-Distra-Token` or `?token=`); the web UI carries the token for the session.

### Added
- **Health and logging (#39)**: `/healthz` and `/readyz` on the GUI and federation servers; `DISTRA_LOG_LEVEL` / `--log-level` request logging without query strings.
- **Container & Rancher package (#33)**: `python -m distra.cluster_bootstrap` (idempotent city node with café, library, sample book and peer routes), `Dockerfile`, `docker-compose.yml` (İstanbul ↔ Taşkent), `deploy/rancher/two-cities.yaml` with PVCs, and a CI job that builds and probes the image.
- **ISO on releases (#40)**: published releases get `distra-os.iso` and `distra-os.iso.sha256` attached.
- **Registry migrations (#41)**: versioned `registry.db` schema with a backup before each upgrade, `distra migrate [--dry-run]`, paper schema upgrade hooks, and a v0.7.0 world fixture.
- **Modern governance names (#30)**: `bolge`/`sehir`/`yonetim_merkezi`/`belge` and roles `admin`/`yonetici`/`sorumlu`/`misafir` are accepted everywhere as aliases; `transfer_governance()`; stored values unchanged.
- **Lint and type checks (#45)**: ruff, mypy and `node --check` run in CI.
- **Wall-resize benchmark (#27)**: `scripts/benchmark_wall_resize.py` and a regression test for a loaded desk next to the resized wall.

### Changed
- **GUI server split (#43)**: `gui.py` (1705 lines) is now a route table over `distra/gui_routes/*`; no module exceeds 400 lines.
- **3D twin as ES modules (#44)**: textures/nature, people, furniture, transit and presence moved to `web/js/world3d/*.js`; `world3d.js` loads as a native module.

### Fixed
- **Denied travel (#45)**: a visit refused by the remote land now reports `denied` instead of failing with `AttributeError`.
- **Windows consoles (#37)**: the CLI reconfigures stdout/stderr to UTF-8, so Turkish output no longer crashes on cp1252; the Windows CI job now runs without `PYTHONUTF8`.

## [0.7.0] - 2026-12-11

### Security
- **Saray shell no longer reachable over the network**: the full `bash` terminal on the Saray desk is only served to loopback clients; network clients fall back to the restricted desk terminal. New switches `DISTRA_DISABLE_SARAY_SHELL=1` and `DISTRA_ALLOW_REMOTE_SHELL=1` (see `SECURITY.md`).

### Added
- **3D Inter-Computer Travel**: Added `/api/v1/world-map`, a 3D bus stop in the world view, and 3D rendering of the remote host's world while visiting (`distra/travel.py`, `distra/network.py`, `distra/web/js/world3d.js`, `distra/web/js/social.js`).
- **Two-Node Stabilization & Benchmark Suite (#25)**: Added `tests/test_stabilization_and_perf.py`, `scripts/benchmark_two_node.py`, and `docs/BENCHMARKS_v0.7.0.md` covering library publish, guest travel, SSE chat, and table-notebook flows across two `strict_acl` hosts.
- **Asymmetric Wall Resize**: Expanding or shrinking a single building wall now preserves the world position of desks, tabletop documents/decor, and wall-mounted items; shrinking a wall past furniture is rejected without mutation.

### Changed
- **Thread-Local SQLite Connection Pool (#25)**: `distra/kernel.py` reuses per-thread connections with one-time `PRAGMA` setup, nested `SAVEPOINT` transactions, and new indexes on `nodes(node_type)`, `sessions(oda_id, status)`, and `grants(node_id, actor)`. `/api/gui/state` p95 is ~90% faster on large worlds.
- **Cached Decor Reads**: World map construction moved to `spatial_layout.build_world_map` and reads `room_decor.json` once per call instead of once per room.
- **Lighter 3D Floorplan Drag Preview**: Reused preview meshes and de-duplicated, sequence-guarded validation requests in `distra/web/js/world3d.js`.

### Fixed
- **Visiting another computer**: desks in the visited land now work (commands are proxied to the host's always-restricted `/api/v1/desk/terminal`), and visitors and hosts see each other live via room presence heartbeats (`/api/gui/presence`, `/api/v1/presence`, 45 s TTL). Visitors spawn in their arrival room, and returning home clears every visitor session.
- **Actor identity**: the GUI no longer acts as a hard-coded `egemen`; the server reports `viewer_actor` (land owner at home, traveller abroad).
- **SQLite connection leak**: each HTTP request thread left one pooled connection open for the life of the process; connections are now released when their thread ends.
- **Restricted desk terminal**: shared module with strict Read ACL checks, an `eval`-free bounded calculator, and graceful handling of shell timeouts / missing `bash`.
- **Windows**: the test suite now passes on Windows and CI runs a Windows job.

## [0.6.0] - 2026-12-08

### Added
- **Read ACL, Public/Staff Building Scopes & HMAC Visitor Auth (#18)**: Enforced spatial Read ACL (`can_read`, `require_read_access`, `require_room_access`), `staff_only`/`private_archive` isolation, public venue profiles, desk-free visitor sessions (`actor_kind="visitor"`), and timed HMAC-SHA256 Bearer tokens across `/api/v1/auth/visitor`, `/api/v1/public/places`, `/api/v1/ls`, and `/api/v1/evrak`.
- **Inter-Computer Land Travel (#11)**: Added `distra/travel.py` (`otobus` / `gemi` transit routes, live probe status, offline/denied safe embarkation preserving origin sessions and local files, return workflow) wired to `/api/v1/travel/arrive|depart` and `/api/gui/travel/*` + `Seyahat & Mekânlar` UI (`distra/web/js/social.js`).
- **Room-Scoped SSE Event Stream & WebRTC Signaling Hub (#19)**: Added pure-stdlib thread-safe `RoomRealtimeHub` (`distra/realtime.py`) powering room-isolated SSE streams (`/realtime/events`, `?once=1`), ephemeral chat events, default-OFF voice state, and peer-validated SDP/ICE WebRTC signaling.
- **Guest Face-to-Face Chat Bubbles & Opt-In WebRTC Voice (#12)**: Added timed floating 3D speech bubbles (`window.show3DChatBubble` in `distra/web/js/world3d.js`), live ephemeral speech bubbles with optional short session-only history, and opt-in WebRTC voice chat (microphone OFF by default, zero audio recording).
- **Single-Floor Social Cafe & Staff Office (#13)**: Added `distra/public_spaces.py` (`create_cafe_venue` with `giris`/`salon`/`personel-ofisi`), `open`/`invited`/`closed` gatekeeping, staff role grants (`grant_cafe_staff`), and host moderation (`mute`, `kick`, `unban`, `invite`) synced to real-time voice/chat state.
- **Cross-Land Public Library & Publishing (#14)**: Added `create_library_venue` (`okuma-salonu`/`yayin-raflari` + isolated `ozel-arsiv`), `publish_book` / `unpublish_book` preserving private working drafts, read-only copies, and cross-land search by title/author/subject (`/api/v1/library/books|book`, `/api/gui/library/*`).
- **CI/CD Hardening & Release Sync (#20)**: Added Node.js `node --check distra/web/js/*.js`, import/version smoke checks in `.github/workflows/ci.yml`, `tests/test_packaging_and_versions.py`, and synced `0.6.0` metadata & documentation.

## [0.5.0] - 2026-12-07

### Added
- **Unified Spatial Floorplan & 3D Collision Engine (#17)**: Added `distra/spatial_layout.py` with building corner floorplans, rotated AABB collision checks, floor/wall/tabletop surface validation, and cross-room item relocation preserving node IDs and child documents.
- **Categorized Multi-Model Furniture Catalog & Procedural 3D Meshes (#10)**: Added `distra/furniture_catalog.py` (7 categories, multiple structural models per category, 8 materials, footprint metrics), procedural Three.js builders & SVG previews in `distra/web/js/furniture3d.js`, and `GET /api/gui/catalog` + `POST /api/gui/layout/item/place|style`.
- **Sims-Style Top-Down Camera, Cutaway Walls & Corner Drag Resize (#8)**: Added Top-Down overhead camera (`[U]`), non-destructive roof hide & cutaway wall toggle (`Kesit Duvar` / `Tam Duvar`), floor selector, and corner drag-to-resize preview/validation in `distra/web/js/world3d.js` + `/api/gui/layout/building/*`.
- **Interactive 3D Item Pick, Drag, Rotate & Place (#9)**: Added FPS/TPS/Top-Down item pick (`[X]`), `90°` rotation (`[R]`), green/red ghost collision & surface preview, right-click/`Esc` cancel, and cross-room persistence via `/api/gui/layout/item/validate|move`.

## [0.4.0] - 2026-12-07

### Added
- **Interactive Shell Tab Completion (#4)**: Added `complete_gir`/`cd`, `complete_bak`/`ls`, `complete_harita`/`tree`, `complete_evrak_oku`, `complete_yeni`/`allowed`, `complete_sil`/`rm`, `complete_tasi`/`mv`, and `complete_evrak_yaz` with spatial hierarchy validation in `distra/shell.py`.
- **Modular Web Desktop & Node Metadata API (#15)**: Extracted `distra/web/` (`index.html`, `app.css`, `js/desktop.js`, `js/world3d.js`, `js/staff.js`, `js/paper.js`) from `distra/gui.py` with path-traversal-guarded `/web/` asset serving and `list_nodes_by_type` / `update_node_metadata` APIs in `distra/kernel.py`.
- **Table Notebook & AI Margin Suggestions (#5)**: Added `distra.paper.v1` structured `table_notebook` with page totals, non-destructive `add_suggestion`/`resolve_suggestion` review flow under `strict_acl`, MCP tools (`distra_paper_read`, `distra_paper_suggest`), Ollama tools, and Web GUI editor.
- **Notebooks, Mixed Pages, Sheets & Book Reader (#6)**: Added spiral/bound notebooks (`A4`/`A5`/`A6`, `lined`/`blank`/`table` pages), standalone single sheets, and multi-chapter book reader (`create_notebook`, `create_sheet`, `create_book`, `update_page_content`).
- **Correspondence: Letters, Sealed Envelopes, Postcards & Delivery (#7)**: Added structured `letter`, sealable/redacted `envelope` (HTTP 403 for unauthorized seal opening), two-sided `postcard`, and isolated `deliver_correspondence` copies.
- **Official Documents & CSV/Excel Table Import-Export (#16)**: Added `petition` (Dilekçe), `minutes` (Tutanak), and `checklist` (Kontrol Föyü) alongside pure-stdlib CSV and OOXML `.xlsx` export/import endpoints (`GET /api/gui/paper/export`, `POST /api/gui/paper/import-csv`, `POST /api/gui/paper/import-xlsx`).

## [0.3.0] - 2026-12-05

### Added
- **Spatial Desktop GUI (`distra/gui.py`)**: Custom SVG icons for all 12 spatial types, object-level right-click editing (`Rename`, `Delete`, `Open`), live clickable agent step trace, and **Personnel & AI Integration** tab (`Personel & AI`).
- **Persistent AI Staff Registry (`staff_agents` in `distra/kernel.py`)**: Save AI personnel with assigned room, desk, model, task prompt, and spatial role grants directly from the UI.
- **Ollama LLM Agent Loop (`distra/ollama_agent.py`, `agent` CLI)**: Native local LLM tool-calling (`distra_join_room`, `distra_write_evrak`, `distra_read_evrak`, `distra_post_board`, `distra_read_board`, `distra_who`) with thermal-friendly `num_ctx`/`num_predict`/`keep_alive` defaults.
- **Sequential Department Runner (`distra/medicavet_team.py`, `medicavet-run` CLI)**: 4-specialist department workflow (`KG`, `KKL Ar-Ge`, `Üretim Ar-Ge`, `İhracat-İthalat`) with cooldowns for 24/7 low-heat operation.
- **Inter-Land Network Federation (`distra/network.py`)**: Pure-stdlib HTTP+JSON `serve`, `peer-ls`, and `send` commands.
- **Bootable Debian Bookworm VM (`distro/`)**: Boots straight into `distRA` with persistent `arazi.img`, live GUI (`18484`), and federation (`17474`).

## [0.2.0] - 2026-12-05

### Added
- **MCP Server (`distra/mcp_server.py`, `bin/distra-mcp`)**: Pure-stdlib JSON-RPC 2.0 `stdio` Model Context Protocol server for AI agents.
- **Sovereignty Grants & Strict ACL (`--strict`)**: `Role` (`egemen`, `sahip`, `esya_sahibi`, `ziyaretci`), `grant_access`, `revoke_access`, `transfer_crown` (beylik crown transfer), and `audit_log`.
- **Room Message Board**: `post_room_message` / `list_room_messages` (`say` / `board` CLI commands) for human + AI agent coordination inside rooms.
- **Empty Rooms**: `--empty` / `--bos` flag for creating unfurnished/staging rooms.
- **Context-Menu Contract**: `allowed_children_for` (`yeni` / `allowed`) API for desktop right-click integration.
- **Packaging & CI**: `pyproject.toml`, `LICENSE` (MIT), bilingual docs (`README.md`, `README.tr.md`, `docs/ARCHITECTURE.md`, `docs/ARCHITECTURE.tr.md`), and GitHub Actions CI.

## [0.1.0] - 2026-12-04

### Added
- Initial 12-layer spatial ontology (`ulke` -> `arazi` -> `beylik` -> `saray`/`bina` -> `kat` -> `oda` -> `masa`/`dolap` -> `klasor` -> `dosya` -> `evrak`).
- Flat disk storage (`evrak_store/` + SQLite WAL).
- Interactive spatial shell (`distra shell`) and JSON CLI.
