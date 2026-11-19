// public/js/embed-core.js
// Dependency-free ES module for card image preprocessing (DINOv2 ViT-S/14).
// Runs identically in Node 22 and browsers (no DOM, no Buffer, no Node APIs).

export const CARD_W = 224;
export const CARD_H = 224; // ONNX export has fixed 224x224 position embeddings; full card is squashed
export const ART = { x: 0.10, y: 0.15, w: 0.80, h: 0.42 };
export const ART_SIZE = 224;
export const MEAN = [0.485, 0.456, 0.406];
export const STD = [0.229, 0.224, 0.225];
export let PITCH_STRIP_Y0 = 0.03; // thin pitch-colored line above the name banner
export let PITCH_STRIP_Y1 = 0.065;
/** Test hook to tune the pitch strip band. */
export function setPitchBand(y0, y1) { PITCH_STRIP_Y0 = y0; PITCH_STRIP_Y1 = y1; }

/**
 * Resize RGBA image using bilinear interpolation with pixel-center convention.
 * Applies box pre-filter when downscaling by more than 2x in both dimensions.
 * @param {Uint8Array|Uint8ClampedArray} src - Source RGBA pixels.
 * @param {number} sw - Source width.
 * @param {number} sh - Source height.
 * @param {number} dw - Destination width.
 * @param {number} dh - Destination height.
 * @returns {Uint8ClampedArray} Resized RGBA pixels (dw*dh*4).
 */
export function resizeRGBA(src, sw, sh, dw, dh) {
  let cur = src;
  let cw = sw;
  let ch = sh;

  // Box pre-filter: repeatedly halve while source is >= 2x target in BOTH dims.
  while (cw >= 2 * dw && ch >= 2 * dh) {
    const nw = Math.max(1, Math.floor(cw / 2));
    const nh = Math.max(1, Math.floor(ch / 2));
    cur = boxHalve(cur, cw, ch, nw, nh);
    cw = nw;
    ch = nh;
  }

  // Bilinear interpolation.
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = (y + 0.5) * (ch / dh) - 0.5;
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    const y1 = y0 + 1;
    for (let x = 0; x < dw; x++) {
      const sx = (x + 0.5) * (cw / dw) - 0.5;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const x1 = x0 + 1;

      // Clamp to edges.
      const cx0 = Math.max(0, Math.min(cw - 1, x0));
      const cx1 = Math.max(0, Math.min(cw - 1, x1));
      const cy0 = Math.max(0, Math.min(ch - 1, y0));
      const cy1 = Math.max(0, Math.min(ch - 1, y1));

      for (let c = 0; c < 4; c++) {
        const v00 = cur[(cy0 * cw + cx0) * 4 + c];
        const v01 = cur[(cy0 * cw + cx1) * 4 + c];
        const v10 = cur[(cy1 * cw + cx0) * 4 + c];
        const v11 = cur[(cy1 * cw + cx1) * 4 + c];

        const top = v00 * (1 - fx) + v01 * fx;
        const bot = v10 * (1 - fx) + v11 * fx;
        const val = top * (1 - fy) + bot * fy;
        out[(y * dw + x) * 4 + c] = Math.round(val);
      }
    }
  }
  return out;
}

/**
 * Box-average halve: reduce image by ~2x using 2x2 averaging, handling odd sizes.
 * @param {Uint8Array|Uint8ClampedArray} src - Source RGBA pixels.
 * @param {number} sw - Source width.
 * @param {number} sh - Source height.
 * @param {number} dw - Destination width (should be ~sw/2).
 * @param {number} dh - Destination height (should be ~sh/2).
 * @returns {Uint8ClampedArray} Halved RGBA pixels.
 */
function boxHalve(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy0 = y * 2;
    const sy1 = Math.min(sw > 0 ? sh - 1 : 0, sy0 + 1); // clamp for odd height
    for (let x = 0; x < dw; x++) {
      const sx0 = x * 2;
      const sx1 = Math.min(sw - 1, sx0 + 1); // clamp for odd width

      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let yy = sy0; yy <= sy1; yy++) {
        for (let xx = sx0; xx <= sx1; xx++) {
          const idx = (yy * sw + xx) * 4;
          r += src[idx];
          g += src[idx + 1];
          b += src[idx + 2];
          a += src[idx + 3];
          count++;
        }
      }
      const oidx = (y * dw + x) * 4;
      out[oidx] = Math.round(r / count);
      out[oidx + 1] = Math.round(g / count);
      out[oidx + 2] = Math.round(b / count);
      out[oidx + 3] = Math.round(a / count);
    }
  }
  return out;
}

