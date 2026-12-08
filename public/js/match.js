// public/js/match.js
// Isomorphic ES module for card index search and recognition.
// Runs in Node 22 and browsers (no DOM, no Buffer, no Node APIs).

import { featurize, normalizeLighting } from './featurize.js';
import { detectCard, warpCard, orientations, detectCardsInRect, insetQuad, orderAndReturn } from './detect.js';
import { hamming64 } from './embed-core.js';

/** A learned example decides the answer only when this close to the query (0.7 * art cosine + 0.3 * full cosine). */
export const LEARN_MIN = 0.8;
/** A learned answer is placed this far above the best index score so it reads as a confident match. */
const LEARN_LEAD = 0.05;
const LEARN_MAX_ROWS = 2500;

/**
 * In-memory card index backed by quantized embeddings and hashes.
 */
export class CardIndex {
  /**
   * @param {object} p
   * @param {{version: number, model: string, dtype: string, dim: number, n: number, entries: [string, number][]}} p.meta
   * @param {Int8Array} p.art - Quantized art embeddings (N*D).
   * @param {Float32Array} p.artScale - Per-row scale for art (N).
   * @param {Int8Array} p.full - Quantized full-card embeddings (N*D).
   * @param {Float32Array} p.fullScale - Per-row scale for full (N).
   * @param {Uint32Array} p.hash - Perceptual hashes (N*2).
   * @param {Int8Array} p.pitch - Pitch labels (N).
   */
  constructor({ meta, art, artScale, full, fullScale, hash, pitch }) {
    this.meta = meta;
    this.art = art;
    this.artScale = artScale;
    this.full = full;
    this.fullScale = fullScale;
    this.hash = hash;
    this.pitch = pitch;
    this.n = meta.n;
    this.dim = meta.dim;
  }

  /**
   * Load all index files in parallel.
   * @param {(name: string) => Promise<ArrayBuffer>} fetchBuffer - Fetches a file by name from the index directory.
   * @returns {Promise<CardIndex>}
   */
  static async load(fetchBuffer) {
    const [metaBuf, artBuf, artScaleBuf, fullBuf, fullScaleBuf, hashBuf, pitchBuf] =
      await Promise.all([
        fetchBuffer('meta.json'),
        fetchBuffer('art.i8'),
        fetchBuffer('art.scale.f32'),
        fetchBuffer('full.i8'),
        fetchBuffer('full.scale.f32'),
        fetchBuffer('hash.u32'),
        fetchBuffer('pitch.i8'),
      ]);

    const meta = JSON.parse(new TextDecoder().decode(metaBuf));
    return new CardIndex({
      meta,
      art: new Int8Array(artBuf),
      artScale: new Float32Array(artScaleBuf),
      full: new Int8Array(fullBuf),
      fullScale: new Float32Array(fullScaleBuf),
      hash: new Uint32Array(hashBuf),
      pitch: new Int8Array(pitchBuf),
    });
  }

  /** Replace the learned examples: rows of { cardIndex, art: Float32Array, full: Float32Array } (unit vectors of length dim). */
  setLearned(rows) { this.learned = rows.filter((r) => this.validLearned(r)).slice(0, LEARN_MAX_ROWS); }
  /** Add one learned example (newest first). */
  addLearned(row) { if (!this.validLearned(row)) return; this.learned = [row, ...(this.learned || [])].slice(0, LEARN_MAX_ROWS); }
  /** Shape check for a learned row. */
  validLearned(r) { return !!r && Number.isInteger(r.cardIndex) && r.cardIndex >= 0 && r.art instanceof Float32Array && r.full instanceof Float32Array && r.art.length === this.dim && r.full.length === this.dim; }
  /** First printing image of a card (for results that come from a learned example). */
  imageOfCard(cardIndex) { if (!this._imgOf) { this._imgOf = new Map(); for (const [img, ci] of this.meta.entries) if (!this._imgOf.has(ci)) this._imgOf.set(ci, img); } return this._imgOf.get(cardIndex) ?? null; }

