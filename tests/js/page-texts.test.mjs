// What other people write (their names, the names of their things, the papers they bring) is text in our page and never
// markup: a script in this page could do everything the owner of the city can, up to commands in the terminal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const EVIL = `"'><img src=x onerror=steal()>`;
const written = [];
/** A page element that has everything and remembers the HTML that is put into it. */
function element() {
  const own = { style: {}, dataset: {}, value: "", children: [], isConnected: true };
  const lists = new Set(["querySelectorAll"]), elements = new Set(["querySelector", "closest", "appendChild", "firstElementChild", "parentElement"]);
  return new Proxy(function () {}, {
    set(_, key, value) { if (key === "innerHTML") written.push(String(value)); own[key] = value; return true; },
    get(_, key) {
      if (key === "insertAdjacentHTML") return (where, html) => written.push(String(html));
      if (key === "classList") return { add() {}, remove() {}, toggle() {}, contains: () => false };
      if (lists.has(key)) return () => [];
      if (elements.has(key)) return key.endsWith("ment") ? own[key] ??= element() : () => element();
      return key in own ? own[key] : () => {};
    },
  });
}
const byId = new Map();
const document = {
  createElement: element, addEventListener() {}, execCommand() {}, querySelectorAll: () => [], querySelector: () => null, body: element(),
  getElementById(id) { if (!byId.has(id)) byId.set(id, element()); return byId.get(id); },
};
const answers = { "/api/gui/state": { ancestors: [], children: [], allowed: [] } };
const page = vm.createContext({
  document, console, URLSearchParams, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, alert() {}, confirm: () => true,
  addEventListener() {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} }, location: { search: "", href: "http://here/", origin: "http://here" },
  fetch: async (url) => ({ ok: true, json: async () => answers[String(url).split("?")[0]] || {} }),
});
page.window = page;
const run = (code) => vm.runInContext(code, page);
for (const name of ["paper", "evrak_desk", "resmi_desk", "muhasebe_desk", "gorev_panosu", "desktop", "staff", "social"]) {
  run(readFileSync(new URL(`../../distra/web/js/${name}.js`, import.meta.url), "utf8"));
}

/** Runs the code; the HTML that it writes. */
async function html(code, given) {
  written.length = 0;
  page.given = JSON.parse(JSON.stringify(given ?? null));
  await run(code);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(written.length, "nothing has been drawn");
  return written;
}
const isText = (list, where) => list.forEach(h => assert.ok(!h.includes("<img") && !h.includes(`"'>`), `${where}: ${h.slice(Math.max(0, h.search(/<img|"'>/) - 90), h.search(/<img|"'>/) + 60)}`));

test("the page shows the names and words of other people as text", async () => {
  const node = { id: "n1", node_type: "evrak", name: EVIL, owner: EVIL, metadata: { paper_v1: true, doc_kind: EVIL } };
  const state = {
    viewer_actor: "ayla", current: { id: "m1", node_type: "masa", name: EVIL }, ancestors: [{ id: "r", node_type: "oda", name: EVIL }], allowed: ["evrak"],
    children: [node, { ...node, node_type: "klasor", metadata: {} }], recent_agent_outputs: [{ id: "o", owner: EVIL, name: EVIL, content: EVIL }],
    sovereignty: { ulke: EVIL, arazi: EVIL, beylik: EVIL }, world_map: [], room_furniture: [{ id: "m1", node_type: "masa", name: EVIL }],
    sessions: [{ actor: EVIL, actor_kind: "visitor" }], board: [{ actor: EVIL, kind: EVIL, content: EVIL }],
    audit: [{ actor: EVIL, action: "create", details: `evrak:${EVIL}` }],
  };
  isText(await html("render(given)", state), "page");
  isText(await html("showObjectMenu(1, 1, given)", node), "menu");
  answers["/api/gui/models"] = { models: [EVIL] };
  answers["/api/gui/staff"] = { staff: [{ name: EVIL, title: EVIL, model: EVIL, oda_path: EVIL, masa_name: EVIL, task_prompt: EVIL }] };
  isText(await html("loadStaffView()"), "staff");
});

