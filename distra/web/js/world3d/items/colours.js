// The colours of what nobody placed. One strong colour runs through a room: the carpet has it, curtains and work chairs
// repeat it or stay neutral. Where sofas and beds already bring two, it is one of theirs. Pure logic without three.js.
import { oneOf } from "./plane.js";

const STRONG = ["bordo", "lacivert", "zumrut"];
const CLOTH = /^(koltuk|yatak|sandalye-ofis)/;
const CARPETS = { saray: STRONG, bina: ["bordo", "lacivert", "altin"], kafe: ["altin", "bordo"], kutuphane: ["zumrut", "bordo"] };
const CURTAINS = { saray: ["altin", "bordo", "altin"], bina: ["beyaz", "mese"], kafe: ["beyaz"], kutuphane: ["beyaz"] };
const CHAIRS = { saray: STRONG, bina: ["lacivert"], kafe: [], kutuphane: STRONG };

/** room: {id, frame, things}; the finish of its carpets, curtains and work chairs: {carpet, curtain, chair}. */
export function coloursOf({ id, frame: { style }, things }) {
  const cloth = STRONG.filter(c => things.some(t => t.data && t.finish === c && CLOTH.test(t.model)));
  const own = oneOf(CARPETS[style], id, "dye");
  const carpet = cloth.length < 2 || !STRONG.includes(own) || cloth.includes(own) ? own : oneOf(cloth, id, "dye");
  const curtain = oneOf(CURTAINS[style], id, "curtain");
  return {
    carpet,
    curtain: STRONG.includes(curtain) && curtain !== carpet ? "altin" : curtain,
    chair: CHAIRS[style].includes(carpet) ? carpet : "antrasit",
  };
}
