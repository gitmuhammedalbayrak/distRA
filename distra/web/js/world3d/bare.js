// Rooms with hardly more than a desk: offers furniture to those who may change them, once for each building.
import { el, pretty } from "./hud.js";
import { thingsIn } from "./placement.js";

const STORE = "distra.bare";      // localStorage: buildings that shall stay as they are
const LOOK = 1000;                // ms between two looks whether this is the moment for a question; two in a row have to say so
const SHOWN = 20000;              // ms until it goes by itself

/** Is there nothing in this room but what belongs to the archive (desks, cabinets, papers) and perhaps one thing more? */
export const isBare = (things) => things.filter(t => t.kind === "decor" && t.surface !== "tabletop").length < 2;

const read = () => { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch (_) { return []; } };
const write = (list) => { try { localStorage.setItem(STORE, JSON.stringify(list.slice(-200))); } catch (_) { /* private mode */ } };

/** furnish({room_id} or {building_id}) puts the furniture there; busy(): this is not the moment for a question. */
export function createBareOffer(world, { furnish, busy }) {
  const { bus, plan, hud } = world;
  const card = el("div", { class: "w3-furnish w3-bare", role: "status", hidden: true });
  hud.slots["top-center"].append(card);
  const done = new Set(read());
  let mine = null;                // buildings that I may change
  let timer = 0;

  const isMine = async (building) => {
    mine ||= world.api(`/api/gui/layout/land?actor=${encodeURIComponent(world.localActor)}`).then(land => new Set(land.buildings));
    try { return (await mine).has(building.id); } catch (_) { mine = null; return false; }
  };
  function hide() {
    clearTimeout(timer);
    card.hidden = true;
  }
  /** Goes by itself, but not under a hand that is about to press a button. */
  const pass = () => { if (card.matches(":hover, :focus-within")) timer = setTimeout(pass, LOOK); else hide(); };
  /** No more questions in this building. */
  function settle(buildingId) {
    done.add(buildingId);
    write([...done]);
    hide();
  }
  function ask(room, building) {
    const others = building.rooms.filter(r => isBare(thingsIn(r))).length > 1;
    const button = (id, text, run, kind = "") => el("button", { type: "button", id, class: `w3-btn ${kind}`, onclick: (e) => { e.currentTarget.blur(); run(); } }, el("span", {}, text));
    card.replaceChildren(
      el("p", { class: "w3-furnish-line" }, el("strong", {}, pretty(room.name)), el("span", {}, "neredeyse boş. Türüne uygun eşya konsun mu?")),
      el("div", { class: "w3-furnish-row" },
        button("btn-bare-no", "Böyle kalsın", () => settle(building.id)),
        others ? button("btn-bare-all", "Tüm binayı döşe", () => { settle(building.id); furnish({ building_id: building.id }); }) : null,
        button("btn-bare-room", "Odayı döşe", () => { hide(); furnish({ room_id: room.id }); }, "w3-primary")),
    );
    card.hidden = false;
    timer = setTimeout(pass, SHOWN);
  }
  const offs = world.remote ? [] : [bus.on("room", ({ roomId }) => {
    hide();
    const room = plan.rooms[roomId];
    if (!room || done.has(room.buildingId) || !isBare(thingsIn(room))) return;
    const building = plan.buildings.find(b => b.id === room.buildingId);
    let calm = false;
    const look = async () => {
      const before = calm;
      calm = !world.arriving && !busy() && !hud.hasMessage;       // one thing to read at a time
      if (!before || !calm) timer = setTimeout(look, LOOK);
      else if (await isMine(building) && world.player.roomId === roomId && isBare(thingsIn(room)) && !busy()) ask(room, building);
    };
    timer = setTimeout(look, LOOK);
  }), bus.on("plan", () => { hide(); mine = null; })];
  return { hide, settle, dispose() { hide(); offs.forEach(off => off()); card.remove(); } };
}
