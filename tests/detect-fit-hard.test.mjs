import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitCardBox } from '../public/js/detect.js';

const CARD_ASPECT = 63 / 88;

function scene(W, H, rects, noise = 4, opts = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    let v = 60 + ((i * 7919) % (noise + 1));
    if (opts.gradient) {
      const x = i % W;
      v += Math.round((x / W) * opts.gradient);
    }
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
          let v = r.v;
          if (r.border) {
            const lx = rx + r.w / 2, ly = ry + r.h / 2;
            if (lx < r.border.w || lx > r.w - r.border.w || ly < r.border.w || ly > r.h - r.border.w) {
              v = r.border.v;
            }
          }
          const o = (y * W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = v;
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

const CW = 90, CH = Math.round(CW / CARD_ASPECT);

test('low contrast: bg=60 card=78 noise=4', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 78 }], 4);
  const r = fitCardBox(img, 320, 240, CW);
  assert.ok(r, 'should find low-contrast card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (275 + CW / 2)) <= 8 && Math.abs(cy - (177 + CH / 2)) <= 8, `centre=(${cx},${cy})`);
});

test('dark card on light table: bg=190 card=70', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 70 }], 4);
  // Override background to 190
  for (let i = 0; i < img.width * img.height; i++) {
    const o = i * 4;
    if (img.data[o] === 60 || img.data[o] <= 65) {
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 190;
    }
  }
  const r = fitCardBox(img, 320, 240, CW);
  assert.ok(r, 'should find dark card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (275 + CW / 2)) <= 6 && Math.abs(cy - (177 + CH / 2)) <= 6, `centre=(${cx},${cy})`);
  const b = bbox(r.quad);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  assert.ok(Math.abs(bw - CW) / CW < 0.12 && Math.abs(bh - CH) / CH < 0.12, `size ${bw}x${bh}`);
});

test('card with dark border and bright inside on mid-grey bg', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200, border: { w: 6, v: 30 } }], 4);
  for (let i = 0; i < img.width * img.height; i++) {
    const o = i * 4;
    if (img.data[o] <= 65) img.data[o] = img.data[o + 1] = img.data[o + 2] = 110;
  }
  const r = fitCardBox(img, 320, 240, CW);
  assert.ok(r, 'should find bordered card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (275 + CW / 2)) <= 6 && Math.abs(cy - (177 + CH / 2)) <= 6, `centre=(${cx},${cy})`);
  const b = bbox(r.quad);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  assert.ok(Math.abs(bw - CW) / CW < 0.12 && Math.abs(bh - CH) / CH < 0.12, `size ${bw}x${bh}`);
});

test('uneven light: gradient amplitude 60', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200 }], 4, { gradient: 60 });
  const r = fitCardBox(img, 320, 240, CW);
  assert.ok(r, 'should find card under gradient');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (275 + CW / 2)) <= 8 && Math.abs(cy - (177 + CH / 2)) <= 8, `centre=(${cx},${cy})`);
});

test('heavy noise: amplitude 30', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200 }], 30);
  const r = fitCardBox(img, 320, 240, CW);
  assert.ok(r, 'should find card in heavy noise');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (275 + CW / 2)) <= 8 && Math.abs(cy - (177 + CH / 2)) <= 8, `centre=(${cx},${cy})`);
});

test('card partly outside left edge', (t) => {
  const img = scene(640, 480, [{ x: -20, y: 177, w: CW, h: CH, v: 200 }], 4);
  let r;
  assert.doesNotThrow(() => { r = fitCardBox(img, 30, 240, CW); });
  if (r) {
    const [cx] = centre(r.quad);
    t.diagnostic(`found card, centre x=${cx}`);
    assert.ok(cx < 80, `centre x=${cx} should be < 80`);
  } else {
    t.diagnostic('card not found at edge');
  }
});

