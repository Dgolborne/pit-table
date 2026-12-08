import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CardIndex } from '../public/js/match.js';

const D = 8;

function makeIndex(nCards, opts = {}) {
  const N = nCards * 2;
  const entries = [];
  for (let r = 0; r < N; r++) entries.push([`IMG${r % nCards}${r < nCards ? 'a' : 'b'}`, r % nCards]);
  const meta = { version: 1, model: 't', dtype: 'q8', dim: D, n: N, entries };
  const art = new Int8Array(N * D);
  const full = new Int8Array(N * D);
  for (let r = 0; r < N; r++) {
    const ci = r % nCards;
    art[r * D + ci] = 127;
    full[r * D + ci] = 127;
  }
  const artScale = new Float32Array(N).fill(1 / 127);
  const fullScale = new Float32Array(N).fill(1 / 127);
  const hash = new Uint32Array(N * 2);
  for (let r = 0; r < N; r++) { hash[r * 2] = 0xDEAD; hash[r * 2 + 1] = 0xBEEF; }
  const pitch = new Int8Array(N).fill(3);
  return new CardIndex({ meta, art, artScale, full, fullScale, hash, pitch });
}

function qv(pos, dim = D) {
  const v = new Float32Array(dim);
  v[pos] = 1;
  return v;
}

