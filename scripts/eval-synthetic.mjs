// scripts/eval-synthetic.mjs
import * as T from '@huggingface/transformers';
import sharp from 'sharp';
import cvModule from '@techstark/opencv-js';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';

import { loadModel, CANON_W, CANON_H } from '../public/js/featurize.js';
import { CardIndex, recognizeAt, confidence } from '../public/js/match.js';
import { detectBoxes, pickBox } from '../public/js/card-boxes.js';
import { sleeveCard, lighting, glare, randomQuad } from './lib/augment.mjs';
import { loadRealBackgrounds, cloneBackground, relightCard, webcamDegrade } from './lib/real-scene.mjs';

const __filename = url.fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// OpenCV init
const cv = await (async () => {
  let m = cvModule;
  if (m instanceof Promise) m = await m;
  else if (!m.Mat) await new Promise(r => { m.onRuntimeInitialized = r; });
  return m;
})();

// CLI parsing
function parseArgs(argv) {
  const args = { index: 'public/index', n: 200, seed: 3, distractors: 2, saveFails: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--index') args.index = argv[++i];
    else if (a === '--n') args.n = parseInt(argv[++i], 10);
    else if (a === '--seed') args.seed = parseInt(argv[++i], 10);
    else if (a === '--distractors') args.distractors = parseInt(argv[++i], 10);
    else if (a === '--save-fails') args.saveFails = argv[++i];
    else if (a === '--hard') args.hard = true;
    else if (a === '--real') args.real = argv[++i];
    else if (a === '--owner') args.owner = true;
    else if (a === '--norm') args.norm = true;
    else if (a === '--oracle-quad') args.oracleQuad = true;
    else if (a === '--yolo') args.yolo = argv[++i];
    else if (a === '--size-hint') args.sizeHint = true;
    else if (a === '--alts') args.alts = true;
    else if (a === '--k') args.k = parseInt(argv[++i], 10);
    else if (a === '--insets') args.insets = argv[++i].split(',').map(Number);
  }
  return args;
}

const args = parseArgs(process.argv);

// Seeded RNG mulberry32
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(args.seed);
function rand(min, max) { return min + rng() * (max - min); }
function randInt(min, max) { return Math.floor(rand(min, max + 1)); }

// Load cards.json
const cardsBuf = await readFile(path.join(ROOT, 'public/data/cards.json'));
const cards = JSON.parse(cardsBuf.toString('utf-8'));

// Load index
const indexDir = path.resolve(ROOT, args.index);
const index = await CardIndex.load(name =>
  readFile(path.join(indexDir, name)).then(b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
);

// Optional learned card detector (YOLO ONNX)
const ort = args.yolo ? (await import('onnxruntime-node')).default : null;
const yoloSession = args.yolo ? await ort.InferenceSession.create(path.resolve(ROOT, args.yolo)) : null;

// Load model
const model = await loadModel(T);

// Scene dimensions
const SW = 1280, SH = 720;
const realBgs = args.real ? await loadRealBackgrounds(path.resolve(ROOT, args.real), SW, SH) : null;

function buildPlaymat() {
  const baseR = randInt(30, 120), baseG = randInt(30, 120), baseB = randInt(30, 120);
  const f1x = rand(0.005, 0.02), f1y = rand(0.005, 0.02), p1 = rand(0, Math.PI * 2);
  const f2x = rand(0.005, 0.02), f2y = rand(0.005, 0.02), p2 = rand(0, Math.PI * 2);
  const f3x = rand(0.005, 0.02), f3y = rand(0.005, 0.02), p3 = rand(0, Math.PI * 2);
  const data = new Uint8ClampedArray(SW * SH * 4);
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const i = (y * SW + x) * 4;
      const n1 = 25 * Math.sin(f1x * x + f1y * y + p1);
      const n2 = 25 * Math.sin(f2x * x + f2y * y + p2);
      const n3 = 25 * Math.sin(f3x * x + f3y * y + p3);
      const noise = (rng() - 0.5) * 20; // ±10
      data[i] = baseR + n1 + n2 + n3 + noise;
      data[i + 1] = baseG + n1 + n2 + n3 + noise;
      data[i + 2] = baseB + n1 + n2 + n3 + noise;
      data[i + 3] = 255;
    }
  }
  return data;
}

