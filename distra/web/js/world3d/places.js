// Getting around: the window to find people, places and documents (F), the bus stop with its lines to other cities
// and the banner while visiting. The journey itself is in journey3d.js.
import { yawTo } from "./body.js";
import { el, pretty } from "./hud.js";
import { finePointer, glyph, onEscape, segment } from "./glyphs.js";
import { createGuide } from "./guide.js";
import { createJourney } from "./journey3d.js";
import { createSearch } from "./search3d.js";
import { arrowKeys } from "./windows3d.js";

const ICONS = { saray: "palace", kafe: "cup", kutuphane: "book" };

/** Buildings with their rooms, and how many people are in each room. */
export function listPlaces(plan, people) {
  const count = {};
  for (const p of people) if (p.roomId) count[p.roomId] = (count[p.roomId] || 0) + 1;
  const palaceFirst = [...plan.buildings].sort((a, b) => (b.style === "saray") - (a.style === "saray"));
  return palaceFirst.map(b => ({
    id: b.id, name: pretty(b.name), style: b.style,
    rooms: b.rooms.map(r => ({ id: r.id, name: pretty(r.name), floor: b.floors.length > 1 ? `Kat ${r.floorIndex + 1}` : "", people: count[r.id] || 0 })),
  })).filter(b => b.rooms.length);
}

/** Places in the open air: where one stands and which way one looks. */
export function outdoorPlaces({ river, bridge, busStop, spawn }) {
  const side = Math.sign(spawn.z - river.z) || 1;
  return [
    { id: "stop", name: "Otobüs durağı", icon: "bus", x: busStop.x, z: busStop.z - 1.35, yaw: Math.PI },   // the shelter is open to the street behind it
    { id: "river", name: "Irmak kıyısı", icon: "river", x: bridge.x + bridge.width / 2 + 4, z: river.z + side * (river.width / 2 + 1.1), yaw: yawTo(0, -side) },
  ];
}

/** The names in a list that another city has sent. It may be anything, and must not cost the other lines their place. */
const namesIn = (list) => (Array.isArray(list) ? list : []).map(item => item?.name).filter(name => name && typeof name === "string");

/** What a traveller wants to know about a line. online: null until the other city has been asked. */
export function routeView(route) {
  const { identity, places, online } = route.probe || {};
  const land = namesIn(identity?.lands)[0] || route.to_arazi;
  const country = namesIn(identity?.countries)[0] || route.to_ulke;
  return {
    id: route.id, line: route.name, ship: route.vehicle === "gemi", ms: route.vehicle_info?.duration_ms || 2000,
    city: land ? pretty(land) : route.name,
    country: country ? pretty(country) : "",
    places: namesIn(places).map(pretty),
    online: route.probe ? !!online : null,
  };
}

/** Why a journey did not start, in words that help. */
export function travelError({ data = {}, message = "" }) {
  if (data.travel_status === "offline") return "Bu şehre şu an ulaşılamıyor. Karşı bilgisayar kapalı ya da adresi değişmiş olabilir.";
  if (data.travel_status === "denied") return `Bu şehir girişe izin vermedi: ${data.error || message}`;
  return data.error || message || "Yolculuk başlatılamadı.";
}

