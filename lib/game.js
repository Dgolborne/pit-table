import { K, HttpError, validPid, cleanName, int, now, TTL, requireAuth, rateLimit } from './common.js';
import { loadTurnState, decorate, startGame, endTurn, pitchAction, rollDice } from './turns.js';

function parseH(h) {
  if (!h || typeof h !== 'object') return {};
  const o = {};
  // @upstash/redis with automaticDeserialization:false returns HGETALL as a flat [field, value, ...] array
  if (Array.isArray(h)) {
    for (let i = 0; i + 1 < h.length; i += 2) o[String(h[i])] = h[i + 1] == null ? '' : String(h[i + 1]);
    return o;
  }
  for (const [k, v] of Object.entries(h)) o[k] = v == null ? '' : String(v);
  return o;
}

function hbMap(zr) {
  const m = new Map();
  if (Array.isArray(zr)) {
    for (let i = 0; i + 1 < zr.length; i += 2) m.set(String(zr[i]), Number(zr[i + 1]));
  }
  return m;
}

function parseSeat(v) {
  try { const o = JSON.parse(v); return typeof o === 'object' && o ? o : null; } catch { return null; }
}

function parseHero(v) {
  if (!v) return null;
  try { const o = JSON.parse(v); return typeof o === 'object' && o ? o : null; } catch { return null; }
}

async function loadGame(redis, id) {
  const g = parseH(await redis.hgetall(K.game(id)));
  if (Object.keys(g).length === 0) throw new HttpError(404, 'not_found', 'Game not found');
  return g;
}

/** Seated players sorted by seat index: [{seat, pid, name}]. */
async function loadSeats(redis, id) {
  const h = parseH(await redis.hgetall(K.seats(id)));
  return Object.entries(h)
    .map(([seat, raw]) => ({ seat: Number(seat), ...(parseSeat(raw) || {}) }))
    .filter((x) => x.pid)
    .sort((a, b) => a.seat - b.seat);
}

async function pushLog(redis, id, entry) {
  const seq = await redis.incr(K.seq(id));
  const e = { ...entry, seq, t: now() };
  await redis.lpush(K.log(id), JSON.stringify(e));
  await redis.ltrim(K.log(id), 0, 199);
  return seq;
}

/** Remove a player from their seat (seat, seat index, life, hero, heartbeat). Returns the seat name or ''. */
export async function removeSeat(redis, id, pid) {
  const idx = await redis.hget(K.pseat(id), pid);
  if (idx == null) return '';
  const s = parseSeat(await redis.hget(K.seats(id), String(idx)));
  await redis.hdel(K.seats(id), String(idx));
  await redis.hdel(K.pseat(id), pid);
  await redis.hdel(K.life(id), pid);
  await redis.hdel(K.hero(id), pid);
  await redis.zrem(K.hb(id), pid);
  return s?.name || '';
}

