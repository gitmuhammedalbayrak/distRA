# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.7.x` | Yes |
| `< 0.7.0` | No |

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

## Reporting a Vulnerability

If you discover a security issue (e.g., ACL bypass under `--strict`, path traversal in `evrak_store/`, or MCP injection), please **do not** open a public issue.

Instead, report it privately to `muhammed.samil.albayrak@gmail.com` with steps to reproduce. We will acknowledge receipt within 72 hours and work on a fix promptly.
