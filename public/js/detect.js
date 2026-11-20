// public/js/detect.js
import { CANON_W, CANON_H } from './featurize.js';

const CARD_ASPECT = 63 / 88;

/**
 * Detect a card quad in an image around a user-pointed pixel.
 * @param {object} cv - Initialized OpenCV.js instance.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img
 * @param {number} px
 * @param {number} py
 * @param {{roi?: number, cardW?: number}} [opts]
 * @returns {{quad: number[][], method: 'quad'|'box', landscape: boolean, area: number}}
 */
export function detectCard(cv, img, px, py, opts = {}) {
  const w = img.width;
  const h = img.height;
  const roiSide = Math.min(
    opts.roi != null ? opts.roi : Math.round(0.6 * Math.min(w, h)),
    w,
    h
  );
  const cx = px - roiSide / 2;
  const cy = py - roiSide / 2;
  let x0 = Math.round(cx);
  let y0 = Math.round(cy);
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x0 + roiSide > w) x0 = w - roiSide;
  if (y0 + roiSide > h) y0 = h - roiSide;
  const rw = roiSide;
  const rh = roiSide;

  // Build ROI Mat
  const roiMat = new cv.Mat(rh, rw, cv.CV_8UC4);
  try {
    // Crop RGBA data
    const cropped = new Uint8ClampedArray(rw * rh * 4);
    for (let y = 0; y < rh; y++) {
      const srcRow = (y0 + y) * w + x0;
      const dstRow = y * rw;
      for (let x = 0; x < rw; x++) {
        const si = (srcRow + x) * 4;
        const di = (dstRow + x) * 4;
        cropped[di] = img.data[si];
        cropped[di + 1] = img.data[si + 1];
        cropped[di + 2] = img.data[si + 2];
        cropped[di + 3] = img.data[si + 3];
      }
    }
    roiMat.data.set(cropped);

    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const edges = new cv.Mat();
    const dilated = new cv.Mat();
    const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();

    try {
      cv.cvtColor(roiMat, gray, cv.COLOR_RGBA2GRAY);
      // Dim / uneven light: stretch contrast first, then pick Canny thresholds from the median.
      if (!opts._thr) cv.equalizeHist(gray, gray);
      cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      const med = medianGray(blurred.data);
      const lowT = Math.max(20, 0.5 * med), highT = Math.max(60, Math.min(220, 1.2 * med));
      if (opts._thr) {
        // Pass 3: local dark threshold (no dilation) closes card borders that Canny leaves merged with mat art.
        cv.adaptiveThreshold(gray, dilated, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 21, 8);
      } else {
        cv.Canny(blurred, edges, opts._retry ? lowT * 0.5 : lowT, opts._retry ? highT * 0.5 : highT, 3);
        cv.dilate(edges, dilated, kernel);
      }
      cv.findContours(dilated, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      const roiArea = rw * rh;
      const cands = []; // { area, score, corners: [[x,y]x4] in ROI coords }
      const hullCands = []; // same shape; from convex hulls of broken outlines, used only if cands is empty

      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        try {
          const area = cv.contourArea(c);
          if (area < 0.0008 * roiArea || area > 0.95 * roiArea) continue; // low floor: broken outlines have tiny raw area (hull is checked separately)

          const peri = cv.arcLength(c, true);
          const approx = new cv.Mat();
          try {
            cv.approxPolyDP(c, approx, 0.02 * peri, true);
            let quadPts = null;

            if (area >= 0.004 * roiArea && approx.rows === 4 && cv.isContourConvex(approx)) {
              quadPts = [];
              for (let j = 0; j < 4; j++) {
                const p = approx.data32S ? [approx.data32S[j * 2], approx.data32S[j * 2 + 1]] : [approx.data8S[j * 2], approx.data8S[j * 2 + 1]];
                quadPts.push([p[0], p[1]]);
              }
            } else {
              const rect = cv.minAreaRect(c);
              const rectArea = rect.size.width * rect.size.height;
              if (area >= 0.004 * roiArea && rectArea > 0 && area / rectArea > 0.85) {
                quadPts = rotatedRectCorners(rect);
              }
            }

            let fromHull = false;
            if (!quadPts) {
              // Broken outline: the hull of the gappy edge ring is still the card rectangle.
              const hull = new cv.Mat();
              const hullApprox = new cv.Mat();
              try {
                cv.convexHull(c, hull, false, true);
                const hullArea = cv.contourArea(hull);
                if (hullArea >= 0.004 * roiArea && hullArea <= 0.6 * roiArea) {
                  cv.approxPolyDP(hull, hullApprox, 0.02 * cv.arcLength(hull, true), true);
                  const hrect = cv.minAreaRect(hull);
                  const hrectArea = hrect.size.width * hrect.size.height;
                  if (hullApprox.rows === 4) {
                    quadPts = [];
                    for (let j = 0; j < 4; j++) quadPts.push([hullApprox.data32S[j * 2], hullApprox.data32S[j * 2 + 1]]);
                  } else if (hrectArea > 0 && hullArea / hrectArea > 0.88) {
                    quadPts = rotatedRectCorners(hrect);
                  }
                  if (quadPts) fromHull = hullArea;
                }
              } finally {
                hull.delete();
                hullApprox.delete();
              }
            }

            if (!quadPts) continue;

            // Check side ratio
            const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
            const sides = [d(quadPts[0], quadPts[1]), d(quadPts[1], quadPts[2]), d(quadPts[2], quadPts[3]), d(quadPts[3], quadPts[0])];
            const shortSide = Math.min(...sides);
            const longSide = Math.max(...sides);
            if (longSide === 0) continue;
            const ratio = shortSide / longSide;
            if (ratio < 0.55 || ratio > 0.88) continue;

            // Check point inside
            const flat = [];
            for (const p of quadPts) {
              flat.push(Math.round(p[0]), Math.round(p[1]));
            }
            const quadMat = cv.matFromArray(4, 1, cv.CV_32SC2, flat);
            try {
              const dist = cv.pointPolygonTest(quadMat, new cv.Point(px - x0, py - y0), false);
              if (dist < 0) continue;

              // With a known card size (e.g. the PITCH zone) pick the quad closest to one card: on an
              // offset stack the union outline is bigger than the top card. Otherwise the largest
              // qualifying quad (the smallest would be the card's inner art/text frame).
              const qArea = fromHull || area;
              const expected = opts.cardW ? (opts.cardW * opts.cardW) / CARD_ASPECT : 0;
              const score = expected ? -Math.abs(Math.log(qArea / expected)) : qArea;
              (fromHull ? hullCands : cands).push({ area: qArea, score, corners: quadPts });
            } finally {
              quadMat.delete();
            }
          } finally {
            approx.delete();
          }
        } finally {
          c.delete();
        }
      }

      if (!cands.length && hullCands.length) cands.push(...hullCands);
      if (cands.length) {
        // Best first; keep up to 2 clearly different runner-ups (area differs >20%) for the matcher to verify.
        cands.sort((a, b) => b.score - a.score);
        const toImg = (c) => orderAndReturn(c.corners.map(([x, y]) => [x + x0, y + y0]), 'quad', c.area);
        const kept = [cands[0]];
        for (const c of cands) if (kept.length < 3 && kept.every((k) => Math.abs(Math.log(c.area / k.area)) > 0.2)) kept.push(c);
        return { ...toImg(kept[0]), alts: kept.slice(1).map(toImg) };
      }
    } finally {
      contours.delete();
      hierarchy.delete();
      kernel.delete();
      dilated.delete();
      edges.delete();
      blurred.delete();
      gray.delete();
    }
  } finally {
    roiMat.delete();
  }

  if (!opts._retry) return detectCard(cv, img, px, py, { ...opts, _retry: true });
  if (!opts._thr) return detectCard(cv, img, px, py, { ...opts, _thr: true });

  // Fallback box
  const cardW = opts.cardW != null ? opts.cardW : 0.16 * w;
  const cardH = cardW / CARD_ASPECT;
  let bx0 = px - cardW / 2;
  let by0 = py - cardH / 2;
  if (bx0 < 0) bx0 = 0;
  if (by0 < 0) by0 = 0;
  if (bx0 + cardW > w) bx0 = w - cardW;
  if (by0 + cardH > h) by0 = h - cardH;

  const quad = [
    [bx0, by0],
    [bx0 + cardW, by0],
    [bx0 + cardW, by0 + cardH],
    [bx0, by0 + cardH]
  ];
  return orderAndReturn(quad, 'box', cardW * cardH);
}

