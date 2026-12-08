import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8130';

function pid() {
  return 'p' + crypto.randomUUID().replace(/-/g, '');
}

async function api(method, path, body, token) {
  const headers = { 'x-real-ip': TEST_IP };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

const runId = Date.now().toString(36);
const TEST_IP = `10.77.${Date.now() % 250}.${Math.floor(Math.random() * 250)}`;
const VER = 'test-v1';
const cid = (name) => `${name}-${runId}`;
const mine = (items) => items.filter((it) => it.c.endsWith('-' + runId));

/** Generate a base64 string of length 512 from a fill byte. */
function b64(fill) { return Buffer.alloc(768, fill).toString('base64'); }

let gameId, hostToken, hostPid;
let p2Pid, p2Token;
let specPid, specToken;
let p3Pid, p3Token;

test(`setup: create public game + join players/spectator ${runId}`, async () => {
  hostPid = pid();
  const r = await api('POST', '/api/games', {
    format: 'Ultimate Pit Fight',
    language: 'English',
    visibility: 'public',
    seatLimit: 4,
    playerName: 'H',
    pid: hostPid,
    spectators: true,
    spectatorChat: true,
    name: `Learn Table ${runId}`,
  });
  assert.equal(r.status, 201);
  gameId = r.json.id;
  hostToken = r.json.token;

  const j2 = await api('POST', `/api/games/${gameId}/join`, { pid: (p2Pid = pid()), name: 'P2', as: 'player' });
  assert.equal(j2.status, 200);
  p2Token = j2.json.token;

  const js = await api('POST', `/api/games/${gameId}/join`, { pid: (specPid = pid()), name: 'S', as: 'spectator' });
  assert.equal(js.status, 200);
  specToken = js.json.token;
});

test(`1. POST without token -> 401; GET without token -> 401 ${runId}`, async () => {
  const r1 = await api('POST', `/api/games/${gameId}/learn`, { v: VER, card: 'x', art: b64(1), full: b64(2), kind: 'up' });
  assert.equal(r1.status, 401);

  const r2 = await api('GET', `/api/games/${gameId}/learn?v=${VER}`);
  assert.equal(r2.status, 401);
});

test(`2. valid POST as H -> 200 ok ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/learn`, {
    v: VER, card: cid('sink-below-red'), art: b64(1), full: b64(2), kind: 'up',
  }, hostToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
});

test(`3. GET as P2 -> items length 1, correct shape, no p key ${runId}`, async () => {
  const r = await api('GET', `/api/games/${gameId}/learn?v=${VER}`, undefined, p2Token);
  assert.equal(r.status, 200);
  const items = mine(r.json.items);
  assert.equal(items.length, 1);
  assert.equal(items[0].c, cid('sink-below-red'));
  assert.equal(items[0].a, b64(1));
  assert.equal(items[0].f, b64(2));
  assert.ok(!('p' in items[0]), 'item should not have p key');
});

test(`4. validation errors -> 400 ${runId}`, async () => {
  const base = { v: VER, card: cid('sink-below-red'), art: b64(1), full: b64(2), kind: 'up' };

  const r1 = await api('POST', `/api/games/${gameId}/learn`, { ...base, card: 'Bad Card!' }, hostToken);
  assert.equal(r1.status, 400);

  const r2 = await api('POST', `/api/games/${gameId}/learn`, { ...base, art: 'short' }, hostToken);
  assert.equal(r2.status, 400);

  const badArt = 'A'.repeat(1023) + '*';
  const r3 = await api('POST', `/api/games/${gameId}/learn`, { ...base, art: badArt }, hostToken);
  assert.equal(r3.status, 400);

  const noFull = { v: VER, card: cid('sink-below-red'), art: b64(1), kind: 'up' };
  const r4 = await api('POST', `/api/games/${gameId}/learn`, noFull, hostToken);
  assert.equal(r4.status, 400);

  const r5 = await api('POST', `/api/games/${gameId}/learn`, { ...base, kind: 'maybe' }, hostToken);
  assert.equal(r5.status, 400);

  const r6 = await api('POST', `/api/games/${gameId}/learn`, { ...base, v: 'Bad Version!' }, hostToken);
  assert.equal(r6.status, 400);

  const r7 = await api('GET', `/api/games/${gameId}/learn`, undefined, hostToken);
  assert.equal(r7.status, 400);
});

test(`5. spectator S can POST (kind fix) -> 200; GET returns 2 items newest first ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/learn`, {
    v: VER, card: cid('pummel-red'), art: b64(3), full: b64(4), kind: 'fix',
  }, specToken);
  assert.equal(r.status, 200);

  const g = await api('GET', `/api/games/${gameId}/learn?v=${VER}`, undefined, hostToken);
  assert.equal(g.status, 200);
  const items = mine(g.json.items);
  assert.equal(items.length, 2);
  assert.equal(items[0].c, cid('pummel-red'));
});

test(`6. per-card cap: P2 posts 10 rows for cap-test -> GET returns exactly 6 ${runId}`, async () => {
  for (let i = 0; i < 10; i++) {
    const r = await api('POST', `/api/games/${gameId}/learn`, {
      v: VER, card: cid('cap-test'), art: b64(i), full: b64(i + 50), kind: 'up',
    }, p2Token);
    assert.equal(r.status, 200, `post ${i} should succeed`);
  }

  const g = await api('GET', `/api/games/${gameId}/learn?v=${VER}`, undefined, hostToken);
  assert.equal(g.status, 200);
  const capItems = mine(g.json.items).filter(it => it.c === cid('cap-test'));
  assert.equal(capItems.length, 6);
});

test(`7. unknown version cap — skipped (requires Redis flush) ${runId}`, async () => {
  // Not testable without flushing Redis between runs
});

test(`8. player who left cannot write -> 401 or 403 ${runId}`, async () => {
  const j3 = await api('POST', `/api/games/${gameId}/join`, { pid: (p3Pid = pid()), name: 'P3', as: 'player' });
  assert.equal(j3.status, 200);
  p3Token = j3.json.token;

  const r1 = await api('POST', `/api/games/${gameId}/learn`, {
    v: VER, card: cid('p3-card'), art: b64(7), full: b64(8), kind: 'up',
  }, p3Token);
  assert.equal(r1.status, 200);

  const leave = await api('POST', `/api/games/${gameId}/action`, { type: 'leave' }, p3Token);
  assert.ok(leave.status === 200 || leave.status === 204, 'leave should succeed');

  const r2 = await api('POST', `/api/games/${gameId}/learn`, {
    v: VER, card: cid('p3-card'), art: b64(9), full: b64(10), kind: 'up',
  }, p3Token);
  assert.ok(r2.status === 401 || r2.status === 403, `expected 401 or 403, got ${r2.status}`);
});
