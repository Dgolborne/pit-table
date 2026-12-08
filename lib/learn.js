import { HttpError, requireAuth, rateLimit, clientIp, now } from './common.js';

const DIM = 768; // index dimension (art and full vectors)
const B64_LEN = 1024; // base64 length of DIM bytes
const B64_RE = /^[A-Za-z0-9+/]{1024}$/;
const CARD_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CARD_MAX = 80;
const VER_RE = /^[a-z0-9._-]{1,40}$/;
const MAX_ROWS = 2000;
const MAX_RETURN = 1200; // ~2.1 KB per row: stays well under the 4.5 MB response limit
const PER_CARD_RETURN = 6;
const MAX_VERSIONS = 4;
const VERSIONS_SET = 'pit:learn:versions';
const KINDS = ['up', 'fix'];

/** Build Redis list key for a version string. */
function key(v) { return 'pit:learn:v:' + v; }

/** Check if learning feature is disabled via environment variable. */
function disabled() { return process.env.LEARN_DISABLED === '1'; }

/** Validate a version string against VER_RE or throw 400. */
function version(value) {
  if (typeof value !== 'string' || !VER_RE.test(value)) {
    throw new HttpError(400, 'bad_request', 'invalid version');
  }
  return value;
}

/** Parse raw Redis list elements into objects, skipping invalid JSON. */
function parseRows(raw) {
  const out = [];
  for (const el of raw) {
    try {
      const obj = typeof el === 'string' ? JSON.parse(el) : el;
      if (obj && typeof obj.c === 'string') out.push(obj);
    } catch {}
  }
  return out;
}

/** POST /api/games/:id/learn — add a learned example for card recognition. */
export async function add(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  if (disabled()) throw new HttpError(403, 'disabled', 'Learning is switched off');

  const v = version(ctx.body?.v);

  const card = ctx.body?.card;
  if (typeof card !== 'string' || card.length > CARD_MAX || !CARD_RE.test(card)) {
    throw new HttpError(400, 'bad_request', 'invalid card');
  }

  const art = ctx.body?.art;
  if (typeof art !== 'string' || !B64_RE.test(art)) {
    throw new HttpError(400, 'bad_request', 'invalid embedding');
  }

  const full = ctx.body?.full;
  if (typeof full !== 'string' || !B64_RE.test(full)) {
    throw new HttpError(400, 'bad_request', 'invalid embedding');
  }

  const kind = ctx.body?.kind;
  if (!KINDS.includes(kind)) {
    throw new HttpError(400, 'bad_request', 'invalid kind');
  }

  const id = ctx.params.id;
  if (claims.role === 'player') {
    const seat = await ctx.redis.hget('pit:g:' + id + ':pseat', claims.pid);
    if (seat == null) throw new HttpError(403, 'forbidden', 'Not at this table');
  } else {
    const spec = await ctx.redis.hget('pit:g:' + id + ':specs', claims.pid);
    if (spec == null) throw new HttpError(403, 'forbidden', 'Not at this table');
  }

  await rateLimit(ctx.redis, 'learn', claims.pid, 60, 3600);
  await rateLimit(ctx.redis, 'learn-ip', clientIp(ctx.req), 120, 3600);

  if (!(await ctx.redis.sismember(VERSIONS_SET, v))) {
    if ((await ctx.redis.scard(VERSIONS_SET)) >= MAX_VERSIONS) {
      throw new HttpError(400, 'bad_request', 'unknown version');
    }
    await ctx.redis.sadd(VERSIONS_SET, v);
  }

  const row = { c: card, a: art, f: full, k: kind, p: claims.pid, t: now() };
  await ctx.redis.lpush(key(v), JSON.stringify(row));
  await ctx.redis.ltrim(key(v), 0, MAX_ROWS - 1);

  return { json: { ok: true } };
}

/** GET /api/games/:id/learn?v=ver — list learned examples for a version. */
export async function list(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  const v = version(ctx.query.get('v'));
  if (disabled()) return { json: { items: [], disabled: true } };

  const raw = await ctx.redis.lrange(key(v), 0, MAX_ROWS - 1);
  const rows = parseRows(raw);

  const cardCount = new Map();
  const kept = [];
  for (const r of rows) {
    if (kept.length >= MAX_RETURN) break;
    const cnt = cardCount.get(r.c) || 0;
    if (cnt < PER_CARD_RETURN) {
      cardCount.set(r.c, cnt + 1);
      kept.push(r);
    }
  }

  return { json: { v, items: kept.map(r => ({ c: r.c, a: r.a, f: r.f })) } };
}
