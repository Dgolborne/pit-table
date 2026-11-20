import sharp from 'sharp';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * Load and profile real overhead webcam frames of playmats.
 * @param {string} dir - Directory containing .jpg/.jpeg/.png frames.
 * @param {number} W - Target width (default 1280).
 * @param {number} H - Target height (default 720).
 * @returns {Promise<Array<{name:string,data:Uint8ClampedArray,width:number,height:number,profile:object}>>}
 */
export async function loadRealBackgrounds(dir, W = 1280, H = 720) {
  const files = (await readdir(dir)).filter(f => /\.(jpe?g|png)$/i.test(f)).sort();
  if (!files.length) throw new Error(`No images found in ${dir}`);
  const out = [];
  for (const name of files) {
    const file = path.join(dir, name);
    const { data, info } = await sharp(file).resize(W, H, { fit: 'cover' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const d = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    out.push({ name, data: d, width: info.width, height: info.height, profile: computeProfile(d, W, H) });
  }
  return out;
}

function computeProfile(d, W, H) {
  const hist = [new Float64Array(256), new Float64Array(256), new Float64Array(256)];
  let sumY = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    hist[0][r]++; hist[1][g]++; hist[2][b]++;
    sumY += 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const total = W * H;
  const white = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let acc = 0, idx = 255;
    for (let v = 0; v < 256; v++) { acc += hist[c][v]; if (acc >= total * 0.995) { idx = v; break; } }
    white[c] = Math.min(1, Math.max(0.25, idx / 255));
  }
  const gridW = 64, gridH = 36;
  const lumGrid = new Float32Array(gridW * gridH);
  const cw = W / gridW, ch = H / gridH;
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      let s = 0, n = 0;
      const x0 = Math.floor(gx * cw), x1 = Math.min(W, Math.floor((gx + 1) * cw));
      const y0 = Math.floor(gy * ch), y1 = Math.min(H, Math.floor((gy + 1) * ch));
      for (let y = y0; y < y1; y++) {
        let row = y * W * 4;
        for (let x = x0; x < x1; x++) {
          const i = row + x * 4;
          s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++;
        }
      }
      lumGrid[gy * gridW + gx] = n ? s / n : 0;
    }
  }
  for (let p = 0; p < 3; p++) {
    const tmp = new Float32Array(lumGrid);
    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(gridH - 1, Math.max(0, gy + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(gridW - 1, Math.max(0, gx + dx));
            s += tmp[yy * gridW + xx]; n++;
          }
        }
        lumGrid[gy * gridW + gx] = s / n;
      }
    }
  }
  const sorted = Array.from(lumGrid).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const lumMedian = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { gain: white, lumGrid, gridW, gridH, lumMedian, meanLum: sumY / total };
}

/**
 * Bilinear sample of the luminance grid at pixel (x,y), normalized by median.
 * @param {object} profile - Profile from loadRealBackgrounds.
 * @param {number} x - Pixel x.
 * @param {number} y - Pixel y.
 * @param {number} W - Frame width.
 * @param {number} H - Frame height.
 * @returns {number} Local light factor in [0.65, 1.35].
 */
export function localLight(profile, x, y, W = 1280, H = 720) {
  const { lumGrid, gridW, gridH, lumMedian } = profile;
  let gx = (x / W) * gridW - 0.5, gy = (y / H) * gridH - 0.5;
  gx = Math.min(gridW - 1.0001, Math.max(0, gx));
  gy = Math.min(gridH - 1.0001, Math.max(0, gy));
  const x0 = Math.floor(gx), y0 = Math.floor(gy);
  const fx = gx - x0, fy = gy - y0;
  const v00 = lumGrid[y0 * gridW + x0], v10 = lumGrid[y0 * gridW + x0 + 1];
  const v01 = lumGrid[(y0 + 1) * gridW + x0], v11 = lumGrid[(y0 + 1) * gridW + x0 + 1];
  const val = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  return Math.min(1.35, Math.max(0.65, val / lumMedian));
}

