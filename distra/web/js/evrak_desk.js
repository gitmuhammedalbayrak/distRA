// v0.10 document system on the desk: loose-leaf stack and binding (#49), written documents (#53),
// formula work sheets (#50) and document flow (#54). Classic script; uses api(), load(), state and
// escapeHtml() from desktop.js / paper.js.

const LEAF_RULING_LABELS = { lined: "Çizgili", grid: "Kareli", dotted: "Noktalı", blank: "Düz", ledger: "Sütunlu (muhasebe)" };

function evrakPost(url, body) {
  return api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actor: state.actor, ...body }) });
}

async function evrakDownload(url, fallbackName) {
  const res = await fetch(url);
  if (!res.ok) {
    let msg = "İndirme başarısız";
    try { msg = (await res.json()).error || msg; } catch (_) { /* binary */ }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") || "";
  const m = cd.match(/filename="([^"]+)"/);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function evrakModal(id, title, bodyHtml) {
  const old = document.getElementById(id);
  if (old) old.remove();
  const modal = document.createElement("div");
  modal.id = id;
  modal.className = "paper-modal-backdrop";
  modal.innerHTML = `
    <div class="paper-modal" style="max-width:760px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <strong style="color:var(--gold);font-size:15px;">${escapeHtml(title)}</strong>
        <button class="crumb" data-close>Kapat</button>
      </div>
      <div data-body>${bodyHtml}</div>
      <div class="hint" data-msg style="margin-top:8px;"></div>
    </div>`;
  modal.querySelector("[data-close]").onclick = () => modal.remove();
  modal.addEventListener("keydown", e => {            // Enter in a field does what the main button does
    const main = e.key === "Enter" && e.target.matches("input:not([type=checkbox])") && !e.target.form && modal.querySelector("[data-ok]");
    if (!main) return;
    e.preventDefault();
    main.click();
  });
  document.body.appendChild(modal);
  return modal;
}

function evrakError(modal, err) {
  const el = modal && modal.querySelector("[data-msg]");
  if (el) { el.style.color = "#f87171"; el.textContent = err.message || String(err); } else alert(err.message || err);
}

const evrakOptions = (pairs, chosen) => pairs.map(([value, text]) =>
  `<option value="${escapeHtml(value)}"${value === chosen ? " selected" : ""}>${escapeHtml(text)}</option>`).join("");

/** One field with its label. {name, label, value, type, options: [[value, text]], rows: lines of a text field, optional, hint}; {hint} alone is a line of text. */
function evrakField({ name, label, value = "", type = "text", options, rows, optional, hint }) {
  if (!name) return `<p class="hint paper-form-wide" style="margin:0;">${escapeHtml(hint)}</p>`;
  const at = `id="ask-${name}" name="${name}"${optional ? "" : " required"}`;
  const field = options ? `<select ${at}>${evrakOptions(options, value)}</select>`
    : rows ? `<textarea ${at} rows="${rows}">${escapeHtml(value)}</textarea>`
      : `<input ${at} type="${type}" value="${escapeHtml(value)}" autocomplete="off" />`;
  return `<div${rows ? ' class="paper-form-wide"' : ""}><label class="hint" for="ask-${name}">${escapeHtml(label)}</label>${field}${hint ? `<small class="hint">${escapeHtml(hint)}</small>` : ""}</div>`;
}

/**
 * A small window that asks for a few things before something is done. run(values) does it and may return the id of the
 * document to show then; if it throws, the window stays open and says why.
 */
function evrakAsk(title, fields, ok, run) {
  const modal = evrakModal("evrak-ask-modal", title, `
    <form data-form>
      <div class="paper-form-grid">${fields.map(evrakField).join("")}</div>
      <button class="new-btn" type="submit" data-ok style="margin-top:12px;">${escapeHtml(ok)}</button>
    </form>`);
  modal.querySelector(".paper-modal").style.maxWidth = fields.length > 2 ? "520px" : "400px";
  modal.querySelector("[data-form]").onsubmit = async e => {
    e.preventDefault();
    const button = modal.querySelector("[data-ok]");
    button.disabled = true;
    try {
      const id = await run(Object.fromEntries(new FormData(e.target)));
      modal.remove();
      if (id) load(id);
    } catch (err) {
      evrakError(modal, err);
      button.disabled = false;
    }
  };
  return modal;
}

/**
 * Stores what stands on a paper that is on the screen; draw(answer) shows what else it changes there. The window around it
 * is told when the paper goes and when it is stored: people go on writing in between.
 */
async function evrakStore(paper, url, body, draw) {
  const tell = what => paper.dispatchEvent(new CustomEvent(`paper:${what}`, { bubbles: true }));
  tell("sent");
  const answer = await evrakPost(url, body);
  if (draw) await draw(answer);
  tell("saved");
  return answer;
}

const evrakToday = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const evrakList = text => String(text || "").split(",").map(s => s.trim()).filter(Boolean);

/** A file name made from the title that nothing in this place has yet: the server would write over a document of the same name. */
async function evrakFreeName(parentId, title) {
  const stem = title.trim().toLocaleLowerCase("tr-TR").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "belge";
  const { children } = await api(`/api/gui/node?node_id=${encodeURIComponent(parentId)}`);
  const taken = new Set(children.map(c => c.name));
  let name = `${stem}.paper`;
  for (let n = 2; taken.has(name); n += 1) name = `${stem}-${n}.paper`;
  return name;
}

