// public/js/digital/board.js
/** @typedef {import('./board').BoardState} BoardState */

const ZONES = ['hand', 'deck', 'graveyard', 'banished', 'pitch', 'arsenal', 'weapons', 'equipment', 'arena', 'chain'];
const HIDDEN = new Set(['hand', 'deck']);
const SLOTS = ['head', 'chest', 'arms', 'legs', 'weaponL', 'weaponR'];
const MATS = ['teal', 'green', 'blue', 'purple', 'red', 'black'];

function clamp01(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0.5;
  return Math.max(0, Math.min(1, n));
}

function removeUid(state, uid) {
  for (const z of ZONES) {
    if (z === 'arena') continue;
    const arr = state.zones[z];
    const i = arr.indexOf(uid);
    if (i !== -1) arr.splice(i, 1);
  }
  const ai = state.arena.findIndex(a => a.uid === uid);
  if (ai !== -1) state.arena.splice(ai, 1);
}

function snapshot(state) {
  const snap = JSON.stringify({ ...state, history: [] });
  state.history.push(snap);
  if (state.history.length > 30) state.history.shift();
}

/** Create a new board state. */
export function createBoard({ heroId, life = 20, weapons = [], equipment = [], deck = [] }, seed = Date.now()) {
  const cards = {};
  let nextUid = 1;
  const zones = { hand: [], deck: [], graveyard: [], banished: [], pitch: [], arsenal: [], weapons: [], equipment: [], chain: [] };

  for (const e of weapons) {
    const uid = nextUid++;
    const id = typeof e === 'string' ? e : e.id;
    const slot = typeof e === 'object' && SLOTS.includes(e.slot) ? e.slot : undefined;
    cards[uid] = { id, faceDown: false, rot: 0, counters: 0, ...(slot ? { slot } : {}) };
    zones.weapons.push(uid);
  }
  for (const e of equipment) {
    const uid = nextUid++;
    const id = typeof e === 'string' ? e : e.id;
    const slot = typeof e === 'object' && SLOTS.includes(e.slot) ? e.slot : undefined;
    cards[uid] = { id, faceDown: false, rot: 0, counters: 0, ...(slot ? { slot } : {}) };
    zones.equipment.push(uid);
  }
  for (const id of deck) {
    const uid = nextUid++;
    cards[uid] = { id, faceDown: true, rot: 0, counters: 0 };
    zones.deck.push(uid);
  }

  return {
    ver: 1, v: 0, seed, rng: (seed >>> 0) || 1, nextUid,
    heroId: heroId ?? null, life,
    cards, zones, arena: [], history: []
  };
}

/** Mulberry32 PRNG step; returns float in [0,1). */
/** Set playmat colour (cosmetic, not in undo history). Unknown keys fall back to teal. */
export function setMat(state, key) {
  state.mat = MATS.includes(key) ? key : 'teal';
  state.v++;
  return state;
}

