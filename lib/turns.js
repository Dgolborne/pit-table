import crypto from 'node:crypto';
import { K, HttpError, int, now, TTL, rateLimit } from './common.js';

const turnKey = (id) => `pit:g:${id}:turn`;
const pitchKey = (id) => `pit:g:${id}:pitch`;

/**
 * Normalize a pitch object to the new data model.
 * @param {object} p
 * @returns {{gen:number, used:number, cards:Array, chain:Array, adjGen:number, adjUsed:number}}
 */
function normPitch(p) {
  if (!p || typeof p !== 'object') {
    return { gen: 0, used: 0, cards: [], chain: [], adjGen: 0, adjUsed: 0 };
  }
  const out = {
    gen: Number.isFinite(p.gen) ? p.gen : 0,
    used: Number.isFinite(p.used) ? p.used : 0,
    cards: Array.isArray(p.cards) ? p.cards : [],
    chain: Array.isArray(p.chain) ? p.chain : [],
    adjGen: Number.isFinite(p.adjGen) ? p.adjGen : 0,
    adjUsed: Number.isFinite(p.adjUsed) ? p.adjUsed : 0,
  };
  return out;
}

/** Roll a d20 for each pid; ties for the highest value re-roll among the tied pids until one winner. */
export function rollForFirst(pids, rand = (n) => crypto.randomInt(n)) {
  const rolls = pids.map((pid) => ({ pid, rolls: [] }));

  // Round 1: every pid rolls
  let activeIndices = pids.map((_, i) => i);
  for (const i of activeIndices) {
    rolls[i].rolls.push(1 + rand(20));
  }

  // Re-roll ties (up to 9 more rounds, 10 total including round 1)
  for (let round = 1; round <= 9; round++) {
    const maxVal = Math.max(...activeIndices.map((i) => rolls[i].rolls[rolls[i].rolls.length - 1]));
    activeIndices = activeIndices.filter((i) => rolls[i].rolls[rolls[i].rolls.length - 1] === maxVal);

    if (activeIndices.length === 1) break;

    // Tied pids roll again
    for (const i of activeIndices) {
      rolls[i].rolls.push(1 + rand(20));
    }
  }

  // Determine winner: highest value in latest round; if still tied after 10 rounds, first in pids order
  const maxVal = Math.max(...activeIndices.map((i) => rolls[i].rolls[rolls[i].rolls.length - 1]));
  const tiedIndices = activeIndices.filter((i) => rolls[i].rolls[rolls[i].rolls.length - 1] === maxVal);
  const winner = rolls[tiedIndices[0]].pid;

  return { rolls, winner };
}

/**
 * Load the current turn and pitch state for a game.
 * @param {import('@upstash/redis').Redis} redis
 * @param {string} id
 * @returns {Promise<{ turn: object|null, pitch: Record<string, {gen:number, used:number, cards:Array}> }>}
 */
export async function loadTurnState(redis, id) {
  const [turnRaw, pitchRaw] = await Promise.all([
    redis.get(turnKey(id)),
    redis.hgetall(pitchKey(id)),
  ]);

  let turn = null;
  if (typeof turnRaw === 'string' && turnRaw.length > 0) {
    try {
      turn = JSON.parse(turnRaw);
    } catch {
      turn = null;
    }
  }

  const pitch = {};
  if (Array.isArray(pitchRaw)) {
    for (let i = 0; i < pitchRaw.length - 1; i += 2) {
      const pid = pitchRaw[i];
      const raw = pitchRaw[i + 1];
      try {
        pitch[pid] = JSON.parse(raw);
      } catch {
        // ignore bad JSON
      }
    }
  }

  return { turn, pitch };
}

/**
 * Decorate a turn object and build per-seat pitch accessors.
 * @param {object|null} turn
 * @param {Record<string, {gen:number, used:number, cards:Array}>} pitchMap
 * @param {Array<{pid: string}>} seats
 * @returns {{ turn: object|null, seatPitch: (pid: string) => {gen:number, used:number, avail:number, cards:Array} }}
 */
