// Controls of the view from above: which floor is shown, with or without roofs and high walls.

export function createTopView(world) {
  const { bus, core, hud, plan, player } = world;
  const view = window.__distraTwinView;
  const offs = [];
  let bar = null;

  const highest = () => Math.max(1, ...plan.buildings.map(b => b.floors.length)) - 1;

  function apply() {
    const top = player.camMode === "topdown";
    const last = highest();
    const floor = Math.min(last, view.activeTopFloor || 0);
    view.activeTopFloor = floor;
    const cutaway = view.wallViewMode !== "full";
    for (const { buildings, items } of world.town.sets) {
      buildings.setView({ mode: top ? "top" : "walk", floor, cutaway, roof: view.hideRoof === false });
      items.setView({ floor: top && view.hideRoof !== false ? floor : null, cutaway });
    }
    core.renewShadows();
    hud.crosshair.hidden = top;
    if (!bar) return;
    bar.hidden = !top;
    label.textContent = `Kat ${floor + 1}`;
    down.disabled = floor === 0;
    up.disabled = floor >= last;
    walls.setPressed(view.wallViewMode !== "full");
    roof.setPressed(view.hideRoof === false);
  }
  const floorOf = (roomId) => plan.rooms[roomId]?.floorIndex ?? 0;
  /** Shows the floor on which I am. */
  function follow() {
    const floor = floorOf(player.roomId);
    if (player.camMode !== "topdown" || floor === (view.activeTopFloor || 0)) return;
    view.activeTopFloor = floor;
    apply();
  }
  const step = (d) => { view.activeTopFloor = Math.max(0, Math.min(highest(), (view.activeTopFloor || 0) + d)); apply(); };

  bar = document.createElement("div");
  bar.className = "w3-topbar";
  hud.slots["top-center"].prepend(bar);
  const into = (b) => { bar.append(b); return b; };
  const label = Object.assign(document.createElement("span"), { id: "hud-floor-label", className: "w3-muted" });
  const down = into(hud.button({ id: "hud-floor-down", icon: "down", title: "Bir kat aşağı", onClick: () => step(-1) }));
  bar.append(label);
  const up = into(hud.button({ id: "hud-floor-up", icon: "up", title: "Bir kat yukarı", onClick: () => step(1) }));
  const walls = into(hud.button({ id: "hud-cutaway-btn", icon: "cut", title: "Duvarları kes", onClick: () => { view.wallViewMode = view.wallViewMode === "full" ? "cutaway" : "full"; apply(); } }));
  const roof = into(hud.button({ id: "hud-roof-btn", icon: "home", title: "Çatıyı göster", onClick: () => { view.hideRoof = view.hideRoof === false; apply(); } }));
  into(hud.button({ icon: "person", title: "Yürüyüşe dön", key: "U", onClick: () => player.setCamMode(player.settings.camera) }));

  offs.push(bus.on("cam", ({ mode }) => {
    if (mode === "topdown") view.activeTopFloor = floorOf(player.roomId);
    apply();
  }), bus.on("plan", apply), bus.on("room", ({ roomId, previous }) => { if (player.top.follow && floorOf(roomId) !== floorOf(previous)) follow(); }));
  apply();

  return {
    /** Floor shown from above. */
    get floor() { return view.activeTopFloor || 0; },
    /** Is this room (null: outdoors) on screen? From above, the floors over the chosen one are hidden. */
    shows(roomId) {
      return player.camMode !== "topdown" || view.hideRoof === false || (plan.rooms[roomId]?.floorIndex ?? 0) <= (view.activeTopFloor || 0);
    },
    apply, follow,
    dispose() { offs.forEach(off => off()); bar.remove(); },
  };
}
