import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitCardBox } from '../public/js/detect.js';

const CARD_ASPECT = 63 / 88;

function scene(W, H, rects, noise = 4) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const v = 60 + ((i * 7919) % (noise + 1));
    const o = i * 4;
    data[o] = data[o + 1] = data[o + 2] = v;
    data[o + 3] = 255;
  }
  for (const r of rects) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const a = -(r.angle || 0) * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    for (let y = Math.max(0, Math.floor(r.y - r.w)); y < Math.min(H, Math.ceil(r.y + r.h + r.w)); y++) {
      for (let x = Math.max(0, Math.floor(r.x - r.h)); x < Math.min(W, Math.ceil(r.x + r.w + r.h)); x++) {
        const dx = x - cx, dy = y - cy;
        const rx = dx * cos - dy * sin, ry = dx * sin + dy * cos;
        if (Math.abs(rx) <= r.w / 2 && Math.abs(ry) <= r.h / 2) {
          const o = (y * W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = r.v;
        }
      }
    }
  }
  return { data, width: W, height: H };
}

function bbox(quad) {
  const xs = quad.map(p => p[0]), ys = quad.map(p => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function centre(quad) {
  return [quad.reduce((s, p) => s + p[0], 0) / 4, quad.reduce((s, p) => s + p[1], 0) / 4];
}

const CW = 100, CH = Math.round(CW / CARD_ASPECT);

test('upright bright card detected with method fit', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200 }]);
  const r = fitCardBox(img, 350, 270, CW);
  assert.ok(r, 'should find card');
  assert.equal(r.method, 'fit');
  const b = bbox(r.quad);
  assert.ok(Math.abs(b.x0 - 300) <= 4 && Math.abs(b.y0 - 200) <= 4, `x0=${b.x0} y0=${b.y0}`);
  assert.ok(Math.abs(b.x1 - (300 + CW)) <= 4 && Math.abs(b.y1 - (200 + CH)) <= 4, `x1=${b.x1} y1=${b.y1}`);
});

test('click near each inner corner still finds card', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200 }]);
  const corners = [[310, 210], [390, 210], [390, 330], [310, 330]];
  for (const [px, py] of corners) {
    const r = fitCardBox(img, px, py, CW);
    assert.ok(r, `should find card from click (${px},${py})`);
    const b = bbox(r.quad);
    assert.ok(Math.abs(b.x0 - 300) <= 5 && Math.abs(b.y0 - 200) <= 5, `corner (${px},${py}): x0=${b.x0} y0=${b.y0}`);
    assert.ok(Math.abs(b.x1 - (300 + CW)) <= 5 && Math.abs(b.y1 - (200 + CH)) <= 5, `corner (${px},${py}): x1=${b.x1} y1=${b.y1}`);
  }
});

test('size prior off by ±8% still centres correctly', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200 }]);
  for (const cw of [92, 108]) {
    const r = fitCardBox(img, 350, 270, cw);
    assert.ok(r, `cardW=${cw} should find card`);
    const [cx, cy] = centre(r.quad);
    assert.ok(Math.abs(cx - 350) <= 6 && Math.abs(cy - 270) <= 6, `cardW=${cw}: centre=(${cx},${cy})`);
  }
});

test('rotated card by 6 degrees', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200, angle: 6 }]);
  const r = fitCardBox(img, 350, 270, CW);
  assert.ok(r, 'should find rotated card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - 350) <= 6 && Math.abs(cy - 270) <= 6, `centre=(${cx},${cy})`);
  let angle = Math.atan2(r.quad[1][1] - r.quad[0][1], r.quad[1][0] - r.quad[0][0]) * 180 / Math.PI;
  angle = ((angle % 180) + 180) % 180;
  if (angle > 90) angle -= 180;
  assert.ok(Math.abs(angle - 6) <= 4, `angle=${angle}`);
});

test('landscape card returns wider-than-tall bbox', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: 140, h: 100, v: 200 }]);
  const r = fitCardBox(img, 370, 250, CW);
  assert.ok(r, 'should find landscape card');
  const b = bbox(r.quad);
  assert.ok((b.x1 - b.x0) > (b.y1 - b.y0), `bbox w=${b.x1 - b.x0} h=${b.y1 - b.y0}`);
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - 370) <= 6 && Math.abs(cy - 250) <= 6, `centre=(${cx},${cy})`);
});

test('uniform background returns null', () => {
  const img = scene(640, 480, [], 0);
  assert.equal(fitCardBox(img, 320, 240, CW), null);
});

test('two cards side by side with gap', () => {
  const img = scene(640, 480, [
    { x: 150, y: 200, w: CW, h: CH, v: 200 },
    { x: 150 + CW + 12, y: 200, w: CW, h: CH, v: 200 }
  ]);
  const rL = fitCardBox(img, 200, 270, CW);
  assert.ok(rL, 'left card found');
  const [clx] = centre(rL.quad);
  assert.ok(clx >= 150 && clx <= 150 + CW, `left centre x=${clx}`);
  const rR = fitCardBox(img, 320, 270, CW);
  assert.ok(rR, 'right card found');
  const [crx] = centre(rR.quad);
  assert.ok(crx >= 150 + CW + 12 && crx <= 150 + 2 * CW + 12, `right centre x=${crx}`);
});

test('alts array present with valid quads', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200 }]);
  const r = fitCardBox(img, 350, 270, CW);
  assert.ok(r && Array.isArray(r.alts), 'alts should be an array');
  assert.ok(r.alts.length <= 2, `alts length=${r.alts.length}`);
  const [fcx, fcy] = centre(r.quad);
  for (const alt of r.alts) {
    assert.equal(alt.quad.length, 4);
    const [acx, acy] = centre(alt.quad);
    const dist = Math.hypot(acx - fcx, acy - fcy);
    const sameOrient = (bbox(r.quad).x1 - bbox(r.quad).x0) > (bbox(r.quad).y1 - bbox(r.quad).y0);
    const altOrient = (bbox(alt.quad).x1 - bbox(alt.quad).x0) > (bbox(alt.quad).y1 - bbox(alt.quad).y0);
    assert.ok(dist >= 20 || sameOrient !== altOrient, `dist=${dist}`);
  }
});

test('small image with small card', () => {
  const img = scene(200, 200, [{ x: 70, y: 58, w: 60, h: Math.round(60 / CARD_ASPECT), v: 200 }]);
  const r = fitCardBox(img, 100, 100, 60);
  assert.ok(r, 'should find card in small image');
  const [cx, cy] = centre(r.quad);
  const ecx = 70 + 30, ecy = 58 + Math.round(60 / CARD_ASPECT) / 2;
  assert.ok(Math.abs(cx - ecx) <= 6 && Math.abs(cy - ecy) <= 6, `centre=(${cx},${cy}) expected=(${ecx},${ecy})`);
});

test('performance guard under 400ms', () => {
  const img = scene(640, 480, [{ x: 300, y: 200, w: CW, h: CH, v: 200 }]);
  const t0 = performance.now();
  fitCardBox(img, 350, 270, CW);
  assert.ok(performance.now() - t0 < 400, 'fitCardBox should complete in under 400ms');
});
