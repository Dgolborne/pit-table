import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gate, sha256Hex, hashPassword } from '../lib/gate.js';
import { normCode, newCode } from '../lib/seatcode.js';

const SALT = 'test-salt';
const PW = 'correct horse';
const B = 'https://x.test';
const envOn = { SITE_GATE_SALT: SALT, PIT_SECRET: 'k'.repeat(32), SITE_PASSWORD_HASH: await hashPassword(SALT, PW) };

function req(path, { method = 'GET', cookie, body } = {}) {
  const h = {};
  if (cookie) h.cookie = cookie;
  if (body) h['content-type'] = 'application/x-www-form-urlencoded';
  return new Request(B + path, { method, headers: h, ...(body ? { body } : {}) });
}

async function login(pw = PW, next = '/game/abc') {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: pw, next }) }), envOn);
  return r.headers.get('set-cookie').split(';')[0];
}

// ── Gate disabled ────────────────────────────────────────────────────────

test('gate disabled when SITE_PASSWORD_HASH missing', async () => {
  assert.equal(await gate(req('/'), {}), null);
});

test('gate disabled when SITE_PASSWORD_HASH is empty string', async () => {
  assert.equal(await gate(req('/anything'), { SITE_PASSWORD_HASH: '' }), null);
});

test('gate disabled when SITE_PASSWORD_HASH is non-string', async () => {
  assert.equal(await gate(req('/x'), { SITE_PASSWORD_HASH: 42 }), null);
});

// ── Unauthenticated page GET ─────────────────────────────────────────────

test('unauthenticated page returns 401 with login form posting to /__gate', async () => {
  const r = await gate(req('/game/abc?x=1'), envOn);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const html = await r.text();
  assert.match(html, /action="\/__gate"/);
  assert.match(html, /type="password"/);
});

test('unauthenticated page preserves requested path in hidden next field', async () => {
  const html = await (await gate(req('/game/abc?x=1'), envOn)).text();
  assert.match(html, /name="next" value="\/game\/abc\?x=1"/);
});

test('unauthenticated root page sets next to /', async () => {
  const html = await (await gate(req('/'), envOn)).text();
  assert.match(html, /name="next" value="\/"/);
});

// ── Unauthenticated API and static asset paths ───────────────────────────

test('unauthenticated /api/ path returns 401 JSON with error locked', async () => {
  const r = await gate(req('/api/lobby'), envOn);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const j = await r.json();
  assert.equal(j.error, 'locked');
  assert.equal(j.message, 'Site is password protected');
});

test('unauthenticated static asset path returns 401 HTML login page', async () => {
  const r = await gate(req('/assets/logo.png'), envOn);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('content-type'), /text\/html/);
});

// ── Login POST success ───────────────────────────────────────────────────

test('login with correct password returns 303 redirect to next', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '/game/xyz' }) }), envOn);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/game/xyz');
});

test('login success sets pit_gate cookie with correct attributes', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '/' }) }), envOn);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /^pit_gate=/);
  assert.match(sc, /Path=\//);
  assert.match(sc, /Max-Age=2592000/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Lax/);
});

test('login success cookie value contains exp and sig separated by dot', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '/' }) }), envOn);
  const val = r.headers.get('set-cookie').split(';')[0].slice('pit_gate='.length);
  const dot = val.lastIndexOf('.');
  assert.ok(dot > 0);
  assert.match(val.slice(0, dot), /^\d+$/);
  assert.equal(val.slice(dot + 1).length, 64); // HMAC-SHA256 hex
});

// ── Login POST failure ───────────────────────────────────────────────────

test('login with wrong password returns 401 and no Set-Cookie', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: 'wrong', next: '/' }) }), envOn);
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('set-cookie'), null);
});

test('login failure page contains error message', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: 'bad', next: '/' }) }), envOn);
  const html = await r.text();
  assert.match(html, /Invalid password/);
});

test('login with empty password returns 401', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: '', next: '/' }) }), envOn);
  assert.equal(r.status, 401);
});

test('login with missing password field returns 401', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ next: '/' }) }), envOn);
  assert.equal(r.status, 401);
});

// ── Open-redirect protection ─────────────────────────────────────────────

test('open redirect: absolute URL falls back to /', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: 'https://evil.example/' }) }), envOn);
  assert.equal(r.headers.get('location'), '/');
});

test('open redirect: protocol-relative // falls back to /', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '//evil.example' }) }), envOn);
  assert.equal(r.headers.get('location'), '/');
});

test('open redirect: backslash variant falls back to /', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '/\\evil.example' }) }), envOn);
  assert.equal(r.headers.get('location'), '/');
});

test('open redirect: value not starting with / falls back to /', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: 'evil.example' }) }), envOn);
  assert.equal(r.headers.get('location'), '/');
});

test('open redirect: normal deep link is preserved', async () => {
  const r = await gate(req('/__gate', { method: 'POST', body: new URLSearchParams({ password: PW, next: '/game/abcd1234?x=1' }) }), envOn);
  assert.equal(r.headers.get('location'), '/game/abcd1234?x=1');
});

