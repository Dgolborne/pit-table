/**
 * Isomorphic ES module for decoding a YOLOv8 single-class ONNX detector.
 * Works in both browser and Node environments without any imports.
 */

/** The fixed input size (in pixels) expected by the detector model. */
export const DET_SIZE = 640;

/**
 * Letterbox an RGBA image into a CHW float32 tensor of shape [3, size, size].
 *
 * @param {Object} img - Source image.
 * @param {Uint8ClampedArray} img.data - RGBA pixel data (length = width*height*4).
 * @param {number} img.width - Width of the source image in pixels.
 * @param {number} img.height - Height of the source image in pixels.
 * @param {number} [size=DET_SIZE] - Target square size for the letterboxed tensor.
 * @returns {{tensorData: Float32Array, r: number, padX: number, padY: number}}
 *   tensorData: CHW float32 array (R plane, G plane, B plane), values in 0..1.
 *   r: scale factor applied to the original image.
 *   padX: left padding in pixels.
 *   padY: top padding in pixels.
 */
export function letterbox(img, size = DET_SIZE) {
  const { data, width, height } = img;

  const r = Math.min(size / width, size / height);
  const nw = Math.round(width * r);
  const nh = Math.round(height * r);
  const padX = Math.floor((size - nw) / 2);
  const padY = Math.floor((size - nh) / 2);

  // CHW layout: R plane, then G plane, then B plane.
  const tensorData = new Float32Array(3 * size * size);

  // Fill padding with 114/255 for all three channels.
  const padVal = 114 / 255;
  for (let c = 0; c < 3; c++) {
    const planeOffset = c * size * size;
    // Fill entire plane with padding value first.
    tensorData.fill(padVal, planeOffset, planeOffset + size * size);
  }

  // Bilinear resize and write into the letterboxed region.
  for (let y = 0; y < nh; y++) {
    const srcY = y / r;
    const y0 = Math.floor(srcY);
    const fy = srcY - y0;
    const y1 = Math.min(y0 + 1, height - 1);

    for (let x = 0; x < nw; x++) {
      const srcX = x / r;
      const x0 = Math.floor(srcX);
      const fx = srcX - x0;
      const x1 = Math.min(x0 + 1, width - 1);

      // Bilinear weights.
      const w00 = (1 - fx) * (1 - fy);
      const w01 = fx * (1 - fy);
      const w10 = (1 - fx) * fy;
      const w11 = fx * fy;

      // Source pixel indices.
      const idx00 = (y0 * width + x0) * 4;
      const idx01 = (y0 * width + x1) * 4;
      const idx10 = (y1 * width + x0) * 4;
      const idx11 = (y1 * width + x1) * 4;

      // Destination in letterboxed tensor.
      const dy = y + padY;
      const dx = x + padX;

      for (let c = 0; c < 3; c++) {
        const val =
          (data[idx00 + c] * w00 +
            data[idx01 + c] * w01 +
            data[idx10 + c] * w10 +
            data[idx11 + c] * w11) / 255;

        tensorData[c * size * size + dy * size + dx] = val;
      }
    }
  }

  return { tensorData, r, padX, padY };
}

/**
 * Decode raw YOLOv8 output into bounding boxes in original image coordinates.
 *
 * @param {Float32Array} out - Raw model output (output0), shape [1,5,N].
 * @param {number[]} dims - Output dimensions, e.g. [1, 5, 8400].
 * @param {Object} meta - Letterbox metadata.
 * @param {number} meta.r - Scale factor used during letterboxing.
 * @param {number} meta.padX - Left padding in pixels.
 * @param {number} meta.padY - Top padding in pixels.
 * @param {number} meta.width - Original image width.
 * @param {number} meta.height - Original image height.
 * @param {Object} [opts] - Decoding options.
 * @param {number} [opts.conf=0.35] - Minimum confidence score threshold.
 * @param {number} [opts.iou=0.5] - IoU threshold for NMS.
 * @param {number} [opts.max=20] - Maximum number of boxes to return.
 * @returns {{x0: number, y0: number, x1: number, y1: number, score: number}[]}
 *   Array of decoded boxes sorted by score descending, at most `max` entries.
 */