/**
 * Find ALL card-shaped quads inside a region.
 * @param {object} cv - Initialized OpenCV.js instance.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img
 * @param {{x0: number, y0: number, x1: number, y1: number}} rect - Region in pixels.
 * @param {{pad?: number, cardW?: number, max?: number}} [opts]
 * @returns {Array<{quad: number[][], method: 'quad', landscape: boolean, area: number}>}
 */
export function detectCardsInRect(cv, img, rect, opts = {}) {
  const w = img.width;
  const h = img.height;

  // Clamp rect to image bounds
  let rx0 = Math.max(0, Math.floor(rect.x0));
  let ry0 = Math.max(0, Math.floor(rect.y0));
  let rx1 = Math.min(w, Math.ceil(rect.x1));
  let ry1 = Math.min(h, Math.ceil(rect.y1));

  // Pad by opts.pad (default 0.03 * min(w,h)) on each side
  const pad = opts.pad != null ? opts.pad : 0.03 * Math.min(w, h);
  rx0 = Math.max(0, Math.floor(rx0 - pad));
  ry0 = Math.max(0, Math.floor(ry0 - pad));
  rx1 = Math.min(w, Math.ceil(rx1 + pad));
  ry1 = Math.min(h, Math.ceil(ry1 + pad));

  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw <= 0 || rh <= 0) return [];

  // Build ROI Mat
  const roiMat = new cv.Mat(rh, rw, cv.CV_8UC4);
  try {
    // Crop RGBA data
    const cropped = new Uint8ClampedArray(rw * rh * 4);
    for (let y = 0; y < rh; y++) {
      const srcRow = (ry0 + y) * w + rx0;
      const dstRow = y * rw;
      for (let x = 0; x < rw; x++) {
        const si = (srcRow + x) * 4;
        const di = (dstRow + x) * 4;
        cropped[di] = img.data[si];
        cropped[di + 1] = img.data[si + 1];
        cropped[di + 2] = img.data[si + 2];
        cropped[di + 3] = img.data[si + 3];
      }
    }
    roiMat.data.set(cropped);

    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const edges = new cv.Mat();
    const dilated = new cv.Mat();
    const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();

    try {
      cv.cvtColor(roiMat, gray, cv.COLOR_RGBA2GRAY);
      cv.equalizeHist(gray, gray);
      cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      const med = medianGray(blurred.data);
      cv.Canny(blurred, edges, Math.max(20, 0.5 * med), Math.max(60, Math.min(220, 1.2 * med)), 3);
      cv.dilate(edges, dilated, kernel);
      cv.findContours(dilated, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      const roiArea = rw * rh;
      const candidates = []; // { area, corners: [[x,y]x4] in ROI coords }

      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        try {
          const area = cv.contourArea(c);
          if (area <= 0) continue;

          const peri = cv.arcLength(c, true);
          const approx = new cv.Mat();
          try {
            cv.approxPolyDP(c, approx, 0.02 * peri, true);
            let quadPts = null;

            if (approx.rows === 4 && cv.isContourConvex(approx)) {
              quadPts = [];
              for (let j = 0; j < 4; j++) {
                const p = approx.data32S ? [approx.data32S[j * 2], approx.data32S[j * 2 + 1]] : [approx.data8S[j * 2], approx.data8S[j * 2 + 1]];
                quadPts.push([p[0], p[1]]);
              }
            } else {
              const rect = cv.minAreaRect(c);
              const rectArea = rect.size.width * rect.size.height;
              if (rectArea > 0 && area / rectArea > 0.85) {
                quadPts = rotatedRectCorners(rect);
              }
            }

            if (!quadPts) continue;

            // Check side ratio
            const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
            const sides = [d(quadPts[0], quadPts[1]), d(quadPts[1], quadPts[2]), d(quadPts[2], quadPts[3]), d(quadPts[3], quadPts[0])];
            const shortSide = Math.min(...sides);
            const longSide = Math.max(...sides);
            if (longSide === 0) continue;
            const ratio = shortSide / longSide;
            if (ratio < 0.55 || ratio > 0.88) continue;

            // Size filter
            if (opts.cardW != null) {
              if (shortSide < 0.6 * opts.cardW || shortSide > 1.5 * opts.cardW) continue;
            } else {
              if (area < 0.004 * roiArea || area > 0.6 * roiArea) continue;
            }

            candidates.push({ area, corners: quadPts });
          } finally {
            approx.delete();
          }
        } finally {
          c.delete();
        }
      }

      // Non-max suppression: sort by area DESC, keep if center not inside any kept quad and no kept quad's center is inside it
      candidates.sort((a, b) => b.area - a.area);
      const kept = [];

      for (const cand of candidates) {
        const cx = (cand.corners[0][0] + cand.corners[1][0] + cand.corners[2][0] + cand.corners[3][0]) / 4;
        const cy = (cand.corners[0][1] + cand.corners[1][1] + cand.corners[2][1] + cand.corners[3][1]) / 4;

        let dominated = false;
        for (const k of kept) {
          const kcx = (k.corners[0][0] + k.corners[1][0] + k.corners[2][0] + k.corners[3][0]) / 4;
          const kcy = (k.corners[0][1] + k.corners[1][1] + k.corners[2][1] + k.corners[3][1]) / 4;

          // Check if cand center is inside kept quad
          const flatK = [];
          for (const p of k.corners) {
            flatK.push(Math.round(p[0]), Math.round(p[1]));
          }
          const kMat = cv.matFromArray(4, 1, cv.CV_32SC2, flatK);
          let inside = false;
          try {
            const dist = cv.pointPolygonTest(kMat, new cv.Point(cx, cy), false);
            if (dist >= 0) inside = true;
          } finally {
            kMat.delete();
          }

          // Check if kept center is inside cand quad
          const flatC = [];
          for (const p of cand.corners) {
            flatC.push(Math.round(p[0]), Math.round(p[1]));
          }
          const cMat = cv.matFromArray(4, 1, cv.CV_32SC2, flatC);
          let insideRev = false;
          try {
            const dist = cv.pointPolygonTest(cMat, new cv.Point(kcx, kcy), false);
            if (dist >= 0) insideRev = true;
          } finally {
            cMat.delete();
          }

          if (inside || insideRev) {
            dominated = true;
            break;
          }
        }

        if (!dominated) {
          kept.push(cand);
        }
      }

      // Convert to full-image coords, order each, sort left-to-right by center x, cap at opts.max
      const maxCount = opts.max != null ? opts.max : 8;
      const results = [];
      for (const cand of kept) {
        const quad = cand.corners.map(([x, y]) => [x + rx0, y + ry0]);
        const ordered = orderAndReturn(quad, 'quad', cand.area);
        const cx = (ordered.quad[0][0] + ordered.quad[1][0] + ordered.quad[2][0] + ordered.quad[3][0]) / 4;
        results.push({ ...ordered, _cx: cx });
      }

      results.sort((a, b) => a._cx - b._cx);

      const final = [];
      for (let i = 0; i < Math.min(maxCount, results.length); i++) {
        const r = results[i];
        final.push({ quad: r.quad, method: 'quad', landscape: r.landscape, area: r.area });
      }

      return final;
    } finally {
      contours.delete();
      hierarchy.delete();
      kernel.delete();
      dilated.delete();
      edges.delete();
      blurred.delete();
      gray.delete();
    }
  } finally {
    roiMat.delete();
  }
}

