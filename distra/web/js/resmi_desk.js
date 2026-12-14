// v0.11 official correspondence on the desk (#56-#59): write, check, number, route, sign, registers.
// Classic script; uses api(), load(), state, escapeHtml() and evrakPost/evrakModal/evrakDownload from evrak_desk.js.

const RESMI_TURLER = {
  ust_yazi: "Üst yazı", olur: "Olur", dagitimli: "Dağıtımlı yazı", talep: "Talep", tekit: "Tekit",
  tutanak: "Tutanak", dilekce: "Dilekçe", ret_iade: "Ret / iade", genelge: "Genelge", bilgi_notu: "Bilgi notu",
};
const ADIM_ETIKET = { paraf: "Paraf at", koordinasyon: "Koordinasyon parafı", imza: "İmzala", gorus: "Uygun görüş ver", olur: "OLUR ver" };

function renderResmiToolbar(toolbarEl, data) {
  if (!data.current) return;
  const add = (label, fn) => {
    const b = document.createElement("button");
    b.className = "new-btn";
    b.style.borderColor = "#fca5a5";
    b.style.color = "#fca5a5";
    b.textContent = label;
    b.onclick = fn;
    toolbarEl.appendChild(b);
  };
  add("+ Resmî Yazı", () => openResmiCreate(data.current.id));
  add("Evrak Servisi", () => openEvrakServisi(data.current.id));
}

