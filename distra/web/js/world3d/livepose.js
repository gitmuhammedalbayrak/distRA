// Live positions inside a room (#47). Native ES module: no build step.
//
// Sends our own position about 8 times a second while we stand in a room (only when it changed, plus a
// keep-alive every 2 s), and listens to the room's event stream for everyone else's. Positions travel
// in room-local metres so host and visitor agree regardless of how each builds the scene.

const SEND_INTERVAL_MS = 125;
const KEEPALIVE_MS = 2000;

export function createLivePose({ playerRig, getYaw, roomAtPlayer, roomLayoutMeta, presenceAvatars, remoteVisit, viewerActor }) {
  const remote = !!(remoteVisit && remoteVisit.active);
  let es = null;
  let streamRoom = null;
  let last = null;
  let lastSentAt = 0;
  let busy = false;
  const stats = { sent: 0, received: 0 };

  function onPose(ev) {
    let p;
    try { p = JSON.parse(ev.data); } catch (_) { return; }
    if (!p || !p.actor || p.actor === viewerActor) return;
    stats.received += 1;
    const meta = roomLayoutMeta[p.room_id];
    const entry = presenceAvatars.get(`${p.room_id}|${p.actor}`);
    if (!meta || !entry) return;
    entry.group.userData.live = { x: meta.rx + p.x, z: meta.rz + p.z, yaw: p.yaw, at: performance.now() };
  }

  function onSnapshot(ev) {
    let snap;
    try { snap = JSON.parse(ev.data); } catch (_) { return; }
    Object.values((snap && snap.poses) || {}).forEach(p => onPose({ data: JSON.stringify({ ...p, room_id: snap.room_id }) }));
  }

  function openStream(roomId) {
    if (streamRoom === roomId) return;
    if (es) { es.close(); es = null; }
    streamRoom = roomId;
    if (!roomId || typeof EventSource === "undefined") return;
    const actor = (typeof state !== "undefined" && state.actor) || viewerActor || "";
    es = new EventSource(`/api/gui/realtime/events?room_id=${encodeURIComponent(roomId)}&actor=${encodeURIComponent(actor)}&remote=${remote ? "1" : "0"}`);
    es.addEventListener("pose", onPose);
    es.addEventListener("snapshot", onSnapshot);
  }

  async function tick() {
    if (busy || document.hidden) return;
    const roomId = roomAtPlayer();
    openStream(roomId);
    if (!roomId) return;
    const meta = roomLayoutMeta[roomId];
    const pose = { x: playerRig.position.x - meta.rx, y: playerRig.position.y - meta.ry, z: playerRig.position.z - meta.rz, yaw: getYaw() };
    const now = performance.now();
    const moved = !last || last.room !== roomId || Math.hypot(pose.x - last.x, pose.z - last.z) > 0.02 || Math.abs(pose.yaw - last.yaw) > 0.02;
    if (!moved && now - lastSentAt < KEEPALIVE_MS) return;
    busy = true;
    try {
      await fetch("/api/gui/pose", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: roomId, actor: (typeof state !== "undefined" && state.actor) || viewerActor, remote, ...pose }),
      });
      last = { room: roomId, ...pose };
      lastSentAt = now;
      stats.sent += 1;
    } catch (_) {
      // Network blips are expected; the next tick tries again.
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, SEND_INTERVAL_MS);
  function stop() {
    clearInterval(timer);
    if (es) es.close();
    es = null;
  }
  return { stop, stats };
}

/** Move an avatar toward its last live pose with exponential smoothing; returns true if it is live. */
export function followLivePose(ag, dt, nowMs) {
  const live = ag.userData.live;
  if (!live || nowMs - live.at > 5000) return false;
  const k = 1 - Math.exp(-dt * 10);
  const dx = live.x - ag.position.x;
  const dz = live.z - ag.position.z;
  ag.position.x += dx * k;
  ag.position.z += dz * k;
  let dy = live.yaw - ag.rotation.y;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  ag.rotation.y += dy * k;
  const limbs = ag.userData.limbs;
  if (limbs) {
    const w = Math.hypot(dx, dz) > 0.05 ? Math.sin(nowMs * 0.01) * 0.5 : 0;
    limbs.legL.rotation.x = w;
    limbs.legR.rotation.x = -w;
    limbs.armL.rotation.x = -w * 0.6;
    limbs.armR.rotation.x = w * 0.6;
  }
  return true;
}