export function decodeBoxes(out, dims, meta, opts = {}) {
  const conf = opts.conf !== undefined ? opts.conf : 0.35;
  const iouThresh = opts.iou !== undefined ? opts.iou : 0.5;
  const maxBoxes = opts.max !== undefined ? opts.max : 20;

  const N = dims[2]; // number of anchors
  const { r, padX, padY, width, height } = meta;

  // Collect candidate boxes above confidence threshold.
  const candidates = [];
  for (let i = 0; i < N; i++) {
    const score = out[4 * N + i];
    if (score < conf) continue;

    const cx = out[i];
    const cy = out[N + i];
    const w = out[2 * N + i];
    const h = out[3 * N + i];

    // Convert from 640-input pixel coords to original image coords.
    let x0 = (cx - w / 2 - padX) / r;
    let y0 = (cy - h / 2 - padY) / r;
    let x1 = (cx + w / 2 - padX) / r;
    let y1 = (cy + h / 2 - padY) / r;

    // Clamp to image bounds.
    x0 = Math.max(0, Math.min(width, x0));
    y0 = Math.max(0, Math.min(height, y0));
    x1 = Math.max(0, Math.min(width, x1));
    y1 = Math.max(0, Math.min(height, y1));

    candidates.push({ x0, y0, x1, y1, score });
  }

  // Sort by score descending for greedy NMS.
  candidates.sort((a, b) => b.score - a.score);

  const kept = [];
  const suppressed = new Array(candidates.length).fill(false);

  for (let i = 0; i < candidates.length && kept.length < maxBoxes; i++) {
    if (suppressed[i]) continue;
    kept.push(candidates[i]);

    for (let j = i + 1; j < candidates.length; j++) {
      if (suppressed[j]) continue;

      const a = candidates[i];
      const b = candidates[j];

      // Compute IoU.
      const ix0 = Math.max(a.x0, b.x0);
      const iy0 = Math.max(a.y0, b.y0);
      const ix1 = Math.min(a.x1, b.x1);
      const iy1 = Math.min(a.y1, b.y1);

      const iw = Math.max(0, ix1 - ix0);
      const ih = Math.max(0, iy1 - iy0);
      const inter = iw * ih;

      const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
      const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
      const union = areaA + areaB - inter;

      if (union > 0 && inter / union > iouThresh) {
        suppressed[j] = true;
      }
    }
  }

  return kept;
}

/**
 * Pick the most relevant box for a given pixel coordinate.
 *
 * @param {{x0: number, y0: number, x1: number, y1: number, score: number}[]} boxes - Array of decoded boxes.
 * @param {number} px - X coordinate in original image space.
 * @param {number} py - Y coordinate in original image space.
 * @returns {{x0: number, y0: number, x1: number, y1: number, score: number}|null}
 *   The box containing (px,py) with the smallest area, or the nearest-centre
 *   box if no box contains the point (within 0.5*max(w,h) of its centre),
 *   or null if no suitable box is found.
 */
export function pickBox(boxes, px, py) {
  let bestContaining = null;
  let bestContainingArea = Infinity;

  let bestNearest = null;
  let bestNearestDist = Infinity;

  for (const box of boxes) {
    const bw = box.x1 - box.x0;
    const bh = box.y1 - box.y0;

    // Check if point is inside the box.
    if (px >= box.x0 && px <= box.x1 && py >= box.y0 && py <= box.y1) {
      const area = bw * bh;
      if (area < bestContainingArea) {
        bestContainingArea = area;
        bestContaining = box;
      }
    }

    // Compute distance from point to box centre.
    const cx = (box.x0 + box.x1) / 2;
    const cy = (box.y0 + box.y1) / 2;
    const dist = Math.hypot(px - cx, py - cy);
    if (dist < bestNearestDist) {
      bestNearestDist = dist;
      bestNearest = box;
    }
  }

  if (bestContaining) return bestContaining;

  // Fallback: nearest-centre box, but only if within 0.5*max(w,h).
  if (bestNearest) {
    const bw = bestNearest.x1 - bestNearest.x0;
    const bh = bestNearest.y1 - bestNearest.y0;
    const threshold = 0.5 * Math.max(bw, bh);
    if (bestNearestDist < threshold) return bestNearest;
  }

  return null;
}

/**
 * Run the full detection pipeline: letterbox, infer, decode.
 *
 * @param {Object} ort - The onnxruntime module (must expose `ort.Tensor`).
 * @param {Object} session - An ONNX InferenceSession instance.
 * @param {Object} img - Source image.
 * @param {Uint8ClampedArray} img.data - RGBA pixel data.
 * @param {number} img.width - Width of the source image.
 * @param {number} img.height - Height of the source image.
 * @param {Object} [opts] - Options passed through to `decodeBoxes`.
 * @returns {Promise<{x0: number, y0: number, x1: number, y1: number, score: number}[]>}
 *   Promise resolving to an array of decoded boxes.
 */
export async function detectBoxes(ort, session, img, opts = {}) {
  const { tensorData, r, padX, padY } = letterbox(img);

  const tensor = new ort.Tensor('float32', tensorData, [1, 3, DET_SIZE, DET_SIZE]);
  const result = await session.run({ images: tensor });

  const outData = result.output0.data;
  const outDims = result.output0.dims;

  const meta = { r, padX, padY, width: img.width, height: img.height };

  return decodeBoxes(outData, outDims, meta, opts);
}
