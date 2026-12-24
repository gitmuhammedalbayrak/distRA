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
  add("+ Resmî yazı", () => openResmiCreate(data.current.id));
  if (data.current.node_type === "masa") add("Evrak servisi", () => openEvrakServisi(data.current.id));
}

const RESMI_MUHATAP = [["idare", "İdare"], ["kisi", "Gerçek kişi"], ["dagitim", "Dağıtım yerleri"], ["makam", "Makam (olur)"], ["yok", "Yok"]];
const RESMI_DUZEY = [["ast", "Alt makam (rica)"], ["es", "Eş düzey (arz)"], ["ust", "Üst makam (arz)"], ["karma", "Karışık (arz ve rica)"], ["kisi", "Kişi (saygılarımla)"]];
const RESMI_IVEDILIK = [["", "Normal"], ["ACELE", "Acele"], ["GÜNLÜDÜR", "Günlüdür"]];

/** The form of an official letter: for a new one in this place or, with `letter` = {id, resmi}, to change one that is not signed yet. */
function openResmiCreate(parentId, letter) {
  const r = letter ? letter.resmi : { tur: "ust_yazi", muhatap: { tip: "idare", ad: "" }, muhatap_duzeyi: "ast", dosya_plani_kodu: "010.01", dagitim: {} };
  const text = list => escapeHtml((list || []).map(x => x.metin || x).join("\n"));
  const modal = evrakModal("resmi-create-modal", letter ? "Resmî yazıyı düzenle" : "Yeni resmî yazı", `
    <div class="paper-form-grid">
      <div><label class="hint" for="rs-tur">Tür</label><select id="rs-tur" ${letter ? "disabled" : ""}>${evrakOptions(Object.entries(RESMI_TURLER), r.tur)}</select></div>
      <div><label class="hint" for="rs-konu">Konu</label><input id="rs-konu" value="${escapeHtml(r.konu)}" placeholder="Toplantı Daveti" /></div>
      <div><label class="hint" for="rs-mtip">Kime yazılıyor</label><select id="rs-mtip">${evrakOptions(RESMI_MUHATAP, r.muhatap.tip)}</select></div>
      <div><label class="hint" for="rs-muhatap">Muhatap</label><input id="rs-muhatap" value="${escapeHtml(r.muhatap.ad)}" placeholder="Örnek Bakanlığına ya da Ali YILMAZ" /></div>
      <div><label class="hint" for="rs-duzey">Muhatabın düzeyi</label><select id="rs-duzey">${evrakOptions(RESMI_DUZEY, r.muhatap_duzeyi)}</select></div>
      <div><label class="hint" for="rs-plan">Dosya planı kodu</label><input id="rs-plan" value="${escapeHtml(r.dosya_plani_kodu)}" /></div>
      <div class="paper-form-wide"><label class="hint" for="rs-metin">Metin (her satır bir paragraf)</label><textarea id="rs-metin" rows="6">${text(r.metin)}</textarea></div>
    </div>
    <details class="hint" ${(r.ilgi || []).length || (r.ekler || []).length || (r.dagitim.geregi || []).length ? "open" : ""}><summary>İlgi, ek, dağıtım ve süre</summary>
      <div class="paper-form-grid" style="margin-top:8px;">
        <div class="paper-form-wide"><label class="hint" for="rs-ilgi">İlgi (her satır bir ilgi)</label><textarea id="rs-ilgi" rows="2" placeholder="GG.AA.YYYY tarihli ve … sayılı yazınız.">${text(r.ilgi)}</textarea></div>
        <div><label class="hint" for="rs-ek">Ekler (satır satır)</label><textarea id="rs-ek" rows="2">${text(r.ekler)}</textarea></div>
        <div><label class="hint" for="rs-geregi">Gereği (satır satır)</label><textarea id="rs-geregi" rows="2">${text(r.dagitim.geregi)}</textarea></div>
        <div><label class="hint" for="rs-bilgi">Bilgi (satır satır)</label><textarea id="rs-bilgi" rows="2">${text(r.dagitim.bilgi)}</textarea></div>
        <div><label class="hint" for="rs-ek-alan">Türe özel alanlar (anahtar=değer)</label><textarea id="rs-ek-alan" rows="2" placeholder="talep_turu=bilgi">${escapeHtml(Object.entries(r.ek_alanlar || {}).map(([k, v]) => `${k}=${v}`).join("\n"))}</textarea></div>
        <div><label class="hint" for="rs-ived">İvedilik</label><select id="rs-ived">${evrakOptions(RESMI_IVEDILIK, r.ivedilik || "")}</select></div>
        <div><label class="hint" for="rs-sure">Süre (iş günü)</label><input id="rs-sure" type="number" min="0" value="${Number(r.sure_gun) || 0}" /></div>
      </div>
    </details>
    <button class="new-btn" id="rs-create" data-ok style="margin-top:12px;">${letter ? "Kaydet" : "Oluştur ve denetle"}</button>`);
  const v = id => modal.querySelector(id).value;
  const lines = id => v(id).split("\n").map(s => s.trim()).filter(Boolean);
  modal.querySelector("#rs-create").onclick = async () => {
    const ilgi = lines("#rs-ilgi").map(metin => {
      const m = metin.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      return { metin, tarih: m ? `${m[3]}-${m[2]}-${m[1]}` : "" };
    });
    const ek = {};
    lines("#rs-ek-alan").forEach(l => { const i = l.indexOf("="); if (i > 0) ek[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
    const konu = v("#rs-konu").trim();
    const fields = {
      tur: v("#rs-tur"), konu, dosya_plani_kodu: v("#rs-plan").trim(),
      muhatap: { ...r.muhatap, tip: v("#rs-mtip"), ad: v("#rs-muhatap").trim() }, muhatap_duzeyi: v("#rs-duzey"),
      ivedilik: v("#rs-ived"), sure_gun: parseInt(v("#rs-sure"), 10) || 0, ilgi, metin: lines("#rs-metin"),
      ekler: lines("#rs-ek"), dagitim: { geregi: lines("#rs-geregi"), bilgi: lines("#rs-bilgi") }, ek_alanlar: ek,
    };
    try {
      if (letter) await evrakPost("/api/gui/resmi/update", { evrak_id: letter.id, fields });
      const id = letter ? letter.id : (await evrakPost("/api/gui/resmi/create", { parent_id: parentId, name: await evrakFreeName(parentId, konu || RESMI_TURLER[fields.tur]), fields })).node.id;
      modal.remove();
      load(id);
    } catch (e) { evrakError(modal, e); }
  };
}

/** The institution at the head of every official letter and the signature of the person at this desk. Without them no letter can be signed. */
async function openKurumBilgileri(done) {
  const { ayarlar: a } = await api("/api/gui/resmi/ayarlar");
  const me = (a.kisiler || {})[state.actor] || {};
  evrakAsk("Kurum bilgileri", [
    { name: "idare", label: "Kurumun adı", value: a.idare }, { name: "birim", label: "Birim", value: a.birim, optional: true },
    { name: "ust", label: "Üst başlık", value: a.ust_baslik, optional: true }, { name: "adres", label: "Adres", value: (a.iletisim || {}).adres, optional: true },
    { name: "ad", label: "İmzadaki ad", value: me.ad }, { name: "soyad", label: "Soyad", value: me.soyad }, { name: "unvan", label: "Unvan", value: me.unvan },
  ], "Kaydet", async v => {
    const kisi = { ad: v.ad.trim(), soyad: v.soyad.trim().toLocaleUpperCase("tr-TR"), unvan: v.unvan.trim() };
    await evrakPost("/api/gui/resmi/ayarlar", { ayarlar: {
      idare: v.idare.trim().toLocaleUpperCase("tr-TR"), birim: v.birim.trim(), ust_baslik: v.ust.trim(),
      iletisim: { ...a.iletisim, adres: v.adres.trim() }, kisiler: { ...a.kisiler, [state.actor]: kisi },
    } });
    return done(kisi);
  });
}

async function renderResmiView(container, evrak) {
  const id = encodeURIComponent(evrak.id);
  let info;
  try { info = await api(`/api/gui/resmi/belge?evrak_id=${id}`); } catch (e) { container.textContent = e.message || e; return; }
  const r = info.resmi;
  const findings = info.bulgular || [];
  const found = (...codes) => findings.some(f => codes.includes(f.kod));
  const nxt = info.siradaki;
  const mine = nxt && nxt.kisiler.includes(state.actor);
  const begun = info.gunluk.some(g => /^resmi_(paraf|koordinasyon|imza|gorus|olur)$/.test(g.action));       // a change now would void the initials
  // One step after the other: head of the letter, number, signatures, envelope. The next one stands out.
  const next = info.kilitli ? "zarf" : !begun && found("baslik_idare_yok", "imza_ad", "imza_unvan") ? "kurum" : found("sayi_yok") ? "sayi" : nxt ? "adim" : "akis";
  const tool = (name, text) => `<button class="${name === next ? "new-btn" : "crumb"}" data-${name}>${text}</button>`;
  container.innerHTML = `
    <div>
      <div class="paper-tools">
        ${info.kilitli || begun ? "" : tool("edit", "Düzenle") + tool("kurum", "Kurum bilgileri")}
        ${r.sayi || info.kilitli ? "" : tool("sayi", "Sayı al")}
        ${nxt || info.kilitli ? "" : tool("akis", "İmzaya sun")}
        ${mine ? tool("adim", ADIM_ETIKET[nxt.tur]) : ""}
        ${info.kilitli ? tool("zarf", "Zarfla") : ""}
        <button class="crumb" data-pdf="muhatap">PDF</button>
        <button class="crumb" data-pdf="idare">PDF (paraflı nüsha)</button>
        <button class="crumb" data-verify>Mührü doğrula</button>
      </div>
      <div class="hint">${escapeHtml(RESMI_TURLER[r.tur] || r.tur)} • ${r.sayi ? `Sayı: <strong>${escapeHtml(r.sayi)}</strong>` : "Sayı alınmadı"} • ${escapeHtml(r.tarih || "Tarih imzada verilir")}${info.kilitli ? " • <span style='color:#fbbf24'>İmzalı, kilitli</span>" : ""}${nxt && !mine ? ` • Sırada: ${escapeHtml(ADIM_ETIKET[nxt.tur].toLocaleLowerCase("tr-TR"))}, ${escapeHtml(nxt.kisiler.join(", "))}` : ""}</div>
      <div style="margin:8px 0;">${findings.length ? findings.map(f => `<div style="color:${f.seviye === "hata" ? "#f87171" : "#fbbf24"};font-size:12px;">md. ${escapeHtml(f.md)}: ${escapeHtml(f.mesaj)}</div>`).join("") : "<div style='color:#4ade80;font-size:12px;'>Yazışma kurallarına uygun.</div>"}</div>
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
  const edit = container.querySelector("[data-edit]");
  if (edit) edit.onclick = () => openResmiCreate(evrak.parent_id, { id: evrak.id, resmi: r });
  const kurum = container.querySelector("[data-kurum]");
  if (kurum) kurum.onclick = () => openKurumBilgileri(async kisi => {
    // The letter was written with the old head; an empty one takes over what has just been entered.
    const imzacilar = (r.imzacilar || []).map(i => (i.ad === state.actor ? { ...i, ...kisi } : i));
    await evrakPost("/api/gui/resmi/update", { evrak_id: evrak.id, fields: { baslik: {}, iletisim: {}, imzacilar } });
    return evrak.id;
  }).catch(fail);
  const sayi = container.querySelector("[data-sayi]");
  if (sayi) sayi.onclick = () => evrakPost("/api/gui/resmi/sayi", { evrak_id: evrak.id }).then(() => load(evrak.id)).catch(fail);
  const akisBtn = container.querySelector("[data-akis]");
  if (akisBtn) akisBtn.onclick = () => evrakAsk("İmzaya sun", [
    { name: "imzaci", label: r.tur === "olur" ? "Teklif eden (imzalayan)" : "İmzalayan", value: state.actor },
    { name: "paraf", label: "Paraf atacaklar", optional: true, hint: "Alttan üste, virgülle ayırın." },
    { name: "koordinasyon", label: "Koordinasyon", optional: true, hint: "Virgülle ayırın." },
    ...(r.tur === "olur" ? [{ name: "gorus", label: "Uygun görüş verecekler", optional: true, hint: "Virgülle ayırın." }, { name: "olur", label: "Olur verecek makam" }] : []),
  ], "Sun", async v => {
    await evrakPost("/api/gui/resmi/akis", {
      evrak_id: evrak.id, imzaci: v.imzaci.trim(), parafcilar: evrakList(v.paraf), koordinasyon: evrakList(v.koordinasyon),
      ...(r.tur === "olur" ? { gorus: evrakList(v.gorus), olur_makami: v.olur.trim() } : {}),
    });
    return evrak.id;
  });
  const adim = container.querySelector("[data-adim]");
  if (adim) adim.onclick = () => evrakPost("/api/gui/resmi/adim", { evrak_id: evrak.id, adim: nxt.tur }).then(() => load(evrak.id)).catch(fail);
  const zarfBtn = container.querySelector("[data-zarf]");
  if (zarfBtn) zarfBtn.onclick = () => evrakAsk("Zarfla", [
    { name: "kisi", label: "Yalnızca bu kişi açabilsin", optional: true, hint: "Boş bırakırsanız zarfı teslim alan herkes açabilir." },
  ], "Zarfla", async ({ kisi }) => {
    const res = await evrakPost("/api/gui/resmi/zarf", {
      evrak_id: evrak.id, parent_id: evrak.parent_id, name: await evrakFreeName(evrak.parent_id, `Zarf ${r.konu}`), kisiye_ozel: !!kisi.trim(), muhatap_actor: kisi.trim() || null,
    });
    return res.node.id;
  });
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
  const modal = evrakModal("evrak-servisi-modal", "Evrak servisi", `
    <strong class="paper-form-head">Gelen evrakı kaydet</strong>
    <div class="paper-form-grid">
      <div><label class="hint" for="es-gonderen">Gönderen</label><input id="es-gonderen" /></div>
      <div><label class="hint" for="es-konu">Konu</label><input id="es-konu" /></div>
      <div><label class="hint" for="es-sayi">Belge sayısı</label><input id="es-sayi" /></div>
      <div><label class="hint" for="es-tarih">Belge tarihi</label><input id="es-tarih" placeholder="GG.AA.YYYY" /></div>
      <div><label class="hint" for="es-ived">İvedilik</label><select id="es-ived">${evrakOptions(RESMI_IVEDILIK, "")}</select></div>
      <div><label class="hint" for="es-sure">Süre (iş günü)</label><input id="es-sure" type="number" min="0" value="0" /></div>
      <div><label class="hint" for="es-talep">Talep türü</label><select id="es-talep"><option value="">Yok</option><option value="belge">Belge (5 iş günü)</option><option value="bilgi">Bilgi ya da görüş (15 iş günü)</option></select></div>
      <div><label class="hint"><input type="checkbox" id="es-ozel" /> Kişiye özel (zarfı açılmaz)</label></div>
    </div>
    <button class="new-btn" id="es-kaydet" data-ok style="margin-top:10px;">Kaydet</button>
    <strong class="paper-form-head">Süre takibi</strong><div id="es-sure-list" class="hint">Yükleniyor…</div>
    <strong class="paper-form-head">Gelen defteri</strong><div id="es-gelen" class="hint"></div>
    <strong class="paper-form-head">Giden defteri</strong><div id="es-giden" class="hint"></div>
    <strong class="paper-form-head">Defterler ve denetim</strong>
    <div class="paper-tools">
      <button class="crumb" id="es-kurum">Kurum bilgileri</button>
      <button class="crumb" id="es-kur">Kayıt defterlerini bu masaya koy</button>
      <button class="crumb" id="es-muhur">Günlüğü mühürle</button>
      <button class="crumb" id="es-gunluk">Günlük zincirini denetle</button>
      <button class="crumb" id="es-kod">Kodla doğrula</button>
      <button class="crumb" id="es-plan">Dosya planını indir</button>
      <button class="crumb" id="es-ayikla">Ayıklama listesi</button>
    </div>
    <div class="hint" id="es-sonuc" role="status"></div>`);
  const v = id => modal.querySelector(id).value;
  async function refresh() {
    try {
      const [sure, gelen, giden] = await Promise.all([api("/api/gui/resmi/sure"), api("/api/gui/resmi/defter?yon=gelen"), api("/api/gui/resmi/defter?yon=giden")]);
      modal.querySelector("#es-sure-list").innerHTML = sure.uyarilar.length ? sure.uyarilar.map(w => `<div style="color:${w.durum === "gecikti" ? "#f87171" : "#fbbf24"};">${escapeHtml(w.kayit_no)}. ${escapeHtml(w.konu)}, son gün ${escapeHtml(w.son_tarih)}. ${escapeHtml(w.oneri || "")}</div>`).join("") : "Süresi geçen ya da yaklaşan yok.";
      const row = k => `<div>${escapeHtml(k.kayit_no)}. ${[k.konu, k.karsi_taraf, k.sayi || k.belge_sayisi].filter(Boolean).map(escapeHtml).join(", ")}${k.yon === "gelen" ? ` <button class="crumb" data-havale="${k.id}">Havale et</button>` : ""}</div>`;
      modal.querySelector("#es-gelen").innerHTML = gelen.kayitlar.map(row).join("") || "Kayıt yok.";
      modal.querySelector("#es-giden").innerHTML = giden.kayitlar.map(row).join("") || "Kayıt yok.";
      modal.querySelectorAll("[data-havale]").forEach(b => {
        b.onclick = () => evrakAsk("Havale et", [
          { name: "hedef", label: "Kime" }, { name: "amac", label: "Ne için", value: "geregi", options: [["geregi", "Gereği için"], ["bilgi", "Bilgi için"]] },
        ], "Havale et", async v => {
          await evrakPost("/api/gui/resmi/havale", { kayit_id: +b.dataset.havale, hedef: v.hedef.trim(), amac: v.amac });
          refresh();
        });
      });
    } catch (e) { evrakError(modal, e); }
  }
  const show = (html, ok = true) => { const el = modal.querySelector("#es-sonuc"); el.style.color = ok ? "#4ade80" : "#f87171"; el.innerHTML = html; el.scrollIntoView({ block: "nearest" }); };
  modal.querySelector("#es-kurum").onclick = () => openKurumBilgileri(() => show("Kaydedildi")).catch(e => evrakError(modal, e));
  modal.querySelector("#es-muhur").onclick = () => evrakPost("/api/gui/resmi/gunluk-muhurle", {}).then(r => show(`${escapeHtml(r.gun)} mühürlendi: ${r.satir_sayisi} kayıt.`)).catch(e => evrakError(modal, e));
  modal.querySelector("#es-gunluk").onclick = () => api("/api/gui/resmi/gunluk").then(r => show(r.gecerli ? `Günlük zinciri sağlam (${r.muhur_sayisi} mühür).` : r.sorunlar.map(escapeHtml).join("<br>"), r.gecerli)).catch(e => evrakError(modal, e));
  modal.querySelector("#es-kod").onclick = () => evrakAsk("Kodla doğrula", [{ name: "kod", label: "Belgedeki doğrulama kodu", hint: "Örneğin 2272-D7C3" }], "Doğrula", async ({ kod }) => {
    const r = await api(`/api/gui/resmi/kod?kod=${encodeURIComponent(kod.trim())}`);
    show(r.gecerli ? `Geçerli: ${escapeHtml(r.ustveri.sayi)}, ${escapeHtml(r.ustveri.konu)}, ${escapeHtml(r.ustveri.tarih)}` : escapeHtml(r.neden), r.gecerli);
  });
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
    <div>
      <div class="hint" style="margin-bottom:6px;">Ciltli kayıt defteri. Kayıtlar "Evrak servisi" penceresinden eklenir, silinmez.</div>
      <div class="paper-sheet" style="background:#fdfbf3;color:#0f172a;padding:16px;">
        <strong>${escapeHtml((doc.cover || {}).title || plainName(evrak.name))}</strong>
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:8px;">
          <tr>${cols.map(c => `<th style="border:1px solid #94a3b8;padding:2px 4px;">${escapeHtml(labels[c] || c)}</th>`).join("")}</tr>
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
    <div>
      <div class="paper-tools">
        ${doc.durum === "kapali" ? '<button class="new-btn" data-kurye>Kuryeye ver</button>' : ""}
        ${doc.durum === "kuryede" ? '<button class="new-btn" data-teslim>Teslim et</button>' : ""}
        ${doc.durum === "kapali" || doc.durum === "teslim_edildi" ? '<button class="crumb" data-ac>Zarfı aç</button>' : ""}
        ${doc.durum === "acildi" && doc.icerik ? '<button class="new-btn" data-oku>İçindekini oku</button>' : ""}
        <button class="crumb" data-pdf>PDF</button>
      </div>
      <div class="hint">${escapeHtml(ZARF_DURUM[doc.durum] || doc.durum)}, boyut ${escapeHtml(doc.boyut)}${doc.kisiye_ozel ? " • <span style='color:#f87171'>KİŞİYE ÖZEL</span>" : ""}</div>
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
  const on = (name, fn) => { const b = container.querySelector(`[data-${name}]`); if (b) b.onclick = fn; };
  on("pdf", () => evrakDownload(`/api/gui/resmi/zarf-pdf?zarf_id=${encodeURIComponent(evrak.id)}`, "zarf.pdf").catch(fail));
  on("kurye", () => evrakAsk("Kuryeye ver", [{ name: "kurye", label: "Kurye" }], "Ver", async ({ kurye }) => {
    await evrakPost("/api/gui/resmi/kurye", { zarf_id: evrak.id, kurye: kurye.trim() });
    return evrak.id;
  }));
  on("teslim", async () => {
    try {
      const desks = await evrakDesks();
      evrakAsk("Teslim et", [
        { name: "masa", label: "Masa", options: desks, hint: "Kurye o odada olmalı." }, { name: "alan", label: "Teslim alan" },
      ], "Teslim et", async v => {
        await evrakPost("/api/gui/resmi/teslim", { zarf_id: evrak.id, hedef_masa_id: v.masa, teslim_alan: v.alan.trim() });
        return evrak.id;
      });
    } catch (e) { fail(e); }
  });
  on("oku", () => load(doc.icerik.evrak_id));
  on("ac", () => evrakPost("/api/gui/resmi/zarf-ac", { zarf_id: evrak.id }).then(res => load(res.icerik.evrak_id)).catch(fail));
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