test('exact match scores highest and results sorted descending', () => {
  // "candidates.sort((a, b) => b.score - a.score)"
  const idx = makeIndex(6);
  const feat = { art: qv(3), full: qv(3), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  assert.equal(res[0].cardIndex, 3);
  for (let i = 1; i < res.length; i++) {
    assert.ok(res[i - 1].score >= res[i].score, `sorted: ${res[i-1].score} >= ${res[i].score}`);
  }
});

test('result object has exactly the expected fields and types', () => {
  // "row, image, cardIndex, score, cosArt, cosFull, ham"
  const idx = makeIndex(4);
  const feat = { art: qv(0), full: qv(0), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  assert.ok(res.length > 0);
  const r = res[0];
  assert.equal(typeof r.row, 'number');
  assert.equal(typeof r.image, 'string');
  assert.equal(typeof r.cardIndex, 'number');
  assert.equal(typeof r.score, 'number');
  assert.equal(typeof r.cosArt, 'number');
  assert.equal(typeof r.cosFull, 'number');
  assert.equal(typeof r.ham, 'number');
  const keys = Object.keys(r).sort();
  assert.deepEqual(keys, ['cardIndex', 'cosArt', 'cosFull', 'ham', 'image', 'row', 'score']);
});

test('default k=5 limits results; opts.k overrides', () => {
  // "const k = opts.k ?? 5" and "deduped.slice(0, k)"
  const idx = makeIndex(12);
  const feat = { art: qv(0), full: qv(0), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  assert.equal(res.length, 5, 'default k=5');
  const res2 = idx.search(feat, { k: 3 });
  assert.equal(res2.length, 3, 'k=3');
});

test('printings of same card collapsed to one result keeping best', () => {
  // "if (!seen.has(ci)) { seen.set(ci, true); deduped.push(c); }"
  const idx = makeIndex(6, { printings: true });
  const feat = { art: qv(2), full: qv(2), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  const ci2s = res.filter(r => r.cardIndex === 2);
  assert.equal(ci2s.length, 1, 'card 2 appears once');
});

test('art-only vs full-only match respects wArt=0.7 and wFull=0.3 weights', () => {
  // "const score = wArt * cosArt + wFull * cosFull" with defaults 0.7 and 0.3
  const idx = makeIndex(4);
  // Card 1: art matches query, full does not; Card 2: full matches, art does not
  // Query art matches card 1 (pos 1), query full matches card 2 (pos 2)
  const feat = { art: qv(1), full: qv(2), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  // Both have one matching dimension; card 1 gets wArt*1 + wFull*0 = 0.7
  // Card 2 gets wArt*0 + wFull*1 = 0.3, so card 1 should rank higher
  assert.equal(res[0].cardIndex, 1, 'art match wins with wArt > wFull');
});

test('per-row scale applied: half amplitude + double scale scores same', () => {
  // "const cosArt = scaleArt[i] * dotArt"
  const idx = makeIndex(4);
  // Modify row 2: halve art values, double artScale
  for (let d = 0; d < D; d++) idx.art[2 * D + d] = Math.round(idx.art[2 * D + d] / 2);
  idx.artScale[2] *= 2;
  const feat = { art: qv(2), full: qv(2), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  const r2 = res.find(r => r.cardIndex === 2);
  assert.ok(r2, 'card 2 found');
  // cosArt should be ~1.0 (127 * 1/127 = 1 originally; now 63.5 * 2/127 ≈ 1)
  assert.ok(Math.abs(r2.cosArt - 1) < 0.01, `cosArt=${r2.cosArt}`);
});

test('hash rerank: matching hash boosts score', () => {
  // "const score = base + wHash * Math.max(0, (32 - ham) / 32)"
  const idx = makeIndex(4);
  // Give card 1 a different hash from the rest
  idx.hash[1 * 2] = 0xAAAA;
  idx.hash[1 * 2 + 1] = 0xBBBB;
  // Query with card 1's hash
  const featMatch = { art: qv(1), full: qv(1), hash: new Uint32Array([0xAAAA, 0xBBBB]) };
  const resMatch = idx.search(featMatch);
  // Query with a totally different hash (ham=64 → no bonus)
  const featNoHash = { art: qv(1), full: qv(1), hash: new Uint32Array([0, 0]) };
  const resNoHash = idx.search(featNoHash);
  // The matching-hash result should have higher score for card 1
  const sMatch = resMatch.find(r => r.cardIndex === 1).score;
  const sNoHash = resNoHash.find(r => r.cardIndex === 1).score;
  assert.ok(sMatch > sNoHash, `hash boost: ${sMatch} > ${sNoHash}`);
});

test('zero query vector does not throw and returns finite scores', () => {
  const idx = makeIndex(4);
  const feat = { art: new Float32Array(D), full: new Float32Array(D), hash: new Uint32Array([0, 0]) };
  const res = idx.search(feat);
  assert.ok(res.length > 0);
  for (const r of res) {
    assert.ok(Number.isFinite(r.score), `finite score: ${r.score}`);
    assert.ok(Number.isFinite(r.cosArt));
    assert.ok(Number.isFinite(r.cosFull));
  }
});

test('constructor tolerates any buffer lengths (no validation)', () => {
  // Constructor just assigns; no length checks in code
  const meta = { version: 1, model: 't', dtype: 'q8', dim: D, n: 2, entries: [['A', 0], ['B', 1]] };
  const idx = new CardIndex({
    meta, art: new Int8Array(D * 2), artScale: new Float32Array(2),
    full: new Int8Array(D * 2), fullScale: new Float32Array(2),
    hash: new Uint32Array(4), pitch: new Int8Array(2)
  });
  assert.equal(idx.n, 2);
  assert.equal(idx.dim, D);
});

test('pool option limits candidate set but still returns top result', () => {
  // "const pool = opts.pool ?? 40" — bounded heap of size pool
  const idx = makeIndex(12);
  const feat = { art: qv(5), full: qv(5), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  // With pool=2 only top 2 rows enter the heap; card 5 should still be found
  const res = idx.search(feat, { pool: 2, k: 2 });
  assert.equal(res[0].cardIndex, 5, 'top result still correct with small pool');
});

test('wHash=0 disables hash bonus entirely', () => {
  // "const wHash = opts.wHash ?? 0.2" — set to 0 removes hash contribution
  const idx = makeIndex(4);
  idx.hash[1 * 2] = 0xAAAA; idx.hash[1 * 2 + 1] = 0xBBBB;
  const feat = { art: qv(1), full: qv(1), hash: new Uint32Array([0xAAAA, 0xBBBB]) };
  const resNoHash = idx.search(feat, { wHash: 0 });
  // With wHash=0, score = base only; hamming bonus is zeroed
  for (const r of resNoHash) {
    assert.ok(Number.isFinite(r.score));
  }
  // Compare with default wHash: the matching-hash card should score higher with hash on
  const resWithHash = idx.search(feat, { wHash: 0.2 });
  const sOff = resNoHash.find(r => r.cardIndex === 1).score;
  const sOn = resWithHash.find(r => r.cardIndex === 1).score;
  assert.ok(sOn > sOff, `hash on boosts: ${sOn} > ${sOff}`);
});

test('pitch array is stored but not used in search results', () => {
  // pitch is stored on the index but search() does not read it or expose it
  const idx = makeIndex(4);
  assert.deepEqual(Array.from(idx.pitch), [3, 3, 3, 3, 3, 3, 3, 3]);
  const feat = { art: qv(0), full: qv(0), hash: new Uint32Array([0xDEAD, 0xBEEF]) };
  const res = idx.search(feat);
  // Results do not contain a pitch field
  assert.ok(!('pitch' in res[0]), 'no pitch in search results');
});
