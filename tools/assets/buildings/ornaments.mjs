// Painted ornaments of the palace and the library ("kalem işi" and İznik tiles), drawn as vectors in the Ottoman
// manner: one picture of 1024 x 1024 with a ceiling rose, a tile panel and three strips that repeat sideways.
import sharp from "sharp";
import { random } from "./masonry.mjs";

const C = { cream: "#efe6d0", paper: "#f3f1e8", gold: "#b48a3c", light: "#d9b868", navy: "#24406e", blue: "#2f5f9e", teal: "#2f8a8c", green: "#3f6b4e", red: "#a63f2c", rust: "#8a3b28", ink: "#2a2a30" };
const turn = (n, make, from = 0) => Array.from({ length: n }, (_, i) => `<g transform="rotate(${((i * 360) / n + from).toFixed(3)})">${make(i)}</g>`).join("");
const ring = (r, fill, stroke = "none", w = 0) => `<circle r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${w}"/>`;

/** Tulip-like palmette that points up from the origin. */
const palmette = (h, w, a, b, line = C.ink) => `<g stroke="${line}" stroke-width="${h * 0.025}">
  <path fill="${a}" d="M0 0C${-w * 0.7} ${-h * 0.1} ${-w} ${-h * 0.5} ${-w * 0.55} ${-h * 0.78}C${-w * 0.5} ${-h * 0.55} ${-w * 0.2} ${-h * 0.6} 0 ${-h}C${w * 0.2} ${-h * 0.6} ${w * 0.5} ${-h * 0.55} ${w * 0.55} ${-h * 0.78}C${w} ${-h * 0.5} ${w * 0.7} ${-h * 0.1} 0 0Z"/>
  <path fill="${b}" d="M0 ${-h * 0.1}C${-w * 0.42} ${-h * 0.25} ${-w * 0.36} ${-h * 0.52} 0 ${-h * 0.76}C${w * 0.36} ${-h * 0.52} ${w * 0.42} ${-h * 0.25} 0 ${-h * 0.1}Z"/></g>`;
/** Split leaf ("rumi") that curls to the right. */
const rumi = (s, fill, line = C.ink) => `<path fill="${fill}" stroke="${line}" stroke-width="${s * 0.03}" d="M0 0C${s * 0.1} ${-s * 0.55} ${s * 0.55} ${-s * 0.8} ${s} ${-s * 0.62}C${s * 0.72} ${-s * 0.5} ${s * 0.7} ${-s * 0.3} ${s * 0.86} ${-s * 0.12}C${s * 0.55} ${-s * 0.22} ${s * 0.3} ${-s * 0.12} 0 0Z"/>`;
const flower = (r, petals, a, b) => `${turn(petals, () => `<ellipse cy="${-r * 0.62}" rx="${(r * 2) / petals}" ry="${r * 0.4}" fill="${a}" stroke="${C.ink}" stroke-width="${r * 0.05}"/>`)}${ring(r * 0.3, b, C.ink, r * 0.05)}`;

function rose() {
  const R = 256;
  return `<g transform="translate(256 256)">
    <rect x="-256" y="-256" width="512" height="512" fill="${C.cream}"/>
    ${ring(R - 2, C.gold)}${ring(R - 10, C.navy)}
    ${turn(32, i => `<g transform="translate(0 ${-R + 46})">${palmette(33, 13, i % 2 ? C.red : C.light, i % 2 ? C.light : C.teal)}</g>`)}
    ${ring(R - 48, C.gold)}${ring(R - 54, C.cream)}
    ${turn(16, i => `<g transform="translate(0 ${-R + 104}) rotate(-24)">${rumi(44, i % 2 ? C.teal : C.green)}</g><g transform="translate(0 ${-R + 104}) scale(-1 1) rotate(-24)">${rumi(44, i % 2 ? C.teal : C.green)}</g>`)}
    ${turn(16, () => `<g transform="translate(0 ${-R + 76})">${flower(10, 6, C.red, C.light)}</g>`, 11.25)}
    ${ring(R - 106, C.gold)}${ring(R - 112, C.rust)}
    ${turn(24, i => `<path fill="${i % 2 ? C.light : C.cream}" stroke="${C.ink}" stroke-width="1.4" d="M0 0C-16 -60 -14 -110 0 -138C14 -110 16 -60 0 0Z"/>`)}
    ${ring(84, C.gold)}${ring(79, C.navy)}
    ${turn(12, () => `<g transform="translate(0 -40)">${palmette(34, 13, C.light, C.red)}</g>`)}
    ${ring(40, C.gold)}${ring(36, C.cream)}
    ${turn(8, i => `<path fill="${i % 2 ? C.teal : C.navy}" d="M0 0L-13 -33Q0 -38 13 -33Z"/>`)}
    ${ring(13, C.gold, C.ink, 1.5)}</g>`;
}

