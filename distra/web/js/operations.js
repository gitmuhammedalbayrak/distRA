(() => {
  const panel = document.getElementById("operations-panel");
  const results = document.getElementById("operations-results");
  const openButton = document.getElementById("operations-open-btn");
  const closeButton = document.getElementById("operations-close-btn");
  const refreshButton = document.getElementById("operations-refresh-btn");
  const searchInput = document.getElementById("operations-search");
  const searchButton = document.getElementById("operations-search-btn");
  const el = (tag, cls, value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const section = (title) => {
    const box = el("section", "operations-section");
    box.appendChild(el("h3", "", title));
    results.appendChild(box);
    return box;
  };
  function showError(error) {
    results.replaceChildren(el("p", "hint", `Yüklenemedi: ${error.message}`));
  }
  let request = 0;
  let timer;
  async function refresh(background = false) {
    clearTimeout(timer);
    const current = ++request;
    if (!background) results.replaceChildren(el("p", "hint", "Yükleniyor…"));
    try {
      const data = await api("/api/gui/operations");
      if (current !== request) return;
      results.replaceChildren();
      const rooms = section("Odalar ve oturumlar");
      (data.rooms || []).forEach(room => {
        const item = el("div", "operations-item");
        item.appendChild(el("strong", "", room.name || "Adsız oda"));
        (room.sessions || []).forEach(session => {
          const seen = session.last_seen ? ` • ${session.last_seen}` : "";
          item.appendChild(el("div", "hint", `${session.actor || "Bilinmeyen aktör"} (${session.actor_kind || "oturum"})${seen}`));
        });
        if (!(room.sessions || []).length) item.appendChild(el("div", "hint", "Aktif oturum yok."));
        rooms.appendChild(item);
      });
      if (!(data.rooms || []).length) rooms.appendChild(el("p", "hint", "Oda bulunamadı."));
      const tasks = section("Görevler");
      (data.rooms || []).forEach(room => (room.tasks || []).forEach(task => {
        const deadline = task.deadline ? ` • Son tarih: ${task.deadline}` : "";
        const overdue = task.overdue ? " • GECİKMİŞ" : "";
        const status = {yapilacak: "Yapılacak", yapiliyor: "Yapılıyor", bitti: "Bitti"}[task.status];
        const card = el("div", "operations-item");
        card.appendChild(el("strong", "", task.title));
        card.appendChild(el("div", "hint", `${room.name} • ${status} • ${task.assignee || "Atanmamış"}${deadline}${overdue}`));
        if (task.result) card.appendChild(el("p", "", task.result));
        tasks.appendChild(card);
      }));
      if (!(data.rooms || []).some(room => (room.tasks || []).length)) tasks.appendChild(el("p", "hint", "Görev bulunamadı."));
    } catch (error) { if (current === request) showError(error); }
    finally {
      if (current === request && !panel.hidden) timer = setTimeout(() => refresh(true), 15000);
    }
  }
  async function search() {
    clearTimeout(timer);
    const current = ++request;
    const query = searchInput.value.trim();
    if (!query) { results.replaceChildren(el("p", "hint", "Aramak için bir ifade yazın.")); return; }
    results.replaceChildren(el("p", "hint", "Aranıyor…"));
    try {
      const data = await api(`/api/gui/search?q=${encodeURIComponent(query)}`);
      if (current !== request) return;
      results.replaceChildren();
      const box = section("Belge arama sonuçları");
      const labels = {name: "Ad", owner: "Sahip", content: "İçerik"};
      (data.results || []).forEach(result => {
        const item = el("div", "operations-item");
        item.appendChild(el("strong", "", result.name));
        item.appendChild(el("div", "hint", `${result.owner} • ${labels[result.match_type]}`));
        item.appendChild(el("div", "", result.path));
        box.appendChild(item);
      });
      if (!(data.results || []).length) box.appendChild(el("p", "hint", "Sonuç bulunamadı."));
    } catch (error) { if (current === request) showError(error); }
  }
  openButton.addEventListener("click", () => { panel.hidden = false; refresh(); closeButton.focus(); });
  closeButton.addEventListener("click", () => {
    ++request;
    clearTimeout(timer);
    panel.hidden = true;
    openButton.focus();
  });
  refreshButton.addEventListener("click", () => { searchInput.value = ""; refresh(); });
  searchButton.addEventListener("click", search);
  searchInput.addEventListener("keydown", event => { if (event.key === "Enter") search(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !panel.hidden) closeButton.click(); });
})();
