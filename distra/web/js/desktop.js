let state = { current_id: null, place: null, actor: "egemen", allowed: [] };
const ctxMenu = document.getElementById("ctx-menu");

const ICONS = {
  ulke: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`,
  arazi: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="1.8"><path d="M3 17l5-6 4 4 4-6 5 8H3z"/><path d="M3 20h18"/></svg>`,
  beylik: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="1.8"><path d="M4 17l2-9 6 4 6-4 2 9H4z"/><path d="M4 20h16"/></svg>`,
  saray: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="1.8"><path d="M12 3c-3 0-5 2.5-5 5h10c0-2.5-2-5-5-5z"/><path d="M4 8h16v12H4z"/><path d="M8 12v8M12 12v8M16 12v8"/></svg>`,
  bina: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="1.8"><rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/></svg>`,
  kat: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="1.8"><path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z"/><path d="M3 12l9 4.5 9-4.5"/><path d="M3 16.5L12 21l9-4.5"/></svg>`,
  oda: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#5eead4" stroke-width="1.8"><rect x="5" y="3" width="14" height="18" rx="1"/><circle cx="15.5" cy="12" r="1" fill="#5eead4"/><path d="M3 21h18"/></svg>`,
  masa: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="1.8"><rect x="3" y="7" width="18" height="3" rx="1"/><path d="M6 10v9M18 10v9M9 14h6"/></svg>`,
  dolap: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="1.8"><rect x="5" y="3" width="14" height="18" rx="1"/><path d="M5 9h14M5 15h14M10 6h4M10 12h4M10 18h4"/></svg>`,
  klasor: `<svg width="24" height="24" viewBox="0 0 24 24" fill="rgba(59,130,246,0.22)" stroke="#3b82f6" stroke-width="1.8"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z"/></svg>`,
  dosya: `<svg width="24" height="24" viewBox="0 0 24 24" fill="rgba(251,191,36,0.14)" stroke="#eab308" stroke-width="1.8"><path d="M6 3h9l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5"/></svg>`,
  evrak: `<svg width="24" height="24" viewBox="0 0 24 24" fill="rgba(226,232,240,0.08)" stroke="#e2e8f0" stroke-width="1.8"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h6M9 16h6"/></svg>`
};

function displayName(node) {
  if (!node || !node.name) return "";
  if (node.node_type === "evrak") {
    return node.name.replace(/\.(txt|md|json|log|csv)$/i, "");
  }
  return node.name;
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "API error");
  return data;
}

async function load(nodeId = null) {
  state.current_id = nodeId;
  const params = new URLSearchParams();
  if (nodeId) params.set("node_id", nodeId);
  if (state.actor) params.set("actor", state.actor);
  // The city of a visit could not be shown: the page is at home until one asks for that city again. The 3D view keeps to it, too.
  if (window.visitMissed) params.set("home", "1");
  const q = params.toString() ? `?${params.toString()}` : "";
  const data = await api(`/api/gui/state${q}`);
  window.visitMissed = Boolean(data.remote_visit) && !data.remote_visit.active;
  render(data);
}

