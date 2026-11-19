// Dev probe: recognize the PITCH-zone top card of a matseq scene. Usage: node probe-scene.mjs s2
import * as T from '@huggingface/transformers';
import sharp from 'sharp';
import cvModule from '@techstark/opencv-js';
import { readFile } from 'node:fs/promises';
import { loadModel } from '../../public/js/featurize.js';
import { CardIndex, recognizeAt, confidence } from '../../public/js/match.js';
import { zoneCenter, zoneToVideo, ZONES } from '../../public/js/mat.js';

const cv = await (async () => { let m = cvModule; if (m instanceof Promise) m = await m; else if (!m.Mat) await new Promise((r) => { m.onRuntimeInitialized = r; }); return m; })();
const scene = process.argv[2] || 's2';
const man = JSON.parse(await readFile('test-results/matseq/manifest.json', 'utf8'));
const cards = JSON.parse(await readFile('public/data/cards.json', 'utf8'));
const index = await CardIndex.load((n) => readFile('public/index/' + n).then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
const model = await loadModel(T);
const { data, info } = await sharp(`test-results/matseq/${scene}.png`).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const img = { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
const mat = { tl: man.matTL, br: man.matBR };
const [nx, ny] = zoneCenter(mat, 'pitch');
const z = zoneToVideo(mat, ZONES.pitch);
const cardW = (z.x1 - z.x0) * info.width;
const r = await recognizeAt({ cv, model, index }, img, nx * info.width, ny * info.height, { detect: { cardW } });
console.log('quad', JSON.stringify(r.det.quad.map((p) => p.map(Math.round))), r.det.method, 'rot', r.rotation, 'cardW', Math.round(cardW));
console.log('strip pitch', JSON.stringify(r.pitch), 'conf', confidence(r.results).toFixed(2));
for (const x of r.results.slice(0, 4)) console.log(' ', cards[x.cardIndex].name, 'pitch', cards[x.cardIndex].pitch, x.image, x.score.toFixed(3));
await sharp(Buffer.from(r.canon.data), { raw: { width: r.canon.width, height: r.canon.height, channels: 4 } }).png().toFile('test-results/probe-canon.png');
