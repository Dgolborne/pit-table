import { noteApi } from './telemetry.js';
// public/js/api.js
/**
 * Shared client module for Pit Table.
 */

/** Error thrown when an API request fails. */
export class ApiError extends Error {
  /**
   * @param {number} status HTTP status code (0 for network errors).
   * @param {string} code Machine-readable error code.
   * @param {string} message Human-readable error message.
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// --- localStorage with in-memory fallback (private mode safe) ---
const memStore = new Map();
function lsGet(key) {
  try { return localStorage.getItem(key); } catch { return memStore.get(key) ?? null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, val); } catch { memStore.set(key, val); }
}
function lsDel(key) {
  try { localStorage.removeItem(key); } catch { memStore.delete(key); }
}

// --- Identity ---
let _me = null;
/**
 * Returns the local player identity {pid, name}.
 * @returns {{pid: string, name: string}}
 */
export function me() {
  if (_me) return _me;
  let pid = lsGet('pit:pid');
  if (!pid) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    pid = 'p' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    lsSet('pit:pid', pid);
  }
  const name = lsGet('pit:name') || demoName();
  _me = { pid, name };
  return _me;
}

/** Demo site only: give a first-time visitor a realistic name so the lobby looks lived-in. */
function demoName() {
  if (!location.hostname.startsWith('pit-table-demo')) return '';
  const names = ['Jordan Reyes', 'Avery Chen', 'Sam Okafor', 'Riley Novak', 'Maya Patel', 'Noah Kim'];
  const n = names[Math.floor(Math.random() * names.length)];
  lsSet('pit:name', n);
  return n;
}

/**
 * Sets the local player display name.
 * @param {string} n
 */
export function setName(n) {
  lsSet('pit:name', n);
  if (_me) _me.name = n;
}

// --- Tokens ---
/**
 * Gets the stored token for a game.
 * @param {string} gameId
 * @returns {string|null}
 */
export function getToken(gameId) {
  return lsGet('pit:tok:' + gameId);
}

/**
 * Stores a token for a game.
 * @param {string} gameId
 * @param {string} token
 */
export function setToken(gameId, token) {
  lsSet('pit:tok:' + gameId, token);
}

/**
 * Clears the stored token for a game.
 * @param {string} gameId
 */
export function clearToken(gameId) {
  lsDel('pit:tok:' + gameId);
}

// --- HTTP ---
/**
 * Performs an API request and returns parsed JSON.
 * @param {string} method HTTP method.
 * @param {string} path URL path.
 * @param {*} [body] Optional JSON body.
 * @param {string} [token] Optional Bearer token.
 * @returns {Promise<any>} Parsed JSON response.
 */
export async function api(method, path, body, token) {
  const t0 = performance.now();
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = 'Bearer ' + token;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    noteApi(method, path, performance.now() - t0, 0);
    throw new ApiError(0, 'network', err.message);
  }
  noteApi(method, path, performance.now() - t0, res.status);

  let json = null;
  try {
    const text = await res.text();
    if (text) json = JSON.parse(text);
  } catch {}

  if (!res.ok) {
    throw new ApiError(res.status, json?.error || 'http_error', json?.message || res.statusText);
  }
  return json;
}

// --- Constants ---
/** Available game formats. */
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

/** Available languages. */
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

// --- Card data ---
let _cardsPromise = null;
/**
 * Loads the card database (memoized).
 * @returns {Promise<Array>} Array of card objects.
 */
export function loadCards() {
  if (!_cardsPromise) {
    _cardsPromise = fetch('/data/cards.json').then(r => r.json());
  }
  return _cardsPromise;
}

/**
 * Normalizes a string for comparison: lowercase, strip diacritics, collapse spaces.
 * @param {string} s
 * @returns {string}
 */
export function normalize(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Lazy normalized name cache
const _normCache = new WeakMap();
function getNormName(card) {
  let n = _normCache.get(card);
  if (n === undefined) {
    n = normalize(card.name);
    _normCache.set(card, n);
  }
  return n;
}

/**
 * Searches cards by query with ranked scoring.
 * @param {Array} cards Card array.
 * @param {string} q Query string.
 * @param {{heroOnly?: boolean, limit?: number}} [opts] Options.
 * @returns {Array} Ranked matching cards.
 */
export function searchCards(cards, q, { heroOnly = false, limit = 20 } = {}) {
  const nq = normalize(q);
  if (!nq) return [];

  const results = [];
  for (const c of cards) {
    if (heroOnly && !c.hero) continue;
    const nn = getNormName(c);
    let score;
    if (nn === nq) score = 0;
    else if (nn.startsWith(nq)) score = 1;
    else {
      const words = nn.split(' ');
      let wordMatch = false;
      for (const w of words) {
        if (w.startsWith(nq)) { wordMatch = true; break; }
      }
      if (wordMatch) score = 2;
      else if (nn.includes(nq)) score = 3;
      else continue;
    }
    results.push({ c, score });
  }

  results.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const la = a.c.name.length, lb = b.c.name.length;
    if (la !== lb) return la - lb;
    if (a.c.name < b.c.name) return -1;
    if (a.c.name > b.c.name) return 1;
    const pa = a.c.pitch || '', pb = b.c.pitch || '';
    if (pa < pb) return -1;
    if (pa > pb) return 1;
    return 0;
  });

  return results.slice(0, limit).map(r => r.c);
}

/**
 * Escapes HTML special characters.
 * @param {string} s
 * @returns {string}
 */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formats elapsed time since a timestamp.
 * @param {number} ms Timestamp in milliseconds.
 * @returns {string} e.g. "12m 3s"
 */
export function timeAgo(ms) {
  const elapsed = Math.max(0, Date.now() - ms);
  const totalSec = Math.floor(elapsed / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h >= 1) return `${h}h ${m}m`;
  if (m >= 1) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * Returns the CSS class for a pitch value.
 * @param {number} p Pitch value (1, 2, 3).
 * @returns {string} 'pitch-red' | 'pitch-yellow' | 'pitch-blue' | ''
 */
export function pitchClass(p) {
  if (p === 1) return 'pitch-red';
  if (p === 2) return 'pitch-yellow';
  if (p === 3) return 'pitch-blue';
  return '';
}

/**
 * Returns the image URL for a card.
 * @param {string} id Card image ID.
 * @returns {string}
 */
export function cardImg(id) {
  return `https://content.fabrary.net/cards/${id}.webp`;
}
