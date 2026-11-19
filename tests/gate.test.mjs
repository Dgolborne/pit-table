import test from 'node:test';
import assert from 'node:assert/strict';
import { gate, hashPassword } from '../lib/gate.js';

const SALT = 'salt123';
const env = { SITE_GATE_SALT: SALT, PIT_SECRET: 'k'.repeat(32), SITE_PASSWORD_HASH: await hashPassword(SALT, 'correct horse') };
const B = 'https://x.test';
const login = (pw, next = '/game/abc') => new Request(B + '/__gate', { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: pw, next }) });

test('disabled without hash', async () => { assert.equal(await gate(new Request(B + '/'), {}), null); });
test('page without cookie -> 401 login form', async () => {
  const r = await gate(new Request(B + '/game/abc?x=1'), env);
  assert.equal(r.status, 401); const html = await r.text();
  assert.match(html, /action="\/__gate"/); assert.match(html, /value="\/game\/abc\?x=1"/);
});
test('api without cookie -> 401 json', async () => {
  const r = await gate(new Request(B + '/api/lobby'), env);
  assert.equal(r.status, 401); assert.equal((await r.json()).error, 'locked');
});
test('wrong password -> 401', async () => { assert.equal((await gate(login('nope'), env)).status, 401); });
test('right password -> cookie + redirect; cookie grants access', async () => {
  const r = await gate(login('correct horse'), env);
  assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/game/abc');
  const ck = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(await gate(new Request(B + '/api/lobby', { headers: { cookie: ck } }), env), null);
  // changing the password invalidates old cookies
  const env2 = { ...env, SITE_PASSWORD_HASH: await hashPassword(SALT, 'other') };
  assert.equal((await gate(new Request(B + '/', { headers: { cookie: ck } }), env2)).status, 401);
});
test('open redirect blocked', async () => {
  for (const n of ['//evil.com', 'https://evil.com', '/%5Cevil.com'.replace('%5C', String.fromCharCode(92))]) {
    assert.equal((await gate(login('correct horse', n), env)).headers.get('location'), '/');
  }
});
test('forged / expired cookie rejected', async () => {
  for (const c of ['pit_gate=9999999999.deadbeef', 'pit_gate=1.abc', 'pit_gate=x']) {
    assert.equal((await gate(new Request(B + '/', { headers: { cookie: c } }), env)).status, 401);
  }
});
