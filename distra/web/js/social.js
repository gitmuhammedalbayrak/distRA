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
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function loadSocialView() {
  const root = document.getElementById("social-view");
  if (!root) return;
  try {
    const [data, placesRes] = await Promise.all([
      api("/api/gui/travel/routes?probe=1"),
      api(`/api/gui/public/places?actor=${encodeURIComponent(state.actor)}&include_closed=1`),
    ]);
    socialState.routes = data.routes || [];
    socialState.vehicles = data.vehicles || {};
    socialState.travel = data.state || null;
    socialState.places = placesRes.places || [];
    if (socialState.travel && socialState.travel.active) {
      try {
        const rem = await api(`/api/gui/travel/remote-ls?path=${encodeURIComponent(socialState.remotePath || "/")}`);
        socialState.remoteItems = rem.items || [];
      } catch (_err) {
        socialState.remoteItems = null;      // no answer from there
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
            <div class="hint">Hedef: ${_escapeHtml(t.endpoint)} &bull; Bina: ${_escapeHtml(rb.name || "-")} &bull; Oda: ${_escapeHtml(ro.name || "-")} &bull; Yerel oturumlar korunuyor (${Number(origin.active_session_count) || 0})</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="new-btn" id="travel-enter-3d-btn" style="background:linear-gradient(135deg,#0d9488,#2563eb);border:none;color:#fff;">3D Dünyasını Gez</button>
            <button class="new-btn" id="travel-return-btn" style="border-color:var(--gold);color:var(--gold);">Kendi Bilgisayarıma Dön</button>
          </div>
        </div>
        <div style="margin-top:10px;">
          <div class="hint" style="margin-bottom:6px;">Uzak Dizin (<code>${_escapeHtml(socialState.remotePath || "/")}</code>) <button class="crumb" id="remote-root-btn">/</button></div>
          <div id="remote-items-list" style="display:flex;gap:6px;flex-wrap:wrap;">${itemsHtml || `<span class="hint">${socialState.remoteItems ? "İzinli öğe yok veya boş." : "O şehirden şu anda yanıt alınamıyor."}</span>`}</div>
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
        socialState.remotePath = (res.state && res.state.remote_bina && res.state.remote_bina.path) || "/";
        window.visitMissed = false;
        await Promise.all([loadSocialView(), load(state.current_id)]);
      } catch (err) {
        if (banner) {
          banner.className = "transit-banner error";
          banner.textContent = `Yolculuk hatası: ${err.message}`;
        }
      }
    };
  });

  const enter3dBtn = document.getElementById("travel-enter-3d-btn");
  if (enter3dBtn) {
    enter3dBtn.onclick = () => {
      window.visitMissed = false;      // that asks for the other city again
      switchTab("3d");
    };
  }

  const retBtn = document.getElementById("travel-return-btn");
  if (retBtn) {
    retBtn.onclick = async () => {
      await api("/api/gui/travel/return", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      socialState.remotePath = "/";
      await Promise.all([loadSocialView(), load(state.current_id)]);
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

let chatVoiceState = {
  roomId: "",
  remote: false,
  bubbles: [],
  history: [],
  showHistory: false,
  micOn: false,
  voiceStates: {},
  eventSource: null,
  localStream: null,
  peers: {},
  signalTimer: null,
};

function _closeRealtimeConnections() {
  if (chatVoiceState.eventSource) {
    try { chatVoiceState.eventSource.close(); } catch (_e) {}
    chatVoiceState.eventSource = null;
  }
  if (chatVoiceState.signalTimer) {
    clearInterval(chatVoiceState.signalTimer);
    chatVoiceState.signalTimer = null;
  }
  if (chatVoiceState.localStream) {
    chatVoiceState.localStream.getTracks().forEach(t => { try { t.stop(); } catch (_e) {} });
    chatVoiceState.localStream = null;
  }
  Object.values(chatVoiceState.peers).forEach(pc => { try { pc.close(); } catch (_e) {} });
  chatVoiceState.peers = {};
  chatVoiceState.micOn = false;
}

function _renderBubblesAndHistory() {
  const bEl = document.getElementById("chat-bubbles-live");
  if (bEl) {
    const now = Date.now();
    chatVoiceState.bubbles = chatVoiceState.bubbles.filter(b => b.expiresAt > now);
    bEl.innerHTML = chatVoiceState.bubbles.length
      ? chatVoiceState.bubbles.map(b => `<div class="chat-bubble-row"><strong>${_escapeHtml(b.actor)}:</strong> ${_escapeHtml(b.text)}</div>`).join("")
      : `<div class="hint">Şu an aktif konuşma balonu yok.</div>`;
  }
  const hWrap = document.getElementById("chat-history-wrap");
  if (hWrap) {
    hWrap.style.display = chatVoiceState.showHistory ? "block" : "none";
    if (chatVoiceState.showHistory) {
      hWrap.innerHTML = chatVoiceState.history.length
        ? chatVoiceState.history.slice(-12).map(h => `<div class="hint">&bull; <strong>${_escapeHtml(h.actor)}</strong>: ${_escapeHtml(h.text)}</div>`).join("")
        : `<div class="hint">Kısa oturum geçmişi boş.</div>`;
    }
  }
  const vEl = document.getElementById("voice-peers-list");
  if (vEl) {
    const entries = Object.values(chatVoiceState.voiceStates || {});
    vEl.innerHTML = entries.length
      ? entries.map(v => `<span class="status-pill ${v.mic_on ? "online" : "home"}">${_escapeHtml(v.actor)}: ${v.mic_on ? "Mikrofon Açık" : "Mikrofon Kapalı"}</span>`).join(" ")
      : `<span class="hint">Odada ses katılımcısı yok (Ses kaydedilmez).</span>`;
  }
  const micBtn = document.getElementById("voice-mic-toggle");
  if (micBtn) {
    micBtn.textContent = chatVoiceState.micOn
      ? "🎙️ Mikrofon: Açık (Kapat)"
      : "🔇 Mikrofon: Kapalı (Ses Kaydedilmez)";
    micBtn.style.borderColor = chatVoiceState.micOn ? "#4ade80" : "var(--border)";
    micBtn.style.color = chatVoiceState.micOn ? "#4ade80" : "var(--text)";
  }
}

function _pushLiveBubble(actor, text, ttlMs) {
  const ttl = Math.max(1200, Number(ttlMs) || 7000);
  const item = { actor, text, expiresAt: Date.now() + ttl };
  chatVoiceState.bubbles.push(item);
  chatVoiceState.history.push({ actor, text });
  if (typeof window.show3DChatBubble === "function") {
    window.show3DChatBubble(actor, text, ttl);
  }
  _renderBubblesAndHistory();
  setTimeout(_renderBubblesAndHistory, ttl + 60);
}

async function _ensureRtcPeer(remoteActor, initiator) {
  if (chatVoiceState.peers[remoteActor] || typeof RTCPeerConnection === "undefined") {
    return chatVoiceState.peers[remoteActor] || null;
  }
  const pc = new RTCPeerConnection({ iceServers: [] });
  chatVoiceState.peers[remoteActor] = pc;
  if (chatVoiceState.localStream) {
    chatVoiceState.localStream.getTracks().forEach(track => pc.addTrack(track, chatVoiceState.localStream));
  }
  pc.onicecandidate = async ev => {
    if (!ev.candidate || !chatVoiceState.roomId) return;
    try {
      await api("/api/gui/voice/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room_id: chatVoiceState.roomId,
          from_actor: state.actor,
          to_actor: remoteActor,
          signal_type: "ice",
          payload: ev.candidate,
          remote: chatVoiceState.remote,
        }),
      });
    } catch (_e) {}
  };
  pc.ontrack = ev => {
    let aud = document.getElementById(`rtc-audio-${remoteActor}`);
    if (!aud) {
      aud = document.createElement("audio");
      aud.id = `rtc-audio-${remoteActor}`;
      aud.autoplay = true;
      aud.style.display = "none";
      document.body.appendChild(aud);
    }
    if (ev.streams && ev.streams[0]) aud.srcObject = ev.streams[0];
  };
  if (initiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await api("/api/gui/voice/signal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: chatVoiceState.roomId,
        from_actor: state.actor,
        to_actor: remoteActor,
        signal_type: "offer",
        payload: offer,
        remote: chatVoiceState.remote,
      }),
    });
  }
  return pc;
}