// ── Cookie validation ────────────────────────────────────────────────────

test('valid cookie grants access (gate returns null)', async () => {
  const ck = await login();
  assert.equal(await gate(req('/api/data', { cookie: ck }), envOn), null);
});

test('tampered cookie is rejected', async () => {
  const ck = await login();
  const tampered = ck.replace(/\w$/, '0');
  assert.equal((await gate(req('/', { cookie: tampered }), envOn)).status, 401);
});

test('cookie from different password/salt is rejected', async () => {
  const ck = await login();
  const env2 = { ...envOn, SITE_PASSWORD_HASH: await hashPassword(SALT, 'other') };
  assert.equal((await gate(req('/', { cookie: ck }), env2)).status, 401);
});

test('expired cookie is rejected', async () => {
  const pastExp = Math.floor(Date.now() / 1000) - 10;
  const sig = await sha256Hex(`gate|${pastExp}|${envOn.SITE_PASSWORD_HASH}`);
  assert.equal((await gate(req('/', { cookie: `pit_gate=${pastExp}.${sig}` }), envOn)).status, 401);
});

// ── Cookie parsing edge cases ────────────────────────────────────────────

test('valid cookie among several other cookies', async () => {
  const ck = await login();
  assert.equal(await gate(req('/', { cookie: `other=abc; ${ck}; theme=dark` }), envOn), null);
});

test('cookie with extra spaces is parsed correctly', async () => {
  const ck = await login();
  assert.equal(await gate(req('/', { cookie: `  ${ck}  ` }), envOn), null);
});

// ── Paths always let through ─────────────────────────────────────────────

test('GET /__gate with valid cookie redirects to /', async () => {
  const ck = await login();
  const r = await gate(req('/__gate', { cookie: ck }), envOn);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/');
});

// ── HEAD and OPTIONS methods ─────────────────────────────────────────────

test('HEAD request without cookie returns 401 login page', async () => {
  const r = await gate(req('/page', { method: 'HEAD' }), envOn);
  assert.equal(r.status, 401);
});

test('OPTIONS request without cookie returns 401 login page', async () => {
  const r = await gate(req('/page', { method: 'OPTIONS' }), envOn);
  assert.equal(r.status, 401);
});

// ── sha256Hex and hashPassword ───────────────────────────────────────────

test('sha256Hex returns correct hex digest of abc', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('hashPassword is deterministic', async () => {
  assert.equal(await hashPassword('s', 'p'), await hashPassword('s', 'p'));
});

test('hashPassword differs for different salts', async () => {
  assert.notEqual(await hashPassword('a', 'pw'), await hashPassword('b', 'pw'));
});

test('hashPassword differs for different passwords', async () => {
  assert.notEqual(await hashPassword('s', 'a'), await hashPassword('s', 'b'));
});

test('hashPassword returns 64-char lowercase hex string', async () => {
  const h = await hashPassword('salt', 'pw');
  assert.equal(h.length, 64);
  assert.match(h, /^[0-9a-f]{64}$/);
});

// ── Seat code helpers: normCode ──────────────────────────────────────────

test('normCode returns null for non-string input', () => {
  assert.equal(normCode(null), null);
  assert.equal(normCode(123), null);
  assert.equal(normCode(undefined), null);
});

test('normCode uppercases and strips non-alphanumeric characters', () => {
  assert.equal(normCode('abcdef'), 'ABCDEF');
  assert.equal(normCode('ab-cd-ef'), 'ABCDEF');
  assert.equal(normCode('ab cd ef'), 'ABCDEF');
});

test('normCode returns null for wrong length after stripping', () => {
  assert.equal(normCode('abc'), null);
  assert.equal(normCode('abcdefg'), null);
});

test('normCode rejects characters outside the ALPHABET', () => {
  // I, O, 0, 1 are not in ABCDEFGHJKLMNPQRSTUVWXYZ23456789
  assert.equal(normCode('ABCDEF'.replace('F', 'I')), null);
  assert.equal(normCode('ABCDEFGH'.slice(0, 6).replace('E', 'O')), null);
  assert.equal(normCode('ABC1EF'), null);
  assert.equal(normCode('ABC0EF'), null);
});

test('normCode accepts valid code with look-alike chars stripped', () => {
  // spaces and dashes are stripped, remaining 6 chars must be in alphabet
  assert.equal(normCode('AB-CD EF'), 'ABCDEF');
});

// ── Seat code helpers: newCode ───────────────────────────────────────────

test('newCode returns a 6-character string', () => {
  const c = newCode();
  assert.equal(typeof c, 'string');
  assert.equal(c.length, 6);
});

test('newCode uses only characters from the ALPHABET', () => {
  const re = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
  for (let i = 0; i < 300; i++) assert.match(newCode(), re);
});

test('normCode of newCode returns the same code', () => {
  const c = newCode();
  assert.equal(normCode(c), c);
});
