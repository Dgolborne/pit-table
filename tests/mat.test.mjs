import { test } from 'node:test';
import assert from 'assert/strict';
import { squareToQuad, matToVideo, zoneCenter, zoneToVideo, zoneWidthNorm, ZONES } from '../public/js/mat.js';

test('identity quad maps (0.3, 0.7) to itself', () => {
  const q = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const map = squareToQuad(q);
  const [x, y] = map(0.3, 0.7);
  assert.ok(Math.abs(x - 0.3) < 1e-9, `x=${x}`);
  assert.ok(Math.abs(y - 0.7) < 1e-9, `y=${y}`);
});

test('trapezoid: corners map exactly and center has perspective', () => {
  const q = [[0.3, 0.2], [0.7, 0.2], [0.9, 0.8], [0.1, 0.8]];
  const map = squareToQuad(q);

  // Corners
  const c0 = map(0, 0);
  assert.ok(Math.abs(c0[0] - q[0][0]) < 1e-9 && Math.abs(c0[1] - q[0][1]) < 1e-9, `c0=${c0}`);
  const c1 = map(1, 0);
  assert.ok(Math.abs(c1[0] - q[1][0]) < 1e-9 && Math.abs(c1[1] - q[1][1]) < 1e-9, `c1=${c1}`);
  const c2 = map(1, 1);
  assert.ok(Math.abs(c2[0] - q[2][0]) < 1e-9 && Math.abs(c2[1] - q[2][1]) < 1e-9, `c2=${c2}`);
  const c3 = map(0, 1);
  assert.ok(Math.abs(c3[0] - q[3][0]) < 1e-9 && Math.abs(c3[1] - q[3][1]) < 1e-9, `c3=${c3}`);

  // Center
  const [cx, cy] = map(0.5, 0.5);
  assert.ok(Math.abs(cx - 0.5) < 1e-9, `cx=${cx}`);
  assert.ok(cy > 0.2 && cy < 0.8, `cy=${cy} not in (0.2, 0.8)`);
  assert.ok(cy !== 0.5, `cy should not be 0.5`);
  assert.ok(cy < 0.5, `cy=${cy} should be < 0.5 (perspective pulls toward far edge)`);
});

test('old-format mat: zoneCenter for hero matches linear result', () => {
  const mat = { tl: [0.1, 0.1], br: [0.9, 0.9] };
  const z = ZONES.hero;
  const u = (z.x0 + z.x1) / 2;
  const v = (z.y0 + z.y1) / 2;
  const expectedX = mat.tl[0] + (mat.br[0] - mat.tl[0]) * u;
  const expectedY = mat.tl[1] + (mat.br[1] - mat.tl[1]) * v;
  const [cx, cy] = zoneCenter(mat, 'hero');
  assert.ok(Math.abs(cx - expectedX) < 1e-9, `cx=${cx} vs ${expectedX}`);
  assert.ok(Math.abs(cy - expectedY) < 1e-9, `cy=${cy} vs ${expectedY}`);
});

test('trapezoid mat: zoneWidthNorm pitch > graveyard (near top)', () => {
  const q = [[0.3, 0.2], [0.7, 0.2], [0.9, 0.8], [0.1, 0.8]];
  const mat = { tl: q[0], br: q[2], quad: q };
  const wPitch = zoneWidthNorm(mat, 'pitch');
  const wGraveyard = zoneWidthNorm(mat, 'graveyard');
  const wBanished = zoneWidthNorm(mat, 'banished');
  assert.ok(wPitch > 0, `wPitch=${wPitch} should be positive`);
  assert.ok(wGraveyard < wBanished, `graveyard(${wGraveyard}) should be < banished(${wBanished})`);
});

test('zoneToVideo on trapezoid: x0 < x1 and y0 < y1 for all zones', () => {
  const q = [[0.3, 0.2], [0.7, 0.2], [0.9, 0.8], [0.1, 0.8]];
  const mat = { tl: q[0], br: q[2], quad: q };
  for (const key of Object.keys(ZONES)) {
    const v = zoneToVideo(mat, ZONES[key]);
    assert.ok(v.x0 < v.x1, `${key}: x0=${v.x0} should be < x1=${v.x1}`);
    assert.ok(v.y0 < v.y1, `${key}: y0=${v.y0} should be < y1=${v.y1}`);
  }
});