/** In which city one is, and why: a visit goes on, or its city does not answer and the page shows home. */
function visitNote(visit) {
  if (!visit) return "";
  const name = `“${escapeHtml(visit.route_name || visit.endpoint)}” ziyaretindesiniz`;
  if (visit.active) return `<div class="hint" style="margin-top:6px;">${name}. Bu şehrin odalarını 3B dünyada gezebilirsiniz.</div>`;
  return `<div class="hint" style="margin:6px 0;">${name}, ama o şehre bağlanılamadı. Kendi şehriniz gösteriliyor.</div>
    <button class="crumb" id="visit-again-btn">Yeniden dene</button> <button class="crumb" id="visit-end-btn">Ziyareti bitir</button>`;
}
/** Asks for the city of the visit again; `end`: ends the visit instead. */
async function decideVisit(end) {
  try {
    if (end) await api("/api/gui/travel/return", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    window.visitMissed = false;
    await load(state.current_id);
    if (window.visitMissed) alert("O şehre yine bağlanılamadı.");
  } catch (err) {
    alert(err.message);
  }
}

function render(data) {
  // The server knows who sits at this computer; never act as a generic "egemen". This page works at home also during a visit,
  // so the name that one has in the other city (`viewer_actor`) is not for here.
  state.actor = data.local_actor || data.viewer_actor || state.actor;
  document.getElementById("actor-label").textContent = state.actor;
  // The place on the screen, in which new things are made: also at the start, when one has chosen none. The list of the countries has none.
  state.place = data.current?.id ?? null;
  const bc = document.getElementById("breadcrumbs");
  bc.innerHTML = "";
  const rootBtn = document.createElement("button");
  rootBtn.className = "crumb";
  rootBtn.textContent = "/ (Ülkeler)";
  rootBtn.onclick = () => load("__root__");
  bc.appendChild(rootBtn);
  data.ancestors.forEach(a => {
    const b = document.createElement("button");
    b.className = "crumb";
    b.textContent = `${a.node_type}:${displayName(a)}`;
    b.onclick = () => load(a.id);
    bc.appendChild(b);
  });

  // Render Son AI Ajan Çıktıları in right panel
  const roBox = document.getElementById("recent-outputs-box");
  if (roBox) {
    const outs = data.recent_agent_outputs || [];
    if (!outs.length) {
      roBox.innerHTML = `<div class="hint">Henüz ajan raporu yok.</div>`;
    } else {
      roBox.innerHTML = "";
      outs.slice(0, 6).forEach(o => {
        const d = document.createElement("div");
        d.className = "list-item";
        d.style.cursor = "pointer";
                d.innerHTML = `<strong style="color:var(--accent)">${escapeHtml(o.owner)}</strong> &bull; <span>${escapeHtml(o.name.replace(/\.(txt|md)$/i, ""))}</span><pre style="margin:6px 0 0;white-space:pre-wrap;font-family:monospace;font-size:11px;line-height:1.4;color:#cbd5e1;">${escapeHtml(o.content || o.preview)}</pre>`;
        d.onclick = () => { switchTab("spaces"); load(o.id); };
        roBox.appendChild(d);
      });
    }
  }

  // Render architectural building/floor/room switcher (non-folder spatial navigation)
  if (data.sovereignty) {
    document.getElementById("sovereignty-box").innerHTML =
      `<strong>${escapeHtml(data.sovereignty.ulke)}</strong> &bull; ${escapeHtml(data.sovereignty.arazi)}<br/><span class="hint">Şehir (Kök Yönetim): ${escapeHtml(data.sovereignty.beylik)}</span>${visitNote(data.remote_visit)}`;
    const again = document.getElementById("visit-again-btn");
    if (again) {
      again.onclick = () => decideVisit(false);
      document.getElementById("visit-end-btn").onclick = () => decideVisit(true);
    }
  }
  const archEl = document.getElementById("arch-tree");
  if (data.world_map && archEl) {
    const abroad = Boolean(data.remote_visit?.active);      // this page opens only what is at home
    archEl.innerHTML = "";
    data.world_map.forEach(b => {
      const grp = document.createElement("div");
      grp.className = "arch-group";
      const bTitle = document.createElement("div");
      bTitle.className = "arch-bldg";
      bTitle.textContent = (b.node_type === "saray" ? "🏰 " : "🏢 ") + b.name + (b.arazi_name ? ` (${b.arazi_name})` : "");
      if (abroad) bTitle.style.cursor = "default";
      else bTitle.onclick = () => load(b.id);
      grp.appendChild(bTitle);
      (b.floors || []).forEach(f => {
        const fEl = document.createElement("div");
        fEl.className = "arch-floor";
        fEl.textContent = f.name;
        grp.appendChild(fEl);
        (f.rooms || []).forEach(r => {
          const rBtn = document.createElement("button");
          rBtn.className = "arch-room" + (data.active_oda && data.active_oda.id === r.id ? " active" : "");
          rBtn.textContent = r.name;
          rBtn.disabled = abroad;
          rBtn.onclick = () => load(r.main_masa_id || r.id);
          grp.appendChild(rBtn);
        });
      });
      archEl.appendChild(grp);
    });
  }

  // Toggle physical wooden desk styling when sitting at a Masa
  const deskSurf = document.getElementById("desk-surface");
  const deskBadge = document.getElementById("desk-badge");
  if (deskSurf && data.current) {
    const isMasa = data.current.node_type === "masa";
    deskSurf.classList.toggle("is-desk", isMasa);
    if (deskBadge && isMasa) {
      deskBadge.textContent = `Fiziksel Masa: ${data.current.name} • Linux Çalışma Alanı`;
    }
  }

  // Render Desk & Cabinet tabs inside the current room
  const dt = document.getElementById("desk-tabs");
  if (dt) {
    dt.innerHTML = "";
    if (data.room_furniture && data.room_furniture.length) {
      data.room_furniture.forEach(f => {
        const btn = document.createElement("button");
        btn.className = "crumb";
        if (data.current && data.current.id === f.id) {
          btn.style.borderColor = "var(--accent)";
          btn.style.color = "var(--accent)";
        }
        btn.textContent = f.node_type === "masa" ? `Masa: ${f.name}` : `Dolap: ${f.name}`;
        btn.onclick = () => load(f.id);
        dt.appendChild(btn);
      });
    } else {
      dt.innerHTML = `<span class="hint">Mekân görünümü</span>`;
    }
  }

  const tb = document.getElementById("toolbar");
  tb.innerHTML = "";
  data.allowed.forEach(t => {
    const btn = document.createElement("button");
    btn.className = "new-btn";
    btn.textContent = `+ Yeni ${t}`;
    btn.onclick = () => createItem(t);
    tb.appendChild(btn);
  });
  if (data.allowed.includes("evrak") && window.renderPaperCreateToolbar) {
    window.renderPaperCreateToolbar(tb, data);
  }
  if (data.allowed.includes("evrak") && window.renderEvrakDeskToolbar) {
    window.renderEvrakDeskToolbar(tb, data);
  }
  if (data.allowed.includes("evrak") && window.renderResmiToolbar) {
    window.renderResmiToolbar(tb, data);
  }
  if (data.allowed.includes("evrak") && window.renderMuhasebeToolbar) {
    window.renderMuhasebeToolbar(tb, data);
  }

  document.getElementById("allowed-box").textContent =
    data.allowed.length ? data.allowed.join(", ") : "(Burada yeni öğe açılamaz)";

  const contentEl = document.getElementById("content");
  contentEl.innerHTML = "";
  if (data.current && data.current.node_type === "evrak") {
    if (data.paper_doc && window.renderPaperDocument) {
      window.renderPaperDocument(contentEl, data);
    } else {
      const ta = document.createElement("textarea");
      ta.value = data.evrak_content || "";
      const saveBtn = document.createElement("button");
      saveBtn.className = "new-btn";
      saveBtn.style.marginTop = "10px";
      saveBtn.textContent = "Evrakı Kaydet";
      saveBtn.onclick = async () => {
        await api("/api/gui/evrak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            parent_id: data.current.parent_id,
            name: data.current.name,
            content: ta.value,
            actor: state.actor
          })
        });
        load(data.current.id);
      };
      contentEl.appendChild(ta);
      contentEl.appendChild(saveBtn);
    }
  } else {
    const grid = document.createElement("div");
    grid.className = "grid";
    data.children.forEach(c => {
      const card = document.createElement("div");
      card.className = "node-card";
      const paperBadge = (c.node_type === "evrak" && c.metadata && c.metadata.paper_v1 && window.paperDocLabel)
        ? window.paperDocLabel(c.metadata.doc_kind)
        : c.node_type;
      card.innerHTML = `
        <div class="card-top">
          <div class="icon-box">${ICONS[c.node_type] || ""}</div>
          <div class="node-type">${escapeHtml(paperBadge)}</div>
        </div>
        <div class="node-name">${escapeHtml(displayName(c))}</div>
        <div class="node-owner">sahip: ${escapeHtml(c.owner)}</div>`;
      card.onclick = () => load(c.id);
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showObjectMenu(e.clientX, e.clientY, c);
      });
      grid.appendChild(card);
    });
    contentEl.appendChild(grid);
  }

  const sb = document.getElementById("sessions-box");
  const bb = document.getElementById("board-box");
  if (data.sessions) {
    sb.innerHTML = data.sessions.length
      ? data.sessions.map(s => `<div class="list-item">${escapeHtml(s.actor)} [${escapeHtml(s.actor_kind)}]</div>`).join("")
      : "Aktif oturum yok.";
  } else { sb.textContent = "Bir odaya girin."; }

  if (data.board) {
    bb.innerHTML = data.board.length
      ? data.board.map(m => `<div class="list-item"><strong>${escapeHtml(m.actor)}</strong> [${escapeHtml(m.kind)}]: ${escapeHtml(m.content)}</div>`).join("")
      : "Pano boş.";
  } else { bb.textContent = "Bir odaya girin."; }

  const ab = document.getElementById("audit-box");
  if (data.audit && data.audit.length) {
    ab.innerHTML = data.audit.slice(0, 8).map(a =>
      `<div class="trace-step"><strong>${escapeHtml(a.actor)}</strong> &bull; ${escapeHtml(a.action)} (${escapeHtml(a.details)})</div>`
    ).join("");
  }

  state.allowed = data.allowed;
}

