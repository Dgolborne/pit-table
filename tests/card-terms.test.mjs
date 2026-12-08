import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeRegex, buildMatcher, annotate } from '../public/js/card-terms.js';
import { cardSlug, timeAgo } from '../public/js/card-notes.js';
import { parseCardText, keywordOf } from '../public/js/card-panel.js';
import { readFileSync } from 'node:fs';

const glossary = JSON.parse(readFileSync(new URL('../public/data/glossary.json', import.meta.url), 'utf8'));
const keywords = JSON.parse(readFileSync(new URL('../public/data/keywords.json', import.meta.url), 'utf8'));

const terms = {
  'Banish': { text: 'x' },
  'Banished Zone': { text: 'y' },
  'Arsenal': { text: 'z' },
  'Go again': { text: 'g' },
  'Card': { text: 'c', common: true },
  'Attack Reaction': { text: 'ar' },
  'Attack': { text: 'a', common: true }
};

// A. escapeRegex
test('escapeRegex escapes special characters and matches literally', () => {
  const s = '.*+?^${}()|[]\\';
  assert.ok(new RegExp(escapeRegex(s)).test(s));
  assert.ok(!new RegExp(escapeRegex('a.b')).test('axb'));
});

// B. buildMatcher
test('buildMatcher returns null for empty and lookup maps lowercase to original', () => {
  assert.equal(buildMatcher({}), null);
  const m = buildMatcher(terms);
  assert.ok(m && m.re instanceof RegExp);
  assert.equal(m.lookup.get('banish'), 'Banish');
  assert.equal(m.lookup.get('arsenal'), 'Arsenal');
});

// C. annotate
test('annotate with no matcher returns single plain segment', () => {
  const segs = annotate('hello world', null);
  assert.deepEqual(segs, [{ s: 'hello world' }]);
});

test('annotate highlights Banish but skips common Card', () => {
  const m = buildMatcher(terms);
  const segs = annotate('You may banish a card.', m, { terms });
  const termSegs = segs.filter(s => s.term);
  assert.equal(termSegs.length, 1);
  assert.equal(termSegs[0].term, 'Banish');
  assert.ok(!segs.some(s => s.term === 'Card'));
});

test('annotate matches longest term Banished Zone over Banish', () => {
  const m = buildMatcher(terms);
  const segs = annotate('the banished zone is public', m, { terms });
  const termSegs = segs.filter(s => s.term);
  assert.equal(termSegs.length, 1);
  assert.equal(termSegs[0].term, 'Banished Zone');
});

test('annotate matches suffix forms of Banish', () => {
  const m = buildMatcher(terms);
  for (const word of ['banishes', 'banished', 'banishing']) {
    const segs = annotate(word, m, { terms });
    const termSegs = segs.filter(s => s.term);
    assert.equal(termSegs.length, 1, `expected Banish for "${word}"`);
    assert.equal(termSegs[0].term, 'Banish');
    assert.equal(termSegs[0].s, word);
  }
});

test('annotate does not match embedded words', () => {
  const m = buildMatcher(terms);
  for (const w of ['disarsenal', 'unbanishable', 'arsenals2']) {
    const segs = annotate(w, m, { terms });
    assert.ok(!segs.some(s => s.term), `should not match "${w}"`);
  }
});

test('annotate seen set prevents duplicate highlighting', () => {
  const m = buildMatcher(terms);
  const seen = new Set();
  annotate('banish it then banish again', m, { terms, seen });
  const segs2 = annotate('banish it', m, { terms, seen });
  assert.ok(!segs2.some(s => s.term));
});

test('annotate skipCommon false highlights Card and Attack', () => {
  const m = buildMatcher(terms);
  const segs = annotate('Card and Attack', m, { terms, skipCommon: false });
  const termNames = segs.filter(s => s.term).map(s => s.term);
  assert.ok(termNames.includes('Card'));
  assert.ok(termNames.includes('Attack'));
});

test('annotate attack reaction matches Attack Reaction with skipCommon', () => {
  const m = buildMatcher(terms);
  const segs = annotate('attack reaction', m, { terms, skipCommon: true });
  const termSegs = segs.filter(s => s.term);
  assert.equal(termSegs.length, 1);
  assert.equal(termSegs[0].term, 'Attack Reaction');
});

test('annotate preserves full text and merges consecutive plain segments', () => {
  const m = buildMatcher(terms);
  const sentences = [
    'Banish it, then draw.',
    '"Go again" means banish.',
    'The arsenal is open.\nBanish now!',
    'Card advantage matters.',
    'Attack reaction: banish the card.'
  ];
  for (const text of sentences) {
    const segs = annotate(text, m, { terms });
    assert.equal(segs.map(s => s.s).join(''), text);
    for (let i = 1; i < segs.length; i++) {
      assert.ok(!(segs[i - 1].term === undefined && segs[i].term === undefined), 'no two consecutive plain');
    }
  }
});