/** All desks at home as options of a list: [[id, "Ana oda · Ana masa"], ...]. My papers stay there, also during a visit. */
async function evrakDesks() {
  const { world_map: buildings } = await api("/api/gui/state?home=1");
  return (buildings || []).flatMap(b => b.floors.flatMap(f => f.rooms.flatMap(r => r.masas.map(m =>
    [m.id, [plainName(b.name), plainName(r.name), m.name === "main" ? "Ana masa" : plainName(m.name)].join(" · ")]))));
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------
function renderEvrakDeskToolbar(toolbarEl, data) {
  if (!data.current) return;
  const parentId = data.current.id;
  const add = (label, color, fn) => {
    const b = document.createElement("button");
    b.className = "new-btn";
    b.style.borderColor = color;
    b.style.color = color;
    b.textContent = label;
    b.onclick = fn;
    toolbarEl.appendChild(b);
  };
  add("Yaprak destesi", "#a3e635", () => openLeafStack(parentId));
  add("+ Yazı belgesi", "#93c5fd", () => openDocumentCreate(parentId));
  add("+ Çalışma kâğıdı", "#f9a8d4", () => openWorkbookCreate(parentId));
}

// ---------------------------------------------------------------------------
// Leaf stack (#49)
// ---------------------------------------------------------------------------
async function openLeafStack(parentId) {
  const modal = evrakModal("leaf-stack-modal", "Yaprak destesi", `
    <div class="paper-form-grid">
      <div><label class="hint" for="lf-title">Başlık</label><input id="lf-title" value="Not" /></div>
      <div><label class="hint" for="lf-ruling">Çizgi</label><select id="lf-ruling">${evrakOptions(Object.entries(LEAF_RULING_LABELS))}</select></div>
      <div><label class="hint" for="lf-size">Boyut</label><select id="lf-size"><option>A4</option><option>A5</option><option>A6</option></select></div>
      <div><label class="hint" for="lf-margin">Kenar boşluğu</label><select id="lf-margin"><option value="standard">Standart</option><option value="narrow">Dar</option><option value="wide">Geniş</option></select></div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:12px 0;">
      <button class="new-btn" id="lf-add" data-ok>Yaprak koy</button>
      <button class="crumb" id="lf-number">Numarala</button>
      <button class="crumb" id="lf-shuffle">Karıştır</button>
    </div>
    <div id="lf-list" class="hint">Yükleniyor…</div>
    <div data-bind hidden>
      <strong style="display:block;margin:14px 0 6px;font-size:13px;">Seçilenleri ciltle</strong>
      <div class="paper-form-grid">
        <div><label class="hint" for="lf-bind-title">Defterin adı</label><input id="lf-bind-title" value="Notlar" /></div>
        <div><label class="hint" for="lf-binding">Cilt</label><select id="lf-binding"><option value="bound">Ciltli (sayfa koparılamaz)</option><option value="spiral">Telli</option></select></div>
        <div><label class="hint"><input type="checkbox" id="lf-certify" /> Tasdikli (açılış ve kapanış kaydı)</label></div>
      </div>
      <button class="crumb" id="lf-bind" style="margin-top:8px;">Ciltle</button>
    </div>`);
  const listEl = modal.querySelector("#lf-list");

  async function refresh() {
    try {
      const res = await api(`/api/gui/leaf/list?parent_id=${encodeURIComponent(parentId)}`);
      const leaves = res.leaves || [];
      modal.querySelector("[data-bind]").hidden = !leaves.length;
      if (!leaves.length) { listEl.textContent = "Destede henüz yaprak yok."; return leaves; }
      listEl.innerHTML = leaves.map((l, i) => {
        const title = escapeHtml(l.title || l.name);
        return `
        <div style="display:flex;align-items:center;gap:8px;padding:4px 0;">
          <input type="checkbox" data-leaf="${l.id}" aria-label="${title}: seç" />
          <span style="min-width:20px;">${escapeHtml(l.leaf_no)}</span>
          <span style="flex:1;min-width:0;">${title} <span class="hint">${escapeHtml(LEAF_RULING_LABELS[l.ruling] || l.ruling)}, ${escapeHtml(l.paper_size)}</span></span>
          <button class="crumb" data-open="${l.id}">Aç</button>
          <button class="crumb" data-up="${i}" aria-label="${title}: yukarı al" ${i === 0 ? "disabled" : ""}>↑</button>
          <button class="crumb" data-down="${i}" aria-label="${title}: aşağı al" ${i === leaves.length - 1 ? "disabled" : ""}>↓</button>
        </div>`;
      }).join("");
      listEl.querySelectorAll("[data-open]").forEach(b => { b.onclick = () => { modal.remove(); load(b.dataset.open); }; });
      const ids = leaves.map(l => l.id);
      const move = async (i, j) => {
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await evrakPost("/api/gui/leaf/reorder", { parent_id: parentId, ordered_ids: ids });
        refresh();
      };
      listEl.querySelectorAll("[data-up]").forEach(b => { b.onclick = () => move(+b.dataset.up, +b.dataset.up - 1).catch(e => evrakError(modal, e)); });
      listEl.querySelectorAll("[data-down]").forEach(b => { b.onclick = () => move(+b.dataset.down, +b.dataset.down + 1).catch(e => evrakError(modal, e)); });
      return leaves;
    } catch (e) { evrakError(modal, e); return []; }
  }

  modal.querySelector("#lf-add").onclick = async () => {
    try {
      const title = modal.querySelector("#lf-title").value.trim() || "Not";
      await evrakPost("/api/gui/leaf/create", {
        parent_id: parentId, name: await evrakFreeName(parentId, title), title,
        ruling: modal.querySelector("#lf-ruling").value, paper_size: modal.querySelector("#lf-size").value,
        margin: modal.querySelector("#lf-margin").value,
      });
      refresh();
    } catch (e) { evrakError(modal, e); }
  };
  modal.querySelector("#lf-number").onclick = () => evrakPost("/api/gui/leaf/number", { parent_id: parentId }).then(refresh).catch(e => evrakError(modal, e));
  modal.querySelector("#lf-shuffle").onclick = () => evrakPost("/api/gui/leaf/shuffle", { parent_id: parentId }).then(refresh).catch(e => evrakError(modal, e));
  modal.querySelector("#lf-bind").onclick = async () => {
    const ids = [...listEl.querySelectorAll("[data-leaf]")].filter(c => c.checked).map(c => c.dataset.leaf);
    if (!ids.length) { evrakError(modal, new Error("Ciltlemek için yaprak seçin.")); return; }
    try {
      const title = modal.querySelector("#lf-bind-title").value.trim() || "Defter";
      const res = await evrakPost("/api/gui/leaf/bind", {
        leaf_ids: ids, target_parent_id: parentId, name: await evrakFreeName(parentId, title), title,
        binding: modal.querySelector("#lf-binding").value, certify: modal.querySelector("#lf-certify").checked,
      });
      modal.remove();
      load(res.node.id);
    } catch (e) { evrakError(modal, e); }
  };
  refresh();
}

// ---------------------------------------------------------------------------
// Written documents (#53)
// ---------------------------------------------------------------------------
const DOC_TEMPLATE_FIELDS = {
  resmi_yazi: ["kurum", "birim", "sayi", "tarih", "konu", "muhatap", "ilgi", "metin", "imza_ad", "imza_unvan", "ekler", "dagitim_geregi", "dagitim_bilgi"],
  rapor: ["baslik", "hazirlayan", "tarih", "ozet", "sonuc"],
  sozlesme: ["baslik", "taraflar", "konu", "maddeler", "tarih"],
  teklif: ["firma", "musteri", "tarih", "gecerlilik", "para_birimi"],
  tutanak: ["baslik", "tarih", "yer", "katilimcilar", "gundem", "kararlar"],
  ic_yazisma: ["kime", "kimden", "tarih", "konu", "metin"],
};
const DOC_FIELD_LABELS = {
  arz_eden: "Arz eden", bilgi: "Bilgi", birim: "Birim", dagitim_bilgi: "Dağıtım: bilgi", dagitim_geregi: "Dağıtım: gereği", ekler: "Ekler",
  elkab: "Hitap (elkab)", firma: "Teklifi veren", gecerlilik: "Geçerlilik süresi", gundem: "Gündem", hazirlayan: "Hazırlayan", ilgi: "İlgi",
  imza_ad: "İmzalayan", imza_unvan: "İmzalayanın unvanı", kapanis: "Kapanış", kararlar: "Kararlar", katilimcilar: "Katılımcılar", kayitlar: "Kayıtlar",
  kime: "Kime", kimden: "Kimden", konu: "Konu", kurum: "Kurum", maddeler: "Maddeler", mahal: "Yazıldığı yer", metin: "Metin", muhatap: "Muhatap",
  musteri: "Müşteri", ozet: "Özet", para_birimi: "Para birimi", sayi: "Sayı", sonuc: "Sonuç", taraflar: "Taraflar", tarih: "Tarih", yazan: "Yazan", yer: "Yer",
};
const DOC_LONG_FIELDS = ["metin", "ilgi", "ekler", "maddeler", "taraflar", "gundem", "kararlar", "katilimcilar", "ozet", "sonuc", "kayitlar"];

async function openDocumentCreate(parentId) {
  let templates = {};
  let klasik = {};
  try {
    const t = await api("/api/gui/document/templates");
    templates = t.templates || {};
    klasik = t.klasik || {};
  } catch (_) { /* offline */ }
  const modal = evrakModal("doc-create-modal", "Yeni yazı belgesi", `
    <div class="paper-form-grid">
      <div><label class="hint" for="dc-template">Şablon</label><select id="dc-template"><option value="">Boş belge</option>${evrakOptions(Object.entries(templates))}</select></div>
      <div><label class="hint" for="dc-title">Başlık</label><input id="dc-title" value="Yeni belge" /></div>
    </div>
    <div id="dc-info" class="hint" style="margin-top:6px;"></div>
    <div id="dc-fields" class="paper-form-grid" style="margin-top:10px;"></div>
    <p class="hint">Uzun alanlarda her satır ayrı bir madde ya da paragraf olur.</p>
    <details class="hint"><summary>Kâğıt ve yön</summary>
      <div class="paper-form-grid" style="margin-top:8px;">
        <div><label class="hint" for="dc-size">Kâğıt</label><select id="dc-size"><option>A4</option><option>A5</option></select></div>
        <div><label class="hint" for="dc-orient">Yön</label><select id="dc-orient"><option value="portrait">Dikey</option><option value="landscape">Yatay</option></select></div>
        <div><label class="hint" for="dc-yon">Yazı yönü</label><select id="dc-yon"><option value="ltr">Soldan sağa</option><option value="rtl">Sağdan sola</option></select></div>
      </div>
    </details>
    <button class="new-btn" id="dc-create" data-ok style="margin-top:12px;">Oluştur</button>`);
  const fieldsEl = modal.querySelector("#dc-fields");
  const tplSel = modal.querySelector("#dc-template");
  const yonSel = modal.querySelector("#dc-yon");
  const renderFields = () => {
    const info = klasik[tplSel.value];
    const names = ((info && info.alanlar) || DOC_TEMPLATE_FIELDS[tplSel.value] || ["metin"]).filter(n => n !== "baslik");    // that is the title above
    modal.querySelector("#dc-info").innerHTML = info
      ? `${escapeHtml(info.aciklama)}<br><em>Kaynaklar:</em> ${info.kaynaklar.map(escapeHtml).join(" · ")}<br>Klasik biçim yalnızca bir görünümdür; tarihî belge kopyası değildir.`
      : "";
    fieldsEl.innerHTML = names.map(n => {
      const at = `id="dc-${n}" data-field="${n}" dir="${yonSel.value}"`;
      const label = `<label class="hint" for="dc-${n}">${escapeHtml(DOC_FIELD_LABELS[n] || n)}</label>`;
      return DOC_LONG_FIELDS.includes(n) ? `<div class="paper-form-wide">${label}<textarea ${at} rows="3"></textarea></div>` : `<div>${label}<input ${at} /></div>`;
    }).join("");
  };
  tplSel.onchange = renderFields;
  yonSel.onchange = () => fieldsEl.querySelectorAll("[data-field]").forEach(t => { t.dir = yonSel.value; });
  renderFields();
  modal.querySelector("#dc-create").onclick = async () => {
    const fields = {};
    fieldsEl.querySelectorAll("[data-field]").forEach(el => { if (el.value.trim()) fields[el.dataset.field] = el.value; });
    const title = modal.querySelector("#dc-title").value.trim() || "Belge";
    fields.baslik = title;
    const body = {
      parent_id: parentId, title,
      page_setup: { paper_size: modal.querySelector("#dc-size").value, orientation: modal.querySelector("#dc-orient").value, yon: yonSel.value },
    };
    if (tplSel.value) { body.template = tplSel.value; body.fields = fields; }
    else body.blocks = (fields.metin || "").split(/\n+/).filter(Boolean).map(t => ({ type: "paragraph", runs: t }));
    try {
      body.name = await evrakFreeName(parentId, title);
      const res = await evrakPost("/api/gui/document/create", body);
      modal.remove();
      load(res.node.id);
    } catch (e) { evrakError(modal, e); }
  };
}

function runsToHtml(runs, notes) {
  return (runs || []).map(r => {
    if (r.footnote) { notes.push(r.footnote); return `<sup data-note="${escapeHtml(r.footnote)}" contenteditable="false" title="${escapeHtml(r.footnote)}">[${notes.length}]</sup>`; }
    let h = escapeHtml(r.text || "");
    if (r.bold) h = `<b>${h}</b>`;
    if (r.italic) h = `<i>${h}</i>`;
    if (r.underline) h = `<u>${h}</u>`;
    return h;
  }).join("");
}

// A paper can come from another city. Only what is known here goes into the page as anything but text.
const paperAlign = a => (["left", "center", "right", "justify"].includes(a) ? a : "");
const paperWord = w => (/^[a-z_]+$/.test(w || "") ? w : "");

/** The blocks of a document as one page. Without spaces in between: the page keeps spaces as they are typed. */
function blocksToHtml(blocks, notes) {
  const align = a => (paperAlign(a) && a !== "left" ? ` style="text-align:${paperAlign(a)}"` : "");
  return (blocks || []).map((b, i) => {
    const at = ` data-block="${i}"`;
    if (b.type === "heading") {
      const tag = `h${Math.min(Math.max(Number(b.level) || 1, 1), 5) + 1}`;
      return `<${tag}${at}${align(b.align)}>${runsToHtml(b.runs, notes)}</${tag}>`;
    }
    if (b.type === "paragraph") return `<p${at}${align(b.align)}>${runsToHtml(b.runs, notes) || "<br>"}</p>`;
    if (b.type === "list") {
      const tag = b.ordered ? "ol" : "ul";
      return `<${tag}${at}>${b.items.map(item => `<li>${runsToHtml(item, notes) || "<br>"}</li>`).join("")}</${tag}>`;
    }
    if (b.type === "page_break") return `<hr${at} title="Sayfa sonu">`;
    if (b.type !== "table") return "";
    if (b.role === "muhur" || b.role === "tugra") {
      return `<div${at} class="paper-marks paper-${b.role}" contenteditable="false">${b.rows[0].map(c => `<div>${escapeHtml(c)}</div>`).join("")}</div>`;
    }
    const cell = (c, head) => `<${head ? "th" : "td"}>${escapeHtml(c) || "<br>"}</${head ? "th" : "td"}>`;
    return `<table${at} class="${b.borders === false ? "paper-plain" : ""}${paperWord(b.role) ? ` paper-${paperWord(b.role)}` : ""}">${b.rows.map((r, ri) =>
      `<tr>${r.map(c => cell(c, b.header && ri === 0)).join("")}</tr>`).join("")}</table>`;
  }).join("");
}

/** What stands in an edited element, line by line, with the marks (bold, italic, underlined, footnotes) as the server keeps them. */
function linesFromHtml(node, marks = {}, lines = [[]]) {
  node.childNodes.forEach(n => {
    const line = lines[lines.length - 1];
    if (n.nodeType === 3) {
      // A footnote can also be typed: [^its text]
      n.data.replace(/\u00a0/g, " ").split(/\[\^([^\]]+)\]/).forEach((part, i) => {
        if (i % 2) line.push({ text: "", footnote: part.trim() });
        else if (part) line.push({ text: part, ...marks });
      });
    } else if (n.nodeType !== 1) {
      return;
    } else if (n.dataset.note) {
      line.push({ text: "", footnote: n.dataset.note });
    } else if (n.tagName === "BR") {
      lines.push([]);
    } else {
      const mark = { B: "bold", STRONG: "bold", I: "italic", EM: "italic", U: "underline" }[n.tagName];
      linesFromHtml(n, mark ? { ...marks, [mark]: true } : marks, lines);
    }
  });
  return lines;
}