export function createPlaces(world) {
  const { hud, input, bus, plan, player } = world;
  const offs = [];
  const visit = world.remote ? world.state.remote_visit : null;
  const here = pretty(world.state.sovereignty?.arazi || "Bu şehir");
  const journey = createJourney(world);

  // --- one field for everything; as long as it is empty, all places of this city stand below it -----------------
  const guide = createGuide(world);
  const finder = createSearch(world, { guide, outdoors: () => outdoorPlaces(plan), done: () => panel.close() });
  const what = "Kişi, yer veya belge ara";
  const search = el("input", {
    type: "text", placeholder: what, "aria-label": what, autocomplete: "off", spellcheck: "false", enterkeyhint: "go",
    role: "combobox", "aria-expanded": "false", "aria-autocomplete": "list", "aria-controls": finder.el.firstChild.id,
  });
  const list = el("div", { class: "w3-places" });
  arrowKeys(list);
  const button = hud.button({ title: "Ara", key: "F", onClick: () => panel.toggle() });
  button.prepend(glyph("search"));
  const panel = hud.panel({
    id: "twin3d-teleport-modal", title: "Ara", width: 400,
    onOpen: () => {
      search.value = "";
      type();
      button.setPressed(true);
      if (finePointer()) search.focus();
    },
    onClose: () => button.setPressed(false),
  });
  panel.body.append(search, finder.el, list);
  onEscape(panel, () => { if (search.value) { search.value = ""; type(); } else panel.close(); });

  const spot = (name, note, run, current) => el("button", { type: "button", class: "w3-spot", "aria-current": current && "location", onclick: run },
    el("span", {}, name), note && el("small", {}, note));
  const group = (icon, name, spots) => el("section", {}, el("h4", {}, glyph(icon), name), el("div", {}, spots));

  function showPlaces() {
    const roomSpot = (r) => {
      const current = r.id === player.roomId;
      const note = current ? "Buradasınız" : [r.floor, r.people && `${r.people} kişi`].filter(Boolean).join(" · ");
      return spot(r.name, note, () => { panel.close(); if (!current) guide.go(guide.roomGoal(r.id)); }, current);
    };
    const groups = listPlaces(plan, world.people?.list() || []).map(b => group(ICONS[b.style] || "building", b.name, b.rooms.map(roomSpot)));
    groups.push(group("river", "Açık hava", outdoorPlaces(plan).map(p => spot(p.name, "", () => goOut(p)))));
    if (!visit) groups.push(el("button", { type: "button", class: "w3-item", onclick: () => { panel.close(); lines.open(); } }, glyph("bus"), "Başka bir şehre git"));
    list.replaceChildren(...groups);
  }
  function type() {
    finder.type(search);
    list.hidden = !!search.value.trim();
    search.setAttribute("aria-expanded", String(list.hidden));
    if (!list.hidden) showPlaces();
  }
  search.oninput = type;
  search.onkeydown = (e) => {
    if (search.value.trim()) finder.key(e);
    else if (e.key === "ArrowDown") { e.preventDefault(); list.querySelector("button")?.focus(); }
  };

  function goOut({ x, z, yaw }) {
    panel.close();
    return guide.go({ x, y: world.terrain(x, z), z, yaw, roomId: null, reach: 0.5 });
  }

  // --- lines to other cities -----------------------------------------------------------------------------------
  const stops = el("div", { class: "w3-lines" });
  const lines = hud.panel({ id: "twin3d-transit-modal", title: "Şehirler arası yolculuk", side: "center", width: 480, onOpen: () => showLines() });
  const again = el("button", { type: "button", class: "w3-btn", title: "Hatları yeniden kontrol et", onclick: () => showLines() }, glyph("refresh"), "Yenile");
  const adder = lineForm();
  lines.body.append(stops, el("div", { class: "w3-row w3-lines-foot" }, el("button", {
    type: "button", class: "w3-btn", onclick: () => { adder.hidden = !adder.hidden; if (!adder.hidden) adder.querySelector("input").focus(); },
  }, glyph("plus"), "Hat ekle"), again), adder);
  onEscape(lines);
  let asked = 0;

  async function showLines() {
    const mine = ++asked;
    again.disabled = true;
    try {
      // The list is there at once; asking the other cities can take seconds.
      for (const url of ["/api/gui/travel/routes", "/api/gui/travel/routes?probe=1"]) {
        const { routes = [] } = await world.api(url);
        if (mine !== asked) return;
        const views = routes.map(routeView);
        journey.prepare(views);
        stops.replaceChildren(...(views.length ? views.map(lineCard)
          : [el("p", { class: "w3-muted" }, "Henüz kayıtlı bir hat yok. Gitmek istediğiniz şehrin adresini aşağıdan ekleyebilirsiniz.")]));
        if (!routes.length) break;
      }
    } catch (error) {
      stops.replaceChildren(el("p", { class: "w3-problem", role: "alert" }, error.message));
    } finally {
      if (mine === asked) again.disabled = false;
    }
  }

  function lineCard(r) {
    const problem = el("p", { class: "w3-problem", role: "alert", hidden: true });
    const go = el("button", { type: "button", class: `w3-btn${r.online === false ? "" : " w3-primary"}`, disabled: r.online === null }, r.online === false ? "Yine de dene" : "Bin");
    go.onclick = async () => {
      const clicked = performance.now();
      const trip = { from: here, to: r.city, line: r.line, ship: r.ship };
      go.disabled = true;
      go.textContent = "Bağlanılıyor…";
      problem.hidden = true;
      world.travel.going = true;
      const answer = world.api("/api/gui/travel/embark", { route_id: r.id, boarding: journey.boards(trip) });
      // To a city that has just answered the bus comes at once, and this window waits behind the scene.
      const boarded = r.online && journey.board(trip, clicked, answer);
      try {
        await answer;
      } catch (error) {
        journey.stay();
        world.travel.going = false;
        problem.textContent = travelError(error);
        problem.hidden = false;
        go.disabled = false;
        go.textContent = "Yeniden dene";
        if (!lines.isOpen || !go.isConnected) world.toast(`${r.city}: ${problem.textContent}`, "error", 8000);       // nobody sees this card any more
        return;
      }
      lines.close();
      await (boarded || journey.board(trip, clicked));
      try {
        await journey.leave(trip, r.ms);
      } catch (error) {
        console.warn("journey", error.message);
        world.travel.going = false;
        world.toast(`${r.city} yanıt vermedi, durakta kaldınız.`, "error", 8000);
        endVisit();
        lines.open();
      }
    };
    const about = [r.country, r.city === r.line ? "" : r.line].filter(Boolean).join(" · ");
    return el("article", { class: "w3-line" }, el("i", {}, glyph(r.ship ? "ship" : "bus")),
      el("div", {},
        el("strong", {}, r.city),
        about && el("span", { class: "w3-muted" }, about),
        el("span", { class: `w3-status${r.online ? " w3-on" : ""}` }, r.online === null ? "Kontrol ediliyor" : r.online ? ["Açık", ...r.places.slice(0, 3)].join(" · ") : "Yanıt vermiyor"),
        problem),
      go);
  }

  function lineForm() {
    const name = el("input", { type: "text", placeholder: "Hat adı (örn. İzmir Otobüsü)", "aria-label": "Hat adı", required: true, maxlength: 60 });
    const address = el("input", { type: "text", placeholder: "Şehrin adresi (http://…)", "aria-label": "Şehrin adresi", required: true });
    const vehicle = segment("Araç", [["otobus", "Otobüs"], ["gemi", "Gemi"]], "otobus");
    const problem = el("p", { class: "w3-problem", role: "alert", hidden: true });
    return el("form", {
      class: "w3-line-form", hidden: true, onsubmit: async (e) => {
        e.preventDefault();
        problem.hidden = true;
        try {
          await world.api("/api/gui/travel/routes", { name: name.value.trim(), endpoint: address.value.trim(), vehicle: vehicle.value });
          e.target.reset();
          adder.hidden = true;
          showLines();
        } catch (error) {
          problem.textContent = error.message;
          problem.hidden = false;
        }
      },
    }, name, address, el("div", { class: "w3-row" }, vehicle, el("button", { type: "submit", class: "w3-btn w3-primary" }, "Ekle")), problem);
  }

  // --- a visit -------------------------------------------------------------------------------------------------
  const title = el("span", {}, `Ziyarette: ${here}`);
  const homeButton = el("button", { type: "button", id: "twin3d-return-home-btn", class: "w3-btn", onclick: () => goHome() }, "Eve dön");
  const banner = visit && el("div", { id: "twin3d-visit-banner", class: "w3-visit" }, glyph(visit.vehicle === "gemi" ? "ship" : "bus"), title, homeButton);
  const wayHome = visit && { from: here, to: pretty(visit.origin?.arazi || "Ev"), ship: visit.vehicle === "gemi", home: true };
  async function goHome() {
    if (homeButton.disabled) return;
    homeButton.disabled = true;
    world.travel.going = true;
    await journey.board(wayHome, performance.now());
    world.sync.silent = true;
    world.sync.gone();
    try {
      await world.api("/api/gui/travel/return", {});
      world.sync.end();
      await journey.leave(wayHome, 1500);
    } catch (error) {
      journey.stay();
      homeButton.disabled = world.sync.silent = world.travel.going = false;
      world.toast(error.message, "error");
    }
  }
  if (banner) {
    hud.slots["top-center"].prepend(banner);
    homeButton.onpointerenter = homeButton.onfocus = () => journey.prepare([wayHome]);
  }

  // --- a visit whose city could not be shown: I am at home, and get to know why ----------------------------------
  const notice = !world.remote && world.state.remote_visit ? missed(world.state.remote_visit) : null;
  if (notice) hud.slots["top-center"].prepend(notice);
  function missed(trip) {
    const { city } = routeView({ name: trip.route_name, probe: { identity: trip.remote_identity } });
    const retry = el("button", { type: "button", class: "w3-btn" }, "Yeniden dene");
    retry.onclick = async () => {
      retry.disabled = true;
      retry.textContent = "Bağlanılıyor…";
      try {
        await world.travel.enter({ to: city });
      } catch (error) {
        console.warn("visit", error.message);
        world.toast(`${city} ile yine bağlantı kurulamadı.`, "error");
      }
      retry.disabled = false;
      retry.textContent = "Yeniden dene";
    };
    return el("div", { class: "w3-visit w3-missed", role: "status" }, el("span", {}, `${city} ile bağlantı kurulamadı, kendi şehrinizdesiniz.`),
      retry, el("button", { type: "button", class: "w3-btn", onclick: endVisit }, "Ziyareti bitir"));
  }
  /** Ends a visit while I am at home. The other city hears of it when it can. */
  async function endVisit() {
    if (notice) notice.hidden = true;
    try {
      await world.api("/api/gui/travel/return", {});
      world.state.remote_visit = null;
      window.load?.(null)?.catch(() => {});      // the 2D page tells in which city I am, too
    } catch (error) {
      if (notice) notice.hidden = false;
      world.toast(error.message, "error");
    }
  }

  offs.push(
    input.bind("KeyF", () => panel.toggle(), { label: "Kişi, yer, belge ara" }),
    input.bind("KeyT", () => panel.toggle()),
    bus.on("people", () => { if (panel.isOpen && !list.hidden && !list.contains(document.activeElement)) showPlaces(); }),
    bus.on("layout", () => finder.refresh()),
    bus.on("plan", () => {
      if (!panel.isOpen) return;
      const inList = list.contains(document.activeElement);
      type();
      if (inList) search.focus();
    }),
    bus.on("sync", ({ reason }) => { if (banner && (reason === "expired" || reason === "kicked")) title.textContent = "Ziyaret sona erdi"; }),
    bus.on("items", () => { if (!world.state.remote_visit) notice?.remove(); }),      // ended in another window
    world.interact.on("transit_stop", {
      label: () => (visit ? "Eve dön" : "Yolculuğa çık"),
      run: () => (visit ? goHome() : lines.open()),
    }),
  );

  return {
    panel, lines,
    /** Takes me to a place outdoors: {x, z, yaw}; on foot, or with a curtain if it is far. */
    goOut,
    /** Takes me into a room; if it is far, first to the door of its house. */
    goIn: (roomId) => guide.go(guide.roomGoal(roomId)),
    /** Where I stand when a bus has just brought me home. */
    start: journey.start,
    /** Must a place in the open stay free, because a bus needs it? */
    needs: journey.needs,
    update(dt, now) {
      guide.update(dt);
      journey.update(now);
    },
    dispose() {
      offs.forEach(off => off());
      journey.dispose();
      [panel, lines].forEach((p) => { p.close(); p.el.remove(); });
      button.remove();
      banner?.remove();
      notice?.remove();
    },
  };
}