/**
 * Crop an RGBA image to an integer pixel rectangle. Out-of-bounds pixels are clamped.
 * @param {Uint8Array|Uint8ClampedArray} src - Source RGBA pixels.
 * @param {number} sw - Source width.
 * @param {number} sh - Source height.
 * @param {number} x - Crop x (rounded).
 * @param {number} y - Crop y (rounded).
 * @param {number} w - Crop width (rounded).
 * @param {number} h - Crop height (rounded).
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} Cropped image.
 */
export function cropRGBA(src, sw, sh, x, y, w, h) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  const iw = Math.round(w);
  const ih = Math.round(h);
  const data = new Uint8ClampedArray(iw * ih * 4);

  for (let dy = 0; dy < ih; dy++) {
    const sy = Math.max(0, Math.min(sh - 1, iy + dy));
    for (let dx = 0; dx < iw; dx++) {
      const sx = Math.max(0, Math.min(sw - 1, ix + dx));
      const sidx = (sy * sw + sx) * 4;
      const didx = (dy * iw + dx) * 4;
      data[didx] = src[sidx];
      data[didx + 1] = src[sidx + 1];
      data[didx + 2] = src[sidx + 2];
      data[didx + 3] = src[sidx + 3];
    }
  }
  return { data, width: iw, height: ih };
}

/**
 * Crop using a normalized box {x, y, w, h} relative to image dimensions.
 * @param {Uint8Array|Uint8ClampedArray} src - Source RGBA pixels.
 * @param {number} sw - Source width.
 * @param {number} sh - Source height.
 * @param {{x: number, y: number, w: number, h: number}} box - Normalized crop box.
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} Cropped image.
 */
export function cropNorm(src, sw, sh, box) {
  const x = Math.round(box.x * sw);
  const y = Math.round(box.y * sh);
  const w = Math.round(box.w * sw);
  const h = Math.round(box.h * sh);
  return cropRGBA(src, sw, sh, x, y, w, h);
}

/**
 * Convert RGBA to CHW Float32Array with ImageNet normalization. Alpha is ignored.
 * @param {Uint8ClampedArray|Uint8Array} rgba - RGBA pixels (w*h*4).
 * @param {number} w - Width.
 * @param {number} h - Height.
 * @returns {Float32Array} CHW normalized tensor (3*w*h).
 */
export function toCHW(rgba, w, h) {
  const out = new Float32Array(3 * w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx] / 255;
      const g = rgba[idx + 1] / 255;
      const b = rgba[idx + 2] / 255;
      const oidx = y * w + x;
      out[oidx] = (r - MEAN[0]) / STD[0];
      out[w * h + oidx] = (g - MEAN[1]) / STD[1];
      out[2 * w * h + oidx] = (b - MEAN[2]) / STD[2];
    }
  }
  return out;
}

/**
 * Pool DINOv2 hidden states: CLS token and mean patch tokens, L2-normalized, scaled.
 * @param {Float32Array} hidden - Shape [1, numTokens, dim]. Token 0 = CLS.
 * @param {number} numTokens - Total number of tokens (including CLS).
 * @param {number} dim - Embedding dimension.
 * @returns {Float32Array} Pooled vector of length 2*dim, unit norm.
 */