/** The blocks of the edited page. `old`: the blocks from which it was drawn, for what the page does not show. */
function blocksFromHtml(page, old) {
  const blocks = [];
  const text = (n, spec) => {
    const lines = linesFromHtml(n);
    if (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();        // the browser's break that keeps an empty line open
    lines.forEach(runs => blocks.push({ ...spec, runs, align: n.style?.textAlign || "left" }));
  };
  page.childNodes.forEach(n => {
    if (n.nodeType === 3 && n.data.trim()) blocks.push({ type: "paragraph", runs: [{ text: n.data }], align: "left" });
    if (n.nodeType !== 1) return;
    const from = old[n.dataset.block];
    const level = /^H([2-4])$/.exec(n.tagName);
    if (n.tagName === "HR") blocks.push({ type: "page_break" });
    else if (from && (from.role === "muhur" || from.role === "tugra")) blocks.push(from);
    else if (n.tagName === "TABLE") {
      const rows = [...n.querySelectorAll("tr")].map(tr => [...tr.children].map(c => (c.innerText ?? c.textContent).replace(/\u00a0/g, " ").trim()));
      blocks.push({ type: "table", header: true, borders: true, ...from, rows });
    } else if (/^[OU]L$/.test(n.tagName)) blocks.push({ type: "list", ordered: n.tagName === "OL", items: [...n.children].map(li => linesFromHtml(li).flat()) });
    else if ([...n.children].some(c => /^([OU]L|TABLE|P|DIV|H[1-6]|HR)$/.test(c.tagName))) blocks.push(...blocksFromHtml(n, old));
    else text(n, level ? { type: "heading", level: +level[1] - 1 } : { type: "paragraph" });
  });
  return blocks;
}

// Where one is in a block of the page, told by the letters behind the cursor: it holds when the block is drawn anew. The numbers of footnotes do not count.
function lettersBehind(block) {
  const rest = getSelection().getRangeAt(0).cloneRange();
  rest.setEnd(block, block.childNodes.length);
  const part = rest.cloneContents();
  part.querySelectorAll("[data-note]").forEach(n => n.remove());
  return part.textContent.replace(/\[\^[^\]]+\]/g, "").length;
}

