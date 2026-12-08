/* Paper-native document & correspondence renderer for distRA */

const PAPER_DOC_LABELS = {
  table_notebook: "Tablo Defteri",
  notebook: "Defter",
  sheet: "Yaprak Kâğıt",
  book: "Kitap",
  letter: "Mektup",
  envelope: "Zarf",
  postcard: "Kartpostal",
  petition: "Dilekçe",
  minutes: "Tutanak",
  checklist: "Kontrol Föyü"
};

function paperDocLabel(kind) {
  return PAPER_DOC_LABELS[kind] || "Evrak";
}

function escapeHtml(val) {
  return String(val == null ? "" : val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderPaperCreateToolbar(toolbarEl, data) {
  const btn = document.createElement("button");
  btn.className = "new-btn";
  btn.style.borderColor = "#fbbf24";
  btn.style.color = "#fbbf24";
  btn.textContent = "+ Tablo Defteri / Kâğıt";
  btn.onclick = () => openPaperCreateModal(data.current ? data.current.id : null);
  toolbarEl.appendChild(btn);
}

function openPaperCreateModal(parentId) {
  const existing = document.getElementById("paper-create-modal");
  if (existing) existing.remove();
  const modal = document.createElement("div");
  modal.id = "paper-create-modal";
  modal.className = "paper-modal-backdrop";
  modal.innerHTML = `
    <div class="paper-modal">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <strong style="color:var(--gold);font-size:15px;">Yeni Kâğıt / Defter / Kitap Oluştur</strong>
        <button class="crumb" id="paper-create-close">Kapat</button>
      </div>
      <div class="paper-form-grid">
        <div>
          <label class="hint">Evrak Türü</label>
          <select id="pc-kind">
            <option value="table_notebook">Tablo Defteri (Üretim / Plan)</option>
            <option value="notebook">Defter (Çizgili / Çizgisiz / Karışık)</option>
            <option value="sheet">Tek Yaprak Kâğıt</option>
            <option value="book">Kitap</option>
            <option value="letter">Mektup</option>
            <option value="envelope">Zarf</option>
            <option value="postcard">Kartpostal (İki Yüzlü)</option>
          </select>
        </div>
        <div>
          <label class="hint">Dosya Adı</label>
          <input id="pc-name" value="haftalik-plan.paper" />
        </div>
        <div>
          <label class="hint">Kapak / Başlık / Konu</label>
          <input id="pc-title" value="Haftalık Üretim Planı" />
        </div>
        <div>
          <label class="hint">Dönem / Alıcı (Zarf/Kartpostal)</label>
          <input id="pc-period" value="2026-W50" />
        </div>
        <div>
          <label class="hint">Cilt Türü (Defterler)</label>
          <select id="pc-binding">
            <option value="bound">Ciltli</option>
            <option value="spiral">Telli / Spiral</option>
          </select>
        </div>
        <div>
          <label class="hint">Kâğıt Boyutu</label>
          <select id="pc-size">
            <option value="A4">A4 (210×297)</option>
            <option value="A5">A5 (148×210)</option>
            <option value="A6">A6 (105×148)</option>
          </select>
        </div>
        <div>
          <label class="hint">İlk Sayfa Düzeni</label>
          <select id="pc-page-kind">
            <option value="lined">Çizgili</option>
            <option value="blank">Çizgisiz (Düz)</option>
            <option value="table">Tablo</option>
          </select>
        </div>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">
        <button class="new-btn" id="pc-submit">Oluştur &amp; Aç</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  document.getElementById("paper-create-close").onclick = () => modal.remove();
  document.getElementById("pc-submit").onclick = async () => {
    const kind = document.getElementById("pc-kind").value;
    const periodOrSubj = document.getElementById("pc-period").value.trim();
    const titleVal = document.getElementById("pc-title").value.trim() || "Yeni Evrak";
    try {
      const res = await api("/api/gui/paper/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parent_id: parentId,
          doc_kind: kind,
          name: document.getElementById("pc-name").value.trim() || `${kind}.paper`,
          title: titleVal,
          subject: titleVal,
          period: periodOrSubj,
          recipient: periodOrSubj || "egemen",
          salutation: "Sayın " + (periodOrSubj || "İlgili") + ",",
          front_caption: titleVal,
          author: state.actor,
          sender: state.actor,
          binding: document.getElementById("pc-binding").value,
          paper_size: document.getElementById("pc-size").value,
          page_kind: kind === "table_notebook" ? "table" : document.getElementById("pc-page-kind").value,
          actor: state.actor
        })
      });
      modal.remove();
      if (res.evrak && res.evrak.id) load(res.evrak.id);
    } catch (err) {
      alert(err.message);
    }
  };
}

let activePaperPageNo = 1;
let postcardBackSide = false;

function renderPaperDocument(container, data) {
  const doc = data.paper_doc;
  const evrak = data.current;
  if (!doc || !evrak) return;

  if (doc.doc_kind === "book") {
    renderBookReader(container, evrak, doc);
    return;
  }
  if (doc.doc_kind === "letter") {
    renderLetterView(container, evrak, doc);
    return;
  }
  if (doc.doc_kind === "envelope") {
    renderEnvelopeView(container, evrak, doc);
    return;
  }
  if (doc.doc_kind === "postcard") {
    renderPostcardView(container, evrak, doc);
    return;
  }

  const pages = doc.pages || [];
  if (!pages.some(p => p.page_no === activePaperPageNo)) {
    activePaperPageNo = pages.length ? pages[0].page_no : 1;
  }

  const cover = doc.cover || {};
  const sizeClass = `paper-size-${(cover.paper_size || doc.paper_size || "A4").toLowerCase()}`;
  const bindingClass = cover.binding ? `paper-bind-${cover.binding}` : (doc.doc_kind === "sheet" ? "paper-bind-sheet" : "paper-bind-bound");
  const canAddPage = doc.doc_kind === "table_notebook" || doc.doc_kind === "notebook";

  const wrapper = document.createElement("div");
  wrapper.className = "paper-workspace";

  const sheet = document.createElement("div");
  sheet.className = `paper-sheet ${sizeClass} ${bindingClass}`;

  const bindLabel = cover.binding ? ` &bull; ${cover.binding === "spiral" ? "Telli/Spiral" : "Ciltli"}` : "";
  const coverBanner = document.createElement("div");
  coverBanner.className = "paper-cover-header";
  coverBanner.innerHTML = `
    <div>
      <div class="paper-kind-tag">${escapeHtml(paperDocLabel(doc.doc_kind))} &bull; ${escapeHtml(cover.paper_size || "A4")}${bindLabel}</div>
      <h2 class="paper-title">${escapeHtml(cover.title || evrak.name)}</h2>
      <div class="paper-meta">${cover.period ? `Dönem: <strong>${escapeHtml(cover.period)}</strong> &bull; ` : ""}Sahip: ${escapeHtml(evrak.owner)}</div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;" id="paper-hdr-actions">
      ${canAddPage ? `
        <select id="paper-new-page-kind" style="background:#efe4cc;color:#111827;border:1px solid #cbbba0;border-radius:6px;padding:4px 6px;font-size:12px;">
          <option value="table" ${doc.doc_kind === "table_notebook" ? "selected" : ""}>Tablo Sayfası</option>
          <option value="lined" ${doc.doc_kind === "notebook" ? "selected" : ""}>Çizgili Sayfa</option>
          <option value="blank">Çizgisiz Sayfa</option>
        </select>
        <button class="crumb" id="paper-add-page-btn">+ Yeni Sayfa</button>
      ` : ""}
    </div>
  `;
  sheet.appendChild(coverBanner);

  // Page tabs
  if (pages.length > 1 || canAddPage) {
    const tabs = document.createElement("div");
    tabs.className = "paper-page-tabs";
    pages.forEach(p => {
      const b = document.createElement("button");
      b.className = "paper-page-tab" + (p.page_no === activePaperPageNo ? " active" : "");
      const pkTag = p.page_kind === "table" ? "Tablo" : (p.page_kind === "lined" ? "Çizgili" : "Düz");
      b.textContent = `S.${p.page_no} [${pkTag}] (${p.date || ""})`;
      b.onclick = () => {
        activePaperPageNo = p.page_no;
        renderPaperDocument(container, data);
      };
      tabs.appendChild(b);
    });
    sheet.appendChild(tabs);
  }

  const page = pages.find(p => p.page_no === activePaperPageNo) || pages[0];
  if (page && page.page_kind === "table") {
    renderTablePageBody(sheet, evrak, doc, page);
  } else if (page) {
    renderTextPageBody(sheet, evrak, doc, page);
  }

  wrapper.appendChild(sheet);

  // Margin notes & AI suggestions column
  const margin = renderSuggestionsMargin(evrak, doc, activePaperPageNo);
  wrapper.appendChild(margin);

  container.innerHTML = "";
  container.appendChild(wrapper);

  const addPageBtn = document.getElementById("paper-add-page-btn");
  if (addPageBtn) {
    addPageBtn.onclick = async () => {
      const pkEl = document.getElementById("paper-new-page-kind");
      const pk = pkEl ? pkEl.value : "lined";
      const dateStr = prompt("Yeni sayfa tarihi (YYYY-AA-GG):", new Date().toISOString().slice(0, 10));
      if (dateStr === null) return;
      const titleStr = prompt("Sayfa başlığı:", `Sayfa ${pages.length + 1}`);
      if (titleStr === null) return;
      try {
        const res = await api("/api/gui/paper/page", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            actor: state.actor,
            date: dateStr.trim() || undefined,
            title: titleStr.trim(),
            page_kind: pk
          })
        });
        activePaperPageNo = res.paper.pages[res.paper.pages.length - 1].page_no;
        load(evrak.id);
      } catch (err) {
        alert(err.message);
      }
    };
  }
}

function renderTextPageBody(sheet, evrak, doc, page) {
  const isLined = page.page_kind === "lined";
  const headerRow = document.createElement("div");
  headerRow.className = "paper-page-subhead";
  headerRow.innerHTML = `<span><strong>Sayfa ${page.page_no}:</strong> ${escapeHtml(page.title || "")}</span><span>Düzen: ${isLined ? "Çizgili" : "Çizgisiz"} &bull; ${escapeHtml(page.date || "")}</span>`;
  sheet.appendChild(headerRow);

  const ta = document.createElement("textarea");
  ta.className = `paper-text-surface ${isLined ? "paper-lined" : "paper-blank"}`;
  ta.value = page.content || "";
  ta.placeholder = isLined ? "Çizgili sayfaya yazın..." : "Çizgisiz boş sayfaya yazın...";
  sheet.appendChild(ta);

  const bar = document.createElement("div");
  bar.style.display = "flex";
  bar.style.gap = "8px";
  bar.style.marginTop = "10px";
  const saveBtn = document.createElement("button");
  saveBtn.className = "paper-mini-btn add";
  saveBtn.style.padding = "7px 14px";
  saveBtn.style.fontSize = "12px";
  saveBtn.textContent = "Sayfayı Kaydet";
  saveBtn.onclick = async () => {
    try {
      await api("/api/gui/paper/page-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          page_no: page.page_no,
          content: ta.value,
          actor: state.actor
        })
      });
      load(evrak.id);
    } catch (err) { alert(err.message); }
  };
  bar.appendChild(saveBtn);
  sheet.appendChild(bar);
}

function renderBookReader(container, evrak, doc) {
  const cover = doc.cover || {};
  const pages = doc.pages || [];
  if (!pages.some(p => p.page_no === activePaperPageNo)) {
    activePaperPageNo = pages.length ? pages[0].page_no : 1;
  }
  const curIdx = Math.max(0, pages.findIndex(p => p.page_no === activePaperPageNo));
  const curPage = pages[curIdx];
  const sizeClass = `paper-size-${(cover.paper_size || "A5").toLowerCase()}`;

  const wrap = document.createElement("div");
  wrap.className = "book-reader-layout";

  const coverCard = document.createElement("div");
  coverCard.className = "book-cover-card";
  coverCard.style.background = cover.cover_color || "#1e3a5f";
  coverCard.innerHTML = `
    <div class="book-cover-badge">KİTAP &bull; ${escapeHtml(cover.paper_size || "A5")}</div>
    <h2 style="margin:8px 0 4px;font-size:22px;color:#fef3c7;">${escapeHtml(cover.title || evrak.name)}</h2>
    <div style="font-size:13px;color:#e2e8f0;">Yazar: <strong>${escapeHtml(cover.author || evrak.owner)}</strong></div>
    ${cover.subject ? `<div style="font-size:12px;color:#cbd5e1;margin-top:4px;">Konu: ${escapeHtml(cover.subject)}</div>` : ""}
    <div style="margin-top:12px;font-size:11px;color:#93c5fd;">İçindekiler (${pages.length} bölüm)</div>
    <div id="book-toc" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;"></div>
    <button class="crumb" id="book-add-chapter-btn" style="margin-top:12px;width:100%;">+ Yeni Bölüm Ekle</button>
  `;
  wrap.appendChild(coverCard);

  const pageBox = document.createElement("div");
  pageBox.className = `paper-sheet ${sizeClass} paper-bind-bound`;
  if (curPage) {
    pageBox.innerHTML = `
      <div class="paper-cover-header">
        <div>
          <div class="paper-kind-tag">Bölüm ${curPage.page_no} / ${pages.length}</div>
          <h2 class="paper-title">${escapeHtml(curPage.chapter || curPage.title || "")}</h2>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="crumb" id="book-prev-btn" ${curIdx <= 0 ? "disabled" : ""}>&larr; Önceki</button>
          <button class="crumb" id="book-next-btn" ${curIdx >= pages.length - 1 ? "disabled" : ""}>Sonraki &rarr;</button>
        </div>
      </div>
      <textarea id="book-page-editor" class="paper-text-surface paper-blank">${escapeHtml(curPage.body !== undefined ? curPage.body : (curPage.content || ""))}</textarea>
      <div style="margin-top:10px;display:flex;justify-content:flex-end;">
        <button class="paper-mini-btn add" id="book-save-page-btn" style="padding:7px 14px;font-size:12px;">Bölümü Kaydet</button>
      </div>
    `;
  }
  wrap.appendChild(pageBox);

  container.innerHTML = "";
  container.appendChild(wrap);

  const toc = document.getElementById("book-toc");
  pages.forEach(p => {
    const btn = document.createElement("button");
    btn.className = "arch-room" + (p.page_no === activePaperPageNo ? " active" : "");
    btn.style.color = "#f8fafc";
    btn.textContent = `${p.page_no}. ${p.chapter || p.title}`;
    btn.onclick = () => {
      activePaperPageNo = p.page_no;
      renderBookReader(container, evrak, doc);
    };
    toc.appendChild(btn);
  });

  const prevBtn = document.getElementById("book-prev-btn");
  const nextBtn = document.getElementById("book-next-btn");
  if (prevBtn) prevBtn.onclick = () => { if (curIdx > 0) { activePaperPageNo = pages[curIdx - 1].page_no; renderBookReader(container, evrak, doc); } };
  if (nextBtn) nextBtn.onclick = () => { if (curIdx < pages.length - 1) { activePaperPageNo = pages[curIdx + 1].page_no; renderBookReader(container, evrak, doc); } };

  const savePageBtn = document.getElementById("book-save-page-btn");
  if (savePageBtn && curPage) {
    savePageBtn.onclick = async () => {
      try {
        await api("/api/gui/paper/page-content", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            page_no: curPage.page_no,
            content: document.getElementById("book-page-editor").value,
            actor: state.actor
          })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
  }

  document.getElementById("book-add-chapter-btn").onclick = async () => {
    const ch = prompt("Yeni bölüm adı:", `Bölüm ${pages.length + 1}`);
    if (!ch) return;
    try {
      const res = await api("/api/gui/paper/page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evrak_id: evrak.id, actor: state.actor, title: ch, page_kind: "blank", content: "" })
      });
      activePaperPageNo = res.paper.pages[res.paper.pages.length - 1].page_no;
      load(evrak.id);
    } catch (err) { alert(err.message); }
  };
}

function renderTablePageBody(sheet, evrak, doc, page) {
  const cols = page.columns || [];
  const rows = page.rows || [];
  const totals = page.totals || {};
  const pendingSugs = (doc.suggestions || []).filter(
    s => s.page_no === page.page_no && s.status === "pending"
  );

  const headerRow = document.createElement("div");
  headerRow.className = "paper-page-subhead";
  headerRow.innerHTML = `<span><strong>Sayfa ${page.page_no}:</strong> ${escapeHtml(page.title || "")}</span><span>Tarih: ${escapeHtml(page.date || "-")}</span>`;
  sheet.appendChild(headerRow);

  const tableWrap = document.createElement("div");
  tableWrap.style.overflowX = "auto";

  const tbl = document.createElement("table");
  tbl.className = "paper-table";
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  cols.forEach(c => {
    const th = document.createElement("th");
    th.textContent = c.label;
    hr.appendChild(th);
  });
  const thAct = document.createElement("th");
  thAct.textContent = "İşlem";
  hr.appendChild(thAct);
  thead.appendChild(hr);
  tbl.appendChild(thead);

  const tbody = document.createElement("tbody");
  rows.forEach((r, idx) => {
    const tr = document.createElement("tr");
    const rowSugs = pendingSugs.filter(s => s.row_id === r.id);
    if (rowSugs.length) tr.className = "paper-row-has-suggestion";
    cols.forEach(c => {
      const td = document.createElement("td");
      const inp = document.createElement("input");
      inp.className = "paper-cell-input";
      inp.type = c.type === "number" ? "number" : "text";
      inp.value = r.cells && r.cells[c.key] !== undefined ? r.cells[c.key] : "";
      inp.dataset.colKey = c.key;
      td.appendChild(inp);
      tr.appendChild(td);
    });
    const tdAct = document.createElement("td");
    tdAct.style.whiteSpace = "nowrap";
    const saveRowBtn = document.createElement("button");
    saveRowBtn.className = "paper-mini-btn";
    saveRowBtn.textContent = "Kaydet";
    saveRowBtn.onclick = async () => {
      const cells = {};
      tr.querySelectorAll("input[data-col-key]").forEach(el => {
        cells[el.dataset.colKey] = el.value;
      });
      try {
        await api("/api/gui/paper/row", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            page_no: page.page_no,
            row_id: r.id,
            cells,
            actor: state.actor
          })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
    const delRowBtn = document.createElement("button");
    delRowBtn.className = "paper-mini-btn danger";
    delRowBtn.textContent = "Sil";
    delRowBtn.onclick = async () => {
      try {
        await api("/api/gui/paper/row", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            page_no: page.page_no,
            row_id: r.id,
            action: "delete",
            actor: state.actor
          })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
    tdAct.appendChild(saveRowBtn);
    tdAct.appendChild(delRowBtn);
    if (rowSugs.length) {
      const badge = document.createElement("span");
      badge.className = "paper-sug-badge";
      badge.title = `${rowSugs.length} bekleyen AI önerisi`;
      badge.textContent = `AI (${rowSugs.length})`;
      tdAct.appendChild(badge);
    }
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
  });

  // New blank row input
  const addTr = document.createElement("tr");
  addTr.className = "paper-add-row";
  cols.forEach(c => {
    const td = document.createElement("td");
    const inp = document.createElement("input");
    inp.className = "paper-cell-input";
    inp.type = c.type === "number" ? "number" : "text";
    inp.placeholder = c.type === "date" ? new Date().toISOString().slice(0, 10) : c.label;
    inp.dataset.newColKey = c.key;
    td.appendChild(inp);
    addTr.appendChild(td);
  });
  const addTd = document.createElement("td");
  const addBtn = document.createElement("button");
  addBtn.className = "paper-mini-btn add";
  addBtn.textContent = "+ Satır Ekle";
  addBtn.onclick = async () => {
    const cells = {};
    addTr.querySelectorAll("input[data-new-col-key]").forEach(el => {
      cells[el.dataset.newColKey] = el.value;
    });
    try {
      await api("/api/gui/paper/row", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          page_no: page.page_no,
          cells,
          actor: state.actor
        })
      });
      load(evrak.id);
    } catch (err) { alert(err.message); }
  };
  addTd.appendChild(addBtn);
  addTr.appendChild(addTd);
  tbody.appendChild(addTr);
  tbl.appendChild(tbody);

  // Totals footer
  const tfoot = document.createElement("tfoot");
  const fr = document.createElement("tr");
  fr.className = "paper-totals-row";
  cols.forEach((c, ci) => {
    const td = document.createElement("td");
    if (ci === 0) {
      td.textContent = "TOPLAM";
    } else if (c.type === "number" && Object.prototype.hasOwnProperty.call(totals, c.key)) {
      td.textContent = String(totals[c.key]);
    } else {
      td.textContent = "";
    }
    fr.appendChild(td);
  });
  fr.appendChild(document.createElement("td"));
  tfoot.appendChild(fr);
  tbl.appendChild(tfoot);

  tableWrap.appendChild(tbl);
  sheet.appendChild(tableWrap);
}

function renderSuggestionsMargin(evrak, doc, pageNo) {
  const box = document.createElement("div");
  box.className = "paper-margin-panel";
  const page = (doc.pages || []).find(p => p.page_no === pageNo);
  const rows = page ? (page.rows || []) : [];
  const cols = page ? (page.columns || []) : [];
  const sugs = (doc.suggestions || []).filter(s => s.page_no === pageNo);

  box.innerHTML = `<h3>Kenar Notları &amp; AI Önerileri (Sayfa ${pageNo})</h3>`;

  if (!sugs.length) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "Bu sayfada henüz AI önerisi veya kenar notu yok. Öneriler insan onayı olmadan veriyi değiştirmez.";
    box.appendChild(empty);
  } else {
    sugs.forEach(s => {
      const card = document.createElement("div");
      card.className = `paper-sug-card status-${s.status}`;
      const rowIdx = rows.findIndex(r => r.id === s.row_id);
      const rowLabel = rowIdx >= 0 ? `Satır #${rowIdx + 1}` : (s.row_id || "Genel Sayfa");
      card.innerHTML = `
        <div class="paper-sug-head">
          <strong>${escapeHtml(s.author)}</strong>
          <span>${escapeHtml(rowLabel)}${s.col_key ? ` • ${escapeHtml(s.col_key)}` : ""}</span>
        </div>
        <div class="paper-sug-note">${escapeHtml(s.note)}</div>
        ${s.proposed_value !== null && s.proposed_value !== undefined
          ? `<div class="paper-sug-proposal">Önerilen değer: <code>${escapeHtml(s.proposed_value)}</code></div>`
          : ""}
        <div class="paper-sug-status">Durum: <strong>${escapeHtml(s.status)}</strong></div>
      `;
      if (s.status === "pending") {
        const actions = document.createElement("div");
        actions.style.display = "flex";
        actions.style.gap = "6px";
        actions.style.marginTop = "8px";
        const okBtn = document.createElement("button");
        okBtn.className = "paper-mini-btn add";
        okBtn.textContent = "Kabul Et";
        okBtn.onclick = async () => {
          try {
            await api("/api/gui/paper/resolve-suggestion", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ evrak_id: evrak.id, suggestion_id: s.id, actor: state.actor, accept: true })
            });
            load(evrak.id);
          } catch (err) { alert(err.message); }
        };
        const rejBtn = document.createElement("button");
        rejBtn.className = "paper-mini-btn danger";
        rejBtn.textContent = "Reddet";
        rejBtn.onclick = async () => {
          try {
            await api("/api/gui/paper/resolve-suggestion", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ evrak_id: evrak.id, suggestion_id: s.id, actor: state.actor, accept: false })
            });
            load(evrak.id);
          } catch (err) { alert(err.message); }
        };
        actions.appendChild(okBtn);
        actions.appendChild(rejBtn);
        card.appendChild(actions);
      }
      box.appendChild(card);
    });
  }

  // Quick margin note / suggestion form
  const form = document.createElement("div");
  form.className = "paper-sug-form";
  const rowOpts = [`<option value="">(Sayfa geneli kenar notu)</option>`]
    .concat(rows.map((r, i) => `<option value="${escapeHtml(r.id)}">Satır #${i + 1}</option>`))
    .join("");
  const colOpts = [`<option value="">(Hücre seçme)</option>`]
    .concat(cols.map(c => `<option value="${escapeHtml(c.key)}">${escapeHtml(c.label)}</option>`))
    .join("");
  form.innerHTML = `
    <h4 style="margin:10px 0 6px;font-size:12px;color:var(--accent);">Kenar Notu / Öneri Bırak</h4>
    <select id="ps-row">${rowOpts}</select>
    <select id="ps-col">${colOpts}</select>
    <input id="ps-val" placeholder="Önerilen yeni hücre değeri (isteğe bağlı)" />
    <input id="ps-note" placeholder="Not / açıklama..." />
    <button class="new-btn" id="ps-submit" style="width:100%;margin-top:6px;">Öneri Bırak (Veriyi Ezmez)</button>
  `;
  box.appendChild(form);
  form.querySelector("#ps-submit").onclick = async () => {
    const rowId = form.querySelector("#ps-row").value || null;
    const colKey = form.querySelector("#ps-col").value || null;
    const rawVal = form.querySelector("#ps-val").value;
    const note = form.querySelector("#ps-note").value.trim();
    if (!note) { alert("Lütfen not yazın."); return; }
    try {
      await api("/api/gui/paper/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          actor: "ajan-denetci",
          page_no: pageNo,
          row_id: rowId,
          col_key: colKey,
          proposed_value: colKey && rawVal !== "" ? rawVal : null,
          kind: colKey ? "cell_suggestion" : "margin_note",
          note
        })
      });
      load(evrak.id);
    } catch (err) { alert(err.message); }
  };

  return box;
}