function computeCorners(cx, cy, cw, ch, angleDeg) {
  const a = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(a), sinA = Math.sin(a);
  // Unrotated corners relative to center: TL(-cw/2,-ch/2), TR(cw/2,-ch/2), BR(cw/2,ch/2), BL(-cw/2,ch/2)
  const corners = [
    [-cw / 2, -ch / 2],
    [cw / 2, -ch / 2],
    [cw / 2, ch / 2],
    [-cw / 2, ch / 2]
  ];
  return corners.map(([dx, dy]) => {
    const rx = dx * cosA - dy * sinA;
    const ry = dx * sinA + dy * cosA;
    // Perspective jitter ±6% of cw
    const jx = (rng() - 0.5) * 0.12 * cw;
    const jy = (rng() - 0.5) * 0.12 * cw;
    return [cx + rx + jx, cy + ry + jy];
  });
}

async function loadCardImage(imageName) {
  const imgPath = path.join(ROOT, 'cache/img', imageName + '.webp');
  const raw = await sharp(imgPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.data.length), width: raw.info.width, height: raw.info.height };
}

function pasteCard(sceneData, cardImg, corners) {
  // Use cv.getPerspectiveTransform + cv.warpPerspective
  const srcMat = new cv.Mat(cardImg.height, cardImg.width, cv.CV_8UC4);
  srcMat.data.set(cardImg.data);

  const dstMat = new cv.Mat(SH, SW, cv.CV_8UC4);
  dstMat.data.fill(0); // transparent

  const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, cardImg.width - 1, 0, cardImg.width - 1, cardImg.height - 1, 0, cardImg.height - 1]);
  const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flat());

  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  cv.warpPerspective(srcMat, dstMat, M, new cv.Size(SW, SH), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));

  // Alpha composite over scene
  for (let i = 0; i < SW * SH * 4; i += 4) {
    const a = dstMat.data[i + 3] / 255;
    if (a > 0) {
      sceneData[i] = dstMat.data[i] * a + sceneData[i] * (1 - a);
      sceneData[i + 1] = dstMat.data[i + 1] * a + sceneData[i + 1] * (1 - a);
      sceneData[i + 2] = dstMat.data[i + 2] * a + sceneData[i + 2] * (1 - a);
      sceneData[i + 3] = 255;
    }
  }

  srcPts.delete();
  dstPts.delete();
  M.delete();
  srcMat.delete();
  dstMat.delete();
}

function placeDistractors(targetCx, targetCy, ch, K) {
  const placed = [];
  for (let k = 0; k < K; k++) {
    let ok = false;
    for (let attempt = 0; attempt < 50 && !ok; attempt++) {
      const cx = rand(20, SW - 20);
      const cy = rand(20, SH - 20);
      // Check distance from target and other distractors
      const distTarget = Math.hypot(cx - targetCx, cy - targetCy);
      if (distTarget < 1.15 * ch) continue;
      let tooClose = false;
      for (const [px, py] of placed) {
        if (Math.hypot(cx - px, cy - py) < 1.15 * ch) { tooClose = true; break; }
      }
      if (!tooClose) {
        placed.push([cx, cy]);
        ok = true;
      }
    }
    if (!ok) return null; // impossible
  }
  return placed;
}