export function orderAndReturn(corners, method, area) {
  // Order clockwise (image coords) by angle around the centroid, starting at the corner nearest the
  // top-left (min x+y). Sorting by y alone breaks near 45 degrees and yields a self-crossing quad.
  const mx = corners.reduce((a, p) => a + p[0], 0) / 4;
  const my = corners.reduce((a, p) => a + p[1], 0) / 4;
  const cyc = [...corners].sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx));
  let start = 0;
  for (let i = 1; i < 4; i++) if (cyc[i][0] + cyc[i][1] < cyc[start][0] + cyc[start][1]) start = i;
  const quad = [0, 1, 2, 3].map((i) => cyc[(start + i) % 4]);

  // Check landscape
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const topEdge = d(quad[0], quad[1]);
  const leftEdge = d(quad[0], quad[3]);
  const landscape = topEdge > leftEdge;

  return { quad, method, landscape, area };
}

/**
 * Warp a detected card quad to canonical size.
 * @param {object} cv - Initialized OpenCV.js instance.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img
 * @param {number[][]} quad - 4 corners [TL, TR, BR, BL].
 * @param {0|90|180|270} [rotation]
 * @returns {{data: Uint8ClampedArray, width: number, height: number}}
 */
export function warpCard(cv, img, quad, rotation = 0) {
  const k = rotation / 90;
  const srcPts = [];
  for (let i = 0; i < 4; i++) {
    const p = quad[(i + k) % 4];
    srcPts.push(p[0], p[1]);
  }

  const dstPts = [
    0, 0,
    CANON_W - 1, 0,
    CANON_W - 1, CANON_H - 1,
    0, CANON_H - 1
  ];

  const srcMat = cv.matFromArray(4, 1, cv.CV_32FC2, srcPts);
  const dstMat = cv.matFromArray(4, 1, cv.CV_32FC2, dstPts);
  const imgMat = new cv.Mat(img.height, img.width, cv.CV_8UC4);
  let M = null;
  const dst = new cv.Mat();

  try {
    imgMat.data.set(img.data);
    M = cv.getPerspectiveTransform(srcMat, dstMat); // OpenCV.js 5: return form (out-param form yields empty Mat)
    cv.warpPerspective(
      imgMat,
      dst,
      M,
      new cv.Size(CANON_W, CANON_H),
      cv.INTER_LINEAR,
      cv.BORDER_REPLICATE
    );
    return {
      data: new Uint8ClampedArray(dst.data),
      width: CANON_W,
      height: CANON_H
    };
  } finally {
    dst.delete();
    if (M) M.delete();
    imgMat.delete();
    dstMat.delete();
    srcMat.delete();
  }
}

/**
 * Get candidate orientations for a detection.
 * @param {{landscape: boolean}} det
 * @returns {number[]}
 */
export function orientations(det) {
  return det.landscape ? [90, 270] : [0, 180];
}


/** Median of 8-bit samples via histogram. */
function medianGray(data) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= data.length / 2) return v; }
  return 128;
}

/** Shrink a quad toward its centroid by `f` (fraction of size), e.g. to drop a sleeve border. */
export function insetQuad(quad, f) {
  const mx = quad.reduce((a, p) => a + p[0], 0) / 4;
  const my = quad.reduce((a, p) => a + p[1], 0) / 4;
  return quad.map(([x, y]) => [mx + (x - mx) * (1 - 2 * f), my + (y - my) * (1 - 2 * f)]);
}

/** Corners of an OpenCV RotatedRect ({center, size, angle in degrees}); version-independent. */
function rotatedRectCorners(rect) {
  const a = (rect.angle * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const hw = rect.size.width / 2, hh = rect.size.height / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [
    rect.center.x + x * c - y * s,
    rect.center.y + x * s + y * c,
  ]);
}
