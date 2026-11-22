import { FORMATS, LANGUAGES, TTL, K, HttpError, newId, validPid, cleanName, hashPassword, verifyPassword, signToken, verifyTokenSig, clientIp, rateLimit, int, now, verifyToken, bearer } from './common.js';

const STUN = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];
let _cfCache = null; // { at, servers }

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

/** Seat play mode: 'digital' (digital card table, no camera) or 'cam' (default). */
function seatMode(v) { return v === 'digital' ? 'digital' : 'cam'; }

async function loadGame(redis, id) {
  const g = parseH(await redis.hgetall(K.game(id)));
  if (Object.keys(g).length === 0) throw new HttpError(404, 'not_found', 'Game not found');
  return g;
}

async function pushLog(redis, id, entry) {
  const seq = await redis.incr(K.seq(id));
  const e = { ...entry, seq };
  await redis.lpush(K.log(id), JSON.stringify(e));
  await redis.ltrim(K.log(id), 0, 199);
  return seq;
}

function buildCard(g, seats, heroH, hbM, specsCount) {
  const seatLimit = Number(g.seatLimit) || 0;
  const taken = Object.keys(seats).length;
  const seatedPids = new Set(Object.values(seats).map(v => parseSeat(v)?.pid).filter(Boolean));
  const onlineSet = new Set();
  const seatsOut = [];
  for (let i = 0; i < seatLimit; i++) {
    const raw = seats[String(i)];
    if (!raw) continue;
    const s = parseSeat(raw);
    if (!s || !s.pid) continue;
    const online = (hbM.get(s.pid) ?? 0) > now() - 30000;
    if (online) onlineSet.add(s.pid);
    const hero = parseHero(heroH[s.pid]);
    seatsOut.push({ seat: i, name: s.name || '', hero: hero ? { name: hero.name, img: hero.img } : null, online, mode: seatMode(s.mode) });
  }
  let viewers = 0;
  for (const [pid] of hbM) if (!seatedPids.has(pid) && hbM.get(pid) > now() - 30000) viewers++;
  return {
    id: g.id, name: g.name || '', desc: g.desc || '', format: g.format || '', language: g.language || '',
    hasPassword: !!g.pw, seatLimit, spectators: g.spectators === '1', competitive: g.competitive === '1', seats: seatsOut, viewers,
    createdAt: Number(g.createdAt) || 0, startedAt: g.startedAt ? Number(g.startedAt) : null,
    _taken: taken, _onlineSet: onlineSet,
  };
}

export async function health(ctx) {
  let ok = false;
  try { await ctx.redis.ping(); ok = true; } catch { ok = false; }
  return { json: { ok: true, redis: ok } };
}