export function rngNext(state) {
  let t = (state.rng += 0x6D2B79F5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Fisher-Yates shuffle the deck. */
export function shuffle(state) {
  snapshot(state);
  const d = state.zones.deck;
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rngNext(state) * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  state.v++;
  return state;
}

/** Draw n cards from deck to hand. */
export function draw(state, n = 1) {
  snapshot(state);
  for (let i = 0; i < n; i++) {
    if (state.zones.deck.length === 0) break;
    const uid = state.zones.deck.shift();
    const c = state.cards[uid];
    c.faceDown = false; c.rot = 0; c.counters = 0;
    state.zones.hand.push(uid);
  }
  state.v++;
  return state;
}

/** Draw until hand has at least n cards. */
export function drawUpTo(state, n) {
  const need = n - state.zones.hand.length;
  if (need > 0) return draw(state, need);
  return state;
}

/** Find the zone name for a uid, or null. */
export function findZone(state, uid) {
  for (const z of ZONES) {
    if (z === 'arena') continue;
    if (state.zones[z].includes(uid)) return z;
  }
  if (state.arena.some(a => a.uid === uid)) return 'arena';
  return null;
}

/** Move a card to a zone, with re-keying for hidden zones. */
export function move(state, uid, to, opts = {}) {
  if (!ZONES.includes(to)) throw new Error('bad zone');
  snapshot(state);

  const from = findZone(state, uid);
  removeUid(state, uid);

  if (opts.slot && SLOTS.includes(opts.slot) && (to === 'weapons' || to === 'equipment')) {
    state.cards[uid].slot = opts.slot;
  } else if (to !== 'weapons' && to !== 'equipment') {
    delete state.cards[uid].slot;
  }

  let finalUid = uid;

  if (to === 'arena') {
    if (opts.faceDown !== undefined) state.cards[uid].faceDown = !!opts.faceDown;
    state.arena.push({ uid, x: clamp01(opts.x ?? 0.5), y: clamp01(opts.y ?? 0.5) });
  } else if (to === 'deck') {
    const c = state.cards[uid];
    c.faceDown = true; c.rot = 0; c.counters = 0;
    if (opts.where === 'bottom') state.zones.deck.push(uid);
    else state.zones.deck.unshift(uid);
  } else {
    const c = state.cards[uid];
    if (to === 'graveyard' || to === 'pitch' || to === 'hand') {
      c.faceDown = false; c.rot = 0; c.counters = 0;
    }
    if (opts.faceDown !== undefined) c.faceDown = !!opts.faceDown;
    state.zones[to].push(uid);
  }

  // Re-key for hidden zones
  if (HIDDEN.has(to)) {
    const oldCard = state.cards[uid];
    delete state.cards[uid];
    finalUid = state.nextUid++;
    state.cards[finalUid] = { ...oldCard };
    // Replace uid in destination
    const arr = to === 'arena' ? state.arena : state.zones[to];
    if (to === 'arena') {
      const idx = arr.findIndex(a => a.uid === uid);
      if (idx !== -1) arr[idx].uid = finalUid;
    } else {
      const idx = arr.indexOf(uid);
      if (idx !== -1) arr[idx] = finalUid;
    }
  }

  state.lastUid = finalUid;
  state.v++;
  return state;
}

/** Toggle faceDown. */
export function flip(state, uid) {
  snapshot(state);
  const c = state.cards[uid];
  if (c) c.faceDown = !c.faceDown;
  state.v++;
  return state;
}

/** Rotate card (0 <-> 90). */
export function rotate(state, uid) {
  snapshot(state);
  const c = state.cards[uid];
  if (c) c.rot = c.rot === 90 ? 0 : 90;
  state.v++;
  return state;
}

/** Adjust counters by delta, clamped -99..99. */
export function counter(state, uid, delta) {
  snapshot(state);
  const c = state.cards[uid];
  if (c) c.counters = Math.max(-99, Math.min(99, c.counters + delta));
  state.v++;
  return state;
}

/** Set life, clamped -99..999. */
export function setLife(state, n) {
  snapshot(state);
  state.life = Math.max(-99, Math.min(999, n));
  state.v++;
  return state;
}

/** Move all pitch cards to bottom of deck (re-keyed). */
export function pitchToBottom(state) {
  if (state.zones.pitch.length === 0) return state;
  snapshot(state);
  const uids = [...state.zones.pitch];
  state.zones.pitch.length = 0;
  for (const uid of uids) {
    const c = state.cards[uid];
    delete state.cards[uid];
    const newUid = state.nextUid++;
    state.cards[newUid] = { id: c.id, faceDown: true, rot: 0, counters: 0 };
    state.zones.deck.push(newUid);
  }
  state.v++;
  return state;
}

/** Move all chain cards to graveyard in order, resetting them. */
export function closeChain(state) {
  if (state.zones.chain.length === 0) return state;
  snapshot(state);
  const uids = [...state.zones.chain];
  for (const uid of uids) {
    const c = state.cards[uid];
    c.faceDown = false; c.rot = 0; c.counters = 0;
    state.zones.graveyard.push(uid);
  }
  state.zones.chain.length = 0;
  state.v++;
  return state;
}

/** Undo last action. */
export function undo(state) {
  if (state.history.length === 0) return state;
  const snap = state.history.pop();
  const prev = JSON.parse(snap);
  const v = state.v + 1;
  Object.assign(state, prev, { history: state.history, v, mat: state.mat });
  return state;
}

/** Produce a public-safe view of the board. */
export function publicView(state) {
  const weapons = state.zones.weapons.map(uid => { const c = state.cards[uid]; return { k: uid, id: c?.id ?? null, slot: c?.slot ?? null }; });
  const equipment = state.zones.equipment.map(uid => {
    const c = state.cards[uid];
    return { k: uid, id: c?.faceDown ? null : (c?.id ?? null), faceDown: !!c?.faceDown, slot: c?.slot ?? null };
  });
  const arena = state.arena.map(a => {
    const c = state.cards[a.uid];
    return { k: a.uid, id: c?.faceDown ? null : (c?.id ?? null), faceDown: !!c?.faceDown, x: a.x, y: a.y, rot: c?.rot ?? 0, counters: c?.counters ?? 0 };
  });
  const arsenal = state.zones.arsenal.map(uid => {
    const c = state.cards[uid];
    return { k: uid, id: c?.faceDown ? null : (c?.id ?? null), faceDown: !!c?.faceDown };
  });
  const pitch = state.zones.pitch.map(uid => ({ k: uid, id: state.cards[uid]?.id ?? null }));
  const graveyard = state.zones.graveyard.slice(-60).map(uid => ({ k: uid, id: state.cards[uid]?.id ?? null }));
  const banished = state.zones.banished.slice(-60).map(uid => ({ k: uid, id: state.cards[uid]?.id ?? null }));

  const chain = state.zones.chain.map(uid => ({ k: uid, id: state.cards[uid]?.id ?? null }));

  return {
    v: state.v, heroId: state.heroId, life: state.life, mat: MATS.includes(state.mat) ? state.mat : 'teal',
    weapons, equipment, arena, arsenal, pitch, graveyard, banished, chain,
    deckCount: state.zones.deck.length, handCount: state.zones.hand.length
  };
}

/** Validate and sanitize a public view. */
export function validateView(view, isKnownId) {
  if (typeof view !== 'object' || view === null || Array.isArray(view)) return null;

  const out = {};
  for (const key of ['v', 'life', 'deckCount', 'handCount']) {
    const n = Number(view[key]);
    if (!Number.isFinite(n)) return null;
    if (key === 'life') out[key] = Math.max(-99, Math.min(999, n));
    else if (key === 'v') out[key] = n;
    else out[key] = Math.max(0, Math.min(999, Math.floor(n)));
  }

  const hid = view.heroId;
  out.heroId = (hid === null || (typeof hid === 'string' && isKnownId(hid))) ? hid : null;
  out.mat = MATS.includes(view.mat) ? view.mat : 'teal';

  const arrFields = { weapons: 60, equipment: 60, arena: 80, arsenal: 60, pitch: 60, graveyard: 60, banished: 60, chain: 60 };
  for (const [field, cap] of Object.entries(arrFields)) {
    const arr = view[field];
    if (!Array.isArray(arr)) return null;
    const items = [];
    for (const entry of arr.slice(0, cap)) {
      if (typeof entry !== 'object' || entry === null) continue;
      const k = Number(entry.k);
      if (!Number.isFinite(k)) continue;
      let id = entry.id;
      if (id !== null && !(typeof id === 'string' && isKnownId(id))) continue;
      const item = { k, id: id ?? null };
      if (field === 'arena') {
        item.x = clamp01(Number(entry.x));
        item.y = clamp01(Number(entry.y));
        item.rot = entry.rot === 90 ? 90 : 0;
        const cnt = Number(entry.counters);
        item.counters = Number.isFinite(cnt) ? Math.max(-99, Math.min(99, cnt)) : 0;
      }
      if (entry.faceDown !== undefined) item.faceDown = !!entry.faceDown;
      if ((field === 'weapons' || field === 'equipment') && entry.slot !== undefined) {
        item.slot = SLOTS.includes(entry.slot) ? entry.slot : null;
      }
      items.push(item);
    }
    out[field] = items;
  }

  return out;
}

/** Serialize state to JSON (without history). */
export function serialize(state) {
  return JSON.stringify({ ...state, history: [] });
}

/** Deserialize a board state from JSON. Returns null if invalid. */
export function deserialize(str) {
  try {
    const obj = JSON.parse(str);
    if (typeof obj !== 'object' || obj === null || obj.ver !== 1) return null;
    if (!Array.isArray(obj.zones?.chain)) obj.zones = { ...obj.zones, chain: [] };
    return { ...obj, history: [] };
  } catch {
    return null;
  }
}

/** Get a card by uid. */
export function cardOf(state, uid) {
  return state.cards[uid] ?? null;
}

export { ZONES, SLOTS, MATS };