function cursorBefore(block, letters) {
  const texts = [];
  const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (!walk.currentNode.parentNode.closest("[data-note]")) texts.unshift(walk.currentNode);
  const node = letters && texts.find(t => (letters -= t.length) <= 0);
  if (node) return getSelection().collapse(node, -letters);
  getSelection().selectAllChildren(block);
  return getSelection().collapseToEnd();
}

/** Makes the page of a document writable: marks, headings, lists and tables with the tools above it. */
function editDocumentPage(page, tools) {
  document.execCommand("defaultParagraphSeparator", false, "p");
  let caret = null;                                   // where one was writing before a tool was used
  const inPage = () => { const s = getSelection(); return s.rangeCount && page.contains(s.anchorNode) ? s : null; };
  const back = () => {
    page.focus({ preventScroll: true });
    if (!caret) return;
    getSelection().removeAllRanges();
    getSelection().addRange(caret);
  };
  const around = tag => { const n = inPage()?.anchorNode; const e = n && (n.nodeType === 1 ? n : n.parentElement).closest(tag); return e && page.contains(e) ? e : null; };
  const look = () => {
    const s = inPage();
    if (!s) return;
    caret = s.getRangeAt(0).cloneRange();
    tools.querySelectorAll("[data-mark]").forEach(b => b.setAttribute("aria-pressed", String(document.queryCommandState(b.dataset.mark))));
    const now = around("h2, h3, h4, li")?.closest("h2, h3, h4, ul, ol");
    tools.querySelector("[data-shape]").value = now ? now.tagName.toLowerCase().replace("h4", "h3") : "p";
    tools.querySelector("[data-row]").disabled = !around("tr");
  };
  page.addEventListener("keyup", look);
  page.addEventListener("mouseup", look);
  page.addEventListener("focus", look);
  page.addEventListener("paste", e => {               // only the words: colours and sizes of other pages stay outside
    e.preventDefault();
    document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
  });
  const change = fn => { back(); document.execCommand("styleWithCSS", false, false); fn(); page.dispatchEvent(new Event("input", { bubbles: true })); look(); };
  tools.querySelectorAll("button").forEach(b => { b.onmousedown = e => e.preventDefault(); });    // the text keeps the focus
  tools.querySelectorAll("[data-mark]").forEach(b => { b.onclick = () => change(() => document.execCommand(b.dataset.mark)); });
  tools.querySelector("[data-shape]").onchange = e => change(() => {
    const list = around("ul, ol");
    const shape = e.target.value;
    if (shape === "ul" || shape === "ol") { if (list?.tagName.toLowerCase() !== shape) document.execCommand(shape === "ul" ? "insertUnorderedList" : "insertOrderedList"); return; }
    if (list) document.execCommand(list.tagName === "UL" ? "insertUnorderedList" : "insertOrderedList");
    document.execCommand("formatBlock", false, `<${shape}>`);
  });
  tools.querySelector("[data-table]").onclick = () => change(() => {
    let at = inPage()?.anchorNode;
    while (at && at.parentNode !== page) at = at.parentNode;
    const table = document.createElement("table");
    table.innerHTML = `<tr>${"<th><br></th>".repeat(3)}</tr>${`<tr>${"<td><br></td>".repeat(3)}</tr>`.repeat(2)}`;
    const after = document.createElement("p");
    after.innerHTML = "<br>";
    (at || page.lastChild || page.appendChild(document.createElement("p"))).after(table, after);
    getSelection().collapse(table.rows[0].cells[0], 0);
  });
  tools.querySelector("[data-row]").onclick = () => change(() => {
    const row = around("tr");
    const next = document.createElement("tr");
    next.innerHTML = "<td><br></td>".repeat(row.children.length);
    row.after(next);
    getSelection().collapse(next.children[0], 0);
  });
}

