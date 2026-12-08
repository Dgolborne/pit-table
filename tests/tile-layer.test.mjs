import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validPoint, validCounter } from '../public/js/tile-layer.js';

// ── validPoint ──────────────────────────────────────────────────────────────

test('validPoint accepts [0,0]', () => {
  assert.ok(validPoint([0, 0]));
});

test('validPoint accepts [1,1]', () => {
  assert.ok(validPoint([1, 1]));
});

test('validPoint accepts [0.5,0.25]', () => {
  assert.ok(validPoint([0.5, 0.25]));
});

test('validPoint rejects x > 1', () => {
  assert.ok(!validPoint([1.01, 0]));
});

test('validPoint rejects negative x', () => {
  assert.ok(!validPoint([-0.1, 0]));
});

test('validPoint rejects NaN', () => {
  assert.ok(!validPoint([NaN, 0]));
});

test('validPoint rejects Infinity', () => {
  assert.ok(!validPoint([Infinity, 0]));
});

test('validPoint rejects string coordinates', () => {
  assert.ok(!validPoint(['0', 0]));
});

test('validPoint rejects array of length 1', () => {
  assert.ok(!validPoint([0]));
});

test('validPoint rejects array of length 3', () => {
  assert.ok(!validPoint([0, 0, 0]));
});

test('validPoint rejects null', () => {
  assert.ok(!validPoint(null));
});

test('validPoint rejects plain object', () => {
  assert.ok(!validPoint({}));
});

test('validPoint rejects string', () => {
  assert.ok(!validPoint('ab'));
});

// ── validCounter ────────────────────────────────────────────────────────────

test('validCounter returns new object with exactly id, x, y, v, label keys', () => {
  const input = { id: 'abc123', x: 0.5, y: 0.3, v: 42, label: 'Test' };
  const result = validCounter(input);
  assert.ok(result !== null && result !== undefined);
  const keys = Object.keys(result).sort();
  assert.deepEqual(keys, ['id', 'label', 'v', 'x', 'y']);
});

test('validCounter truncates label longer than 24 chars to 24', () => {
  const longLabel = 'a'.repeat(30);
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 1, label: longLabel });
  assert.equal(result.label.length, 24);
});

test('validCounter missing label becomes empty string', () => {
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 1 });
  assert.equal(result.label, '');
});

test('validCounter non-string label becomes empty string', () => {
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 1, label: 123 });
  assert.equal(result.label, '');
});

test('validCounter rejects id with upper case', () => {
  assert.ok(!validCounter({ id: 'ABC123', x: 0.5, y: 0.5, v: 1 }));
});

test('validCounter rejects id with punctuation', () => {
  assert.ok(!validCounter({ id: 'abc-123', x: 0.5, y: 0.5, v: 1 }));
});

test('validCounter rejects id of length 0', () => {
  assert.ok(!validCounter({ id: '', x: 0.5, y: 0.5, v: 1 }));
});

test('validCounter rejects id of length 13', () => {
  assert.ok(!validCounter({ id: 'abcdefghijklm', x: 0.5, y: 0.5, v: 1 }));
});

test('validCounter rejects x outside 0..1', () => {
  assert.ok(!validCounter({ id: 'abc123', x: 1.5, y: 0.5, v: 1 }));
});

test('validCounter rejects y outside 0..1', () => {
  assert.ok(!validCounter({ id: 'abc123', x: 0.5, y: -0.1, v: 1 }));
});

test('validCounter rejects non-finite x', () => {
  assert.ok(!validCounter({ id: 'abc123', x: NaN, y: 0.5, v: 1 }));
});

test('validCounter accepts v at -99', () => {
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: -99 });
  assert.ok(result);
  assert.equal(result.v, -99);
});

test('validCounter accepts v at 999', () => {
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 999 });
  assert.ok(result);
  assert.equal(result.v, 999);
});

test('validCounter rejects v at -100', () => {
  assert.ok(!validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: -100 }));
});

test('validCounter rejects v at 1000', () => {
  assert.ok(!validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 1000 }));
});

test('validCounter rounds fractional v', () => {
  const result = validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 3.7 });
  assert.ok(result);
  // Read the code to determine rounding rule; Math.round is typical
  assert.equal(result.v, Math.round(3.7));
});

test('validCounter rejects v = "abc"', () => {
  assert.ok(!validCounter({ id: 'abc123', x: 0.5, y: 0.5, v: 'abc' }));
});

test('validCounter rejects null', () => {
  assert.ok(!validCounter(null));
});

test('validCounter rejects primitives', () => {
  assert.ok(!validCounter(42));
  assert.ok(!validCounter('hello'));
});

test('validCounter does not copy extra properties like html or __proto__ tricks', () => {
  const input = { id: 'abc123', x: 0.5, y: 0.5, v: 1, label: 'ok', html: '<b>hi</b>', evil: 'x' };
  const result = validCounter(input);
  assert.equal(result.html, undefined);
  assert.equal(result.evil, undefined);
  assert.deepEqual(Object.keys(result).sort(), ['id', 'label', 'v', 'x', 'y']);
});
