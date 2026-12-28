# distRA on Rancher / Kubernetes — two private cities

`two-cities.yaml` starts two persistent distRA city nodes:

| City | Country / Land | Sovereign | Café |
|---|---|---|---|
| `istanbul` | `turkiye` / `marmara` | `alice` | `galata-kafe` |
| `taskent` | `ozbekistan` / `taskent` | `bob` | `chorsu-kafe` |

Each pod runs `python3 -m distra.cluster_bootstrap`, which seeds the world idempotently
(starter palace, café, library with a sample book, a bus route to the other city) and serves:

- **Federation API** on `:7474` (`/api/v1`, `/healthz`, `/readyz`), strict ACL on (non-loopback bind).
- **GUI** on `127.0.0.1:8484` *inside the pod*. There is no Service, Ingress or NodePort for it.

## Security model

- Namespace enforces Pod Security `restricted`; pods run as UID 10001, read-only root filesystem, no capabilities.
- `NetworkPolicy` admits only traffic between distRA pods, and only on port 7474.
- Saray full shell is disabled (`DISTRA_DISABLE_SARAY_SHELL=1`); remote desks use the restricted terminal.
- Worlds live on a 1 GiB `PersistentVolumeClaim` per city and survive pod restarts.
- The source is cloned at start from `DISTRA_REF` (default `main`). Pin it to a release tag for reproducible deployments.

## Deploy

```bash
kubectl apply -f deploy/rancher/two-cities.yaml
# Optional: connect Kent A (istanbul) Medicavet staff to Gemini free tier
kubectl -n distra create secret generic distra-gemini --from-literal=api-key="AIza..."
# Optional: connect Kent A (istanbul) permanently to Microsoft 365 (SharePoint & Outlook)
kubectl -n distra create secret generic distra-m365 \
  --from-literal=tenant-id="<TENANT_ID>" \
  --from-literal=client-id="<CLIENT_ID>" \
  --from-literal=client-secret="<CLIENT_SECRET>" \
  --from-literal=sharepoint-site="medicavet.sharepoint.com:/sites/<SITE>" \
  --from-literal=mail-user="muhammeda@medicavet.com"
kubectl -n distra rollout restart deploy/istanbul
kubectl -n distra rollout status deploy/istanbul deploy/taskent
```

`istanbul` (Kent A) runs with `DISTRA_MEDICAVET_AUTO=1`, which creates the single-floor Medicavet building (5 rooms, 4 staff) and the palace mailbox, and starts the hourly mail dispatch cycle automatically when the pod starts. The secret `distra-gemini` is optional so the pod still starts before a key is added.

## Open a GUI (only from your machine)

```bash
kubectl -n distra port-forward deploy/istanbul 18484:8484
kubectl -n distra port-forward deploy/taskent 18485:8484
```

Then browse to <http://127.0.0.1:18484> and <http://127.0.0.1:18485>. Take the bus at the stop to visit the other city.

## Exposing the GUI on a network (optional)

Only if you really need it: set `DISTRA_GUI_HOST=0.0.0.0` **and** `DISTRA_GUI_TOKEN` (from a Secret).
`cluster_bootstrap` refuses to start a non-loopback GUI without a token. Open the page once as
`/?token=<token>`; the browser keeps it for the session and sends it with every `/api/gui/*` call.

## Docker Compose

The same two cities on one machine: see `docker-compose.yml` in the repository root.

## Remove

```bash
kubectl delete namespace distra   # also deletes the PVCs and the worlds in them
```