function renderDocumentView(container, evrak, doc) {
  const notes = [];
  const body = blocksToHtml(doc.blocks, notes);
  const flow = doc.flow || {};
  const flowBits = [];
  if (flow.number) flowBits.push(`Sayı: <strong>${escapeHtml(flow.number)}</strong>`);
  (flow.approvals || []).forEach(a => flowBits.push(`${a.kind === "imza" ? "İmza" : "Paraf"}: ${escapeHtml(a.actor)}`));
  if (flow.locked) flowBits.push("<span style=\"color:#fbbf24;\">İmzalı, içerik kilitli</span>");
  if (flow.archive) flowBits.push(`Arşiv (saklama: ${escapeHtml(flow.archive.retain_until)})`);
  const setup = doc.page_setup || {};
  const edits = !flow.locked && !(doc.cover || {}).certified;
  container.innerHTML = `
    <div>
      ${edits ? `<div class="paper-tools" data-tools role="toolbar" aria-label="Yazı biçimi">
        <button class="crumb" data-mark="bold" title="Kalın (Ctrl+B)" aria-label="Kalın"><b>K</b></button>
        <button class="crumb" data-mark="italic" title="İtalik (Ctrl+I)" aria-label="İtalik"><i>T</i></button>
        <button class="crumb" data-mark="underline" title="Altı çizili (Ctrl+U)" aria-label="Altı çizili"><u>A</u></button>
        <select data-shape aria-label="Paragraf"><option value="p">Metin</option><option value="h2">Başlık</option><option value="h3">Alt başlık</option><option value="ul">Maddeli liste</option><option value="ol">Numaralı liste</option></select>
        <button class="crumb" data-table>Tablo ekle</button>
        <button class="crumb" data-row disabled>Satır ekle</button>
        <button class="new-btn" data-save style="margin-left:auto;">Kaydet</button>
      </div>` : ""}
      <div class="paper-sheet paper-written${setup.gorunum === "klasik" ? " paper-klasik" : ""}" dir="${setup.yon === "rtl" ? "rtl" : "ltr"}">
        ${doc.header ? `<div class="paper-edge">${escapeHtml(doc.header)}</div>` : ""}
        <div class="paper-page"${edits ? ' contenteditable="true" role="textbox" aria-multiline="true" aria-label="Belgenin metni" spellcheck="false"' : ""}>${body}</div>
        ${notes.length ? `<div class="paper-notes">${notes.map((n, i) => `[${i + 1}] ${escapeHtml(n)}`).join("<br>")}</div>` : ""}
        ${doc.footer ? `<div class="paper-edge">${escapeHtml(doc.footer)}</div>` : ""}
      </div>
      <div class="hint" data-msg role="status" style="margin-top:6px;"></div>
      <div class="hint" style="margin:6px 0;">${escapeHtml(setup.paper_size || "A4")}, ${setup.orientation === "landscape" ? "yatay" : "dikey"}${flowBits.length ? " • " + flowBits.join(" • ") : ""}</div>
      <div class="paper-tools">
        <button class="crumb" data-pdf>PDF indir</button>
        <button class="crumb" data-docx>Word indir</button>
        <button class="crumb" data-number ${flow.number ? "disabled" : ""}>Sayı ver</button>
        <button class="crumb" data-chain ${flow.chain ? "disabled" : ""}>Onay zinciri</button>
        <button class="crumb" data-paraf ${flow.locked ? "disabled" : ""}>Paraf ya da imza</button>
        <button class="crumb" data-verify>Mührü doğrula</button>
      </div>
    </div>`;
  const msg = (t, bad = false) => {
    const line = container.querySelector("[data-msg]");
    line.style.color = bad ? "#f87171" : "";
    line.textContent = t;
  };
  const fail = e => msg(e.message || String(e), true);
  const id = encodeURIComponent(evrak.id);
  const page = container.querySelector(".paper-page");
  let typed = 0;                                      // changes of the page, and how many of them are stored
  let kept = 0;
  const store = async () => {
    const now = typed;
    msg("Kaydediliyor…");
    await evrakStore(container, "/api/gui/document/update", { evrak_id: evrak.id, blocks: blocksFromHtml(page, doc.blocks || []) }, ({ paper }) => {
      kept = now;
      if (typed !== now) return;
      const after = [];
      blocksToHtml(paper.blocks, after);
      if (after.join("\n") === notes.join("\n")) return;
      const at = [...page.children].findIndex(block => block.contains(getSelection().anchorNode));
      const letters = at < 0 ? 0 : lettersBehind(page.children[at]);
      renderDocumentView(container, evrak, paper);    // a footnote was typed or deleted: the others get new numbers
      const block = container.querySelector(".paper-page").children[at];
      if (block) cursorBefore(block, letters);
    });
    msg(typed === kept ? "Kaydedildi" : "Kaydedilmedi");
  };
  /** What was typed belongs to the document that is signed, numbered or downloaded. */
  const keep = async () => { if (typed !== kept) await store(); };
  if (edits) {
    editDocumentPage(page, container.querySelector("[data-tools]"));
    page.addEventListener("input", () => { typed += 1; msg("Kaydedilmedi"); });
    container.querySelector("[data-save]").onclick = () => store().catch(fail);
  }
  const download = format => keep().then(() => evrakDownload(`/api/gui/document/export?evrak_id=${id}&format=${format}&actor=${encodeURIComponent(state.actor)}`, `belge.${format}`)).catch(fail);
  container.querySelector("[data-pdf]").onclick = () => download("pdf");
  container.querySelector("[data-docx]").onclick = () => download("docx");
  container.querySelector("[data-number]").onclick = () => evrakAsk("Sayı ver", [{ name: "birim", label: "Birim kodu", hint: "Örneğin YIM" }], "Sayı ver", async v => {
    await keep();
    await evrakPost("/api/gui/evrak-flow/number", { evrak_id: evrak.id, unit_code: v.birim.trim() });
    return evrak.id;
  });
  container.querySelector("[data-chain]").onclick = () => evrakAsk("Onay zinciri", [
    { name: "zincir", label: "Kişiler, sırayla", value: state.actor, hint: "Virgülle ayırın. Sonuncusu imzalar, öncekiler paraf atar." },
  ], "Belirle", async v => {
    await keep();
    await evrakPost("/api/gui/evrak-flow/chain", { evrak_id: evrak.id, chain: evrakList(v.zincir) });
    return evrak.id;
  });
  container.querySelector("[data-paraf]").onclick = async () => {
    const chain = flow.chain || [];
    const done = (flow.approvals || []).length;
    const url = chain.length && done === chain.length - 1 ? "/api/gui/evrak-flow/imza" : "/api/gui/evrak-flow/paraf";
    keep().then(() => evrakPost(url, { evrak_id: evrak.id })).then(() => load(evrak.id)).catch(fail);
  };
  container.querySelector("[data-verify]").onclick = async () => {
    try {
      const r = await api(`/api/gui/evrak-flow/verify?evrak_id=${id}`);
      msg(r.valid ? `Mühür geçerli: ${r.signer} (${r.signed_at}). ${r.notice}` : (r.reason || "Mühür yok."));
    } catch (e) { fail(e); }
  };
}

