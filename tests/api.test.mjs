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

test(`health ${runId}`, async () => {
  const r = await api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.redis, true);
});

test(`ice ${runId}`, async () => {
  const r = await api('GET', '/api/ice');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.iceServers));
  const hasStun = r.json.iceServers.some(s => Array.isArray(s.urls) && s.urls.some(u => typeof u === 'string' && u.startsWith('stun:')));
  assert.ok(hasStun, 'expected a stun url');
});

let gameId, hostToken, hostPid;
test(`create private pw game ${runId}`, async () => {
  hostPid = pid();
  const r = await api('POST', '/api/games', {
    format: 'Ultimate Pit Fight',
    language: 'English',
    visibility: 'private',
    password: 'hunter2',
    seatLimit: 4,
    playerName: 'Host',
    pid: hostPid,
    spectators: true,
    spectatorChat: true,
    name: 'Test Table',
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.id.length, 8);
  assert.ok(r.json.token);
  assert.equal(r.json.seat, 0);
  gameId = r.json.id;
  hostToken = r.json.token;
});

let pubGameId, pubHostPid, pubHostToken;
test(`private game NOT in lobby; public IS ${runId}`, async () => {
  const lobby1 = await api('GET', '/api/lobby');
  assert.equal(lobby1.status, 200);
  assert.ok(!lobby1.json.games.some(g => g.id === gameId), 'private game should not be in lobby');

  pubHostPid = pid();
  const r = await api('POST', '/api/games', {
    format: 'Blitz',
    language: 'English',
    visibility: 'public',
    seatLimit: 2,
    playerName: 'PubHost',
    pid: pubHostPid,
    spectators: true,
    spectatorChat: true,
    name: 'Public Table',
  });
  assert.equal(r.status, 201);
  pubGameId = r.json.id;
  pubHostToken = r.json.token;

  const lobby2 = await api('GET', '/api/lobby');
  const card = lobby2.json.games.find(g => g.id === pubGameId);
  assert.ok(card, 'public game should be in lobby');
  assert.equal(card.hasPassword, false);
  assert.equal(card.seats.length, 1);
});

test(`info ${runId}`, async () => {
  const r = await api('GET', `/api/games/${gameId}/info`);
  assert.equal(r.status, 200);
  assert.equal(r.json.hasPassword, true);
  assert.equal(r.json.seatsTaken, 1);
  assert.equal(r.json.seatLimit, 4);
});

test(`wrong/missing password join ${runId}`, async () => {
  const wrong = await api('POST', `/api/games/${gameId}/join`, { pid: pid(), name: 'Wrong', password: 'nope', as: 'player' });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.error, 'bad_password');

  const missing = await api('POST', `/api/games/${gameId}/join`, { pid: pid(), name: 'Missing', as: 'player' });
  assert.equal(missing.status, 403);
});

let p2Pid, p2Token, p2Seat;
let p3Pid, p3Token, p3Seat;
let p4Pid, p4Token, p4Seat;
test(`three more players join ${runId}`, async () => {
  const joins = [
    { pid: (p2Pid = pid()), name: 'P2' },
    { pid: (p3Pid = pid()), name: 'P3' },
    { pid: (p4Pid = pid()), name: 'P4' },
  ];
  const seats = [];
  const firstTokens = [];
  for (const j of joins) {
    const r = await api('POST', `/api/games/${gameId}/join`, { ...j, password: 'hunter2', as: 'player' });
    assert.equal(r.status, 200);
    assert.equal(r.json.role, 'player');
    assert.ok(Number.isInteger(r.json.seat));
    seats.push(r.json.seat);
    firstTokens.push(r.json.token);
  }
  const [t2, t3, t4] = await Promise.all([
    api('POST', `/api/games/${gameId}/join`, { pid: p2Pid, name: 'P2', password: 'hunter2', as: 'player', token: firstTokens[0] }),
    api('POST', `/api/games/${gameId}/join`, { pid: p3Pid, name: 'P3', password: 'hunter2', as: 'player', token: firstTokens[1] }),
    api('POST', `/api/games/${gameId}/join`, { pid: p4Pid, name: 'P4', password: 'hunter2', as: 'player', token: firstTokens[2] }),
  ]);
  // re-join returns same seat; capture tokens
  p2Token = t2.json.token; p2Seat = t2.json.seat;
  p3Token = t3.json.token; p3Seat = t3.json.seat;
  p4Token = t4.json.token; p4Seat = t4.json.seat;

  const allSeats = [0, ...seats];
  assert.equal(new Set(allSeats).size, 4, 'seats should be distinct');
});