export function decorate(turn, pitchMap, seats) {
  const decoratedTurn = turn
    ? {
        order: turn.order,
        dir: turn.dir,
        idx: turn.idx,
        n: turn.n,
        current: turn.order[turn.idx] ?? null,
        rolls: turn.rolls || [],
        rollAt: turn.rollAt || null,
      }
    : null;

  const seatPitch = (pid) => {
    const p = normPitch(pitchMap[pid]);
    const gen = p.gen + p.adjGen;
    const used = p.used + p.adjUsed;
    return {
      gen,
      used,
      avail: gen - used,
      cards: p.cards,
      chain: p.chain,
      auto: { gen: p.gen, used: p.used },
      adj: { gen: p.adjGen, used: p.adjUsed },
    };
  };

  return { turn: decoratedTurn, seatPitch };
}

/**
 * Start the game turn cycle. Host only.
 * @param {{ redis: import('@upstash/redis').Redis, params: { id: string } }} ctx
 * @param {{ game: object, claims: {pid:string}, seatsArr: Array<{seat:number,pid:string,name:string}>, pushLog: Function, nameOf: Function }} opts
 */
export async function startGame(ctx, { game, claims, seatsArr, pushLog, nameOf }) {
  const id = ctx.params.id;

  // Host starts; if the host is no longer seated (left, or moved to a second device) any seated player may.
  if (game.hostPid !== claims.pid && (seatsArr || []).some((s) => s.pid === game.hostPid)) {
    throw new HttpError(403, 'forbidden', 'Only the host can start the game');
  }

  if (!seatsArr || seatsArr.length < 2) {
    throw new HttpError(400, 'bad_request', 'Need at least 2 players');
  }

  const dir = crypto.randomInt(2) ? 1 : -1;
  let order = seatsArr.map((s) => s.pid);
  if (dir === -1) order.reverse();

  const { rolls, winner } = rollForFirst(order);
  const idx = order.indexOf(winner);
  const turn = { order, dir, idx, n: 1, startedAt: now(), rollAt: now(), rolls };

  await ctx.redis.set(turnKey(id), JSON.stringify(turn), { ex: TTL });
  await ctx.redis.del(pitchKey(id));

  if (!game.startedAt) {
    await ctx.redis.hset(K.game(id), { startedAt: String(now()) });
  }

  const parts = order.map((pid, i) => `${nameOf(pid)} ${rolls[i].rolls.join('→')}`).join(', ');
  const seq = await pushLog(ctx.redis, id, {
    kind: 'turn',
    by: nameOf(claims.pid),
    text: `Dice: ${parts} — ${nameOf(winner)} goes first (${dir === 1 ? 'clockwise' : 'counter-clockwise'})`,
  });

  return { json: { ok: true, seq, turn } };
}

/**
 * End the current player's turn and advance to the next.
 * @param {{ redis: import('@upstash/redis').Redis, params: { id: string } }} ctx
 * @param {{ game: object, claims: {pid:string}, seatedPids: Set<string>, pushLog: Function, nameOf: Function }} opts
 */
