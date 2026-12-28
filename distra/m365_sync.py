"""Read-only Microsoft 365 (SharePoint, OneDrive, Outlook) sync into Kent A Medicavet archive.

Uses pure-stdlib HTTP (`urllib.request`) with OAuth 2.0 Client Credentials flow against
Microsoft Graph (`https://graph.microsoft.com/v1.0`). No third-party packages required.

Environment variables (all optional; sync is skipped cleanly when unconfigured):
  MS_TENANT_ID       Directory (tenant) ID
  MS_CLIENT_ID       Application (client) ID
  MS_CLIENT_SECRET   Client secret value (never logged or returned in API responses)
  MS_SHAREPOINT_SITE Optional site identifier or hostname:/sites/path (e.g. medicavet.sharepoint.com:/sites/kalite)
  MS_DRIVE_FOLDER    Optional subfolder inside the drive root to sync (default: root)
  MS_MAIL_USER       Optional user principal name for Outlook inbox sync (e.g. muhammeda@medicavet.com)
  MS_MAIL_TOP        Max recent emails to fetch (default: 15)
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

from .kernel import DistraKernel
from .medicavet_city import (
    SUPPORTED_OFFICE_EXTS,
    SUPPORTED_TEXT_EXTS,
    extract_document_text,
    import_archive_document,
)

GRAPH_BASE = "https://graph.microsoft.com/v1.0"
TOKEN_URL_TMPL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
ALLOWED_EXTS = SUPPORTED_TEXT_EXTS | SUPPORTED_OFFICE_EXTS
_TAG_RE = re.compile(r"<[^>]+>")


class M365Error(RuntimeError):
    """Raised when Microsoft Graph authentication or fetch fails."""


@dataclass(frozen=True, slots=True)
class M365Config:
    tenant_id: str
    client_id: str
    client_secret: str
    sharepoint_site: str = ""
    drive_folder: str = ""
    mail_user: str = ""
    mail_top: int = 15

    @property
    def configured(self) -> bool:
        return bool(self.tenant_id and self.client_id and self.client_secret)

    def public_status(self) -> dict[str, Any]:
        return {
            "configured": self.configured,
            "tenant_id_set": bool(self.tenant_id),
            "client_id_set": bool(self.client_id),
            "client_secret_set": bool(self.client_secret),
            "sharepoint_site": self.sharepoint_site or None,
            "drive_folder": self.drive_folder or None,
            "mail_user": self.mail_user or None,
            "mail_top": self.mail_top,
        }


def load_m365_config() -> M365Config:
    """Load Microsoft 365 Graph credentials and scope from environment variables."""
    raw_top = (os.environ.get("MS_MAIL_TOP") or "15").strip()
    try:
        mail_top = max(1, min(50, int(raw_top)))
    except ValueError:
        mail_top = 15
    return M365Config(
        tenant_id=(os.environ.get("MS_TENANT_ID") or "").strip(),
        client_id=(os.environ.get("MS_CLIENT_ID") or "").strip(),
        client_secret=(os.environ.get("MS_CLIENT_SECRET") or "").strip(),
        sharepoint_site=(os.environ.get("MS_SHAREPOINT_SITE") or "").strip(),
        drive_folder=(os.environ.get("MS_DRIVE_FOLDER") or "").strip().strip("/"),
        mail_user=(os.environ.get("MS_MAIL_USER") or "").strip(),
        mail_top=mail_top,
    )


def _http_json(req: urllib.request.Request, *, timeout: float = 30.0) -> dict[str, Any]:
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="ignore")[:220]
        raise M365Error(f"Microsoft Graph HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise M365Error(f"Microsoft Graph bağlantı hatası: {exc}") from exc


def fetch_access_token(cfg: M365Config, *, timeout: float = 20.0) -> str:
    """Obtain an app-only OAuth2 bearer token using Client Credentials flow."""
    if not cfg.configured:
        raise M365Error("Microsoft 365 yapılandırılmamış (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET gerekli).")
    url = TOKEN_URL_TMPL.format(tenant=urllib.parse.quote(cfg.tenant_id, safe=""))
    body = urllib.parse.urlencode({
        "client_id": cfg.client_id,
        "client_secret": cfg.client_secret,
        "scope": "https://graph.microsoft.com/.default",
        "grant_type": "client_credentials",
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    data = _http_json(req, timeout=timeout)
    token = str(data.get("access_token") or "").strip()
    if not token:
        raise M365Error("Microsoft Graph access_token döndürmedi.")
    return token


def _graph_get(token: str, path: str, *, timeout: float = 30.0) -> dict[str, Any]:
    url = path if path.startswith("https://") else f"{GRAPH_BASE}{path}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        method="GET",
    )
    return _http_json(req, timeout=timeout)


def _graph_download(token: str, path: str, *, timeout: float = 60.0) -> bytes:
    url = path if path.startswith("https://") else f"{GRAPH_BASE}{path}"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="ignore")[:220]
        raise M365Error(f"Microsoft Graph dosya indirme HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise M365Error(f"Microsoft Graph dosya indirme hatası: {exc}") from exc


def _resolve_site_id(token: str, site_spec: str) -> str:
    if ":" in site_spec and not site_spec.startswith("https://"):
        info = _graph_get(token, f"/sites/{site_spec}")
        return str(info["id"])
    if "," in site_spec:
        return site_spec
    info = _graph_get(token, f"/sites/{urllib.parse.quote(site_spec, safe='')}")
    return str(info["id"])


def _strip_html(text: str) -> str:
    plain = _TAG_RE.sub(" ", text or "")
    return re.sub(r"\s+", " ", plain).strip()


def sync_sharepoint_documents(
    kernel: DistraKernel,
    token: str,
    cfg: M365Config,
    *,
    owner: str | None = None,
    max_files: int = 25,
) -> dict[str, Any]:
    """Fetch supported files from a SharePoint site's default document library into the archive cabinet."""
    if not cfg.sharepoint_site:
        return {"skipped": True, "reason": "MS_SHAREPOINT_SITE ayarlı değil.", "imported": [], "errors": []}

    site_id = _resolve_site_id(token, cfg.sharepoint_site)
    drive_info = _graph_get(token, f"/sites/{site_id}/drive")
    drive_id = str(drive_info["id"])

    if cfg.drive_folder:
        folder_q = urllib.parse.quote(cfg.drive_folder, safe="/")
        listing = _graph_get(token, f"/drives/{drive_id}/root:/{folder_q}:/children?$top=100")
    else:
        listing = _graph_get(token, f"/drives/{drive_id}/root/children?$top=100")

    items = listing.get("value") or []
    imported: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for item in items:
        if len(imported) >= max_files:
            break
        if "folder" in item or not item.get("file"):
            continue
        name = str(item.get("name") or "")
        ext = os.path.splitext(name)[1].lower()
        if ext not in ALLOWED_EXTS:
            continue
        item_id = str(item.get("id") or "")
        try:
            raw = _graph_download(token, f"/drives/{drive_id}/items/{item_id}/content")
            text = extract_document_text(name, raw)
            if not text:
                continue
            imported.append(import_archive_document(kernel, name=name, content=text, owner=owner))
        except Exception as exc:
            errors.append({"file": name, "error": str(exc)})
    return {"skipped": False, "imported": imported, "errors": errors}


