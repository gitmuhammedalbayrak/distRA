function reportRow(report, clickable) {
  const row = document.createElement("div");
  row.className = "list-item";
  const owner = document.createElement("strong");
  owner.style.color = clickable ? "#c084fc" : "#4ade80";
  owner.textContent = report.owner;
  row.append(owner, " • ", report.name.replace(/\.(txt|md)$/i, ""));
  if (clickable) {
    const hint = document.createElement("span");
    hint.className = "hint";
    hint.style.float = "right";
    hint.textContent = "2B’de aç →";
    row.append(hint);
  }
  const preview = document.createElement("pre");
  preview.style.cssText = "margin:6px 0 0;white-space:pre-wrap;font:11px/1.4 monospace;color:#e2e8f0;";
  preview.textContent = report.content || report.preview || "";
  row.append(preview);
  return row;
}

export function createCompanionModal({ dom }) {
  let companionFollowing = true;
  const compModal = document.getElementById("twin3d-companion-modal");
  const compList = document.getElementById("comp-status-list");
  const compReply = document.getElementById("comp-reply-box");
  const compDismiss = document.getElementById("comp-dismiss-btn");
  const compFollow = document.getElementById("comp-follow-btn");

  async function openCompanionModal() {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    compModal.style.display = "block";
    compList.innerHTML = `<span class="hint">Ajan raporları yükleniyor...</span>`;
    try {
      const st = await api("/api/gui/state");
      const outs = st.recent_agent_outputs || [];
      compList.innerHTML = "";
      if (!outs.length) {
        compList.innerHTML = `<div class="hint">Henüz kaydedilmiş ajan raporu yok.</div>`;
      } else {
        outs.slice(0, 6).forEach(o => {
          const row = reportRow(o, true);
          row.style.cursor = "pointer";
          row.onclick = () => { compModal.style.display = "none"; switchTab("spaces"); load(o.id); };
          compList.appendChild(row);
        });
      }
    } catch (err) {
      compList.textContent = err.message;
    }
  }

  compDismiss.onclick = () => {
    companionFollowing = false;
    compDismiss.style.display = "none";
    compFollow.style.display = "inline-block";
    compReply.textContent = "Asistan Ajan: Tamam, başından gidiyorum. İhtiyacın olursa 'G' tuşuna basıp çağırabilirsin.";
  };
  compFollow.onclick = () => {
    companionFollowing = true;
    compFollow.style.display = "none";
    compDismiss.style.display = "inline-block";
    compReply.textContent = "Asistan Ajan: Yanına geliyorum!";
  };
  document.getElementById("comp-close-btn").onclick = () => { compModal.style.display = "none"; };
  document.getElementById("btn-companion-3d").onclick = () => {
    if (compModal.style.display === "block") compModal.style.display = "none";
    else openCompanionModal();
  };
  let activeChatAgent = "Asistan Ajan";
  document.getElementById("comp-ask-btn").onclick = async () => {
    const q = document.getElementById("comp-ask-input").value.trim() || "Diğer ajanlar şu an ne iş yapıyor?";
    compReply.textContent = "Yanıt hazırlanıyor...";
    try {
      const res = await api("/api/gui/agent-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: activeChatAgent, question: q })
      });
      compReply.textContent = res.reply || "Rapor hazır.";
    } catch (err) {
      compReply.textContent = "Hata: " + (err.message || "Yanıt alınamadı.");
    }
  };

  async function openAgentGreetModal(agentName) {
    activeChatAgent = agentName;
    if (document.pointerLockElement === dom) document.exitPointerLock();
    compModal.style.display = "block";
    compDismiss.style.display = "none";
    compFollow.style.display = "none";
    compReply.textContent = `Merhaba! Ben ${agentName}. Görev başındayım; son raporumu yukarıda görebilir, aşağıdan bana soru sorabilirsin.`;
    compList.textContent = `${agentName} raporları yükleniyor...`;
    try {
      const st = await api("/api/gui/state");
      const outs = (st.recent_agent_outputs || []).filter(o => o.owner === agentName);
      compList.innerHTML = "";
      if (!outs.length) {
        compList.textContent = `${agentName} henüz rapor kaydetmedi.`;
      } else {
        outs.forEach(o => compList.appendChild(reportRow(o, false)));
      }
    } catch (err) {
      compList.textContent = err.message;
    }
  }

  function greetCompanion() {
    activeChatAgent = "Asistan Ajan";
    compDismiss.style.display = companionFollowing ? "inline-block" : "none";
    compFollow.style.display = companionFollowing ? "none" : "inline-block";
    openCompanionModal();
  }

  return { compModal, greetCompanion, openAgentGreetModal, isFollowing: () => companionFollowing };
}
