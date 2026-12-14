// Split out of world3d.js (#44). Native ES module: no build step.

/** Transit (bus/ship) route picker shown from the 3D world. */
export function createTransitModal({ getDom, transitModal, transitListEl }) {
  async function openTransitModal3D() {
    const dom = getDom();
    if (!transitModal || !transitListEl) return;
    if (document.pointerLockElement === dom) document.exitPointerLock();
    transitModal.style.display = "block";
    transitListEl.innerHTML = `<span class="hint">Transit hatları kontrol ediliyor...</span>`;
    try {
      const res = await api("/api/gui/travel/routes?probe=1");
      const routes = res.routes || [];
      if (!routes.length) {
        transitListEl.innerHTML = `<span class="hint">Henüz kayıtlı hat yok. "Seyahat &amp; Mekânlar" sekmesinden ekleyebilirsiniz.</span>`;
        return;
      }
      transitListEl.innerHTML = "";
      routes.forEach(r => {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid #25334a;border-radius:8px;background:#090d14;";
        row.innerHTML = `<div><strong>${r.vehicle === "gemi" ? "⛴️" : "🚌"} ${r.name}</strong><div class="hint" style="font-size:11px;">${r.endpoint} • ${r.online ? "Çevrimiçi" : "Çevrimdışı"}</div></div>`;
        const goBtn = document.createElement("button");
        goBtn.className = "new-btn";
        goBtn.textContent = "Otobüse Bin";
        goBtn.onclick = async () => {
          goBtn.disabled = true;
          goBtn.textContent = "Gidiliyor...";
          const emb = await api("/api/gui/travel/embark", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ route_id: r.id, actor: state.actor || "guest" })
          });
          if (emb.ok) {
            transitModal.style.display = "none";
            window.render3DTwin();
          } else {
            alert("Bağlantı başarısız: " + (emb.error || emb.travel_status || "Hata"));
            goBtn.disabled = false;
            goBtn.textContent = "Otobüse Bin";
          }
        };
        row.appendChild(goBtn);
        transitListEl.appendChild(row);
      });
    } catch (err) {
      transitListEl.innerHTML = `<span class="hint">${err.message}</span>`;
    }
  }
  return { openTransitModal3D };
}