export async function state(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  const p = ctx.redis.pipeline();
  p.hgetall(K.game(id));
  p.hgetall(K.seats(id));
  p.hgetall(K.life(id));
  p.hgetall(K.hero(id));
  p.hgetall(K.specs(id));
  p.zrange(K.hb(id), 0, -1, { withScores: true });
  p.lrange(K.log(id), 0, 49);
  p.get(K.seq(id));
  const res = await p.exec();

  const gRaw = parseH(res[0]);
  if (!gRaw || Object.keys(gRaw).length === 0) throw new HttpError(404, 'not_found', 'Game not found');
  const seatsH = parseH(res[1]);
  const lifeH = parseH(res[2]);
  const heroH = parseH(res[3]);
  const specsH = parseH(res[4]);
  const hbM = hbMap(res[5]);
  const logRaw = res[6] || [];
  const seqVal = res[7];

  const isMember = Object.values(seatsH).some((v) => parseSeat(v)?.pid === claims.pid) || Object.prototype.hasOwnProperty.call(specsH, claims.pid);
  if (!isMember) throw new HttpError(401, 'unauthorized', 'No longer at this table');
  const seatLimit = Number(gRaw.seatLimit) || 0;
  const seatsOut = [];
  for (let i = 0; i < seatLimit; i++) {
    const raw = seatsH[String(i)];
    if (!raw) continue;
    const s = parseSeat(raw);
    if (!s || !s.pid) continue;
    const online = (hbM.get(s.pid) ?? 0) > now() - 30000;
    const hero = parseHero(heroH[s.pid]);
    seatsOut.push({ seat: i, pid: s.pid, name: s.name || '', life: Number(lifeH[s.pid] ?? 20), hero, online, mode: s.mode === 'digital' ? 'digital' : 'cam' });
  }

  const spectators = [];
  for (const [pid, raw] of Object.entries(specsH)) {
    const o = parseSeat(raw);
    if (!o) continue;
    const online = (hbM.get(pid) ?? 0) > now() - 30000;
    spectators.push({ pid, name: o.name || '', online, companion: typeof o.companion === 'string' ? o.companion : null });
  }

  const log = [];
  for (const item of logRaw) {
    try { log.push(JSON.parse(item)); } catch { /* skip */ }
  }
  log.reverse();

  const ts = await loadTurnState(ctx.redis, id);
  const dec = decorate(ts.turn, ts.pitch, seatsOut);
  for (const so of seatsOut) so.pitch = dec.seatPitch(so.pid);

  let mySeat = null;
  if (claims.role === 'player') {
    const ps = await ctx.redis.hget(K.pseat(id), claims.pid);
    if (ps != null) mySeat = Number(ps);
  }

  return { json: {
    game: {
      id, name: gRaw.name || '', desc: gRaw.desc || '', format: gRaw.format || '', language: gRaw.language || '',
      visibility: gRaw.visibility || 'public', hasPassword: !!gRaw.pw, seatLimit,
      spectators: gRaw.spectators === '1', spectatorChat: gRaw.spectatorChat === '1',
      startedAt: gRaw.startedAt ? Number(gRaw.startedAt) : null, hostPid: gRaw.hostPid || '',
    },
    seats: seatsOut,
    turn: dec.turn,
    spectators,
    log,
    seq: Number(seqVal) || 0,
    you: { pid: claims.pid, role: claims.role, seat: mySeat },
  } };
}