window.renderPaperCreateToolbar = renderPaperCreateToolbar;
window.renderPaperDocument = renderPaperDocument;
window.paperDocLabel = paperDocLabel;

async function promptDeliverCorrespondence(sourceEvrakId, defaultRecipient) {
  const targetPath = prompt(
    "Teslim edilecek hedef Masa veya Dosya yolunu girin:",
    "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main"
  );
  if (!targetPath) return;
  try {
    const res = await api("/api/gui/paper/deliver", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_evrak_id: sourceEvrakId,
        target_parent_path: targetPath.trim(),
        recipient: defaultRecipient || undefined,
        actor: state.actor
      })
    });
    alert(`Teslim edildi: ${res.delivered_evrak.name} (Taslak korundu)`);
  } catch (err) {
    alert(err.message);
  }
}

function renderLetterView(container, evrak, doc) {
  const sheet = document.createElement("div");
  sheet.className = "paper-sheet paper-bind-sheet paper-size-a4";
  sheet.innerHTML = `
    <div class="paper-cover-header">
      <div>
        <div class="paper-kind-tag">MEKTUP &bull; ${escapeHtml((doc.cover && doc.cover.paper_size) || "A4")}</div>
        <h2 class="paper-title">${escapeHtml((doc.cover && doc.cover.title) || evrak.name)}</h2>
      </div>
      <div style="font-size:12px;color:#4b5563;">Tarih: <input id="lt-date" value="${escapeHtml(doc.date || "")}" class="paper-inline-input" /></div>
    </div>
    <div style="margin-bottom:8px;">
      <label class="paper-field-label">Hitap</label>
      <input id="lt-salutation" class="paper-field-input" value="${escapeHtml(doc.salutation || "")}" />
    </div>
    <div style="margin-bottom:10px;">
      <label class="paper-field-label">Mektup Metni</label>
      <textarea id="lt-body" class="paper-text-surface paper-lined">${escapeHtml(doc.body || "")}</textarea>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
      <div style="flex:1;min-width:180px;">
        <label class="paper-field-label">İmza</label>
        <input id="lt-signature" class="paper-field-input" value="${escapeHtml(doc.signature || "")}" />
      </div>
      <button class="paper-mini-btn add" id="lt-save-btn" style="padding:8px 16px;font-size:12px;">Mektubu Kaydet</button>
    </div>
  `;
  container.innerHTML = "";
  container.appendChild(sheet);

  document.getElementById("lt-save-btn").onclick = async () => {
    try {
      await api("/api/gui/paper/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          actor: state.actor,
          fields: {
            date: document.getElementById("lt-date").value,
            salutation: document.getElementById("lt-salutation").value,
            body: document.getElementById("lt-body").value,
            signature: document.getElementById("lt-signature").value
          }
        })
      });
      load(evrak.id);
    } catch (err) { alert(err.message); }
  };
}