// ---------------------------------------------------------------------------
// Work sheets (#50)
// ---------------------------------------------------------------------------
function openWorkbookCreate(parentId) {
  evrakAsk("Yeni çalışma kâğıdı", [{ name: "title", label: "Başlık", value: "Hesap" }], "Oluştur", async ({ title }) => {
    const res = await evrakPost("/api/gui/workbook/create", { parent_id: parentId, name: await evrakFreeName(parentId, title), title });
    return res.node.id;
  });
}

let activeWorkbookSheet = null;
let activeWorkbookCell = "A1";

function colName(i) { let s = ""; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; }

function renderWorkbookView(container, evrak, doc) {
  const sheets = doc.sheets || [];
  if (!sheets.some(s => s.name === activeWorkbookSheet)) activeWorkbookSheet = sheets.length ? sheets[0].name : null;
  const sheet = sheets.find(s => s.name === activeWorkbookSheet) || { name: "", cells: {} };
  let maxR = 20, maxC = 8;
  Object.keys(sheet.cells || {}).forEach(a => {
    const m = a.match(/^([A-Z]+)(\d+)$/);
    if (!m) return;
    let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
    maxR = Math.max(maxR, +m[2] + 2); maxC = Math.max(maxC, c + 1);
  });
  maxR = Math.min(maxR, 200); maxC = Math.min(maxC, 40);
  let grid = `<tr><th></th>${Array.from({ length: maxC }, (_, i) => `<th>${colName(i + 1)}</th>`).join("")}</tr>`;
  for (let r = 1; r <= maxR; r++) {
    grid += `<tr><th>${r}</th>`;
    for (let c = 1; c <= maxC; c++) {
      const addr = colName(c) + r;
      const cell = (sheet.cells || {})[addr];
      const st = cell && cell.style ? `${cell.style.bold ? "font-weight:700;" : ""}${cell.style.italic ? "font-style:italic;" : ""}${paperAlign(cell.style.align) ? `text-align:${paperAlign(cell.style.align)};` : ""}` : "";
      const isNum = cell && typeof cell.value === "number";
      grid += `<td data-addr="${addr}" style="${isNum && !(cell.style && cell.style.align) ? "text-align:right;" : ""}${st}">${cell ? escapeHtml(cell.display) : ""}</td>`;
    }
    grid += "</tr>";
  }
  container.innerHTML = `
    <div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
        ${sheets.map(s => `<button class="crumb" data-sheet="${escapeHtml(s.name)}" style="${s.name === sheet.name ? "border-color:var(--accent);color:var(--accent);" : ""}">${escapeHtml(s.name)}</button>`).join("")}
        <button class="crumb" data-add-sheet>Sayfa ekle</button>
        <button class="crumb" data-xlsx style="margin-left:auto;">Excel indir</button>
      </div>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px;">
        <strong data-addr-label style="min-width:34px;">A1</strong>
        <input data-input style="flex:1;" placeholder="Değer ya da =TOPLA(A1:A5)" aria-label="Hücrenin içeriği" autocomplete="off" />
        <select data-format aria-label="Sayı biçimi"><option value="">Genel</option><option value="number">Sayı</option><option value="currency">₺ Para</option><option value="percent">Yüzde</option><option value="date">Tarih</option></select>
        <button class="new-btn" data-save>Kaydet</button>
      </div>
      <div style="overflow:auto;max-height:60vh;background:#fff;">
        <table class="wb-grid" style="border-collapse:collapse;font-size:12px;color:#0f172a;">${grid}</table>
      </div>
      <div class="hint" data-msg style="margin-top:6px;"></div>
    </div>`;
  container.querySelectorAll(".wb-grid th").forEach(th => { th.style.cssText = "background:#e2e8f0;border:1px solid #cbd5e1;padding:2px 6px;"; });
  container.querySelectorAll(".wb-grid td").forEach(td => { td.style.cssText += "border:1px solid #e2e8f0;padding:2px 6px;min-width:72px;height:18px;cursor:cell;"; });
  const input = container.querySelector("[data-input]");
  const fmtSel = container.querySelector("[data-format]");
  const label = container.querySelector("[data-addr-label]");
  const fail = e => { const el = container.querySelector("[data-msg]"); el.style.color = "#f87171"; el.textContent = e.message || e; };
  const cells = [...container.querySelectorAll(".wb-grid td")];
  let selected = "A1";
  const select = addr => {
    selected = activeWorkbookCell = addr;
    label.textContent = addr;
    const cell = (sheet.cells || {})[addr];
    input.value = input.defaultValue = cell ? String(cell.input) : "";        // where these differ, one has typed something
    fmtSel.value = cell && cell.format ? cell.format.type : "";
    cells.forEach(td => { td.style.outline = td.dataset.addr === addr ? "2px solid #2563eb" : ""; });
    cells.find(td => td.dataset.addr === addr)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    input.focus({ preventScroll: true });
  };
  /** The cell one row further down (1) or up (-1). */
  const beside = step => { const [, col, row] = /^([A-Z]+)(\d+)$/.exec(selected); return col + Math.min(maxR, Math.max(1, +row + step)); };
  cells.forEach(td => { td.onclick = () => select(td.dataset.addr); });
  /** Stores the cell and goes to the next one at once: what is typed there before the answer comes stays there. */
  const save = async (next = selected) => {
    const addr = selected;
    const spec = { input: input.value };
    spec.format = fmtSel.value ? { type: fmtSel.value, ...(fmtSel.value === "currency" ? { currency: "TRY" } : {}) } : null;
    if (next === addr) input.defaultValue = input.value;
    else select(next);
    try {
      await evrakStore(container, "/api/gui/workbook/cells", { evrak_id: evrak.id, sheet: sheet.name, cells: { [addr]: spec } }, ({ paper }) => {
        const { value, defaultValue, selectionStart: caret } = container.querySelector("[data-input]");      // an earlier answer may have drawn it anew
        const { scrollTop, scrollLeft } = container.querySelector(".wb-grid").parentElement;
        renderWorkbookView(container, evrak, paper);
        Object.assign(container.querySelector(".wb-grid").parentElement, { scrollTop, scrollLeft });
        if (value === defaultValue) return;
        const field = container.querySelector("[data-input]");
        field.value = value;
        field.setSelectionRange(caret, caret);
      });
    } catch (e) {
      const free = input.isConnected && input.value === input.defaultValue;    // nothing was typed in the next cell yet
      if (free) {
        select(addr);
        input.value = spec.input;
        fmtSel.value = spec.format ? spec.format.type : "";
      }
      fail(free ? e : `${addr}: ${e.message || e}`);
    }
  };
  container.querySelector("[data-save]").onclick = () => save();
  input.onkeydown = e => {
    const step = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const kept = (sheet.cells || {})[selected];
    if (e.key === "Enter" || input.value !== (kept ? String(kept.input) : "")) save(beside(step)); else select(beside(step));
  };
  container.querySelectorAll("[data-sheet]").forEach(b => { b.onclick = () => { activeWorkbookSheet = b.dataset.sheet; activeWorkbookCell = "A1"; renderWorkbookView(container, evrak, doc); }; });
  container.querySelector("[data-add-sheet]").onclick = () => evrakAsk("Yeni sayfa", [{ name: "name", label: "Sayfanın adı", value: `Sayfa${sheets.length + 1}` }], "Ekle", async ({ name }) => {
    await evrakPost("/api/gui/workbook/sheet", { evrak_id: evrak.id, name });
    activeWorkbookSheet = name;
    activeWorkbookCell = "A1";
    return evrak.id;
  });
  container.querySelector("[data-xlsx]").onclick = () => evrakDownload(`/api/gui/workbook/export?evrak_id=${encodeURIComponent(evrak.id)}&actor=${encodeURIComponent(state.actor)}`, "kagit.xlsx").catch(fail);
  select(cells.some(td => td.dataset.addr === activeWorkbookCell) ? activeWorkbookCell : "A1");
}

