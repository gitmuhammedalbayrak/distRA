// Fountain in the wall of the palace ("çeşme"): a stone block with an arched niche, tiles above a slab of marble with the
// tap, and a basin with water. It keeps within 0.25 m of the wall, where nobody can walk.
import { shifted } from "./mesher.js";
import { laid, ledge } from "./fittings.js";
import { crest, nicheLine, roll } from "./portal.js";
import { curve } from "./shapes.js";
import { shadowBoard, tiles, voussoirs } from "./windows.js";
import { paint, shaded } from "./finishes.js";

const SHAPE = { half: 1.02, top: 2.86, out: 0.2, niche: 0.62, spring: 1.62, rise: 0.4 };
const REAR = 0.075;   // back of the niche, just in front of the plinth
const SLAB = 1.12;    // upper edge of the marble
const RIM = [0.52, 0.25, 0.46];  // basin: half width, reach, height

/** f: frame on the ground below the middle of the fountain. */
export function fountain(k, f) {
  const { m, skins } = k;
  const { half: H, top: T, out: P, niche: w } = SHAPE;
  const line = nicheLine(SHAPE);
  const water = paint(0x24403f, 0.04);
  const brass = paint(0xb08a3c, 0.32, 1);

  m.face(f, skins.portal, [[-H, 0], ...[...line].reverse(), [H, 0], [H, T], [-H, T]], [], P);
  m.poly(f, skins.portal, [[-H, 0, 0], [-H, 0, P], [-H, T, P], [-H, T, 0]]);
  m.poly(f, skins.portal, [[H, 0, P], [H, 0, 0], [H, T, 0], [H, T, P]]);
  m.poly(laid(f, T), skins.lead, [[-H, -P, 0], [H, -P, 0], [H, 0, 0], [-H, 0, 0]]);
  m.sweep(f, shaded(skins.portal, 0.88), line, [[0, P], [0, REAR]]);
  roll(k, f, line, P);
  voussoirs(k, shifted(f, 0, SHAPE.spring, P + 0.001), line.slice(1, -1).map(([a, b]) => [a * (1 + 0.13 / w), (b - SHAPE.spring) * 1.3]), 0.17, [skins.voussoir, skins.stone], { count: 13 });
  ledge(k, f, skins.marble, -H, H, T - 0.17, P, [[0, 0], [0.02, 0], [0.02, 0.03], ...curve([0.02, 0.03], [0.08, 0.11]), [0.1, 0.11], [0.1, 0.17], [0, 0.17]]);
  crest(k, shifted(f, 0, T, P + 0.03), H);

  // Tiles in the arch, below them the slab with its moulded edge and the tap.
  tiles(k, f, [[w, SLAB], ...line.slice(1, -1), [-w, SLAB]], REAR, 0.25);
  m.poly(f, skins.marble, [[-w, 0, REAR], [w, 0, REAR], [w, SLAB, REAR], [-w, SLAB, REAR]]);
  m.box(f, skins.marble, -w, w, SLAB - 0.03, SLAB + 0.025, REAR, REAR + 0.03, { faces: "FTB", bevel: 0.01 });
  const tap = shifted(f, 0, 0.84, REAR);
  m.lathe(tap, skins.marble, [0, 0, 0], [[0.15, 0], [0.14, 0.014], [0.1, 0.018], [0.085, 0.008], [0, 0.008]], { segments: k.detail ? 20 : 8, axis: "c" });
  m.lathe(tap, brass, [0, 0, 0], [[0.04, 0.008], [0.034, 0.02], [0, 0.024]], { segments: 10, axis: "c" });
  m.tube(tap, brass, [[0, 0, 0.02], [0, 0.006, 0.07], [0, -0.004, 0.095], [0, -0.035, 0.105]], [0.014, 0.013, 0.013, 0.015], { sides: 7, caps: true });
  m.tube(tap, brass, [[0, 0.01, 0.055], [0, 0.045, 0.055]], 0.007, { sides: 5 });
  m.tube(tap, brass, [[-0.032, 0.045, 0.055], [0.032, 0.045, 0.055]], 0.008, { sides: 5, caps: true });

  // Basin: moulded front with returns, rim, and the water a hand below it.
  const [a, c, h] = RIM;
  ledge(k, f, skins.marble, -a, a, 0, c - 0.03, [[0.03, 0], [0.03, 0.09], [0.01, 0.12], [0, 0.15], [0, h - 0.13], ...curve([0, h - 0.13], [0.03, h - 0.07]), [0.03, h - 0.01], [0.02, h]]);
  const [l, near] = [a - 0.07, c - 0.07];
  const rim = laid(f, h);
  m.face(rim, skins.marble, [[-a - 0.02, -c + 0.01], [a + 0.02, -c + 0.01], [a + 0.02, -REAR], [-a - 0.02, -REAR]], [[[-l, -near], [-l, -REAR - 0.01], [l, -REAR - 0.01], [l, -near]]], 0);
  m.sweep(rim, shaded(skins.marble, 0.8), [[-l, -near], [l, -near], [l, -REAR - 0.01], [-l, -REAR - 0.01]], [[0, 0], [0, -0.07]].reverse(), { closed: true });
  m.poly(laid(f, h - 0.06), water, [[-l, -near, 0], [l, -near, 0], [l, -REAR, 0], [-l, -REAR, 0]]);
  shadowBoard(k, f, -a, a, 0, h - 0.02, c - 0.05);
  shadowBoard(k, f, -H, -w, 0, T - 0.03, P - 0.04);
  shadowBoard(k, f, w, H, 0, T - 0.03, P - 0.04);
  shadowBoard(k, f, -w, w, SHAPE.spring + SHAPE.rise, T - 0.03, P - 0.04);
}
