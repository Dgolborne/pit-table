import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMATS, LANGUAGES, TTL, K, HttpError, newId, validPid, cleanName, int, signToken, verifyToken, verifyTokenSig, hashPassword, verifyPassword, bearer, clientIp, requireAuth } from '../lib/common.js';

const S = 'test-secret-1';

test('validPid: accepts 16-char string', () => assert.equal(validPid('abcdefghijklmnop'), true));
test('validPid: accepts 64-char string', () => assert.equal(validPid('a'.repeat(64)), true));
test('validPid: rejects 15 chars', () => assert.equal(validPid('a'.repeat(15)), false));
test('validPid: rejects 65 chars', () => assert.equal(validPid('a'.repeat(65)), false));
test('validPid: rejects special chars', () => assert.equal(validPid('abc defghijklmnop'), false));
test('validPid: rejects empty string', () => assert.equal(validPid(''), false));
test('validPid: rejects non-string', () => { assert.equal(validPid(123), false); assert.equal(validPid(null), false); });

test('cleanName: trims and collapses whitespace', () => assert.equal(cleanName('  hello   world  ', 50), 'hello world'));
test('cleanName: strips control chars', () => assert.equal(cleanName('he\u0000llo\u001f', 50), 'hello'));
test('cleanName: truncates at max', () => assert.equal(cleanName('abcdefghij', 3), 'abc'));
test('cleanName: non-string returns empty', () => { assert.equal(cleanName(null, 10), ''); assert.equal(cleanName(42, 10), ''); });

test('int: in range', () => assert.equal(int(5, 1, 10), 5));
test('int: at min bound', () => assert.equal(int(1, 1, 10), 1));
test('int: at max bound', () => assert.equal(int(10, 1, 10), 10));
test('int: below min returns null', () => assert.equal(int(0, 1, 10), null));
test('int: above max returns null', () => assert.equal(int(11, 1, 10), null));
test('int: float returns null', () => assert.equal(int(3.5, 1, 10), null));
test('int: numeric string works', () => assert.equal(int('7', 1, 10), 7));
test('int: NaN/null/undefined return null', () => { assert.equal(int(NaN, 1, 10), null); assert.equal(int(null, 1, 10), null); assert.equal(int(undefined, 1, 10), null); });

test('newId: default length is 8', () => assert.equal(newId().length, 8));
test('newId: custom length', () => assert.equal(newId(16).length, 16));
test('newId: charset is [a-z0-9]', () => assert.match(newId(32), /^[a-z0-9]+$/));
test('newId: 200 ids are distinct', () => { const s = new Set(); for (let i = 0; i < 200; i++) s.add(newId()); assert.equal(s.size, 200); });

test('signToken/verifyToken: round trip', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
  const c = verifyToken(t, S);
  assert.equal(c.gameId, 'g1'); assert.equal(c.pid, 'p1'); assert.equal(c.role, 'player');
});
test('signToken/verifyToken: wrong secret rejected', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
  assert.equal(verifyToken(t, 'wrong-secret'), null);
});
test('signToken/verifyToken: tampered payload rejected', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
  const dot = t.indexOf('.');
  const p = Buffer.from(t.slice(0, dot), 'base64url').toString('utf8');
  const tampered = Buffer.from(p[0] === 'x' ? 'y' + p.slice(1) : 'x' + p.slice(1)).toString('base64url') + t.slice(dot);
  assert.equal(verifyToken(tampered, S), null);
});
test('signToken/verifyToken: tampered signature rejected', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
  const dot = t.indexOf('.');
  const sig = Buffer.from(t.slice(dot + 1), 'base64url');
  sig[0] ^= 0xff;
  assert.equal(verifyToken(t.slice(0, dot) + '.' + sig.toString('base64url'), S), null);
});
test('signToken/verifyToken: expired token rejected', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S, -1);
  assert.equal(verifyToken(t, S), null);
});
test('signToken/verifyToken: garbage/null rejected', () => {
  assert.equal(verifyToken('', S), null); assert.equal(verifyToken(null, S), null);
  assert.equal(verifyToken('no-dot-here-at-all', S), null);
});

