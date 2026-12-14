// Split out of world3d.js (#44). Native ES module: no build step.

export function makeLabelSprite(text, color) {
  const c = document.createElement("canvas");
  c.width = 320; c.height = 72;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(10,14,22,0.85)";
  ctx.fillRect(4, 8, 312, 56);
  ctx.strokeStyle = color || "#5eead4";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 8, 312, 56);
  ctx.fillStyle = "#f1f5f9";
  ctx.font = "bold 22px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text.slice(0, 22), 160, 36);
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sp.scale.set(3.4, 0.78, 1);
  return sp;
}

export function makeHumanoid(opts) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: opts.skin || 0xf1c27d, roughness: 0.7 });
  const shirt = new THREE.MeshStandardMaterial({ color: opts.shirt || 0x2563eb, roughness: 0.7 });
  const pants = new THREE.MeshStandardMaterial({ color: opts.pants || 0x1e293b, roughness: 0.8 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0x0f172a });
  const hair = new THREE.MeshStandardMaterial({ color: opts.hair || 0x291d14 });

  const legL = new THREE.Group();
  const lMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pants);
  lMesh.position.y = -0.36;
  const sL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.26), shoe);
  sL.position.set(0, -0.72, -0.04);
  legL.add(lMesh, sL);
  legL.position.set(-0.12, 0.78, 0);

  const legR = new THREE.Group();
  const rMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pants);
  rMesh.position.y = -0.36;
  const sR = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.26), shoe);
  sR.position.set(0, -0.72, -0.04);
  legR.add(rMesh, sR);
  legR.position.set(0.12, 0.78, 0);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.58, 0.24), shirt);
  torso.position.y = 1.08;

  const armL = new THREE.Group();
  const aL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.14), shirt);
  aL.position.y = -0.24;
  const hL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.12), skin);
  hL.position.y = -0.52;
  armL.add(aL, hL);
  armL.position.set(-0.31, 1.32, 0);

  const armR = new THREE.Group();
  const aR = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.14), shirt);
  aR.position.y = -0.24;
  const hR = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.12), skin);
  hR.position.y = -0.52;
  armR.add(aR, hR);
  armR.position.set(0.31, 1.32, 0);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), skin);
  head.position.y = 1.56;
  const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.1, 0.30), hair);
  hairTop.position.y = 1.71;
  const eyeMat = new THREE.MeshBasicMaterial({ color: opts.isAgent ? 0x5eead4 : 0x0f172a });
  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.02), eyeMat);
  eyeL.position.set(-0.07, 1.58, -0.145);
  const eyeR = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.02), eyeMat);
  eyeR.position.set(0.07, 1.58, -0.145);

  g.add(legL, legR, torso, armL, armR, head, hairTop, eyeL, eyeR);
  g.userData.limbs = { legL, legR, armL, armR, torso };
  return g;
}

export const PERSON_STYLES = {
  agent: { shirt: 0x059669, color: "#10b981", suffix: "(Aktif)" },
  human: { shirt: 0x2563eb, color: "#60a5fa", suffix: "" },
  visitor: { shirt: 0xea580c, color: "#fb923c", suffix: "(Misafir)" }
};

export function makeChatBubbleSprite(actor, text) {
  const c = document.createElement("canvas");
  c.width = 420;
  c.height = 112;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(15, 23, 42, 0.94)";
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 4;
  ctx.fillRect(6, 6, 408, 86);
  ctx.strokeRect(6, 6, 408, 86);
  ctx.fillStyle = "#5eead4";
  ctx.font = "bold 19px sans-serif";
  ctx.fillText(String(actor || "misafir").slice(0, 24) + ":", 18, 32);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "20px sans-serif";
  ctx.fillText(String(text || "").slice(0, 34), 18, 66);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(3.2, 0.88, 1);
  return sp;
}

/** Agents, people and visitors standing in rooms. */
export function createPeople({ scene, agentAvatars }) {
  function addAgentPerson(ax, ay, az, agentName, targetId, roomBounds, actorKind = "agent") {
    const style = PERSON_STYLES[actorKind] || PERSON_STYLES.agent;
    const isAgent = !PERSON_STYLES[actorKind] || actorKind === "agent";
    const ag = makeHumanoid({ shirt: style.shirt, pants: 0x1e293b, hair: 0x0f172a, isAgent });
    ag.userData.limbs.torso.userData = isAgent
      ? { kind: "agent", targetId, label: `AI Personel: ${agentName}` }
      : { kind: "person", targetId, label: `${actorKind === "visitor" ? "Misafir" : "Kişi"}: ${agentName}` };
    ag.userData.actor = agentName;
    ag.userData.actorKind = actorKind;
    const lbl = makeLabelSprite(`${agentName} ${style.suffix}`.trim(), style.color);
    lbl.scale.set(2.1, 0.48, 1);
    lbl.position.y = 2.15;
    ag.add(lbl);
    ag.position.set(ax, ay, az);
    ag.userData.patrol = {
      baseX: ax, baseY: ay, baseZ: az,
      minX: roomBounds.minX + 0.6, maxX: roomBounds.maxX - 0.6,
      minZ: roomBounds.minZ + 0.6, maxZ: roomBounds.maxZ - 0.6,
      targetX: ax, targetZ: az,
      timer: Math.random() * 3
    };
    scene.add(ag);
    agentAvatars.push(ag);
    return ag.userData.limbs.torso;
  }
  return { addAgentPerson };
}
