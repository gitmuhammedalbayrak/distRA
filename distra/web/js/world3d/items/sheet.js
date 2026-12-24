// One big picture with the small pictures of the furniture on it: screens, papers, backs of books, paintings, clock
// faces. With it a room needs a single mesh for all of them and for everything that has no picture at all.

const FIELDS = 4;       // in a row, as many rows
const SIZE = 512;       // pixels of a field
const EDGE = 8;         // around each picture, in its own colours: seen from afar the neighbours would shine in

export function createSheet(anisotropy) {
  const canvas = document.createElement("canvas");
  const width = canvas.width = canvas.height = FIELDS * SIZE;
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, SIZE, SIZE);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;                       // the pictures of assets.js are already upside down
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  const frames = new Map();

  return {
    texture,
    /** A white place for things without a picture. Places are [u, v, width, height] in texture coordinates. */
    blank: [SIZE / 2 / width, SIZE / 2 / width, 0, 0],
    /** The place of a picture, which is put on the sheet when it is asked for the first time; null if the sheet is full. */
    frameOf(image) {
      if (!frames.has(image)) {
        const field = frames.size + 1;
        if (field === FIELDS * FIELDS) return null;
        const x = (field % FIELDS) * SIZE;
        const y = Math.floor(field / FIELDS) * SIZE;
        const scale = Math.min(1, (SIZE - 2 * EDGE) / Math.max(image.width, image.height));
        const w = Math.round(image.width * scale);
        const h = Math.round(image.height * scale);
        pen.drawImage(image, x, y, w + 2 * EDGE, h + 2 * EDGE);
        pen.clearRect(x + EDGE, y + EDGE, w, h);
        pen.drawImage(image, x + EDGE, y + EDGE, w, h);
        texture.needsUpdate = true;
        frames.set(image, [x + EDGE, y + EDGE, w, h].map(v => v / width));
      }
      return frames.get(image);
    },
    dispose() { texture.dispose(); },
  };
}