function showObjectMenu(x, y, node) {
  ctxMenu.innerHTML = `<div class="ctx-title">${escapeHtml(node.node_type)}: ${escapeHtml(node.name)}</div>`;
  const openBtn = document.createElement("button");
  openBtn.className = "ctx-item";
  openBtn.textContent = "İçine Gir / Aç";
  openBtn.onclick = () => { ctxMenu.style.display = "none"; load(node.id); };
  ctxMenu.appendChild(openBtn);

  const renBtn = document.createElement("button");
  renBtn.className = "ctx-item";
  renBtn.textContent = "Yeniden Adlandır";
  renBtn.onclick = async () => {
    ctxMenu.style.display = "none";
    const newName = prompt(`'${node.name}' için yeni ad:`, node.name);
    if (!newName || newName === node.name) return;
    try {
      await api("/api/gui/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: node.id, new_name: newName, actor: state.actor })
      });
      load(state.current_id);
    } catch (err) { alert(err.message); }
  };
  ctxMenu.appendChild(renBtn);

  const delBtn = document.createElement("button");
  delBtn.className = "ctx-item danger";
  delBtn.textContent = "Sil";
  delBtn.onclick = async () => {
    ctxMenu.style.display = "none";
    if (!confirm(`'${node.name}' (${node.node_type}) silinsin mi?`)) return;
    try {
      await api("/api/gui/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: node.id, actor: state.actor })
      });
      load(state.current_id);
    } catch (err) { alert(err.message); }
  };
  ctxMenu.appendChild(delBtn);

  ctxMenu.style.left = `${x}px`;
  ctxMenu.style.top = `${y}px`;
  ctxMenu.style.display = "block";
}

