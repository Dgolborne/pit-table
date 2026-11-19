import crypto from 'node:crypto';
import { K, HttpError, int, now, TTL } from './common.js';

const turnKey = (id) => `pit:g:${id}:turn`;
const pitchKey = (id) => `pit:g:${id}:pitch`;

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
      }
    : null;

  const seatPitch = (pid) => {
    const p = pitchMap[pid] || { gen: 0, used: 0, cards: [] };
    return {
      gen: p.gen || 0,
      used: p.used || 0,
      avail: (p.gen || 0) - (p.used || 0),
      cards: p.cards || [],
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

  if (game.hostPid !== claims.pid) {
    throw new HttpError(403, 'forbidden', 'Only the host can start the game');
  }

  if (!seatsArr || seatsArr.length < 2) {
    throw new HttpError(400, 'bad_request', 'Need at least 2 players');
  }

  const dir = crypto.randomInt(2) ? 1 : -1;
  let order = seatsArr.map((s) => s.pid);
  if (dir === -1) order.reverse();
  const idx = crypto.randomInt(order.length);
  const turn = { order, dir, idx, n: 1, startedAt: now() };

  await ctx.redis.set(turnKey(id), JSON.stringify(turn), { ex: TTL });
  await ctx.redis.del(pitchKey(id));

  if (!game.startedAt) {
    await ctx.redis.hset(K.game(id), { startedAt: String(now()) });
  }

  const seq = await pushLog(ctx.redis, id, {
    kind: 'turn',
    by: nameOf(claims.pid),
    text: `Game started — ${nameOf(order[idx])} goes first (${dir === 1 ? 'clockwise' : 'counter-clockwise'})`,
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
      p = JSON.parse(raw);
    } catch {
      p = { gen: 0, used: 0, cards: [] };
    }
  } else {
    p = { gen: 0, used: 0, cards: [] };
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
      p.gen += amount;
      break;
    }
    case 'use': {
      const amount = int(body.amount, 1, 20);
      if (amount === null) {
        throw new HttpError(400, 'bad_request', 'Invalid amount');
      }
      p.used += amount;
      if (p.used > p.gen + 20) {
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
      p.used = Math.max(0, p.used - amount);
      break;
    }
    case 'reset': {
      p.gen = 0;
      p.used = 0;
      p.cards = [];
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

  return {
    json: {
      ok: true,
      pitch: { ...p, avail: p.gen - p.used },
      seq,
    },
  };
}
