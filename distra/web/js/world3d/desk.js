export function createDeskModal({ dom, deskModal, remoteVisit, setSeat }) {
  async function openDeskModal(target) {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    setSeat(target.userData.sitPos || null);
    document.getElementById("desk-modal-title").textContent = target.userData.label;
    const docsEl = document.getElementById("desk-modal-docs");
    docsEl.innerHTML = `<span class="hint">Evraklar yükleniyor...</span>`;
    deskModal.style.display = "block";
    try {
      const st = await api(`/api/gui/state?node_id=${encodeURIComponent(target.userData.targetId)}`);
      docsEl.innerHTML = "";
      (st.children || []).filter(c => c.node_type === "evrak").forEach(ev => {
        const btn = document.createElement("button");
        btn.className = "crumb";
        btn.textContent = ev.name.replace(/\.(txt|md)$/i, "");
        btn.onclick = async () => {
          const evSt = await api(`/api/gui/state?node_id=${encodeURIComponent(ev.id)}`);
          document.getElementById("desk-modal-evrak-name").value = ev.name;
          document.getElementById("desk-modal-evrak-body").value = evSt.evrak_content || "";
        };
        docsEl.appendChild(btn);
      });
      if (!docsEl.children.length) docsEl.innerHTML = `<span class="hint">Masada henüz evrak yok; aşağıdan yazabilirsiniz.</span>`;
    } catch (err) {
      docsEl.textContent = err.message;
    }
    document.getElementById("desk-modal-save-btn").onclick = async () => {
      const name = document.getElementById("desk-modal-evrak-name").value.trim() || "masa-notu.txt";
      const content = document.getElementById("desk-modal-evrak-body").value;
      try {
        await api("/api/gui/evrak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parent_id: target.userData.targetId, name, content, actor: state.actor })
        });
        openDeskModal(target);
      } catch (err) { alert(err.message); }
    };
    document.getElementById("desk-modal-open2d-btn").onclick = () => {
      deskModal.style.display = "none";
      setSeat(null);
      switchTab("spaces");
      load(target.userData.targetId);
    };
    const termOut = document.getElementById("desk-term-out");
    const termIn = document.getElementById("desk-term-input");
    const termBadge = document.getElementById("desk-term-badge");
    async function runDeskTerm(cmdText) {
      try {
        const res = await api("/api/gui/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            node_id: target.userData.targetId,
            cmd: cmdText,
            actor: state.actor,
            remote: !!(remoteVisit && remoteVisit.active)
          })
        });
        if (res.mode === "full") {
          termBadge.textContent = "Yönetim Merkezi: Tam Linux Terminali";
          termBadge.style.borderColor = "#33d6a6";
          termBadge.style.color = "#33d6a6";
        } else {
          termBadge.textContent = "Kısıtlı Masa Terminali";
          termBadge.style.borderColor = "#f5b841";
          termBadge.style.color = "#f5b841";
        }
        if (cmdText && cmdText !== "help") {
          termOut.textContent += `\n$ ${cmdText}\n${res.output || ""}\n`;
        } else {
          termOut.textContent = res.output || "";
        }
        termOut.scrollTop = termOut.scrollHeight;
      } catch (err) {
        termOut.textContent += `\n[Hata] ${err.message}\n`;
      }
    }
    termOut.textContent = "Masa bilgisayarı açılıyor...";
    runDeskTerm("help");
    document.getElementById("desk-term-run").onclick = () => {
      const c = termIn.value.trim();
      if (!c) return;
      termIn.value = "";
      runDeskTerm(c);
    };
    termIn.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        document.getElementById("desk-term-run").click();
      }
    };
  }

  document.getElementById("stand-up-btn").onclick = () => {
    setSeat(null);
    deskModal.style.display = "none";
  };

  return { openDeskModal };
}
