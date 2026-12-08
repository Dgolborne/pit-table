import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CardIndex } from '../public/js/match.js';

const D = 8, N = 4;

function makeIndex() {
  const meta = { version: 1, model: 't', dtype: 'q8', dim: D, n: N, entries: [['IMG0', 0], ['IMG1', 1], ['IMG2', 2], ['IMG2B', 2]] };
  const art = new Int8Array(N * D);
  const full = new Int8Array(N * D);
  for (let r = 0; r < N; r++) { art[r * D + r] = 127; full[r * D + r] = 127; }
  const artScale = new Float32Array(N).fill(1 / 127);
  const fullScale = new Float32Array(N).fill(1 / 127);
  const hash = new Uint32Array(N * 2);
  const pitch = new Int8Array(N);
  return new CardIndex({ meta, art, artScale, full, fullScale, hash, pitch });
}

function q(pos) {
  const v = new Float32Array(D);
  v[pos] = 1;
  return { art: v, full: new Float32Array(v), hash: new Uint32Array(2) };
}

test('search puts correct card first and deduplicates', () => {
  const idx = makeIndex();
  const r1 = idx.search(q(1));
  assert.equal(r1[0].cardIndex, 1);
  const r2 = idx.search(q(2));
  const c2s = r2.filter(c => c.cardIndex === 2);
  assert.equal(c2s.length, 1, 'card 2 appears once');
});

test('validLearned accepts valid and rejects invalid rows', () => {
  const idx = makeIndex();
  const good = { cardIndex: 0, art: new Float32Array(D), full: new Float32Array(D) };
  assert.ok(idx.validLearned(good));
  assert.ok(!idx.validLearned(null));
  assert.ok(!idx.validLearned({ cardIndex: -1, art: new Float32Array(D), full: new Float32Array(D) }));
  assert.ok(!idx.validLearned({ cardIndex: 1.5, art: new Float32Array(D), full: new Float32Array(D) }));
  assert.ok(!idx.validLearned({ cardIndex: 0, art: [1], full: [1] }));
  assert.ok(!idx.validLearned({ cardIndex: 0, art: new Float32Array(4), full: new Float32Array(D) }));
});

test('setLearned filters invalid; addLearned prepends; max 2500', () => {
  const idx = makeIndex();
  idx.setLearned([null, { cardIndex: -1, art: new Float32Array(D), full: new Float32Array(D) },
    { cardIndex: 0, art: new Float32Array(D), full: new Float32Array(D) }]);
  assert.equal(idx.learned.length, 1);
  const row = (ci) => ({ cardIndex: ci, art: new Float32Array(D), full: new Float32Array(D) });
  idx.addLearned(row(1));
  assert.equal(idx.learned[0].cardIndex, 1);
  idx.setLearned(Array.from({ length: 2600 }, (_, i) => row(i % 3)));
  assert.equal(idx.learned.length, 2500);
});

test('no learned rows means no learned flag', () => {
  const idx = makeIndex();
  for (const r of idx.search(q(1))) assert.ok(!r.learned);
});

test('learned row boosts matching card above index results', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[5] = 1;
  idx.setLearned([{ cardIndex: 0, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(5));
  assert.equal(res[0].cardIndex, 0);
  assert.ok(res[0].learned === true);
  assert.ok(Math.abs(res[0].learnedSim - 1) < 0.01);
  assert.equal(res[0].image, 'IMG0');
  assert.ok(res[0].score >= res[1].score + 0.04);
});

test('low similarity learned row does not change order', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[1] = 1 / Math.sqrt(2); la[6] = 1 / Math.sqrt(2);
  idx.setLearned([{ cardIndex: 0, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(1));
  assert.equal(res[0].cardIndex, 1);
  assert.ok(!res[0].learned);
});

test('opts.learnMin lowers threshold', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[1] = 1 / Math.sqrt(2); la[6] = 1 / Math.sqrt(2);
  idx.setLearned([{ cardIndex: 0, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(1), { learnMin: 0.6 });
  assert.equal(res[0].cardIndex, 0);
  assert.ok(res[0].learned === true);
});

test('opts.learnMin false disables learning', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[5] = 1;
  idx.setLearned([{ cardIndex: 0, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(5), { learnMin: false });
  assert.ok(!res[0].learned);
});

test('learned card already in results is moved to front once', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[1] = 1;
  idx.setLearned([{ cardIndex: 1, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(1));
  assert.equal(res[0].cardIndex, 1);
  assert.ok(res[0].learned === true);
  assert.equal(res.filter(c => c.cardIndex === 1).length, 1);
});

test('closest learned row wins', () => {
  const idx = makeIndex();
  const a1 = new Float32Array(D); a1[1] = Math.sqrt(0.85); a1[6] = Math.sqrt(0.15);
  const a2 = new Float32Array(D); a2[2] = 1;
  idx.setLearned([
    { cardIndex: 1, art: a1, full: new Float32Array(a1) },
    { cardIndex: 2, art: a2, full: new Float32Array(a2) }
  ]);
  const res = idx.search(q(2));
  assert.equal(res[0].cardIndex, 2);
  assert.ok(res[0].learned === true);
});

test('learned row with unknown cardIndex does not change results', () => {
  const idx = makeIndex();
  const la = new Float32Array(D); la[1] = 1;
  idx.setLearned([{ cardIndex: 99, art: la, full: new Float32Array(la) }]);
  const res = idx.search(q(1));
  assert.equal(res[0].cardIndex, 1);
  assert.ok(!res[0].learned);
});

test('imageOfCard returns first printing or null', () => {
  const idx = makeIndex();
  assert.equal(idx.imageOfCard(2), 'IMG2');
  assert.equal(idx.imageOfCard(42), null);
});
