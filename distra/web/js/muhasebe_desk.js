// Accounting books on the desk (#51): journal entry form, the six books as tables, export.
// Classic script; relies on api(), state, load(), escapeHtml() (desktop.js) and evrakModal/evrakPost/evrakDownload (evrak_desk.js).

const MUHASEBE_DEFTERLER = {
  yevmiye: "Yevmiye", kebir: "Büyük Defter", mizan: "Mizan", kasa: "Kasa", envanter: "Envanter", isletme: "İşletme",
};

function renderMuhasebeToolbar(toolbarEl, data) {
  if (!data.current) return;
  const b = document.createElement("button");
  b.className = "new-btn";
  b.style.borderColor = "#86efac";
  b.style.color = "#86efac";
  b.textContent = "+ Muhasebe Defteri";
  b.onclick = () => {
    const modal = evrakModal("muhasebe-create-modal", "Yeni Muhasebe Defterleri", `
      <div class="paper-form-grid">
        <div><label class="hint">İşletme unvanı</label><input id="mh-unvan" value="Örnek Ticaret Ltd. Şti." /></div>
        <div><label class="hint">Dönem</label><input id="mh-donem" value="${new Date().getFullYear()}" /></div>
        <div><label class="hint">Vergi kimlik no (isteğe bağlı)</label><input id="mh-vkn" value="" /></div>
        <div><label class="hint">Dosya adı</label><input id="mh-name" value="defterler.json" /></div>
      </div>
      <p class="hint">Yevmiye, büyük defter, mizan, kasa, envanter ve işletme defteri tek ciltte tutulur. Kayıt silinmez; düzeltme ters kayıtla yapılır.</p>
      <button class="new-btn" data-ok>Oluştur</button>`);
    modal.querySelector("[data-ok]").onclick = async () => {
      try {
        const res = await evrakPost("/api/gui/muhasebe/create", {
          parent_id: data.current.id, name: modal.querySelector("#mh-name").value,
          unvan: modal.querySelector("#mh-unvan").value, donem: modal.querySelector("#mh-donem").value,
          vkn: modal.querySelector("#mh-vkn").value,
        });
        modal.remove();
        await load(res.node.id);
      } catch (err) { alert(err.message); }
    };
  };
  toolbarEl.appendChild(b);
}

