/**
 * Pure image augmentation utilities for a webcam card-recognition stress test.
 * All randomness is supplied via an `rng()` argument returning [0, 1).
 * @module scripts/lib/augment.mjs
 */

/**
 * Convert HSV to RGB.
 * @param {number} h Hue in degrees [0, 360)
 * @param {number} s Saturation [0, 1]
 * @param {number} v Value [0, 1]
 * @returns {[number, number, number]} RGB in [0, 255]
 */
function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * Simulates a card sleeve around the given card image.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} card Source card image.
 * @param {() => number} rng Random number generator returning [0, 1).
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} New sleeved image.
 */
export function sleeveCard(card, rng) {
  const w = card.width;
  const h = card.height;
  const t = Math.round(w * (0.025 + 0.03 * rng()));
  const nw = w + 2 * t;
  const nh = h + 2 * t;

  // Determine sleeve color
  let r, g, b;
  if (rng() < 0.5) {
    [r, g, b] = [20, 20, 25];
  } else {
    const hue = rng() * 360;
    const sat = 0.6 + rng() * 0.3; // 0.6 - 0.9
    const val = 0.3 + rng() * 0.4; // 0.3 - 0.7
    [r, g, b] = hsvToRgb(hue, sat, val);
  }

  const data = new Uint8ClampedArray(nw * nh * 4);

  // Fill border with sleeve color and rounded outer corners
  const radius = 2 * t;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let inside = true;
      // Check rounded corners
      if (x < radius && y < radius) {
        const dx = radius - x, dy = radius - y;
        if (dx * dx + dy * dy > radius * radius) inside = false;
      } else if (x >= nw - radius && y < radius) {
        const dx = x - (nw - 1 - radius), dy = radius - y;
        if (dx * dx + dy * dy > radius * radius) inside = false;
      } else if (x < radius && y >= nh - radius) {
        const dx = radius - x, dy = y - (nh - 1 - radius);
        if (dx * dx + dy * dy > radius * radius) inside = false;
      } else if (x >= nw - radius && y >= nh - radius) {
        const dx = x - (nw - 1 - radius), dy = y - (nh - 1 - radius);
        if (dx * dx + dy * dy > radius * radius) inside = false;
      }

      const idx = (y * nw + x) * 4;
      if (inside) {
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      } else {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
  }

  // Copy card into center
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const srcIdx = (y * w + x) * 4;
      const dstIdx = ((y + t) * nw + (x + t)) * 4;
      data[dstIdx] = card.data[srcIdx];
      data[dstIdx + 1] = card.data[srcIdx + 1];
      data[dstIdx + 2] = card.data[srcIdx + 2];
      data[dstIdx + 3] = card.data[srcIdx + 3];
    }
  }

  // Glossy sheen: diagonal linear band
  const angleDeg = 20 + rng() * 50; // 20-70 degrees
  const angleRad = (angleDeg * Math.PI) / 180;
  const diag = Math.sqrt(nw * nw + nh * nh);
  const bandWidth = diag * (0.15 + rng() * 0.20); // 15-35% of diagonal
  const bandCenter = rng() * diag; // random position along the diagonal axis
  const sheenFactor = 0.10 + rng() * 0.20; // 0.10 - 0.30

  // Direction vector perpendicular to the band (the band runs at angleDeg, so normal is angleDeg+90)
  const nx = Math.cos(angleRad + Math.PI / 2);
  const ny = Math.sin(angleRad + Math.PI / 2);

  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const idx = (y * nw + x) * 4;
      if (data[idx + 3] === 0) continue;

      // Project pixel onto the normal axis relative to image center
      const px = x - nw / 2;
      const py = y - nh / 2;
      const proj = px * nx + py * ny;
      const dist = Math.abs(proj - bandCenter);

      if (dist < bandWidth) {
        // cos^2 falloff across the band
        const tNorm = dist / bandWidth; // 0 at center, 1 at edge
        const falloff = Math.pow(Math.cos(tNorm * Math.PI / 2), 2);
        const blend = sheenFactor * falloff;

        data[idx] = Math.min(255, data[idx] + (255 - data[idx]) * blend);
        data[idx + 1] = Math.min(255, data[idx + 1] + (255 - data[idx + 1]) * blend);
        data[idx + 2] = Math.min(255, data[idx + 2] + (255 - data[idx + 2]) * blend);
      }
    }
  }

  return { data, width: nw, height: nh };
}

/**
 * Apply lighting effects: color temperature, gamma, exposure, vignette, and sensor noise.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img Source image.
 * @param {() => number} rng Random number generator returning [0, 1).
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} New lit image.
 */