async function cfServers() {
  if (_cfCache && now() - _cfCache.at < 3600000) return _cfCache.servers;
  const res = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(String(process.env.CF_TURN_KEY_ID).trim())}/credentials/generate-ice-servers`,
    { method: 'POST', headers: { Authorization: `Bearer ${String(process.env.CF_TURN_API_TOKEN).trim()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }) },
  );
  if (!res.ok) throw new Error(`cloudflare ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const data = await res.json();
  let arr = data.iceServers;
  if (arr && !Array.isArray(arr)) arr = [arr];
  _cfCache = { at: now(), servers: Array.isArray(arr) ? arr : [] };
  return _cfCache.servers;
}

export async function ice() {
  const iceServers = [{ urls: STUN }];
  if (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_API_TOKEN) {
    try { for (const s of await cfServers()) iceServers.push(s); } catch (err) {
      console.error('[ice] cloudflare TURN failed:', err.message);
      return { json: { iceServers, turn: 'unavailable' } };
    }
  } else if (process.env.TURN_URLS) {
    iceServers.push({ urls: process.env.TURN_URLS.split(',').map(s => s.trim()).filter(Boolean), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  return { json: { iceServers } };
}

export async function lobby(ctx) {
  const ids = await ctx.redis.zrange(K.lobby(), 0, 99, { rev: true });
  if (!ids || !ids.length) return { json: { stats: { tables: 0, playing: 0, online: 0 }, games: [] } };
  const p = ctx.redis.pipeline();
  for (const id of ids) {
    p.hgetall(K.game(id)); p.hgetall(K.seats(id)); p.hgetall(K.hero(id));
    p.zrange(K.hb(id), 0, -1, { withScores: true }); p.hlen(K.specs(id));
  }
  const res = await p.exec();
  const games = [];
  const onlineAll = new Set();
  let playing = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const g = parseH(res[i * 5]);
    if (!g || Object.keys(g).length === 0) { ctx.redis.zrem(K.lobby(), id); continue; }
    if (g.visibility !== 'public') continue;
    const seats = parseH(res[i * 5 + 1]);
    const heroH = parseH(res[i * 5 + 2]);
    const hbM = hbMap(res[i * 5 + 3]);
    const taken = Object.keys(seats).length;
    for (const [pid, ts] of hbM) if (ts > now() - 30000) onlineAll.add(pid);
    for (const s of Object.values(seats)) { const o = parseSeat(s); if (o && hbM.get(o.pid) > now() - 30000) playing++; }
    games.push(buildCard({ ...g, id }, seats, heroH, hbM, res[i * 5 + 4]));
  }
  const q = ctx.query;
  let filtered = games;
  if (q.get('format')) filtered = filtered.filter(g => g.format === q.get('format'));
  if (q.get('language')) filtered = filtered.filter(g => g.language === q.get('language'));
  if (q.get('status') === 'open') filtered = filtered.filter(g => g._taken < g.seatLimit);
  else if (q.get('status') === 'playing') filtered = filtered.filter(g => g._taken >= g.seatLimit);
  const out = filtered.map(({ _taken, _onlineSet, ...c }) => c);
  return { json: { stats: { tables: games.length, playing, online: onlineAll.size }, games: out } };
}

export async function createGame(ctx) {
  const b = ctx.body || {};
  if (!validPid(b.pid)) throw new HttpError(400, 'bad_request', 'Invalid pid');
  const playerName = cleanName(b.playerName, 24);
  if (!playerName) throw new HttpError(400, 'bad_request', 'playerName required');
  if (!FORMATS.includes(b.format)) throw new HttpError(400, 'bad_request', 'Invalid format');
  if (!LANGUAGES.includes(b.language)) throw new HttpError(400, 'bad_request', 'Invalid language');
  const visibility = b.visibility === 'private' ? 'private' : 'public';
  const seatLimit = int(b.seatLimit, 2, 6);
  if (seatLimit == null) throw new HttpError(400, 'bad_request', 'seatLimit must be 2-6');
  const desc = cleanName(b.desc || '', 300);
  const name = cleanName(b.name || `${playerName}'s table`, 40);
  if (typeof b.password === 'string' && b.password.length > 64) throw new HttpError(400, 'bad_request', 'password too long');
  await rateLimit(ctx.redis, 'create', b.pid, 10, 600);

  let id;
  for (let i = 0; i < 3; i++) {
    id = newId(8);
    if (!(await ctx.redis.exists(K.game(id)))) break;
  }
  const pw = b.password ? await hashPassword(b.password) : '';
  const t = now();
  const m = ctx.redis.pipeline(); // fresh id, no contention; multi() is flaky on the REST emulator
  m.hset(K.game(id), { name, desc, format: b.format, language: b.language, visibility, pw, seatLimit: String(seatLimit), spectators: b.spectators === false ? '0' : '1', spectatorChat: b.spectatorChat === false ? '0' : '1', competitive: b.competitive === true ? '1' : '0', hostPid: b.pid, createdAt: String(t), startedAt: '' });
  m.hset(K.seats(id), { '0': JSON.stringify({ pid: b.pid, name: playerName, joinedAt: t, mode: seatMode(b.mode) }) });
  m.hset(K.pseat(id), { [b.pid]: '0' });
  m.hset(K.life(id), { [b.pid]: '20' });
  m.zadd(K.hb(id), { score: t, member: b.pid });
  m.set(K.seq(id), '1');
  m.lpush(K.log(id), JSON.stringify({ seq: 1, t, kind: 'join', by: playerName, text: `${playerName} created the table` }));
  m.zadd(K.lobby(), { score: t, member: id });
  for (const k of [K.game(id), K.seats(id), K.pseat(id), K.life(id), K.hb(id), K.seq(id), K.log(id)]) m.expire(k, TTL);
  await m.exec();
  return { status: 201, json: { id, token: signToken({ gameId: id, pid: b.pid, role: 'player' }), seat: 0 } };
}

