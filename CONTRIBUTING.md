# Contributing to distRA

Contributions to the kernel, CLI, GUI, MCP server, documents, deployment assets and
documentation are welcome. For security reports, follow the private process in
[SECURITY.md](SECURITY.md); do not open a public vulnerability issue.

## Development setup

```bash
git clone https://github.com/gitmuhammedalbayrak/distRA.git
cd distRA
python3 --version  # Python 3.11+
python3 -m pip install -e .
```

The application has no required runtime dependencies. CI installs optional tools for lint,
type, browser, and deployment checks; Ollama is needed only for explicit model requests.

## Branches and changes

Start from an up-to-date `main` and use a focused branch, for example
`docs/architecture-guide`, `fix/resize-regression`, or `feat/transport-stops`. Keep each
change scoped to one behavior or documentation goal, and use descriptive commits.

Before implementation, check open issues and milestones. Use the bug or feature issue templates
when applicable; include reproduction details, expected behavior, relevant paths, and acceptance
criteria. Apply an accurate type label, optional priority label, and the milestone that reflects
the delivery phase. Do not create duplicates; add context to the existing issue instead.

## Tests and checks

Run the relevant checks while developing. The standard local suites are:

```bash
python3 -m unittest discover -s tests -v
node --test tests/js/*.test.mjs
```

Browser E2E tests are optional locally and use Playwright with Chromium:

```bash
python3 -m pip install playwright
python3 -m playwright install chromium
python3 tests/e2e/test_ui_e2e.py
```

CI additionally runs Ruff, mypy, wheel/asset checks, container/deployment checks, and
benchmark correctness checks. If a check cannot be run locally, say so in the pull request.

## Pull requests and labels

Open a pull request against `main`, keep it focused, complete
[`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), and link related issues.
Use closing keywords only when the pull request fully resolves an issue. Summarize user-visible
changes, tests, compatibility impact and any rollout/security considerations. Update README or
technical/API docs when behavior or supported surfaces change.

Labels describe type (`bug`, `enhancement`, `documentation`, `testing`, `tech-debt`), priority
(`priority:high`, `priority:medium`, `priority:low`), and newcomer suitability (`good first issue`).
Project-specific labels may be added when useful. Maintainers triage and assign milestones; do
not change issue state or close work without a clear reason.

## Design constraints

1. Keep the spatial ontology non-recursive and enforce containment in the kernel.
2. Keep `evrak_store/` flat and use numbered migrations for registry schema changes.
3. Keep runtime dependencies to the Python standard library unless a separately reviewed
   architectural change justifies otherwise.
4. Add focused tests for new behavior and preserve stable CLI, MCP, `/api/v1/*`, and
   `distra.paper.v1` contracts.