/** İznik tiles: an ogival net of serrated leaves with tulips and carnations on white. */
function tiles() {
  const [w, h] = [128, 170.667];
  const cell = `<g>
    <path fill="none" stroke="${C.navy}" stroke-width="7" d="M0 ${-h / 2}C52 ${-h * 0.28} 64 ${-h * 0.12} 64 0C64 ${h * 0.12} 52 ${h * 0.28} 0 ${h / 2}C-52 ${h * 0.28} -64 ${h * 0.12} -64 0C-64 ${-h * 0.12} -52 ${-h * 0.28} 0 ${-h / 2}Z"/>
    <path fill="none" stroke="${C.teal}" stroke-width="2.6" d="M0 ${-h / 2}C52 ${-h * 0.28} 64 ${-h * 0.12} 64 0C64 ${h * 0.12} 52 ${h * 0.28} 0 ${h / 2}C-52 ${h * 0.28} -64 ${h * 0.12} -64 0C-64 ${-h * 0.12} -52 ${-h * 0.28} 0 ${-h / 2}Z"/>
    <g transform="translate(0 34)">${palmette(70, 34, C.blue, C.red, C.navy)}</g>
    <g transform="translate(0 40) rotate(-62)">${rumi(38, C.teal, C.navy)}</g><g transform="translate(0 40) scale(-1 1) rotate(-62)">${rumi(38, C.teal, C.navy)}</g>
    <g transform="translate(-28 -14)">${flower(10, 7, C.red, C.paper)}</g><g transform="translate(28 -14)">${flower(10, 7, C.red, C.paper)}</g>
    <g transform="translate(0 -54)">${flower(9, 6, C.blue, C.red)}</g></g>`;
  let out = `<rect width="512" height="512" fill="${C.paper}"/>`;
  for (let j = -1; j <= 6; j += 1) for (let i = -1; i <= 4; i += 1) out += `<g transform="translate(${i * w + (j % 2 ? w / 2 : 0)} ${(j * h) / 2})">${cell}</g>`;
  for (let i = 0; i <= 4; i += 1) out += `<path d="M${i * w} 0V512M0 ${i * w}H512" stroke="#8d8f8a" stroke-width="1.6" opacity="0.75"/>`;
  return out;
}

/** Waving stem with leaves and blossoms; `n` waves over the width. */
function vine(h, n, ground, stem, a, b, edge) {
  const step = 1024 / n;
  const y = h / 2;
  let path = `M0 ${y}`;
  let parts = "";
  for (let i = 0; i < n * 2; i += 1) {
    const s = i % 2 ? 1 : -1;
    const x = (i * step) / 2;
    path += `q${step / 4} ${s * h * 0.42} ${step / 2} 0`;
    parts += `<g transform="translate(${x + step * 0.12} ${y + s * h * 0.1}) scale(1 ${-s}) rotate(18)">${rumi(h * 0.36, s > 0 ? a : b)}</g>
      <g transform="translate(${x + step * 0.25} ${y - s * h * 0.12}) rotate(${s > 0 ? 0 : 180})">${palmette(h * 0.3, h * 0.11, i % 4 < 2 ? C.red : C.light, C.cream)}</g>`;
  }
  return `<rect width="1024" height="${h}" fill="${ground}"/><path d="${path}" fill="none" stroke="${stem}" stroke-width="${h * 0.035}"/>${parts}
    <rect width="1024" height="${h * 0.075}" fill="${edge}"/><rect y="${h * 0.925}" width="1024" height="${h * 0.075}" fill="${edge}"/>
    <path d="M0 ${h * 0.095}H1024M0 ${h * 0.905}H1024" stroke="${C.ink}" stroke-width="1.5"/>`;
}

/** Eight-pointed stars and crosses in painted timber. */
function stars(h) {
  const s = h / 2;
  const star = (r) => turn(1, () => `<path d="${Array.from({ length: 16 }, (_, i) => { const q = i % 2 ? r * 0.765 : r; const t = (i * Math.PI) / 8; return `${i ? "L" : "M"}${(q * Math.sin(t)).toFixed(2)} ${(-q * Math.cos(t)).toFixed(2)}`; }).join("")}Z"/>`);
  let out = `<rect width="1024" height="${h}" fill="${C.green}"/>`;
  for (let j = -1; j <= 2; j += 1) for (let i = 0; i <= 1024 / s; i += 1) {
    out += `<g transform="translate(${i * s} ${j * s + s / 2})"><g fill="${C.gold}">${star(s * 0.5)}</g><g fill="${(i + j) % 2 ? C.rust : C.navy}">${star(s * 0.44)}</g><g>${flower(s * 0.25, 8, C.cream, C.gold)}</g></g>
      <g transform="translate(${i * s + s / 2} ${j * s})">${ring(s * 0.1, C.light, C.ink, 1.2)}</g>`;
  }
  return out;
}

export async function ornaments(file) {
  const at = (x, y, w, h, body) => `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" overflow="hidden">${body}</svg>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
    ${at(0, 0, 512, 512, rose())}${at(512, 0, 512, 512, tiles())}
    ${at(0, 512, 1024, 128, vine(128, 8, C.cream, C.gold, C.teal, C.green, C.rust))}
    ${at(0, 640, 1024, 128, vine(128, 8, C.navy, C.light, C.teal, C.cream, C.gold))}
    ${at(0, 768, 1024, 256, stars(256))}</svg>`;
  // Old paint: a little uneven and far from pure colours.
  const rnd = random(71);
  const grain = Buffer.from(Uint8ClampedArray.from({ length: 1024 * 1024 }, () => 236 + 32 * (rnd() + rnd() + rnd() - 1.5)));
  const spots = await sharp(grain, { raw: { width: 1024, height: 1024, channels: 1 } }).blur(1.4).toColourspace("srgb").png().toBuffer();
  await sharp(Buffer.from(svg)).removeAlpha().composite([{ input: spots, blend: "multiply" }])
    .modulate({ saturation: 0.86 }).webp({ quality: 82, effort: 6 }).toFile(file);
}
