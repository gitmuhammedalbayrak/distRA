// Things that take both hands, a fishing rod and a sheet of paper. The clips only raise the arms; here the hands are
// brought to the thing after the pose is worked out. All in the space of the model.
import { axesQuat, axisQuat, ease, mulQuat, norm } from "./math.js";
import { bendFingers, inReach, moveHand, moveTip, thingOf, tipOf } from "./hands.js";

/** Rod against the feet: `side` to the right, `up`, `ahead` = its end; it rises by `lift`. */
export const ROD = { side: 0.1, up: 0.98, ahead: 0.36, lift: 0.86 };
const GRIP = [{ along: 0.27, roll: 0.9, slant: 0 }, { along: 0.1, roll: 0.35, slant: 0.4 }];    // left, right
const FIST = [1, 1.25, 0.7, 0.05];
const PALM = 0.085;            // from the wrist to the middle of the palm

/** Sheet: its middle against the chest, half its width, how high the hands hold it, how far the fingers point up. */
const SHEET = { up: -0.1, ahead: 0.36, half: 0.105, grip: -0.055, slant: 0.8 };
const FLAT = [0.02, -0.06, -0.06, 0];
const WEB = 0.048;             // from the wrist to the paper between thumb and fingers
const THUMB = 0.016;           // of its bones, above the middle of the curled sheet

const t = new Float32Array(8);

/** share = how far a sheet is held up, at = its middle and rotation. */
export const makeSheet = () => ({ share: 0, at: new Float32Array(7) });

/**
 * Both hands on a fishing rod: the right one at its end, the left one below the reel. The thumbs lie towards the
 * tip; the rod crosses the right palm at an angle, so that the wrist need not bend much.
 */
export function gripRod(me, pose, dt) {
  me.rod += ((me.mode === "fish" && me.stage === "stand" ? 1 : 0) - me.rod) * ease(6, dt);
  if (me.rod < 0.003) return;
  const { rig } = me.set;
  const { scale } = me;
  const s = Math.sin(ROD.lift), c = Math.cos(ROD.lift);
  for (let side = 0; side < 2; side += 1) {
    const { along, roll, slant } = GRIP[side];
    const out = side ? -1 : 1;
    // y out of the palm: to the rod's other side and up; x along the fingers; z along the rod
    const yx = -out * Math.cos(roll), yy = c * Math.sin(roll), yz = -s * Math.sin(roll);
    let zx = 0, zy = -out * s, zz = -out * c;
    let xx = yy * zz - yz * zy, xy = yz * zx - yx * zz, xz = yx * zy - yy * zx;
    const ax = zx, ay = zy, az = zz;
    zx = zx * Math.cos(slant) - xx * Math.sin(slant); zy = zy * Math.cos(slant) - xy * Math.sin(slant); zz = zz * Math.cos(slant) - xz * Math.sin(slant);
    xx = xx * Math.cos(slant) + ax * Math.sin(slant); xy = xy * Math.cos(slant) + ay * Math.sin(slant); xz = xz * Math.cos(slant) + az * Math.sin(slant);
    axesQuat(t, 0, yx, yy, yz, zx, zy, zz);
    const x = -ROD.side / scale - xx * PALM - yx * 0.03;
    const y = (ROD.up + s * along) / scale - xy * PALM - yy * 0.03;
    const z = (ROD.ahead + c * along) / scale - xz * PALM - yz * 0.03;
    bendFingers(me.set, pose, side, me.rod, FIST);
    moveHand(rig, pose, side ? rig.bone.armR : rig.bone.armL, t, x, y, z, me.rod);
  }
}

/** A sheet of paper in front of the chest, turned to the eyes: fingers behind it, thumbs on it. */
export function holdSheet(me, pose, dt) {
  const { sheet, stage } = me;
  const on = thingOf(me) === "page" && !inReach(me.plan) && (stage === "stand" || stage === "seated");
  sheet.share += ((on ? 1 : 0) - sheet.share) * ease(6, dt);
  if (sheet.share < 0.003) return;
  const { rig } = me.set;
  const { wp } = pose;
  const chest = rig.bone.chest * 3, head = rig.bone.head * 3;
  const { at } = sheet;
  at[0] = wp[chest]; at[1] = wp[chest + 1] + SHEET.up; at[2] = wp[chest + 2] + SHEET.ahead;
  // n: from the paper to the eyes, u: up the paper, away from the reader
  let nx = wp[head] - at[0], ny = wp[head + 1] + 0.09 - at[1], nz = wp[head + 2] + 0.08 - at[2];
  let size = norm(nx, ny, nz);
  nx /= size; ny /= size; nz /= size;
  let ux = -nx * nz, uy = -ny * nz, uz = 1 - nz * nz;
  size = norm(ux, uy, uz);
  ux /= size; uy /= size; uz /= size;
  axesQuat(at, 3, ux, uy, uz, nx, ny, nz);
  const c = Math.cos(SHEET.slant), s = Math.sin(SHEET.slant);
  for (let side = 0; side < 2; side += 1) {
    const out = side ? -1 : 1;
    // f: along the fingers, inwards and up the paper; the thumb is on the upper side
    const rx = (uy * nz - uz * ny) * out, ry = (uz * nx - ux * nz) * out, rz = (ux * ny - uy * nx) * out;
    const fx = rx * c + ux * s, fy = ry * c + uy * s, fz = rz * c + uz * s;
    axesQuat(t, 0, nx, ny, nz, fy * nz - fz * ny, fz * nx - fx * nz, fx * ny - fy * nx);
    const x = at[0] - rx * SHEET.half + ux * SHEET.grip - fx * WEB;
    const y = at[1] - ry * SHEET.half + uy * SHEET.grip - fy * WEB;
    const z = at[2] - rz * SHEET.half + uz * SHEET.grip - fz * WEB;
    const arm = side ? rig.bone.armR : rig.bone.armL;
    const thumb = arm + 3;
    bendFingers(me.set, pose, side, sheet.share, FLAT);
    axisQuat(t, 4, 0, 0, 1, 0.3 * sheet.share);
    mulQuat(pose.q, thumb * 4, pose.q, thumb * 4, t, 4);
    moveHand(rig, pose, arm, t, x, y, z, sheet.share);
    // the thumb comes down on the paper
    const tip = tipOf(pose, thumb);
    const above = (tip[0] - at[0]) * nx + (tip[1] - at[1]) * ny + (tip[2] - at[2]) * nz;
    moveTip(rig, pose, thumb, nx, ny, nz, (THUMB - above) * sheet.share);
  }
}
