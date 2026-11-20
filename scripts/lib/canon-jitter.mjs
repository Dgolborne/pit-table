/**
 * Simulate webcam conditions on a straightened card image to produce a jittered variant.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} canon - Source RGBA image (~448x616).
 * @param {() => number} rng - Random number generator returning [0, 1).
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} New jittered image; input is never mutated.
 */
export function jitterCanon(canon, rng) {
  const { data, width, height } = canon;
  const out = new Uint8ClampedArray(data.length);
  const W = width, H = height;

  // Step 1: Colour cast gains
  let gR = 1, gG = 1, gB = 1;
  const mode = rng();
  if (mode < 0.4) {
    gR = 1.05 + rng() * 0.25;
    gG = 0.95 + rng() * 0.15;
    gB = 0.6 + rng() * 0.3;
  } else if (mode < 0.7) {
    gR = 0.7 + rng() * 0.25;
    gG = 0.95 + rng() * 0.1;
    gB = 1.05 + rng() * 0.25;
  } else {
    gG = 0.8 + rng() * 0.4;
    gR = 0.9 + rng() * 0.2;
    gB = 0.9 + rng() * 0.2;
  }

  // Step 2: Exposure
  const e = 0.55 + rng() * 0.8;

  // Step 3: Gamma LUT (combines gain, exposure, gamma)
  const gamma = 0.7 + rng() * 0.8;
  const lutR = new Uint8ClampedArray(256);
  const lutG = new Uint8ClampedArray(256);
  const lutB = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const nr = Math.min(255, Math.max(0, v * gR * e));
    const ng = Math.min(255, Math.max(0, v * gG * e));
    const nb = Math.min(255, Math.max(0, v * gB * e));
    lutR[v] = Math.round(255 * Math.pow(nr / 255, gamma));
    lutG[v] = Math.round(255 * Math.pow(ng / 255, gamma));
    lutB[v] = Math.round(255 * Math.pow(nb / 255, gamma));
  }

  // Apply LUT to RGB, copy alpha
  for (let i = 0; i < data.length; i += 4) {
    out[i] = lutR[data[i]];
    out[i + 1] = lutG[data[i + 1]];
    out[i + 2] = lutB[data[i + 2]];
    out[i + 3] = data[i + 3];
  }

  // Step 4: Contrast reduction (haze)
  if (rng() < 0.5) {
    const k = 0.1 + rng() * 0.25;
    const offset = -20 + rng() * 60;
    const target = 128 + offset;
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const v = out[i + c];
        out[i + c] = Math.round(v * (1 - k) + target * k);
      }
    }
  }

  // Step 5: Specular glare
  if (rng() < 0.6) {
    const numBlobs = 1 + (rng() < 0.5 ? 1 : 0);
    for (let b = 0; b < numBlobs; b++) {
      const cx = rng() * W;
      const cy = rng() * H;
      const rx = (0.08 + rng() * 0.22) * W;
      const ry = (0.05 + rng() * 0.15) * H;
      const angle = rng() * Math.PI;
      const s = 0.5 + rng() * 0.5;
      const cosA = Math.cos(angle), sinA = Math.sin(angle);
      const x0 = Math.max(0, Math.floor(cx - rx));
      const x1 = Math.min(W - 1, Math.ceil(cx + rx));
      const y0 = Math.max(0, Math.floor(cy - ry));
      const y1 = Math.min(H - 1, Math.ceil(cy + ry));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx, dy = y - cy;
          const rx2 = (dx * cosA + dy * sinA) / rx;
          const ry2 = (-dx * sinA + dy * cosA) / ry;
          const d2 = rx2 * rx2 + ry2 * ry2;
          if (d2 < 1) {
            const w = s * Math.pow(1 - d2, 2);
            const idx = (y * W + x) * 4;
            for (let c = 0; c < 3; c++) {
              out[idx + c] = Math.round(out[idx + c] + (255 - out[idx + c]) * w);
            }
          }
        }
      }
    }
  }

  // Step 6: Blur (3x3 box, separable)
  if (rng() < 0.4) {
    const tmp = new Uint8ClampedArray(out.length);
    // Horizontal pass
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(W - 1, Math.max(0, x + dx));
          const idx = (y * W + xx) * 4;
          sr += out[idx]; sg += out[idx + 1]; sb += out[idx + 2]; sa += out[idx + 3]; n++;
        }
        const oidx = (y * W + x) * 4;
        tmp[oidx] = Math.round(sr / n);
        tmp[oidx + 1] = Math.round(sg / n);
        tmp[oidx + 2] = Math.round(sb / n);
        tmp[oidx + 3] = Math.round(sa / n);
      }
    }
    // Vertical pass
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(H - 1, Math.max(0, y + dy));
          const idx = (yy * W + x) * 4;
          sr += tmp[idx]; sg += tmp[idx + 1]; sb += tmp[idx + 2]; sa += tmp[idx + 3]; n++;
        }
        const oidx = (y * W + x) * 4;
        out[oidx] = Math.round(sr / n);
        out[oidx + 1] = Math.round(sg / n);
        out[oidx + 2] = Math.round(sb / n);
        out[oidx + 3] = Math.round(sa / n);
      }
    }
  }

  // Step 7: Sensor noise (Box-Muller)
  const sigma = rng() * 6;
  if (sigma > 0) {
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const u1 = Math.max(1e-12, rng());
        const u2 = rng();
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        out[i + c] = Math.min(255, Math.max(0, Math.round(out[i + c] + sigma * z)));
      }
    }
  }

  return { data: out, width: W, height: H };
}