test("the 2D page tells in which city one is; if that city does not answer one stays at home until one asks for it again", async () => {
  const city = (visit) => ({
    viewer_actor: "ayla", current: null, ancestors: [], allowed: [], children: [], world_map: [], sovereignty: { ulke: "turkiye", arazi: "disk0", beylik: "ofis" },
    remote_visit: visit && { route_name: EVIL, endpoint: "http://there", arrived_at: "1", ...visit },
  });
  const box = () => written.filter(h => h.includes("Şehir (Kök Yönetim)")).at(-1);
  isText(await html("render(given)", city({ active: true })), "visit");
  assert.match(box(), /ziyaretindesiniz\. Bu şehrin odalarını 3B dünyada gezebilirsiniz\./);
  await html("render(given)", city(null));
  assert.doesNotMatch(box(), /ziyaret/);
  const { createElement } = document;
  const closed = async (visit) => {
    const made = [];
    document.createElement = () => made[made.push(element()) - 1];
    await html("render(given)", { ...city(visit), world_map: [{ name: "kafe", floors: [{ rooms: [{ id: "r1", name: "salon" }] }] }] });
    document.createElement = createElement;
    return made.filter(e => String(e.className).startsWith("arch-room")).map(e => e.disabled);
  };
  assert.deepEqual([await closed({ active: true }), await closed({ active: false }), await closed(null)], [[true], [false], [false]], "the rooms of another city are not here");

  const { fetch } = page;
  const asked = [], alerts = [];
  let reachable = false, visiting = true;
  page.alert = (text) => alerts.push(text);
  page.fetch = async (url) => {
    asked.push(url.replace(/[?&]actor=[^&]*/, ""));
    if (url === "/api/gui/travel/return") visiting = false;
    return { ok: true, json: async () => (url.includes("/state") ? city(visiting ? { active: reachable && !url.includes("home=1") } : null) : {}) };
  };
  try {
    isText(await html("load(null)"), "home");
    assert.match(box(), /ama o şehre bağlanılamadı\. Kendi şehriniz gösteriliyor\./);
    reachable = true;
    await html("load(null)");
    assert.match(box(), /bağlanılamadı/, "nobody is taken there by a click on something at home");
    reachable = false;
    await byId.get("visit-again-btn").onclick();
    assert.match(box(), /bağlanılamadı/);
    assert.deepEqual(alerts, ["O şehre yine bağlanılamadı."]);
    reachable = true;
    await byId.get("visit-again-btn").onclick();
    assert.match(box(), /ziyaretindesiniz\./);
    assert.deepEqual(asked, ["/api/gui/state", "/api/gui/state&home=1", "/api/gui/state", "/api/gui/state"]);
    reachable = false;
    await html("load(null)");
    await byId.get("visit-end-btn").onclick();
    assert.doesNotMatch(box(), /ziyaret/);
    assert.equal(alerts.length, 1);
  } finally {
    page.fetch = fetch;
    page.alert = () => {};
  }
});

test("during a visit the 2D page works at home, and there one has one's own name", async () => {
  const city = { viewer_actor: "ayla@izmir", local_actor: "ayla", current: null, ancestors: [], allowed: [], children: [], world_map: [], remote_visit: { active: true } };
  const { fetch } = page;
  const asked = [], called = [];
  page.fetch = async (url) => { asked.push(url); return { ok: true, json: async () => city }; };
  page.callTo = (name) => called.push(name);
  run(`var EventSource = function () { this.addEventListener = (kind, hear) => { this[kind] = hear; }; this.close = () => {}; };
    var realPeer = _ensureRtcPeer; _ensureRtcPeer = async (name) => callTo(name)`);
  try {
    await html("render(given)", city);
    assert.deepEqual([run("state.actor"), byId.get("actor-label").textContent], ["ayla", "ayla"]);
    await run('load("__root__")');
    assert.match(asked[0], /actor=ayla$/);
    // In the room over there one is called otherwise, and somebody else may be the "ayla" of that city.
    run('socialState.travel = { active: true, actor: "ayla@izmir", remote_oda: { id: "r1" } }; _mountChatVoicePanel()');
    document.getElementById("chat-remote-chk").checked = true;
    document.getElementById("chat-room-id").value = "r1";
    run('chatVoiceState.eventSource.voice_state({ data: \'{"voice_states":{"ayla":{},"ayla@izmir":{}}}\' })');
    await byId.get("voice-mic-toggle").onclick();
    assert.deepEqual(called, ["ayla"], "one does not call oneself");
    const silenced = (name) => run(`chatVoiceState.eventSource.moderation({ data: '{"target_actor":"${name}","action":"mute"}' }); !chatVoiceState.micOn`);
    assert.deepEqual([silenced("ayla"), silenced("ayla@izmir")], [false, true]);
  } finally {
    run("_closeRealtimeConnections(); _ensureRtcPeer = realPeer; EventSource = undefined; socialState.travel = null");
    page.fetch = fetch;
  }
});

test("a new thing comes to the place that one sees, also at the start, when one has chosen none", async () => {
  const { fetch } = page;
  const sent = [];
  let current = { id: "main", node_type: "masa", name: "main" };
  page.fetch = async (url, given) => {
    if (given?.body) sent.push([url, JSON.parse(given.body)]);
    return { ok: true, json: async () => ({ current, ancestors: [], allowed: [], children: [], world_map: [], trace: [] }) };
  };
  page.prompt = () => "Yeni";
  document.getElementById("ollama-task").value = "Bak";
  try {
    await run("load()");
    for (const what of ["createItem('evrak')", "createItem('klasor')", 'document.getElementById("run-ollama-btn").onclick()']) await run(what);
    current = null;
    await run('load("__root__")');
    await run("createItem('ulke')");
  } finally {
    page.fetch = fetch;
    delete page.prompt;
  }
  assert.deepEqual(sent.map(([url, body]) => [url, "parent_id" in body ? body.parent_id : body.current_node_id]),
    [["/api/gui/evrak", "main"], ["/api/gui/create", "main"], ["/api/gui/run-ollama", "main"], ["/api/gui/create", null]]);
});

