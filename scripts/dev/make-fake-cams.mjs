#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

function parseArgs(argv) {
  const args = { index: 'public/index', out: 'test-results/fakecams', players: 4, seed: 11 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--index') args.index = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--players') args.players = parseInt(argv[++i], 10);
    else if (a === '--seed') args.seed = parseInt(argv[++i], 10);
  }
  return args;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

const W = 1280;
const H = 720;
const CARD_W = 230;
const CARD_H = 321;
const Y = 200;
const ANGLES = [-4, 0, 5];
const PALETTE = ['#1d3b2a', '#2a1d3b', '#3b2a1d', '#1d2a3b', '#333333', '#2b3b1d'];

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  const indexDir = path.resolve(root, args.index);
  const outDir = path.resolve(root, args.out);
  fs.mkdirSync(outDir, { recursive: true });

  const metaPath = path.join(indexDir, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const entries = meta.entries;

  const manifest = [];

  for (let p = 0; p < args.players; p++) {
    const rng = mulberry32(args.seed + p * 1000);

    // pick 3 distinct random entries
    const idxs = new Set();
    while (idxs.size < 3) idxs.add(Math.floor(rng() * entries.length));
    const picked = [...idxs].map(i => entries[i]);

    // background color
    const [br, bg, bb] = hexToRgb(PALETTE[p % PALETTE.length]);

    // noise buffer
    const noiseBuf = Buffer.alloc(W * H * 3);
    for (let i = 0; i < W * H; i++) {
      const r = Math.max(0, Math.min(255, br + Math.round((rng() * 2 - 1) * 12)));
      const g = Math.max(0, Math.min(255, bg + Math.round((rng() * 2 - 1) * 12)));
      const b = Math.max(0, Math.min(255, bb + Math.round((rng() * 2 - 1) * 12)));
      noiseBuf[i * 3] = r;
      noiseBuf[i * 3 + 1] = g;
      noiseBuf[i * 3 + 2] = b;
    }

    const bgImg = sharp(noiseBuf, { raw: { width: W, height: H, channels: 3 } });
    const layers = []; // sharp keeps only the last .composite() call, so collect layers

    const cards = [];
    for (let k = 0; k < 3; k++) {
      const [image, cardIndex] = picked[k];
      const imgPath = path.resolve(root, 'cache', 'img', `${image}.webp`);
      if (!fs.existsSync(imgPath)) throw new Error(`Missing image: ${imgPath}`);

      let card = sharp(imgPath).resize(CARD_W, CARD_H, { fit: 'fill' }).ensureAlpha();
      const angle = ANGLES[k];
      card = card.rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } });

      const rotated = await card.toBuffer({ resolveWithObject: true });
      const rw = rotated.info.width;
      const rh = rotated.info.height;

      const x = 140 + k * 370;
      const y = Y;

      const buf = rotated.data;
      layers.push({ input: buf, left: Math.round(x), top: Math.round(y) });

      const cx = x + rw / 2;
      const cy = y + rh / 2;
      cards.push({ image, cardIndex, nx: cx / W, ny: cy / H });
    }

    const pngPath = path.join(outDir, `p${p}.png`);
    await bgImg.composite(layers).png().toFile(pngPath);

    const y4mPath = path.join(outDir, `p${p}.y4m`);
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-loop', '1',
      '-i', `p${p}.png`,
      '-t', '2',
      '-r', '10',
      '-pix_fmt', 'yuv420p',
      `p${p}.y4m`
    ], { cwd: outDir });

    manifest.push({ player: p, y4m: path.resolve(y4mPath), cards });
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Wrote ${manifest.length} fake cam videos to ${outDir}`);
}

main().catch(e => { console.error(e); process.exit(1); });