export function poolTokens(hidden, numTokens, dim) {
  const out = new Float32Array(2 * dim);

  // CLS token (token 0).
  let clsNorm = 0;
  for (let i = 0; i < dim; i++) {
    const v = hidden[i];
    out[i] = v;
    clsNorm += v * v;
  }
  clsNorm = Math.sqrt(clsNorm);
  if (clsNorm > 0) {
    for (let i = 0; i < dim; i++) out[i] /= clsNorm;
  }

  // Mean of patch tokens (1..numTokens-1).
  const numPatches = numTokens - 1;
  let meanNorm = 0;
  for (let i = 0; i < dim; i++) {
    let sum = 0;
    for (let t = 1; t < numTokens; t++) {
      sum += hidden[t * dim + i];
    }
    const mean = sum / numPatches;
    out[dim + i] = mean;
    meanNorm += mean * mean;
  }
  meanNorm = Math.sqrt(meanNorm);
  if (meanNorm > 0) {
    for (let i = 0; i < dim; i++) out[dim + i] /= meanNorm;
  }

  // Scale whole vector by 1/sqrt(2) so final vector has unit norm.
  const scale = 1 / Math.sqrt(2);
  for (let i = 0; i < 2 * dim; i++) out[i] *= scale;

  return out;
}

/**
 * Quantize a float vector to Int8 with per-vector scale.
 * @param {Float32Array|number[]} vec - Input vector.
 * @returns {{q: Int8Array, scale: number}} Quantized values and scale factor.
 */
export function quantize(vec) {
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs === 0 ? 1 : maxAbs / 127;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    let v = Math.round(vec[i] / scale);
    if (v > 127) v = 127;
    if (v < -127) v = -127;
    q[i] = v;
  }
  return { q, scale };
}

/**
 * Compute a 64-bit difference hash from an RGBA image.
 * @param {Uint8Array|Uint8ClampedArray} rgba - Source RGBA pixels.
 * @param {number} w - Source width.
 * @param {number} h - Source height.
 * @returns {Uint32Array} 64-bit hash as two 32-bit words [word0, word1].
 */
export function dhash(rgba, w, h) {
  // Convert to grayscale.
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  }

  // Resize to 9x8 via area averaging.
  const gw = 9, gh = 8;
  const gsmall = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      // Cell boundaries in source coordinates.
      const x0 = Math.floor((gx / gw) * w);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / gw) * w));
      const y0 = Math.floor((gy / gh) * h);
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / gh) * h));

      let sum = 0, count = 0;
      for (let sy = y0; sy < y1 && sy < h; sy++) {
        for (let sx = x0; sx < x1 && sx < w; sx++) {
          sum += gray[sy * w + sx];
          count++;
        }
      }
      // Ensure every cell gets at least the nearest pixel.
      if (count === 0) {
        const cx = Math.min(w - 1, Math.max(0, Math.round((gx + 0.5) / gw * w)));
        const cy = Math.min(h - 1, Math.max(0, Math.round((gy + 0.5) / gh * h)));
        sum = gray[cy * w + cx];
        count = 1;
      }
      gsmall[gy * gw + gx] = sum / count;
    }
  }

  // Difference hash: bit i (row-major over 8x8) = gray[row][col] > gray[row][col+1].
  const word0 = new Uint32Array(1);
  const word1 = new Uint32Array(1);
  let w0 = 0, w1 = 0;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const bitIdx = row * 8 + col;
      const a = gsmall[row * gw + col];
      const b = gsmall[row * gw + col + 1];
      if (a > b) {
        if (bitIdx < 32) {
          w0 |= (1 << bitIdx);
        } else {
          w1 |= (1 << (bitIdx - 32));
        }
      }
    }
  }
  return new Uint32Array([w0 >>> 0, w1 >>> 0]);
}

/**
 * Compute Hamming distance between two 64-bit hashes represented as pairs of 32-bit words.
 * @param {number} a0 - First word of hash A.
 * @param {number} a1 - Second word of hash A.
 * @param {number} b0 - First word of hash B.
 * @param {number} b1 - Second word of hash B.
 * @returns {number} Number of differing bits (0-64).
 */
export function hamming64(a0, a1, b0, b1) {
  return popcount32((a0 ^ b0) >>> 0) + popcount32((a1 ^ b1) >>> 0);
}

/**
 * Popcount for a 32-bit unsigned integer using the standard bit trick.
 * @param {number} x - 32-bit unsigned integer.
 * @returns {number} Number of set bits.
 */
