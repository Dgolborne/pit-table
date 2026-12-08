import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { rollForFirst } from '../lib/turns.js';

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

/** rolls array -> { pid: number[] } */
const obj = (r) => Object.fromEntries(r.rolls.map((e) => [e.pid, e.rolls]));

const runId = Date.now().toString(36);

let gameId, hostToken, hostPid;
let p2Pid, p2Token, p3Pid, p3Token;
let specPid, specToken;

// ─── Part A — unit tests of rollForFirst ────────────────────────────────

test('A1 no tie', () => {
  const seq = [4, 9, 1];
  let i = 0;
  const rand = () => seq[i++];
  const result = rollForFirst(['a', 'b', 'c'], rand);
  assert.equal(result.winner, 'b');
  assert.deepEqual(obj(result), { a: [5], b: [10], c: [2] });
});

test('A2 tie re-rolls only the tied', () => {
  const seq = [4, 4, 1, 9, 9, 2, 7];
  let i = 0;
  const rand = () => seq[i++];
  const result = rollForFirst(['a', 'b', 'c'], rand);
  assert.equal(result.winner, 'b');
  assert.deepEqual(obj(result), { a: [5, 10, 3], b: [5, 10, 8], c: [2] });
});

test('A3 endless tie', () => {
  const rand = () => 0;
  const result = rollForFirst(['a', 'b'], rand);
  assert.equal(result.winner, 'a');
  assert.equal(obj(result).a.length, 10);
  assert.equal(obj(result).b.length, 10);
});

test('A4 real randomness', () => {
  const pids = ['p1', 'p2', 'p3', 'p4'];
  for (let run = 0; run < 200; run++) {
    const result = rollForFirst(pids);
    // every roll value is integer 1..20
    for (const p of pids) {
      for (const v of obj(result)[p]) {
        assert.ok(Number.isInteger(v), `roll ${v} should be integer`);
        assert.ok(v >= 1 && v <= 20, `roll ${v} should be 1..20`);
      }
    }
    // winner is one of the pids
    assert.ok(pids.includes(result.winner), 'winner must be one of the pids');
    // winner's last roll >= every other player's last roll among players with same number of rolls
    const winnerRolls = obj(result)[result.winner];
    const winnerLen = winnerRolls.length;
    for (const p of pids) {
      if (p === result.winner) continue;
      const otherRolls = obj(result)[p];
      if (otherRolls.length === winnerLen) {
        assert.ok(
          winnerRolls[winnerRolls.length - 1] >= otherRolls[otherRolls.length - 1],
          `winner last roll ${winnerRolls[winnerRolls.length - 1]} should be >= ${p}'s ${otherRolls[otherRolls.length - 1]}`
        );
      }
    }
  }
});

// ─── Part B — API tests ─────────────────────────────────────────────────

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
    name: `Dice Table ${runId}`,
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

let startRolls, startRollAt;

test(`B1 start produces rolls and rollAt ${runId}`, async () => {
  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'start' }, hostToken);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.turn.rolls), 'turn.rolls should be an array');
  assert.equal(r.json.turn.rolls.length, 3);
  for (const entry of r.json.turn.rolls) {
    assert.ok(typeof entry.pid === 'string', 'each entry has pid');
    assert.ok(Array.isArray(entry.rolls), 'each entry has rolls array');
    for (const v of entry.rolls) {
      assert.ok(Number.isInteger(v) && v >= 1 && v <= 20, `roll value ${v} should be integer 1..20`);
    }
  }
  assert.equal(typeof r.json.turn.rollAt, 'number', 'turn.rollAt should be a number');

  startRolls = r.json.turn.rolls;
  startRollAt = r.json.turn.rollAt;

  // Verify via spectator GET state
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, specToken);
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.turn.rolls, startRolls, 'state rolls should deep-equal start response');
  assert.equal(st.json.turn.rollAt, startRollAt, 'state rollAt should equal start response');

  // Compute expected winner: eliminate round by round
  let alive = [...startRolls];
  for (let round = 0; ; round++) {
    const maxVal = Math.max(...alive.map(e => e.rolls[round]));
    alive = alive.filter(e => e.rolls[round] === maxVal);
    if (alive.length === 1) break;
  }
  assert.equal(st.json.turn.current, alive[0].pid, 'current should be the computed dice winner');
});

test(`B2 log contains Dice entry ${runId}`, async () => {
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, specToken);
  assert.equal(st.status, 200);
  const entry = st.json.log.find(e => e.kind === 'turn' && e.text.startsWith('Dice: ') && e.text.includes('goes first'));
  assert.ok(entry, 'log should contain a turn entry starting with "Dice: " and including "goes first"');
});

test(`B3 rolls survive endTurn ${runId}`, async () => {
  const st = await api('GET', `/api/games/${gameId}/state`, undefined, specToken);
  const current = st.json.turn.current;
  let curToken;
  if (current === hostPid) curToken = hostToken;
  else if (current === p2Pid) curToken = p2Token;
  else curToken = p3Token;

  const r = await api('POST', `/api/games/${gameId}/action`, { type: 'endTurn' }, curToken);
  assert.equal(r.status, 200);

  const st2 = await api('GET', `/api/games/${gameId}/state`, undefined, specToken);
  assert.equal(st2.json.turn.rolls.length, 3, 'rolls should still have 3 entries after endTurn');
  assert.equal(st2.json.turn.rollAt, startRollAt, 'rollAt should be unchanged after endTurn');
});

test(`B4 manual roll d20 and d6 ${runId}`, async () => {
  // d20
  const r1 = await api('POST', `/api/games/${gameId}/action`, { type: 'roll', sides: 20 }, p2Token);
  assert.equal(r1.status, 200);
  assert.ok(Number.isInteger(r1.json.value), 'value should be integer');
  assert.ok(r1.json.value >= 1 && r1.json.value <= 20, 'd20 value 1..20');
  assert.equal(r1.json.sides, 20);

  let st = await api('GET', `/api/games/${gameId}/state`, undefined, specToken);
  const rollEntry = st.json.log.find(e => e.kind === 'roll' && e.value === r1.json.value);
  assert.ok(rollEntry, 'log should have a roll entry with matching value');
  assert.match(rollEntry.text, /rolled a d20: \d+/, 'log text should match pattern');

  // d6
  const r2 = await api('POST', `/api/games/${gameId}/action`, { type: 'roll', sides: 6 }, p2Token);
  assert.equal(r2.status, 200);
  assert.ok(Number.isInteger(r2.json.value), 'value should be integer');
  assert.ok(r2.json.value >= 1 && r2.json.value <= 6, 'd6 value 1..6');
});

test(`B5 validation: bad sides and spectator roll ${runId}`, async () => {
  // sides 7 -> 400
  const r1 = await api('POST', `/api/games/${gameId}/action`, { type: 'roll', sides: 7 }, p2Token);
  assert.equal(r1.status, 400);

  // sides '20' (string) -> 400
  const r2 = await api('POST', `/api/games/${gameId}/action`, { type: 'roll', sides: '20' }, p2Token);
  assert.equal(r2.status, 400);

  // spectator rolling -> 403
  const r3 = await api('POST', `/api/games/${gameId}/action`, { type: 'roll', sides: 20 }, specToken);
  assert.equal(r3.status, 403);
});
