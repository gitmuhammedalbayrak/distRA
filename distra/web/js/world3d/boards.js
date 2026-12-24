// Face of a task board on the wall: a whiteboard with three columns written in marker and one sticky note per card.

const COLUMNS = [["yapilacak", "Yapılacak", "#ffe27a"], ["yapiliyor", "Yapılıyor", "#a9d3f7"], ["bitti", "Bitti", "#b9e6a8"]];
const HAND = '"Segoe Print", "Bradley Hand", Noteworthy, "Comic Neue", sans-serif';
const W = 1280;
const H = 780;                                 // 1.53 m x 0.93 m on the wall
const PEN = "#26313f";
const NOTES = 6;                               // notes that fit into one column, two abreast
const NOTE = { w: 178, h: 176, x: 24, y: 126, stepX: 194, stepY: 200, lines: 5 };

const letters = (s) => (Intl.Segmenter ? Array.from(new Intl.Segmenter("tr").segment(s), x => x.segment) : Array.from(s));

/** Repeatable number in 0..1 for a text, so that a note keeps its tilt when the board is drawn again. */
export function wobble(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/**
 * Breaks text into lines not wider than `width`; measure(text) gives a width. If more than `max` lines are
 * needed the last one ends with "…".
 */
export function wrapText(text, width, max, measure) {
  const lines = [];
  let line = "";
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    if (measure(line ? `${line} ${word}` : word) <= width) { line = line ? `${line} ${word}` : word; continue; }
    if (line) lines.push(line);
    while (measure(word) > width) {  // one very long word
      const all = letters(word);
      let n = all.length - 1;
      while (n > 1 && measure(all.slice(0, n).join("")) > width) n -= 1;
      if (n < 1) break;
      lines.push(all.slice(0, n).join(""));
      word = all.slice(n).join("");
    }
    line = word;
  }
  if (line) lines.push(line);
  if (lines.length <= max) return lines;
  const last = letters(`${lines[max - 1]} `);
  while (last.length > 1 && measure(`${last.join("").trimEnd()}…`) > width) last.pop();
  return [...lines.slice(0, max - 1), `${last.join("").trimEnd()}…`];
}

/** The cards a column shows; the last place says how many more there are. */
export function shownCards(cards = []) {
  const list = Array.isArray(cards) ? cards.map(String) : [];
  return list.length > NOTES ? { notes: list.slice(0, NOTES - 1), more: list.length - NOTES + 1 } : { notes: list, more: 0 };
}

function sticky(g, text, x, y, color) {
  g.save();
  g.translate(x + NOTE.w / 2, y + NOTE.h / 2);
  g.rotate((wobble(text) - 0.5) * 0.09);
  g.shadowColor = "rgba(20, 28, 40, 0.34)";
  g.shadowBlur = 12;
  g.shadowOffsetX = 3;
  g.shadowOffsetY = 7;
  g.fillStyle = color;
  g.fillRect(-NOTE.w / 2, -NOTE.h / 2, NOTE.w, NOTE.h);
  g.shadowColor = "transparent";
  const light = g.createLinearGradient(0, -NOTE.h / 2, 0, NOTE.h / 2);  // the glued edge lies flat, the lower one curls
  light.addColorStop(0, "rgba(60, 50, 20, 0.12)");
  light.addColorStop(0.16, "rgba(255, 255, 255, 0)");
  light.addColorStop(1, "rgba(255, 255, 255, 0.3)");
  g.fillStyle = light;
  g.fillRect(-NOTE.w / 2, -NOTE.h / 2, NOTE.w, NOTE.h);
  g.fillStyle = PEN;
  g.font = `600 25px ${HAND}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const lines = wrapText(text, NOTE.w - 22, NOTE.lines, (t) => g.measureText(t).width);
  lines.forEach((line, i) => g.fillText(line, 0, (i - (lines.length - 1) / 2) * 31, NOTE.w - 14));
  g.restore();
}

/** Picture of a board. `pano`: card titles by column, `{yapilacak: [], yapiliyor: [], bitti: []}`. */
export function boardTexture(pano = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");
  const sheen = g.createLinearGradient(0, 0, W, H);
  sheen.addColorStop(0, "#f6f7f6");
  sheen.addColorStop(1, "#e9ecec");
  g.fillStyle = sheen;
  g.fillRect(0, 0, W, H);
  const step = W / COLUMNS.length;
  COLUMNS.forEach(([key, title, color], c) => {
    const x = c * step;
    g.strokeStyle = PEN;
    g.lineCap = "round";
    g.lineWidth = 5;
    g.globalAlpha = 0.82;
    if (c) {
      g.beginPath();
      g.moveTo(x, 34);
      g.quadraticCurveTo(x + 5, H / 2, x - 2, H - 40);
      g.stroke();
    }
    g.fillStyle = PEN;
    g.font = `700 46px ${HAND}`;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillText(title, x + step / 2, 72, step - 40);
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(x + 46, 94);
    g.quadraticCurveTo(x + step / 2, 88 + 10 * wobble(title), x + step - 46, 95);
    g.stroke();
    g.globalAlpha = 1;
    const { notes, more } = shownCards(pano?.[key]);
    const place = (i) => [x + NOTE.x + (i % 2) * NOTE.stepX, NOTE.y + Math.floor(i / 2) * NOTE.stepY];
    notes.forEach((text, i) => sticky(g, text, ...place(i), color));
    if (more) {
      const [mx, my] = place(notes.length);
      g.fillStyle = PEN;
      g.font = `700 48px ${HAND}`;
      g.fillText(`+${more}`, mx + NOTE.w / 2, my + NOTE.h / 2 + 16);
    }
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