export async function endTurn(ctx, { game, claims, seatedPids, pushLog, nameOf }) {
  const id = ctx.params.id;

  const turnRaw = await ctx.redis.get(turnKey(id));
  if (!turnRaw) {
    throw new HttpError(409, 'not_started', 'Game has not started');
  }

  let turn;
  try {
    turn = JSON.parse(turnRaw);
  } catch {
    throw new HttpError(409, 'not_started', 'Invalid turn state');
  }

  const current = turn.order[turn.idx];
  if (claims.pid !== current && claims.pid !== game.hostPid) {
    throw new HttpError(403, 'forbidden', 'Not your turn');
  }

  // Reset pitch for the ending player
  await ctx.redis.hdel(pitchKey(id), current);

  // Remove pids that are no longer seated
  const oldOrder = turn.order;
  const newOrder = oldOrder.filter((pid) => seatedPids.has(pid));

  if (newOrder.length === 0) {
    await ctx.redis.del(turnKey(id));
    const seq = await pushLog(ctx.redis, id, {
      kind: 'turn',
      by: nameOf(claims.pid),
      text: 'Game stopped',
    });
    return { json: { ok: true, seq } };
  }

  // Adjust idx to point at the same current pid if present
  let newIdx;
  const currentInNew = newOrder.indexOf(current);
  if (currentInNew !== -1) {
    newIdx = currentInNew;
  } else {
    // Current was removed; find where it was in old order and map to next element
    const oldIdx = turn.idx;
    // Find the next seated pid after oldIdx in the original order
    let found = -1;
    for (let i = oldIdx + 1; i < oldOrder.length; i++) {
      if (seatedPids.has(oldOrder[i])) {
        found = newOrder.indexOf(oldOrder[i]);
        break;
      }
    }
    if (found === -1) {
      // Wrap around
      for (let i = 0; i < oldOrder.length; i++) {
        if (seatedPids.has(oldOrder[i])) {
          found = newOrder.indexOf(oldOrder[i]);
          break;
        }
      }
    }
    newIdx = found !== -1 ? found : 0;
  }

  // Advance to next player
  newIdx = (newIdx + 1) % newOrder.length;
  turn.order = newOrder;
  turn.idx = newIdx;
  turn.n += 1;

  await ctx.redis.set(turnKey(id), JSON.stringify(turn), { ex: TTL });

  const seq = await pushLog(ctx.redis, id, {
    kind: 'turn',
    by: nameOf(claims.pid),
    text: `Turn ${turn.n}: ${nameOf(turn.order[turn.idx])}`,
  });

  return { json: { ok: true, seq, turn } };
}

/**
 * Perform a pitch action on a target player.
 * @param {{ redis: import('@upstash/redis').Redis, params: { id: string } }} ctx
 * @param {{ body: object, claims: {pid:string}, isSeated: (pid:string)=>boolean, pushLog: Function, nameOf: Function }} opts
 */
