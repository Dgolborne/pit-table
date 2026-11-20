import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8130';

function pid() {
  return 'p' + crypto.randomUUID().replace(/-/g, '');
}

async function api(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

const runId = Date.now().toString(36);

let gameId, hostToken, hostPid;
let p2Pid, p2Token, p3Pid, p3Token;
let specPid, specToken;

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
    name: `Turns Table ${runId}`,
  });
  assert.equal(r.status, 201);
  gameId = r.json.id;
  hostToken = r.json.token;

  const j2 = await api('POST', `/api/games/${gameId}/join`, { pid: (p2Pid = pid()), name: 'P2', as: 'player' });
  assert.equal(j2.status, 200);
  p2Token = j2.json.token;

  const j3 = await api('POST', `/api/games/${gameId}/join`, { pid: (p3Pid = pid()), name: 'P3', as: 'player' });
  assert.equal(j3.status, 200);
  p3Token = j3.json.token;

  const js = await api('POST', `/api/games/${gameId}/join`, { pid: (specPid = pid()), name: 'S', as: 'spectator' });
  assert.equal(js.status, 200);
  specToken = js.json.token;
});

test(`1. state before start: turn null, pitch zeros ${runId}`, async () => {
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.equal(st.status, 200);
  assert.equal(st.json.turn, null);
  for (const s of st.json.seats) {
    assert.ok(s.pitch, 'seat should have pitch');
    assert.equal(s.pitch.gen, 0);
    assert.equal(s.pitch.used, 0);
    assert.equal(s.pitch.avail, 0);
    assert.deepEqual(s.pitch.cards, []);
  }
});

test(`2. endTurn before start -> 409 not_started ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, hostToken);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'not_started');
});

test(`3. non-host start -> 403; host start -> 200 ${runId}`, async () => {
  const bad = await api('POST', `/api/games/${gameId}/action`, { type: 'start' }, p2Token);
  assert.equal(bad.status, 403);

  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'start' }, hostToken);
  assert.equal(r.status, 200);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.ok(st.json.turn, 'turn should exist');
  const t = st.json.turn;
  assert.equal(t.order.length, 3);
  const seatedPids = st.json.seats.map(s => s.pid).sort();
  const orderSet = [...t.order].sort();
  assert.deepEqual(orderSet, seatedPids, 'order should contain all 3 seated pids');
  assert.ok([1, -1].includes(t.dir), 'dir must be 1 or -1');
  assert.equal(t.n, 1);
  assert.equal(t.current, t.order[t.idx]);

  const turnLog = st.json.log.find(e => e.kind === 'turn' && e.text.includes('goes first'));
  assert.ok(turnLog, 'log should contain a turn entry with goes first');
});

test(`4. direction consistent with seats ${runId}`, async () => {
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const t = st.json.turn;
  const seatSortedPids = st.json.seats.map(s => s.pid); // already in seat order
  if (t.dir === 1) {
    assert.deepEqual(t.order, seatSortedPids, 'dir=1: order should equal seat-sorted pids');
  } else {
    assert.deepEqual(t.order, [...seatSortedPids].reverse(), 'dir=-1: order should equal reversed seat-sorted pids');
  }
});

test(`5. start 12 more times: >=2 distinct currents, both directions ${runId}`, async () => {
  const currents = new Set();
  const dirs = new Set();
  for (let i = 0; i < 12; i++) {
    const r = await api('POST', `/api/games/${gameId}/action`, { type: 'start' }, hostToken);
    assert.equal(r.status, 200);
    const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
    currents.add(st.json.turn.current);
    dirs.add(st.json.turn.dir);
  }
  assert.ok(currents.size >= 2, `expected at least 2 distinct currents, got ${currents.size}`);
  assert.ok(dirs.has(1) && dirs.has(-1), 'both directions should appear in 13 samples');
});

test(`6. endTurn by non-current non-host -> 403 ${runId}`, async () => {
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const t = st.json.turn;
  const current = t.current;

  // pick a seated player who is not current and not host
  let actorPid, actorToken;
  if (current !== p2Pid && p2Pid !== hostPid) {
    actorPid = p2Pid; actorToken = p2Token;
  } else if (current !== p3Pid && p3Pid !== hostPid) {
    actorPid = p3Pid; actorToken = p3Token;
  } else {
    // fallback: try the other one
    actorPid = current === p2Pid ? p3Pid : p2Pid;
    actorToken = current === p2Pid ? p3Token : p2Token;
  }

  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, actorToken);
  assert.equal(r.status, 403);
});

test(`7. pitch operations ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const current = st0.json.turn.current;
  // find the token for the current player
  let curToken;
  if (current === hostPid) curToken = hostToken;
  else if (current === p2Pid) curToken = p2Token;
  else curToken = p3Token;

  // add card pitch 1
  let r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'add', card: { name: 'Lunging Press', pitch: 1 } }, curToken);
  assert.equal(r.status, 200);

  // add card pitch 3
  r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'add', card: { name: 'Sink Below', pitch: 3 } }, curToken);
  assert.equal(r.status, 200);

  // use amount 3
  r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'use', amount: 3 }, curToken);
  assert.equal(r.status, 200);

  // undoUse 1
  r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'undoUse', amount: 1 }, curToken);
  assert.equal(r.status, 200);

  // gain 2
  r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'gain', amount: 2 }, curToken);
  assert.equal(r.status, 200);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const seat = st.json.seats.find(s => s.pid === current);
  assert.ok(seat, 'current player seat should exist');
  assert.equal(seat.pitch.gen, 6);
  assert.equal(seat.pitch.used, 2);
  assert.equal(seat.pitch.avail, 4);
  assert.deepEqual(seat.pitch.cards.map(c => c.name), ['Lunging Press', 'Sink Below']);

  const log = st.json.log;
  assert.ok(log.some(e => e.kind === 'pitch' && e.text.includes('pitched Lunging Press (+1)')), 'log should have pitched Lunging Press');
  assert.ok(log.some(e => e.kind === 'pitch' && e.text.includes('spent 3')), 'log should have spent 3');
});

