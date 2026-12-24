# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.4.x` | Yes |
| `< 1.4.0` | No |

## Saray Desk Shell

The Saray (sovereign) desk terminal can run a real `bash` shell. It is only
offered to **loopback clients** (the kiosk browser on the same machine,
`127.0.0.1` / `::1`). Any other GUI client — another computer, a Kubernetes
Service/Ingress, a QEMU host port-forward — gets the restricted desk terminal.

| Variable | Effect |
| :--- | :--- |
| `DISTRA_DISABLE_SARAY_SHELL=1` | Disable the full shell for everyone. |
| `DISTRA_ALLOW_REMOTE_SHELL=1` | Deliberately allow network clients (only on trusted, private networks). |

Visitors from other lands never get a shell; their desk commands always run in
the restricted terminal on the host.

> The GUI API itself has no authentication yet. Bind it to `127.0.0.1` (the
> default) unless the network in front of it is trusted.

## Network Exposure Defaults (v0.8.0)

- **Strict ACL by default off-loopback.** `distra serve` and `distra gui` bound to any non-loopback
  address (`0.0.0.0`, a LAN IP, a Kubernetes pod IP) enable strict ACL automatically. `--no-strict`
  turns it off explicitly and prints a warning; `--strict` and `--no-strict` together are rejected.
- **GUI token.** When `DISTRA_GUI_TOKEN` is set, every `/api/gui/*` request must present it as
  `Authorization: Bearer <token>`, `X-Distra-Token: <token>` or `?token=<token>` (compared in constant
  time). Open the page once as `/?token=<token>`: the browser keeps it in `sessionStorage`, removes it
  from the address bar and attaches it to API calls. Without the variable, local use is unchanged.
  `distra gui` warns when it listens on a network address without a token, and
  `python -m distra.cluster_bootstrap` refuses to start in that state.
- **Health endpoints.** `/healthz` and `/readyz` need no authentication and return only status,
  service name, version and uptime; they never include world contents or error messages.
- **Request logs.** Logging is controlled by `DISTRA_LOG_LEVEL` / `--log-level`
  (`error`, `warning`, `info`, `debug`; default `info` for servers). Request lines record method, path,
  status and client address only; query strings (which may carry tokens) and request bodies are never logged.
- **Containers.** The image runs as UID 10001, works with a read-only root filesystem and disables the
  Saray full shell (`DISTRA_DISABLE_SARAY_SHELL=1`). The Rancher manifest adds Pod Security `restricted`,
  a federation-only `NetworkPolicy` and keeps the GUI on the pod's loopback interface.

## Reporting a Vulnerability

If you discover a security issue (e.g., ACL bypass under `--strict`, path traversal in `evrak_store/`, or MCP injection), please **do not** open a public issue.

Instead, report it privately to `muhammed.samil.albayrak@gmail.com` with steps to reproduce. We will acknowledge receipt within 72 hours and work on a fix promptly.