  /**
   * Search the index for the best matches to a feature vector.
   * @param {{art: Float32Array, full: Float32Array, hash: Uint32Array}} feat - Query features.
   * @param {{k?: number, pool?: number, wArt?: number, wFull?: number, wHash?: number}} [opts]
   * @returns {Array<{row: number, image: string, cardIndex: number, score: number, cosArt: number, cosFull: number, ham: number}>}
   */
  search(feat, opts = {}) {
    const k = opts.k ?? 5;
    const pool = opts.pool ?? 40;
    const wArt = opts.wArt ?? 0.7;
    const wFull = opts.wFull ?? 0.3;
    const wHash = opts.wHash ?? 0.2;

    const { art, full } = feat;
    const hash = this.hash; // index hashes (N*2); query hash is feat.hash
    const D = this.dim;
    const N = this.n;
    const artI8 = this.art;
    const fullI8 = this.full;
    const scaleArt = this.artScale;
    const scaleFull = this.fullScale;

    // Bounded min-heap: [score, row]
    const heap = [];
    const pushHeap = (score, row) => {
      heap.push([score, row]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[i][0] < heap[p][0]) {
          [heap[i], heap[p]] = [heap[p], heap[i]];
          i = p;
        } else break;
      }
    };
    const popHeap = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = 2 * i + 2;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m], heap[i]];
          i = m;
        }
      }
      return top;
    };

    for (let i = 0; i < N; i++) {
      const base = i * D;
      let dotArt = 0;
      let dotFull = 0;
      for (let d = 0; d < D; d++) {
        dotArt += artI8[base + d] * art[d];
        dotFull += fullI8[base + d] * full[d];
      }
      const cosArt = scaleArt[i] * dotArt;
      const cosFull = scaleFull[i] * dotFull;
      const score = wArt * cosArt + wFull * cosFull;

      if (heap.length < pool) {
        pushHeap(score, i);
      } else if (score > heap[0][0]) {
        popHeap();
        pushHeap(score, i);
      }
    }

    // Compute final scores for pool rows
    const candidates = [];
    for (const [base, row] of heap) {
      const h0 = hash[row * 2];
      const h1 = hash[row * 2 + 1];
      const ham = hamming64(feat.hash[0], feat.hash[1], h0, h1);
      const score = base + wHash * Math.max(0, (32 - ham) / 32);

      // Recompute cosArt/cosFull for output
      const b = row * D;
      let dotArt = 0;
      let dotFull = 0;
      for (let d = 0; d < D; d++) {
        dotArt += artI8[b + d] * art[d];
        dotFull += fullI8[b + d] * full[d];
      }
      const cosArt = scaleArt[row] * dotArt;
      const cosFull = scaleFull[row] * dotFull;

      candidates.push({ row, base, score, cosArt, cosFull, ham });
    }

    // Sort desc by score
    candidates.sort((a, b) => b.score - a.score);

    // Deduplicate by cardIndex (keep best)
    const seen = new Map();
    const deduped = [];
    for (const c of candidates) {
      const ci = this.meta.entries[c.row][1];
      if (!seen.has(ci)) {
        seen.set(ci, true);
        deduped.push(c);
      }
    }

    // Return first k
    const out = deduped.slice(0, k).map((c) => ({
      row: c.row,
      image: this.meta.entries[c.row][0],
      cardIndex: this.meta.entries[c.row][1],
      score: c.score,
      cosArt: c.cosArt,
      cosFull: c.cosFull,
      ham: c.ham,
    }));
    return this.applyLearned(out, feat, { wArt, wFull, k, learnMin: opts.learnMin });
  }

  /** Put the card of the closest learned example first when it is close enough. */
  applyLearned(out, feat, { wArt, wFull, k, learnMin }) {
    if (!this.learned || !this.learned.length || learnMin === false) return out;
    const min = learnMin ?? LEARN_MIN;
    const D = this.dim;
    let best = null;
    for (const r of this.learned) {
      let da = 0, df = 0;
      for (let d = 0; d < D; d++) { da += r.art[d] * feat.art[d]; df += r.full[d] * feat.full[d]; }
      const s = wArt * da + wFull * df;
      if (s >= min && (!best || s > best.s)) best = { s, r };
    }
    if (!best) return out;
    const ci = best.r.cardIndex;
    const top = out[0]?.score ?? 0;
    const prev = out.find((c) => c.cardIndex === ci);
    const first = { ...(prev || { row: -1, image: this.imageOfCard(ci), cardIndex: ci, cosArt: 0, cosFull: 0, ham: 64 }), score: Math.max(best.s, top + LEARN_LEAD), learned: true, learnedSim: best.s };
    if (!first.image) return out;
    return [first, ...out.filter((c) => c.cardIndex !== ci)].slice(0, k);
  }
}

/**
 * Recognize a card at a given pixel location in an image.
 * @param {{cv: object, model: {run: Function}, index: CardIndex}} ctx - Context with OpenCV, model runner, and index.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img - Source RGBA image.
 * @param {number} px - X pixel coordinate.
 * @param {number} py - Y pixel coordinate.
 * @param {{detect?: object, search?: object, firstOnly?: boolean}} [opts]
 * @returns {Promise<{results: Array, det: object, rotation: number, pitch: {pitch: number|null, confidence: number}, canon: object, ms: number}>}
 */
/** Lighting correction unless opts.normalize === false (eval A/B). */
const norm = (canon, opts) => (opts.normalize === true ? normalizeLighting(canon) : canon); // off: no eval gain

/** Card outline inside a learned-detector box (upright): contour search in that window, else the box itself. */
function detectInBox(cv, img, b, detectOpts) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const det = detectCard(cv, img, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, { ...detectOpts, roi: Math.round(1.25 * Math.max(bw, bh)) });
  if (det.method === 'quad') return det;
  return { ...orderAndReturn([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]], 'ybox', bw * bh) };
}

/** Outline insets tried per detection (fraction per side): 0 = as found, negative = grow out to the black border
 *  (detector often snaps to the inner frame on dark sleeves), 0.045 = typical sleeve border. */