let specPid, specToken;
test(`fifth player full; spectator ok ${runId}`, async () => {
  const fifth = await api('POST', `/api/games/${gameId}/join`, { pid: pid(), name: 'Fifth', password: 'hunter2', as: 'player' });
  assert.equal(fifth.status, 409);
  assert.equal(fifth.json.error, 'full');

  const spec = await api('POST', `/api/games/${gameId}/join`, { pid: (specPid = pid()), name: 'Spec', password: 'hunter2', as: 'spectator' });
  assert.equal(spec.status, 200);
  assert.equal(spec.json.role, 'spectator');
  assert.equal(spec.json.seat, null);
  specToken = spec.json.token;
});

test(`rejoin by player 2 same seat ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/join`, { pid: p2Pid, name: 'P2', password: 'hunter2', as: 'player', token: p2Token });
  assert.equal(r.status, 200);
  assert.equal(r.json.seat, p2Seat);
});

test(`security: seated pid cannot be reused without its token ${runId}`, async () => {
  // Every player can read other players' pids from /state, so the pid alone must not grant the seat.
  const noProof = await api('POST', `/api/games/${gameId}/join`, { pid: p2Pid, name: 'Evil', password: 'hunter2', as: 'player' });
  assert.equal(noProof.status, 403);
  assert.equal(noProof.json.error, 'pid_taken');
  const asSpec = await api('POST', `/api/games/${gameId}/join`, { pid: p2Pid, name: 'Evil', password: 'hunter2', as: 'spectator' });
  assert.equal(asSpec.status, 403);
  const wrongTok = await api('POST', `/api/games/${gameId}/join`, { pid: p2Pid, name: 'Evil', password: 'hunter2', as: 'player', token: specToken });
  assert.equal(wrongTok.status, 403);
});

test(`state with host token ${runId}`, async () => {
  const r = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.seats.length, 4);
  for (const s of r.json.seats) assert.equal(s.life, 20);
  assert.equal(r.json.spectators.length, 1);
  assert.equal(r.json.you.seat, 0);
  assert.ok(Array.isArray(r.json.log) && r.json.log.length > 0);
});

test(`state without token / other game token ${runId}`, async () => {
  const noTok = await api('GET', `/api/games/${gameId}/state`);
  assert.equal(noTok.status, 401);

  const otherTok = await api('GET', `/api/games/${gameId}/state`, undefined, pubHostToken);
  assert.equal(otherTok.status, 401);
});

test(`life delta and value ${runId}`, async () => {
  // host sets p2 delta -3 -> 17
  let r = await api('POST', `/api/games/${gameId}/action`, { type: 'life', target: p2Pid, delta: -3 }, hostToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.life, 17);

  // player3 sets p2 value 25 -> 25
  r = await api('POST', `/api/games/${gameId}/action`, { type: 'life', target: p2Pid, value: 25 }, p3Token);
  assert.equal(r.status, 200);
  assert.equal(r.json.life, 25);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const p2seat = st.json.seats.find(s => s.pid === p2Pid);
  assert.equal(p2seat.life, 25);
  const lastLog = st.json.log[st.json.log.length - 1];
  assert.equal(lastLog.kind, 'life');
  assert.ok(lastLog.text.includes('→ 25'), `log text should contain '→ 25', got: ${lastLog.text}`);

  // delta 500 -> 400
  const bad = await api('POST', `/api/games/${gameId}/action`, { type: 'life', target: p2Pid, delta: 500 }, hostToken);
  assert.equal(bad.status, 400);

  // spectator life action -> 403
  const specLife = await api('POST', `/api/games/${gameId}/action`, { type: 'life', target: p2Pid, delta: -1 }, specToken);
  assert.equal(specLife.status, 403);
});

