import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderAndReturn, orientations, insetQuad } from '../public/js/detect.js';
import { confidence, SLEEVE_INSETS, LEARN_MIN, HYP_BUDGET_MS } from '../public/js/match.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const quadNear = (q, e) => q.length === e.length && q.every((p, i) => near(p[0], e[i][0]) && near(p[1], e[i][1]));

// ── orderAndReturn: sorts by atan2 around centroid, starts at min(x+y), returns {quad,method,landscape,area} ──
test('orderAndReturn – upright portrait rectangle in all cyclic and reversed orders', () => {
  // Upright portrait: x∈[100,163], y∈[200,288]; centroid (131.5, 244)
  const TL = [100, 200], TR = [163, 200], BR = [163, 288], BL = [100, 288];
  // atan2 order around centroid: TL(−2.678) → BL(2.678) → BR(0.464) → TR(−0.464)
  // min(x+y): TL=300 < TR=363 < BR=451 < BL=388 → start = TL
  const expected = [TL, TR, BR, BL];

  const cyclicOrders = [
    [TL, TR, BR, BL],
    [TR, BR, BL, TL],
    [BR, BL, TL, TR],
    [BL, TL, TR, BR],
    // reversed (counter-clockwise) starting from each corner
    [TL, BL, BR, TR],
    [BL, BR, TR, TL],
    [BR, TR, TL, BL],
    [TR, TL, BL, BR],
  ];

  for (const corners of cyclicOrders) {
    const r = orderAndReturn(corners, 'quad', 5000);
    assert.deepEqual(r.quad, expected, `cyclic order ${JSON.stringify(corners)}`);
    assert.equal(r.method, 'quad');
    assert.equal(r.area, 5000);
    assert.equal(r.landscape, false); // topEdge=63 < leftEdge=88
  }
});

test('orderAndReturn – landscape rectangle detected as landscape', () => {
  // Landscape: x∈[100,200], y∈[200,250]; centroid (150, 225)
  const TL = [100, 200], TR = [200, 200], BR = [200, 250], BL = [100, 250];
  // atan2: TL(−2.819) → BL(2.819) → BR(0.464) → TR(−0.464)
  // min(x+y): TL=300 < TR=400 < BL=350 < BR=450 → start = TL
  const expected = [TL, TR, BR, BL];
  const r = orderAndReturn([TL, TR, BR, BL], 'fit', 5000);
  assert.deepEqual(r.quad, expected);
  assert.equal(r.landscape, true); // topEdge=100 > leftEdge=50
});

