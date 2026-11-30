import { HttpError, requireAuth, rateLimit, now } from './common.js';

const TEL_KEY = (id) => `pit:g:${id}:tel`;
const MAX_REPORT_CHARS = 16000;
const KEEP_REPORTS = 3000;
const TEL_TTL_SEC = 3 * 86400;
const RATE_MAX = 6;
const RATE_WINDOW_SEC = 60;

/**
 * Handle POST /api/games/:id/telemetry.
 * @param {{ req: import('http').IncomingMessage, body: any, params: { id: string }, query: Record<string, string>, redis: import('@upstash/redis').Redis }} ctx
 * @returns {Promise<{ json: { ok: true } }>}
 */
export async function submit(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);

  if (typeof ctx.body !== 'object' || ctx.body === null || Array.isArray(ctx.body)) {
    throw new HttpError(400, 'bad_request', 'body must be a plain object');
  }

  try {
    await rateLimit(ctx.redis, 'tel', claims.pid, RATE_MAX, RATE_WINDOW_SEC);
  } catch (err) {
    if (err instanceof HttpError && err.status === 429) {
      return { status: 429, json: { error: 'rate_limited' } };
    }
    throw err;
  }

  const entry = JSON.stringify({ t: now(), pid: claims.pid, role: claims.role, r: ctx.body });
  if (entry.length > MAX_REPORT_CHARS) {
    throw new HttpError(413, 'too_large', 'report too large');
  }

  const key = TEL_KEY(ctx.params.id);
  await ctx.redis.pipeline()
    .rpush(key, entry)
    .ltrim(key, -KEEP_REPORTS, -1)
    .expire(key, TEL_TTL_SEC)
    .exec();

  return { json: { ok: true } };
}