test(`hero set ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/action`, {
    type: 'hero',
    card: { id: 'kano-hero', name: 'Kano', img: 'WTR001', life: 40 },
    setLife: true,
  }, p2Token);
  assert.equal(r.status, 200);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const p2seat = st.json.seats.find(s => s.pid === p2Pid);
  assert.equal(p2seat.life, 40);
  assert.equal(p2seat.hero.name, 'Kano');

  const bad = await api('POST', `/api/games/${gameId}/action`, {
    type: 'hero',
    card: { id: 'x', name: 'X', img: 'bad/img' },
    setLife: false,
  }, p2Token);
  assert.equal(bad.status, 400);
});

test(`chat by spectator ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'chat', text: 'hello from spec' }, specToken);
  assert.equal(r.status, 200);
  assert.ok(r.json.ok);

  const st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  const found = st.json.log.some(e => e.kind === 'chat' && e.text.includes('hello from spec'));
  assert.ok(found, 'log should contain spectator chat');
});

test(`heartbeat ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/heartbeat`, {}, hostToken);
  assert.equal(r.status, 200);
  assert.ok(Number.isInteger(r.json.seq));
  assert.ok(Array.isArray(r.json.online));
  assert.ok(r.json.online.includes(hostPid), 'online should include host pid');
});

test(`signaling ${runId}`, async () => {
  const s1 = await api('POST', `/api/games/${gameId}/signal`, { to: p2Pid, data: { type: 'offer', sdp: 'x' } }, hostToken);
  assert.equal(s1.status, 200);
  const s2 = await api('POST', `/api/games/${gameId}/signal`, { to: p2Pid, data: { type: 'offer', sdp: 'y' } }, hostToken);
  assert.equal(s2.status, 200);

  const drain1 = await api('GET', `/api/games/${gameId}/signal`, undefined, p2Token);
  assert.equal(drain1.status, 200);
  assert.equal(drain1.json.messages.length, 2);
  assert.equal(drain1.json.messages[0].from, hostPid);
  assert.equal(drain1.json.messages[0].data.sdp, 'x');
  assert.equal(drain1.json.messages[1].from, hostPid);
  assert.equal(drain1.json.messages[1].data.sdp, 'y');

  const drain2 = await api('GET', `/api/games/${gameId}/signal`, undefined, p2Token);
  assert.equal(drain2.status, 200);
  assert.equal(drain2.json.messages.length, 0);

  const unknown = await api('POST', `/api/games/${gameId}/signal`, { to: 'nonexistentpid1234567890', data: {} }, hostToken);
  assert.equal(unknown.status, 404);
});

test(`leave and rejoin seat ${runId}`, async () => {
  const leave = await api('POST', `/api/games/${gameId}/action`, { type: 'leave' }, p3Token);
  assert.equal(leave.status, 200);

  let st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.equal(st.json.seats.length, 3);

  // A token outlives leaving: the left player must lose state, heartbeat and signaling access.
  assert.equal((await api('GET', `/api/games/${gameId}/state`, undefined, p3Token)).status, 401);
  assert.equal((await api('POST', `/api/games/${gameId}/heartbeat`, {}, p3Token)).status, 401);
  assert.equal((await api('POST', `/api/games/${gameId}/signal`, { to: p2Pid, data: { type: 'hello' } }, p3Token)).status, 401);

  const rejoin = await api('POST', `/api/games/${gameId}/join`, { pid: pid(), name: 'NewP', password: 'hunter2', as: 'player' });
  assert.equal(rejoin.status, 200);
  assert.equal(rejoin.json.seat, p3Seat);

  st = await api('GET', `/api/games/${gameId}/state`, undefined, hostToken);
  assert.equal(st.json.seats.length, 4);
});

test(`concurrent joins ${runId}`, async () => {
  const cPid = pid();
  const create = await api('POST', '/api/games', {
    format: 'Blitz',
    language: 'English',
    visibility: 'public',
    seatLimit: 3,
    playerName: 'CHost',
    pid: cPid,
    spectators: true,
    spectatorChat: true,
    name: 'Concurrent Table',
  });
  assert.equal(create.status, 201);
  const cid = create.json.id;

  const joiners = [pid(), pid(), pid(), pid()];
  const results = await Promise.all(joiners.map(p => api('POST', `/api/games/${cid}/join`, { pid: p, name: 'J', as: 'player' })));

  const ok = results.filter(r => r.status === 200);
  const full = results.filter(r => r.status === 409);
  assert.equal(ok.length, 2);
  assert.equal(full.length, 2);
  const seats = ok.map(r => r.json.seat);
  assert.equal(new Set(seats).size, 2, 'successful seat numbers should be distinct');
});

test(`feedback requires auth ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/feedback`, { rid: 'a'.repeat(12), kind: 'report', who: 'viewer', verdict: 'up', meta: {} });
  assert.equal(r.status, 401);
});

test(`feedback rejects bad rid ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/feedback`, { rid: 'BAD', kind: 'report', who: 'viewer', verdict: 'up', meta: {} }, hostToken);
  assert.equal(r.status, 400);
});

test(`feedback rejects bad verdict ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/feedback`, { rid: 'a'.repeat(12), kind: 'report', who: 'viewer', verdict: 'maybe', meta: {} }, hostToken);
  assert.equal(r.status, 400);
});

test(`feedback rejects non-jpeg frame ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/feedback`, { rid: 'a'.repeat(12), kind: 'frame', who: 'owner', frame: 'data:image/png;base64,AAAA' }, hostToken);
  assert.equal(r.status, 400);
});

test(`feedback stores report with frame ${runId}`, async () => {
  const rid = ('fbt' + runId + '000000000000').slice(0, 12).toLowerCase().replace(/[^a-z0-9]/g, '0');
  const r = await api('POST', `/api/games/${gameId}/feedback`, {
    rid,
    kind: 'report',
    who: 'viewer',
    verdict: 'down',
    meta: { predName: 'Test Card', results: [], test: true },
    frame: 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64'),
  }, hostToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.rid, rid);
});

test(`feedback rejects oversized frame ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/feedback`, {
    rid: 'a'.repeat(12),
    kind: 'frame',
    who: 'owner',
    frame: 'data:image/jpeg;base64,' + 'A'.repeat(960000),
  }, hostToken);
  assert.ok(r.status === 400 || r.status === 413, `expected 400 or 413, got ${r.status}`);
});

test(`telemetry requires auth ${runId}`, async () => {
  const res = await api('POST', `/api/games/${gameId}/telemetry`, { v: 1 });
  assert.equal(res.status, 401);
});

test(`telemetry rejects array body ${runId}`, async () => {
  const res = await api('POST', `/api/games/${gameId}/telemetry`, [1, 2, 3], hostToken);
  assert.equal(res.status, 400);
});

test(`telemetry rejects oversized report ${runId}`, async () => {
  const res = await api(
    'POST',
    `/api/games/${gameId}/telemetry`,
    { v: 1, big: 'x'.repeat(17000) },
    hostToken
  );
  assert.equal(res.status, 413);
});

test(`telemetry stores a report ${runId}`, async () => {
  const res = await api(
    'POST',
    `/api/games/${gameId}/telemetry`,
    {
      v: 1,
      t: Date.now(),
      dt: 30000,
      vis: 'visible',
      ua: 'Test|Node',
      peers: {},
      api: { 'POST heartbeat': { n: 6, err: 0, p50: 40, p95: 80, max: 90 } },
      ev: [],
      errs: { n: 0, last: [] },
    },
    hostToken
  );
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
});

test(`telemetry rate limited ${runId}`, async () => {
  const body = { v: 1, t: Date.now(), dt: 30000, vis: 'visible', ua: 'Test|Node', peers: {}, api: {}, ev: [], errs: { n: 0, last: [] } };
  const statuses = [];
  let first429Json = null;

  for (let i = 0; i < 8; i++) {
    const res = await api('POST', `/api/games/${gameId}/telemetry`, body, hostToken);
    statuses.push(res.status);
    if (res.status === 429 && first429Json === null) {
      first429Json = res.json;
    }
  }

  assert.ok(statuses.includes(429), 'expected at least one 429 in statuses');
  for (const s of statuses) {
    assert.ok(s === 200 || s === 429, `unexpected status ${s}`);
  }
  assert.equal(first429Json.error, 'rate_limited');
});

test(`digital seat mode + log ${runId}`, async () => {
  const hostPid = pid();
  const g = await api('POST', '/api/games', { format: 'Blitz', language: 'English', visibility: 'private', seatLimit: 2, playerName: 'DigiHost', pid: hostPid, mode: 'digital' });
  assert.equal(g.status, 201);
  const tok = g.json.token;
  const j = await api('POST', `/api/games/${g.json.id}/join`, { pid: pid(), name: 'CamGuest', as: 'player' });
  assert.equal(j.status, 200);
  let st = await api('GET', `/api/games/${g.json.id}/state`, undefined, tok);
  assert.equal(st.json.seats.find(s => s.pid === hostPid).mode, 'digital');
  assert.equal(st.json.seats.find(s => s.pid !== hostPid).mode, 'cam');

  const sw = await api('POST', `/api/games/${g.json.id}/action`, { type: 'mode', mode: 'cam' }, j.json.token);
  assert.equal(sw.status, 200);
  const bad = await api('POST', `/api/games/${g.json.id}/action`, { type: 'mode', mode: 'vr' }, tok);
  assert.equal(bad.status, 400);

  const lg = await api('POST', `/api/games/${g.json.id}/action`, { type: 'log', text: 'plays Wrecker Romp <b>' }, tok);
  assert.equal(lg.status, 200);
  st = await api('GET', `/api/games/${g.json.id}/state`, undefined, tok);
  const entry = st.json.log.find(e => e.kind === 'play');
  assert.ok(entry && entry.text.startsWith('DigiHost plays Wrecker Romp'));

  const spec = await api('POST', `/api/games/${g.json.id}/join`, { pid: pid(), name: 'Watcher', as: 'spectator' });
  const specLog = await api('POST', `/api/games/${g.json.id}/action`, { type: 'log', text: 'plays X' }, spec.json.token);
  assert.equal(specLog.status, 403);
});

test(`seat code claim ${runId}`, async () => {
  const ownerPid = pid();
  const createRes = await api('POST', '/api/games', {
    format: 'Ultimate Pit Fight',
    language: 'English',
    visibility: 'public',
    seatLimit: 2,
    playerName: 'Owner',
    pid: ownerPid,
  });
  assert.equal(createRes.status, 201);
  const gameId = createRes.json.id;
  const ownerToken = createRes.json.token;

  // Owner generates a seat code
  const scRes = await api('POST', `/api/games/${gameId}/seatcode`, {}, ownerToken);
  assert.equal(scRes.status, 200);
  assert.match(scRes.json.code, /^[A-HJ-NP-Z2-9]{6}$/);
  const realCode = scRes.json.code;

  // Spectator tries to generate a seat code -> 403
  const specPid = pid();
  const joinRes = await api('POST', `/api/games/${gameId}/join`, {
    pid: specPid,
    as: 'spectator',
    name: 'Spec',
  });
  assert.equal(joinRes.status, 200);
  const specToken = joinRes.json.token;
  const scSpecRes = await api('POST', `/api/games/${gameId}/seatcode`, {}, specToken);
  assert.equal(scSpecRes.status, 403);

  // Claim with wrong code -> 403 bad_code
  let wrongCode = 'ZZZZZZ';
  if (wrongCode === realCode) wrongCode = 'YYYYYY';
  const claimWrongPid = pid();
  const claimWrongRes = await api('POST', `/api/games/${gameId}/claim`, {
    pid: claimWrongPid,
    code: wrongCode,
  });
  assert.equal(claimWrongRes.status, 403);
  assert.equal(claimWrongRes.json.error, 'bad_code');

  // Claim with real code (lower-cased + dash in middle) -> 200
  const companionPid = pid();
  const normalizedCode = realCode.toLowerCase().slice(0, 3) + '-' + realCode.toLowerCase().slice(3);
  const claimRes = await api('POST', `/api/games/${gameId}/claim`, {
    pid: companionPid,
    code: normalizedCode,
  });
  assert.equal(claimRes.status, 200);
  assert.equal(claimRes.json.seatPid, ownerPid);

  // GET state with seatToken -> you.pid === ownerPid
  const stateSeatRes = await api('GET', `/api/games/${gameId}/state`, undefined, claimRes.json.seatToken);
  assert.equal(stateSeatRes.status, 200);
  assert.equal(stateSeatRes.json.you.pid, ownerPid);

  // GET state with companion token -> you.pid === companionPid, role spectator
  const stateCompRes = await api('GET', `/api/games/${gameId}/state`, undefined, claimRes.json.token);
  assert.equal(stateCompRes.status, 200);
  assert.equal(stateCompRes.json.you.pid, companionPid);
  assert.equal(stateCompRes.json.you.role, 'spectator');

  // Owner generates a new seat code (old one invalidated)
  const scRes2 = await api('POST', `/api/games/${gameId}/seatcode`, {}, ownerToken);
  assert.equal(scRes2.status, 200);
  assert.notEqual(scRes2.json.code, realCode);

  // Claim with OLD code and another new pid -> 403
  const oldClaimPid = pid();
  const claimOldRes = await api('POST', `/api/games/${gameId}/claim`, {
    pid: oldClaimPid,
    code: realCode,
  });
  assert.equal(claimOldRes.status, 403);
});

test(`kick and claim from a seated browser ${runId}`, async () => {
  const A = pid(), B = pid(), C = pid();
  const g = await api('POST', '/api/games', { format: 'Ultimate Pit Fight', language: 'English', visibility: 'public', seatLimit: 3, playerName: 'A', pid: A });
  assert.equal(g.status, 201);
  const id = g.json.id, tokenA = g.json.token;
  const jb = await api('POST', `/api/games/${id}/join`, { pid: B, name: 'B' });
  const jc = await api('POST', `/api/games/${id}/join`, { pid: C, name: 'C' });
  assert.equal(jb.status, 200); assert.equal(jc.status, 200);
  const tokenB = jb.json.token, tokenC = jc.json.token;

  assert.equal((await api('POST', `/api/games/${id}/action`, { type: 'kick', target: B }, tokenC)).status, 200);
  const st = await api('GET', `/api/games/${id}/state`, undefined, tokenA);
  assert.equal(st.json.seats.find((s) => s.pid === B), undefined);
  assert.equal((await api('POST', `/api/games/${id}/heartbeat`, {}, tokenB)).status, 401);
  assert.equal((await api('POST', `/api/games/${id}/action`, { type: 'kick', target: C }, tokenC)).status, 400);

  // C (seated) takes over A's seat with A's code: C's own seat is removed, C becomes A's second screen.
  const code = (await api('POST', `/api/games/${id}/seatcode`, {}, tokenA)).json.code;
  const cl = await api('POST', `/api/games/${id}/claim`, { pid: C, name: 'C', code, token: tokenC });
  assert.equal(cl.status, 200);
  assert.equal(cl.json.seatPid, A);
  const st2 = await api('GET', `/api/games/${id}/state`, undefined, tokenA);
  assert.equal(st2.json.seats.find((s) => s.pid === C), undefined);
  assert.notEqual(st2.json.spectators.find((s) => s.pid === C), undefined);
  // A seated browser without proof of its id cannot be moved.
  const D = pid();
  const jd = await api('POST', `/api/games/${id}/join`, { pid: D, name: 'D' });
  assert.equal(jd.status, 200);
  assert.equal((await api('POST', `/api/games/${id}/claim`, { pid: D, name: 'D', code })).status, 403);
});

test(`delete table ${runId}`, async () => {
  const pidA = pid();
  let res = await api('POST', '/api/games', { format: 'Ultimate Pit Fight', language: 'English', visibility: 'public', seatLimit: 2, playerName: 'Del', pid: pidA });
  assert.equal(res.status, 201);
  const id = res.json.id;
  const token = res.json.token;

  // Delete without token while creator heartbeat is fresh -> 409 in_use
  res = await api('POST', `/api/games/${id}/delete`);
  assert.equal(res.status, 409);
  assert.equal(res.json.error, 'in_use');

  // Delete with creator token -> 200
  res = await api('POST', `/api/games/${id}/delete`, {}, token);
  assert.equal(res.status, 200);

  // GET info -> 404
  res = await api('GET', `/api/games/${id}/info`);
  assert.equal(res.status, 404);

  // Delete again without token -> 200 (already gone)
  res = await api('POST', `/api/games/${id}/delete`);
  assert.equal(res.status, 200);
});
