// scripts/eval-feedback.mjs — evaluate card recognizer on real game reports

import * as T from '@huggingface/transformers';
import sharp from 'sharp';
import cvModule from '@techstark/opencv-js';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { loadModel, featurize } from '../public/js/featurize.js';
import { CardIndex, recognizeAt, confidence } from '../public/js/match.js';

// --- Named constants ---
const DEFAULT_DIR = 'test-cases/feedback';
const DEFAULT_INDEX = 'public/index';
const DEFAULT_CARDS = 'public/data/cards.json';
const DEFAULT_JSON = 'test-results/eval-feedback.json';
const TOP_N = 5;
const CONF_THRESHOLD = 0.3;
const LOO_MARGIN = 0.0;
const ART_WEIGHT = 0.7;
const FULL_WEIGHT = 0.3;
const FOLDER_DISPLAY_LEN = 25;

// --- OpenCV init (same pattern as debug-one.mjs) ---
/** Initialize OpenCV module, handling promise or sync runtime init. */
async function initCV() {
  let m = cvModule;
  if (m instanceof Promise) m = await m;
  else if (!m.Mat) await new Promise(r => { m.onRuntimeInitialized = r; });
  return m;
}

// --- CLI parsing ---
/** Parse CLI flags from argv into a config object with defaults. */
function parseArgs(argv) {
  const args = argv.slice(2);
  const cfg = {
    dir: DEFAULT_DIR, index: DEFAULT_INDEX, cards: DEFAULT_CARDS,
    json: DEFAULT_JSON, cardw: false, loo: false, only: null, verbose: false,
    looMin: 0.80, looScale: 0,
  };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--dir': cfg.dir = args[++i]; break;
      case '--index': cfg.index = args[++i]; break;
      case '--cards': cfg.cards = args[++i]; break;
      case '--json': cfg.json = args[++i]; break;
      case '--only': cfg.only = args[++i]; break;
      case '--cardw': cfg.cardw = true; break;
      case '--loo': cfg.loo = true; break;
      case '--verbose': cfg.verbose = true; break;
      case '--loo-min': cfg.looMin = parseFloat(args[++i]); break;
      case '--loo-scale': cfg.looScale = parseFloat(args[++i]); break;
      case '--dump': cfg.dump = args[++i]; break; // folder for the warped crops the matcher saw
    }
  }
  return cfg;
}

// --- Case discovery ---
/** Discover case sub-folders that contain meta.json and viewer.jpg. */
async function discoverCases(dir, only) {
  const entries = await readdir(dir, { withFileTypes: true });
  const cases = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (only && !e.name.includes(only)) continue;
    const folder = join(dir, e.name);
    try {
      await readFile(join(folder, 'meta.json'));
      await readFile(join(folder, 'viewer.jpg'));
      cases.push({ name: e.name, folder });
    } catch { /* missing required file */ }
  }
  return cases;
}

/** Read and parse meta.json from a case folder. */
async function readMeta(folder) {
  const raw = await readFile(join(folder, 'meta.json'), 'utf8');
  return JSON.parse(raw);
}

// --- Truth resolution ---
/** Determine the truth card name for a case (null if unlabelled). */
function resolveTruth(meta) {
  if (meta.correctedTo?.name) return meta.correctedTo.name;
  if (meta.verdict === 'up') return meta.predName;
  return null;
}

/** Identify superseded cases: down without correctedTo but another case corrects them. */
function findSuperseded(casesWithMeta) {
  const correctionRids = new Set();
  for (const c of casesWithMeta) {
    if (c.meta.correctsRid != null) correctionRids.add(c.meta.correctsRid);
  }
  return new Set(
    casesWithMeta
      .filter(c => c.meta.verdict === 'down' && !c.meta.correctedTo?.name && correctionRids.has(c.meta.rid))
      .map(c => c.name)
  );
}

// --- Geometry helpers ---
/** Compute Euclidean distance between two [x,y] points. */
function dist2D(a, b) {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);
}