export const SLEEVE_INSETS = [0, -0.05, 0.045, -0.09];
/** Max time spent on extra outline hypotheses before settling for the best so far. */
export const HYP_BUDGET_MS = 6000;
/** Insets tried on a rectangle fit (its size already comes from the camera's usual card size). */
const FIT_INSETS = [0, 0.045];

export async function recognizeAt(ctx, img, px, py, opts = {}) {
  const t0 = globalThis.performance?.now() ?? Date.now();

  // opts.oracleCorners (eval only): skip detection and use the true card corners.
  const det = opts.oracleCorners ? orderAndReturn(opts.oracleCorners, 'quad', 0)
    : opts.box ? detectInBox(ctx.cv, img, opts.box, opts.detect) : detectCard(ctx.cv, img, px, py, opts.detect);
  // Hypotheses: best outline (bare, then sleeve inset), then runner-up outlines. Later ones only run while
  // the best match so far is unconfident, so a confident first match costs nothing extra.
  const insets = det.method === 'box' ? [0] : det.method === 'fit' ? FIT_INSETS : (opts.insets ?? SLEEVE_INSETS);
  const hyps = insets.map((inset) => ({ d: det, inset }));
  // Runner-up outlines are opt-in: no measurable gain in eval.
  // Runner-up outlines are opt-in, except for rectangle fits: there the matcher decides between the best few positions.
  if (opts.alts === true || det.method === 'fit') for (const a of det.alts ?? []) hyps.push({ d: a, inset: 0 });
  let best = null;
  for (const h of hyps) {
    if (best && confidence(best.results) >= (opts.insetBelowConf ?? 0.5)) break;
    // Slow devices: stop adding outlines once over budget so the job stays under the 15 s owner timeout.
    if (best && (globalThis.performance?.now() ?? Date.now()) - t0 > (opts.hypBudgetMs ?? HYP_BUDGET_MS)) break;
    const quad = h.inset ? insetQuad(h.d.quad, h.inset) : h.d.quad;
    const rots = orientations(h.d);
    for (const rot of opts.firstOnly ? [rots[0]] : rots) {
      const canon = norm(warpCard(ctx.cv, img, quad, rot), opts);
      const feat = await featurize(canon, ctx.model);
      const results = ctx.index.search(feat, opts.search);
      if (!best || (results[0]?.score ?? -Infinity) > best.topScore) {
        best = { results, rotation: rot, pitch: feat.pitch, canon, inset: h.inset, quad, feat, d: h.d, topScore: results[0]?.score ?? -Infinity };
      }
    }
  }

  const t1 = globalThis.performance?.now() ?? Date.now();
  return {
    results: best.results,
    det: { ...(best.d || det), quad: best.quad },
    rotation: best.rotation,
    inset: best.inset,
    pitch: best.pitch,
    canon: best.canon,
    feat: best.feat,
    ms: t1 - t0,
  };
}

/**
 * Heuristic confidence score in [0,1] based on top result score and margin.
 * @param {Array<{score: number}>} results - Sorted search results.
 * @returns {number} Confidence in [0,1].
 */
export function confidence(results) {
  if (!results || results.length === 0) return 0;
  const top = results[0].score;
  const margin = top - (results[1]?.score ?? 0);
  return Math.max(0, Math.min(1, (top - 0.45) * 2)) * Math.min(1, margin * 10 + 0.3);
}

/**
 * Scan a rectangular region of an image for cards and recognize them.
 * @param {{cv: object, model: {run: Function}, index: CardIndex}} ctx - Context with OpenCV, model runner, and index.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img - Source RGBA image.
 * @param {{x0: number, y0: number, x1: number, y1: number}} rect - Pixel coordinates of the scan region.
 * @param {{cardW?: number, max?: number, minConf?: number, search?: object}} [opts]
 * @returns {Promise<{cards: Array, ms: number}>}
 */
export async function scanRect(ctx, img, rect, opts = {}) {
  const t0 = globalThis.performance?.now() ?? Date.now();

  const dets = detectCardsInRect(ctx.cv, img, rect, { cardW: opts.cardW, max: opts.max });
  const cards = [];

  for (const det of dets) {
    let best = null;
    for (const rot of orientations(det)) {
      const canon = norm(warpCard(ctx.cv, img, det.quad, rot), opts);
      const feat = await featurize(canon, ctx.model);
      const results = ctx.index.search(feat, opts.search);

      if (!best || (results[0]?.score ?? -Infinity) > best.topScore) {
        best = { results, pitch: feat.pitch, topScore: results[0]?.score ?? -Infinity };
      }
    }

    const conf = confidence(best.results);
    if (conf < (opts.minConf ?? 0.2)) continue;

    cards.push({
      cardIndex: best.results[0].cardIndex,
      image: best.results[0].image,
      score: best.results[0].score,
      conf,
      pitch: best.pitch,
      quad: det.quad.map(([x, y]) => [x / img.width, y / img.height]),
    });
  }

  const t1 = globalThis.performance?.now() ?? Date.now();
  return { cards, ms: t1 - t0 };
}
