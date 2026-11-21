import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseDeckText, resolveDeck, deckFromPrecon, deckSummary, classify } from '../public/js/digital/decks.js';
import { createBoard, shuffle, draw, move, findZone, publicView, validateView, serialize, deserialize, pitchToBottom, undo } from '../public/js/digital/board.js';

const cards = JSON.parse(readFileSync(new URL('../public/data/cards.json', import.meta.url), 'utf8'));
const precons = JSON.parse(readFileSync(new URL('../public/data/precons.json', import.meta.url), 'utf8'));
const knownSet = new Set(cards.map(c => c.id));
const isKnown = id => knownSet.has(id);

function mkBoard(seed = 42) {
  const precon = precons.find(p => p.name === 'Rhinar Blitz Deck');
  const d = deckFromPrecon(precon, cards);
  const ids = d.deck.slice(0, 20).map(i => cards[i].id);
  return createBoard({ heroId: cards[d.hero].id, deck: ids }, seed);
}

test('Fabrary text parsing and resolution', () => {
  const text = [
    'Hero: Rhinar, Reckless Rampage',
    'Weapons: Bone Basher',
    'Equipment: Ironhide Gauntlet, Ironhide Legs',
    '(3) Wrecker Romp (red)',
    '2x Pack Hunt (yellow)',
    'Alpha Rampage (red) x2',
    'Dodge [B]',
    'Not A Real Card (red)',
    'Sideboard',
    '(3) Sigil of Solace (red)'
  ].join('\n');

  const parsed = parseDeckText(text);
  assert.equal(parsed.heroName, 'Rhinar, Reckless Rampage');

  const resolved = resolveDeck(parsed, cards);
  assert.equal(cards[resolved.hero].name, 'Rhinar, Reckless Rampage');
  assert.equal(resolved.weapons.length, 1);
  assert.equal(resolved.equipment.length, 2);
  assert.equal(resolved.deck.length, 8);
  assert.deepEqual(resolved.unknown, ['Not A Real Card (red)']);

  for (const idx of resolved.deck) {
    if (cards[idx].name === 'Wrecker Romp') {
      assert.equal(cards[idx].pitch, 1);
    }
  }

  const hasSigil = resolved.deck.some(idx => cards[idx].name === 'Sigil of Solace');
  assert.equal(hasSigil, false);
});

test('parseDeckText errors on invalid qty', () => {
  const parsed = parseDeckText('(150) Dodge (blue)');
  assert.equal(parsed.errors.length, 1);
});

test('Rhinar Blitz precon deck structure', () => {
  const precon = precons.find(p => p.name === 'Rhinar Blitz Deck');
  const d = deckFromPrecon(precon, cards);
  assert.notEqual(d.hero, null);
  assert.equal(classify(cards[d.hero]), 'hero');
  assert.ok(d.deck.length > 10);
  assert.ok(d.weapons.length >= 1);
  assert.equal(d.exact, false);
  const summary = deckSummary(d, cards);
  assert.equal(summary.total, d.deck.length);
});

test('determinism: same seed produces same draw order', () => {
  const st1 = mkBoard(42);
  const st2 = mkBoard(42);
  shuffle(st1);
  shuffle(st2);
  draw(st1, 4);
  draw(st2, 4);

  const ids1 = st1.zones.hand.map(uid => st1.cards[uid].id);
  const ids2 = st2.zones.hand.map(uid => st2.cards[uid].id);
  assert.deepEqual(ids1, ids2);
  assert.equal(st1.zones.deck.length, 16);
});

test('play card to arena and graveyard', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);
  const uid = st.zones.hand[0];
  const id = st.cards[uid].id;

  move(st, uid, 'arena', { x: 0.3, y: 0.4 });
  assert.equal(findZone(st, uid), 'arena');
  assert.equal(publicView(st).arena[0].id, id);

  move(st, uid, 'graveyard');
  const view = publicView(st);
  assert.ok(view.graveyard.some(g => g.id === id));
});

test('hidden zones: hand and deck not exposed in view', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);

  const view = publicView(st);
  assert.ok(!('hand' in view));
  assert.ok(!('deck' in view));
  assert.equal(view.handCount, 4);
  assert.equal(view.deckCount, 16);

  const uid = st.zones.hand[0];
  move(st, uid, 'arsenal', { faceDown: true });

  const view2 = publicView(st);
  assert.equal(view2.arsenal[0].id, null);

  const json = JSON.stringify(view2);
  const cardId = st.cards[uid].id;
  assert.ok(!json.includes(cardId));
});

test('re-key: moving to hidden zone changes uid', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);
  const uid = st.zones.hand[0];

  move(st, uid, 'arena');
  const oldUid = uid;

  move(st, oldUid, 'hand');
  assert.notEqual(st.lastUid, oldUid);
  assert.equal(st.cards[oldUid], undefined);
});

test('pitchToBottom moves pitch cards to bottom of deck', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);

  const uid1 = st.zones.hand[0];
  const uid2 = st.zones.hand[1];
  const id1 = st.cards[uid1].id;
  const id2 = st.cards[uid2].id;

  move(st, uid1, 'pitch');
  move(st, uid2, 'pitch');

  pitchToBottom(st);

  assert.equal(st.zones.pitch.length, 0);
  assert.equal(st.zones.deck.length, 18);

  const lastTwo = st.zones.deck.slice(-2);
  assert.equal(st.cards[lastTwo[0]].id, id1);
  assert.equal(st.cards[lastTwo[1]].id, id2);
});

test('undo restores previous state', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);
  const v1 = st.v;

  draw(st, 1);
  const v2 = st.v;

  undo(st);
  assert.ok(st.v > v2);
  assert.equal(st.zones.hand.length, 4);
});

test('validateView sanitizes invalid entries', () => {
  assert.equal(validateView(null, isKnown), null);
  assert.equal(validateView({}, isKnown), null);

  const st = mkBoard();
  const view = publicView(st);

  const realId = cards[0].id;
  view.arena = [
    { k: 1, id: 'zzz-fake', x: 5, y: 0, rot: 0, counters: 500, faceDown: false },
    { k: 2, id: realId, x: 5, y: -3, rot: 45, counters: 500, faceDown: false }
  ];
  view.graveyard = [{ k: 3, id: null }];

  const sanitized = validateView(view, isKnown);
  assert.ok(sanitized !== null);
  assert.equal(sanitized.arena.length, 1);
  assert.equal(sanitized.arena[0].x, 1);
  assert.equal(sanitized.arena[0].y, 0);
  assert.equal(sanitized.arena[0].rot, 0);
  assert.equal(sanitized.arena[0].counters, 99);
  assert.ok(sanitized.graveyard.some(g => g.k === 3 && g.id === null));
});

test('serialize/deserialize roundtrip', () => {
  const st = mkBoard();
  shuffle(st);
  draw(st, 4);

  const json = serialize(st);
  const restored = deserialize(json);

  assert.ok(restored !== null);
  assert.deepEqual(restored.zones.hand, st.zones.hand);
  assert.equal(restored.v, st.v);

  assert.equal(deserialize('{"ver":2}'), null);
});
