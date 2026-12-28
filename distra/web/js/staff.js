async function loadStaffView() {
  try {
    const st = await api("/api/gui/state?home=1");
    const prov = st.ai_providers || {};
    if (prov.active_provider) document.getElementById("prov-active").value = prov.active_provider;
    if (prov.openai) {
      document.getElementById("prov-openai-model").value = prov.openai.model || "gpt-4o-mini";
      if (prov.openai.configured) document.getElementById("prov-openai-key").placeholder = "Kayıtlı: " + prov.openai.api_key;
    }
    if (prov.gemini) {
      document.getElementById("prov-gemini-model").value = prov.gemini.model || "gemini-3.5-flash-lite";
      if (prov.gemini.configured) document.getElementById("prov-gemini-key").placeholder = "Kayıtlı: " + prov.gemini.api_key;
    }
  } catch (e) {}

  try {
    const m = await api("/api/gui/models");
    const box = document.getElementById("ai-status-box");
    const sel = document.getElementById("st-model");
    if (m.models && m.models.length) {
      box.innerHTML = `<strong style="color:var(--accent)">Ollama Bağlı:</strong> ${escapeHtml(m.models.join(", "))}`;
      sel.innerHTML = m.models.map(x => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join("");
    } else {
      box.innerHTML = `<strong style="color:var(--gold)">Ollama yanıt vermedi:</strong> ${escapeHtml(m.error || "Model bulunamadı")}`;
    }
  } catch (e) {}

  const data = await api("/api/gui/staff");
  const list = document.getElementById("staff-list");
  if (!data.staff.length) {
    list.innerHTML = `<div class="hint">Henüz kayıtlı personel yok. Yukarıdan oluşturabilir veya "Medicavet 4'lü Ekibi Yükle"ye basabilirsiniz.</div>`;
    return;
  }
  list.innerHTML = "";
  data.staff.forEach(s => {
    const div = document.createElement("div");
    div.className = "list-item";
    div.style.display = "flex";
    div.style.justifyContent = "space-between";
    div.style.alignItems = "center";
    div.style.gap = "10px";
    div.innerHTML = `
      <div>
        <strong>${escapeHtml(s.title)}</strong> (<code>${escapeHtml(s.name)}</code>) &bull; <span style="color:var(--accent)">${escapeHtml(s.model)}</span><br/>
        <span class="hint">Oda: ${escapeHtml(s.oda_path)} | Masa: ${escapeHtml(s.masa_name)}</span><br/>
        <span class="hint">${escapeHtml(s.task_prompt)}</span>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button class="new-btn" data-run>Çalıştır</button>
        <button class="crumb" style="color:var(--danger)" data-del>Sil</button>
      </div>`;
    div.querySelector("[data-run]").onclick = async (ev) => {
      const b = ev.target;
      b.textContent = "Çalışıyor..."; b.disabled = true;
      try {
        const res = await api("/api/gui/staff/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: s.name })
        });
        switchTab("spaces");
        const box = document.getElementById("agent-trace-box");
        document.getElementById("agent-trace-steps").innerHTML = (res.trace || []).map(t =>
          t.type === "tool" ? `<span class="crumb">${Number(t.step)}. ${escapeHtml(t.tool)} (${t.ok ? "OK" : "HATA"})</span>` : `<span class="crumb">${Number(t.step)}. Bitti</span>`
        ).join("");
        document.getElementById("agent-trace-final").textContent = res.final || "";
        box.style.display = "block";
        load(state.current_id);
      } catch (err) { alert(err.message); }
      finally { b.textContent = "Çalıştır"; b.disabled = false; }
    };
    div.querySelector("[data-del]").onclick = async () => {
      await api("/api/gui/staff/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: s.name })
      });
      loadStaffView();
    };
    list.appendChild(div);
  });
}

document.getElementById("save-staff-btn").onclick = async () => {
  try {
    await api("/api/gui/staff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: document.getElementById("st-name").value,
        title: document.getElementById("st-title").value,
        model: document.getElementById("st-model").value,
        ollama_url: document.getElementById("st-url").value,
        oda_path: document.getElementById("st-oda").value,
        masa_name: document.getElementById("st-masa").value,
        scope_path: document.getElementById("st-scope").value,
        role: document.getElementById("st-role").value,
        task_prompt: document.getElementById("st-prompt").value
      })
    });
    loadStaffView();
  } catch (err) { alert(err.message); }
};