/**
 * Re-light a card image to match the real scene at (cx,cy).
 * @param {object} img - Card RGBA image {data,width,height}.
 * @param {object} profile - Scene profile.
 * @param {number} cx - Card center x in frame coords.
 * @param {number} cy - Card center y in frame coords.
 * @param {() => number} rng - Random generator.
 * @param {number} W - Frame width.
 * @param {number} H - Frame height.
 * @returns {{data:Uint8ClampedArray,width:number,height:number}} New relit image.
 */
export function relightCard(img, profile, cx, cy, rng, W = 1280, H = 720) {
  const { data, width, height } = img;
  const out = new Uint8ClampedArray(data.length);
  const L = localLight(profile, cx, cy, W, H);
  const jitter = 0.88 + rng() * 0.2;
  const cast = [0, 0, 0];
  for (let c = 0; c < 3; c++) cast[c] = (rng() - 0.5) * 0.06;
  const m = [0, 0, 0];
  for (let c = 0; c < 3; c++) m[c] = profile.gain[c] * L * jitter * (1 + cast[c]);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) { out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0; continue; }
    out[i] = Math.min(255, Math.max(0, data[i] * m[0]));
    out[i + 1] = Math.min(255, Math.max(0, data[i + 1] * m[1]));
    out[i + 2] = Math.min(255, Math.max(0, data[i + 2] * m[2]));
    out[i + 3] = data[i + 3];
  }
  return { data: out, width, height };
}

/**
 * Clone a background with random horizontal/vertical flips.
 * @param {object} bg - Background image object.
 * @param {() => number} rng - Random generator.
 * @returns {Uint8ClampedArray} New RGBA buffer.
 */
export function cloneBackground(bg, rng) {
  const { data, width: W, height: H } = bg;
  const out = new Uint8ClampedArray(data.length);
  const flipH = rng() < 0.5, flipV = rng() < 0.5;
  for (let y = 0; y < H; y++) {
    const sy = flipV ? H - 1 - y : y;
    for (let x = 0; x < W; x++) {
      const sx = flipH ? W - 1 - x : x;
      const si = (sy * W + sx) * 4, di = (y * W + x) * 4;
      out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = data[si + 3];
    }
  }
  return out;
}

/**
 * Simulate phone/webcam stream degradation on a frame.
 * @param {Uint8ClampedArray} data - Input RGBA buffer.
 * @param {number} W - Width.
 * @param {number} H - Height.
 * @param {() => number} rng - Random generator.
 * @param {{owner?: boolean}} [opts] - owner: simulate the owner's local full-res frame instead of the viewer stream.
 * @returns {Promise<{data:Uint8ClampedArray,width:number,height:number,meta:{blur:number,scale:number,quality:number,noise:number}}>}
 */
export async function webcamDegrade(data, W, H, rng, opts = {}) {
  const blur = Math.max(0.3, 0.6 + rng() * 1.2);
  // Viewer stream (default): WebRTC downscale + heavy JPEG. Owner frame (opts.owner): full res, light JPEG.
  const scale = opts.owner ? 0.9 + rng() * 0.1 : 0.45 + rng() * 0.35;
  const quality = opts.owner ? 75 + Math.floor(rng() * 16) : 40 + Math.floor(rng() * 36);
  const noise = 2 + rng() * 6;
  let img = sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width: W, height: H, channels: 4 } });
  img = img.blur(blur).resize(Math.max(1, Math.round(W * scale)), Math.max(1, Math.round(H * scale)));
  const jpeg = await img.jpeg({ quality }).toBuffer();
  const { data: outData } = await sharp(jpeg).resize(W, H, { kernel: 'cubic' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = new Uint8ClampedArray(outData.buffer, outData.byteOffset, outData.byteLength);
  for (let i = 0; i < out.length; i++) {
    if (i % 4 === 3) continue;
    out[i] = Math.min(255, Math.max(0, out[i] + (rng() - 0.5) * 2 * noise));
  }
  return { data: out, width: W, height: H, meta: { blur, scale, quality, noise } };
}