// D. real glossary
test('glossary has at least 250 terms with valid structure', () => {
  assert.ok(Object.keys(glossary.terms).length >= 250);
  for (const [key, entry] of Object.entries(glossary.terms)) {
    assert.ok(typeof entry.text === 'string' && entry.text.length > 0, `${key} has text`);
    assert.ok(!entry.text.includes('['), `${key} text has no brackets`);
    if (entry.see) {
      assert.ok(glossary.terms[entry.see], `${key}.see points to existing term`);
    }
  }
});

test('glossary Banish rule is 8.5.1 and Card is common', () => {
  assert.equal(glossary.terms['Banish'].rule, '8.5.1');
  assert.equal(glossary.terms['Card'].common, true);
});

test('buildMatcher with real glossary annotates arsenal and banish', () => {
  const m = buildMatcher(glossary.terms);
  const segs = annotate(
    'Put it into your arsenal, then banish the top card of your deck.',
    m,
    { terms: glossary.terms, skipCommon: true }
  );
  const termNames = segs.filter(s => s.term).map(s => s.term);
  assert.ok(termNames.includes('Arsenal'));
  assert.ok(termNames.includes('Banish'));
});

// E. cardSlug
test('cardSlug handles apostrophes, accents, punctuation and length', () => {
  assert.equal(cardSlug("Gate to i'Arathael"), 'gate-to-i-arathael');
  assert.equal(cardSlug('Séance'), 'seance');
  assert.equal(cardSlug('  --Hello,   World!!--  '), 'hello-world');
  const long = 'A'.repeat(200);
  const slug = cardSlug(long);
  assert.ok(slug.length <= 80);
  assert.ok(!slug.endsWith('-'));
  assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

// F. timeAgo
test('timeAgo returns correct relative strings', () => {
  const now = 1_000_000_000_000;
  assert.equal(timeAgo(now - 59_000, now), 'just now');
  assert.equal(timeAgo(now - 60_000, now), '1 min ago');
  assert.equal(timeAgo(now - 59 * 60_000, now), '59 min ago');
  assert.equal(timeAgo(now - 60 * 60_000, now), '1 h ago');
  assert.equal(timeAgo(now - 23 * 3_600_000, now), '23 h ago');
  assert.equal(timeAgo(now - 24 * 3_600_000, now), '1 d ago');
  assert.equal(timeAgo(now - 10 * 86_400_000, now), '10 d ago');
});

// G. parseCardText
test('parseCardText handles plain text and bold', () => {
  const plain = parseCardText('hello world');
  assert.equal(plain.length, 1);
  assert.deepEqual(plain[0], [{ t: 'text', s: 'hello world' }]);

  const bold = parseCardText('**Go again**');
  assert.equal(bold.length, 1);
  assert.deepEqual(bold[0], [{ t: 'bold', s: 'Go again' }]);
});

test('parseCardText handles italic segments', () => {
  const segs = parseCardText('a *b* c');
  assert.ok(segs.length >= 1);
  const flat = segs[0];
  assert.ok(flat.some(s => s.t === 'italic' && s.s === 'b'));
});

test('parseCardText splits on newlines with empty line in between', () => {
  const lines = parseCardText('first\n\nsecond');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[1], [{ t: 'text', s: '' }]);
});

test('parseCardText replaces symbols and leaves unknown braces', () => {
  assert.equal(parseCardText('{r}{r}')[0][0].s, 'ResourceResource');
  assert.equal(parseCardText('+5{p}')[0][0].s, '+5 Power');
  assert.ok(parseCardText('{x}')[0][0].s.includes('{x}'));
});

// H. keywordOf
test('keywordOf matches exact and case-insensitive keys', () => {
  assert.equal(keywordOf('Go again', keywords), 'Go again');
  assert.equal(keywordOf('blood debt', keywords), 'Blood Debt');
});

test('keywordOf strips trailing numbers', () => {
  assert.equal(keywordOf('Ward 10', keywords), 'Ward');
  assert.equal(keywordOf('Arcane Barrier 2', keywords), 'Arcane Barrier');
});

test('keywordOf returns null for non-matches and edge cases', () => {
  assert.equal(keywordOf('Once per Turn Action', keywords), null);
  assert.equal(keywordOf('_source', keywords), null);
  assert.equal(keywordOf('', keywords), null);
  assert.equal(keywordOf('Go again', null), null);
});