export async function action(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  const g = await loadGame(ctx.redis, id);
  const b = ctx.body || {};

  // Determine actor name and seat info
  let actorName = '';
  let actorSeatIdx = null;
  if (claims.role === 'player') {
    const ps = await ctx.redis.hget(K.pseat(id), claims.pid);
    if (ps != null) {
      actorSeatIdx = Number(ps);
      const raw = await ctx.redis.hget(K.seats(id), String(actorSeatIdx));
      const s = parseSeat(raw);
      actorName = s?.name || '';
    }
  } else {
    const raw = await ctx.redis.hget(K.specs(id), claims.pid);
    const o = parseSeat(raw);
    actorName = o?.name || '';
  }

  if (!actorName) throw new HttpError(403, 'forbidden', 'Not in game');

  switch (b.type) {
    case 'life': {
      if (claims.role !== 'player' || actorSeatIdx === null) throw new HttpError(403, 'forbidden', 'Must be seated player');
      const target = b.target;
      if (!validPid(target)) throw new HttpError(400, 'bad_request', 'Invalid target');
      const tSeat = await ctx.redis.hget(K.pseat(id), target);
      if (tSeat == null) throw new HttpError(404, 'not_found', 'Target not seated');

      let oldLife, newLife;
      if (b.delta !== undefined && b.delta !== null) {
        const d = int(b.delta, -99, 99);
        if (d == null) throw new HttpError(400, 'bad_request', 'Invalid delta');
        newLife = await ctx.redis.hincrby(K.life(id), target, d);
        oldLife = newLife - d;
        if (newLife < -99) { await ctx.redis.hset(K.life(id), { [target]: '-99' }); newLife = -99; }
        else if (newLife > 999) { await ctx.redis.hset(K.life(id), { [target]: '999' }); newLife = 999; }
      } else if (b.value !== undefined && b.value !== null) {
        const v = int(b.value, -99, 999);
        if (v == null) throw new HttpError(400, 'bad_request', 'Invalid value');
        const prev = await ctx.redis.hget(K.life(id), target);
        oldLife = prev == null ? 20 : Number(prev);
        await ctx.redis.hset(K.life(id), { [target]: String(v) });
        newLife = v;
      } else {
        throw new HttpError(400, 'bad_request', 'delta or value required');
      }

      const tRaw = await ctx.redis.hget(K.seats(id), tSeat);
      const tObj = parseSeat(tRaw);
      const targetName = tObj?.name || target;

      const seq = await pushLog(ctx.redis, id, {
        kind: 'life', by: actorName, text: `${actorName}: ${targetName} ${oldLife} → ${newLife}`,
        target, from: oldLife, to: newLife,
      });
      return { json: { ok: true, life: newLife, seq } };
    }

    case 'hero': {
      if (claims.role !== 'player' || actorSeatIdx === null) throw new HttpError(403, 'forbidden', 'Must be seated player');
      const card = b.card;
      if (!card || typeof card !== 'object') throw new HttpError(400, 'bad_request', 'Invalid card');
      if (typeof card.id !== 'string' || card.id.length > 80) throw new HttpError(400, 'bad_request', 'Invalid card id');
      if (typeof card.name !== 'string' || card.name.length > 80) throw new HttpError(400, 'bad_request', 'Invalid card name');
      if (typeof card.img !== 'string' || !/^[A-Za-z0-9_-]+$/.test(card.img) || card.img.length > 40) throw new HttpError(400, 'bad_request', 'Invalid card img');
      let lifeVal;
      if (card.life !== undefined && card.life !== null) {
        lifeVal = int(card.life, 1, 99);
        if (lifeVal == null) throw new HttpError(400, 'bad_request', 'Invalid card life');
      }

      const heroObj = { id: card.id, name: card.name, img: card.img };
      if (lifeVal != null) heroObj.life = lifeVal;
      await ctx.redis.hset(K.hero(id), { [claims.pid]: JSON.stringify(heroObj) });
      await ctx.redis.expire(K.hero(id), TTL);

      if (b.setLife && typeof card.life === 'number') {
        const lv = int(card.life, 1, 99);
        if (lv != null) await ctx.redis.hset(K.life(id), { [claims.pid]: String(lv) });
      }

      const seq = await pushLog(ctx.redis, id, { kind: 'hero', by: actorName, text: `${actorName} plays ${card.name}` });
      return { json: { ok: true, seq } };
    }

    case 'chat': {
      const text = cleanName(b.text, 300);
      if (!text) throw new HttpError(400, 'bad_request', 'Text required');
      if (claims.role === 'spectator' && g.spectatorChat !== '1') throw new HttpError(403, 'forbidden', 'Spectator chat disabled');
      const seq = await pushLog(ctx.redis, id, { kind: 'chat', by: actorName, text });
      return { json: { ok: true, seq } };
    }

    case 'mode': {
      // A seated player switches their own seat between camera and digital cards.
      if (claims.role !== 'player' || actorSeatIdx === null) throw new HttpError(403, 'forbidden', 'Must be seated player');
      const mode = b.mode === 'digital' ? 'digital' : b.mode === 'cam' ? 'cam' : null;
      if (!mode) throw new HttpError(400, 'bad_request', 'mode must be cam or digital');
      const raw = await ctx.redis.hget(K.seats(id), String(actorSeatIdx));
      const s = parseSeat(raw);
      if (!s || s.pid !== claims.pid) throw new HttpError(409, 'conflict', 'Seat changed');
      await ctx.redis.hset(K.seats(id), { [String(actorSeatIdx)]: JSON.stringify({ ...s, mode }) });
      const seq = await pushLog(ctx.redis, id, { kind: 'mode', by: actorName, text: `${actorName} switched to ${mode === 'digital' ? 'digital cards' : 'camera'}` });
      return { json: { ok: true, mode, seq } };
    }

    case 'log': {
      // Short public game-log line from the digital table (e.g. "plays Wrecker Romp"). Seated players only.
      if (claims.role !== 'player' || actorSeatIdx === null) throw new HttpError(403, 'forbidden', 'Must be seated player');
      const text = cleanName(b.text, 120);
      if (!text) throw new HttpError(400, 'bad_request', 'Text required');
      await rateLimit(ctx.redis, 'log', `${id}:${claims.pid}`, 40, 60);
      const seq = await pushLog(ctx.redis, id, { kind: 'play', by: actorName, text: `${actorName} ${text}` });
      return { json: { ok: true, seq } };
    }

    case 'kick': {
      if (claims.role !== 'player' || actorSeatIdx === null) throw new HttpError(403, 'forbidden', 'Must be seated player');
      const target = b.target;
      if (!validPid(target)) throw new HttpError(400, 'bad_request', 'Invalid target');
      if (target === claims.pid) throw new HttpError(400, 'bad_request', 'Use Leave to leave your own seat');
      await rateLimit(ctx.redis, 'kick', `${id}:${claims.pid}`, 10, 60);
      const name = await removeSeat(ctx.redis, id, target);
      if (!name) throw new HttpError(404, 'not_found', 'Target not seated');
      const seq = await pushLog(ctx.redis, id, { kind: 'leave', by: actorName, text: `${actorName} removed ${name} from the table` });
      return { json: { ok: true, seq } };
    }

    case 'leave': {
      if (claims.role === 'player' && actorSeatIdx !== null) {
        await ctx.redis.hdel(K.seats(id), String(actorSeatIdx));
        await ctx.redis.hdel(K.pseat(id), claims.pid);
        await ctx.redis.hdel(K.life(id), claims.pid);
        await ctx.redis.hdel(K.hero(id), claims.pid);
      } else {
        await ctx.redis.hdel(K.specs(id), claims.pid);
      }
      await ctx.redis.zrem(K.hb(id), claims.pid);
      const seq = await pushLog(ctx.redis, id, { kind: 'leave', by: actorName, text: `${actorName} left` });
      return { json: { ok: true, seq } };
    }

    case 'start':
    case 'endTurn':
    case 'roll':
    case 'pitch': {
      const seatsArr = await loadSeats(ctx.redis, id);
      const names = new Map(seatsArr.map((x) => [x.pid, x.name]));
      const nameOf = (pid) => names.get(pid) || actorName || 'Someone';
      const seated = new Set(seatsArr.map((x) => x.pid));
      if (b.type === 'start') return startGame(ctx, { game: g, claims, seatsArr, pushLog, nameOf });
      if (b.type === 'endTurn') return endTurn(ctx, { game: g, claims, seatedPids: seated, pushLog, nameOf });
      if (b.type === 'roll') return rollDice(ctx, { body: b, claims, isSeated: (pid) => seated.has(pid), pushLog, nameOf });
      return pitchAction(ctx, { body: b, claims, isSeated: (pid) => seated.has(pid), pushLog, nameOf });
    }

    default:
      throw new HttpError(400, 'bad_request', 'Unknown action type');
  }
}