def sync_outlook_messages(
    kernel: DistraKernel,
    token: str,
    cfg: M365Config,
    *,
    owner: str | None = None,
) -> dict[str, Any]:
    """Fetch recent Outlook messages for `MS_MAIL_USER` into the archive cabinet."""
    if not cfg.mail_user:
        return {"skipped": True, "reason": "MS_MAIL_USER ayarlı değil.", "imported": [], "errors": []}

    user_q = urllib.parse.quote(cfg.mail_user, safe="")
    select = "id,subject,from,receivedDateTime,bodyPreview,body"
    data = _graph_get(
        token,
        f"/users/{user_q}/messages?$top={cfg.mail_top}&$orderby=receivedDateTime%20desc&$select={select}",
    )
    messages = data.get("value") or []
    imported: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for msg in messages:
        msg_id = str(msg.get("id") or "")[:12] or "mail"
        subject = str(msg.get("subject") or "konusuz").strip()
        received = str(msg.get("receivedDateTime") or "")[:10]
        sender = ((msg.get("from") or {}).get("emailAddress") or {}).get("address") or ""
        body_obj = msg.get("body") or {}
        raw_body = str(body_obj.get("content") or msg.get("bodyPreview") or "")
        body_text = _strip_html(raw_body) if str(body_obj.get("contentType") or "").lower() == "html" else raw_body.strip()
        doc_text = (
            f"Konu: {subject}\n"
            f"Gönderen: {sender}\n"
            f"Tarih: {received}\n\n"
            f"{body_text}"
        ).strip()
        doc_name = f"eposta-{received or 'guncel'}-{msg_id}.txt"
        try:
            imported.append(
                import_archive_document(
                    kernel,
                    name=doc_name,
                    content=doc_text,
                    folder="eposta-kayitlari",
                    subfolder="gelen",
                    owner=owner,
                )
            )
        except Exception as exc:
            errors.append({"message": subject, "error": str(exc)})
    return {"skipped": False, "imported": imported, "errors": errors}


def sync_m365_to_medicavet_archive(
    kernel: DistraKernel,
    *,
    owner: str | None = None,
    config: M365Config | None = None,
) -> dict[str, Any]:
    """Run a single read-only SharePoint + Outlook sync into Kent A Medicavet's archive cabinet."""
    cfg = config or load_m365_config()
    if not cfg.configured:
        return {
            "ok": False,
            "configured": False,
            "reason": "MS_TENANT_ID, MS_CLIENT_ID ve MS_CLIENT_SECRET tanımlı değil.",
            "sharepoint": {"skipped": True, "imported": [], "errors": []},
            "outlook": {"skipped": True, "imported": [], "errors": []},
        }
    token = fetch_access_token(cfg)
    sp = sync_sharepoint_documents(kernel, token, cfg, owner=owner)
    mail = sync_outlook_messages(kernel, token, cfg, owner=owner)
    return {
        "ok": True,
        "configured": True,
        "sharepoint": sp,
        "outlook": mail,
        "imported_count": len(sp["imported"]) + len(mail["imported"]),
    }
