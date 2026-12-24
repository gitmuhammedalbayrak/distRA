// Everything on a building that is a picture: the board with its name, small plates, the menu of a café, and what all
// buildings have in common (pictures.js). One picture per building, drawn on a canvas.
import { pretty } from "../hud.js";
import { age, geraniumBlossom, geraniumLeaf, plinthStones, room, roundPanes, shutter, tulipTiles } from "./pictures.js";

const WIDTH = 1024;
const heightOf = (low) => (low ? 576 : 512);  // the stones of the plinth are for the low tier only
const column = (i) => [354 + i * 168, 160, 166, 352];
const REGIONS = {  // a building of stone has tiles instead of a small plate, a café has a menu instead of the last room
  name: [0, 0, 1024, 160], small: [0, 160, 232, 232], tiles: [0, 160, 232, 232], leaf: [2, 396, 112, 112], blossom: [118, 396, 112, 112], shutter: [236, 160, 114, 352],
  outerHead: [0, 396, 190, 114], innerHead: [0, 160, 232, 139],  // of a palace window, which has no flowers and, but for the low tier, no tiles
  smallHead: [0, 512, 107, 64],  // innerHead of the low tier, where a palace has the tiles but needs no stones
  room0: column(0), room1: column(1), room2: column(2), room3: column(3), menu: column(3), stones: [0, 512, 1024, 64],
};
const SERIF = 'Georgia, "Times New Roman", "DejaVu Serif", serif';
const css = (hex) => `#${hex.toString(16).padStart(6, "0")}`;

/** Name as it stands on a board: capitals by Turkish rules. */
const boardText = (name) => pretty(name).toLocaleUpperCase("tr");

/** Draws letters one by one, because not every browser can space them. Returns the width they take. */
function spaced(ctx, text, x, y, gap, paint = true) {
  let at = x;
  for (const ch of text) {
    if (paint) ctx.fillText(ch, at, y);
    at += ctx.measureText(ch).width + gap;
  }
  return at - x - gap;
}

/** Writes text into a box as large as fits; `cut` makes it look carved (light below, shade above). */
function lettering(ctx, text, [x, y, w, h], { color, size, weight = 700, spacing = 0.09, light = "rgba(255,255,255,0.35)", dark = "rgba(0,0,0,0.55)", cut = false }) {
  let px = size;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const fit = () => { ctx.font = `${weight} ${px}px ${SERIF}`; return spaced(ctx, text, 0, 0, px * spacing, false); };
  let wide = fit();
  if (wide > w) { px = Math.max(size * 0.4, (px * w) / wide); wide = fit(); }
  let shown = text;
  while (wide > w && shown.length > 4) { shown = `${shown.replace(/…$/, "").slice(0, -1).trimEnd()}…`; text = shown; wide = fit(); }
  const [x0, y0] = [x + (w - wide) / 2, y + h / 2 + px * 0.35];
  const d = Math.max(1, px * 0.022);
  ctx.fillStyle = cut ? dark : light;
  spaced(ctx, text, x0 - d * 0.7, y0 - d, px * spacing);
  ctx.fillStyle = cut ? light : dark;
  spaced(ctx, text, x0 + d * 0.7, y0 + d, px * spacing);
  ctx.fillStyle = color;
  spaced(ctx, text, x0, y0, px * spacing);
}

function frame(ctx, [x, y, w, h], color, inset, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.strokeRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
}

/** Looks of the name board, one per style. */
const BOARDS = {
  bina(ctx, box, text, c) {
    ctx.fillStyle = css(c.door);
    ctx.fillRect(...box);
    frame(ctx, box, "rgba(226,196,132,0.85)", 11, 3);
    lettering(ctx, text, inset(box, 44, 22), { color: "#ecd9ab", size: 92 });
  },
  kafe(ctx, box, text, c) {
    ctx.fillStyle = css(c.trim);
    ctx.fillRect(...box);
    lettering(ctx, text, inset(box, 20, 10), { color: "#e3bf6c", size: 122, spacing: 0.14 });
  },
  kutuphane(ctx, box, text) {
    ctx.fillStyle = "#d9d5ca";
    ctx.fillRect(...box);
    frame(ctx, box, "rgba(120,112,98,0.8)", 10, 2);
    lettering(ctx, text, inset(box, 40, 20), { color: "#4a4238", size: 88, cut: true });
  },
  saray(ctx, box, text) {
    ctx.fillStyle = "#143a34";
    ctx.fillRect(...box);
    frame(ctx, box, "#c39a45", 9, 5);
    frame(ctx, box, "#c39a45", 20, 1.5);
    for (const side of [0, 1]) {  // eight-pointed rosettes at both ends
      ctx.save();
      ctx.translate(box[0] + (side ? box[2] - 74 : 74), box[1] + box[3] / 2);
      ctx.fillStyle = "#c39a45";
      for (let i = 0; i < 2; i += 1) { ctx.rotate(Math.PI / 4); ctx.fillRect(-24, -24, 48, 48); }
      ctx.fillStyle = "#7c2f24";
      ctx.beginPath(); ctx.arc(0, 0, 15, 0, 7); ctx.fill();
      ctx.restore();
    }
    lettering(ctx, text, inset(box, 128, 18), { color: "#e2bd62", size: 100 });
  },
};
const inset = ([x, y, w, h], p, q) => [x + p, y + q, w - p * 2, h - q * 2];