document.getElementById("seed-medicavet-btn").onclick = async () => {
  try {
    await api("/api/gui/staff/seed-medicavet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: document.getElementById("st-model").value || "qwen2.5:3b" })
    });
    loadStaffView();
  } catch (err) { alert(err.message); }
};

async function refreshMedicavetMailWatch() {
  const btn = document.getElementById("toggle-mail-watch-btn");
  if (!btn) return;
  try {
    const st = await api("/api/gui/medicavet/status");
    const on = Boolean(st.mail_watch && st.mail_watch.auto_enabled);
    btn.dataset.enabled = on ? "1" : "0";
    btn.textContent = "Otomatik Posta Takibi: " + (on ? "Açık" : "Durduruldu");
  } catch (e) {}
}

const setupCityBtn = document.getElementById("setup-medicavet-city-btn");
if (setupCityBtn) {
  setupCityBtn.onclick = async () => {
    try {
      const model = document.getElementById("prov-gemini-model")?.value || "gemini-3.5-flash-lite";
      const res = await api("/api/gui/medicavet/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model })
      });
      alert("Kent A Medicavet binası kuruldu: " + res.building_path);
      load(state.current_id);
      loadStaffView();
      refreshMedicavetMailWatch();
    } catch (err) { alert(err.message); }
  };
}

const importDocBtn = document.getElementById("import-medicavet-doc-btn");
const importDocInput = document.getElementById("import-medicavet-doc-input");
if (importDocBtn && importDocInput) {
  importDocBtn.onclick = () => importDocInput.click();
  importDocInput.onchange = async () => {
    const files = Array.from(importDocInput.files || []);
    if (!files.length) return;
    importDocBtn.disabled = true;
    let okCount = 0;
    const errors = [];
    for (const file of files) {
      try {
        const buf = await file.arrayBuffer();
        let binary = "";
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        const data_base64 = btoa(binary);
        await api("/api/gui/medicavet/import-doc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, data_base64 })
        });
        okCount += 1;
      } catch (err) {
        errors.push(file.name + ": " + err.message);
      }
    }
    importDocBtn.disabled = false;
    importDocInput.value = "";
    const msg = okCount + " gerçek belge arşiv dolabına eklendi." + (errors.length ? "\nHatalar:\n" + errors.join("\n") : "");
    alert(msg);
    load(state.current_id);
  };
}

const runCycleBtn = document.getElementById("run-medicavet-cycle-btn");
if (runCycleBtn) {
  runCycleBtn.onclick = async () => {
    try {
      runCycleBtn.disabled = true;
      const res = await api("/api/gui/medicavet/run-cycle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      alert("Saatlik döngü tamamlandı! Zarf saray posta kutusuna teslim edildi: " + res.palace_envelope_name);
      load(state.current_id);
      loadStaffView();
      refreshMedicavetMailWatch();
    } catch (err) { alert(err.message); }
    finally { runCycleBtn.disabled = false; }
  };
}

const toggleWatchBtn = document.getElementById("toggle-mail-watch-btn");
if (toggleWatchBtn) {
  toggleWatchBtn.onclick = async () => {
    try {
      const next = toggleWatchBtn.dataset.enabled === "0";
      await api("/api/gui/medicavet/mail-watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next })
      });
      refreshMedicavetMailWatch();
    } catch (err) { alert(err.message); }
  };
  refreshMedicavetMailWatch();
}

document.getElementById("seed-village-btn").onclick = async () => {
  try {
    const res = await api("/api/gui/village/seed", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    alert("Teknoloji Köyü yüklendi: " + (res.lands || []).join(", "));
    load(state.current_id);
    loadStaffView();
  } catch (err) { alert(err.message); }
};

document.getElementById("save-providers-btn").onclick = async () => {
  const status = document.getElementById("prov-save-status");
  status.textContent = "Kaydediliyor...";
  try {
    const payload = {
      active_provider: document.getElementById("prov-active").value,
      openai: { model: document.getElementById("prov-openai-model").value.trim() || "gpt-4o-mini" },
      gemini: { model: document.getElementById("prov-gemini-model").value.trim() || "gemini-2.5-flash" }
    };
    for (const name of ["openai", "gemini"]) {
      const key = document.getElementById(`prov-${name}-key`).value.trim();
      if (key) payload[name].api_key = key;   // an empty field leaves the stored key as it is
    }
    const res = await api("/api/gui/ai-providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    status.textContent = "Kaydedildi! Aktif: " + res.active_provider;
  } catch (err) {
    status.textContent = "Hata: " + err.message;
  }
};

load(null).then(() => {
  if (firstView() === "3d") switchTab("3d");
});
