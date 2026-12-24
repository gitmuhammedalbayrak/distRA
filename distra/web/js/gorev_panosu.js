// Wall-mounted task board window (#28). Classic script: uses api(), state, escapeHtml, evrakModal, evrakPost.
(function () {
  const COLS = ["yapilacak", "yapiliyor", "bitti"];

  function cardHtml(k, yazabilir) {
    const meta = [k.sorumlu && `👤 ${escapeHtml(k.sorumlu)}`, k.termin && `📅 ${escapeHtml(k.termin)}`].filter(Boolean).join(" · ");
    const idx = COLS.indexOf(k.sutun);
    const moves = yazabilir ? `
      <div class="gp-moves">
        ${idx > 0 ? `<button class="crumb" data-move="${COLS[idx - 1]}" aria-label="${escapeHtml(k.baslik)}: sola taşı">◀</button>` : ""}
        ${idx < COLS.length - 1 ? `<button class="crumb" data-move="${COLS[idx + 1]}" aria-label="${escapeHtml(k.baslik)}: sağa taşı">▶</button>` : ""}
      </div>` : "";
    return `<div class="gp-card" data-kart="${escapeHtml(k.id)}" ${yazabilir ? 'draggable="true"' : ""}>
      <div class="gp-title">${escapeHtml(k.baslik)}</div>${meta ? `<div class="gp-meta">${meta}</div>` : ""}${moves}</div>`;
  }

  /** Draws the cards anew. What somebody is writing in the line below them stays, whatever happens on the board. */
  function render(modal, pano) {
    const body = modal.querySelector("[data-body]");
    const cols = COLS.map((c) => `
      <section class="gp-col" data-sutun="${c}" aria-label="${escapeHtml(pano.sutunlar[c])}">
        <h4>${escapeHtml(pano.sutunlar[c])} <span class="gp-count">${pano.kartlar.filter(k => k.sutun === c).length}</span></h4>
        ${pano.kartlar.filter(k => k.sutun === c).map(k => cardHtml(k, pano.yazabilir)).join("") || '<div class="hint">Kart yok</div>'}
      </section>`).join("");
    const form = pano.yazabilir ? `
      <form class="gp-form" data-form>
        <input name="baslik" placeholder="Yeni kart başlığı" maxlength="200" required aria-label="Kart başlığı">
        <input name="sorumlu" placeholder="Sorumlu" maxlength="80" aria-label="Sorumlu">
        <input name="termin" type="date" aria-label="Termin">
        <button class="crumb" type="submit">Kart ekle</button>
      </form>` : '<div class="hint">Bu panoyu yalnızca görüntüleyebilirsiniz.</div>';
    const board = body.querySelector(".gp-board");
    if (board && pano.yazabilir === !!body.querySelector("[data-form]")) board.innerHTML = cols;
    else body.innerHTML = `<div class="gp-board">${cols}</div>${form}`;
    modal._shown = JSON.stringify(pano);
    wire(modal, pano);
    modal._onDraw?.(modal);
  }

  /** Draws a change. The keyboard goes on where it was: with the card that has moved. */
  function redraw(modal, pano) {
    const at = modal.contains(document.activeElement) ? document.activeElement : null;
    render(modal, pano);
    if (!at || at.isConnected) return;
    const id = at.closest("[data-kart]")?.dataset.kart;
    const card = [...modal.querySelectorAll("[data-kart]")].find(c => c.dataset.kart === id);
    const buttons = card ? [...card.querySelectorAll("button")] : [];
    (buttons.find(b => b.textContent === at.textContent) || buttons[0] || modal.querySelector("[type=submit]"))?.focus({ preventScroll: true });
  }

  /** One change of my own; true if the board has it now. */
  async function act(modal, url, payload) {
    modal._turn += 1;
    try {
      const pano = await evrakPost(url, { pano_id: modal.dataset.pano, ...payload });
      modal._turn += 1;                    // what was asked in the meantime may not know of it
      redraw(modal, pano);
      if (modal._onChange) modal._onChange(summary(pano));
      return true;
    } catch (err) {
      evrakError(modal, err);
      return false;
    }
  }

  const read = (panoId) => api(`/api/gui/pano?id=${encodeURIComponent(panoId)}&actor=${encodeURIComponent(state.actor || "")}`);
  /** Somebody has changed something in the city, perhaps on this board. */
  async function refresh(modal) {
    const turn = modal._turn;
    try {
      const pano = await read(modal.dataset.pano);
      if (modal.isConnected && turn === modal._turn && JSON.stringify(pano) !== modal._shown) redraw(modal, pano);
    } catch (err) {
      evrakError(modal, err);
    }
  }

  function summary(pano) {
    const out = { yapilacak: [], yapiliyor: [], bitti: [] };
    pano.kartlar.forEach(k => out[k.sutun].push(k.baslik));
    return out;
  }

  function wire(modal, pano) {
    if (!pano.yazabilir) return;
    modal.querySelectorAll("[data-move]").forEach((b) => {
      b.onclick = () => act(modal, "/api/gui/pano/tasi", { kart_id: b.closest("[data-kart]").dataset.kart, sutun: b.dataset.move });
    });
    modal.querySelectorAll(".gp-card").forEach((c) => {
      c.ondragstart = (e) => e.dataTransfer.setData("text/plain", c.dataset.kart);
    });
    modal.querySelectorAll(".gp-col").forEach((col) => {
      col.ondragover = (e) => { e.preventDefault(); col.classList.add("gp-over"); };
      col.ondragleave = () => col.classList.remove("gp-over");
      col.ondrop = (e) => {
        e.preventDefault();
        col.classList.remove("gp-over");
        const kart = e.dataTransfer.getData("text/plain");
        const cards = [...col.querySelectorAll(".gp-card")].filter(el => el.dataset.kart !== kart);
        const sira = cards.filter(el => el.getBoundingClientRect().top + el.offsetHeight / 2 < e.clientY).length;
        if (kart) act(modal, "/api/gui/pano/tasi", { kart_id: kart, sutun: col.dataset.sutun, sira });
      };
    });
    const form = modal.querySelector("[data-form]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fields = ["baslik", "sorumlu", "termin"].map(name => form.querySelector(`[name=${name}]`));
      const sent = fields.map(field => field.value);
      const [baslik, sorumlu, termin] = sent;
      if (!await act(modal, "/api/gui/pano/kart", { baslik, sorumlu, termin })) return;
      fields.forEach((field, i) => { if (field.value === sent[i]) field.value = ""; });       // not the next title that is already being written
      const writes = document.activeElement?.matches("input") || matchMedia("(pointer: fine)").matches;      // on a phone a field brings up the keyboard
      if (writes && form.contains(document.activeElement)) form.querySelector("[name=baslik]").focus({ preventScroll: true });
    };
  }

  window.openGorevPanosu = async function openGorevPanosu(panoId, opts) {
    if (document.pointerLockElement) document.exitPointerLock();
    const modal = evrakModal("gorev-panosu-modal", "Görev Panosu", '<div class="hint">Yükleniyor…</div>');
    modal.dataset.pano = panoId;
    modal.querySelector(".paper-modal").style.maxWidth = "980px";
    modal._onChange = opts && opts.onChange;
    modal._onDraw = opts && opts.onDraw;
    modal._turn = 0;                       // counts my own changes
    modal.refresh = () => refresh(modal);
    try {
      render(modal, await read(panoId));
    } catch (err) {
      evrakError(modal, err);
    }
    return modal;
  };
})();
