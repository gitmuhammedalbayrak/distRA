import test from "node:test";
import assert from "node:assert/strict";
import { createDeskModal } from "../../distra/web/js/world3d/desk.js";
import { createCompanionModal } from "../../distra/web/js/world3d/companion.js";

function mockDocument(t) {
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, { style: {}, children: [] });
    return elements.get(id);
  }
  globalThis.document = { getElementById };
  t.after(() => { delete globalThis.document; });
  return getElementById;
}

test("desk opens at the seat, forwards the remote visit and releases the seat on exit", async t => {
  const byId = mockDocument(t);
  const deskModal = byId("twin3d-desk-modal");
  let seat, request;
  globalThis.state = { actor: "user" };
  globalThis.api = async (url, options) => {
    if (url === "/api/gui/terminal") request = JSON.parse(options.body);
    return {};
  };
  t.after(() => { delete globalThis.state; delete globalThis.api; });
  const desk = createDeskModal({
    dom: {}, deskModal, remoteVisit: { active: true }, setSeat: pos => { seat = pos; },
  });
  const sitPos = { x: 1, y: 0, z: 2 };
  await desk.openDeskModal({ userData: { targetId: "desk", sitPos } });
  assert.equal(seat, sitPos);
  assert.equal(deskModal.style.display, "block");
  assert.deepEqual(request, { node_id: "desk", actor: "user", cmd: "help", remote: true });
  byId("stand-up-btn").onclick();
  assert.equal(seat, null);
  assert.equal(deskModal.style.display, "none");
});

test("companion controls change the follow state read by the scene", t => {
  const byId = mockDocument(t);
  const companion = createCompanionModal({ dom: {} });
  assert.equal(companion.isFollowing(), true);
  byId("comp-dismiss-btn").onclick();
  assert.equal(companion.isFollowing(), false);
  byId("comp-follow-btn").onclick();
  assert.equal(companion.isFollowing(), true);
});

test("agent report fields are rendered as text", async t => {
  const byId = mockDocument(t);
  const report = {owner: "QA <team>", name: "check & verify.txt", content: "<b>literal</b>"};
  globalThis.api = async () => ({ recent_agent_outputs: [report] });
  t.after(() => { delete globalThis.api; });
  document.createElement = () => ({
    style: {}, children: [], append(...items) { this.children.push(...items); },
  });
  const list = byId("comp-status-list");
  list.appendChild = item => list.children.push(item);
  const modal = createCompanionModal({dom: {}});
  await modal.openAgentGreetModal(report.owner);
  const [owner, , title, body] = list.children[0].children;
  assert.equal(owner.textContent, report.owner);
  assert.equal(title, "check & verify");
  assert.equal(body.textContent, report.content);
});