test("the page of journeys says that the visited city does not answer", async () => {
  const visit = (items) => html("socialState.travel = given.travel; socialState.remoteItems = given.items; renderSocialView()", { travel: { active: true, route_name: EVIL, endpoint: EVIL }, items });
  const away = await visit(null);
  isText(away, "journeys");
  assert.match(away.join(""), /O şehirden şu anda yanıt alınamıyor/);
  assert.match((await visit([])).join(""), /İzinli öğe yok veya boş/);

  Object.assign(page, { visitMissed: true, render3DTwin() {} });
  byId.get("travel-enter-3d-btn").onclick();
  assert.equal(page.visitMissed, false, "whoever goes to look at that city asks for it again");
});

test("a paper that lies at home can be handed to the desks at home, also during a visit", async () => {
  const { fetch } = page;
  const land = (name) => [{ name, floors: [{ rooms: [{ name: "salon", masas: [{ id: name, name: "main" }] }] }] }];
  page.fetch = async (url) => ({ ok: true, json: async () => ({ world_map: land(url.includes("home=1") ? "ofis" : "kafe") }) });
  try {
    assert.deepEqual([...await run("evrakDesks()")].map(desk => [...desk]), [["ofis", "Ofis · Salon · Ana masa"]]);
  } finally {
    page.fetch = fetch;
  }
});

test("a paper from another city cannot bring markup or scripts", async () => {
  const evrak = { id: "e1", name: EVIL, owner: EVIL };
  const text = [{ text: EVIL, bold: true, footnote: "" }, { footnote: EVIL }];
  const cover = { cover: { title: EVIL, paper_size: EVIL, period: EVIL, binding: EVIL } };
  const words = { ...Object.fromEntries(["sender", "recipient", "subject", "body", "date", "signer", "signed_at", "signed_by", "address", "message", "location", "agenda", "stamp", "content", "closing", "salutation", "return_address"].map(k => [k, EVIL])),
    participants: [EVIL], attachments: [EVIL], decisions: [{ id: EVIL, topic: EVIL, decision: EVIL, owner: EVIL }], signatures: [{ actor: EVIL, signed_at: EVIL }], items: [{ id: EVIL, text: EVIL, label: EVIL, result: EVIL, note: EVIL }] };
  const papers = {
    renderDocumentView: { cover: { title: EVIL }, header: EVIL, footer: EVIL, flow: { number: EVIL, approvals: [{ kind: "imza", actor: EVIL }] }, page_setup: { paper_size: EVIL },
      blocks: [{ type: "heading", level: EVIL, align: EVIL, runs: text }, { type: "paragraph", align: EVIL, runs: text }, { type: "list", items: [text] },
        { type: "table", role: EVIL, header: true, rows: [[EVIL], [EVIL]] }, { type: "table", role: "muhur", rows: [[EVIL]] }] },
    renderWorkbookView: { sheets: [{ name: EVIL, cells: { A1: { value: EVIL, display: EVIL, style: { align: EVIL } } } }] },
    renderLeafView: { cover: { title: EVIL, paper_size: EVIL }, ruling: EVIL, leaf_no: EVIL, margin_mm: EVIL, content: EVIL },
    renderRegisterBook: { cover: { title: EVIL }, columns: [EVIL], rows: [{ [EVIL]: EVIL }] },
    renderZarfView: { cover: { zarf_yuzu: { sol_ust: [EVIL, EVIL, EVIL], orta: [EVIL, EVIL], sag_ust: [EVIL] } }, boyut: EVIL, durum: EVIL, zimmet: [{ at: EVIL, islem: EVIL, kimden: EVIL, kimde: EVIL }] },
    renderLetterView: { ...cover, ...words }, renderEnvelopeView: { ...cover, ...words }, renderPostcardView: { ...cover, ...words }, renderPetitionView: { ...cover, ...words },
    renderMinutesView: { ...cover, ...words }, renderChecklistView: { ...cover, ...words },
  };
  for (const [name, doc] of Object.entries(papers)) isText(await html(`${name}(document.createElement("div"), given[0], given[1])`, [evrak, doc]), name);
  const drawn = await html('renderDocumentView(document.createElement("div"), given[0], given[1])', [evrak, { blocks: [{ type: "heading", level: 2, align: "center", runs: [{ text: "Rapor" }] }] }]);
  assert.match(drawn.join(""), /<h3 data-block="0" style="text-align:center">Rapor<\/h3>/, "what a paper may have is still there");
});