async function main() {
  const n = args.n;
  const K = args.distractors;
  const results = [];
  const failures = [];

  for (let s = 0; s < n; s++) {
    // 1. Pick target row
    const r = randInt(0, index.meta.entries.length - 1);
    const image = index.meta.entries[r][0];
    const cardIndex = index.meta.entries[r][1];
    const truthName = cards[cardIndex].name;
    const truthPitch = cards[cardIndex].pitch;

    // 2. Build playmat scene
    const bg = realBgs ? realBgs[randInt(0, realBgs.length - 1)] : null;
    const sceneData = bg ? cloneBackground(bg, rng) : buildPlaymat();

    // 3. Card dimensions and placement
    const cw = bg ? rand(75, 135) : rand(150, 230);
    const ch = cw * 88 / 63;
    const margin = 20;
    const cx = rand(margin + cw / 2, SW - margin - cw / 2);
    const cy = rand(margin + ch / 2, SH - margin - ch / 2);

    let angle = rand(-12, 12);
    if (rng() < 0.3) angle += 180;
    if (rng() < 0.1) angle += 90;

    // Hard mode: sleeved (70%), any angle, stronger perspective. Sleeve grows the physical card.
    let targetImg = await loadCardImage(image);
    let sleeved = false;
    if (args.hard && rng() < 0.7) { targetImg = sleeveCard(targetImg, rng); sleeved = true; }
    let detW = cw, detH = ch;
    let targetCorners;
    if (args.hard) {
      const scale = sleeved ? 1.07 : 1;
      detW = cw * scale; detH = ch * scale;
      const q = randomQuad(cx, cy, detW, detH, rng, { anyAngle: true, persp: 0.08 });
      targetCorners = q.corners; angle = q.angle;
    } else {
      targetCorners = computeCorners(cx, cy, cw, ch, angle);
    }
    if (bg) targetImg = relightCard(targetImg, bg.profile, cx, cy, rng);
    pasteCard(sceneData, targetImg, targetCorners);

    // Distractors
    const distractorPositions = bg ? null : placeDistractors(cx, cy, ch, K);
    if (distractorPositions) {
      for (const [dcx, dcy] of distractorPositions) {
        let dr;
        do { dr = randInt(0, index.meta.entries.length - 1); } while (dr === r);
        const dImage = index.meta.entries[dr][0];
        const dCw = cw * rand(0.95, 1.05);
        const dCh = dCw * 88 / 63;
        const dAngle = rand(-12, 12);
        const dCorners = computeCorners(dcx, dcy, dCw, dCh, dAngle);
        let dImg = await loadCardImage(dImage);
        if (args.hard && rng() < 0.7) dImg = sleeveCard(dImg, rng);
        pasteCard(sceneData, dImg, dCorners);
      }
    }

    // 4. Degrade
    let degradedData;
    if (bg) {
      // Real scene: optional sleeve/light glare, then phone/webcam stream softness, downscale, JPEG and noise.
      const glared = rng() < 0.35 ? glare({ data: sceneData, width: SW, height: SH }, rng).data : sceneData;
      degradedData = (await webcamDegrade(glared, SW, SH, rng, { owner: !!args.owner })).data;
    } else {
      const brightness = rand(0.75, 1.2);
      const contrast = rand(0.85, 1.15);
      const sigma = rand(0.4, 1.4);

      // Apply brightness/contrast to sceneData
      for (let i = 0; i < sceneData.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          let v = sceneData[i + c];
          v = (v - 128) * contrast + 128;
          v *= brightness;
          sceneData[i + c] = Math.max(0, Math.min(255, v));
        }
      }

      // Hard mode: realistic lighting (temperature, gamma, exposure, uneven light, noise) + specular glare.
      let finalScene = sceneData;
      if (args.hard) {
        const lit = glare(lighting({ data: sceneData, width: SW, height: SH }, rng), rng);
        finalScene = lit.data;
      }

      // Gaussian blur via cv
      const srcMat = new cv.Mat(SH, SW, cv.CV_8UC4);
      srcMat.data.set(finalScene);
      const ksize = 0; // auto
      cv.GaussianBlur(srcMat, srcMat, new cv.Size(ksize, ksize), sigma, sigma, cv.BORDER_DEFAULT);

      // JPEG roundtrip via sharp
      const jpg = await sharp(Buffer.from(srcMat.data), { raw: { width: SW, height: SH, channels: 4 } })
        .jpeg({ quality: randInt(55, 80) })
        .toBuffer();
      const jpegBuf = await sharp(jpg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

      degradedData = new Uint8ClampedArray(jpegBuf.data.buffer, jpegBuf.data.byteOffset, jpegBuf.data.length);
      srcMat.delete();

    }

    // 5. Point
    const px = cx + rand(-0.2 * cw, 0.2 * cw);
    const py = cy + rand(-0.2 * cw, 0.2 * cw);

    // 6. Recognize
    const sceneObj = { data: degradedData, width: SW, height: SH };
    const box = yoloSession ? pickBox(await detectBoxes(ort, yoloSession, sceneObj), px, py) : null;
    const res = await recognizeAt({ cv, model, index }, sceneObj, px, py, { detect: args.sizeHint ? { cardW: args.hard ? detW : cw } : {}, alts: !!args.alts, normalize: !!args.norm, search: { k: args.k ?? 5 }, oracleCorners: args.oracleQuad ? targetCorners : undefined, box, ...(args.insets ? { insets: args.insets } : {}) });

    // 7. Evaluate
    const top1Correct = cards[res.results[0].cardIndex].name === truthName;
    const top5Correct = res.results.slice(0, 5).some(r => cards[r.cardIndex].name === truthName);
    const pitchOk = truthPitch === undefined || res.pitch.pitch === truthPitch;
    const matchPitch = cards[res.results[0].cardIndex].pitch;
    const pitchMatchOk = truthPitch === undefined || matchPitch === truthPitch;
    const combined = res.pitch.pitch ?? matchPitch;
    const pitchCombOk = truthPitch === undefined || combined === truthPitch;

    results.push({
      s,
      sleeved,
      bg: bg ? bg.name : null,
      top1: top1Correct,
      top5: top5Correct,
      cornerErr: Math.max(...targetCorners.map(t => Math.min(...res.det.quad.map(q => Math.hypot(q[0] - t[0], q[1] - t[1]))))) / (args.hard ? detW : cw),
      rank: res.results.findIndex(x => cards[x.cardIndex].name === truthName),
      pitchOk,
      pitchMatchOk,
      pitchCombOk,
      method: res.det.method,
      areaRatio: polyArea(res.det.quad) / polyArea(targetCorners),
      ms: res.ms,
      conf: confidence(res.results),
      truthName,
      predName: cards[res.results[0].cardIndex].name,
      score: res.results[0].score,
    });

    if (!top1Correct) {
      failures.push({ canon: res.canon, s, image, px: Math.round(px), py: Math.round(py), rot: res.rotation, angle: Math.round(angle), truthName, predName: cards[res.results[0].cardIndex].name, score: res.results[0].score, method: res.det.method, sceneData: degradedData });
    }
  }

  // Summary
  const top1Count = results.filter(r => r.top1).length;
  const top5Count = results.filter(r => r.top5).length;
  const pitchOkCount = results.filter(r => r.pitchOk).length;
  const quadCount = results.filter(r => r.method === 'quad').length;
  const msSorted = results.map(r => r.ms).sort((a, b) => a - b);
  const avgMs = msSorted.reduce((a, b) => a + b, 0) / n;
  const p50Ms = msSorted[Math.floor(n * 0.5)];
  const p95Ms = msSorted[Math.min(n - 1, Math.floor(n * 0.95))];

  const correctResults = results.filter(r => r.top1);
  const wrongResults = results.filter(r => !r.top1);
  const meanConfCorrect = correctResults.length ? correctResults.reduce((a, b) => a + b.conf, 0) / correctResults.length : 0;
  const meanConfWrong = wrongResults.length ? wrongResults.reduce((a, b) => a + b.conf, 0) / wrongResults.length : 0;

  const sub = (f) => { const r = results.filter(f); return r.length ? { n: r.length, top1: r.filter(x => x.top1).length / r.length } : null; };
  const summary = {
    n,
    hard: !!args.hard,
    real: args.real || null,
    owner: !!args.owner,
    byBg: realBgs ? Object.fromEntries(realBgs.map(b => [b.name, sub(r => r.bg === b.name)])) : undefined,
    sleeved: sub(r => r.sleeved),
    unsleeved: sub(r => !r.sleeved),
    top1: top1Count / n,
    top5: top5Count / n,
    pitchAcc: pitchOkCount / n,
    pitchMatchAcc: results.filter(r => r.pitchMatchOk).length / n,
    pitchCombinedAcc: results.filter(r => r.pitchCombOk).length / n,
    quadRate: quadCount / n,
    methods: results.reduce((m, r) => ({ ...m, [r.method]: (m[r.method] || 0) + 1 }), {}),
    avgMs,
    p50Ms,
    p95Ms,
    meanConfCorrect,
    meanConfWrong,
    cornerErr: Object.fromEntries([['hit', results.filter(r => r.top1)], ['miss', results.filter(r => !r.top1)]].map(([k, rs]) => [k, [0.03, 0.06, 0.1, 9].map(t => rs.filter(r => r.cornerErr < t).length)]))   ,
    detMiss: (() => { const rs = results.filter(r => !r.top1); const b = { box: 0, lt060: 0, lt085: 0, ok: 0, gt120: 0 }; for (const r of rs) { if (r.method === 'box') b.box++; else if (r.areaRatio < 0.6) b.lt060++; else if (r.areaRatio < 0.85) b.lt085++; else if (r.areaRatio <= 1.2) b.ok++; else b.gt120++; } return b; })(),
    inTopK: Object.fromEntries([2, 5, 10, 20, 50].map(k => [k, results.filter(r => r.rank >= 0 && r.rank < k).length / n])),
  };

  console.log(JSON.stringify(summary, null, 2));

  // Print up to 15 failure lines
  for (const f of failures.slice(0, 15)) {
    console.log(`${f.truthName} -> ${f.predName} (${f.score.toFixed(4)}, ${f.method}, angle ${f.angle}, rot ${f.rot}) fail_${f.s}.jpg ${f.px} ${f.py} ${f.image}`);
  }

  // Write summary to test-results/eval-synthetic.json
  const testResultsDir = path.join(ROOT, 'test-results');
  await mkdir(testResultsDir, { recursive: true });
  await (await import('node:fs/promises')).writeFile(path.join(testResultsDir, 'eval-synthetic.json'), JSON.stringify(summary, null, 2));

  // Save failing scenes if requested
  if (args.saveFails) {
    const failsDir = path.resolve(ROOT, args.saveFails);
    await mkdir(failsDir, { recursive: true });
    for (const f of failures) {
      const jpgBuf = await sharp(Buffer.from(f.sceneData), { raw: { width: SW, height: SH, channels: 4 } })
        .jpeg({ quality: 90 })
        .toBuffer();
      await (await import('node:fs/promises')).writeFile(path.join(failsDir, `fail_${f.s}.jpg`), jpgBuf);
      const cj = await sharp(Buffer.from(f.canon.data), { raw: { width: f.canon.width, height: f.canon.height, channels: 4 } }).jpeg({ quality: 90 }).toBuffer();
      await (await import('node:fs/promises')).writeFile(path.join(failsDir, `canon_${f.s}.jpg`), cj);
    }
  }
}

function polyArea(q) { let a = 0; for (let i = 0; i < q.length; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % q.length]; a += x1 * y2 - x2 * y1; } return Math.abs(a) / 2; }

main().catch(err => { console.error(typeof err === 'number' ? cv.exceptionFromPtr(err).msg : err); process.exit(1); });