async function createItem(nodeType) {
  const name = prompt(`Yeni ${nodeType} adı:`);
  if (!name) return;
  try {
    if (nodeType === "evrak") {
      await api("/api/gui/evrak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_id: state.place, name, new: true, content: "", actor: state.actor })
      });
    } else {
      await api("/api/gui/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_id: state.place, node_type: nodeType, name, actor: state.actor })
      });
    }
    load(state.current_id);
  } catch (err) { alert(err.message); }
}

document.getElementById("canvas").addEventListener("contextmenu", (e) => {
  e.preventDefault();
  ctxMenu.innerHTML = `<div class="ctx-title">Sağ Tık → Yeni</div>`;
  if (!state.allowed || !state.allowed.length) {
    ctxMenu.innerHTML += `<div class="ctx-title">(Burada öğe açılamaz)</div>`;
  } else {
    state.allowed.forEach(t => {
      const item = document.createElement("button");
      item.className = "ctx-item";
      item.textContent = `Yeni ${t}`;
      item.onclick = () => { ctxMenu.style.display = "none"; createItem(t); };
      ctxMenu.appendChild(item);
    });
  }
  ctxMenu.style.left = `${e.clientX}px`;
  ctxMenu.style.top = `${e.clientY}px`;
  ctxMenu.style.display = "block";
});
window.addEventListener("click", (e) => {
  ctxMenu.style.display = "none";
  const { hide } = e.target.dataset || {};             // <button data-hide="id">: closes the box with this id
  if (hide) document.getElementById(hide).style.display = "none";
});

