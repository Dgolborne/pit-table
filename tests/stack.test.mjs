// Unit tests for the PITCH-zone stack rules (public/js/mat.js applyStackObservation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStackObservation as apply } from '../public/js/mat.js';

const card = (name, pitch) => ({ key: `${name}|${pitch}|img-${name}`, name, pitch });
const A = card('Sprout Strength', 3);
const B = card('Second Swing', 1);
const C = card('Leg Tap', 2);
const gen = (s) => s.reduce((n, x) => n + x.pitch, 0);

test('pitch one, then change mind and pitch a second on top', () => {
  let s = apply([], A);
  assert.equal(gen(s), 3);
  s = apply(s, B);
  assert.deepEqual(s.map((x) => x.name), ['Sprout Strength', 'Second Swing']);
  assert.equal(gen(s), 4);
});

test('taking the top card back reveals the one below -> pop', () => {
  const s = apply(apply(apply([], A), B), A);
  assert.deepEqual(s.map((x) => x.name), ['Sprout Strength']);
  assert.equal(gen(s), 3);
});

test('same top seen again is a no-op; empty zone clears', () => {
  let s = apply(apply([], A), A);
  assert.equal(s.length, 1);
  s = apply(s, 'empty');
  assert.deepEqual(s, []);
});

test('removing several cards at once truncates to the revealed card', () => {
  const s = apply(apply(apply(apply([], A), B), C), A);
  assert.deepEqual(s.map((x) => x.name), ['Sprout Strength']);
});

test('swap the top card for a different one -> pop then push equivalent', () => {
  // A,B on the stack; B taken back (A visible) then C pitched instead.
  let s = apply(apply(apply([], A), B), A);
  s = apply(s, C);
  assert.deepEqual(s.map((x) => x.name), ['Sprout Strength', 'Leg Tap']);
  assert.equal(gen(s), 5);
});