test('verifyTokenSig: accepts expired within grace', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S, -60);
  const c = verifyTokenSig(t, 120, S);
  assert.ok(c); assert.equal(c.gameId, 'g1');
});
test('verifyTokenSig: rejects expired outside grace', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S, -200);
  assert.equal(verifyTokenSig(t, 60, S), null);
});
test('verifyTokenSig: rejects bad signature', () => {
  const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
  assert.equal(verifyTokenSig(t + 'x', 60, S), null);
});

test('hashPassword/verifyPassword: correct password', async () => {
  const h = await hashPassword('secret');
  assert.equal(await verifyPassword('secret', h), true);
});
test('hashPassword/verifyPassword: wrong password', async () => {
  const h = await hashPassword('secret');
  assert.equal(await verifyPassword('wrong', h), false);
});
test('hashPassword: two hashes differ (salted)', async () => {
  const a = await hashPassword('same'); const b = await hashPassword('same');
  assert.notEqual(a, b);
});
test('verifyPassword: malformed stored returns false', async () => {
  assert.equal(await verifyPassword('x', 'nocolon'), false);
});
test('verifyPassword: empty/null stored returns true', async () => {
  assert.equal(await verifyPassword('x', ''), true); assert.equal(await verifyPassword('x', null), true);
});

test('HttpError: instance of Error with fields', () => {
  const e = new HttpError(403, 'forbidden', 'Nope');
  assert.ok(e instanceof Error); assert.equal(e.status, 403); assert.equal(e.code, 'forbidden'); assert.equal(e.message, 'Nope');
});

test('bearer: extracts token from Bearer header', () => {
  assert.equal(bearer({ headers: { authorization: 'Bearer abc123' } }), 'abc123');
});
test('bearer: missing header returns null', () => {
  assert.equal(bearer({ headers: {} }), null);
});
test('bearer: wrong scheme returns null', () => {
  assert.equal(bearer({ headers: { authorization: 'Basic abc' } }), null);
});

test('clientIp: x-forwarded-for first address', () => {
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }), '1.2.3.4');
});
test('clientIp: fallback to unknown', () => {
  assert.equal(clientIp({ headers: {} }), 'unknown');
});

test('requireAuth: valid token passes', () => {
  const orig = process.env.PIT_SECRET;
  process.env.PIT_SECRET = S;
  try {
    const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
    const c = requireAuth({ headers: { authorization: `Bearer ${t}` } }, 'g1');
    assert.equal(c.gameId, 'g1');
  } finally { process.env.PIT_SECRET = orig; }
});
test('requireAuth: wrong gameId throws 401', () => {
  const orig = process.env.PIT_SECRET;
  process.env.PIT_SECRET = S;
  try {
    const t = signToken({ gameId: 'g1', pid: 'p1', role: 'player' }, S);
    assert.throws(() => requireAuth({ headers: { authorization: `Bearer ${t}` } }, 'other'), (e) => e.status === 401);
  } finally { process.env.PIT_SECRET = orig; }
});
test('requireAuth: missing token throws 401', () => {
  const orig = process.env.PIT_SECRET;
  process.env.PIT_SECRET = S;
  try {
    assert.throws(() => requireAuth({ headers: {} }, 'g1'), (e) => e.status === 401);
  } finally { process.env.PIT_SECRET = orig; }
});

test('constants: FORMATS and LANGUAGES are non-empty unique arrays', () => {
  assert.ok(Array.isArray(FORMATS) && FORMATS.length > 0);
  assert.equal(new Set(FORMATS).size, FORMATS.length);
  assert.ok(Array.isArray(LANGUAGES) && LANGUAGES.length > 0);
  assert.equal(new Set(LANGUAGES).size, LANGUAGES.length);
});
test('constants: TTL is 86400', () => assert.equal(TTL, 86400));
test('constants: K keys start with pit:', () => {
  for (const fn of Object.values(K)) {
    const key = typeof fn === 'function' ? fn('x', 'y') : fn;
    assert.ok(String(key).startsWith('pit:'));
  }
});