// ---------------------------------------------------------------------------
// Leaf view
// ---------------------------------------------------------------------------
/** A number as it is written here ("1.250,50") in the form the server reads. */
const evrakNumber = text => { const s = String(text).trim().replace(/\s/g, ""); return s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s; };

function renderLeafView(container, evrak, doc) {
  const cover = doc.cover || {};
  const ruling = doc.ruling || "lined";
  const cols = doc.columns || [];
  const row = (cells = {}, entry = "yeni") => `<tr data-entry="${entry}">${cols.map(c => `<td><input class="paper-cell-input" data-key="${escapeHtml(c.key)}" aria-label="${escapeHtml(c.label)}" ${
    c.type === "number" ? 'inputmode="decimal" style="text-align:right;"' : c.type === "date" ? 'type="date"' : ""} value="${escapeHtml(cells[c.key] ?? "")}" /></td>`).join("")}</tr>`;
  const ledger = ruling === "ledger";
  container.innerHTML = `
    <div>
      <div class="hint" style="margin-bottom:6px;">Gevşek yaprak, ${escapeHtml((LEAF_RULING_LABELS[ruling] || ruling).toLocaleLowerCase("tr-TR"))}, ${escapeHtml(cover.paper_size || "A4")}${doc.leaf_no != null ? `, sayfa ${escapeHtml(doc.leaf_no)}` : ""}</div>
      <div class="paper-sheet paper-leaf" style="padding:${Number(doc.margin_mm) || 20}px;">
        <input class="paper-leaf-title" data-title aria-label="Başlık" value="${escapeHtml(cover.title || plainName(evrak.name))}" />
        ${ledger
    ? `<table class="paper-table"><thead><tr>${cols.map(c => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead><tbody>${(doc.rows || []).map((r, i) => row(r.cells, i)).join("")}${row()}</tbody></table>`
    : `<textarea class="paper-leaf-text paper-${paperWord(ruling)}" data-text aria-label="Metin" spellcheck="false">${escapeHtml(doc.content || "")}</textarea>`}
      </div>
      <div class="paper-tools" style="margin-top:10px;">
        ${ledger ? '<button class="crumb" data-row>Satır ekle</button>' : ""}
        <button class="new-btn" data-save style="margin-left:auto;">Kaydet</button>
      </div>
      <div class="hint" data-msg role="status"></div>
    </div>`;
  const line = container.querySelector("[data-msg]");
  const msg = (t, bad = false) => { line.style.color = bad ? "#f87171" : ""; line.textContent = t; };
  let typed = 0;
  container.firstElementChild.oninput = () => { typed += 1; msg("Kaydedilmedi"); };
  container.querySelector("[data-save]").onclick = async () => {
    const now = typed;
    const fields = { title: container.querySelector("[data-title]").value };
    if (ledger) {
      fields.rows = [...container.querySelectorAll("tbody tr")].map(tr => Object.fromEntries([...tr.querySelectorAll("[data-key]")].map(el =>
        [el.dataset.key, el.inputMode === "decimal" ? evrakNumber(el.value) : el.value]))).filter(cells => Object.values(cells).some(Boolean));
    } else fields.content = container.querySelector("[data-text]").value;
    try {
      await evrakStore(container, "/api/gui/paper/update", { evrak_id: evrak.id, fields });
      if (typed === now) msg("Kaydedildi");
    } catch (e) { msg(e.message || String(e), true); }
  };
  if (ledger) container.querySelector("[data-row]").onclick = () => {
    container.querySelector("tbody").insertAdjacentHTML("beforeend", row());
    container.querySelector("tbody tr:last-child input").focus();
  };
}

function renderExtraPaperDocument(container, data) {
  const doc = data.paper_doc;
  if (!doc || !data.current) return false;
  if (doc.doc_kind === "document") { renderDocumentView(container, data.current, doc); return true; }
  if (doc.doc_kind === "workbook") {
    api(`/api/gui/workbook?evrak_id=${encodeURIComponent(data.current.id)}`)
      .then(r => renderWorkbookView(container, data.current, r.paper))
      .catch(e => { container.textContent = e.message || e; });
    return true;
  }
  if (doc.doc_kind === "leaf") { renderLeafView(container, data.current, doc); return true; }
  return false;
}

window.renderEvrakDeskToolbar = renderEvrakDeskToolbar;
window.renderExtraPaperDocument = renderExtraPaperDocument;
