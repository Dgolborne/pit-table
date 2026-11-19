// Tune pitch strip band on clean cached images.
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { canonFromRGBA } from '../../public/js/featurize.js';
import { pitchFromStrip, setPitchBand } from '../../public/js/embed-core.js';
const meta = JSON.parse(await readFile('public/index/meta.json', 'utf8'));
const cards = JSON.parse(await readFile('public/data/cards.json', 'utf8'));
const canons = [];
for (const [img, ci] of meta.entries.slice(0, 600)) {
  const { data, info } = await sharp(`cache/img/${img}.webp`).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  canons.push([canonFromRGBA(new Uint8ClampedArray(data), info.width, info.height), cards[ci].pitch ?? 0]);
}
for (const [y0, y1] of [[0.03, 0.065]]) {
  setPitchBand(y0, y1); let ok = 0;
  for (const [c, t] of canons) if ((pitchFromStrip(c.data, c.width, c.height).pitch ?? 0) === t) ok++;
  console.log(y0, y1, (ok / canons.length).toFixed(3));
}
