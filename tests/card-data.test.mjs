import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const load = (name) => JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), 'utf8'));
const cards = load('cards.json');
const heropools = load('heropools.json');
const keywords = load('keywords.json');
const glossary = load('glossary.json');

// Known gaps in the upstream data (2026-12-08). The tests fail on any NEW gap; remove an entry here when it is fixed.
const KNOWN_MISSING_REFS = new Set(['blasmophet-levia-consumed', 'bank-breaker', 'nitro-mechanoid', 'inner-chi-blue', 'miragai', 'cromai', 'ouvia', 'themai', 'vynserakai', 'nekria', 'azvolai', 'dominia', 'dracona-optimai', 'kyloria', 'suraya-archangel-of-knowledge', 'tomeltai', 'yendurai']);
// Keywords printed on cards that the rules file (data/rules/en-fab-cr.txt) does not define.
const KNOWN_UNDEFINED_KEYWORDS = new Set(['Cure', 'Veil']);

test('cards.json: array with >=5000 entries, valid id and name', () => {
  assert.ok(Array.isArray(cards) && cards.length >= 5000);
  const bad = [];
  for (const c of cards) {
    if (typeof c.id !== 'string' || !/^[a-z0-9]+(?:-{1,2}[a-z0-9]+)*$/.test(c.id) || typeof c.name !== 'string' || !c.name)
      bad.push(c.id || '(no id)');
  }
  assert.equal(bad.length, 0, `Bad cards: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: ids are unique', () => {
  const seen = new Set(); const dupes = [];
  for (const c of cards) { if (seen.has(c.id)) dupes.push(c.id); seen.add(c.id); }
  assert.equal(dupes.length, 0, `Dupes: ${dupes.slice(0, 10).join(', ')}`);
});

test('cards.json: pitch is absent or 1-4', () => {
  const bad = [];
  for (const c of cards) if ('pitch' in c && ![1,2,3,4].includes(c.pitch)) bad.push(c.id);
  assert.equal(bad.length, 0, `Bad pitch: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: img is non-empty string; images includes img', () => {
  const bad = [];
  for (const c of cards) {
    if (typeof c.img !== 'string' || !c.img) { bad.push(c.id + ':img'); continue; }
    if (c.images) {
      if (!Array.isArray(c.images) || c.images.length === 0 || c.images.some(x => typeof x !== 'string' || !x)) bad.push(c.id + ':images');
      else if (!c.images.includes(c.img)) bad.push(c.id + ':img-not-in-images');
    }
  }
  assert.equal(bad.length, 0, `Bad: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: kw entries exist in keywords.json', () => {
  const bad = [];
  for (const c of cards) if (c.kw) for (const k of c.kw) if (!(k in keywords)) bad.push(`${c.id}:${k}`);
  assert.equal(bad.length, 0, `Missing kw: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: legal arrays valid', () => {
  const bad = [];
  for (const c of cards) {
    if (!c.legal) continue;
    if (!Array.isArray(c.legal) || c.legal.length === 0) { bad.push(c.id + ':empty'); continue; }
    if (c.legal.length >= heropools.length) bad.push(c.id + ':too-long');
    for (let i = 0; i < c.legal.length; i++) {
      if (!Number.isInteger(c.legal[i]) || c.legal[i] < 0 || c.legal[i] >= heropools.length) { bad.push(c.id + ':range'); break; }
      if (i > 0 && c.legal[i] <= c.legal[i-1]) { bad.push(c.id + ':not-ascending'); break; }
    }
  }
  assert.equal(bad.length, 0, `Bad legal: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: extras and refs reference valid ids', () => {
  const idSet = new Set(cards.map(c => c.id));
  const bad = [];
  for (const c of cards) {
    for (const field of ['extras', 'refs']) {
      if (!c[field]) continue;
      for (const ref of c[field]) {
        if (KNOWN_MISSING_REFS.has(ref)) continue;
        if (!idSet.has(ref) && !cards.some(x => x.id === ref || x.id.startsWith(ref + '-'))) bad.push(`${c.id}:${field}:${ref}`);
      }
    }
    if (c.extras && c.refs) { const overlap = c.extras.filter(e => c.refs.includes(e)); if (overlap.length) bad.push(c.id + ':overlap'); }
  }
  assert.equal(bad.length, 0, `Bad refs: ${bad.slice(0, 10).join(', ')}`);
});

test('heropools.json: valid', () => {
  assert.ok(heropools.length >= 50);
  assert.equal(new Set(heropools).size, heropools.length);
  for (let i = 1; i < heropools.length; i++) assert.ok(heropools[i-1].localeCompare(heropools[i]) <= 0, 'not sorted');
  assert.ok(heropools.every(h => typeof h === 'string' && h.length > 0));
});

test('cards.json: pool/hero consistency', () => {
  const bad = [];
  for (const c of cards) {
    if (c.pool && c.hero !== true) bad.push(c.id + ':pool-not-hero');
    if (c.pool && !heropools.includes(c.pool)) bad.push(c.id + ':pool-not-in-heropools');
    if (c.hero === true && typeof c.life !== 'number') bad.push(c.id + ':hero-no-life');
  }
  assert.equal(bad.length, 0, `Bad: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: upf and hero are booleans', () => {
  const bad = [];
  for (const c of cards) { if (typeof c.upf !== 'boolean') bad.push(c.id + ':upf'); if (typeof c.hero !== 'boolean') bad.push(c.id + ':hero'); }
  assert.equal(bad.length, 0, `Bad: ${bad.slice(0, 10).join(', ')}`);
});

test('cards.json: same name+pitch groups (diagnostic)', (t) => {
  const map = new Map();
  for (const c of cards) { if ('pitch' in c) { const k = `${c.name}|${c.pitch}`; map.set(k, (map.get(k)||0)+1); } }
  let groups = 0; for (const v of map.values()) if (v > 1) groups++;
  t.diagnostic(`Groups sharing name+pitch: ${groups}`);
});

test('keywords.json: valid structure', () => {
  const keys = Object.keys(keywords).filter(k => !k.startsWith('_'));
  assert.ok(keys.length >= 40, `Only ${keys.length} non-metadata keys`);
  const bad = [];
  for (const k of keys) {
    if (KNOWN_UNDEFINED_KEYWORDS.has(k)) continue;
    if (typeof keywords[k]?.text !== 'string' || !keywords[k].text || keywords[k].text.length > 600) bad.push(k);
    if (k !== k.trim()) bad.push(`space:${k}`);
  }
  assert.equal(bad.length, 0, `Bad: ${bad.slice(0, 10).join(', ')}`);
});

test('glossary.json: valid structure', () => {
  const terms = glossary.terms || {};
  const bad = [];
  for (const [k, v] of Object.entries(terms)) {
    if (!k || k !== k.trim()) bad.push(`key:${k}`);
    if (v.rule && !/^\d+(\.\d+)*[a-z]?$/.test(v.rule)) bad.push(`${k}:rule`);
  }
  assert.equal(bad.length, 0, `Bad: ${bad.slice(0, 10).join(', ')}`);
});

test('size guard', () => {
  const cs = statSync(new URL('../public/data/cards.json', import.meta.url)).size;
  const gs = statSync(new URL('../public/data/glossary.json', import.meta.url)).size;
  assert.ok(cs < 6 * 1024 * 1024, `cards.json too large: ${cs}`);
  assert.ok(gs < 300 * 1024, `glossary.json too large: ${gs}`);
});