test('orderAndReturn – rectangle rotated 20° preserves same point set', () => {
  const TL = [100, 200], TR = [163, 200], BR = [163, 288], BL = [100, 288];
  const cx = 131.5, cy = 244;
  const a = (20 * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const rot = ([x, y]) => [cx + (x - cx) * cos - (y - cy) * sin,
                           cy + (x - cx) * sin + (y - cy) * cos];
  const rCorners = [TL, TR, BR, BL].map(rot);
  const r = orderAndReturn(rCorners, 'quad', 5000);
  assert.equal(r.quad.length, 4);
  for (const orig of rCorners) {
    const found = r.quad.some(p => Math.abs(p[0] - orig[0]) < 1e-9 && Math.abs(p[1] - orig[1]) < 1e-9);
    assert.ok(found, `rotated output missing original point ${orig}`);
  }
});

// ── orientations: landscape → [90,270]; portrait → [0,180] ──
test('orientations – portrait detection returns [0, 180]', () => {
  const det = orderAndReturn([[100,200],[163,200],[163,288],[100,288]], 'quad', 5000);
  assert.deepEqual(orientations(det), [0, 180]);
});

test('orientations – landscape detection returns [90, 270]', () => {
  const det = orderAndReturn([[100,200],[200,200],[200,250],[100,250]], 'quad', 5000);
  assert.deepEqual(orientations(det), [90, 270]);
});

// ── insetQuad: scales each point toward centroid by (1−2f); f=0 returns new equal arrays ──
test('insetQuad – f=0 returns new arrays with same values, input not mutated', () => {
  const q = [[10, 20], [30, 20], [30, 40], [10, 40]];
  const r = insetQuad(q, 0);
  assert.notEqual(r, q);
  for (let i = 0; i < 4; i++) {
    assert.notEqual(r[i], q[i]);
    assert.deepEqual(r[i], q[i]);
  }
});

test('insetQuad – exact values on square [[0,0],[100,0],[100,100],[0,100]]', () => {
  const sq = [[0,0],[100,0],[100,100],[0,100]]; // centroid (50,50)
  // f=0.045 → scale = 1−0.09 = 0.91
  const r1 = insetQuad(sq, 0.045);
  assert.ok(quadNear(r1, [[4.5,4.5],[95.5,4.5],[95.5,95.5],[4.5,95.5]]), JSON.stringify(r1));
  // f=0.1 → scale = 1−0.2 = 0.8
  const r2 = insetQuad(sq, 0.1);
  assert.ok(quadNear(r2, [[10,10],[90,10],[90,90],[10,90]]), JSON.stringify(r2));
});

test('insetQuad – negative f grows the square', () => {
  const sq = [[0,0],[100,0],[100,100],[0,100]]; // centroid (50,50)
  // f=−0.05 → scale = 1+0.1 = 1.1
  const r = insetQuad(sq, -0.05);
  assert.ok(quadNear(r, [[-5,-5],[105,-5],[105,105],[-5,105]]), JSON.stringify(r));
});

test('insetQuad – centroid unchanged for various f on irregular quad', () => {
  const q = [[10,5],[90,12],[84,130],[4,118]]; // centroid (47, 66.25)
  for (const f of [-0.09, 0.045, 0.2]) {
    const r = insetQuad(q, f);
    const mx = r.reduce((a, p) => a + p[0], 0) / 4;
    const my = r.reduce((a, p) => a + p[1], 0) / 4;
    assert.ok(Math.abs(mx - 47) < 1e-9, `centroid x drift at f=${f}: ${mx}`);
    assert.ok(Math.abs(my - 66.25) < 1e-9, `centroid y drift at f=${f}: ${my}`);
  }
});

// ── confidence: max(0,min(1,(top−0.45)*2)) * min(1,margin*10+0.3); empty→0 ──
test('confidence – empty or null returns 0', () => {
  assert.equal(confidence([]), 0);
  assert.equal(confidence(null), 0);
});

test('confidence – single result uses margin=score (no second element)', () => {
  // top=0.8, margin=0.8−0=0.8 → base=(0.35)*2=0.7, mult=min(1,8.3)=1 → 0.7
  assert.ok(near(confidence([{ score: 0.8 }]), 0.7));
});

test('confidence – large gap yields higher value than tiny gap', () => {
  // Large gap: top=0.9, second=0.3 → base=(0.45)*2=0.9, mult=min(1,6.3)=1 → 0.9
  const big = confidence([{ score: 0.9 }, { score: 0.3 }]);
  // Tiny gap: top=0.7, second=0.69 → base=(0.25)*2=0.5, mult=min(1,1.1)=1 → 0.5
  const small = confidence([{ score: 0.7 }, { score: 0.69 }]);
  assert.ok(big > small, `expected ${big} > ${small}`);
  assert.ok(near(big, 0.9), String(big));
  assert.ok(near(small, 0.2), String(small));
});

test('confidence – result in [0,1] for varied inputs', () => {
  const cases = [
    [{ score: 0.5 }, { score: 0.49 }],
    [{ score: 0.225 }, { score: 0.1 }],
    [{ score: 1.0 }, { score: 0.0 }],
    [{ score: 0.7 }, { score: 0.68 }],
    [{ score: 0.95 }, { score: 0.1 }],
    [{ score: 0.3 }, { score: 0.2 }],
  ];
  for (const c of cases) {
    const v = confidence(c);
    assert.ok(v >= 0 && v <= 1, `confidence ${v} out of [0,1] for ${JSON.stringify(c)}`);
  }
});

// ── Constants: SLEEVE_INSETS array starting with 0; LEARN_MIN=0.8; HYP_BUDGET_MS positive ──
test('SLEEVE_INSETS is an array of finite numbers, first element is 0', () => {
  assert.ok(Array.isArray(SLEEVE_INSETS));
  for (const v of SLEEVE_INSETS) assert.ok(Number.isFinite(v), `non-finite: ${v}`);
  assert.equal(SLEEVE_INSETS[0], 0);
});

test('LEARN_MIN equals 0.8', () => {
  assert.equal(LEARN_MIN, 0.8);
});

test('HYP_BUDGET_MS is a positive number', () => {
  assert.ok(typeof HYP_BUDGET_MS === 'number' && HYP_BUDGET_MS > 0);
});