export function lighting(img, rng) {
  const w = img.width;
  const h = img.height;
  const data = new Uint8ClampedArray(img.data);

  // (a) Color temperature shift
  const k = (rng() * 2 - 1) * 0.18; // [-0.18, 0.18]

  // (b) Gamma
  const gamma = 0.7 + rng() * 0.8; // [0.7, 1.5]
  const invGamma = 1 / gamma;

  // (c) Exposure gain
  const gain = 0.55 + rng() * 0.75; // [0.55, 1.3]

  // (d) Uneven illumination parameters
  const a = 0.1 + rng() * 0.35; // [0.1, 0.45]
  const cx = rng() * w;
  const cy = rng() * h;
  const maxR = Math.sqrt(w * w + h * h) / 2;

  // (e) Sensor noise sigma
  const sigma = 2 + rng() * 7; // [2, 9]

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;

      // Radial vignette factor
      const dx = x - cx;
      const dy = y - cy;
      const distSq = dx * dx + dy * dy;
      const f = 1 - a * (distSq / (maxR * maxR));

      for (let c = 0; c < 3; c++) {
        let val = data[idx + c] / 255;

        // Color temperature
        if (c === 0) val *= (1 + k);
        else if (c === 2) val *= (1 - k);

        // Gamma
        val = Math.pow(Math.max(0, val), invGamma);

        // Exposure gain
        val *= gain;

        // Vignette
        val *= f;

        // Sensor noise
        val += ((rng() + rng() + rng() - 1.5) * sigma) / 255;

        data[idx + c] = Math.max(0, Math.min(255, Math.round(val * 255)));
      }
    }
  }

  return { data, width: w, height: h };
}

/**
 * Add specular glare hotspots to the image.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} img Source image.
 * @param {() => number} rng Random number generator returning [0, 1).
 * @param {number} [n=1+floor(rng()*2)] Number of hotspots (default computed from rng).
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} New image with glare.
 */
export function glare(img, rng, n = 1 + Math.floor(rng() * 2)) {
  const w = img.width;
  const h = img.height;
  const data = new Uint8ClampedArray(img.data);
  const minDim = Math.min(w, h);

  for (let i = 0; i < n; i++) {
    // Random position
    const px = rng() * w;
    const py = rng() * h;

    // Radii: 3-10% of min(w,h), random aspect
    const rx = minDim * (0.03 + rng() * 0.07);
    const ry = minDim * (0.03 + rng() * 0.07);

    // Intensity
    const intensity = 0.5 + rng() * 0.45; // [0.5, 0.95]

    // Blend target color
    const tr = 255, tg = 255, tb = 250;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x - px) / rx;
        const dy = (y - py) / ry;
        const d2 = dx * dx + dy * dy;

        if (d2 < 1) {
          const idx = (y * w + x) * 4;
          // Smooth falloff: (1 - d^2)^2
          const falloff = Math.pow(1 - d2, 2);
          const blend = intensity * falloff;

          data[idx] = Math.min(255, data[idx] + (tr - data[idx]) * blend);
          data[idx + 1] = Math.min(255, data[idx + 1] + (tg - data[idx + 1]) * blend);
          data[idx + 2] = Math.min(255, data[idx + 2] + (tb - data[idx + 2]) * blend);
        }
      }
    }
  }

  return { data, width: w, height: h };
}

/**
 * Generate a random quadrilateral representing a rotated/perspective-distorted card.
 * @param {number} cx Center x coordinate.
 * @param {number} cy Center y coordinate.
 * @param {number} w Card width.
 * @param {number} h Card height.
 * @param {() => number} rng Random number generator returning [0, 1).
 * @param {{anyAngle?: boolean, persp?: number}} [options] Options for angle range and perspective jitter.
 * @returns {{corners: [number, number][], angle: number}} Four corner points (TL, TR, BR, BL) and the rotation angle in degrees.
 */
export function randomQuad(cx, cy, w, h, rng, { anyAngle = true, persp = 0.15 } = {}) {
  const angleDeg = anyAngle ? rng() * 360 : (rng() * 24 - 12);
  const angleRad = (angleDeg * Math.PI) / 180;

  // Unrotated corners relative to center: TL, TR, BR, BL
  const hw = w / 2;
  const hh = h / 2;
  const baseCorners = [
    [-hw, -hh], // TL
    [hw, -hh],  // TR
    [hw, hh],   // BR
    [-hw, hh],  // BL
  ];

  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);

  const corners = baseCorners.map(([bx, by]) => {
    // Rotate around center
    let rx = bx * cosA - by * sinA;
    let ry = bx * sinA + by * cosA;

    // Perspective-like jitter
    rx += (rng() * 2 - 1) * persp * w;
    ry += (rng() * 2 - 1) * persp * w;

    return [cx + rx, cy + ry];
  });

  return { corners, angle: angleDeg };
}