function renderEnvelopeView(container, evrak, doc) {
  const sealed = !!doc.sealed;
  const locked = !!doc.locked;
  const enclosed = doc.enclosed_doc;

  const card = document.createElement("div");
  card.className = `envelope-card ${sealed ? "is-sealed" : "is-open"}`;
  card.innerHTML = `
    <div class="envelope-top">
      <div>
        <div class="paper-kind-tag">ZARF &bull; ${sealed ? "🔒 KAPALI / MÜHÜRLÜ" : "✉️ AÇIK"} ${doc.delivered ? "&bull; TESLİM EDİLDİ" : "&bull; TASLAK"}</div>
        <h2 class="paper-title">${escapeHtml(doc.subject || evrak.name)}</h2>
      </div>
      <div class="envelope-stamp">distRA POSTA</div>
    </div>
    <div class="paper-form-grid" style="margin-bottom:12px;">
      <div>
        <label class="paper-field-label">Gönderen</label>
        <input id="env-sender" class="paper-field-input" value="${escapeHtml(doc.sender || "")}" ${sealed ? "disabled" : ""} />
      </div>
      <div>
        <label class="paper-field-label">Alıcı</label>
        <input id="env-recipient" class="paper-field-input" value="${escapeHtml(doc.recipient || "")}" ${sealed ? "disabled" : ""} />
      </div>
      <div>
        <label class="paper-field-label">Konu</label>
        <input id="env-subject" class="paper-field-input" value="${escapeHtml(doc.subject || "")}" ${sealed ? "disabled" : ""} />
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;" id="env-actions"></div>
    <div id="env-inner-box"></div>
  `;
  container.innerHTML = "";
  container.appendChild(card);

  const actions = document.getElementById("env-actions");
  if (!sealed) {
    const saveMeta = document.createElement("button");
    saveMeta.className = "paper-mini-btn";
    saveMeta.textContent = "Zarf Bilgilerini Kaydet";
    saveMeta.onclick = async () => {
      try {
        await api("/api/gui/paper/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            actor: state.actor,
            fields: {
              sender: document.getElementById("env-sender").value,
              recipient: document.getElementById("env-recipient").value,
              subject: document.getElementById("env-subject").value
            }
          })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
    actions.appendChild(saveMeta);

    const encBtn = document.createElement("button");
    encBtn.className = "paper-mini-btn add";
    encBtn.textContent = "Mektup Koy";
    encBtn.onclick = async () => {
      try {
        const parentState = await api(`/api/gui/state?node_id=${encodeURIComponent(evrak.parent_id)}&actor=${encodeURIComponent(state.actor)}`);
        const letters = (parentState.children || []).filter(
          c => c.node_type === "evrak" && c.id !== evrak.id && c.metadata && c.metadata.doc_kind === "letter"
        );
        let letterId = "";
        if (letters.length === 1) {
          letterId = letters[0].id;
        } else if (letters.length > 1) {
          const listing = letters.map((l, i) => `${i + 1}. ${l.name} (${l.id})`).join("\n");
          const pick = prompt(`Zarfa konacak mektubun sıra numarasını girin:\n${listing}`, "1");
          if (!pick) return;
          const idx = parseInt(pick, 10) - 1;
          if (!letters[idx]) { alert("Geçersiz seçim."); return; }
          letterId = letters[idx].id;
        } else {
          letterId = prompt("Aynı konumda mektup yok. Mektup ID girin:", "") || "";
          if (!letterId) return;
        }
        await api("/api/gui/paper/envelope/enclose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ envelope_id: evrak.id, letter_id: letterId, actor: state.actor })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
    actions.appendChild(encBtn);

    if (enclosed) {
      const sealBtn = document.createElement("button");
      sealBtn.className = "paper-mini-btn";
      sealBtn.style.background = "#92400e";
      sealBtn.textContent = "Zarfı Kapat (Mühürle)";
      sealBtn.onclick = async () => {
        try {
          await api("/api/gui/paper/envelope/seal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ envelope_id: evrak.id, actor: state.actor })
          });
          load(evrak.id);
        } catch (err) { alert(err.message); }
      };
      actions.appendChild(sealBtn);
    }
  } else {
    const openBtn = document.createElement("button");
    openBtn.className = "paper-mini-btn add";
    openBtn.textContent = "Zarfı Aç";
    openBtn.onclick = async () => {
      try {
        await api("/api/gui/paper/envelope/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ envelope_id: evrak.id, actor: state.actor })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
    actions.appendChild(openBtn);
  }

  if (!doc.delivered) {
    const delivBtn = document.createElement("button");
    delivBtn.className = "paper-mini-btn add";
    delivBtn.textContent = "Alıcıya Teslim Et";
    delivBtn.onclick = () => promptDeliverCorrespondence(evrak.id, doc.recipient);
    actions.appendChild(delivBtn);
  }

  const innerBox = document.getElementById("env-inner-box");
  if (locked) {
    innerBox.innerHTML = `<div class="envelope-locked">🔒 Bu zarf mühürlüdür. Yalnızca yetkili alıcı (<strong>${escapeHtml(doc.recipient)}</strong>) açıp içeriğini okuyabilir.</div>`;
  } else if (enclosed) {
    innerBox.innerHTML = `
      <div class="paper-sheet paper-bind-sheet" style="margin-top:8px;">
        <div class="paper-kind-tag">ZARF İÇERİĞİ &bull; ${escapeHtml(paperDocLabel(enclosed.doc_kind))}</div>
        <div class="paper-meta" style="margin-bottom:8px;">Tarih: ${escapeHtml(enclosed.date || "-")}</div>
        <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(enclosed.salutation || "")}</div>
        <pre style="white-space:pre-wrap;font-family:Georgia,serif;font-size:14px;line-height:1.6;margin:0 0 12px 0;">${escapeHtml(enclosed.body || enclosed.content || "")}</pre>
        <div style="text-align:right;font-style:italic;">${escapeHtml(enclosed.signature || "")}</div>
      </div>
    `;
  } else {
    innerBox.innerHTML = `<div class="hint" style="color:#4b5563;">Zarf şu an boş. Aynı masada/dosyada bir Mektup oluşturup "Mektup Koy" ile içine yerleştirin.</div>`;
  }
}

function renderPostcardView(container, evrak, doc) {
  const front = doc.front || {};
  const back = doc.back || {};
  const pal = front.palette || ["#0ea5e9", "#22c55e"];

  const wrap = document.createElement("div");
  wrap.className = "postcard-shell";

  const topBar = document.createElement("div");
  topBar.style.display = "flex";
  topBar.style.gap = "8px";
  topBar.style.marginBottom = "10px";
  topBar.style.flexWrap = "wrap";
  topBar.innerHTML = `
    <button class="new-btn" id="pc-flip-btn">🔄 ${postcardBackSide ? "Ön Yüzü Göster" : "Arka Yüzü Çevir"}</button>
    ${!doc.delivered ? `<button class="new-btn" id="pc-deliver-btn" style="border-color:var(--gold);color:var(--gold);">📮 Zarfsız Teslim Et</button>` : `<span class="crumb">Teslim Edilmiş Nüsha (${escapeHtml(doc.delivered_at || "")})</span>`}
  `;
  wrap.appendChild(topBar);

  const card = document.createElement("div");
  card.className = "postcard-face";
  if (!postcardBackSide) {
    card.style.background = `linear-gradient(135deg, ${pal[0]}, ${pal[1]})`;
    card.innerHTML = `
      <div class="postcard-front-art">
        <div style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;opacity:0.9;">distRA KARTPOSTAL &bull; ÖN YÜZ</div>
        <h2 style="margin:14px 0 6px;font-size:26px;color:#fff;text-shadow:0 2px 10px rgba(0,0,0,0.45);">${escapeHtml(front.caption || front.label || "Selamlar")}</h2>
        <div style="font-size:13px;color:#f8fafc;opacity:0.92;">Tasarım: ${escapeHtml(front.label || front.design)}</div>
      </div>
    `;
  } else {
    card.style.background = "#fdf8ec";
    card.style.color = "#1f2937";
    card.innerHTML = `
      <div class="postcard-back-grid">
        <div class="postcard-back-left">
          <div class="paper-kind-tag">ARKA YÜZ &bull; MESAJ</div>
          <textarea id="pc-msg" class="paper-text-surface paper-lined" style="min-height:170px;" ${doc.delivered ? "disabled" : ""}>${escapeHtml(back.message || "")}</textarea>
        </div>
        <div class="postcard-back-right">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span class="paper-kind-tag">ALICI &amp; ADRES</span>
            <span class="envelope-stamp">PUL</span>
          </div>
          <label class="paper-field-label">Gönderen</label>
          <input id="pc-sender" class="paper-field-input" value="${escapeHtml(back.sender || "")}" ${doc.delivered ? "disabled" : ""} />
          <label class="paper-field-label" style="margin-top:6px;">Alıcı</label>
          <input id="pc-recipient" class="paper-field-input" value="${escapeHtml(back.recipient || "")}" ${doc.delivered ? "disabled" : ""} />
          <label class="paper-field-label" style="margin-top:6px;">Adres (Ülke / Arazi / Oda)</label>
          <input id="pc-address" class="paper-field-input" value="${escapeHtml(back.address || "")}" ${doc.delivered ? "disabled" : ""} />
          ${!doc.delivered ? `<button class="paper-mini-btn add" id="pc-save-btn" style="margin-top:10px;padding:7px 12px;">Kartpostalı Kaydet</button>` : ""}
        </div>
      </div>
    `;
  }
  wrap.appendChild(card);

  container.innerHTML = "";
  container.appendChild(wrap);

  document.getElementById("pc-flip-btn").onclick = () => {
    postcardBackSide = !postcardBackSide;
    renderPostcardView(container, evrak, doc);
  };
  const delivBtn = document.getElementById("pc-deliver-btn");
  if (delivBtn) {
    delivBtn.onclick = () => promptDeliverCorrespondence(evrak.id, back.recipient);
  }
  const saveBtn = document.getElementById("pc-save-btn");
  if (saveBtn) {
    saveBtn.onclick = async () => {
      try {
        await api("/api/gui/paper/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            evrak_id: evrak.id,
            actor: state.actor,
            fields: {
              message: document.getElementById("pc-msg").value,
              sender: document.getElementById("pc-sender").value,
              recipient: document.getElementById("pc-recipient").value,
              address: document.getElementById("pc-address").value
            }
          })
        });
        load(evrak.id);
      } catch (err) { alert(err.message); }
    };
  }
}