document.getElementById("run-agent-btn").onclick = async () => {
  try {
    const res = await api("/api/gui/run-agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const box = document.getElementById("agent-trace-box");
    const stepsEl = document.getElementById("agent-trace-steps");
    const finalEl = document.getElementById("agent-trace-final");
    stepsEl.innerHTML = "";
    (res.steps || []).forEach((s, idx) => {
      const b = document.createElement("button");
      b.className = "crumb";
      b.textContent = `${idx + 1}. ${s.label}`;
      b.onclick = () => load(s.node_id);
      stepsEl.appendChild(b);
    });
    finalEl.textContent = "Ajan ana-oda içine masasını kurdu, ajan-ofisi binasında kat-1/arsiv-odasi/mavi-dolap altında proje evrakını düzenledi.";
    box.style.display = "block";
    load(res.oda_id);
  } catch (err) { alert(err.message); }
};

document.getElementById("run-ollama-btn").onclick = async () => {
  const model = document.getElementById("ollama-model").value.trim() || "qwen2.5:7b";
  const task = document.getElementById("ollama-task").value.trim();
  if (!task) { alert("Lütfen Ollama ajanına bir görev yazın."); return; }
  const btn = document.getElementById("run-ollama-btn");
  btn.textContent = "Ajan düşünüyor...";
  btn.disabled = true;
  try {
    const res = await api("/api/gui/run-ollama", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, task, current_node_id: state.place })
    });
    const box = document.getElementById("agent-trace-box");
    const stepsEl = document.getElementById("agent-trace-steps");
    const finalEl = document.getElementById("agent-trace-final");
    stepsEl.innerHTML = (res.trace || []).map(t =>
      t.type === "tool"
        ? `<span class="crumb">${Number(t.step)}. ${escapeHtml(t.tool)} (${t.ok ? "OK" : "HATA"})</span>`
        : `<span class="crumb">${Number(t.step)}. Yanıt</span>`
    ).join("");
    finalEl.textContent = res.final || "";
    box.style.display = "block";
    load(state.current_id);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.textContent = "Ollama ile Çalıştır";
    btn.disabled = false;
  }
};

const LAST_VIEW = "distra.lastView";
/** The page opens in 3D, or in the view that was used last. ?mode=2d and ?mode=3d decide for one visit. */
function firstView() {
  const asked = new URLSearchParams(window.location.search).get("mode");
  if (asked === "2d" || asked === "3d") return asked;
  let last = null;
  try { last = localStorage.getItem(LAST_VIEW); } catch (_) { /* private mode */ }
  if (last === "2d") return "2d";
  const gl = document.createElement("canvas").getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return gl ? "3d" : "2d";
}

