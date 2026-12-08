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
const TEST_IP = `10.77.${Date.now() % 250}.${Math.floor(Math.random() * 250)}`; // own rate-limit bucket per run
const slug = `test-card-${runId}`;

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
    name: `Notes Table ${runId}`,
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

test(`1. GET without token -> 401 ${runId}`, async () => {
  const r = await api('GET', `/api/games/${gameId}/notes?card=${slug}`);
  assert.equal(r.status, 401);
});

test(`2. GET with bad slug -> 400 ${runId}`, async () => {
  const r1 = await api('GET', `/api/games/${gameId}/notes?card=Bad_Slug!`, undefined, hostToken);
  assert.equal(r1.status, 400);

  const longSlug = 'a'.repeat(81);
  const r2 = await api('GET', `/api/games/${gameId}/notes?card=${longSlug}`, undefined, hostToken);
  assert.equal(r2.status, 400);
});

test(`3. empty list -> 200, notes [] ${runId}`, async () => {
  const r = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.notes, []);
});

test(`4. POST note as H -> 200 ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: '  First note  ' }, hostToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.note.text, 'First note');
  assert.equal(r.json.note.by, 'H');
  assert.equal(r.json.note.mine, true);
  assert.ok(!('pid' in r.json.note), 'note should not have pid key');
});

test(`5. GET as P2 -> 1 note, mine false; GET as H -> mine true ${runId}`, async () => {
  const r2 = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, p2Token);
  assert.equal(r2.status, 200);
  assert.equal(r2.json.notes.length, 1);
  assert.equal(r2.json.notes[0].mine, false);
  assert.ok(!('pid' in r2.json.notes[0]), 'note should not have pid key');

  const rh = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(rh.status, 200);
  assert.equal(rh.json.notes.length, 1);
  assert.equal(rh.json.notes[0].mine, true);
});

test(`6. spectator S can POST -> 200; newest note first ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: 'Spectator note' }, specToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.note.by, 'S');

  const g = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(g.status, 200);
  assert.equal(g.json.notes.length, 2);
  assert.equal(g.json.notes[0].text, 'Spectator note');
});

test(`7. validation: empty/long/non-string text ${runId}`, async () => {
  const r1 = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: '' }, hostToken);
  assert.equal(r1.status, 400);

  const longText = 'a'.repeat(281);
  const r2 = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: longText }, hostToken);
  assert.equal(r2.status, 400);

  const r3 = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: 123 }, hostToken);
  assert.equal(r3.status, 400);

  const maxText = 'b'.repeat(280);
  const r4 = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: maxText }, hostToken);
  assert.equal(r4.status, 200);
});

test(`8. HTML stored verbatim ${runId}`, async () => {
  const html = '<img src=x onerror=1>';
  const r = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: html }, hostToken);
  assert.equal(r.status, 200);

  const g = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(g.status, 200);
  const found = g.json.notes.find(n => n.text === html);
  assert.ok(found, 'HTML note should be stored verbatim');
});

test(`9. DELETE: wrong user -> 403; bad id -> 400; unknown -> 404; owner -> 200 ${runId}`, async () => {
  // Get H's first note id
  const g = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(g.status, 200);
  const hNote = g.json.notes.find(n => n.by === 'H' && n.text === 'First note');
  assert.ok(hNote, 'should find H first note');

  // P2 tries to delete H's note -> 403
  const r1 = await api('DELETE', `/api/games/${gameId}/notes?card=${slug}`, { noteId: hNote.id }, p2Token);
  assert.equal(r1.status, 403);

  // Bad noteId format -> 400
  const r2 = await api('DELETE', `/api/games/${gameId}/notes?card=${slug}`, { noteId: 'nope' }, hostToken);
  assert.equal(r2.status, 400);

  // Unknown valid id -> 404
  const r3 = await api('DELETE', `/api/games/${gameId}/notes?card=${slug}`, { noteId: 'AAAAAAAAAA' }, hostToken);
  assert.equal(r3.status, 404);

  // H deletes own note -> 200
  const r4 = await api('DELETE', `/api/games/${gameId}/notes?card=${slug}`, { noteId: hNote.id }, hostToken);
  assert.equal(r4.status, 200);

  // Verify it's gone
  const g2 = await api('GET', `/api/games/${gameId}/notes?card=${slug}`, undefined, hostToken);
  assert.equal(g2.status, 200);
  const stillThere = g2.json.notes.find(n => n.id === hNote.id);
  assert.ok(!stillThere, 'deleted note should be gone');
});

test(`10. rate limit: P3 posts 20 notes -> all 200, 21st -> 429 ${runId}`, async () => {
  const j3 = await api('POST', `/api/games/${gameId}/join`, { pid: (p3Pid = pid()), name: 'P3', as: 'player' });
  assert.equal(j3.status, 200);
  p3Token = j3.json.token;

  for (let i = 1; i <= 20; i++) {
    const r = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: `Rate note ${i}` }, p3Token);
    assert.equal(r.status, 200, `note ${i} should succeed`);
  }

  const r21 = await api('POST', `/api/games/${gameId}/notes?card=${slug}`, { text: 'One too many' }, p3Token);
  assert.equal(r21.status, 429);
});
