// public/js/featurize.js
// Isomorphic ES module for card feature extraction using DINOv2.
// Runs in Node 22 and browsers (no DOM, no Buffer, no Node APIs).

import {
  CARD_W,
  CARD_H,
  ART,
  ART_SIZE,
  resizeRGBA,
  cropNorm,
  toCHW,
  poolTokens,
  dhash,
  pitchFromStrip,
} from './embed-core.js';

/** Canonical warped card width. */
export const CANON_W = 448;
/** Canonical warped card height. */
export const CANON_H = 616;

/** Hugging Face model identifier for DINOv2 ViT-S/14. */
export const MODEL_ID = 'Xenova/dinov2-small';
/** Quantization dtype for the model. */
export const MODEL_DTYPE = 'q8';
/** Embedding dimension of the base DINOv2 model. */
export const DIM = 384;

/**
 * Load the DINOv2 model and return a runner object.
 * @param {object} transformers - The imported `@huggingface/transformers` module object.
 * @param {object} [opts] - Optional options merged into `from_pretrained` (e.g. device).
 * @returns {Promise<{run: Function}>} An object with a `run` method for inference.
 */
export async function loadModel(transformers, opts = {}) {
  const model = await transformers.AutoModel.from_pretrained(MODEL_ID, {
    dtype: MODEL_DTYPE,
    ...opts,
  });

  return {
    /**
     * Run the model on a CHW tensor.
     * @param {Float32Array} chw - Normalized CHW pixel data (3*h*w).
     * @param {number} h - Image height.
     * @param {number} w - Image width.
     * @returns {Promise<{data: Float32Array, tokens: number, dim: number}>} Pooled embedding and metadata.
     */
    async run(chw, h, w) {
      const tensor = new transformers.Tensor('float32', chw, [1, 3, h, w]);
      const out = await model({ pixel_values: tensor });
      const hidden = out.last_hidden_state;
      const dims = hidden.dims; // [batch, tokens, dim]
      const data = hidden.data;
      return {
        data,
        tokens: dims[1],
        dim: dims[2],
      };
    },
  };
}

/**
 * Extract features from a canonical warped card image.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} canon - Canonical RGBA image (CANON_W x CANON_H).
 * @param {{run: Function}} model - Model runner returned by `loadModel`.
 * @returns {Promise<{full: Float32Array, art: Float32Array, hash: Uint32Array, pitch: {pitch: number|null, confidence: number}>}>}
 */
export async function featurize(canon, model) {
  // 1. Full card features.
  const full = resizeRGBA(canon.data, CANON_W, CANON_H, CARD_W, CARD_H);
  const fullCHW = toCHW(full, CARD_W, CARD_H);
  const fullOut = await model.run(fullCHW, CARD_H, CARD_W);
  const fullVec = poolTokens(fullOut.data, fullOut.tokens, fullOut.dim);

  // 2. Art crop features.
  const artCrop = cropNorm(canon.data, CANON_W, CANON_H, ART);
  const art = resizeRGBA(artCrop.data, artCrop.width, artCrop.height, ART_SIZE, ART_SIZE);
  const artCHW = toCHW(art, ART_SIZE, ART_SIZE);
  const artOut = await model.run(artCHW, ART_SIZE, ART_SIZE);
  const artVec = poolTokens(artOut.data, artOut.tokens, artOut.dim);

  // 3. Perceptual hash of the art crop.
  const hash = dhash(artCrop.data, artCrop.width, artCrop.height);

  // 4. Pitch detection from the full card.
  const pitch = pitchFromStrip(canon.data, CANON_W, CANON_H);

  return { full: fullVec, art: artVec, hash, pitch };
}

/**
 * Create a canonical warped card image from raw RGBA data.
 * @param {Uint8ClampedArray|Uint8Array} data - Source RGBA pixels.
 * @param {number} w - Source width.
 * @param {number} h - Source height.
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} Canonical RGBA image (CANON_W x CANON_H).
 */
export function canonFromRGBA(data, w, h) {
  return {
    data: resizeRGBA(data, w, h, CANON_W, CANON_H),
    width: CANON_W,
    height: CANON_H,
  };
}

/**
 * Webcam lighting correction for a warped card (query side only; the index is built from clean scans).
 * FaB cards have a light text box in the lower third: its bright pixels are a white reference, so a
 * per-channel levels map (2nd percentile of the card -> 12, 90th percentile of the text box -> 235)
 * removes colour casts, under/over-exposure and most of a gamma shift. Skipped when the text box is
 * not light (dark-frame printings) or the correction would be extreme.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} canon
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} new image (or the input if skipped)
 */
export function normalizeLighting(canon) {
  const { data, width: w, height: h } = canon;
  const pct = (arr, q) => { const s = Float32Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const box = [[], [], []], all = [[], [], []];
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) all[c].push(data[i + c]);
      if (y > 0.64 * h && y < 0.9 * h && x > 0.1 * w && x < 0.9 * w) for (let c = 0; c < 3; c++) box[c].push(data[i + c]);
    }
  }
  const white = box.map((a) => pct(a, 0.9));
  const black = all.map((a) => pct(a, 0.02));
  const lum = 0.299 * white[0] + 0.587 * white[1] + 0.114 * white[2];
  if (lum < 90) return canon; // dark text box: no white reference
  const gains = white.map((wv, c) => 223 / Math.max(1, wv - black[c]));
  if (gains.some((g) => g < 0.6 || g > 3.5)) return canon;
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    out[i] = 12 + (data[i] - black[0]) * gains[0];
    out[i + 1] = 12 + (data[i + 1] - black[1]) * gains[1];
    out[i + 2] = 12 + (data[i + 2] - black[2]) * gains[2];
    out[i + 3] = 255;
  }
  return { data: out, width: w, height: h };
}