export async function info(ctx) {
  const id = ctx.params.id;
  const g = await loadGame(ctx.redis, id);
  const seatsTaken = await ctx.redis.hlen(K.seats(id));
  return { json: { id, name: g.name || '', desc: g.desc || '', format: g.format || '', language: g.language || '', visibility: g.visibility || 'public', hasPassword: !!g.pw, seatLimit: Number(g.seatLimit) || 0, seatsTaken, spectators: g.spectators === '1', spectatorChat: g.spectatorChat === '1', startedAt: g.startedAt ? Number(g.startedAt) : null } };
}

export async function join(ctx) {
  const id = ctx.params.id;
  const b = ctx.body || {};
  if (!validPid(b.pid)) throw new HttpError(400, 'bad_request', 'Invalid pid');
  const name = cleanName(b.name, 24);
  if (!name) throw new HttpError(400, 'bad_request', 'name required');
  const as = b.as === 'spectator' ? 'spectator' : 'player';
  const g = await loadGame(ctx.redis, id);
  await rateLimit(ctx.redis, 'join', `${id}:${b.pid}`, 20, 600);
  if (g.pw) {
    // Failed-password budget per table and per IP (the pid is client-chosen, so it can't be the only key).
    const failKeys = [K.rl('pwfail', id), K.rl('pwfail-ip', clientIp(ctx.req))];
    const counts = await Promise.all(failKeys.map((k) => ctx.redis.get(k)));
    if (Number(counts[0] || 0) >= 30 || Number(counts[1] || 0) >= 60) throw new HttpError(429, 'rate_limited', 'Too many wrong passwords, try again later');
    if (!(await verifyPassword(b.password || '', g.pw))) {
      for (const k of failKeys) { const n = await ctx.redis.incr(k); if (n === 1) await ctx.redis.expire(k, 900); }
      throw new HttpError(403, 'bad_password', 'Bad password');
    }
  }
  // A pid already at this table may only be reused with proof: a token this server issued for it.
  const known = (await ctx.redis.hget(K.pseat(id), b.pid)) != null || Number(await ctx.redis.hexists(K.specs(id), b.pid)) === 1;
  if (known) {
    const c = verifyTokenSig(b.token);
    if (!c || c.gameId !== id || c.pid !== b.pid) throw new HttpError(403, 'pid_taken', 'This player is already at the table in another browser');
  }

  if (as === 'spectator') {
    if (g.spectators !== '1') throw new HttpError(403, 'forbidden', 'Spectating disabled');
    const t = now();
    await ctx.redis.hset(K.specs(id), { [b.pid]: JSON.stringify({ name, joinedAt: t }) });
    await ctx.redis.expire(K.specs(id), TTL);
    await ctx.redis.zadd(K.hb(id), { score: t, member: b.pid });
    await pushLog(ctx.redis, id, { t, kind: 'join', by: name, text: `${name} is watching` });
    return { json: { token: signToken({ gameId: id, pid: b.pid, role: 'spectator' }), role: 'spectator', seat: null } };
  }

  const existing = await ctx.redis.hget(K.pseat(id), b.pid);
  if (existing != null) {
    const t = now();
    await ctx.redis.hset(K.seats(id), { [String(existing)]: JSON.stringify({ pid: b.pid, name, mode: seatMode(b.mode), joinedAt: t }) });
    await ctx.redis.zadd(K.hb(id), { score: t, member: b.pid });
    return { json: { token: signToken({ gameId: id, pid: b.pid, role: 'player' }), role: 'player', seat: Number(existing) } };
  }

  const seatLimit = Number(g.seatLimit) || 0;
  let claimed = -1;
  for (let s = 0; s < seatLimit; s++) {
    if ((await ctx.redis.hsetnx(K.seats(id), String(s), JSON.stringify({ pid: b.pid, name, mode: seatMode(b.mode), joinedAt: now() }))) === 1) { claimed = s; break; }
  }
  if (claimed === -1) {
    const seatsH = parseH(await ctx.redis.hgetall(K.seats(id)));
    const hbM = hbMap(await ctx.redis.zrange(K.hb(id), 0, -1, { withScores: true }));
    for (const [s, raw] of Object.entries(seatsH)) {
      const o = parseSeat(raw);
      if (!o || !o.pid) continue;
      // joinedAt guards seats claimed by a concurrent joiner whose heartbeat isn't written yet
      if (Math.max(hbM.get(o.pid) ?? 0, Number(o.joinedAt) || 0) < now() - 180000) {
        await ctx.redis.hdel(K.seats(id), s);
        await ctx.redis.hdel(K.pseat(id), o.pid);
        await ctx.redis.hdel(K.life(id), o.pid);
        await ctx.redis.hdel(K.hero(id), o.pid);
        if ((await ctx.redis.hsetnx(K.seats(id), s, JSON.stringify({ pid: b.pid, name, mode: seatMode(b.mode), joinedAt: now() }))) === 1) { claimed = Number(s); break; }
      }
    }
  }
  if (claimed === -1) throw new HttpError(409, 'full', 'Table is full');

  const t = now();
  await ctx.redis.hset(K.pseat(id), { [b.pid]: String(claimed) });
  await ctx.redis.hset(K.life(id), { [b.pid]: '20' });
  await ctx.redis.zadd(K.hb(id), { score: t, member: b.pid });
  await ctx.redis.hdel(K.specs(id), b.pid);
  await pushLog(ctx.redis, id, { t, kind: 'join', by: name, text: `${name} joined seat ${claimed + 1}` });
  const taken = await ctx.redis.hlen(K.seats(id));
  if (taken >= seatLimit && !g.startedAt) await ctx.redis.hset(K.game(id), { startedAt: String(t) });
  return { json: { token: signToken({ gameId: id, pid: b.pid, role: 'player' }), role: 'player', seat: claimed } };
}

