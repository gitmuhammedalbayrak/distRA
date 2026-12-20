# Instructions for coding agents

## Repository boundaries

- `distra/` contains the Python application. Keep domain rules in existing domain modules;
  CLI, MCP, GUI, and HTTP code should remain adapters.
- `distra/web/` contains shipped browser assets. `distra/gui_routes/` contains GUI route
  handlers; `/api/gui/*` is internal, not a stable integration surface.
- `tests/` mirrors the Python, JavaScript, browser, API-contract, persistence and packaging
  areas. `docs/`, `README.md`, and `CONTRIBUTING.md` describe behavior and workflows.
- `deploy/` and `distro/` are deployment/image tooling, not runtime requirements.

## Invariants

- Preserve the allowed parent/child matrix and strict non-self-nesting rules in
  `distra/ontology.py`; enforce them through the kernel, not UI-only validation.
- `evrak_store/` is flat. Persist structured world state through `WorldRegistry` and schema
  changes through numbered migrations; do not make direct, unversioned schema edits.
- Preserve strict-ACL behavior, ownership/grant checks, and safe network defaults. Review
  `SECURITY.md` before changing server exposure, shell access, tokens or logs.
- Keep public surfaces compatible: `/api/v1/*`, CLI, MCP tools and `distra.paper.v1` are
  documented in `docs/API.md` and checked against `tests/contracts/stable_api.json`.
- Backups and replication do not create an atomic transaction across SQLite and document
  blobs. Keep the stopped-writer requirement explicit; never claim that hashes authenticate
  a snapshot.

## Conventions and verification

- Target Python 3.11+, use type hints, standard-library runtime code, and existing Ruff/mypy
  settings in `pyproject.toml`.
- Add focused tests for behavior changes: `unittest` for Python, `node --test tests/js/*.test.mjs`
  for browser JavaScript, and `tests/e2e/` for full browser behavior.
- Run the smallest relevant test first; before a pull request, run the full Python and JavaScript
  suites plus applicable lint/type checks. CI also exercises Windows, packaging and Chromium.
- Keep changes narrow, preserve existing localization and naming, and update user/API docs when
  behavior or stable surfaces change. Follow `.github/PULL_REQUEST_TEMPLATE.md`.

## Pitfalls

- Use temporary roots in tests; do not create or inspect user world data as test fixtures.
- Do not add a mandatory third-party runtime dependency without a deliberate architecture
  change. Optional integrations (Ollama and trusted plugins) must remain explicit.
- Treat plugin code, snapshot archives, world data and shared replication directories as trusted
  inputs only. They may contain executable code or sensitive documents/secrets.
- Do not expose the GUI or federation service publicly without reviewing `SECURITY.md` and
  configuring the required controls. Report suspected vulnerabilities through the private
  channel in that policy, not a public issue.
