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
  document.body.appendChild(modal);
  return modal;
}

function evrakError(modal, err) {
  const el = modal && modal.querySelector("[data-msg]");
  if (el) { el.style.color = "#f87171"; el.textContent = err.message || String(err); } else alert(err.message || err);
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
  add("Yaprak Destesi", "#a3e635", () => openLeafStack(parentId));
  add("+ Yazı Belgesi", "#93c5fd", () => openDocumentCreate(parentId));
  add("+ Çalışma Kâğıdı", "#f9a8d4", () => openWorkbookCreate(parentId));
}

// ---------------------------------------------------------------------------
// Leaf stack (#49)
// ---------------------------------------------------------------------------
async function openLeafStack(parentId) {
  const modal = evrakModal("leaf-stack-modal", "Yaprak Destesi (gevşek yapraklar)", `
    <div class="paper-form-grid">
      <div><label class="hint">Yaprak türü</label><select id="lf-ruling">${Object.entries(LEAF_RULING_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
      <div><label class="hint">Boyut</label><select id="lf-size"><option>A4</option><option>A5</option><option>A6</option></select></div>
      <div><label class="hint">Kenar boşluğu</label><select id="lf-margin"><option value="standard">Standart</option><option value="narrow">Dar</option><option value="wide">Geniş</option></select></div>
      <div><label class="hint">Başlık</label><input id="lf-title" value="Not" /></div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;">
      <button class="new-btn" id="lf-add">+ Yaprak koy</button>
      <button class="new-btn" id="lf-number">Numarala</button>
      <button class="new-btn" id="lf-shuffle">Karıştır</button>
    </div>
    <div id="lf-list" class="hint">Yükleniyor...</div>
    <hr style="border-color:#334155;margin:10px 0;">
    <strong style="font-size:13px;">Seçilenleri ciltle</strong>
    <div class="paper-form-grid" style="margin-top:6px;">
      <div><label class="hint">Defter adı</label><input id="lf-bind-title" value="Notlar" /></div>
      <div><label class="hint">Cilt</label><select id="lf-binding"><option value="bound">Ciltli (sayfa koparılamaz)</option><option value="spiral">Telli / Spiral</option></select></div>
      <div><label class="hint"><input type="checkbox" id="lf-certify" /> Tasdikli (açılış/kapanış kaydı)</label></div>
    </div>
    <button class="new-btn" id="lf-bind" style="margin-top:6px;border-color:#fbbf24;color:#fbbf24;">Ciltle</button>`);
  const listEl = modal.querySelector("#lf-list");

  async function refresh() {
    try {
      const res = await api(`/api/gui/leaf/list?parent_id=${encodeURIComponent(parentId)}`);
      const leaves = res.leaves || [];
      if (!leaves.length) { listEl.textContent = "Destede yaprak yok."; return leaves; }
      listEl.innerHTML = leaves.map((l, i) => `
        <div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid #1e293b;">
          <input type="checkbox" data-leaf="${l.id}" />
          <span style="min-width:28px;color:#94a3b8;">${l.leaf_no != null ? "#" + l.leaf_no : ""}</span>
          <span style="flex:1;">${escapeHtml(l.title || l.name)} <span class="hint">${escapeHtml(LEAF_RULING_LABELS[l.ruling] || l.ruling)} • ${escapeHtml(l.paper_size)}</span></span>
          <button class="crumb" data-up="${i}" ${i === 0 ? "disabled" : ""}>↑</button>
          <button class="crumb" data-down="${i}" ${i === leaves.length - 1 ? "disabled" : ""}>↓</button>
        </div>`).join("");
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
        parent_id: parentId, name: `yaprak-${Date.now().toString(36)}.paper`, title,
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
        leaf_ids: ids, target_parent_id: parentId, name: `${title.replace(/[^\wçğıöşüÇĞİÖŞÜ-]+/g, "-")}.paper`, title,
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

async function openDocumentCreate(parentId) {
  let templates = {};
  let klasik = {};
  try {
    const t = await api("/api/gui/document/templates");
    templates = t.templates || {};
    klasik = t.klasik || {};
  } catch (_) { /* offline */ }
  const modal = evrakModal("doc-create-modal", "Yeni Yazı Belgesi", `
    <div class="paper-form-grid">
      <div><label class="hint">Şablon</label><select id="dc-template"><option value="">Boş belge</option>${Object.entries(templates).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join("")}</select></div>
      <div><label class="hint">Başlık</label><input id="dc-title" value="Yeni belge" /></div>
      <div><label class="hint">Kâğıt</label><select id="dc-size"><option>A4</option><option>A5</option></select></div>
      <div><label class="hint">Yön</label><select id="dc-orient"><option value="portrait">Dikey</option><option value="landscape">Yatay</option></select></div>
      <div><label class="hint">Yazı yönü</label><select id="dc-yon"><option value="ltr">Soldan sağa</option><option value="rtl">Sağdan sola</option></select></div>
    </div>
    <div id="dc-info" class="hint" style="margin-top:6px;"></div>
    <div id="dc-fields" class="paper-form-grid" style="margin-top:8px;"></div>
    <p class="hint">Çok satırlı alanlarda her satır ayrı bir madde olur. Metinde **kalın**, *italik*, __altı çizili__ ve [^dipnot] kullanılabilir.</p>
    <button class="new-btn" id="dc-create">Oluştur</button>`);
  const fieldsEl = modal.querySelector("#dc-fields");
  const tplSel = modal.querySelector("#dc-template");
  const yonSel = modal.querySelector("#dc-yon");
  const renderFields = () => {
    const info = klasik[tplSel.value];
    const names = (info && info.alanlar) || DOC_TEMPLATE_FIELDS[tplSel.value] || ["metin"];
    modal.querySelector("#dc-info").innerHTML = info
      ? `${escapeHtml(info.aciklama)}<br><em>Kaynaklar:</em> ${info.kaynaklar.map(escapeHtml).join(" · ")}<br>Klasik biçim yalnızca bir görünümdür; tarihî belge kopyası değildir.`
      : "";
    fieldsEl.innerHTML = names.map(n => `<div><label class="hint">${n}</label><textarea dir="${yonSel.value}" data-field="${n}" rows="${["metin", "ilgi", "ekler", "maddeler", "taraflar", "gundem", "kararlar", "katilimcilar", "ozet", "sonuc", "kayitlar"].includes(n) ? 3 : 1}"></textarea></div>`).join("");
  };
  tplSel.onchange = renderFields;
  yonSel.onchange = () => fieldsEl.querySelectorAll("textarea").forEach(t => { t.dir = yonSel.value; });
  renderFields();
  modal.querySelector("#dc-create").onclick = async () => {
    const fields = {};
    fieldsEl.querySelectorAll("[data-field]").forEach(el => { if (el.value.trim()) fields[el.dataset.field] = el.value; });
    const title = modal.querySelector("#dc-title").value.trim() || "Belge";
    const body = {
      parent_id: parentId, name: `${title.replace(/[^\wçğıöşüÇĞİÖŞÜ-]+/g, "-")}-${Date.now().toString(36)}.paper`, title,
      page_setup: { paper_size: modal.querySelector("#dc-size").value, orientation: modal.querySelector("#dc-orient").value, yon: yonSel.value },
    };
    if (tplSel.value) { body.template = tplSel.value; body.fields = fields; }
    else body.blocks = (fields.metin || "").split(/\n+/).filter(Boolean).map(t => ({ type: "paragraph", runs: t }));
    try {
      const res = await evrakPost("/api/gui/document/create", body);
      modal.remove();
      load(res.node.id);
    } catch (e) { evrakError(modal, e); }
  };
}

function runsToHtml(runs, notes) {
  return (runs || []).map(r => {
    if (r.footnote) { notes.push(r.footnote); return `<sup>[${notes.length}]</sup>`; }
    let h = escapeHtml(r.text || "");
    if (r.bold) h = `<strong>${h}</strong>`;
    if (r.italic) h = `<em>${h}</em>`;
    if (r.underline) h = `<u>${h}</u>`;
    return h;
  }).join("");
}

function renderDocumentView(container, evrak, doc) {
  const notes = [];
  const align = a => (a && a !== "left" ? `text-align:${a === "justify" ? "justify" : a};` : "");
  const body = (doc.blocks || []).map(b => {
    if (b.type === "heading") return `<h${b.level + 1} style="${align(b.align)}">${runsToHtml(b.runs, notes)}</h${b.level + 1}>`;
    if (b.type === "paragraph") return `<p style="margin:4px 0;${align(b.align)}">${runsToHtml(b.runs, notes) || "&nbsp;"}</p>`;
    if (b.type === "list") return `<${b.ordered ? "ol" : "ul"}>${b.items.map(i => `<li>${runsToHtml(i, notes)}</li>`).join("")}</${b.ordered ? "ol" : "ul"}>`;
    if (b.type === "table" && (b.role === "muhur" || b.role === "tugra")) {
      const radius = b.role === "tugra" ? "50% 50% 8px 8px" : "50%";
      const cell = c => `<div style="min-width:130px;min-height:${b.role === "tugra" ? 70 : 48}px;${c ? `border:1px dashed #8a6a2f;border-radius:${radius};` : ""}display:flex;align-items:center;justify-content:center;font-size:11px;color:#8a6a2f;${b.role === "tugra" ? "margin:0 auto;" : ""}">${escapeHtml(c)}</div>`;
      return `<div style="display:flex;justify-content:space-between;gap:20px;margin:18px 0 6px;">${b.rows[0].map(cell).join("")}</div>`;
    }
    if (b.type === "table") return `<table style="border-collapse:collapse;width:100%;margin:6px 0;">${b.rows.map((r, ri) => `<tr>${r.map(c => `<td style="${b.borders === false ? "" : "border:1px solid #94a3b8;"}padding:3px 6px;${b.header && ri === 0 ? "font-weight:600;" : ""}${b.role === "sayi_tarih" && r.indexOf(c) === 1 ? "text-align:right;" : ""}">${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</table>`;
    if (b.type === "page_break") return `<hr style="border:none;border-top:2px dashed #94a3b8;margin:14px 0;" title="Sayfa sonu">`;
    return "";
  }).join("");
  const flow = doc.flow || {};
  const flowBits = [];
  if (flow.number) flowBits.push(`Sayı: <strong>${escapeHtml(flow.number)}</strong>`);
  (flow.approvals || []).forEach(a => flowBits.push(`${a.kind === "imza" ? "İmza" : "Paraf"}: ${escapeHtml(a.actor)}`));
  if (flow.locked) flowBits.push("<span style=\"color:#fbbf24;\">İmzalı, içerik kilitli</span>");
  if (flow.archive) flowBits.push(`Arşiv (saklama: ${escapeHtml(flow.archive.retain_until)})`);
  const setup = doc.page_setup || {};
  container.innerHTML = `
    <div class="paper-workspace">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="new-btn" data-pdf>PDF indir</button>
        <button class="new-btn" data-docx>DOCX indir</button>
        <button class="new-btn" data-number ${flow.number ? "disabled" : ""}>Sayı ver</button>
        <button class="new-btn" data-chain ${flow.chain ? "disabled" : ""}>Onay zinciri</button>
        <button class="new-btn" data-paraf ${flow.locked ? "disabled" : ""}>Paraf / İmza</button>
        <button class="new-btn" data-verify>Mührü doğrula</button>
      </div>
      <div class="hint" style="margin-bottom:6px;">${escapeHtml(setup.paper_size || "A4")} ${setup.orientation === "landscape" ? "yatay" : "dikey"}${flowBits.length ? " • " + flowBits.join(" • ") : ""}</div>
      <div class="paper-sheet${setup.gorunum === "klasik" ? " paper-klasik" : ""}" dir="${setup.yon === "rtl" ? "rtl" : "ltr"}" style="${setup.gorunum === "klasik"
        ? "background:#f3e7c9;color:#3b2a14;padding:34px 40px;max-width:820px;font-family:Georgia,'Times New Roman',serif;border:3px double #8a6a2f;outline:1px solid #b8924a;outline-offset:-12px;box-shadow:inset 0 0 40px rgba(120,80,20,.25);"
        : "background:#fff;color:#0f172a;padding:28px 34px;max-width:820px;"}">
        ${doc.header ? `<div style="text-align:center;font-size:11px;color:#64748b;margin-bottom:10px;">${escapeHtml(doc.header)}</div>` : ""}
        ${body}
        ${notes.length ? `<hr style="width:30%;margin:16px 0 6px 0;"><div style="font-size:11px;">${notes.map((n, i) => `[${i + 1}] ${escapeHtml(n)}`).join("<br>")}</div>` : ""}
        ${doc.footer ? `<div style="text-align:center;font-size:11px;color:#64748b;margin-top:12px;">${escapeHtml(doc.footer)}</div>` : ""}
      </div>
      <div class="hint" data-msg style="margin-top:6px;"></div>
    </div>`;
  const msg = t => { container.querySelector("[data-msg]").textContent = t; };
  const fail = e => { const el = container.querySelector("[data-msg]"); el.style.color = "#f87171"; el.textContent = e.message || e; };
  const id = encodeURIComponent(evrak.id);
  container.querySelector("[data-pdf]").onclick = () => evrakDownload(`/api/gui/document/export?evrak_id=${id}&format=pdf&actor=${encodeURIComponent(state.actor)}`, "belge.pdf").catch(fail);
  container.querySelector("[data-docx]").onclick = () => evrakDownload(`/api/gui/document/export?evrak_id=${id}&format=docx&actor=${encodeURIComponent(state.actor)}`, "belge.docx").catch(fail);
  container.querySelector("[data-number]").onclick = async () => {
    const unit = prompt("Birim kodu (ör. YIM):");
    if (unit) evrakPost("/api/gui/evrak-flow/number", { evrak_id: evrak.id, unit_code: unit }).then(() => load(evrak.id)).catch(fail);
  };
  container.querySelector("[data-chain]").onclick = async () => {
    const chain = prompt("Paraf ve imza sırası (virgülle; sonuncu imzalar):", state.actor);
    if (chain) evrakPost("/api/gui/evrak-flow/chain", { evrak_id: evrak.id, chain: chain.split(",").map(s => s.trim()).filter(Boolean) }).then(() => load(evrak.id)).catch(fail);
  };
  container.querySelector("[data-paraf]").onclick = async () => {
    const chain = flow.chain || [];
    const done = (flow.approvals || []).length;
    const url = chain.length && done === chain.length - 1 ? "/api/gui/evrak-flow/imza" : "/api/gui/evrak-flow/paraf";
    evrakPost(url, { evrak_id: evrak.id }).then(() => load(evrak.id)).catch(fail);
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
async function openWorkbookCreate(parentId) {
  const title = prompt("Çalışma kâğıdı başlığı:", "Hesap");
  if (!title) return;
  try {
    const res = await evrakPost("/api/gui/workbook/create", { parent_id: parentId, name: `${title.replace(/[^\wçğıöşüÇĞİÖŞÜ-]+/g, "-")}-${Date.now().toString(36)}.paper`, title });
    load(res.node.id);
  } catch (e) { alert(e.message || e); }
}

let activeWorkbookSheet = null;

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
      const st = cell && cell.style ? `${cell.style.bold ? "font-weight:700;" : ""}${cell.style.italic ? "font-style:italic;" : ""}${cell.style.align ? "text-align:" + cell.style.align + ";" : ""}` : "";
      const isNum = cell && typeof cell.value === "number";
      grid += `<td data-addr="${addr}" style="${isNum && !(cell.style && cell.style.align) ? "text-align:right;" : ""}${st}">${cell ? escapeHtml(cell.display) : ""}</td>`;
    }
    grid += "</tr>";
  }
  container.innerHTML = `
    <div class="paper-workspace">
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px;">
        ${sheets.map(s => `<button class="crumb" data-sheet="${escapeHtml(s.name)}" style="${s.name === sheet.name ? "border-color:var(--accent);color:var(--accent);" : ""}">${escapeHtml(s.name)}</button>`).join("")}
        <button class="crumb" data-add-sheet>+ Sayfa</button>
        <button class="new-btn" data-xlsx>XLSX indir</button>
      </div>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:6px;">
        <strong data-addr-label style="min-width:48px;">A1</strong>
        <input data-input style="flex:1;" placeholder="Değer ya da =TOPLA(A1:A5)" />
        <select data-format><option value="">Genel</option><option value="number">Sayı</option><option value="currency">₺ Para</option><option value="percent">Yüzde</option><option value="date">Tarih</option></select>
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
  let selected = "A1";
  const select = addr => {
    selected = addr;
    label.textContent = addr;
    const cell = (sheet.cells || {})[addr];
    input.value = cell ? String(cell.input) : "";
    fmtSel.value = cell && cell.format ? cell.format.type : "";
    container.querySelectorAll(".wb-grid td").forEach(td => { td.style.outline = td.dataset.addr === addr ? "2px solid #2563eb" : ""; });
    input.focus();
  };
  container.querySelectorAll(".wb-grid td").forEach(td => { td.onclick = () => select(td.dataset.addr); });
  const save = async () => {
    const spec = { input: input.value };
    spec.format = fmtSel.value ? { type: fmtSel.value, ...(fmtSel.value === "currency" ? { currency: "TRY" } : {}) } : null;
    try {
      await evrakPost("/api/gui/workbook/cells", { evrak_id: evrak.id, sheet: sheet.name, cells: { [selected]: spec } });
      load(evrak.id);
    } catch (e) { fail(e); }
  };
  container.querySelector("[data-save]").onclick = save;
  input.onkeydown = e => { if (e.key === "Enter") save(); };
  container.querySelectorAll("[data-sheet]").forEach(b => { b.onclick = () => { activeWorkbookSheet = b.dataset.sheet; renderWorkbookView(container, evrak, doc); }; });
  container.querySelector("[data-add-sheet]").onclick = () => {
    const name = prompt("Yeni sayfa adı:");
    if (name) evrakPost("/api/gui/workbook/sheet", { evrak_id: evrak.id, name }).then(() => { activeWorkbookSheet = name; load(evrak.id); }).catch(fail);
  };
  container.querySelector("[data-xlsx]").onclick = () => evrakDownload(`/api/gui/workbook/export?evrak_id=${encodeURIComponent(evrak.id)}&actor=${encodeURIComponent(state.actor)}`, "kagit.xlsx").catch(fail);
  select("A1");
}

// ---------------------------------------------------------------------------
// Leaf view
// ---------------------------------------------------------------------------
function renderLeafView(container, evrak, doc) {
  const cover = doc.cover || {};
  const ruling = doc.ruling || "lined";
  const bg = {
    lined: "repeating-linear-gradient(#fff, #fff 23px, #bfdbfe 24px)",
    grid: "linear-gradient(#e2e8f0 1px, transparent 1px) 0 0/18px 18px, linear-gradient(90deg, #e2e8f0 1px, #fff 1px) 0 0/18px 18px",
    dotted: "radial-gradient(#94a3b8 1px, #fff 1px) 0 0/18px 18px",
    blank: "#fff",
    ledger: "#fff",
  }[ruling];
  const body = ruling === "ledger"
    ? `<table style="width:100%;border-collapse:collapse;">${[(doc.columns || []).map(c => `<th style="border:1px solid #94a3b8;">${escapeHtml(c.label)}</th>`).join("")].map(h => `<tr>${h}</tr>`).join("")}${(doc.rows || []).map(r => `<tr>${(doc.columns || []).map(c => `<td style="border:1px solid #cbd5e1;">${escapeHtml((r.cells || {})[c.key] ?? "")}</td>`).join("")}</tr>`).join("")}</table>`
    : `<div style="white-space:pre-wrap;line-height:24px;">${escapeHtml(doc.content || "")}</div>`;
  container.innerHTML = `
    <div class="paper-workspace">
      <div class="hint" style="margin-bottom:6px;">Gevşek yaprak • ${escapeHtml(LEAF_RULING_LABELS[ruling] || ruling)} • ${escapeHtml(cover.paper_size || "A4")} • kenar ${doc.margin_mm || 20} mm${doc.leaf_no != null ? " • #" + doc.leaf_no : ""}</div>
      <div class="paper-sheet" style="background:${bg};color:#0f172a;min-height:420px;padding:${doc.margin_mm || 20}px;">
        <strong>${escapeHtml(cover.title || evrak.name)}</strong>
        ${body}
      </div>
    </div>`;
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
