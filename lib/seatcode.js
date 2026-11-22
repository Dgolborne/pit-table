import crypto from 'node:crypto';
import { removeSeat } from './game.js';
import { K, HttpError, requireAuth, rateLimit, validPid, cleanName, signToken, verifyTokenSig, clientIp, TTL, now } from './common.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Redis key for the code hash -> pid mapping.
 * @param {string} id Game id.
 * @returns {string}
 */
function codeKey(id) {
  return `pit:g:${id}:scode`;
}

/**
 * Redis key for the pid -> code hash mapping.
 * @param {string} id Game id.
 * @returns {string}
 */
function pidKey(id) {
  return `pit:g:${id}:scodep`;
}

/**
 * Compute HMAC-SHA256 hex digest of a seat code.
 * @param {string} code The 6-character seat code.
 * @returns {string} Hex-encoded HMAC.
 */
function hmacCode(code) {
  return crypto.createHmac('sha256', process.env.PIT_SECRET || 'dev').update(code).digest('hex');
}

/**
 * Normalize a user-supplied string into a valid seat code, or null.
 * @param {*} s Input value.
 * @returns {string|null} Normalized 6-char code or null.
 */
export function normCode(s) {
  if (typeof s !== 'string') return null;
  let out = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (out.length !== 6) return null;
  for (const ch of out) {
    if (!ALPHABET.includes(ch)) return null;
  }
  return out;
}

/**
 * Generate a new random 6-character seat code.
 * @returns {string}
 */
export function newCode() {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return out;
}

/**
 * Generate a new seat code for the authenticated player.
 * @param {{ params: {id: string}, req: object, redis: object }} ctx
 * @returns {Promise<{json: {code: string}}>}
 */
export async function seatCode(ctx) {
  const id = ctx.params.id;
  const claims = requireAuth(ctx.req, id);
  if (claims.role !== 'player') throw new HttpError(403, 'forbidden', 'Players only');
  if ((await ctx.redis.hget(K.pseat(id), claims.pid)) == null) {
    throw new HttpError(403, 'forbidden', 'Not seated');
  }
  await rateLimit(ctx.redis, 'scode', `${id}:${claims.pid}`, 20, 600);
  const code = newCode();
  const h = hmacCode(code);
  const old = await ctx.redis.hget(pidKey(id), claims.pid);
  if (old) await ctx.redis.hdel(codeKey(id), old);
  await ctx.redis.hset(codeKey(id), { [h]: claims.pid });
  await ctx.redis.hset(pidKey(id), { [claims.pid]: h });
  await ctx.redis.expire(codeKey(id), TTL);
  await ctx.redis.expire(pidKey(id), TTL);
  return { json: { code } };
}

/**
 * Claim a seat using a seat code.
 * @param {{ params: {id: string}, req: object, body: object, redis: object }} ctx
 * @returns {Promise<{json: object}>}
 */
export async function claimSeat(ctx) {
  const id = ctx.params.id;
  const b = ctx.body || {};
  if (!validPid(b.pid)) throw new HttpError(400, 'bad_request', 'Invalid pid');
  if (!(await ctx.redis.exists(K.game(id)))) throw new HttpError(404, 'not_found', 'Table not found');

  const failKeys = [K.rl('scfail', id), K.rl('scfail-ip', clientIp(ctx.req))];
  const counts = await Promise.all(failKeys.map((k) => ctx.redis.get(k)));
  if (Number(counts[0] || 0) >= 20 || Number(counts[1] || 0) >= 40) {
    throw new HttpError(429, 'rate_limited', 'Too many wrong seat codes, try again later');
  }

  const fail = async () => {
    for (const k of failKeys) {
      const n = await ctx.redis.incr(k);
      if (n === 1) await ctx.redis.expire(k, 900);
    }
    throw new HttpError(403, 'bad_code', 'Wrong seat code');
  };

  const code = normCode(b.code);
  if (!code) await fail();

  const seatPid = await ctx.redis.hget(codeKey(id), hmacCode(code));
  if (!seatPid) await fail();

  if ((await ctx.redis.hget(K.pseat(id), seatPid)) == null) await fail();

  const seatToken = signToken({ gameId: id, pid: seatPid, role: 'player' });

  if (b.pid === seatPid) {
    return { json: { token: seatToken, seatPid, seatToken } };
  }

  if ((await ctx.redis.hget(K.pseat(id), b.pid)) != null) {
    const c = verifyTokenSig(b.token);
    if (!c || c.gameId !== id || c.pid !== b.pid) throw new HttpError(403, 'pid_taken', 'This browser id is already at the table');
    await removeSeat(ctx.redis, id, b.pid); // this browser now controls the other seat: no duplicate player
  }

  // A browser id already watching may only be reused with proof that it is ours.
  if (Number(await ctx.redis.hexists(K.specs(id), b.pid)) === 1) {
    const c = verifyTokenSig(b.token);
    if (!c || c.gameId !== id || c.pid !== b.pid) {
      throw new HttpError(403, 'pid_taken', 'This browser id is already at the table');
    }
  }
  {
    const name = cleanName(b.name || 'Second screen', 24) || 'Second screen';
    const t = now();
    await ctx.redis.hset(K.specs(id), { [b.pid]: JSON.stringify({ name, joinedAt: t, companion: seatPid }) });
    await ctx.redis.expire(K.specs(id), TTL);
    await ctx.redis.zadd(K.hb(id), { score: t, member: b.pid });
    return { json: { token: signToken({ gameId: id, pid: b.pid, role: 'spectator' }), seatPid, seatToken } };
  }
}
