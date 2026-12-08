/* distRA Social Spaces, Inter-Computer Transit, Face-to-Face Chat/Voice & Library UI */

let socialState = {
  travel: null,
  routes: [],
  vehicles: {},
  places: [],
  remotePath: "/",
  remoteItems: [],
};

function _escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function loadSocialView() {
  const root = document.getElementById("social-view");
  if (!root) return;
  try {
    const data = await api("/api/gui/travel/routes?probe=1");
    socialState.routes = data.routes || [];
    socialState.vehicles = data.vehicles || {};
    socialState.travel = data.state || null;
    if (socialState.travel && socialState.travel.active) {
      try {
        const rem = await api(`/api/gui/travel/remote-ls?path=${encodeURIComponent(socialState.remotePath || "/")}`);
        socialState.remoteItems = rem.items || [];
      } catch (_err) {
        socialState.remoteItems = [];
      }
    }
    renderSocialView();
  } catch (err) {
    root.innerHTML = `<div class="list-item" style="border-color:var(--danger);color:var(--danger);">Sosyal/Seyahat yüklenemedi: ${_escapeHtml(err.message)}</div>`;
  }
}

function renderSocialView() {
  const root = document.getElementById("social-view");
  if (!root) return;
  const t = socialState.travel || {};
  const origin = t.origin || {};
  const activeVisit = Boolean(t.active);

  const statusPill = activeVisit
    ? `<span class="status-pill online">ZİYARETTE: ${_escapeHtml(t.route_name || t.endpoint)}</span>`
    : `<span class="status-pill home">YEREL: ${_escapeHtml(origin.ulke || "local")} / ${_escapeHtml(origin.arazi || "disk0")}</span>`;

  let visitBanner = "";
  if (activeVisit) {
    const rb = t.remote_bina || {};
    const ro = t.remote_oda || {};
    const itemsHtml = (socialState.remoteItems || [])
      .map(
        it => `<button class="crumb" data-rpath="${_escapeHtml(socialState.remotePath === "/" ? "/" + it.name : socialState.remotePath + "/" + it.name)}">[${_escapeHtml(it.node_type)}] ${_escapeHtml(it.name)}</button>`
      )
      .join(" ");
    visitBanner = `
      <div class="social-card" style="border-color:var(--accent);margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div>
            <strong>${t.vehicle === "gemi" ? "⛴️ Gemi" : "🚌 Otobüs"} ile Uzak Ziyaret Aktif</strong>
            <div class="hint">Hedef: ${_escapeHtml(t.endpoint)} &bull; Bina: ${_escapeHtml(rb.name || "-")} &bull; Oda: ${_escapeHtml(ro.name || "-")} &bull; Yerel oturumlar korunuyor (${origin.active_session_count || 0})</div>
          </div>
          <button class="new-btn" id="travel-return-btn" style="border-color:var(--gold);color:var(--gold);">Kendi Bilgisayarıma Dön</button>
        </div>
        <div style="margin-top:10px;">
          <div class="hint" style="margin-bottom:6px;">Uzak Dizin (<code>${_escapeHtml(socialState.remotePath || "/")}</code>) <button class="crumb" id="remote-root-btn">/</button></div>
          <div id="remote-items-list" style="display:flex;gap:6px;flex-wrap:wrap;">${itemsHtml || '<span class="hint">İzinli öğe yok veya boş.</span>'}</div>
        </div>
      </div>
    `;
  }

  const routeRows = (socialState.routes || [])
    .map(r => {
      const p = r.probe || {};
      const online = Boolean(p.online);
      const vehIcon = r.vehicle === "gemi" ? "⛴️" : "🚌";
      return `
        <div class="social-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <strong>${vehIcon} ${_escapeHtml(r.name)}</strong>
              <span class="status-pill ${online ? "online" : "offline"}">${online ? "Çevrimiçi" : "Çevrimdışı"}</span>
              <div class="hint">${_escapeHtml(r.endpoint)} ${r.target_bina ? "&bull; Hedef Bina: " + _escapeHtml(r.target_bina) : ""} ${r.target_oda ? "/ Oda: " + _escapeHtml(r.target_oda) : ""}</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="new-btn route-embark-btn" data-id="${_escapeHtml(r.id)}" data-veh="${_escapeHtml(r.vehicle)}">Yolculuğa Çık</button>
              <button class="crumb route-del-btn" data-id="${_escapeHtml(r.id)}" style="color:var(--danger);border-color:var(--danger);">Sil</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
      <div>
        <h2 style="margin:0;font-size:18px;">Bilgisayarlar Arası Seyahat &amp; Sosyal Mekânlar</h2>
        <div class="hint">Otobüs ve gemi rotaları üzerinden başka arazilere konuk ziyaretçi oturumu (yerel disk ve veriler korunur).</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        ${statusPill}
        <button class="crumb" id="social-refresh-btn">Hatları Tara</button>
      </div>
    </div>

    <div id="transit-banner" class="transit-banner" style="display:none;"></div>
    ${visitBanner}

    <div class="social-card" style="margin-bottom:14px;">
      <h3 style="margin-bottom:8px;">Yeni Transit Rotası Ekle (Otobüs / Gemi)</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:8px;">
        <input id="rt-name" placeholder="Rota adı (ör. İstanbul Kafesi)" class="social-input" />
        <input id="rt-endpoint" placeholder="Endpoint (http://127.0.0.1:7475)" class="social-input" />
        <select id="rt-vehicle" class="social-input">
          <option value="otobus">🚌 Şehirlerarası Otobüs</option>
          <option value="gemi">⛴️ Kıtalararası Gemi</option>
        </select>
        <input id="rt-bina" placeholder="Hedef Bina (isteğe bağlı, ör. kafe)" class="social-input" />
        <input id="rt-oda" placeholder="Hedef Oda (isteğe bağlı, ör. salon)" class="social-input" />
      </div>
      <button class="new-btn" id="add-route-btn">Rotayı Kaydet</button>
    </div>

    <h3>Kayıtlı Transit Hatları</h3>
    <div class="social-grid" style="margin-bottom:16px;">
      ${routeRows || '<div class="hint">Henüz kayıtlı hat yok. Yukarıdan yeni bir otobüs veya gemi hattı ekleyin.</div>'}
    </div>

    <div id="social-extra-panels"></div>
  `;

  const refreshBtn = document.getElementById("social-refresh-btn");
  if (refreshBtn) refreshBtn.onclick = () => loadSocialView();

  const addBtn = document.getElementById("add-route-btn");
  if (addBtn) {
    addBtn.onclick = async () => {
      try {
        await api("/api/gui/travel/routes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: document.getElementById("rt-name").value,
            endpoint: document.getElementById("rt-endpoint").value,
            vehicle: document.getElementById("rt-vehicle").value,
            target_bina: document.getElementById("rt-bina").value,
            target_oda: document.getElementById("rt-oda").value,
          }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  }

  document.querySelectorAll(".route-del-btn").forEach(btn => {
    btn.onclick = async () => {
      try {
        await api("/api/gui/travel/routes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete", route_id: btn.dataset.id }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  });

  document.querySelectorAll(".route-embark-btn").forEach(btn => {
    btn.onclick = async () => {
      const banner = document.getElementById("transit-banner");
      const veh = btn.dataset.veh || "otobus";
      if (banner) {
        banner.style.display = "block";
        banner.className = "transit-banner moving";
        banner.textContent = `${veh === "gemi" ? "⛴️ Gemi sefere çıktı..." : "🚌 Otobüs yola çıktı..."} (Görsel geçiş — hedef bilgisayar doğrulanıyor)`;
      }
      try {
        const res = await api("/api/gui/travel/embark", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ route_id: btn.dataset.id, actor: state.actor, vehicle: veh }),
        });
        if (!res.ok) {
          if (banner) {
            banner.className = "transit-banner error";
            banner.textContent = res.travel_status === "denied"
              ? `Giriş Reddedildi: ${res.error || "Erişim izni yok"} (Yerel oturum korundu)`
              : `Hedef Çevrimdışı / Ulaşılamadı: ${res.error || "Bağlantı yok"} (Yerel oturum korundu)`;
          }
          return;
        }
        socialState.remotePath = "/";
        await loadSocialView();
      } catch (err) {
        if (banner) {
          banner.className = "transit-banner error";
          banner.textContent = `Yolculuk hatası: ${err.message}`;
        }
      }
    };
  });

  const retBtn = document.getElementById("travel-return-btn");
  if (retBtn) {
    retBtn.onclick = async () => {
      await api("/api/gui/travel/return", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      socialState.remotePath = "/";
      await loadSocialView();
    };
  }

  const rootBtn = document.getElementById("remote-root-btn");
  if (rootBtn) {
    rootBtn.onclick = async () => {
      socialState.remotePath = "/";
      await loadSocialView();
    };
  }

  document.querySelectorAll("#remote-items-list button[data-rpath]").forEach(b => {
    b.onclick = async () => {
      socialState.remotePath = b.dataset.rpath;
      await loadSocialView();
    };
  });
}

window.loadSocialView = loadSocialView;