async function _handleIncomingSignals() {
  if (!chatVoiceState.roomId || !chatVoiceState.micOn) return;
  try {
    const res = await api(
      `/api/gui/voice/signals?room_id=${encodeURIComponent(chatVoiceState.roomId)}&actor=${encodeURIComponent(state.actor)}&remote=${chatVoiceState.remote ? "1" : "0"}`
    );
    for (const sig of res.signals || []) {
      const pc = await _ensureRtcPeer(sig.from_actor, false);
      if (!pc) continue;
      if (sig.signal_type === "offer") {
        await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        await api("/api/gui/voice/signal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_id: chatVoiceState.roomId,
            from_actor: state.actor,
            to_actor: sig.from_actor,
            signal_type: "answer",
            payload: ans,
            remote: chatVoiceState.remote,
          }),
        });
      } else if (sig.signal_type === "answer") {
        await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
      } else if (sig.signal_type === "ice" && sig.payload) {
        await pc.addIceCandidate(new RTCIceCandidate(sig.payload));
      }
    }
  } catch (_e) {}
}

/** What one is called in the room of this panel. In another city somebody else may already have the name, so there it can be longer. */
function _nameInRoom() {
  return (chatVoiceState.remote && socialState.travel?.actor) || state.actor;
}

function _connectRoomRealtime(roomId, isRemote) {
  _closeRealtimeConnections();
  chatVoiceState.roomId = roomId;
  chatVoiceState.remote = Boolean(isRemote);
  if (!roomId || typeof EventSource === "undefined") return;
  const url = `/api/gui/realtime/events?room_id=${encodeURIComponent(roomId)}&actor=${encodeURIComponent(state.actor)}&remote=${isRemote ? "1" : "0"}`;
  const es = new EventSource(url);
  chatVoiceState.eventSource = es;
  es.addEventListener("snapshot", ev => {
    const data = JSON.parse(ev.data);
    chatVoiceState.history = data.chat_history || [];
    chatVoiceState.voiceStates = data.voice_states || {};
    _renderBubblesAndHistory();
  });
  es.addEventListener("chat", ev => {
    const data = JSON.parse(ev.data);
    _pushLiveBubble(data.actor, data.text, data.ttl_ms);
  });
  es.addEventListener("voice_state", ev => {
    const data = JSON.parse(ev.data);
    chatVoiceState.voiceStates = data.voice_states || {};
    _renderBubblesAndHistory();
  });
  es.addEventListener("moderation", ev => {
    const data = JSON.parse(ev.data);
    if (data.target_actor === _nameInRoom() && (data.action === "mute" || data.action === "kick")) {
      if (chatVoiceState.localStream) {
        chatVoiceState.localStream.getTracks().forEach(t => { try { t.stop(); } catch (_e) {} });
        chatVoiceState.localStream = null;
      }
      chatVoiceState.micOn = false;
      _renderBubblesAndHistory();
    }
  });
}

