/* Paper-native document & correspondence renderer for distRA */

const PAPER_DOC_LABELS = {
  table_notebook: "Tablo defteri",
  notebook: "Defter",
  sheet: "Yaprak",
  book: "Kitap",
  letter: "Mektup",
  envelope: "Zarf",
  postcard: "Kartpostal",
  petition: "Dilekçe",
  minutes: "Tutanak",
  checklist: "Kontrol föyü"
};

function paperDocLabel(kind) {
  return PAPER_DOC_LABELS[kind] || "Evrak";
}

function escapeHtml(val) {
  return String(val == null ? "" : val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A name of the city as one writes it: "zarf-cem.paper" -> "Zarf cem". */
const plainName = name => {
  const s = String(name).replace(/\.(paper|json|txt)$/i, "").replace(/[-_]+/g, " ");
  return s.charAt(0).toLocaleUpperCase("tr-TR") + s.slice(1);
};

// A refusal is shown where the change was tried: below the button that was pressed last.
let paperPressed = null;
document.addEventListener("click", e => { paperPressed = e.target.closest?.("button") || paperPressed; }, true);
// A click on "Kaydet" leaves the cursor in the text: one writes on at once.
document.addEventListener("mousedown", e => { if (e.target.closest?.("[data-save]")) e.preventDefault(); });
function paperFail(err, place = paperPressed) {
  document.querySelectorAll(".paper-problem").forEach(n => n.remove());
  const line = document.createElement("p");
  line.className = "paper-problem";
  line.setAttribute("role", "alert");
  line.textContent = err.message || String(err);
  const near = place && place.isConnected ? place : document.querySelector(".paper-workspace button, .paper-sheet button");
  if (!near) { alert(line.textContent); return; }
  (near.closest("table") || near.parentElement).after(line);
  line.scrollIntoView({ block: "nearest" });
}

/** The button that stores a whole page. The page is not drawn anew: one can write on in it at once. */
function paperSaves(button, store) {
  button.onclick = async () => {
    try {
      await store();
      document.querySelectorAll(".paper-problem").forEach(n => n.remove());
      button.textContent = "Kaydedildi";
      setTimeout(() => { button.textContent = "Kaydet"; }, 2000);
    } catch (err) { paperFail(err); }
  };
}

/** Stores the text of a page of a notebook or book. */
async function paperWrite(evrak, page, field) {
  const text = field.value;
  await evrakStore(field, "/api/gui/paper/page-content", { evrak_id: evrak.id, page_no: page.page_no, content: text });
  page[page.body === undefined ? "content" : "body"] = text;
}

/** Stores what was typed on the open page of a notebook or book, before something else is done with it. */
async function paperKeep(evrak, page, around) {
  const field = around.querySelector(".paper-text-surface");
  if (field && field.value !== (page.body ?? page.content ?? "")) await paperWrite(evrak, page, field);
}

/** Turns to another page of a notebook or book. */
async function paperTurn(evrak, page, around, show) {
  try {
    await paperKeep(evrak, page, around);
    show();
  } catch (err) { paperFail(err); }
}

/**
 * What one fills in on a letter, envelope, postcard, petition, minutes or checklist. fields() -> what stands there now, title() ->
 * the heading if it follows from that. store(more) sends it and resolves with what was sent; keep() does so if something was changed.
 */
function paperForm(sheet, evrak, doc, fields, title) {
  let known = JSON.stringify(fields());
  const store = async more => {
    const now = fields();
    const text = JSON.stringify(now);
    const { paper } = await evrakStore(sheet, "/api/gui/paper/update", { evrak_id: evrak.id, fields: { ...now, ...more } });
    known = text;
    Object.assign(doc, paper);
    if (title) sheet.querySelector(".paper-title").textContent = title();
    return now;
  };
  return { store, keep: async () => { if (JSON.stringify(fields()) !== known) await store(); } };
}

/** The line below a table in which one writes a new entry. add(...values) takes it into the table; whoever is still writing goes on there. */
function paperEntry(fields, tbody, add) {
  return () => {
    const at = fields.indexOf(document.activeElement);
    const caret = fields[at]?.selectionStart;
    if (!add(...fields.map(f => f.value.trim()))) return;
    fields.forEach(f => { f.value = f.tagName === "SELECT" ? f.options[0].value : ""; });
    const field = tbody.lastElementChild.querySelectorAll("input, select")[at];
    if (field) field.focus();
    if (field && caret != null) field.setSelectionRange(caret, caret);
  };
}

function renderPaperCreateToolbar(toolbarEl, data) {
  const btn = document.createElement("button");
  btn.className = "new-btn";
  btn.style.borderColor = "#fbbf24";
  btn.style.color = "#fbbf24";
  btn.textContent = "+ Kâğıt, defter, mektup";
  btn.onclick = () => openPaperCreateModal(data.current ? data.current.id : null);
  toolbarEl.appendChild(btn);
}

const PAPER_SIZES = [["A4", "A4 (210 × 297 mm)"], ["A5", "A5 (148 × 210 mm)"], ["A6", "A6 (105 × 148 mm)"]];
const PAPER_BINDINGS = [["bound", "Ciltli"], ["spiral", "Telli"]];
const PAPER_RULINGS = [["lined", "Çizgili"], ["blank", "Düz"], ["table", "Tablo"]];
const POSTCARD_PICTURES = [["manzara", "Doğa ve dağlar"], ["deniz", "Mavi kıyı"], ["saray", "Saray"], ["teknokoy", "Teknoloji köyü"]];

/** The week that people name in plans: "2026-W52". */
function paperWeek(day = new Date()) {
  const d = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));           // the Thursday decides to which year a week belongs
  const week = Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** What one is asked for a new paper, by kind. `title` goes to the server under all names in `as`. */
const PAPER_FORMS = {
  table_notebook: { title: "Haftalık plan", ask: () => [
    { name: "period", label: "Dönem", value: paperWeek(), optional: true },
    { name: "binding", label: "Cilt", value: "bound", options: PAPER_BINDINGS }, { name: "paper_size", label: "Kâğıt", value: "A4", options: PAPER_SIZES }] },
  notebook: { title: "Defter", ask: () => [
    { name: "page_kind", label: "İlk sayfa", value: "lined", options: PAPER_RULINGS },
    { name: "binding", label: "Cilt", value: "spiral", options: PAPER_BINDINGS }, { name: "paper_size", label: "Kâğıt", value: "A5", options: PAPER_SIZES }] },
  sheet: { title: "Yaprak", ask: () => [
    { name: "page_kind", label: "Sayfa", value: "lined", options: PAPER_RULINGS }, { name: "paper_size", label: "Kâğıt", value: "A4", options: PAPER_SIZES }] },
  book: { title: "Kitap", ask: () => [
    { name: "author", label: "Yazar", value: state.actor }, { name: "subject", label: "Konu", optional: true },
    { name: "paper_size", label: "Kâğıt", value: "A5", options: PAPER_SIZES }] },
  letter: { title: "Mektup", ask: () => [
    { name: "salutation", label: "Hitap", value: "Sayın İlgili," }, { name: "paper_size", label: "Kâğıt", value: "A4", options: PAPER_SIZES }] },
  envelope: { title: "Zarf", label: "Konu", as: ["subject"], ask: () => [
    { name: "recipient", label: "Alıcı" }, { name: "sender", label: "Gönderen", value: state.actor }] },
  postcard: { title: "Selamlar", label: "Ön yüzdeki yazı", as: ["front_caption"], ask: () => [
    { name: "front_design", label: "Resim", value: "manzara", options: POSTCARD_PICTURES },
    { name: "recipient", label: "Alıcı", optional: true }, { name: "sender", label: "Gönderen", value: state.actor, optional: true }] },
  petition: { title: "", label: "Konu", as: ["subject"], ask: () => [
    { name: "recipient", label: "Muhatap kurum ya da makam" }, { name: "signer", label: "İmza sahibi", value: state.actor }] },
  minutes: { title: "Toplantı", ask: () => [
    { name: "location", label: "Yer", optional: true }, { name: "participants", label: "Katılımcılar", value: state.actor, optional: true, hint: "Virgülle ayırın." }] },
  checklist: { title: "Kontrol föyü", ask: () => [{ name: "inspector", label: "Denetçi", value: state.actor, optional: true }] }
};

/** Asks for the few things a new paper needs and makes it. Without a kind the window lets one choose it. */
function openPaperCreateModal(parentId, kind) {
  const fields = k => [{ name: "title", label: PAPER_FORMS[k].label || "Başlık", value: PAPER_FORMS[k].title }, ...PAPER_FORMS[k].ask()];
  const first = kind || "table_notebook";
  const choice = kind ? [] : [{ name: "kind", label: "Tür", value: first, options: Object.entries(PAPER_DOC_LABELS) }];
  const modal = evrakAsk(kind ? `Yeni ${paperDocLabel(kind).toLocaleLowerCase("tr-TR")}` : "Yeni kâğıt", [...choice, ...fields(first)], "Oluştur", async ({ kind: made = kind, ...values }) => {
    for (const name of PAPER_FORMS[made].as || []) values[name] = values.title;
    if (values.participants !== undefined) values.participants = evrakList(values.participants);
    const res = await evrakPost("/api/gui/paper/create", { ...values, parent_id: parentId, doc_kind: made, name: await evrakFreeName(parentId, values.title) });
    activePaperPageNo = 1;
    postcardBackSide = made === "postcard";                          // the picture is chosen, now one writes
    return res.evrak.id;
  });
  const pick = modal.querySelector("#ask-kind");
  if (pick) pick.onchange = () => {
    const grid = pick.closest(".paper-form-grid");
    [...grid.children].slice(1).forEach(n => n.remove());
    grid.insertAdjacentHTML("beforeend", fields(pick.value).map(evrakField).join(""));
  };
  return modal;
}

let activePaperPageNo = 1;
let postcardBackSide = false;

function renderPaperDocument(container, data) {
  const doc = data.paper_doc;
  const evrak = data.current;
  if (!doc || !evrak) return;
  if (window.renderExtraPaperDocument && window.renderExtraPaperDocument(container, data)) return;
  if (window.renderResmiPaper && window.renderResmiPaper(container, data)) return;
  if (window.renderMuhasebePaper && window.renderMuhasebePaper(container, data)) return;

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
  if (doc.doc_kind === "petition") {
    renderPetitionView(container, evrak, doc);
    return;
  }
  if (doc.doc_kind === "minutes") {
    renderMinutesView(container, evrak, doc);
    return;
  }
  if (doc.doc_kind === "checklist") {
    renderChecklistView(container, evrak, doc);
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
      <h2 class="paper-title">${escapeHtml(cover.title || plainName(evrak.name))}</h2>
      <div class="paper-meta">${cover.period ? `Dönem: <strong>${escapeHtml(cover.period)}</strong> &bull; ` : ""}Sahip: ${escapeHtml(evrak.owner)}</div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;" id="paper-hdr-actions">
      ${canAddPage ? `
        <select id="paper-new-page-kind" aria-label="Yeni sayfanın düzeni" style="background:#efe4cc;color:#111827;border:1px solid #cbbba0;border-radius:6px;padding:4px 6px;font-size:12px;">
          <option value="table" ${doc.doc_kind === "table_notebook" ? "selected" : ""}>Tablo sayfası</option>
          <option value="lined" ${doc.doc_kind === "notebook" ? "selected" : ""}>Çizgili sayfa</option>
          <option value="blank">Düz sayfa</option>
        </select>
        <button class="crumb" id="paper-add-page-btn">Sayfa ekle</button>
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
      b.textContent = `${p.page_no}. ${p.title || pkTag}`;
      b.title = [pkTag, p.date].filter(Boolean).join(", ");
      if (p.page_no === activePaperPageNo) b.setAttribute("aria-current", "page");
      b.onclick = () => paperTurn(evrak, page, sheet, () => {
        activePaperPageNo = p.page_no;
        renderPaperDocument(container, data);
      });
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
    const pageKind = document.getElementById("paper-new-page-kind");
    addPageBtn.onclick = () => evrakAsk("Yeni sayfa", [
      { name: "title", label: "Başlık", value: `Sayfa ${pages.length + 1}`, optional: true },
      { name: "date", label: "Tarih", type: "date", value: evrakToday(), optional: true }
    ], "Ekle", async ({ title, date }) => {
      await paperKeep(evrak, page, sheet);
      const res = await evrakPost("/api/gui/paper/page", { evrak_id: evrak.id, title: title.trim(), date: date || undefined, page_kind: pageKind.value });
      activePaperPageNo = res.paper.pages[res.paper.pages.length - 1].page_no;
      return evrak.id;
    });
  }
}

function renderTextPageBody(sheet, evrak, doc, page) {
  const isLined = page.page_kind === "lined";
  const headerRow = document.createElement("div");
  headerRow.className = "paper-page-subhead";
  headerRow.innerHTML = `<strong>${escapeHtml(page.title || `Sayfa ${page.page_no}`)}</strong><span>${escapeHtml(page.date || "")}</span>`;
  sheet.appendChild(headerRow);

  const ta = document.createElement("textarea");
  ta.className = `paper-text-surface ${isLined ? "paper-lined" : "paper-blank"}`;
  ta.value = page.content || "";
  ta.placeholder = "Yazmaya başlayın";
  ta.setAttribute("aria-label", "Sayfanın metni");
  sheet.appendChild(ta);

  const bar = document.createElement("div");
  bar.style.display = "flex";
  bar.style.gap = "8px";
  bar.style.marginTop = "10px";
  const saveBtn = document.createElement("button");
  saveBtn.className = "paper-mini-btn add";
  saveBtn.style.padding = "7px 14px";
  saveBtn.style.fontSize = "12px";
  saveBtn.dataset.save = "";
  saveBtn.textContent = "Kaydet";
  paperSaves(saveBtn, () => paperWrite(evrak, page, ta));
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
    <div class="book-cover-badge">KİTAP</div>
    <h2 style="margin:8px 0 4px;font-size:22px;color:#fef3c7;">${escapeHtml(cover.title || plainName(evrak.name))}</h2>
    <div style="font-size:13px;color:#e2e8f0;">Yazar: <strong>${escapeHtml(cover.author || evrak.owner)}</strong></div>
    ${cover.subject ? `<div style="font-size:12px;color:#cbd5e1;margin-top:4px;">Konu: ${escapeHtml(cover.subject)}</div>` : ""}
    <div style="margin-top:12px;font-size:12px;color:#e2e8f0;">İçindekiler</div>
    <div id="book-toc" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;"></div>
    <button class="crumb" id="book-add-chapter-btn" style="margin-top:12px;width:100%;">Bölüm ekle</button>
  `;
  wrap.appendChild(coverCard);

  const pageBox = document.createElement("div");
  pageBox.className = `paper-sheet ${sizeClass} paper-bind-bound`;
  if (curPage) {
    pageBox.innerHTML = `
      <div class="paper-cover-header">
        <div>
          <div class="paper-kind-tag">Bölüm ${curIdx + 1} / ${pages.length}</div>
          <h2 class="paper-title">${escapeHtml(curPage.chapter || curPage.title || "")}</h2>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="crumb" id="book-prev-btn" ${curIdx <= 0 ? "disabled" : ""}>&larr; Önceki</button>
          <button class="crumb" id="book-next-btn" ${curIdx >= pages.length - 1 ? "disabled" : ""}>Sonraki &rarr;</button>
        </div>
      </div>
      <textarea id="book-page-editor" class="paper-text-surface paper-blank" aria-label="Bölümün metni">${escapeHtml(curPage.body !== undefined ? curPage.body : (curPage.content || ""))}</textarea>
      <div style="margin-top:10px;display:flex;justify-content:flex-end;">
        <button class="paper-mini-btn add" id="book-save-page-btn" data-save style="padding:7px 14px;font-size:12px;">Kaydet</button>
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
    btn.onclick = () => turn(p);
    toc.appendChild(btn);
  });

  const turn = p => paperTurn(evrak, curPage, pageBox, () => {
    activePaperPageNo = p.page_no;
    renderBookReader(container, evrak, doc);
  });
  const prevBtn = document.getElementById("book-prev-btn");
  const nextBtn = document.getElementById("book-next-btn");
  if (prevBtn) prevBtn.onclick = () => { if (curIdx > 0) turn(pages[curIdx - 1]); };
  if (nextBtn) nextBtn.onclick = () => { if (curIdx < pages.length - 1) turn(pages[curIdx + 1]); };

  const savePageBtn = document.getElementById("book-save-page-btn");
  if (savePageBtn) paperSaves(savePageBtn, () => paperWrite(evrak, curPage, document.getElementById("book-page-editor")));

  document.getElementById("book-add-chapter-btn").onclick = () => evrakAsk("Yeni bölüm", [
    { name: "title", label: "Bölümün adı", value: `Bölüm ${pages.length + 1}` }
  ], "Ekle", async ({ title }) => {
    await paperKeep(evrak, curPage, pageBox);
    const res = await evrakPost("/api/gui/paper/page", { evrak_id: evrak.id, title, page_kind: "blank", content: "" });
    activePaperPageNo = res.paper.pages[res.paper.pages.length - 1].page_no;
    return evrak.id;
  });
}

function renderTablePageBody(sheet, evrak, doc, page) {
  const cols = page.columns || [];
  const rows = page.rows || [];
  const pendingSugs = (doc.suggestions || []).filter(
    s => s.page_no === page.page_no && s.status === "pending"
  );

  const headerRow = document.createElement("div");
  headerRow.className = "paper-page-subhead";
  headerRow.innerHTML = `<strong>${escapeHtml(page.title || `Sayfa ${page.page_no}`)}</strong><span>${escapeHtml(page.date || "")}</span>`;
  sheet.appendChild(headerRow);

  const toolsBar = document.createElement("div");
  toolsBar.className = "paper-table-tools";
  const csvExpBtn = document.createElement("button");
  csvExpBtn.className = "paper-mini-btn";
  csvExpBtn.textContent = "CSV indir";
  const exported = format => `/api/gui/paper/export?evrak_id=${encodeURIComponent(evrak.id)}&page_no=${page.page_no}&format=${format}&actor=${encodeURIComponent(state.actor)}`;
  csvExpBtn.onclick = () => evrakDownload(exported("csv"), "tablo.csv").catch(paperFail);
  const xlsxExpBtn = document.createElement("button");
  xlsxExpBtn.className = "paper-mini-btn";
  xlsxExpBtn.textContent = "Excel indir";
  xlsxExpBtn.onclick = () => evrakDownload(exported("xlsx"), "tablo.xlsx").catch(paperFail);
  const csvImpInput = document.createElement("input");
  csvImpInput.type = "file";
  csvImpInput.accept = ".csv,text/csv";
  csvImpInput.style.display = "none";
  csvImpInput.onchange = async () => {
    const f = csvImpInput.files && csvImpInput.files[0];
    if (!f) return;
    try {
      const csvText = await f.text();
      await api("/api/gui/paper/import-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          page_no: page.page_no,
          csv_text: csvText,
          actor: state.actor,
          replace: false
        })
      });
      load(evrak.id);
    } catch (err) {
      paperFail(err);
    } finally {
      csvImpInput.value = "";
    }
  };
  const csvImpBtn = document.createElement("button");
  csvImpBtn.className = "paper-mini-btn";
  csvImpBtn.textContent = "CSV yükle";
  csvImpBtn.onclick = () => csvImpInput.click();

  const xlsxImpInput = document.createElement("input");
  xlsxImpInput.type = "file";
  xlsxImpInput.accept = ".xlsx";
  xlsxImpInput.style.display = "none";
  xlsxImpInput.onchange = async () => {
    const f = xlsxImpInput.files && xlsxImpInput.files[0];
    if (!f) return;
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
      await api("/api/gui/paper/import-xlsx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          page_no: page.page_no,
          xlsx_base64: btoa(bin),
          actor: state.actor,
          replace: false
        })
      });
      load(evrak.id);
    } catch (err) {
      paperFail(err);
    } finally {
      xlsxImpInput.value = "";
    }
  };
  const xlsxImpBtn = document.createElement("button");
  xlsxImpBtn.className = "paper-mini-btn";
  xlsxImpBtn.textContent = "Excel yükle";
  xlsxImpBtn.onclick = () => xlsxImpInput.click();

  toolsBar.appendChild(csvExpBtn);
  toolsBar.appendChild(xlsxExpBtn);
  toolsBar.appendChild(csvImpBtn);
  toolsBar.appendChild(xlsxImpBtn);
  toolsBar.appendChild(csvImpInput);
  toolsBar.appendChild(xlsxImpInput);
  sheet.appendChild(toolsBar);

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
  thAct.setAttribute("aria-label", "İşlem");
  hr.appendChild(thAct);
  thead.appendChild(hr);
  tbl.appendChild(thead);

  const tbody = document.createElement("tbody");
  rows.forEach((r, idx) => {
    const tr = document.createElement("tr");
    tr.dataset.entry = r.id;                           // so a field is found again when the page is drawn anew
    const rowSugs = pendingSugs.filter(s => s.row_id === r.id);
    if (rowSugs.length) tr.className = "paper-row-has-suggestion";
    cols.forEach(c => {
      const td = document.createElement("td");
      const inp = document.createElement("input");
      inp.className = "paper-cell-input";
      inp.type = c.type === "number" ? "number" : "text";
      inp.value = r.cells && r.cells[c.key] !== undefined ? r.cells[c.key] : "";
      inp.dataset.colKey = c.key;
      inp.setAttribute("aria-label", `${c.label}, satır ${idx + 1}`);
      td.appendChild(inp);
      tr.appendChild(td);
    });
    // A changed row is stored as soon as one leaves the cell; the page stays as it is, only the sums change.
    tr.onchange = async () => {
      const cells = {};
      tr.querySelectorAll("input[data-col-key]").forEach(el => { cells[el.dataset.colKey] = el.value; });
      try {
        const { paper } = await evrakStore(tr, "/api/gui/paper/row", { evrak_id: evrak.id, page_no: page.page_no, row_id: r.id, cells });
        const stored = paper.pages.find(p => p.page_no === page.page_no);
        Object.assign(page, { totals: stored.totals });
        Object.assign(r, stored.rows.find(s => s.id === r.id));
        showTotals();
      } catch (err) { paperFail(err, tr); }
    };
    tr.onkeydown = e => {                              // Enter goes down, as in every table
      if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
      const below = tr.nextElementSibling.querySelectorAll("input")[[...tr.querySelectorAll("input")].indexOf(e.target)];
      if (below) below.focus();
    };
    const tdAct = document.createElement("td");
    tdAct.style.whiteSpace = "nowrap";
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
      } catch (err) { paperFail(err); }
    };
    tdAct.appendChild(delRowBtn);
    if (rowSugs.length) {
      const badge = document.createElement("span");
      badge.className = "paper-sug-badge";
      badge.title = "Bekleyen öneri";
      badge.textContent = `${rowSugs.length} öneri`;
      tdAct.appendChild(badge);
    }
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
  });

  // New blank row input
  const addTr = document.createElement("tr");
  addTr.className = "paper-add-row";
  addTr.dataset.part = "";
  cols.forEach(c => {
    const td = document.createElement("td");
    const inp = document.createElement("input");
    inp.className = "paper-cell-input";
    inp.type = c.type === "number" ? "number" : "text";
    if (c.type === "date") inp.value = evrakToday();
    inp.placeholder = c.label;
    inp.dataset.newColKey = c.key;
    inp.setAttribute("aria-label", `${c.label}, yeni satır`);
    td.appendChild(inp);
    addTr.appendChild(td);
  });
  const addTd = document.createElement("td");
  const addBtn = document.createElement("button");
  addBtn.className = "paper-mini-btn add";
  addBtn.dataset.store = "";
  addBtn.textContent = "Ekle";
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
    } catch (err) { paperFail(err); }
  };
  addTr.onkeydown = e => { if (e.key === "Enter" && e.target.tagName === "INPUT") addBtn.click(); };
  addTd.appendChild(addBtn);
  addTr.appendChild(addTd);
  tbody.appendChild(addTr);
  tbl.appendChild(tbody);

  // Totals footer
  const tfoot = document.createElement("tfoot");
  const fr = document.createElement("tr");
  fr.className = "paper-totals-row";
  const sums = cols.map(() => fr.appendChild(document.createElement("td")));
  const showTotals = () => sums.forEach((td, i) => {
    const sum = (page.totals || {})[cols[i].key];
    td.textContent = i === 0 ? "Toplam" : sum === undefined ? "" : String(sum);
  });
  showTotals();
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

  box.innerHTML = "<h3>Kenar notları ve öneriler</h3>";

  if (!sugs.length) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "Bu sayfada henüz not yok. Bir öneri, siz kabul edene kadar sayfayı değiştirmez.";
    box.appendChild(empty);
  } else {
    sugs.forEach(s => {
      const card = document.createElement("div");
      card.className = `paper-sug-card status-${s.status}`;
      card.dataset.entry = s.id;
      const rowIdx = rows.findIndex(r => r.id === s.row_id);
      const rowLabel = rowIdx >= 0 ? `Satır ${rowIdx + 1}` : (s.row_id || "Sayfanın tümü");
      const col = cols.find(c => c.key === s.col_key);
      card.innerHTML = `
        <div class="paper-sug-head">
          <strong>${escapeHtml(s.author)}</strong>
          <span>${escapeHtml(rowLabel)}${s.col_key ? `, ${escapeHtml(col ? col.label : s.col_key)}` : ""}</span>
        </div>
        <div class="paper-sug-note">${escapeHtml(s.note)}</div>
        ${s.proposed_value !== null && s.proposed_value !== undefined
          ? `<div class="paper-sug-proposal">Önerilen değer: <code>${escapeHtml(s.proposed_value)}</code></div>`
          : ""}
        <div class="paper-sug-status">${escapeHtml({ pending: "Karar bekliyor", accepted: "Kabul edildi", rejected: "Reddedildi" }[s.status] || s.status)}</div>
      `;
      if (s.status === "pending") {
        const actions = document.createElement("div");
        actions.style.display = "flex";
        actions.style.gap = "6px";
        actions.style.marginTop = "8px";
        const okBtn = document.createElement("button");
        okBtn.className = "paper-mini-btn add";
        okBtn.textContent = "Kabul et";
        const decide = async accept => {
          try {
            await paperKeep(evrak, page, box.parentElement);
            await evrakPost("/api/gui/paper/resolve-suggestion", { evrak_id: evrak.id, suggestion_id: s.id, accept });
            load(evrak.id);
          } catch (err) { paperFail(err); }
        };
        okBtn.onclick = () => decide(true);
        const rejBtn = document.createElement("button");
        rejBtn.className = "paper-mini-btn danger";
        rejBtn.textContent = "Reddet";
        rejBtn.onclick = () => decide(false);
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
  form.dataset.part = "";
  const rowOpts = [`<option value="">Sayfanın tümü</option>`]
    .concat(rows.map((r, i) => `<option value="${escapeHtml(r.id)}">Satır ${i + 1}</option>`))
    .join("");
  const colOpts = [`<option value="">Bütün satır</option>`]
    .concat(cols.map(c => `<option value="${escapeHtml(c.key)}">${escapeHtml(c.label)}</option>`))
    .join("");
  form.innerHTML = `
    <h4 style="margin:10px 0 6px;font-size:12px;">Not bırak</h4>
    ${rows.length ? `<select id="ps-row" aria-label="Satır">${rowOpts}</select>
    <select id="ps-col" aria-label="Sütun">${colOpts}</select>
    <input id="ps-val" placeholder="Önerilen değer (isteğe bağlı)" aria-label="Önerilen değer" />` : ""}
    <input id="ps-note" placeholder="Notunuz" aria-label="Not" />
    <button class="crumb" id="ps-submit" data-store style="width:100%;margin-top:6px;">Notu bırak</button>
  `;
  box.appendChild(form);
  form.querySelector("#ps-submit").onclick = async () => {
    const rowId = form.querySelector("#ps-row")?.value || null;
    const colKey = rowId && form.querySelector("#ps-col").value || null;
    const rawVal = colKey ? form.querySelector("#ps-val").value : "";
    const note = form.querySelector("#ps-note").value.trim();
    if (!note) { form.querySelector("#ps-note").focus(); return; }
    try {
      await paperKeep(evrak, page, box.parentElement);
      await api("/api/gui/paper/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evrak_id: evrak.id,
          actor: state.actor,
          page_no: pageNo,
          row_id: rowId,
          col_key: colKey,
          proposed_value: colKey && rawVal !== "" ? rawVal : null,
          kind: colKey ? "cell_suggestion" : "margin_note",
          note
        })
      });
      load(evrak.id);
    } catch (err) { paperFail(err); }
  };

  return box;
}

window.renderPaperCreateToolbar = renderPaperCreateToolbar;
window.renderPaperDocument = renderPaperDocument;
window.paperDocLabel = paperDocLabel;

/** Puts a copy of the letter or postcard on a desk at home; the draft stays here. */
async function promptDeliverCorrespondence(sourceEvrakId, defaultRecipient) {
  try {
    const desks = await evrakDesks();
    evrakAsk("Teslim et", [{ name: "masa", label: "Bırakılacak masa", value: (desks[0] || [])[0], options: desks, hint: "Taslak burada kalır, masaya bir nüsha gider." }], "Teslim et", async ({ masa }) => {
      await evrakPost("/api/gui/paper/deliver", { source_evrak_id: sourceEvrakId, target_parent_id: masa, recipient: defaultRecipient || undefined });
      return masa;
    });
  } catch (err) {
    paperFail(err);
  }
}

function renderLetterView(container, evrak, doc) {
  const sheet = document.createElement("div");
  sheet.className = "paper-sheet paper-bind-sheet paper-size-a4";
  sheet.innerHTML = `
    <div class="paper-cover-header">
      <div>
        <div class="paper-kind-tag">Mektup</div>
        <h2 class="paper-title">${escapeHtml((doc.cover && doc.cover.title) || plainName(evrak.name))}</h2>
      </div>
      <div style="font-size:12px;color:#4b5563;">Tarih: <input id="lt-date" value="${escapeHtml(doc.date || "")}" class="paper-inline-input" /></div>
    </div>
    <div style="margin-bottom:8px;">
      <label class="paper-field-label" for="lt-salutation">Hitap</label>
      <input id="lt-salutation" class="paper-field-input" value="${escapeHtml(doc.salutation || "")}" />
    </div>
    <div style="margin-bottom:10px;">
      <label class="paper-field-label" for="lt-body">Metin</label>
      <textarea id="lt-body" class="paper-text-surface paper-lined">${escapeHtml(doc.body || "")}</textarea>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
      <div style="flex:1;min-width:180px;">
        <label class="paper-field-label" for="lt-signature">İmza</label>
        <input id="lt-signature" class="paper-field-input" value="${escapeHtml(doc.signature || "")}" />
      </div>
      <button class="paper-mini-btn add" id="lt-save-btn" data-save style="padding:8px 16px;font-size:12px;">Kaydet</button>
    </div>
  `;
  container.innerHTML = "";
  container.appendChild(sheet);

  paperSaves(document.getElementById("lt-save-btn"), paperForm(sheet, evrak, doc, () => ({
    date: document.getElementById("lt-date").value,
    salutation: document.getElementById("lt-salutation").value,
    body: document.getElementById("lt-body").value,
    signature: document.getElementById("lt-signature").value
  })).store);
}

function renderEnvelopeView(container, evrak, doc) {
  const sealed = !!doc.sealed;
  const locked = !!doc.locked;
  const enclosed = doc.enclosed_doc;
  const title = () => doc.subject || plainName(evrak.name);

  const card = document.createElement("div");
  card.className = `envelope-card ${sealed ? "is-sealed" : "is-open"}`;
  card.innerHTML = `
    <div class="envelope-top">
      <div>
        <div class="paper-kind-tag">Zarf, ${sealed ? "kapalı ve mühürlü" : "açık"}${doc.delivered ? ", teslim edildi" : ""}</div>
        <h2 class="paper-title">${escapeHtml(title())}</h2>
      </div>
      <div class="envelope-stamp">distRA POSTA</div>
    </div>
    <div class="paper-form-grid" style="margin-bottom:12px;">
      <div>
        <label class="paper-field-label" for="env-sender">Gönderen</label>
        <input id="env-sender" class="paper-field-input" value="${escapeHtml(doc.sender || "")}" ${sealed ? "disabled" : ""} />
      </div>
      <div>
        <label class="paper-field-label" for="env-recipient">Alıcı</label>
        <input id="env-recipient" class="paper-field-input" value="${escapeHtml(doc.recipient || "")}" ${sealed ? "disabled" : ""} />
      </div>
      <div>
        <label class="paper-field-label" for="env-subject">Konu</label>
        <input id="env-subject" class="paper-field-input" value="${escapeHtml(doc.subject || "")}" ${sealed ? "disabled" : ""} />
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;" id="env-actions"></div>
    <div id="env-inner-box"></div>
  `;
  container.innerHTML = "";
  container.appendChild(card);

  const actions = document.getElementById("env-actions");
  const form = paperForm(card, evrak, doc, () => ({
    sender: document.getElementById("env-sender").value,
    recipient: document.getElementById("env-recipient").value,
    subject: document.getElementById("env-subject").value
  }), title);
  if (!sealed) {
    const saveMeta = document.createElement("button");
    saveMeta.className = "paper-mini-btn";
    saveMeta.dataset.save = "";
    saveMeta.textContent = "Kaydet";
    paperSaves(saveMeta, form.store);
    actions.appendChild(saveMeta);

    const encBtn = document.createElement("button");
    encBtn.className = "paper-mini-btn add";
    encBtn.textContent = enclosed ? "Başka mektup koy" : "Mektup koy";
    encBtn.onclick = async () => {
      try {
        const { children } = await api(`/api/gui/node?node_id=${encodeURIComponent(evrak.parent_id)}`);
        const letters = children.filter(
          c => c.node_type === "evrak" && c.id !== evrak.id && c.metadata && c.metadata.doc_kind === "letter"
        );
        if (!letters.length) throw new Error("Zarfın yanında mektup yok. Önce aynı yerde bir mektup yazın.");
        evrakAsk("Zarfa mektup koy", [
          { name: "mektup", label: "Mektup", value: letters[0].id, options: letters.map(l => [l.id, plainName(l.name)]) }
        ], "Koy", async ({ mektup }) => {
          await form.keep();
          await evrakPost("/api/gui/paper/envelope/enclose", { envelope_id: evrak.id, letter_id: mektup });
          return evrak.id;
        });
      } catch (err) { paperFail(err); }
    };
    actions.appendChild(encBtn);

    if (enclosed) {
      const sealBtn = document.createElement("button");
      sealBtn.className = "paper-mini-btn";
      sealBtn.style.background = "#92400e";
      sealBtn.textContent = "Kapat ve mühürle";
      sealBtn.onclick = async () => {
        try {
          await form.keep();                             // the one who may open it is the one who stands on it now
          await api("/api/gui/paper/envelope/seal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ envelope_id: evrak.id, actor: state.actor })
          });
          load(evrak.id);
        } catch (err) { paperFail(err); }
      };
      actions.appendChild(sealBtn);
    }
  } else if (!locked) {
    const openBtn = document.createElement("button");
    openBtn.className = "paper-mini-btn add";
    openBtn.textContent = "Zarfı aç";
    openBtn.onclick = async () => {
      try {
        await api("/api/gui/paper/envelope/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ envelope_id: evrak.id, actor: state.actor })
        });
        load(evrak.id);
      } catch (err) { paperFail(err); }
    };
    actions.appendChild(openBtn);
  }

  if (!doc.delivered) {
    const delivBtn = document.createElement("button");
    delivBtn.className = "paper-mini-btn add";
    delivBtn.textContent = "Teslim et";
    delivBtn.onclick = () => form.keep().then(() => promptDeliverCorrespondence(evrak.id, doc.recipient)).catch(paperFail);
    actions.appendChild(delivBtn);
  }

  const innerBox = document.getElementById("env-inner-box");
  if (locked) {
    innerBox.innerHTML = `<div class="envelope-locked">Bu zarf mühürlü. İçindekini yalnızca alıcı (<strong>${escapeHtml(doc.recipient)}</strong>) açıp okuyabilir.</div>`;
  } else if (enclosed) {
    innerBox.innerHTML = `
      <div class="paper-sheet paper-bind-sheet" style="margin-top:8px;">
        <div class="paper-kind-tag">Zarfın içinde: ${escapeHtml(paperDocLabel(enclosed.doc_kind).toLocaleLowerCase("tr-TR"))}</div>
        <div class="paper-meta" style="margin-bottom:8px;">${escapeHtml(enclosed.date || "")}</div>
        <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(enclosed.salutation || "")}</div>
        <pre style="white-space:pre-wrap;font-family:Georgia,serif;font-size:14px;line-height:1.6;margin:0 0 12px 0;">${escapeHtml(enclosed.body || enclosed.content || "")}</pre>
        <div style="text-align:right;font-style:italic;">${escapeHtml(enclosed.signature || "")}</div>
      </div>
    `;
  } else {
    innerBox.innerHTML = `<div class="hint" style="color:#4b5563;">Zarf boş. Aynı yerdeki bir mektubu "Mektup koy" ile içine koyabilirsiniz.</div>`;
  }
}

function renderPostcardView(container, evrak, doc) {
  const writes = postcardBackSide && !doc.delivered;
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
    <button class="crumb" id="pc-flip-btn">${postcardBackSide ? "Ön yüzü çevir" : "Arka yüzü çevir"}</button>
    ${!doc.delivered ? `<button class="crumb" id="pc-deliver-btn">Teslim et</button>` : `<span class="hint" style="align-self:center;">Teslim edildi: ${escapeHtml((doc.delivered_at || "").slice(0, 10))}</span>`}
  `;
  wrap.appendChild(topBar);

  const card = document.createElement("div");
  card.className = "postcard-face";
  if (!postcardBackSide) {
    card.style.background = `linear-gradient(135deg, ${pal[0]}, ${pal[1]})`;
    card.innerHTML = `
      <div class="postcard-front-art">
        <h2 style="margin:14px 0 6px;font-size:26px;color:#fff;text-shadow:0 2px 10px rgba(0,0,0,0.45);">${escapeHtml(front.caption || front.label || "Selamlar")}</h2>
        <div style="font-size:13px;color:#f8fafc;opacity:0.92;">${escapeHtml(front.label || front.design)}</div>
      </div>
    `;
  } else {
    card.style.background = "#fdf8ec";
    card.style.color = "#1f2937";
    card.innerHTML = `
      <div class="postcard-back-grid">
        <div class="postcard-back-left">
          <label class="paper-kind-tag" for="pc-msg">Mesaj</label>
          <textarea id="pc-msg" class="paper-text-surface paper-lined" style="min-height:170px;" ${doc.delivered ? "disabled" : ""}>${escapeHtml(back.message || "")}</textarea>
        </div>
        <div class="postcard-back-right">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span class="paper-kind-tag">Adres</span>
            <span class="envelope-stamp">PUL</span>
          </div>
          <label class="paper-field-label" for="pc-sender">Gönderen</label>
          <input id="pc-sender" class="paper-field-input" value="${escapeHtml(back.sender || "")}" ${doc.delivered ? "disabled" : ""} />
          <label class="paper-field-label" for="pc-recipient" style="margin-top:6px;">Alıcı</label>
          <input id="pc-recipient" class="paper-field-input" value="${escapeHtml(back.recipient || "")}" ${doc.delivered ? "disabled" : ""} />
          <label class="paper-field-label" for="pc-address" style="margin-top:6px;">Adres (ülke, şehir, oda)</label>
          <input id="pc-address" class="paper-field-input" value="${escapeHtml(back.address || "")}" ${doc.delivered ? "disabled" : ""} />
          ${writes ? `<button class="paper-mini-btn add" id="pc-save-btn" data-save style="margin-top:10px;padding:7px 12px;">Kaydet</button>` : ""}
        </div>
      </div>
    `;
  }
  wrap.appendChild(card);

  container.innerHTML = "";
  container.appendChild(wrap);

  const form = writes && paperForm(card, evrak, doc, () => ({
    message: document.getElementById("pc-msg").value,
    sender: document.getElementById("pc-sender").value,
    recipient: document.getElementById("pc-recipient").value,
    address: document.getElementById("pc-address").value
  }));
  const first = async then => {
    try {
      if (form) await form.keep();
      then();
    } catch (err) { paperFail(err); }
  };
  document.getElementById("pc-flip-btn").onclick = () => first(() => {
    postcardBackSide = !postcardBackSide;
    renderPostcardView(container, evrak, doc);
  });
  const delivBtn = document.getElementById("pc-deliver-btn");
  if (delivBtn) delivBtn.onclick = () => first(() => promptDeliverCorrespondence(evrak.id, (doc.back || {}).recipient));
  if (form) paperSaves(document.getElementById("pc-save-btn"), form.store);
}

function renderPetitionView(container, evrak, doc) {
  const wrap = document.createElement("div");
  wrap.className = "paper-workspace";
  const sheet = document.createElement("div");
  sheet.className = "paper-sheet paper-bind-sheet";
  const title = () => doc.subject || (doc.cover && doc.cover.title) || plainName(evrak.name);
  const signedBadge = doc.signed_at
    ? `<span class="paper-official-badge signed">İmzalandı (${escapeHtml(doc.signed_by || doc.signer)}, ${escapeHtml(doc.signed_at.slice(0, 10))})</span>`
    : `<span class="paper-official-badge draft">İmzasız taslak</span>`;
  sheet.innerHTML = `
    <div class="paper-cover-header">
      <div>
        <div class="paper-kind-tag">Dilekçe</div>
        <h2 class="paper-title">${escapeHtml(title())}</h2>
        <div class="paper-meta">${signedBadge}</div>
      </div>
      <div class="paper-meta">Tarih: <input id="pet-date" class="paper-inline-input" value="${escapeHtml(doc.date || "")}" /></div>
    </div>
    <label class="paper-field-label" for="pet-recipient">Muhatap kurum ya da makam</label>
    <input id="pet-recipient" class="paper-field-input" value="${escapeHtml(doc.recipient || "")}" />
    <label class="paper-field-label" for="pet-subject" style="margin-top:8px;">Konu</label>
    <input id="pet-subject" class="paper-field-input" value="${escapeHtml(doc.subject || "")}" />
    <label class="paper-field-label" for="pet-body" style="margin-top:8px;">Metin</label>
    <textarea id="pet-body" class="paper-text-surface paper-blank">${escapeHtml(doc.request_body || "")}</textarea>
    <div style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
      <div>
        <label class="paper-field-label" for="pet-signer">İmza sahibi</label>
        <input id="pet-signer" class="paper-inline-input" value="${escapeHtml(doc.signer || state.actor)}" />
      </div>
      <div style="display:flex;gap:8px;">
        <button class="paper-mini-btn" id="pet-sign-btn" style="padding:7px 14px;">İmzala</button>
        <button class="paper-mini-btn add" id="pet-save-btn" data-save style="padding:7px 12px;">Kaydet</button>
      </div>
    </div>
  `;
  wrap.appendChild(sheet);
  container.innerHTML = "";
  container.appendChild(wrap);

  const form = paperForm(sheet, evrak, doc, () => ({
    recipient: document.getElementById("pet-recipient").value,
    date: document.getElementById("pet-date").value,
    subject: document.getElementById("pet-subject").value,
    request_body: document.getElementById("pet-body").value,
    signer: document.getElementById("pet-signer").value
  }), title);
  paperSaves(document.getElementById("pet-save-btn"), form.store);
  document.getElementById("pet-sign-btn").onclick = () => form.store({ sign: true }).then(() => load(evrak.id)).catch(paperFail);
}

function renderMinutesView(container, evrak, doc) {
  const wrap = document.createElement("div");
  wrap.className = "paper-workspace";
  const sheet = document.createElement("div");
  sheet.className = "paper-sheet paper-bind-sheet";
  const decisions = JSON.parse(JSON.stringify(doc.decisions || []));
  const title = () => doc.title || plainName(evrak.name);
  const sigsHtml = (doc.signatures || []).length
    ? (doc.signatures || []).map(s => `<span class="paper-official-badge signed">${escapeHtml(s.actor)}, ${escapeHtml((s.signed_at || "").slice(0, 10))}</span>`).join(" ")
    : `<span class="paper-official-badge draft">Henüz imza yok</span>`;

  sheet.innerHTML = `
    <div class="paper-cover-header">
      <div>
        <div class="paper-kind-tag">Toplantı tutanağı</div>
        <h2 class="paper-title">${escapeHtml(title())}</h2>
      </div>
      <div class="paper-meta">Tarih: <input id="min-date" class="paper-inline-input" value="${escapeHtml(doc.date || "")}" /></div>
    </div>
    <div class="paper-form-grid" style="margin-bottom:8px;">
      <div>
        <label class="paper-field-label" for="min-title">Başlık</label>
        <input id="min-title" class="paper-field-input" value="${escapeHtml(doc.title || "")}" />
      </div>
      <div>
        <label class="paper-field-label" for="min-location">Yer</label>
        <input id="min-location" class="paper-field-input" value="${escapeHtml(doc.location || "")}" />
      </div>
    </div>
    <label class="paper-field-label" for="min-participants">Katılımcılar (virgülle ayırın)</label>
    <input id="min-participants" class="paper-field-input" value="${escapeHtml((doc.participants || []).join(", "))}" />
    <label class="paper-field-label" for="min-agenda" style="margin-top:8px;">Gündem</label>
    <textarea id="min-agenda" class="paper-text-surface paper-lined" style="min-height:110px;">${escapeHtml(doc.agenda || "")}</textarea>
    <div style="margin-top:10px;font-weight:700;font-size:13px;color:#1e3a5f;">Kararlar</div>
    <table class="paper-table" style="margin-top:4px;">
      <thead><tr><th>Konu</th><th>Karar</th><th>Sorumlu</th><th aria-label="İşlem"></th></tr></thead>
      <tbody id="min-decisions-body"></tbody>
    </table>
    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
      <input id="min-new-topic" class="paper-inline-input" placeholder="Konu" />
      <input id="min-new-decision" class="paper-inline-input" style="width:200px;" placeholder="Karar" />
      <input id="min-new-owner" class="paper-inline-input" placeholder="Sorumlu" />
      <button class="paper-mini-btn" id="min-add-dec-btn">Karar ekle</button>
    </div>
    <div style="margin-top:12px;">
      <span class="paper-field-label">İmzalar</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">${sigsHtml}</div>
    </div>
    <div style="margin-top:12px;display:flex;justify-content:flex-end;gap:8px;">
      <button class="paper-mini-btn" id="min-sign-btn" style="padding:7px 12px;">Katılımcı olarak imzala</button>
      <button class="paper-mini-btn add" id="min-save-btn" data-save style="padding:7px 14px;">Kaydet</button>
    </div>
  `;
  wrap.appendChild(sheet);
  container.innerHTML = "";
  container.appendChild(wrap);

  const tbody = document.getElementById("min-decisions-body");
  const drawDecisions = () => {
    tbody.innerHTML = "";
    decisions.forEach((d, idx) => {
      const tr = document.createElement("tr");
      tr.dataset.entry = d.id || `yeni-${idx}`;
      tr.innerHTML = `
        <td><input class="paper-cell-input dec-topic" aria-label="Konu" value="${escapeHtml(d.topic || "")}" /></td>
        <td><input class="paper-cell-input dec-text" aria-label="Karar" value="${escapeHtml(d.decision || "")}" /></td>
        <td><input class="paper-cell-input dec-owner" aria-label="Sorumlu" value="${escapeHtml(d.owner || "")}" /></td>
        <td><button class="paper-mini-btn danger">Sil</button></td>
      `;
      tr.querySelector("button").onclick = () => { decisions.splice(idx, 1); drawDecisions(); };
      tr.querySelector(".dec-topic").oninput = e => { d.topic = e.target.value; };
      tr.querySelector(".dec-text").oninput = e => { d.decision = e.target.value; };
      tr.querySelector(".dec-owner").oninput = e => { d.owner = e.target.value; };
      tbody.appendChild(tr);
    });
  };
  drawDecisions();

  const newDecision = paperEntry(["min-new-topic", "min-new-decision", "min-new-owner"].map(id => document.getElementById(id)), tbody, (topic, decision, owner) => {
    if (!topic && !decision) return false;
    decisions.push({ topic, decision, owner });
    drawDecisions();
    return true;
  });
  document.getElementById("min-add-dec-btn").onclick = newDecision;

  const form = paperForm(sheet, evrak, doc, () => ({
    title: document.getElementById("min-title").value,
    date: document.getElementById("min-date").value,
    location: document.getElementById("min-location").value,
    participants: evrakList(document.getElementById("min-participants").value),
    agenda: document.getElementById("min-agenda").value,
    decisions: [...decisions]
  }), title);
  paperSaves(document.getElementById("min-save-btn"), async () => {
    newDecision();
    const { decisions: sent } = await form.store();
    doc.decisions.forEach(({ id }, i) => { sent[i].id = id; });
    [...tbody.children].forEach((tr, i) => { tr.dataset.entry = decisions[i].id || `yeni-${i}`; });
  });
  document.getElementById("min-sign-btn").onclick = () => {
    newDecision();
    form.store({ sign_actor: state.actor }).then(() => load(evrak.id)).catch(paperFail);
  };
}

function renderChecklistView(container, evrak, doc) {
  const wrap = document.createElement("div");
  wrap.className = "paper-workspace";
  const sheet = document.createElement("div");
  sheet.className = "paper-sheet paper-bind-sheet";
  const items = JSON.parse(JSON.stringify(doc.items || []));
  const title = () => doc.title || plainName(evrak.name);

  sheet.innerHTML = `
    <div class="paper-cover-header">
      <div>
        <div class="paper-kind-tag">Kontrol föyü</div>
        <h2 class="paper-title">${escapeHtml(title())}</h2>
      </div>
      <div class="paper-meta">Tarih: <input id="chk-date" class="paper-inline-input" value="${escapeHtml(doc.date || "")}" /></div>
    </div>
    <div class="paper-form-grid" style="margin-bottom:8px;">
      <div>
        <label class="paper-field-label" for="chk-title">Başlık</label>
        <input id="chk-title" class="paper-field-input" value="${escapeHtml(doc.title || "")}" />
      </div>
      <div>
        <label class="paper-field-label" for="chk-inspector">Denetçi</label>
        <input id="chk-inspector" class="paper-field-input" value="${escapeHtml(doc.inspector || state.actor)}" />
      </div>
    </div>
    <div class="paper-checklist-summary"></div>
    <table class="paper-table">
      <thead><tr><th>Kontrol maddesi</th><th>Sonuç</th><th>Not</th><th aria-label="İşlem"></th></tr></thead>
      <tbody id="chk-items-body"></tbody>
    </table>
    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
      <input id="chk-new-item" class="paper-inline-input" style="width:220px;" placeholder="Yeni kontrol maddesi" />
      <select id="chk-new-res" class="paper-inline-input">
        <option value="pending">Bekliyor</option>
        <option value="pass">Uygun</option>
        <option value="fail">Uygunsuz</option>
        <option value="na">Gerekmez</option>
      </select>
      <input id="chk-new-note" class="paper-inline-input" placeholder="Not" />
      <button class="paper-mini-btn" id="chk-add-btn">Madde ekle</button>
    </div>
    <div style="margin-top:12px;display:flex;justify-content:flex-end;">
      <button class="paper-mini-btn add" id="chk-save-btn" data-save style="padding:7px 14px;">Kaydet</button>
    </div>
  `;
  wrap.appendChild(sheet);
  container.innerHTML = "";
  container.appendChild(wrap);

  const tbody = document.getElementById("chk-items-body");
  const drawCounts = () => {
    sheet.querySelector(".paper-checklist-summary").innerHTML = [["pass", "Uygun"], ["fail", "Uygunsuz"], ["na", "Gerekmez"], ["pending", "Bekliyor"]].map(([result, label]) =>
      `<span class="paper-official-badge paper-badge-${result}">${label}: ${items.filter(it => (it.result || "pending") === result).length}</span>`).join("");
  };
  const drawItems = () => {
    tbody.innerHTML = "";
    items.forEach((it, idx) => {
      const tr = document.createElement("tr");
      tr.dataset.entry = it.id || `yeni-${idx}`;
      tr.innerHTML = `
        <td><input class="paper-cell-input chk-item-txt" aria-label="Kontrol maddesi" value="${escapeHtml(it.item || "")}" /></td>
        <td>
          <select class="paper-cell-input chk-item-res" aria-label="Sonuç">
            <option value="pending" ${it.result === "pending" ? "selected" : ""}>Bekliyor</option>
            <option value="pass" ${it.result === "pass" ? "selected" : ""}>Uygun</option>
            <option value="fail" ${it.result === "fail" ? "selected" : ""}>Uygunsuz</option>
            <option value="na" ${it.result === "na" ? "selected" : ""}>Gerekmez</option>
          </select>
        </td>
        <td><input class="paper-cell-input chk-item-note" aria-label="Not" value="${escapeHtml(it.note || "")}" /></td>
        <td><button class="paper-mini-btn danger">Sil</button></td>
      `;
      tr.querySelector("button").onclick = () => { items.splice(idx, 1); drawItems(); };
      tr.querySelector(".chk-item-txt").oninput = e => { it.item = e.target.value; };
      tr.querySelector(".chk-item-res").onchange = e => { it.result = e.target.value; drawCounts(); };
      tr.querySelector(".chk-item-note").oninput = e => { it.note = e.target.value; };
      tbody.appendChild(tr);
    });
    drawCounts();
  };
  drawItems();

  const newItem = paperEntry(["chk-new-item", "chk-new-res", "chk-new-note"].map(id => document.getElementById(id)), tbody, (item, result, note) => {
    if (!item) return false;
    items.push({ item, result, note });
    drawItems();
    return true;
  });
  document.getElementById("chk-add-btn").onclick = newItem;

  const form = paperForm(sheet, evrak, doc, () => ({
    title: document.getElementById("chk-title").value,
    date: document.getElementById("chk-date").value,
    inspector: document.getElementById("chk-inspector").value,
    items: [...items]
  }), title);
  paperSaves(document.getElementById("chk-save-btn"), async () => {
    newItem();
    const { items: sent } = await form.store();
    doc.items.forEach(({ id, checked_at }, i) => Object.assign(sent[i], { id, checked_at }));
    [...tbody.children].forEach((tr, i) => { tr.dataset.entry = items[i].id || `yeni-${i}`; });
  });
}
