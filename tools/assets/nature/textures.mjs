// Makes the picture files of the outdoor ground and bark from CC0 photographs (see CREDITS.md).
// Usage: node nature/textures.mjs <downloads/nature_acg> <out dir>
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const [, , src, out] = process.argv;
const photo = (asset, map) => path.join(src, asset, `${asset}_1K-JPG_${map}.jpg`);

/** Moist earth looks purple in the photograph: it becomes a warm brown, while plants and grey stones stay as they are. */
function warmEarth(rgb) {
  for (let i = 0; i < rgb.length; i += 3) {
    const red = Math.max(0, rgb[i] - rgb[i + 1]);
    rgb[i + 1] += 0.15 * red;
    rgb[i + 2] = Math.max(0, rgb[i + 2] - 0.95 * red);
  }
}

/** Colour picture: resized, saturation and pixels changed, then moved to the wanted mean (sRGB) and contrast. */
async function colour(asset, file, { size, mean, change, saturation = 1, contrast = 1, quality = 64 }) {
  const { data, info } = await sharp(photo(asset, "Color")).resize(size, size, { kernel: "lanczos3" }).modulate({ saturation }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  change?.(data);
  const img = sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
  const { channels } = await sharp(await img.png().toBuffer()).stats();
  const gain = channels.slice(0, 3).map((c, i) => (mean[i] / c.mean) * contrast);
  const offset = channels.slice(0, 3).map((c, i) => mean[i] - gain[i] * c.mean);
  await sharp(await img.png().toBuffer()).linear(gain, offset).webp({ quality, effort: 6 }).toFile(path.join(out, file));
}
async function normal(asset, file, { size, quality = 72 }) {
  await sharp(photo(asset, "NormalGL")).resize(size, size).jpeg({ quality, mozjpeg: true }).toFile(path.join(out, file));
}

await Promise.all([
  colour("Grass004", "grass_c.webp", { size: 768, mean: [96, 116, 58], saturation: 1.02, contrast: 0.92, quality: 58 }),
  colour("Ground003", "soil_c.webp", { size: 768, mean: [112, 100, 68], change: warmEarth, saturation: 0.9, contrast: 0.95, quality: 60 }),
  normal("Ground003", "soil_n.jpg", { size: 512, quality: 66 }),
  colour("Bark009", "bark_c.webp", { size: 768, mean: [156, 149, 121], saturation: 0.72, contrast: 2, quality: 56 }),
  normal("Bark009", "bark_n.jpg", { size: 512, quality: 70 }),
]);
for (const f of ["grass_c.webp", "soil_c.webp", "soil_n.jpg", "bark_c.webp", "bark_n.jpg"]) console.log(f, (fs.statSync(path.join(out, f)).size / 1024).toFixed(0), "KB");
