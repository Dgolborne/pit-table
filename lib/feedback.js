import { HttpError, requireAuth, rateLimit } from './common.js';

const RID_RE = /^[a-z0-9]{12}$/;
const FRAME_PREFIX = 'data:image/jpeg;base64,';
const FRAME_B64_RE = /^[A-Za-z0-9+/]+=*$/;
const FRAME_MAX_LEN = 950_000; // Upstash request limit is 1 MB
const META_MAX_JSON = 20000;
const TTL = 60 * 24 * 3600;

/**
 * Handle POST /api/games/:id/feedback.
 * @param {{ req: import('http').IncomingMessage, body: any, params: { id: string }, query: Record<string, string>, redis: import('@upstash/redis').Redis }} ctx
 * @returns {Promise<{ json: { ok: true, rid: string } }>}
 */
export async function submit(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  await rateLimit(ctx.redis, 'fb', claims.pid, 60, 3600);

  const body = ctx.body || {};
  const { rid, kind, who, frame } = body;

  if (typeof rid !== 'string' || !RID_RE.test(rid)) {
    throw new HttpError(400, 'bad_request', 'invalid rid');
  }
  if (kind !== 'report' && kind !== 'frame') {
    throw new HttpError(400, 'bad_request', 'invalid kind');
  }
  if (who !== 'viewer' && who !== 'owner') {
    throw new HttpError(400, 'bad_request', 'invalid who');
  }

  let hasFrame = false;
  if (frame !== undefined) {
    if (typeof frame !== 'string' || !frame.startsWith(FRAME_PREFIX)) {
      throw new HttpError(400, 'bad_request', 'invalid frame');
    }
    const b64 = frame.slice(FRAME_PREFIX.length);
    if (!FRAME_B64_RE.test(b64) || b64.length > FRAME_MAX_LEN) {
      throw new HttpError(400, 'bad_request', 'invalid frame');
    }
    hasFrame = true;
  }

  if (kind === 'report') {
    const { verdict, meta } = body;
    if (verdict !== 'up' && verdict !== 'down') {
      throw new HttpError(400, 'bad_request', 'invalid verdict');
    }
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
      throw new HttpError(400, 'bad_request', 'invalid meta');
    }
    const metaJson = JSON.stringify(meta);
    if (metaJson.length > META_MAX_JSON) {
      throw new HttpError(400, 'bad_request', 'meta too large');
    }

    const record = { ...meta, rid, verdict, gameId: ctx.params.id, reporterPid: claims.pid, reporterRole: claims.role, at: Date.now() };
    await ctx.redis.set('pit:fb:meta:' + rid, JSON.stringify(record), { ex: TTL });
    await ctx.redis.lpush('pit:fb:list', rid);
    await ctx.redis.ltrim('pit:fb:list', 0, 499);
  } else if (kind === 'frame') {
    if (!hasFrame) {
      throw new HttpError(400, 'bad_request', 'frame required');
    }
  }

  if (hasFrame) {
    await ctx.redis.set('pit:fb:img:' + rid + ':' + who, frame.slice(FRAME_PREFIX.length), { ex: TTL, nx: true }); // first write wins: no overwriting someone else's report
  }

  return { json: { ok: true, rid } };
}