/** Compute median of a numeric array. */
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Compute dot product of two Float32Arrays. */
function dotProduct(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// --- Image loading ---
/** Load an image file into RGBA buffer using sharp. */
async function loadRGBA(path) {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}

// --- Prediction helper ---
/** Convert recognizeAt results to prediction list using cards array for names. */
function toPreds(results, cards) {
  return results.slice(0, TOP_N).map(r => ({ name: cards[r.cardIndex]?.name ?? r.image, score: r.score }));
}

// --- Pass 1 evaluation ---
/** Run recognizeAt on a single case and collect metrics. */
async function runPass1(ctx, img, clickNx, clickNy) {
  const W = img.width, H = img.height;
  const t0 = performance.now();
  const res = await recognizeAt(ctx, img, clickNx * W, clickNy * H, {});
  const ms = performance.now() - t0;
  const preds = toPreds(res.results, ctx.cards);
  const conf = confidence(res.results);
  const cardW = dist2D(res.det.quad[0], res.det.quad[1]);
  const feats = await featurize(res.canon, ctx.model);
  return {
    preds, method: res.det.method, cardW, conf, ms,
    art: new Float32Array(feats.art), full: new Float32Array(feats.full),
  };
}

/** Compute a per-owner card-width prior from pass-1 results. */
function computeCardWPrior(ownerPid, caseName, pass1Results) {
  const sameOwner = Object.entries(pass1Results).filter(
    ([n, r]) => n !== caseName && r.ownerPid === ownerPid && r.method === 'quad' && r.conf >= CONF_THRESHOLD
  );
  if (sameOwner.length) return median(sameOwner.map(([, r]) => r.cardW));
  const fallback = Object.entries(pass1Results).filter(
    ([n, r]) => n !== caseName && r.ownerPid === ownerPid && r.method === 'quad'
  );
  return fallback.length ? median(fallback.map(([, r]) => r.cardW)) : null;
}

/** Re-run recognition with a card-width prior and return updated results. */
async function runWithCardW(ctx, img, clickNx, clickNy, prior) {
  const W = img.width, H = img.height;
  const res = await recognizeAt(ctx, img, clickNx * W, clickNy * H, { detect: { cardW: prior } });
  const preds = toPreds(res.results, ctx.cards);
  return { preds, method: res.det.method, cardW: dist2D(res.det.quad[0], res.det.quad[1]), canon: res.canon };
}

// --- LOO evaluation ---
/** Find the best learned example for a query using leave-one-out scoring. */
function findBestLOO(queryArt, queryFull, labelledCases, excludeName) {
  let best = null;
  for (const [name, data] of Object.entries(labelledCases)) {
    if (name === excludeName) continue;
    const s = ART_WEIGHT * dotProduct(queryArt, data.art) + FULL_WEIGHT * dotProduct(queryFull, data.full);
    if (!best || s > best.s) best = { name: data.truth, s };
  }
  return best;
}

// --- Summary generation ---
/** Build the summary object from evaluation results. */
function buildSummary(results, supersededCount, regressions, fixed) {
  const labelled = results.filter(r => r.truth !== null);
  const top1Correct = labelled.filter(r => r.finalPreds[0]?.name === r.truth).length;
  const top5Correct = labelled.filter(r => r.finalPreds.some(p => p.name === r.truth)).length;
  const byMethod = {};
  for (const m of ['quad', 'box']) {
    const sub = labelled.filter(r => r.method === m);
    byMethod[m] = { n: sub.length, top1Rate: sub.length ? sub.filter(r => r.finalPreds[0]?.name === r.truth).length / sub.length : 0 };
  }
  const correctConfs = labelled.filter(r => r.finalPreds[0]?.name === r.truth).map(r => r.conf);
  const wrongConfs = labelled.filter(r => r.finalPreds[0]?.name !== r.truth).map(r => r.conf);
  const avgConf = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const misses = labelled.filter(r => r.finalPreds[0]?.name !== r.truth).map(r => ({
    folder: r.name, predicted: r.finalPreds[0]?.name ?? null, truth: r.truth, method: r.method, width: r.cardW, conf: r.conf,
  }));
  return {
    total: results.length, labelled: labelled.length, superseded: supersededCount,
    top1Correct, top1Rate: labelled.length ? top1Correct / labelled.length : 0,
    top5Rate: labelled.length ? top5Correct / labelled.length : 0,
    pass1Top1Correct: results.filter(r => r.truth !== null && r.pass1Top1 === r.truth).length,
    byMethod, meanConfCorrect: avgConf(correctConfs), meanConfWrong: avgConf(wrongConfs),
    misses, regressions, fixed,
  };
}

// --- Main ---
/** Main entry point: load data, run evaluation passes, print results and write JSON. */
async function main() {
  const cfg = parseArgs(process.argv);
  const cv = await initCV();
  const index = await CardIndex.load(n => readFile(join(cfg.index, n)).then(b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
  const model = await loadModel(T);
  const cards = JSON.parse(await readFile(cfg.cards, 'utf8'));
  const ctx = { cv, model, index, cards };

  // Discover and load cases
  let caseFolders = await discoverCases(cfg.dir, cfg.only);
  const casesWithMeta = [];
  for (const c of caseFolders) {
    const meta = await readMeta(c.folder);
    casesWithMeta.push({ ...c, meta });
  }

  // Superseded detection
  const supersededSet = findSuperseded(casesWithMeta);
  const activeCases = casesWithMeta.filter(c => !supersededSet.has(c.name) && c.meta.click);
  const supersededCount = supersededSet.size;

  // Load all images once into memory
  const imageCache = {};
  for (const c of activeCases) {
    imageCache[c.name] = await loadRGBA(join(c.folder, 'viewer.jpg'));
  }

  // Pass 1
  const pass1Results = {};
  for (const c of activeCases) {
    const img = imageCache[c.name];
    const truth = resolveTruth(c.meta);
    const p1 = await runPass1(ctx, img, c.meta.click.nx, c.meta.click.ny);
    pass1Results[c.name] = { ...p1, ownerPid: c.meta.ownerPid, truth };

    const status = truth === null ? '?' : (p1.preds[0]?.name === truth ? 'OK' : 'MISS');
    const folderDisp = c.name.slice(-FOLDER_DISPLAY_LEN);
    const predName = p1.preds[0]?.name ?? '?';
    const scoreStr = p1.preds[0] != null ? `  score=${p1.preds[0].score.toFixed(3)}` : '';
    const truthStr = truth && truth !== predName ? ` → ${truth}` : '';
    console.log(`${folderDisp}  ${c.meta.verdict}  ${p1.method}  w=${p1.cardW.toFixed(1)}  conf=${p1.conf.toFixed(2)}${scoreStr}  ${status}  ${predName}${truthStr}`);
  }

  // --cardw pass (applies to every case with a click, labelled or not)
  const finalPreds = {};
  const finalMeta = {};
  for (const c of activeCases) {
    const p1 = pass1Results[c.name];
    let preds = [...p1.preds];
    let method = p1.method;
    let cardW = p1.cardW;
    if (cfg.cardw) {
      const prior = computeCardWPrior(p1.ownerPid, c.name, pass1Results);
      if (prior !== null) {
        const img = imageCache[c.name];
        const rerun = await runWithCardW(ctx, img, c.meta.click.nx, c.meta.click.ny, prior);
        preds = rerun.preds;
        if (cfg.dump) {
          mkdirSync(cfg.dump, { recursive: true });
          await sharp(Buffer.from(rerun.canon.data), { raw: { width: rerun.canon.width, height: rerun.canon.height, channels: 4 } }).png().toFile(join(cfg.dump, `${c.name}_${rerun.method}.png`));
        }
        method = rerun.method;
        cardW = rerun.cardW;
        if (preds[0]?.name !== p1.preds[0]?.name) {
          console.log(`  cardw(prior=${prior.toFixed(1)}): ${p1.preds[0]?.name ?? '?'} -> ${preds[0]?.name ?? '?'}`);
        }
      }
    }
    finalPreds[c.name] = preds;
    finalMeta[c.name] = { method, cardW };
  }

  // --loo pass
  if (cfg.loo) {
    const labelledCases = {};
    for (const c of activeCases) {
      const p1 = pass1Results[c.name];
      if (p1.truth !== null) labelledCases[c.name] = { art: p1.art, full: p1.full, truth: p1.truth };
    }
    for (const c of activeCases) {
      const p1 = pass1Results[c.name];
      if (p1.truth === null) continue;
      const best = findBestLOO(p1.art, p1.full, labelledCases, c.name);
      if (best && best.s >= cfg.looMin && best.s > (finalPreds[c.name][0]?.score ?? 0) * cfg.looScale + LOO_MARGIN) {
        const oldTop1 = finalPreds[c.name][0]?.name ?? null;
        const newList = [{ name: best.name, score: best.s, learned: true }, ...finalPreds[c.name].filter(p => p.name !== best.name)];
        finalPreds[c.name] = newList;
        console.log(`  learned: ${best.name} s=${best.s.toFixed(3)} (was ${oldTop1})`);
      }
    }
  }

  // Compute regressions and fixed for the whole run
  const regressions = [];
  const fixed = [];
  for (const c of activeCases) {
    const truth = pass1Results[c.name].truth;
    if (truth === null) continue;
    const p1Top1 = pass1Results[c.name].preds[0]?.name ?? null;
    const finalTop1 = finalPreds[c.name][0]?.name ?? null;
    if (p1Top1 === truth && finalTop1 !== truth) {
      regressions.push({ folder: c.name, wasCorrect: p1Top1, becameWrong: finalTop1 });
    } else if (p1Top1 !== truth && finalTop1 === truth) {
      fixed.push({ folder: c.name, truth });
    }
  }

  // Build final results array
  const results = activeCases.map(c => ({
    name: c.name, truth: pass1Results[c.name].truth,
    method: finalMeta[c.name].method, cardW: finalMeta[c.name].cardW,
    conf: pass1Results[c.name].conf,
    pass1Top1: pass1Results[c.name].preds[0]?.name ?? null,
    finalPreds: finalPreds[c.name],
  }));

  // Summary
  const summary = buildSummary(results, supersededCount, regressions, fixed);
  console.log('\n--- Summary ---');
  console.log(`Total: ${summary.total}  Labelled: ${summary.labelled}  Superseded: ${summary.superseded}`);
  console.log(`Top-1: ${summary.top1Correct}/${summary.labelled} (${(summary.top1Rate * 100).toFixed(1)}%)`);
  console.log(`Pass-1 Top-1 Correct: ${summary.pass1Top1Correct}`);
  console.log(`Top-5: ${(summary.top5Rate * 100).toFixed(1)}%`);
  for (const [m, s] of Object.entries(summary.byMethod)) {
    console.log(`  ${m}: n=${s.n} top1=${(s.top1Rate * 100).toFixed(1)}%`);
  }
  if (summary.meanConfCorrect != null) console.log(`Mean conf correct: ${summary.meanConfCorrect.toFixed(3)}  wrong: ${summary.meanConfWrong?.toFixed(3) ?? 'n/a'}`);
  if (summary.misses.length) {
    console.log('MISS cases:');
    for (const m of summary.misses) console.log(`  ${m.folder}  pred=${m.predicted}  truth=${m.truth}  method=${m.method}  w=${m.width.toFixed(1)}  conf=${m.conf.toFixed(2)}`);
  }
  if (regressions.length) {
    console.log('Regressions:');
    for (const r of regressions) console.log(`  ${r.folder}: ${r.wasCorrect} → ${r.becameWrong}`);
  }
  if (fixed.length) {
    console.log('Fixed:');
    for (const f of fixed) console.log(`  ${f.folder}  truth=${f.truth}`);
  }

  // Write JSON output
  mkdirSync(dirname(cfg.json), { recursive: true });
  await writeFile(cfg.json, JSON.stringify(summary, null, 2));
}

main().catch(err => { console.error(err); process.exit(1); });