export async function pitchAction(ctx, { body, claims, isSeated, pushLog, nameOf }) {
  const id = ctx.params.id;

  if (!isSeated(claims.pid)) {
    throw new HttpError(403, 'forbidden', 'You must be seated to perform pitch actions');
  }

  const target = body.target || claims.pid;
  if (!isSeated(target)) {
    throw new HttpError(404, 'not_found', 'Target is not a seated player');
  }

  // Read current pitch state for target
  const raw = await ctx.redis.hget(pitchKey(id), target);
  let p;
  if (raw) {
    try {
      p = normPitch(JSON.parse(raw));
    } catch {
      p = normPitch(null);
    }
  } else {
    p = normPitch(null);
  }

  let logEntry = null;
  const op = body.op;

  switch (op) {
    case 'add': {
      const card = body.card;
      if (!card || typeof card.name !== 'string' || card.name.length < 1 || card.name.length > 80) {
        throw new HttpError(400, 'bad_request', 'Invalid card name');
      }
      const pitch = int(card.pitch, 0, 3);
      if (pitch === null) {
        throw new HttpError(400, 'bad_request', 'Invalid pitch value');
      }
      p.gen += pitch;
      p.cards.push({ name: card.name, pitch });
      if (p.cards.length > 20) p.cards = p.cards.slice(-20);
      logEntry = {
        kind: 'pitch',
        by: nameOf(claims.pid),
        text: `${nameOf(claims.pid)}: ${nameOf(target)} pitched ${card.name} (+${pitch})`,
      };
      break;
    }
    case 'gain': {
      const amount = int(body.amount, 1, 9);
      if (amount === null) {
        throw new HttpError(400, 'bad_request', 'Invalid amount');
      }
      p.adjGen += amount;
      break;
    }
    case 'use': {
      const amount = int(body.amount, 1, 20);
      if (amount === null) {
        throw new HttpError(400, 'bad_request', 'Invalid amount');
      }
      p.adjUsed += amount;
      if ((p.used + p.adjUsed) > (p.gen + p.adjGen) + 20) {
        throw new HttpError(400, 'bad_request', 'Cannot use more than available');
      }
      logEntry = {
        kind: 'pitch',
        by: nameOf(claims.pid),
        text: `${nameOf(target)} spent ${amount}`,
      };
      break;
    }
    case 'undoUse': {
      const amount = int(body.amount, 1, 20);
      if (amount === null) {
        throw new HttpError(400, 'bad_request', 'Invalid amount');
      }
      p.adjUsed = Math.max(-p.used, p.adjUsed - amount);
      break;
    }
    case 'set': {
      const gen = int(body.gen, 0, 60);
      if (gen === null) throw new HttpError(400, 'bad_request', 'Invalid gen');
      const used = int(body.used, 0, 60);
      if (used === null) throw new HttpError(400, 'bad_request', 'Invalid used');

      if (!Array.isArray(body.cards) || body.cards.length > 20) {
        throw new HttpError(400, 'bad_request', 'Invalid cards array');
      }
      const cards = [];
      for (const c of body.cards) {
        if (!c || typeof c.name !== 'string' || c.name.length < 1 || c.name.length > 80) {
          throw new HttpError(400, 'bad_request', 'Invalid card name');
        }
        const pitch = int(c.pitch, 0, 3);
        if (pitch === null) throw new HttpError(400, 'bad_request', 'Invalid card pitch');
        cards.push({ name: c.name, pitch });
      }

      if (!Array.isArray(body.chain) || body.chain.length > 20) {
        throw new HttpError(400, 'bad_request', 'Invalid chain array');
      }
      const chain = [];
      for (const c of body.chain) {
        if (!c || typeof c.name !== 'string' || c.name.length < 1 || c.name.length > 80) {
          throw new HttpError(400, 'bad_request', 'Invalid chain name');
        }
        const cost = int(c.cost, 0, 20);
        if (cost === null) throw new HttpError(400, 'bad_request', 'Invalid chain cost');
        chain.push({ name: c.name, cost });
      }

      const changed = gen !== p.gen || used !== p.used;
      p.gen = gen;
      p.used = used;
      p.cards = cards;
      p.chain = chain;

      if (changed) {
        logEntry = {
          kind: 'pitch',
          by: nameOf(claims.pid),
          text: `${nameOf(target)}: pitch ${p.gen + p.adjGen} · used ${p.used + p.adjUsed} (camera)`,
        };
      }
      break;
    }
    case 'reset': {
      p.gen = 0;
      p.used = 0;
      p.cards = [];
      p.chain = [];
      p.adjGen = 0;
      p.adjUsed = 0;
      break;
    }
    default:
      throw new HttpError(400, 'bad_request', 'Unknown pitch operation');
  }

  // Save updated pitch state
  await ctx.redis.hset(pitchKey(id), { [target]: JSON.stringify(p) });
  await ctx.redis.expire(pitchKey(id), TTL);

  let seq;
  if (logEntry) {
    seq = await pushLog(ctx.redis, id, logEntry);
  } else {
    seq = await ctx.redis.incr(K.seq(id));
  }

  const genTotal = p.gen + p.adjGen;
  const usedTotal = p.used + p.adjUsed;
  return {
    json: {
      ok: true,
      pitch: {
        gen: genTotal,
        used: usedTotal,
        avail: genTotal - usedTotal,
        cards: p.cards,
        chain: p.chain,
        auto: { gen: p.gen, used: p.used },
        adj: { gen: p.adjGen, used: p.adjUsed },
      },
      seq,
    },
  };
}

/**
 * Roll a die (d6 or d20) and log the result.
 * @param {{ redis: import('@upstash/redis').Redis, params: { id: string } }} ctx
 * @param {{ body: object, claims: {pid:string}, isSeated: (pid:string)=>boolean, pushLog: Function, nameOf: Function }} opts
 */
export async function rollDice(ctx, { body, claims, isSeated, pushLog, nameOf }) {
  if (!isSeated(claims.pid)) {
    throw new HttpError(403, 'forbidden', 'Must be seated player');
  }

  const sides = body.sides;
  if (sides !== 6 && sides !== 20) {
    throw new HttpError(400, 'bad_request', 'sides must be 6 or 20');
  }

  await rateLimit(ctx.redis, 'roll', `${ctx.params.id}:${claims.pid}`, 30, 60);

  const value = 1 + crypto.randomInt(sides);

  const seq = await pushLog(ctx.redis, ctx.params.id, {
    kind: 'roll',
    by: nameOf(claims.pid),
    text: `${nameOf(claims.pid)} rolled a d${sides}: ${value}`,
    sides,
    value,
  });

  return { json: { ok: true, seq, sides, value } };
}