test(`8. invalid pitch operations ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const current = st0.json.turn.current;
  let curToken;
  if (current === hostPid) curToken = hostToken;
  else if (current === p2Pid) curToken = p2Token;
  else curToken = p3Token;

  // add pitch 4 -> 400
  const r1 = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'add', card: { name: 'Bad', pitch: 4 } }, curToken);
  assert.equal(r1.status, 400);

  // use amount 0 -> 400
  const r2 = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'use', amount: 0 }, curToken);
  assert.equal(r2.status, 400);

  // unknown op -> 400
  const r3 = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'bogus' }, curToken);
  assert.equal(r3.status, 400);

  // spectator pitch -> 403
  const r4 = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'gain', amount: 1 }, specToken);
  assert.equal(r4.status, 403);

  // target unknown pid -> 404
  const r5 = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'gain', amount: 1, target: 'nonexistentpid999' }, curToken);
  assert.equal(r5.status, 404);
});

test(`9. another seated player can edit someone else's pitch ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const current = st0.json.turn.current;
  // pick a different seated player to act
  let actorToken;
  if (current === hostPid) actorToken = p2Token;
  else if (current === p2Pid) actorToken = p3Token;
  else actorToken = hostToken;

  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'pitch', op: 'gain', amount: 1, target: current }, actorToken);
  assert.equal(r.status, 200);
});

test(`10. endTurn by current -> n=2, pitch reset ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const t0 = st0.json.turn;
  const oldIdx = t0.idx;
  const current = t0.current;
  let curToken;
  if (current === hostPid) curToken = hostToken;
  else if (current === p2Pid) curToken = p2Token;
  else curToken = p3Token;

  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, curToken);
  assert.equal(r.status, 200);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const t = st.json.turn;
  assert.equal(t.n, 2);
  const expectedIdx = (oldIdx + 1) % t.order.length;
  assert.equal(t.current, t.order[expectedIdx]);

  // ended player's pitch back to zeros
  const endedSeat = st.json.seats.find(s => s.pid === current);
  if (endedSeat) {
    assert.equal(endedSeat.pitch.gen, 0);
    assert.equal(endedSeat.pitch.used, 0);
    assert.equal(endedSeat.pitch.avail, 0);
    assert.deepEqual(endedSeat.pitch.cards, []);
  }
});

test(`11. host can endTurn even when not current -> n=3 ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  // ensure host is NOT current (if it is, end turn first as current)
  if (st0.json.turn.current === hostPid) {
    await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, hostToken);
  }

  const before = (await api('GET', `/api/games/${gameId}/state`, undefined, hostToken)).json.turn.n;
  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, hostToken);
  assert.equal(r.status, 200);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.equal(st.json.turn.n, before + 1);
});

test(`12. leaving player is skipped ${runId}`, async () => {
  const st0 = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const t = st0.json.turn;
  const nextIdx = (t.idx + 1) % t.order.length;
  const leaverPid = t.order[nextIdx];

  // find token for the leaver
  let leaverToken;
  if (leaverPid === hostPid) leaverToken = hostToken;
  else if (leaverPid === p2Pid) leaverToken = p2Token;
  else leaverToken = p3Token;

  // a seated observer reads state (a left player's token no longer can)
  const obsToken = leaverPid === hostPid ? p2Token : hostToken;

  // leaver leaves
  const leaveR = await api('POST', `/api/games/${gameId}/action`, { type: 'leave' }, leaverToken);
  assert.equal(leaveR.status, 200);

  // current ends turn
  const st1 = await api('GET', `/api/games/${gameId}/state`, undefined, obsToken);
  const curPid = st1.json.turn.current;
  let curToken;
  if (curPid === hostPid) curToken = hostToken;
  else if (curPid === p2Pid) curToken = p2Token;
  else curToken = p3Token;

  const endR = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, curToken);
  assert.equal(endR.status, 200);

  const st2 = await api('GET', `/api/games/${gameId}/state`, undefined, obsToken);
  const t2 = st2.json.turn;
  assert.notEqual(t2.current, leaverPid, 'new current should not be the leaver');
  assert.equal(t2.order.length, 2, 'order length should be 2 after leaver removed');
});
