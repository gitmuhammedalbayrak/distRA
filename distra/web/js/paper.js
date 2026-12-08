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
        <strong style="color:var(--gold);font-size:15px;">Yeni Kâğıt / Defter Oluştur</strong>
        <button class="crumb" id="paper-create-close">Kapat</button>
      </div>
      <div class="paper-form-grid">
        <div>
          <label class="hint">Evrak Türü</label>
          <select id="pc-kind">
            <option value="table_notebook">Tablo Defteri (Üretim / Plan)</option>
          </select>
        </div>
        <div>
          <label class="hint">Dosya Adı</label>
          <input id="pc-name" value="haftalik-plan.paper" />
        </div>
        <div>
          <label class="hint">Kapak Başlığı</label>
          <input id="pc-title" value="Haftalık Üretim Planı" />
        </div>
        <div>
          <label class="hint">Dönem</label>
          <input id="pc-period" value="2026-W50" />
        </div>
        <div>
          <label class="hint">Cilt Türü</label>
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
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">
        <button class="new-btn" id="pc-submit">Oluştur &amp; Aç</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  document.getElementById("paper-create-close").onclick = () => modal.remove();
  document.getElementById("pc-submit").onclick = async () => {
    try {
      const res = await api("/api/gui/paper/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parent_id: parentId,
          doc_kind: document.getElementById("pc-kind").value,
          name: document.getElementById("pc-name").value.trim() || "defter.paper",
          title: document.getElementById("pc-title").value.trim() || "Yeni Defter",
          period: document.getElementById("pc-period").value.trim(),
          binding: document.getElementById("pc-binding").value,
          paper_size: document.getElementById("pc-size").value,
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

function renderPaperDocument(container, data) {
  const doc = data.paper_doc;
  const evrak = data.current;
  if (!doc || !evrak) return;

  const pages = doc.pages || [];
  if (!pages.some(p => p.page_no === activePaperPageNo)) {
    activePaperPageNo = pages.length ? pages[0].page_no : 1;
  }

  const cover = doc.cover || {};
  const sizeClass = `paper-size-${(cover.paper_size || doc.paper_size || "A4").toLowerCase()}`;
  const bindingClass = cover.binding ? `paper-bind-${cover.binding}` : "paper-bind-bound";

  const wrapper = document.createElement("div");
  wrapper.className = "paper-workspace";

  const sheet = document.createElement("div");
  sheet.className = `paper-sheet ${sizeClass} ${bindingClass}`;

  const coverBanner = document.createElement("div");
  coverBanner.className = "paper-cover-header";
  coverBanner.innerHTML = `
    <div>
      <div class="paper-kind-tag">${escapeHtml(paperDocLabel(doc.doc_kind))} &bull; ${escapeHtml(cover.paper_size || "A4")} &bull; ${cover.binding === "spiral" ? "Telli/Spiral" : "Ciltli"}</div>
      <h2 class="paper-title">${escapeHtml(cover.title || evrak.name)}</h2>
      <div class="paper-meta">${cover.period ? `Dönem: <strong>${escapeHtml(cover.period)}</strong> &bull; ` : ""}Sahip: ${escapeHtml(evrak.owner)}</div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
      <button class="crumb" id="paper-add-page-btn">+ Yeni Tarihli Sayfa</button>
    </div>
  `;
  sheet.appendChild(coverBanner);

  // Page tabs
  const tabs = document.createElement("div");
  tabs.className = "paper-page-tabs";
  pages.forEach(p => {
    const b = document.createElement("button");
    b.className = "paper-page-tab" + (p.page_no === activePaperPageNo ? " active" : "");
    b.textContent = `S.${p.page_no} (${p.date || ""})`;
    b.onclick = () => {
      activePaperPageNo = p.page_no;
      renderPaperDocument(container, data);
    };
    tabs.appendChild(b);
  });
  sheet.appendChild(tabs);

  const page = pages.find(p => p.page_no === activePaperPageNo) || pages[0];
  if (page && page.page_kind === "table") {
    renderTablePageBody(sheet, evrak, doc, page);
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
            page_kind: "table"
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