/** Small round or square picture of a style: the café's hanging sign, otherwise a plate with the house number. */
function smallPlate(ctx, [x, y, w], d) {
  ctx.save();
  ctx.translate(x + w / 2, y + w / 2);
  ctx.scale(w / 352, w / 352);  // the measures below are those of a picture of 352 x 352
  if (d.style === "kafe") {
    ctx.fillStyle = css(d.colours.trim);
    ctx.fillRect(-176, -176, 352, 352);
    ctx.strokeStyle = ctx.fillStyle = "#e3bf6c";
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(0, 0, 155, 0, 7); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 144, 0, 7); ctx.stroke();
    // Tea glass on its saucer, steam above it.
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(-34, -40); ctx.bezierCurveTo(-26, -6, -16, -2, -20, 18); ctx.bezierCurveTo(-24, 42, -16, 58, 0, 58);
    ctx.bezierCurveTo(16, 58, 24, 42, 20, 18); ctx.bezierCurveTo(16, -2, 26, -6, 34, -40); ctx.closePath(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-26, -20); ctx.bezierCurveTo(-18, 0, -14, 2, -17, 20); ctx.bezierCurveTo(-20, 42, -13, 52, 0, 52);
    ctx.bezierCurveTo(13, 52, 20, 42, 17, 20); ctx.bezierCurveTo(14, 2, 18, 0, 26, -20); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 70, 62, 11, 0, 0, 7); ctx.stroke();
    ctx.lineWidth = 5;
    for (const s of [-16, 0, 16]) { ctx.beginPath(); ctx.moveTo(s, -54); ctx.bezierCurveTo(s - 12, -70, s + 12, -82, s, -100); ctx.stroke(); }
  } else {
    ctx.fillStyle = "#17386a";
    ctx.fillRect(-176, -176, 352, 352);
    ctx.strokeStyle = "#e9e6dc";
    ctx.lineWidth = 9;
    ctx.strokeRect(-160, -160, 320, 320);
    lettering(ctx, String(1 + (d.seed % 87)), [-136, -136, 272, 272], { color: "#f3f0e6", size: 210, spacing: 0.02, light: "rgba(0,0,0,0)", dark: "rgba(0,0,0,0)" });
  }
  ctx.restore();
}

/** Blackboard beside the door of the café, written in chalk. */
function menuBoard(ctx, box, seed) {
  const [x, y, w, h] = box;
  ctx.fillStyle = "#262b28";
  ctx.fillRect(x, y, w, h);
  age(ctx, box, seed, 0.7, 34);  // wiped off many times
  ctx.textAlign = "center";
  const line = (text, at, px, color) => {
    ctx.font = `italic 600 ${px}px ${SERIF}`;
    ctx.fillStyle = color;
    ctx.fillText(text, x + w / 2, y + at);
  };
  line("Bugün", 48, 34, "#e8e2cf");
  ctx.strokeStyle = "rgba(226,190,120,0.8)";
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x + 34, y + 62); ctx.quadraticCurveTo(x + w / 2, y + 72, x + w - 34, y + 60); ctx.stroke();
  ["Türk kahvesi", "Demli çay", "Taze simit", "Peynirli börek", "Fırın sütlaç", "Limonata"].forEach((text, i) => line(text, 102 + i * 34, 21, i % 3 === 2 ? "#e6c98c" : "#dcd9cc"));
  line("Afiyet olsun", h - 24, 22, "#a9cdb6");
  age(ctx, box, seed + 5, 0.3, 5);
}

function blank(height) {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, height];
  return { canvas, ctx: canvas.getContext("2d", { willReadFrequently: true }) };
}

let common = null;
/** Canvas with the pictures that all buildings share. */
function commonPictures(low) {
  if (common?.height === heightOf(low)) return common;
  const { canvas, ctx } = blank(heightOf(low));
  for (let i = 0; i < 4; i += 1) room(ctx, REGIONS[`room${i}`], i);
  tulipTiles(ctx, REGIONS.tiles);
  shutter(ctx, REGIONS.shutter);
  geraniumLeaf(ctx, REGIONS.leaf);
  geraniumBlossom(ctx, REGIONS.blossom);
  if (low) plinthStones(ctx, REGIONS.stones);
  common = canvas;
  return common;
}

/**
 * Picture of building `d`: {texture, rooms: how many "room" pictures it has, innerHead: region of the coloured panes,
 * uv(region, u, v), aspect(region)}; u to the right and v up, 0..1.
 */
export function createPrints(d, { anisotropy, low }) {
  const { canvas, ctx } = blank(heightOf(low));
  ctx.drawImage(commonPictures(low), 0, 0);
  BOARDS[d.style](ctx, REGIONS.name, boardText(d.b.name), d.colours);
  age(ctx, REGIONS.name, d.seed % 101);
  const menu = d.style === "kafe";
  if (menu || d.style === "bina") {
    smallPlate(ctx, REGIONS.small, d);
    age(ctx, REGIONS.small, d.seed % 97);
  }
  if (menu) menuBoard(ctx, REGIONS.menu, d.seed % 89);
  const innerHead = low ? "smallHead" : "innerHead";
  if (d.style === "saray") {
    roundPanes(ctx, REGIONS.outerHead, false);
    roundPanes(ctx, REGIONS[innerHead], true);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return {
    texture, rooms: menu ? 3 : 4, innerHead,
    uv(region, u, v) {
      const [x, y, w, h] = REGIONS[region];
      return [(x + 1 + u * (w - 2)) / canvas.width, 1 - (y + 1 + (1 - v) * (h - 2)) / canvas.height];
    },
    aspect: (region) => REGIONS[region][2] / REGIONS[region][3],
  };
}