function switchTab(tab) {
  const sp = document.getElementById("spaces-view");
  const d3 = document.getElementById("twin3d-view");
  const st = document.getElementById("staff-view");
  const so = document.getElementById("social-view");
  const b1 = document.getElementById("tab-spaces-btn");
  const b3 = document.getElementById("tab-3d-btn");
  const b2 = document.getElementById("tab-staff-btn");
  const b4 = document.getElementById("tab-social-btn");
  if (tab !== "3d") {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (typeof window.__distraStop3D === "function") window.__distraStop3D();
  } else if (typeof _closeRealtimeConnections === "function") _closeRealtimeConnections();  // the 3D view has its own chat and voice
  [sp, d3, st, so].forEach(el => { if (el) el.style.display = "none"; });
  [b1, b3, b2, b4].forEach(b => {
    if (!b) return;
    b.style.borderColor = "var(--border)";
    b.style.color = "var(--text)";
  });
  if (tab === "staff") {
    st.style.display = "block";
    b2.style.borderColor = "var(--accent)"; b2.style.color = "var(--accent)";
    loadStaffView();
  } else if (tab === "social") {
    if (so) so.style.display = "block";
    if (b4) { b4.style.borderColor = "var(--accent)"; b4.style.color = "var(--accent)"; }
    if (typeof loadSocialView === "function") loadSocialView();
  } else if (tab === "3d") {
    d3.style.display = "block";
    b3.style.borderColor = "var(--accent)"; b3.style.color = "var(--accent)";
    render3DTwin();
  } else {
    sp.style.display = "block";
    b1.style.borderColor = "var(--accent)"; b1.style.color = "var(--accent)";
  }
  document.body.classList.toggle("view-3d", tab === "3d");
  try { localStorage.setItem(LAST_VIEW, tab === "3d" ? "3d" : "2d"); } catch (_) { /* private mode */ }
  if (typeof updateViewCycleButton === "function") updateViewCycleButton();
}
// One camera button cycles 2B -> 3B -> top-down -> 2B (#29). The view changes; positions and layouts do not.
const VIEW_NAMES = { "2b": "2B masaüstü", "3b": "3B", "tepe": "tepeden" };
const VIEW_NEXT = { "2b": "3b", "3b": "tepe", "tepe": "2b" };
function currentView() {
  const d3 = document.getElementById("twin3d-view");
  if (!d3 || d3.style.display === "none") return "2b";
  return (window.__distraTwinView && window.__distraTwinView.camMode === "topdown") ? "tepe" : "3b";
}
function updateViewCycleButton() {
  const btn = document.getElementById("view-cycle-btn");
  if (!btn) return;
  const now = currentView();
  const label = `Görünüm: ${VIEW_NAMES[now]}. Sonraki: ${VIEW_NAMES[VIEW_NEXT[now]]}`;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  document.getElementById("view-cycle-badge").textContent = { "2b": "2B", "3b": "3B", "tepe": "⬒" }[now];
}
window.updateViewCycleButton = updateViewCycleButton;
function cycleView() {
  const next = VIEW_NEXT[currentView()];
  window.__distraTwinView = window.__distraTwinView || {};
  if (next === "3b") {
    window.__distraTwinView.camMode = null;  // the walking camera used last
    switchTab("3d");
  } else if (next === "tepe") {
    if (typeof window.__distraSetCamMode === "function") window.__distraSetCamMode("topdown");
    else window.__distraTwinView.camMode = "topdown";
  } else {
    window.__distraTwinView.camMode = null;
    switchTab("spaces");
  }
  updateViewCycleButton();
}
document.getElementById("view-cycle-btn").onclick = cycleView;
document.getElementById("tab-spaces-btn").onclick = () => switchTab("spaces");
document.getElementById("tab-3d-btn").onclick = () => switchTab("3d");
document.getElementById("tab-staff-btn").onclick = () => switchTab("staff");
const tabSocialBtn = document.getElementById("tab-social-btn");
if (tabSocialBtn) tabSocialBtn.onclick = () => switchTab("social");