function _mountChatVoicePanel() {
  const host = document.getElementById("social-extra-panels");
  if (!host) return;
  const t = socialState.travel || {};
  const defaultRoomId = (t.active && t.remote_oda && t.remote_oda.id)
    ? t.remote_oda.id
    : (chatVoiceState.roomId || "");
  const isRemote = Boolean(t.active && t.remote_oda && defaultRoomId === t.remote_oda.id);

  host.innerHTML = `
    <div class="social-card" style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <div>
          <h3 style="margin:0;">Yüz Yüze Oda Sohbeti &amp; WebRTC Ses</h3>
          <div class="hint">Sadece odadaki konuklara görünen geçici konuşma balonları; ses varsayılan kapalı ve kayıt tutulmaz.</div>
        </div>
        <button class="crumb" id="voice-mic-toggle">🔇 Mikrofon: Kapalı (Ses Kaydedilmez)</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <input id="chat-room-id" class="social-input" style="flex:1;min-width:180px;" value="${_escapeHtml(defaultRoomId)}" placeholder="Oda ID (ör. aktif oda veya cafe salonu)" />
        <label class="hint" style="display:flex;align-items:center;gap:4px;">
          <input type="checkbox" id="chat-remote-chk" ${isRemote ? "checked" : ""} /> Uzak Ziyaret Odası
        </label>
        <button class="crumb" id="chat-connect-btn">Odaya Bağlan</button>
      </div>
      <div id="voice-peers-list" style="margin-bottom:8px;"></div>
      <div id="chat-bubbles-live" style="margin-bottom:8px;"></div>
      <div style="display:flex;gap:8px;margin-bottom:8px;">
        <input id="chat-msg-input" class="social-input" style="flex:1;" placeholder="Odadakilere yüz yüze bir mesaj söyle..." />
        <button class="new-btn" id="chat-send-btn">Söyle (Balon)</button>
      </div>
      <label class="hint" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" id="chat-history-toggle" ${chatVoiceState.showHistory ? "checked" : ""} /> Kısa oturum geçmişini göster (diske yazılmaz)
      </label>
      <div id="chat-history-wrap" style="margin-top:6px;display:none;"></div>
    </div>
  `;

  document.getElementById("chat-connect-btn").onclick = () => {
    const rid = document.getElementById("chat-room-id").value.trim();
    const rem = document.getElementById("chat-remote-chk").checked;
    _connectRoomRealtime(rid, rem);
  };
  document.getElementById("chat-send-btn").onclick = async () => {
    const rid = document.getElementById("chat-room-id").value.trim();
    const text = document.getElementById("chat-msg-input").value.trim();
    const rem = document.getElementById("chat-remote-chk").checked;
    if (!rid || !text) return;
    try {
      await api("/api/gui/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: rid, actor: state.actor, text, remote: rem }),
      });
      document.getElementById("chat-msg-input").value = "";
    } catch (err) {
      alert(err.message);
    }
  };
  document.getElementById("chat-history-toggle").onchange = ev => {
    chatVoiceState.showHistory = Boolean(ev.target.checked);
    _renderBubblesAndHistory();
  };
  document.getElementById("voice-mic-toggle").onclick = async () => {
    const rid = document.getElementById("chat-room-id").value.trim();
    const rem = document.getElementById("chat-remote-chk").checked;
    if (!rid) { alert("Önce oda ID girin."); return; }
    const nextMic = !chatVoiceState.micOn;
    try {
      if (nextMic && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        chatVoiceState.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } else if (!nextMic && chatVoiceState.localStream) {
        chatVoiceState.localStream.getTracks().forEach(t => { try { t.stop(); } catch (_e) {} });
        chatVoiceState.localStream = null;
      }
      await api("/api/gui/voice/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: rid, actor: state.actor, mic_on: nextMic, remote: rem }),
      });
      chatVoiceState.micOn = nextMic;
      if (nextMic) {
        if (!chatVoiceState.signalTimer) {
          chatVoiceState.signalTimer = setInterval(_handleIncomingSignals, 1500);
        }
        for (const peerActor of Object.keys(chatVoiceState.voiceStates || {})) {
          if (peerActor !== _nameInRoom()) await _ensureRtcPeer(peerActor, true);
        }
      } else if (chatVoiceState.signalTimer) {
        clearInterval(chatVoiceState.signalTimer);
        chatVoiceState.signalTimer = null;
      }
      _renderBubblesAndHistory();
    } catch (err) {
      alert(err.message);
    }
  };

  if (defaultRoomId && chatVoiceState.roomId !== defaultRoomId) {
    _connectRoomRealtime(defaultRoomId, isRemote);
  } else {
    _renderBubblesAndHistory();
  }
}