function muhasebeTable(rows) {
  if (!rows || !rows.length) return "";
  const [head, ...body] = rows;
  const num = (t) => /^-?[\d.]+,\d{2}$/.test(t);
  return `<table class="paper-table" style="width:100%;border-collapse:collapse;font-size:12px;">
    <thead><tr>${head.map(h => `<th style="text-align:left;border-bottom:2px solid #444;padding:4px 6px;">${escapeHtml(h)}</th>`).join("")}</tr></thead>
    <tbody>${body.map(r => `<tr>${r.map(c => `<td style="padding:3px 6px;border-bottom:1px solid #ddd;${num(c) ? "text-align:right;font-variant-numeric:tabular-nums;" : ""}${/Toplam|Net/.test(c) ? "font-weight:700;" : ""}">${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
  </table>`;
}

async function renderMuhasebeView(container, node, active) {
  const tab = active || "yevmiye";
  let o;
  try {
    o = await api(`/api/gui/muhasebe?evrak_id=${encodeURIComponent(node.id)}`);
  } catch (err) {
    container.innerHTML = `<div class="hint">${escapeHtml(err.message)}</div>`;
    return;
  }
  const ok = o.dogrulama.gecerli && o.mizan_dengeli;
  const accounts = Object.entries(o.hesap_plani).sort(([a], [b]) => a.localeCompare(b));
  const options = accounts.map(([k, v]) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} ${escapeHtml(v)}</option>`).join("");
  const today = new Date().toISOString().slice(0, 10);
  container.innerHTML = `
    <div class="paper-workspace" style="max-width:1100px;">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;">
        <strong>${escapeHtml(o.isletme.unvan)} · ${escapeHtml(o.isletme.donem)}</strong>
        <span class="pill" style="border-color:${ok ? "#86efac" : "#fca5a5"};color:${ok ? "#86efac" : "#fca5a5"};">
          ${ok ? "Defterler tutarlı" : "Tutarsızlık var"} · ${o.madde_sayisi} madde</span>
        <span class="hint">Kasa: ${escapeHtml(o.kasa_bakiyesi)} ₺</span>
      </div>
      ${o.dogrulama.sorunlar.length ? `<div class="hint" style="color:#fca5a5;">${o.dogrulama.sorunlar.map(escapeHtml).join("<br>")}</div>` : ""}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        ${Object.entries(MUHASEBE_DEFTERLER).map(([k, v]) => `<button class="crumb" data-tab="${k}" style="${k === tab ? "background:var(--gold);color:#111;" : ""}">${v}</button>`).join("")}
        <span style="flex:1"></span>
        ${["csv", "xlsx", "pdf"].map(f => `<button class="crumb" data-export="${f}">${f.toUpperCase()}</button>`).join("")}
      </div>
      <div style="background:#fbf8f1;color:#222;border-radius:4px;padding:12px;overflow-x:auto;">${muhasebeTable(o.defterler[tab])}</div>
      <div id="mh-form" style="margin-top:12px;"></div>
    </div>`;
  container.querySelectorAll("[data-tab]").forEach(b => { b.onclick = () => renderMuhasebeView(container, node, b.dataset.tab); });
  container.querySelectorAll("[data-export]").forEach(b => {
    b.onclick = () => evrakDownload(`/api/gui/muhasebe/export?evrak_id=${encodeURIComponent(node.id)}&defter=${tab}&format=${b.dataset.export}`,
      `${tab}.${b.dataset.export}`).catch(err => alert(err.message));
  });
  const form = container.querySelector("#mh-form");
  const refresh = () => renderMuhasebeView(container, node, tab);
  const send = async (url, body) => {
    try { await evrakPost(url, { evrak_id: node.id, ...body }); refresh(); } catch (err) { alert(err.message); }
  };
  if (tab === "yevmiye" || tab === "kebir" || tab === "mizan" || tab === "kasa") {
    const line = () => `<div class="mh-line" style="display:grid;grid-template-columns:2fr 2fr 1fr 1fr;gap:6px;margin-bottom:4px;">
      <select class="mh-hesap">${options}</select><input class="mh-acik" placeholder="Satır açıklaması" />
      <input class="mh-borc" placeholder="Borç" /><input class="mh-alacak" placeholder="Alacak" /></div>`;
    form.innerHTML = `
      <strong>Yeni yevmiye maddesi</strong>
      <div class="paper-form-grid"><div><label class="hint">Tarih</label><input id="mh-tarih" type="date" value="${today}" /></div>
        <div><label class="hint">Açıklama</label><input id="mh-aciklama" /></div></div>
      <div id="mh-lines">${line()}${line()}</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
        <button class="crumb" id="mh-add-line">+ Satır</button><span class="hint" id="mh-denge"></span>
        <span style="flex:1"></span><button class="new-btn" id="mh-save">Kaydet</button></div>
      <details style="margin-top:10px;"><summary class="hint">Düzeltme (ters kayıt) ve alt hesap</summary>
        <div class="paper-form-grid"><div><label class="hint">Madde no</label><input id="mh-ters-no" type="number" min="1" /></div>
          <div><label class="hint">Gerekçe</label><input id="mh-ters-gerekce" /></div></div>
        <button class="crumb" id="mh-ters">Ters kayıt yaz</button>
        <div class="paper-form-grid" style="margin-top:8px;"><div><label class="hint">Alt hesap kodu (ör. 120.01)</label><input id="mh-kod" /></div>
          <div><label class="hint">Hesap adı</label><input id="mh-kod-ad" /></div></div>
        <button class="crumb" id="mh-hesap-ekle">Hesap ekle</button>
      </details>`;
    const parse = (t) => { const s = String(t || "").trim().replace(/\s/g, ""); return Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0; };
    const balance = () => {
      let b = 0; let a = 0;
      form.querySelectorAll(".mh-line").forEach(l => { b += parse(l.querySelector(".mh-borc").value); a += parse(l.querySelector(".mh-alacak").value); });
      const el = form.querySelector("#mh-denge");
      el.textContent = `Borç ${b.toFixed(2)} · Alacak ${a.toFixed(2)} ${Math.abs(b - a) < 0.005 && b > 0 ? "✓ dengeli" : "✗ dengesiz"}`;
    };
    form.addEventListener("input", balance);
    form.querySelector("#mh-add-line").onclick = () => { form.querySelector("#mh-lines").insertAdjacentHTML("beforeend", line()); };
    form.querySelector("#mh-save").onclick = () => send("/api/gui/muhasebe/yevmiye", {
      tarih: form.querySelector("#mh-tarih").value, aciklama: form.querySelector("#mh-aciklama").value,
      satirlar: [...form.querySelectorAll(".mh-line")].map(l => ({
        hesap: l.querySelector(".mh-hesap").value, aciklama: l.querySelector(".mh-acik").value,
        borc: l.querySelector(".mh-borc").value || 0, alacak: l.querySelector(".mh-alacak").value || 0,
      })).filter(s => s.borc || s.alacak),
    });
    form.querySelector("#mh-ters").onclick = () => send("/api/gui/muhasebe/ters", {
      madde_no: Number(form.querySelector("#mh-ters-no").value), tarih: today, gerekce: form.querySelector("#mh-ters-gerekce").value,
    });
    form.querySelector("#mh-hesap-ekle").onclick = () => send("/api/gui/muhasebe/hesap", {
      kod: form.querySelector("#mh-kod").value, ad: form.querySelector("#mh-kod-ad").value,
    });
    balance();
  } else if (tab === "envanter") {
    form.innerHTML = `<strong>Envanter satırı</strong><div class="paper-form-grid">
      <div><label class="hint">Tarih</label><input id="mh-e-tarih" type="date" value="${today}" /></div>
      <div><label class="hint">Kalem</label><input id="mh-e-kalem" /></div>
      <div><label class="hint">Miktar</label><input id="mh-e-miktar" /></div>
      <div><label class="hint">Birim</label><input id="mh-e-birim" value="adet" /></div>
      <div><label class="hint">Birim fiyat</label><input id="mh-e-fiyat" /></div></div>
      <button class="new-btn" id="mh-e-save">Ekle</button>`;
    form.querySelector("#mh-e-save").onclick = () => send("/api/gui/muhasebe/envanter", {
      tarih: form.querySelector("#mh-e-tarih").value, kalem: form.querySelector("#mh-e-kalem").value,
      miktar: form.querySelector("#mh-e-miktar").value, birim: form.querySelector("#mh-e-birim").value,
      birim_fiyat: form.querySelector("#mh-e-fiyat").value,
    });
  } else if (tab === "isletme") {
    form.innerHTML = `<strong>İşletme defteri satırı</strong> <span class="hint">Gelir ${escapeHtml(o.isletme_ozeti.gelir)} · Gider ${escapeHtml(o.isletme_ozeti.gider)} · Net ${escapeHtml(o.isletme_ozeti.net)}</span>
      <div class="paper-form-grid">
      <div><label class="hint">Tarih</label><input id="mh-i-tarih" type="date" value="${today}" /></div>
      <div><label class="hint">Tür</label><select id="mh-i-tur"><option value="gelir">Gelir</option><option value="gider">Gider</option></select></div>
      <div><label class="hint">Açıklama</label><input id="mh-i-aciklama" /></div>
      <div><label class="hint">Belge</label><input id="mh-i-belge" /></div>
      <div><label class="hint">Tutar</label><input id="mh-i-tutar" /></div></div>
      <button class="new-btn" id="mh-i-save">Ekle</button>`;
    form.querySelector("#mh-i-save").onclick = () => send("/api/gui/muhasebe/isletme", {
      tarih: form.querySelector("#mh-i-tarih").value, tur: form.querySelector("#mh-i-tur").value,
      aciklama: form.querySelector("#mh-i-aciklama").value, belge: form.querySelector("#mh-i-belge").value,
      tutar: form.querySelector("#mh-i-tutar").value,
    });
  }
}

function renderMuhasebePaper(container, data) {
  const doc = data.paper_doc;
  if (!doc || !data.current || doc.doc_kind !== "muhasebe") return false;
  renderMuhasebeView(container, data.current);
  return true;
}

window.renderMuhasebeToolbar = renderMuhasebeToolbar;
window.renderMuhasebePaper = renderMuhasebePaper;