/**
 * Delete a table. Anyone may delete a table nobody is in (no heartbeat for 60 s); someone holding a token for this table may delete it any time.
 */
export async function deleteGame(ctx) {
  const id = ctx.params.id;
  await rateLimit(ctx.redis, 'del', clientIp(ctx.req), 30, 600);
  if (!(await ctx.redis.exists(K.game(id)))) {
    await ctx.redis.zrem(K.lobby(), id);
    return { json: { ok: true } };
  }
  let claims = null;
  try { claims = verifyToken(bearer(ctx.req)); } catch { claims = null; }
  const mine = !!(claims && claims.gameId === id);
  const hbM = hbMap(await ctx.redis.zrange(K.hb(id), 0, -1, { withScores: true }));
  const cutoff = now() - 60000;
  const busy = [...hbM].some(([pid, ts]) => ts > cutoff && (!mine || pid !== claims.pid));
  if (busy && !mine) throw new HttpError(409, 'in_use', 'Someone is still at this table');
  const keys = [K.game(id), K.seats(id), K.pseat(id), K.life(id), K.hero(id), K.specs(id), K.hb(id), K.seq(id), K.log(id), `pit:g:${id}:pitch`, `pit:g:${id}:turn`, `pit:g:${id}:scode`, `pit:g:${id}:scodep`];
  for (const [pid] of hbM) keys.push(K.mb(id, pid));
  for (const k of keys) await ctx.redis.del(k);
  await ctx.redis.zrem(K.lobby(), id);
  return { json: { ok: true } };
}