function _mountVenuesPanel() {
  const host = document.getElementById("social-extra-panels");
  if (!host) return;
  const venueCards = (socialState.places || [])
    .map(p => {
      const firstRoom = (p.rooms || []).find(r => r.name === "salon" || r.name === "okuma-salonu") || (p.rooms || [])[0];
      return `
        <div class="social-card" style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <strong>${p.kind === "cafe" ? "☕" : p.kind === "library" ? "📚" : "🏛️"} ${_escapeHtml(p.title || p.name)}</strong>
              <span class="status-pill ${p.access === "open" ? "online" : "home"}">${_escapeHtml(p.access)}</span>
              <div class="hint">${_escapeHtml(p.path)} &bull; Sahip: ${_escapeHtml(p.owner)} ${p.single_floor ? "&bull; Tek Kat" : ""}</div>
              <div class="hint">Personel: ${_escapeHtml((p.staff_actors || []).join(", ") || "-")} &bull; Susturulan: ${_escapeHtml((p.muted_actors || []).join(", ") || "-")} &bull; Yasaklı: ${_escapeHtml((p.banned_actors || []).join(", ") || "-")}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${firstRoom ? `<button class="crumb venue-chat-btn" data-room="${_escapeHtml(firstRoom.id)}">Oda Sohbetine Gir (${_escapeHtml(firstRoom.name)})</button>` : ""}
              <select class="social-input venue-access-sel" data-id="${_escapeHtml(p.id)}" style="width:130px;">
                <option value="open" ${p.access === "open" ? "selected" : ""}>Herkese Açık (open)</option>
                <option value="invited" ${p.access === "invited" ? "selected" : ""}>Davetli (invited)</option>
                <option value="closed" ${p.access === "closed" ? "selected" : ""}>Kapalı (closed)</option>
              </select>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            <input class="social-input venue-target-actor" data-id="${_escapeHtml(p.id)}" placeholder="Hedef aktör (ör. mehmet)" style="width:170px;" />
            <button class="crumb venue-mod-btn" data-id="${_escapeHtml(p.id)}" data-action="invite">Davet Et</button>
            <button class="crumb venue-staff-btn" data-id="${_escapeHtml(p.id)}">Kafe Personeli Yap</button>
            <button class="crumb venue-mod-btn" data-id="${_escapeHtml(p.id)}" data-action="mute">Sustur (Mute)</button>
            <button class="crumb venue-mod-btn" data-id="${_escapeHtml(p.id)}" data-action="unmute">Susturmayı Kaldır</button>
            <button class="crumb venue-mod-btn" data-id="${_escapeHtml(p.id)}" data-action="kick" style="color:var(--danger);border-color:var(--danger);">Çıkar (Kick)</button>
            <button class="crumb venue-mod-btn" data-id="${_escapeHtml(p.id)}" data-action="unban">Yasağı Kaldır</button>
          </div>
        </div>
      `;
    })
    .join("");

  const wrap = document.createElement("div");
  wrap.innerHTML = `
    <div class="social-card" style="margin-bottom:14px;">
      <h3 style="margin-bottom:8px;">Sosyal Kafe &amp; Kamusal Mekânlar</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:8px;">
        <input id="cafe-name" class="social-input" value="kafe" placeholder="Kafe düğüm adı" />
        <input id="cafe-title" class="social-input" value="distRA Kafesi" placeholder="Kafe başlığı" />
        <select id="cafe-access" class="social-input">
          <option value="open">Herkese Açık (open)</option>
          <option value="invited">Sadece Davetli (invited)</option>
          <option value="closed">Kapalı (closed)</option>
        </select>
        <input id="cafe-invited" class="social-input" placeholder="Davetliler (virgülle: ayse, ali)" />
      </div>
      <button class="new-btn" id="create-cafe-btn">Tek Katlı Sosyal Kafe Kur (Giriş / Salon / Personel Ofisi)</button>
      <div style="margin-top:12px;">${venueCards || '<div class="hint">Henüz kamusal mekân yok.</div>'}</div>
    </div>
    <div id="social-library-slot"></div>
  `;
  host.appendChild(wrap);

  const createCafeBtn = document.getElementById("create-cafe-btn");
  if (createCafeBtn) {
    createCafeBtn.onclick = async () => {
      try {
        const invited = document.getElementById("cafe-invited").value.split(",").map(s => s.trim()).filter(Boolean);
        await api("/api/gui/venues/cafe/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: document.getElementById("cafe-name").value.trim() || "kafe",
            title: document.getElementById("cafe-title").value.trim() || "Sosyal Kafe",
            access: document.getElementById("cafe-access").value,
            invited_actors: invited,
            owner: state.actor,
          }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  }

  wrap.querySelectorAll(".venue-chat-btn").forEach(btn => {
    btn.onclick = () => _connectRoomRealtime(btn.dataset.room, false);
  });
  wrap.querySelectorAll(".venue-access-sel").forEach(sel => {
    sel.onchange = async () => {
      try {
        await api("/api/gui/venues/access", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ building_id: sel.dataset.id, access: sel.value, actor: state.actor }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  });
  wrap.querySelectorAll(".venue-staff-btn").forEach(btn => {
    btn.onclick = async () => {
      const inp = wrap.querySelector(`.venue-target-actor[data-id="${btn.dataset.id}"]`);
      const target = inp ? inp.value.trim() : "";
      if (!target) { alert("Hedef aktör adı girin."); return; }
      try {
        await api("/api/gui/venues/staff", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ building_id: btn.dataset.id, target_actor: target, actor: state.actor }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  });
  wrap.querySelectorAll(".venue-mod-btn").forEach(btn => {
    btn.onclick = async () => {
      const inp = wrap.querySelector(`.venue-target-actor[data-id="${btn.dataset.id}"]`);
      const target = inp ? inp.value.trim() : "";
      if (!target) { alert("Hedef aktör adı girin."); return; }
      try {
        await api("/api/gui/venues/moderate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            building_id: btn.dataset.id,
            target_actor: target,
            action: btn.dataset.action,
            actor: state.actor,
          }),
        });
        await loadSocialView();
      } catch (err) {
        alert(err.message);
      }
    };
  });
}

let libraryUiState = {
  books: [],
  selectedBook: null,
  query: "",
  author: "",
  subject: "",
  remote: false,
};

async function _refreshLibraryBooks() {
  const params = new URLSearchParams();
  if (libraryUiState.query) params.set("q", libraryUiState.query);
  if (libraryUiState.author) params.set("author", libraryUiState.author);
  if (libraryUiState.subject) params.set("subject", libraryUiState.subject);
  params.set("actor", state.actor);
  if (libraryUiState.remote) params.set("remote", "1");
  try {
    const res = await api(`/api/gui/library/books?${params.toString()}`);
    libraryUiState.books = res.books || [];
  } catch (err) {
    libraryUiState.books = [];
  }
  _renderLibraryBooksList();
}

function _renderLibraryBooksList() {
  const listEl = document.getElementById("lib-books-list");
  if (!listEl) return;
  listEl.innerHTML = (libraryUiState.books || []).length
    ? libraryUiState.books.map(b => `
      <div class="chat-bubble-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div>
          <strong>📖 ${_escapeHtml(b.title || b.name)}</strong>
          <span class="status-pill home">Salt Okunur</span>
          <div class="hint">Yazar: ${_escapeHtml(b.author || "-")} &bull; Konu: ${_escapeHtml(b.subject || "-")} &bull; Kütüphane: ${_escapeHtml(b.building_title || b.building_name)}</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="crumb lib-read-btn" data-id="${_escapeHtml(b.id)}">Oku</button>
          ${libraryUiState.remote ? "" : `<button class="crumb lib-unpub-btn" data-bldg="${_escapeHtml(b.building_id)}" data-id="${_escapeHtml(b.id)}" style="color:var(--danger);border-color:var(--danger);">Yayından Kaldır</button>`}
        </div>
      </div>
    `).join("")
    : `<div class="hint">Yayımlanmış eser bulunamadı.</div>`;

  listEl.querySelectorAll(".lib-read-btn").forEach(btn => {
    btn.onclick = async () => {
      try {
        const q = `evrak_id=${encodeURIComponent(btn.dataset.id)}&actor=${encodeURIComponent(state.actor)}${libraryUiState.remote ? "&remote=1" : ""}`;
        const res = await api(`/api/gui/library/book?${q}`);
        libraryUiState.selectedBook = res;
        const reader = document.getElementById("lib-reader-box");
        if (reader) {
          reader.style.display = "block";
          reader.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <strong>📖 ${_escapeHtml((res.book && res.book.title) || "Eser")} (Salt Okunur Kopya)</strong>
              <button class="crumb" data-hide="lib-reader-box">Kapat</button>
            </div>
            <pre style="white-space:pre-wrap;font-family:Georgia,serif;background:#090d14;padding:10px;border-radius:8px;max-height:240px;overflow:auto;">${_escapeHtml(res.content || "")}</pre>
          `;
        }
      } catch (err) {
        alert(err.message);
      }
    };
  });

  listEl.querySelectorAll(".lib-unpub-btn").forEach(btn => {
    btn.onclick = async () => {
      try {
        await api("/api/gui/venues/library/unpublish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            building_id: btn.dataset.bldg,
            published_evrak_id: btn.dataset.id,
            actor: state.actor,
          }),
        });
        await _refreshLibraryBooks();
      } catch (err) {
        alert(err.message);
      }
    };
  });
}

function _mountLibraryPanel() {
  const slot = document.getElementById("social-library-slot");
  if (!slot) return;
  const libs = (socialState.places || []).filter(p => p.kind === "library");
  const libOptions = libs.map(l => `<option value="${_escapeHtml(l.id)}">${_escapeHtml(l.title || l.name)}</option>`).join("");
  const t = socialState.travel || {};
  const canRemote = Boolean(t.active);

  slot.innerHTML = `
    <div class="social-card" style="margin-bottom:14px;">
      <h3 style="margin-bottom:8px;">Halk Kütüphanesi &amp; Ülkeler Arası Yayın Rafları</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:8px;">
        <input id="lib-name" class="social-input" value="kutuphane" placeholder="Kütüphane düğüm adı" />
        <input id="lib-title" class="social-input" value="Merkez Halk Kütüphanesi" placeholder="Kütüphane başlığı" />
        <select id="lib-access" class="social-input">
          <option value="open">Herkese Açık (open)</option>
          <option value="invited">Davetli (invited)</option>
          <option value="closed">Kapalı (closed)</option>
        </select>
      </div>
      <button class="new-btn" id="create-lib-btn" style="margin-bottom:12px;">Halk Kütüphanesi Kur (Okuma Salonu + Özel Arşiv)</button>

      <div style="border-top:1px solid var(--border);padding-top:10px;margin-bottom:12px;">
        <strong style="font-size:12px;">Taslak Kitap/Evrak Yayımla (Yayın Raflarına Salt-Okunur Kopya)</strong>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:6px 0;">
          <select id="pub-lib-id" class="social-input">${libOptions || '<option value="">(Önce kütüphane kurun)</option>'}</select>
          <input id="pub-src-id" class="social-input" placeholder="Kaynak Evrak ID" />
          <input id="pub-title" class="social-input" placeholder="Kitap Başlığı" />
          <input id="pub-author" class="social-input" placeholder="Yazar" />
          <input id="pub-subject" class="social-input" placeholder="Konu (ör. tarih, mimari)" />
        </div>
        <button class="crumb" id="pub-book-btn">Kütüphanede Yayımla</button>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:10px;">
        <strong style="font-size:12px;">Yayın Raflarında Ara</strong>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0;">
          <input id="lib-q" class="social-input" style="flex:1;min-width:140px;" value="${_escapeHtml(libraryUiState.query)}" placeholder="Başlık / konu / içerik ara..." />
          <input id="lib-author" class="social-input" style="width:140px;" value="${_escapeHtml(libraryUiState.author)}" placeholder="Yazar" />
          <input id="lib-subject" class="social-input" style="width:140px;" value="${_escapeHtml(libraryUiState.subject)}" placeholder="Konu" />
          ${canRemote ? `<label class="hint" style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="lib-remote-chk" ${libraryUiState.remote ? "checked" : ""} /> Uzak Bölge Kütüphanesi</label>` : ""}
          <button class="new-btn" id="lib-search-btn">Raflarda Ara</button>
        </div>
        <div id="lib-books-list"></div>
        <div id="lib-reader-box" class="social-card" style="display:none;margin-top:10px;border-color:var(--gold);"></div>
      </div>
    </div>
  `;

  document.getElementById("create-lib-btn").onclick = async () => {
    try {
      await api("/api/gui/venues/library/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("lib-name").value.trim() || "kutuphane",
          title: document.getElementById("lib-title").value.trim() || "Halk Kütüphanesi",
          access: document.getElementById("lib-access").value,
          owner: state.actor,
        }),
      });
      await loadSocialView();
    } catch (err) {
      alert(err.message);
    }
  };

  document.getElementById("pub-book-btn").onclick = async () => {
    const bldgId = document.getElementById("pub-lib-id").value;
    const srcId = document.getElementById("pub-src-id").value.trim();
    if (!bldgId || !srcId) { alert("Kütüphane ve kaynak Evrak ID gerekli."); return; }
    try {
      await api("/api/gui/venues/library/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          building_id: bldgId,
          source_evrak_id: srcId,
          title: document.getElementById("pub-title").value.trim(),
          author: document.getElementById("pub-author").value.trim(),
          subject: document.getElementById("pub-subject").value.trim(),
          actor: state.actor,
        }),
      });
      await _refreshLibraryBooks();
    } catch (err) {
      alert(err.message);
    }
  };

  document.getElementById("lib-search-btn").onclick = async () => {
    libraryUiState.query = document.getElementById("lib-q").value.trim();
    libraryUiState.author = document.getElementById("lib-author").value.trim();
    libraryUiState.subject = document.getElementById("lib-subject").value.trim();
    const rc = document.getElementById("lib-remote-chk");
    libraryUiState.remote = rc ? Boolean(rc.checked) : false;
    await _refreshLibraryBooks();
  };

  _refreshLibraryBooks();
}

const _origRenderSocialView = renderSocialView;
renderSocialView = function () {
  _origRenderSocialView();
  _mountChatVoicePanel();
  _mountVenuesPanel();
  _mountLibraryPanel();
};

window.loadSocialView = loadSocialView;
