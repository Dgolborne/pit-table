import { HttpError, requireAuth, rateLimit, clientIp, newId, now } from './common.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 80;
const TEXT_MAX = 280;
const NOTES_PER_CARD = 50;
const MAX_CARD_KEYS = 6000;
const KEYS_SET = 'pit:notes:keys';

/** Build Redis list key for a card slug. */
function key(slug) { return 'pit:notes:c:' + slug; }

/** Validate and extract card slug from query string. */
function cardSlug(ctx) {
  const slug = ctx.query.get('card');
  if (typeof slug !== 'string' || slug.length > SLUG_MAX || !SLUG_RE.test(slug)) {
    throw new HttpError(400, 'bad_request', 'invalid card');
  }
  return slug;
}

/** Parse raw Redis list elements into note objects. */
function parseNotes(raw) {
  const out = [];
  for (const el of raw) {
    try {
      const obj = typeof el === 'string' ? JSON.parse(el) : el;
      if (obj && typeof obj.id === 'string') out.push(obj);
    } catch {}
  }
  return out;
}

/** Resolve display name for a player or spectator in a game. */
async function memberName(redis, id, claims) {
  if (claims.role === 'player') {
    const raw = await redis.hgetall(`pit:g:${id}:seats`);
    if (!raw) return '';
    let entries;
    if (Array.isArray(raw)) {
      entries = {};
      for (let i = 0; i < raw.length; i += 2) entries[raw[i]] = raw[i + 1];
    } else {
      entries = raw;
    }
    for (const val of Object.values(entries)) {
      try {
        const obj = typeof val === 'string' ? JSON.parse(val) : val;
        if (obj && obj.pid === claims.pid) return obj.name || '';
      } catch {}
    }
    return '';
  }
  const raw = await redis.hget(`pit:g:${id}:specs`, claims.pid);
  if (!raw) return '';
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (obj && obj.name) || '';
  } catch { return ''; }
}

/** Check if notes feature is disabled via environment variable. */
function disabled() { return process.env.NOTES_DISABLED === '1'; }

/** GET /api/games/:id/notes?card=slug — list notes for a card. */
export async function list(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  const slug = cardSlug(ctx);
  if (disabled()) return { json: { notes: [], disabled: true } };
  const raw = await ctx.redis.lrange(key(slug), 0, NOTES_PER_CARD - 1);
  const parsed = parseNotes(raw);
  return {
    json: {
      notes: parsed.map(n => ({ id: n.id, by: n.by, text: n.text, at: n.at, mine: n.pid === claims.pid })),
    },
  };
}

/** POST /api/games/:id/notes?card=slug — add a note to a card. */
export async function add(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  if (disabled()) throw new HttpError(403, 'disabled', 'Notes are switched off');
  const slug = cardSlug(ctx);

  let text = ctx.body?.text;
  if (typeof text !== 'string') throw new HttpError(400, 'bad_request', 'invalid text');
  text = text.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (text.length < 1 || text.length > TEXT_MAX) throw new HttpError(400, 'bad_request', 'invalid text');

  const by = await memberName(ctx.redis, ctx.params.id, claims);
  if (!by) throw new HttpError(403, 'forbidden', 'Not at this table');

  await rateLimit(ctx.redis, 'note', claims.pid, 20, 3600);
  await rateLimit(ctx.redis, 'note-ip', clientIp(ctx.req), 40, 3600);

  if (!(await ctx.redis.sismember(KEYS_SET, slug))) {
    if ((await ctx.redis.scard(KEYS_SET)) >= MAX_CARD_KEYS) throw new HttpError(400, 'bad_request', 'too many cards');
    await ctx.redis.sadd(KEYS_SET, slug);
  }

  const note = { id: newId(10), pid: claims.pid, by, text, at: now() };
  await ctx.redis.lpush(key(slug), JSON.stringify(note));
  await ctx.redis.ltrim(key(slug), 0, NOTES_PER_CARD - 1);

  return { json: { ok: true, note: { id: note.id, by: note.by, text: note.text, at: note.at, mine: true } } };
}

/** DELETE /api/games/:id/notes?card=slug — remove own note from a card. */
export async function remove(ctx) {
  const claims = requireAuth(ctx.req, ctx.params.id);
  if (disabled()) throw new HttpError(403, 'disabled', 'Notes are switched off');
  const slug = cardSlug(ctx);

  const noteId = ctx.body?.noteId;
  if (typeof noteId !== 'string' || !/^[A-Za-z0-9_-]{6,20}$/.test(noteId)) {
    throw new HttpError(400, 'bad_request', 'invalid noteId');
  }

  const raw = await ctx.redis.lrange(key(slug), 0, NOTES_PER_CARD - 1);
  let found = null;
  let rawElement = null;
  for (const el of raw) {
    try {
      const obj = typeof el === 'string' ? JSON.parse(el) : el;
      if (obj && obj.id === noteId) {
        found = obj;
        rawElement = typeof el === 'string' ? el : JSON.stringify(obj);
        break;
      }
    } catch {}
  }

  if (!found) throw new HttpError(404, 'not_found', 'Note not found');
  if (found.pid !== claims.pid) throw new HttpError(403, 'forbidden', 'Not your note');

  await ctx.redis.lrem(key(slug), 1, rawElement);
  return { json: { ok: true } };
}
