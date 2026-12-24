// What one can make at a desk or in a file: every kind of document, grouped and named. The forms are those of the 2D
// desktop (paper.js, evrak_desk.js, resmi_desk.js, muhasebe_desk.js); windows3d.js gives them the manners of this view.
import { el } from "./hud.js";
import { glyph } from "./glyphs.js";
import { arrowKeys } from "./windows3d.js";

const paper = (kind) => (id) => window.openPaperCreateModal(id, kind);
const holder = (type, title) => (id) => window.evrakAsk(title, [{ name: "name", label: "Ad" }], "Oluştur",
  async ({ name }) => (await window.evrakPost("/api/gui/create", { parent_id: id, node_type: type, name })).id);
/** [[group, [[icon, name, what it is good for, form(parentId)], ...]], ...]. Without a form: a sheet of plain text. */
const KINDS = [
  ["Yazı", [
    ["file", "Düz metin", "Hemen yazmaya başlayın"],
    ["page", "Yazı belgesi", "Rapor, sözleşme, teklif", (id) => window.openDocumentCreate(id)],
    ["letter", "Mektup", "Bir masaya teslim edilir", paper("letter")],
    ["letter", "Zarf", "Mektubu mühürleyip taşır", paper("envelope")],
    ["picture", "Kartpostal", "Resimli kısa mesaj", paper("postcard")],
    ["file", "Dilekçe", "Bir makama başvuru", paper("petition")],
    ["page", "Toplantı tutanağı", "Gündem ve kararlar", paper("minutes")],
  ]],
  ["Defter ve tablo", [
    ["book", "Tablo defteri", "Tarihli sayfalar, toplamlar", paper("table_notebook")],
    ["grid", "Çalışma kâğıdı", "Hücreler ve formüller", (id) => window.openWorkbookCreate(id)],
    ["checks", "Kontrol föyü", "Madde madde denetim", paper("checklist")],
    ["book", "Defter", "Çizgili ya da düz sayfalar", paper("notebook")],
    ["book", "Kitap", "Bölümlerle uzun yazı", paper("book")],
    ["file", "Yaprak", "Tek sayfa kâğıt", paper("sheet")],
    ["stack", "Yaprak destesi", "Yaprakları dizip ciltleyin", (id) => window.openLeafStack(id)],
  ]],
  ["Resmî işler", [
    ["stamp", "Resmî yazı", "Sayı, paraf ve imza", (id) => window.openResmiCreate(id)],
    ["ledger", "Muhasebe defteri", "Yevmiye, mizan, kasa", (id) => window.openMuhasebeCreate(id)],
    ["inbox", "Evrak servisi", "Gelen ve giden kayıtları", (id) => window.openEvrakServisi(id), "masa"],
  ]],
  ["Düzen", [
    ["folder", "Klasör", "Dosyaları bir arada tutar", holder("klasor", "Yeni klasör"), "masa"],
    ["binder", "Dosya", "Belgeleri bir arada tutar", holder("dosya", "Yeni dosya"), "masa"],
  ]],
];

/** The groups with what can be made at this place: "masa" or "dosya". */
export const kindsAt = (place) => KINDS.map(([group, kinds]) => [group, kinds.filter(([, , , , only]) => !only || only === place)])
  .filter(([, kinds]) => kinds.length);

/**
 * The page on which one chooses. plain(): a sheet of plain text; done(): back without a choice.
 * Returns {el, show(parentId, place)}; whoever has it in their window shows and hides el.
 */
export function createChooser({ plain, done }) {
  const root = el("div", { class: "w3-kinds", hidden: true, role: "group", "aria-label": "Yeni belge" });
  arrowKeys(root);
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    done();
  });
  return {
    el: root,
    show(parentId, place) {
      root.replaceChildren(...kindsAt(place).map(([group, kinds]) => el("section", {}, el("h4", {}, group),
        el("div", {}, kinds.map(([icon, name, about, form]) => el("button", { type: "button", class: "w3-kind", onclick: () => (form ? form(parentId) : plain()) },
          glyph(icon), el("span", {}, name, el("small", {}, about))))))));
      root.scrollTop = 0;
      root.querySelector("button").focus({ preventScroll: true });
    },
  };
}