export async function heartbeat(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  const t = now();
  const p = ctx.redis.pipeline();
  p.zadd(K.hb(id), { score: t, member: claims.pid });
  p.expire(K.game(id), TTL);
  p.get(K.seq(id));
  p.zrange(K.hb(id), 0, -1, { withScores: true });
  p.hget(K.pseat(id), claims.pid);
  p.hexists(K.specs(id), claims.pid);
  const res = await p.exec();
  if (res[4] == null && Number(res[5]) !== 1) throw new HttpError(401, 'unauthorized', 'No longer at this table');

  const seqVal = res[2];
  const hbM = hbMap(res[3]);
  const online = [];
  for (const [pid, score] of hbM) {
    if (score > t - 30000) online.push(pid);
  }

  return { json: { seq: Number(seqVal) || 0, online } };
}

export async function sendSignal(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  const b = ctx.body || {};
  const to = b.to;
  if (!validPid(to)) throw new HttpError(400, 'bad_request', 'Invalid target pid');

  const mp = ctx.redis.pipeline();
  mp.hget(K.pseat(id), to); mp.hexists(K.specs(id), to);
  mp.hget(K.pseat(id), claims.pid); mp.hexists(K.specs(id), claims.pid);
  const mr = await mp.exec();
  // Sender must still be at the table: a token outlives leaving, and peers answer any offer they get.
  if (mr[2] == null && Number(mr[3]) !== 1) throw new HttpError(401, 'unauthorized', 'No longer at this table');
  if (mr[0] == null && Number(mr[1]) !== 1) throw new HttpError(404, 'not_found', 'Target not in game');

  if (b.data === undefined) throw new HttpError(400, 'bad_request', 'data required');
  const str = JSON.stringify({ from: claims.pid, data: b.data });
  if (str.length > 65536) throw new HttpError(400, 'bad_request', 'Data too large');

  const wp = ctx.redis.pipeline();
  wp.rpush(K.mb(id, to), str);
  wp.ltrim(K.mb(id, to), -300, -1); // bound a mailbox nobody is draining
  wp.expire(K.mb(id, to), 600);
  await wp.exec();

  return { json: { ok: true } };
}

export async function recvSignal(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  // LPOP with count is a single atomic command: no lost messages between overlapping polls.
  const raw = await ctx.redis.lpop(K.mb(id, claims.pid), 200);
  const list = raw == null ? [] : Array.isArray(raw) ? raw : [raw];

  const messages = [];
  if (Array.isArray(list)) {
    for (const item of list) {
      try { messages.push(JSON.parse(item)); } catch { /* skip */ }
    }
  }

  return { json: { messages } };
}