function openResmiCreate(parentId) {
  const modal = evrakModal("resmi-create-modal", "Yeni Resmî Yazı", `
    <div class="paper-form-grid">
      <div><label class="hint">Tür</label><select id="rs-tur">${Object.entries(RESMI_TURLER).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
      <div><label class="hint">Konu (kelimelerin baş harfi büyük, sonda nokta yok)</label><input id="rs-konu" value="Toplantı Daveti" /></div>
      <div><label class="hint">Muhatap tipi</label><select id="rs-mtip"><option value="idare">İdare</option><option value="kisi">Gerçek kişi</option><option value="dagitim">Dağıtım yerleri</option><option value="makam">Makam (olur)</option><option value="yok">Yok</option></select></div>
      <div><label class="hint">Muhatap (ör. Örnek Bakanlığına / Ali YILMAZ)</label><input id="rs-muhatap" value="" /></div>
      <div><label class="hint">Muhatap düzeyi</label><select id="rs-duzey"><option value="ast">Alt makam (rica)</option><option value="es">Eş düzey (arz)</option><option value="ust">Üst makam (arz)</option><option value="karma">Karışık (arz ve rica)</option><option value="kisi">Kişi (Saygılarımla)</option></select></div>
      <div><label class="hint">Dosya planı kodu</label><input id="rs-plan" value="010.01" /></div>
      <div><label class="hint">İvedilik</label><select id="rs-ived"><option value="">Normal</option><option>ACELE</option><option>GÜNLÜDÜR</option></select></div>
      <div><label class="hint">Süre (iş günü)</label><input id="rs-sure" type="number" min="0" value="0" /></div>
    </div>
    <label class="hint">İlgi (her satır bir ilgi: "GG.AA.YYYY tarihli ve ... sayılı yazınız.")</label><textarea id="rs-ilgi" rows="2"></textarea>
    <label class="hint">Metin (her satır bir paragraf)</label><textarea id="rs-metin" rows="5"></textarea>
    <div class="paper-form-grid">
      <div><label class="hint">Ekler (satır satır)</label><textarea id="rs-ek" rows="2"></textarea></div>
      <div><label class="hint">Gereği (satır satır)</label><textarea id="rs-geregi" rows="2"></textarea></div>
      <div><label class="hint">Bilgi (satır satır)</label><textarea id="rs-bilgi" rows="2"></textarea></div>
      <div><label class="hint">Türe özel alanlar (anahtar=değer, satır satır)</label><textarea id="rs-ek-alan" rows="2" placeholder="talep_turu=bilgi"></textarea></div>
    </div>
    <button class="new-btn" id="rs-create">Oluştur ve denetle</button>`);
  const v = id => modal.querySelector(id).value;
  const lines = id => v(id).split("\n").map(s => s.trim()).filter(Boolean);
  modal.querySelector("#rs-create").onclick = async () => {
    const ilgi = lines("#rs-ilgi").map(metin => {
      const m = metin.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      return { metin, tarih: m ? `${m[3]}-${m[2]}-${m[1]}` : "" };
    });
    const ek = {};
    lines("#rs-ek-alan").forEach(l => { const i = l.indexOf("="); if (i > 0) ek[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
    const fields = {
      tur: v("#rs-tur"), konu: v("#rs-konu").trim(), dosya_plani_kodu: v("#rs-plan").trim(),
      muhatap: { tip: v("#rs-mtip"), ad: v("#rs-muhatap").trim() }, muhatap_duzeyi: v("#rs-duzey"),
      ivedilik: v("#rs-ived"), sure_gun: parseInt(v("#rs-sure"), 10) || 0, ilgi, metin: lines("#rs-metin"),
      ekler: lines("#rs-ek"), dagitim: { geregi: lines("#rs-geregi"), bilgi: lines("#rs-bilgi") }, ek_alanlar: ek,
    };
    try {
      const res = await evrakPost("/api/gui/resmi/create", { parent_id: parentId, name: `resmi-${Date.now().toString(36)}.paper`, fields });
      modal.remove();
      load(res.node.id);
    } catch (e) { evrakError(modal, e); }
  };
}

async function renderResmiView(container, evrak) {
  const id = encodeURIComponent(evrak.id);
  let info;
  try { info = await api(`/api/gui/resmi/belge?evrak_id=${id}`); } catch (e) { container.textContent = e.message || e; return; }
  const r = info.resmi;
  const findings = info.bulgular || [];
  const nxt = info.siradaki;
  container.innerHTML = `
    <div class="paper-workspace">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="new-btn" data-pdf="muhatap">PDF (muhatap nüshası)</button>
        <button class="new-btn" data-pdf="idare">PDF (idare nüshası, parafli)</button>
        <button class="new-btn" data-sayi ${r.sayi || info.kilitli ? "disabled" : ""}>E sayısı al</button>
        <button class="new-btn" data-akis ${nxt || info.kilitli ? "disabled" : ""}>İş akışı belirle</button>
        ${nxt ? `<button class="new-btn" data-adim="${nxt.tur}" style="border-color:#fbbf24;color:#fbbf24;">${ADIM_ETIKET[nxt.tur]} (${escapeHtml(nxt.kisiler.join(", "))})</button>` : ""}
        <button class="new-btn" data-verify>Mührü doğrula</button>
        ${info.kilitli ? '<button class="new-btn" data-zarf>Zarfla (fiziksel gönderim)</button>' : ""}
      </div>
      <div class="hint">${escapeHtml(RESMI_TURLER[r.tur] || r.tur)} • Sayı: <strong>${escapeHtml(r.sayi || "alınmadı")}</strong> • Tarih: ${escapeHtml(r.tarih || "imzada verilir")}${info.kilitli ? " • <span style='color:#fbbf24'>İmzalı, kilitli</span>" : ""}</div>
      <div style="margin:8px 0;">${findings.length ? findings.map(f => `<div style="color:${f.seviye === "hata" ? "#f87171" : "#fbbf24"};font-size:12px;">md. ${escapeHtml(f.md)}: ${escapeHtml(f.mesaj)}</div>`).join("") : "<div style='color:#4ade80;font-size:12px;'>Kurallara uygun.</div>"}</div>
      <div class="paper-sheet" style="background:#fff;color:#0f172a;padding:24px 30px;max-width:780px;font-family:Arial,Helvetica,sans-serif;font-size:13px;">
        <div style="text-align:center;font-weight:700;">${r.baslik.ust ? escapeHtml(r.baslik.ust) + "<br>" : ""}${escapeHtml(r.baslik.idare)}</div>
        <div style="text-align:center;">${escapeHtml(r.baslik.birim)}</div><br>
        <div style="display:flex;justify-content:space-between;"><span>Sayı&nbsp;&nbsp;: ${escapeHtml(r.sayi || "...")}</span><span>${escapeHtml(r.tarih || "")}</span></div>
        <div>Konu&nbsp;: ${escapeHtml(r.konu)}</div><br>
        <div style="text-align:center;font-weight:700;">${escapeHtml(r.muhatap.tip === "dagitim" ? "DAĞITIM YERLERİNE" : r.muhatap.tip === "kisi" ? "Sayın " + r.muhatap.ad : (r.muhatap.ad || "").toLocaleUpperCase("tr-TR"))}</div><br>
        ${(r.ilgi || []).map((g, i) => `<div>${i === 0 ? "İlgi&nbsp;&nbsp;&nbsp;: " : "&nbsp;".repeat(10)}${r.ilgi.length > 1 ? String.fromCharCode(97 + i) + ") " : ""}${escapeHtml(g.metin)}</div>`).join("")}
        ${(r.metin || []).map(p => `<p style="text-indent:1.25cm;text-align:justify;margin:0;">${escapeHtml(p)}</p>`).join("")}
        <div style="text-align:right;margin-top:24px;">${(r.imzacilar || []).map(i => `${escapeHtml(i.ad)} ${escapeHtml(i.soyad)}<br>${i.yetki ? escapeHtml(i.makam + " " + i.yetki) + "<br>" : ""}${escapeHtml(i.unvan)}`).join("<br><br>")}</div>
      </div>
      <details style="margin-top:8px;"><summary class="hint">İşlem günlüğü (${info.gunluk.length})</summary>
        ${info.gunluk.map(g => `<div class="hint">${escapeHtml(g.at.slice(0, 19).replace("T", " "))} • ${escapeHtml(g.action)} • ${escapeHtml(g.actor)} ${escapeHtml(g.detail)}</div>`).join("")}
      </details>
      <div class="hint" data-msg style="margin-top:6px;"></div>
    </div>`;
  const fail = e => { const el = container.querySelector("[data-msg]"); el.style.color = "#f87171"; el.textContent = e.message || e; };
  container.querySelectorAll("[data-pdf]").forEach(b => {
    b.onclick = () => evrakDownload(`/api/gui/resmi/pdf?evrak_id=${id}&nusha=${b.dataset.pdf}&actor=${encodeURIComponent(state.actor)}`, "resmi-yazi.pdf").catch(fail);
  });
  const sayi = container.querySelector("[data-sayi]");
  if (sayi) sayi.onclick = () => evrakPost("/api/gui/resmi/sayi", { evrak_id: evrak.id }).then(() => load(evrak.id)).catch(fail);
  const akisBtn = container.querySelector("[data-akis]");
  if (akisBtn) akisBtn.onclick = () => {
    const paraf = prompt("Paraf zinciri (astdan üste, virgülle):", state.actor) || "";
    const koord = prompt("Koordinasyon (virgülle, boş olabilir):", "") || "";
    const imzaci = prompt(r.tur === "olur" ? "Teklif eden (imzalayan):" : "İmzacı:", "");
    if (!imzaci) return;
    const body = { evrak_id: evrak.id, imzaci, parafcilar: paraf.split(",").map(s => s.trim()).filter(Boolean), koordinasyon: koord.split(",").map(s => s.trim()).filter(Boolean) };
    if (r.tur === "olur") {
      body.gorus = (prompt("Ara makamlar (uygun görüş, virgülle):", "") || "").split(",").map(s => s.trim()).filter(Boolean);
      body.olur_makami = prompt("Olur verecek makam:", "");
    }
    evrakPost("/api/gui/resmi/akis", body).then(() => load(evrak.id)).catch(fail);
  };
  const adim = container.querySelector("[data-adim]");
  if (adim) adim.onclick = () => evrakPost("/api/gui/resmi/adim", { evrak_id: evrak.id, adim: adim.dataset.adim }).then(() => load(evrak.id)).catch(fail);
  const zarfBtn = container.querySelector("[data-zarf]");
  if (zarfBtn) zarfBtn.onclick = async () => {
    const parent = (await api(`/api/gui/state?node_id=${evrak.id}`)).current.parent_id;
    const ozel = confirm("KİŞİYE ÖZEL zarf mı?");
    const muhatapActor = ozel ? prompt("Zarfı açabilecek kişi (muhatap):", "") : null;
    evrakPost("/api/gui/resmi/zarf", { evrak_id: evrak.id, parent_id: parent, name: `zarf-${Date.now().toString(36)}.paper`, kisiye_ozel: ozel, muhatap_actor: muhatapActor })
      .then(res => load(res.node.id)).catch(fail);
  };
  container.querySelector("[data-verify]").onclick = async () => {
    try {
      const v = await api(`/api/gui/resmi/dogrula?evrak_id=${id}`);
      const el = container.querySelector("[data-msg]");
      el.style.color = v.gecerli ? "#4ade80" : "#f87171";
      el.textContent = v.gecerli ? `Mühür geçerli (${v.kod}), imzalayan: ${v.imzalayan}. ${v.not}` : v.neden;
    } catch (e) { fail(e); }
  };
}

async function openEvrakServisi(masaId) {
  const modal = evrakModal("evrak-servisi-modal", "Evrak Servisi", `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
      <button class="new-btn" id="es-kur">Kayıt defterlerini bu masaya koy</button>
      <button class="new-btn" id="es-muhur">Günlüğü mühürle</button>
      <button class="new-btn" id="es-gunluk">Günlük zincirini denetle</button>
      <button class="new-btn" id="es-kod">Kodla doğrula</button>
      <button class="new-btn" id="es-plan">Dosya planı (CSV)</button>
      <button class="new-btn" id="es-ayikla">Ayıklama listesi</button>
    </div>
    <div class="hint" id="es-sonuc" style="margin-bottom:6px;"></div>
    <strong style="font-size:13px;">Gelen evrak kaydı</strong>
    <div class="paper-form-grid">
      <div><label class="hint">Gönderen</label><input id="es-gonderen" /></div>
      <div><label class="hint">Konu</label><input id="es-konu" /></div>
      <div><label class="hint">Belge sayısı</label><input id="es-sayi" /></div>
      <div><label class="hint">Belge tarihi</label><input id="es-tarih" placeholder="GG.AA.YYYY" /></div>
      <div><label class="hint">İvedilik</label><select id="es-ived"><option value="">Normal</option><option>ACELE</option><option>GÜNLÜDÜR</option></select></div>
      <div><label class="hint">Süre (iş günü)</label><input id="es-sure" type="number" value="0" /></div>
      <div><label class="hint">Talep türü</label><select id="es-talep"><option value="">Yok</option><option value="belge">Belge (5 iş günü)</option><option value="bilgi">Bilgi / görüş (15 iş günü)</option></select></div>
      <div><label class="hint"><input type="checkbox" id="es-ozel" /> Kişiye özel (zarf açılmaz)</label></div>
    </div>
    <button class="new-btn" id="es-kaydet">Kaydet</button>
    <hr style="border-color:#334155;margin:10px 0;">
    <strong style="font-size:13px;">Süre takibi</strong><div id="es-sure-list" class="hint">Yükleniyor...</div>
    <strong style="font-size:13px;">Gelen defteri</strong><div id="es-gelen" class="hint"></div>
    <strong style="font-size:13px;">Giden defteri</strong><div id="es-giden" class="hint"></div>`);
  const v = id => modal.querySelector(id).value;
  async function refresh() {
    try {
      const [sure, gelen, giden] = await Promise.all([api("/api/gui/resmi/sure"), api("/api/gui/resmi/defter?yon=gelen"), api("/api/gui/resmi/defter?yon=giden")]);
      modal.querySelector("#es-sure-list").innerHTML = sure.uyarilar.length ? sure.uyarilar.map(w => `<div style="color:${w.durum === "gecikti" ? "#f87171" : "#fbbf24"};">#${w.kayit_no} ${escapeHtml(w.konu)} • son: ${escapeHtml(w.son_tarih)} • ${escapeHtml(w.oneri || "")}</div>`).join("") : "Süresi geçen ya da yaklaşan yok.";
      const row = k => `<div>#${k.kayit_no} • ${escapeHtml(k.sayi || k.belge_sayisi || "")} • ${escapeHtml(k.karsi_taraf)} • ${escapeHtml(k.konu)}${k.yon === "gelen" ? ` <button class="crumb" data-havale="${k.id}">Havale</button>` : ""}</div>`;
      modal.querySelector("#es-gelen").innerHTML = gelen.kayitlar.map(row).join("") || "Kayıt yok.";
      modal.querySelector("#es-giden").innerHTML = giden.kayitlar.map(row).join("") || "Kayıt yok.";
      modal.querySelectorAll("[data-havale]").forEach(b => {
        b.onclick = async () => {
          const hedef = prompt("Havale edilecek kişi:");
          if (!hedef) return;
          const amac = confirm("Gereği için mi? (İptal: bilgi için)") ? "geregi" : "bilgi";
          evrakPost("/api/gui/resmi/havale", { kayit_id: +b.dataset.havale, hedef, amac }).then(refresh).catch(e => evrakError(modal, e));
        };
      });
    } catch (e) { evrakError(modal, e); }
  }
  const show = (html, ok = true) => { const el = modal.querySelector("#es-sonuc"); el.style.color = ok ? "#4ade80" : "#f87171"; el.innerHTML = html; };
  modal.querySelector("#es-muhur").onclick = () => evrakPost("/api/gui/resmi/gunluk-muhurle", {}).then(r => show(`${escapeHtml(r.gun)} mühürlendi: ${r.satir_sayisi} kayıt.`)).catch(e => evrakError(modal, e));
  modal.querySelector("#es-gunluk").onclick = () => api("/api/gui/resmi/gunluk").then(r => show(r.gecerli ? `Günlük zinciri sağlam (${r.muhur_sayisi} mühür).` : r.sorunlar.map(escapeHtml).join("<br>"), r.gecerli)).catch(e => evrakError(modal, e));
  modal.querySelector("#es-kod").onclick = () => {
    const kod = prompt("Doğrulama kodu (ör. 2272-D7C3):");
    if (kod) api(`/api/gui/resmi/kod?kod=${encodeURIComponent(kod)}`).then(r => show(r.gecerli ? `Geçerli: ${escapeHtml(r.ustveri.sayi)} • ${escapeHtml(r.ustveri.konu)} • ${escapeHtml(r.ustveri.tarih)}` : escapeHtml(r.neden), r.gecerli)).catch(e => evrakError(modal, e));
  };
  modal.querySelector("#es-plan").onclick = () => evrakDownload("/api/gui/resmi/dosya-plani?format=csv", "dosya-plani.csv").catch(e => evrakError(modal, e));
  modal.querySelector("#es-ayikla").onclick = () => api("/api/gui/resmi/ayiklama").then(r => show(r.liste.length ? r.liste.map(i => `${escapeHtml(i.sayi || "")} • ${escapeHtml(i.konu)} • ${escapeHtml(i.islem)}`).join("<br>") : "Saklama süresi dolan dosya yok.")).catch(e => evrakError(modal, e));
  modal.querySelector("#es-kur").onclick = () => evrakPost("/api/gui/resmi/defter-kur", { masa_id: masaId }).then(() => { modal.remove(); load(masaId); }).catch(e => evrakError(modal, e));
  modal.querySelector("#es-kaydet").onclick = () => evrakPost("/api/gui/resmi/gelen", {
    gonderen: v("#es-gonderen"), konu: v("#es-konu"), belge_sayisi: v("#es-sayi"), belge_tarihi: v("#es-tarih"),
    ivedilik: v("#es-ived"), sure_gun: parseInt(v("#es-sure"), 10) || 0, talep_turu: v("#es-talep"),
    kisiye_ozel: modal.querySelector("#es-ozel").checked,
  }).then(refresh).catch(e => evrakError(modal, e));
  refresh();
}

function renderRegisterBook(container, evrak, doc) {
  const cols = doc.columns || [];
  const labels = { kayit_no: "No", tarih: "Tarih", sayi: "Sayı", karsi_taraf: "Gönderen / Muhatap", konu: "Konu", ek: "Ek", son_tarih: "Son tarih" };
  container.innerHTML = `
    <div class="paper-workspace">
      <div class="hint" style="margin-bottom:6px;">Ciltli kayıt defteri • sayfa koparılmaz, kayıt silinmez</div>
      <div class="paper-sheet" style="background:#fdfbf3;color:#0f172a;padding:16px;">
        <strong>${escapeHtml((doc.cover || {}).title || evrak.name)}</strong>
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:8px;">
          <tr>${cols.map(c => `<th style="border:1px solid #94a3b8;padding:2px 4px;">${labels[c] || c}</th>`).join("")}</tr>
          ${(doc.rows || []).map(r => `<tr>${cols.map(c => `<td style="border:1px solid #cbd5e1;padding:2px 4px;">${escapeHtml(r[c] ?? "")}</td>`).join("")}</tr>`).join("")}
        </table>
      </div>
    </div>`;
}

const ZARF_DURUM = { kapali: "Kapalı, gönderilmeyi bekliyor", kuryede: "Kuryede (yolda)", teslim_edildi: "Teslim edildi", acildi: "Açıldı" };

function renderZarfView(container, evrak, doc) {
  const yuz = (doc.cover || {}).zarf_yuzu || { sol_ust: [], orta: [], sag_ust: [] };
  const ratio = { DL: "220/110", C5: "229/162", C4: "324/229", TORBA: "400/300" }[doc.boyut] || "220/110";
  container.innerHTML = `
    <div class="paper-workspace">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="new-btn" data-pdf>Zarf PDF</button>
        <button class="new-btn" data-kurye ${doc.durum !== "kapali" ? "disabled" : ""}>Kuryeye ver</button>
        <button class="new-btn" data-teslim ${doc.durum !== "kuryede" ? "disabled" : ""}>Teslim et (kurye)</button>
        <button class="new-btn" data-ac ${doc.durum === "kuryede" || doc.durum === "acildi" ? "disabled" : ""}>Zarfı aç</button>
      </div>
      <div class="hint">Boyut: ${escapeHtml(doc.boyut)} • Durum: ${escapeHtml(ZARF_DURUM[doc.durum] || doc.durum)}${doc.kisiye_ozel ? " • <span style='color:#f87171'>KİŞİYE ÖZEL</span>" : ""}</div>
      <div style="position:relative;background:#fdf6e3;color:#0f172a;aspect-ratio:${ratio};max-width:640px;margin-top:8px;border:1px solid #d6c9a5;box-shadow:0 2px 8px #0005;font-family:Arial,sans-serif;">
        <div style="position:absolute;left:4%;top:7%;font-size:10px;line-height:1.35;">${yuz.sol_ust.map((l, i) => i < 2 ? `<b>${escapeHtml(l)}</b>` : escapeHtml(l)).join("<br>")}</div>
        <div style="position:absolute;right:4%;top:7%;text-align:right;color:#dc2626;font-weight:700;font-size:15px;">${yuz.sag_ust.map(escapeHtml).join("<br>")}</div>
        <div style="position:absolute;left:0;right:0;top:48%;text-align:center;font-size:13px;">${yuz.orta.map((l, i) => i === 0 ? `<b>${escapeHtml(l)}</b>` : escapeHtml(l)).join("<br>")}</div>
      </div>
      <details style="margin-top:8px;"><summary class="hint">Zimmet kaydı (${(doc.zimmet || []).length})</summary>
        ${(doc.zimmet || []).map(z => `<div class="hint">${escapeHtml((z.at || "").slice(0, 19).replace("T", " "))} • ${escapeHtml(z.islem)} • ${escapeHtml(z.kimden ? z.kimden + " → " : "")}${escapeHtml(z.kimde || "")}</div>`).join("")}
      </details>
      <div class="hint" data-msg style="margin-top:6px;"></div>
    </div>`;
  const fail = e => { const el = container.querySelector("[data-msg]"); el.style.color = "#f87171"; el.textContent = e.message || e; };
  container.querySelector("[data-pdf]").onclick = () => evrakDownload(`/api/gui/resmi/zarf-pdf?zarf_id=${encodeURIComponent(evrak.id)}`, "zarf.pdf").catch(fail);
  container.querySelector("[data-kurye]").onclick = () => {
    const kurye = prompt("Kurye:", "");
    if (kurye) evrakPost("/api/gui/resmi/kurye", { zarf_id: evrak.id, kurye }).then(() => load(evrak.id)).catch(fail);
  };
  container.querySelector("[data-teslim]").onclick = () => {
    const hedef = prompt("Teslim edilecek masanın kimliği (kurye o odada olmalı):", "");
    const alan = hedef && prompt("Teslim alan kişi:", "");
    if (hedef && alan) evrakPost("/api/gui/resmi/teslim", { zarf_id: evrak.id, hedef_masa_id: hedef, teslim_alan: alan }).then(() => load(evrak.id)).catch(fail);
  };
  container.querySelector("[data-ac]").onclick = () => evrakPost("/api/gui/resmi/zarf-ac", { zarf_id: evrak.id })
    .then(res => load(res.icerik.evrak_id)).catch(fail);
}

function renderResmiPaper(container, data) {
  const doc = data.paper_doc;
  if (!doc || !data.current) return false;
  if (doc.doc_kind === "resmi_yazi") { renderResmiView(container, data.current); return true; }
  if (doc.doc_kind === "kayit_defteri") { renderRegisterBook(container, data.current, doc); return true; }
  if (doc.doc_kind === "resmi_zarf") { renderZarfView(container, data.current, doc); return true; }
  return false;
}

window.renderResmiToolbar = renderResmiToolbar;
window.renderResmiPaper = renderResmiPaper;
