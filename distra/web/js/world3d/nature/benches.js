// Places to sit outdoors, in the same form as the seats of the furniture (items.js), and the bodies a click hits.

const PEOPLE = [-0.42, 0.42];       // along the bench
const WAITING = [-1, -0.35, 0.3];   // in the bus shelter

export function createBenches(world, site) {
  const group = new THREE.Group();
  group.name = "benches";
  const seats = [];
  const hitTargets = [];
  const invisible = new THREE.MeshBasicMaterial();

  /** places: x of each person; hips, front: z of the hips and of the feet before sitting down; all in metres of the bench. */
  function bench(name, at, turn, { places, hips, front, height, size, middle }) {
    const y = site.heightAt(at.x, at.z);
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const spot = (lx, lz) => ({ x: at.x + lx * c + lz * s, z: at.z - lx * s + lz * c });
    const own = places.map((x, i) => {
      // A person at yaw 0 looks along -z, a bench at turn 0 along +z.
      const seat = {
        id: `bank-${name}:${i}`, itemId: `bank-${name}`, roomId: null, ...spot(x, hips), y, yaw: turn + Math.PI, height, kind: "sofa", desk: false, deskId: null,
        approach: spot(x, front), label: "Bank",
      };
      seats.push(seat);
      return seat.id;
    });
    const hit = new THREE.Mesh(new THREE.BoxGeometry(...size), invisible);
    hit.position.set(at.x, y + size[1] / 2, at.z);
    hit.rotation.y = turn;
    hit.translateX(middle[0]);
    hit.translateZ(middle[1]);
    hit.visible = false;
    hit.userData.target = { kind: "koltuk", id: `bank-${name}`, label: "Bank", roomId: null, seats: own };
    hitTargets.push(hit);
    group.add(hit);
  }

  site.benches.forEach((b, i) => bench(i, b, b.turn, { places: PEOPLE, hips: -0.02, front: 0.72, height: 0.435, size: [1.75, 0.95, 0.7], middle: [0, 0] }));
  // On the stone rings people look away from the tree.
  site.rings.filter(r => r.seat).forEach((r, i) => {
    const hips = r.r - 0.24;
    for (let k = 0; k < 6; k += 1) bench(`cinar${i}-${k}`, r, (k / 3) * Math.PI, { places: [0], hips, front: r.r + 0.42, height: r.top + 0.005, size: [1.2, 0.5, 0.45], middle: [0, hips] });
  });
  // The shelter is open towards -z, so its bench is turned round.
  bench("durak", site.stop, Math.PI, { places: WAITING.map(x => -x), hips: -0.36, front: 0.3, height: 0.45, size: [2.1, 0.7, 0.45], middle: [0.35, -0.36] });
  return { group, seats, hitTargets, dispose() { group.children.forEach(m => m.geometry.dispose()); invisible.dispose(); } };
}