function popcount32(x) {
  x = x - ((x >> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
  x = (x + (x >> 4)) & 0x0f0f0f0f;
  return ((x * 0x01010101) >> 24) & 0xff;
}

/**
 * Determine card pitch from a warped card image by sampling color regions.
 * @param {Uint8Array|Uint8ClampedArray} rgba - Warped card RGBA pixels.
 * @param {number} w - Image width.
 * @param {number} h - Image height.
 * @returns {{pitch: 1|2|3|null, confidence: number}} Pitch (1=red, 2=yellow, 3=blue) and confidence.
 */
export function pitchFromStrip(rgba, w, h) {
  const lined = pitchFromLowestLine(rgba, w, h);
  if (lined) return lined;
  return pitchFromBand(rgba, w, h);
}

/**
 * Scan thin horizontal bands from the card top down to above the name banner and return the class of the
 * LOWEST band that is a solid pitch-coloured line. On a pitch stack offset downward the cards underneath show
 * their strips above the top card's, so the lowest line belongs to the top card.
 * @returns {{pitch: 1|2|3, confidence: number}|null}
 */
function pitchFromLowestLine(rgba, w, h) {
  const x0 = Math.floor(0.3 * w), x1 = Math.ceil(0.7 * w);
  const bandH = Math.max(1, Math.round(0.008 * h));
  let found = null;
  for (let y0 = Math.floor(0.01 * h); y0 + bandH <= Math.ceil(0.13 * h); y0 += bandH) {
    const votes = [0, 0, 0];
    let total = 0;
    for (let y = y0; y < y0 + bandH; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        total++;
        const hsv = rgbToHSV(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
        if (hsv.s < 0.35 || hsv.v < 0.25) continue;
        const c = classifyHue(hsv.h);
        if (c !== null) votes[c]++;
      }
    }
    const best = votes.indexOf(Math.max(...votes));
    if (total && votes[best] / total >= 0.5) found = { pitch: best + 1, confidence: votes[best] / total };
  }
  return found;
}

function pitchFromBand(rgba, w, h) {
  const votes = [0, 0, 0]; // red, yellow, blue
  let totalSampled = 0;

  // Top strip: x from 0.30w to 0.70w, y from 0.004h to 0.018h (at least 1 row).
  const stripX0 = Math.floor(0.30 * w);
  const stripX1 = Math.ceil(0.70 * w);
  const stripY0 = Math.floor(PITCH_STRIP_Y0 * h);
  const stripY1 = Math.max(stripY0 + 1, Math.ceil(PITCH_STRIP_Y1 * h));

  for (let y = stripY0; y < stripY1 && y < h; y++) {
    for (let x = stripX0; x < stripX1 && x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx] / 255;
      const g = rgba[idx + 1] / 255;
      const b = rgba[idx + 2] / 255;
      totalSampled++;
      const hsv = rgbToHSV(r, g, b);
      if (hsv.s < 0.35 || hsv.v < 0.25) continue;
      const cls = classifyHue(hsv.h);
      if (cls !== null) votes[cls]++;
    }
  }

  // (No pitch-circle sampling: the top-right circle is the cost icon, red on every card.)

  // Find winning class.
  let bestIdx = -1;
  let bestVotes = 0;
  for (let i = 0; i < 3; i++) {
    if (votes[i] > bestVotes) {
      bestVotes = votes[i];
      bestIdx = i;
    }
  }

  const confidence = totalSampled > 0 ? bestVotes / Math.max(1, totalSampled) : 0;
  let pitch = null;
  if (bestIdx >= 0 && bestVotes >= 0.08 * totalSampled) {
    pitch = bestIdx + 1; // 1=red, 2=yellow, 3=blue
  }

  return { pitch, confidence };
}

/**
 * Convert RGB (0..1) to HSV. h in degrees [0,360), s and v in [0,1].
 * @param {number} r - Red channel (0..1).
 * @param {number} g - Green channel (0..1).
 * @param {number} b - Blue channel (0..1).
 * @returns {{h: number, s: number, v: number}} HSV values.
 */
function rgbToHSV(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : delta / max;
  return { h, s, v: max };
}

/**
 * Classify hue into pitch color class.
 * @param {number} h - Hue in degrees [0, 360).
 * @returns {number|null} 0=red, 1=yellow, 2=blue, or null if unclassified.
 */
function classifyHue(h) {
  if (h < 20 || h >= 335) return 0; // red
  if (h >= 35 && h < 70) return 1;  // yellow
  if (h >= 190 && h < 255) return 2; // blue
  return null;
}