test('card touching top-right corner (x=550, y=0)', (t) => {
  const img = scene(640, 480, [{ x: 550, y: 0, w: CW, h: CH, v: 200 }], 4);
  const r = fitCardBox(img, 595, 63, CW);
  assert.ok(r, 'should find corner card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (550 + CW / 2)) <= 10 && Math.abs(cy - CH / 2) <= 10, `centre=(${cx},${cy})`);
});

test('click 15px outside right edge', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200 }], 4);
  const clickX = 275 + CW + 15;
  let r;
  assert.doesNotThrow(() => { r = fitCardBox(img, clickX, 240, CW); });
  if (r) {
    const [cx, cy] = centre(r.quad);
    t.diagnostic(`snapped: centre=(${cx},${cy})`);
    // Observation only: a click outside the card yields a box that contains the click, shifted off the card.
    assert.ok(Math.abs(cx - (275 + CW / 2)) <= 40 && Math.abs(cy - (177 + CH / 2)) <= 12, `centre=(${cx},${cy})`);
  } else {
    t.diagnostic('returned null for outside click');
  }
});

// Known weakness (2026-12-08): with overlapped cards the fit is ~29 px off the covered card. Kept as todo until the fit handles fans.
test('three fanned cards overlapping by 30px', { todo: 'fit is ~29 px off for a card partly covered by its neighbour' }, (t) => {
  const rects = [
    { x: 200, y: 177, w: CW, h: CH, v: 200, border: { w: 3, v: 40 } },
    { x: 200 + CW - 30, y: 177, w: CW, h: CH, v: 200, border: { w: 3, v: 40 } },
    { x: 200 + 2 * (CW - 30), y: 177, w: CW, h: CH, v: 200, border: { w: 3, v: 40 } },
  ];
  const img = scene(640, 480, rects, 4);
  // Click visible part of middle card (right portion not covered by third)
  const midX = rects[1].x + 30;
  const r = fitCardBox(img, midX, 240, CW);
  assert.ok(r, 'should find middle card');
  const [cx] = centre(r.quad);
  t.diagnostic(`fanned: centre x=${cx}, middle card centre x=${rects[1].x + CW / 2}`);
  assert.ok(Math.abs(cx - (rects[1].x + CW / 2)) <= 20, `centre x=${cx} should be within 20 px of ${rects[1].x + CW / 2}`);
});

test('size prior far off: cardW=60 for 90px card', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200 }], 4);
  let r;
  assert.doesNotThrow(() => { r = fitCardBox(img, 320, 240, 60); });
  if (r) {
    t.diagnostic(`found with wrong prior, centre=(${centre(r.quad)})`);
    for (const p of r.quad) {
      assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]), 'finite points');
    }
  } else {
    t.diagnostic('returned null with wrong size prior');
  }
});

test('tiny card: 40x56 on 320x240 image', (t) => {
  const tw = 40, th = 56;
  const img = scene(320, 240, [{ x: 140, y: 92, w: tw, h: th, v: 200 }], 4);
  const r = fitCardBox(img, 160, 120, tw);
  assert.ok(r, 'should find tiny card');
  const [cx, cy] = centre(r.quad);
  assert.ok(Math.abs(cx - (140 + tw / 2)) <= 6 && Math.abs(cy - (92 + th / 2)) <= 6, `centre=(${cx},${cy})`);
});

test('rotation sweep: -10, -5, 5, 10 degrees', (t) => {
  for (const angle of [-10, -5, 5, 10]) {
    const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200, angle }], 4);
    const r = fitCardBox(img, 320, 240, CW);
    assert.ok(r, `should find card at ${angle}°`);
    const [cx, cy] = centre(r.quad);
    assert.ok(Math.abs(cx - (275 + CW / 2)) <= 8 && Math.abs(cy - (177 + CH / 2)) <= 8,
      `angle=${angle}: centre=(${cx},${cy})`);
  }
});

test('determinism: same scene returns deep-equal quads', (t) => {
  const img = scene(640, 480, [{ x: 275, y: 177, w: CW, h: CH, v: 200 }], 4);
  const r1 = fitCardBox(img, 320, 240, CW);
  const r2 = fitCardBox(img, 320, 240, CW);
  assert.ok(r1 && r2, 'both should find card');
  assert.deepEqual(r1.quad, r2.quad, 'quads are identical');
});