/**
 * Render a straightened card as a small, soft webcam card: box-downscale to a random width of 70–130 px
 * (keeping aspect), bilinear-upscale back to the original size, 1–2 passes of 3x3 box blur and mild noise.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} canon - RGBA (~448x616).
 * @param {() => number} rng
 * @returns {{data: Uint8ClampedArray, width: number, height: number}} new image (input untouched)
 */
export function lowresCanon(canon, rng) {
  const W = canon.width;
  const H = canon.height;
  const src = canon.data;

  // Random target small size
  const tw = Math.round(70 + rng() * 60);
  const th = Math.round(tw * H / W);

  // Box downscale: each small pixel = mean of source pixels in its block
  const small = new Uint8ClampedArray(tw * th * 4);
  for (let sy = 0; sy < th; sy++) {
    const y0 = Math.floor(sy * H / th);
    const y1 = Math.max(y0 + 1, Math.floor((sy + 1) * H / th));
    for (let sx = 0; sx < tw; sx++) {
      const x0 = Math.floor(sx * W / tw);
      const x1 = Math.max(x0 + 1, Math.floor((sx + 1) * W / tw));
      let rSum = 0, gSum = 0, bSum = 0, count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * W + x) * 4;
          rSum += src[idx];
          gSum += src[idx + 1];
          bSum += src[idx + 2];
          count++;
        }
      }
      const oidx = (sy * tw + sx) * 4;
      small[oidx] = Math.round(rSum / count);
      small[oidx + 1] = Math.round(gSum / count);
      small[oidx + 2] = Math.round(bSum / count);
      small[oidx + 3] = 255;
    }
  }

  // Bilinear upscale back to W x H
  const up = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) * tw / W - 0.5;
    const iy0 = Math.max(0, Math.min(th - 1, Math.floor(fy)));
    const iy1 = Math.max(0, Math.min(th - 1, iy0 + 1));
    const ty = fy - iy0;
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5) * tw / W - 0.5;
      const ix0 = Math.max(0, Math.min(tw - 1, Math.floor(fx)));
      const ix1 = Math.max(0, Math.min(tw - 1, ix0 + 1));
      const tx = fx - ix0;

      // Sample four corners from small image
      const i00 = (iy0 * tw + ix0) * 4;
      const i10 = (iy0 * tw + ix1) * 4;
      const i01 = (iy1 * tw + ix0) * 4;
      const i11 = (iy1 * tw + ix1) * 4;

      for (let c = 0; c < 3; c++) {
        const v00 = small[i00 + c];
        const v10 = small[i10 + c];
        const v01 = small[i01 + c];
        const v11 = small[i11 + c];
        const top = v00 * (1 - tx) + v10 * tx;
        const bot = v01 * (1 - tx) + v11 * tx;
        up[(y * W + x) * 4 + c] = Math.round(top * (1 - ty) + bot * ty);
      }
      up[(y * W + x) * 4 + 3] = 255;
    }
  }

  // 3x3 box blur, 1-2 passes on RGB, alpha copied
  const passes = 1 + (rng() < 0.5 ? 1 : 0);
  let cur = up;
  for (let p = 0; p < passes; p++) {
    const next = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let rSum = 0, gSum = 0, bSum = 0, count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = Math.max(0, Math.min(H - 1, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const nx = Math.max(0, Math.min(W - 1, x + dx));
            const idx = (ny * W + nx) * 4;
            rSum += cur[idx];
            gSum += cur[idx + 1];
            bSum += cur[idx + 2];
            count++;
          }
        }
        const oidx = (y * W + x) * 4;
        next[oidx] = Math.round(rSum / count);
        next[oidx + 1] = Math.round(gSum / count);
        next[oidx + 2] = Math.round(bSum / count);
        next[oidx + 3] = cur[oidx + 3];
      }
    }
    cur = next;
  }

  // Add mild noise to RGB
  const n = 1 + rng() * 4;
  for (let i = 0; i < W * H; i++) {
    const idx = i * 4;
    for (let c = 0; c < 3; c++) {
      cur[idx + c] = Math.max(0, Math.min(255, Math.round(cur[idx + c] + (rng() - 0.5) * 2 * n)));
    }
    cur[idx + 3] = 255;
  }

  return { data: cur, width: W, height: H };
}
