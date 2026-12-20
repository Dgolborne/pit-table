import { Redis } from '@upstash/redis';
import { createTursoRedis } from './tursoRedis.js';
import crypto from 'node:crypto';

/** @type {string[]} */
export const FORMATS = [
  'Ultimate Pit Fight',
  'Blitz',
  'Classic Constructed',
  'Living Legend',
  'Silver Age',
  'Draft',
  'Sealed',
  'Open',
];

/** @type {string[]} */
export const LANGUAGES = [
  'English',
  'Spanish',
  'Portuguese',
  'French',
  'German',
  'Italian',
  'Japanese',
  'Other',
];

/** TTL in seconds (24h). */
export const TTL = 86400;

/** Key builders with `pit:` prefix. */
export const K = {
  lobby: () => 'pit:lobby',
  game: (id) => `pit:g:${id}`,
  seats: (id) => `pit:g:${id}:seats`,
  pseat: (id) => `pit:g:${id}:pseat`,
  life: (id) => `pit:g:${id}:life`,
  hero: (id) => `pit:g:${id}:hero`,
  specs: (id) => `pit:g:${id}:specs`,
  hb: (id) => `pit:g:${id}:hb`,
  seq: (id) => `pit:g:${id}:seq`,
  log: (id) => `pit:g:${id}:log`,
  mb: (id, pid) => `pit:g:${id}:mb:${pid}`,
  rl: (kind, who) => `pit:rl:${kind}:${who}`,
};

/** HTTP error with status and machine-readable code. */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

let _redis = null;

/** Lazily create and cache an Upstash Redis client. */
export function getRedis() {
  if (_redis) return _redis;
  // Turso (libSQL) when configured: the demo copy now, production later (HL-0100). Same Redis-style API.
  if (process.env.TURSO_DATABASE_URL) return (_redis = createTursoRedis({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN }));
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Missing Redis credentials');
  _redis = new Redis({ url, token, automaticDeserialization: false });
  return _redis;
}

/** Generate a random id of given length from [a-z0-9]. */
export function newId(len = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[crypto.randomInt(chars.length)];
  }
  return out;
}

/** Validate a player id: 16-64 chars of [A-Za-z0-9_-]. */
export function validPid(pid) {
  return typeof pid === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(pid);
}

/** Clean a display name: trim, collapse whitespace, strip control chars, slice to max. */
export function cleanName(s, max) {
  if (typeof s !== 'string') return '';
  let out = s.replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
  return out.slice(0, max);
}

/** Hash a password with scrypt. Returns `salt:hashhex`. */
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await new Promise((resolve, reject) =>
    crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) =>
      err ? reject(err) : resolve(key.toString('hex')),
    ),
  );
  return `${salt}:${hash}`;
}

/** Verify a password against a stored `salt:hashhex` string. */
export async function verifyPassword(pw, stored) {
  if (!stored) return true;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  try {
    const hash = await new Promise((resolve, reject) =>
      crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) =>
        err ? reject(err) : resolve(key),
      ),
    );
    const expected = Buffer.from(hashHex, 'hex');
    if (hash.length !== expected.length) return false;
    return crypto.timingSafeEqual(hash, expected);
  } catch {
    return false;
  }
}

/** Sign a token: `b64url(payload).b64url(hmac)`. */
export function signToken({ gameId, pid, role }, secret = process.env.PIT_SECRET, ttlSec = 86400) {
  if (!secret) throw new Error('Missing PIT_SECRET');
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${gameId}.${pid}.${role}.${exp}`;
  const hmac = crypto.createHmac('sha256', secret).update(payload).digest();
  return Buffer.from(payload, 'utf8').toString('base64url') + '.' + hmac.toString('base64url');
}

/** Verify a token. Returns claims or null. */
export function verifyToken(token, secret = process.env.PIT_SECRET) {
  if (!secret) throw new Error('Missing PIT_SECRET');
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const payloadB64 = token.slice(0, dot);
  const hmacB64 = token.slice(dot + 1);
  let payload;
  try {
    payload = Buffer.from(payloadB64, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expectedHmac = crypto.createHmac('sha256', secret).update(payload).digest();
  let actualHmac;
  try {
    actualHmac = Buffer.from(hmacB64, 'base64url');
  } catch {
    return null;
  }
  if (actualHmac.length !== expectedHmac.length) return null;
  if (!crypto.timingSafeEqual(actualHmac, expectedHmac)) return null;
  const parts = payload.split('.');
  if (parts.length !== 4) return null;
  const [gameId, pid, role, expStr] = parts;
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
  if (role !== 'player' && role !== 'spectator') return null;
  return { gameId, pid, role, exp };
}

/** Like verifyToken but accepts an expired token up to graceSec old (proof that a client owned this pid). */
export function verifyTokenSig(token, graceSec = 7 * 86400, secret = process.env.PIT_SECRET) {
  if (!secret || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  let payload, actual;
  try { payload = Buffer.from(token.slice(0, dot), 'base64url').toString('utf8'); actual = Buffer.from(token.slice(dot + 1), 'base64url'); } catch { return null; }
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  const [gameId, pid, role, expStr] = payload.split('.');
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp + graceSec <= Math.floor(Date.now() / 1000)) return null;
  return { gameId, pid, role, exp };
}

/** Best-effort client IP (Vercel sets x-real-ip / x-forwarded-for). */
export function clientIp(req) {
  const h = req?.headers || {};
  const v = h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0];
  return String(v || 'unknown').trim().slice(0, 64);
}

/** Extract Bearer token from request headers. */
export function bearer(req) {
  const auth = req.headers?.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

/** Verify auth and check gameId matches. Returns claims or throws HttpError. */
export function requireAuth(req, gameId) {
  const token = bearer(req);
  const claims = verifyToken(token);
  if (!claims || claims.gameId !== gameId) throw new HttpError(401, 'unauthorized', 'Unauthorized');
  return claims;
}

/** Rate limit: INCR key, EXPIRE on first hit, throw 429 if over max. */
export async function rateLimit(redis, kind, who, max, windowSec) {
  const key = K.rl(kind, who);
  const result = await redis.incr(key);
  if (result === 1) await redis.expire(key, windowSec);
  if (result > max) throw new HttpError(429, 'rate_limited', 'Too many requests');
}

/** Parse an integer within [min, max]. Returns null if invalid. */
export function int(v, min, max) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN);
  if (!Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

/** Current time in ms. */
export function now() {
  return Date.now();
}
