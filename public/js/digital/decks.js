/**
 * Digital deck utilities for FaB (Fatebound) deck lists and preconstructed decks.
 * Pure ESM module: no DOM access, no imports.
 */

/** Pitch color constants mapped to numeric pitch values. */
export const PITCH = { red: 1, yellow: 2, blue: 3 };

/**
 * Classify a card into one of the deck buckets.
 * @param {{hero?: boolean, types?: string[]}} card
 * @returns {'hero'|'weapon'|'equipment'|'deck'}
 */
export function classify(card) {
  if (card.hero || (card.types && card.types.includes('Hero'))) return 'hero';
  if (card.types && card.types.includes('Weapon')) return 'weapon';
  if (card.types && card.types.includes('Equipment')) return 'equipment';
  return 'deck';
}

/**
 * Normalize a name for matching: lowercase, NFKD, strip diacritics,
 * unify quote variants to straight apostrophe, collapse spaces, trim.
 * @param {string} s
 * @returns {string}
 */
export function normName(s) {
  if (s == null) return '';
  let out = String(s).toLowerCase().normalize('NFKD');
  out = out.replace(/[\u0300-\u036f]/g, '');
  out = out.replace(/[’‘`]/g, "'");
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

const PITCH_TOKENS = { red: 1, yellow: 2, blue: 3 };
const BRACKET_PITCH = { r: 1, y: 2, b: 3 };

function stripPitchSuffix(name) {
  const m = name.match(/\s*-\s*(red|yellow|blue)\s*$/i);
  if (m) return name.slice(0, m.index).trim();
  return name;
}

/**
 * Parse a FaB deck list export into structured lines.
 * @param {string} text
 * @returns {{heroName: string|null, deckName: string|null, format: string|null, lines: Array<{qty:number,name:string,pitch:number|null,raw:string,section:string|null}>, errors: string[]}}
 */
export function parseDeckText(text) {
  const result = { heroName: null, deckName: null, format: null, lines: [], errors: [] };
  if (text == null) return result;

  const rawLines = String(text).split(/\r?\n/);
  let stopped = false;
  let section = null;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (stopped) continue;
    if (line === '') continue;

    const lower = line.toLowerCase();
    if (lower.startsWith('#') || lower.startsWith('//')) continue;
    
    if (lower.startsWith('name:')) {
      result.deckName = line.slice(5).trim().slice(0, 80);
      continue;
    }
    if (lower.startsWith('format:')) {
      result.format = line.slice(7).trim().slice(0, 40);
      continue;
    }
    
    if (lower.startsWith('deck build') || lower.startsWith('made with') ||
        lower.startsWith('see the full deck') || lower.startsWith('via https') ||
        lower.startsWith('class:') || lower.startsWith('talent:')) continue;

    if (lower === 'arena cards' || lower === 'deck cards' ||
        lower === 'sideboard' || lower === 'maybeboard') {
      if (lower === 'sideboard') stopped = true;
      else if (lower === 'arena cards') section = 'arena';
      else if (lower === 'deck cards') section = 'deck';
      continue;
    }
    if (line.endsWith(':')) {
      if (lower === 'sideboard:') stopped = true;
      continue;
    }

    const heroMatch = line.match(/^Hero:\s*(.+)$/i);
    if (heroMatch) {
      let hname = heroMatch[1].trim();
      hname = hname.replace(/\s*\(.*\)\s*$/, '').trim();
      result.heroName = hname;
      continue;
    }

    const weaponsMatch = line.match(/^(Weapons?:|Equipment:)\s*(.+)$/i);
    if (weaponsMatch) {
      const items = weaponsMatch[2].split(',');
      for (let k = 0; k < items.length; k++) {
        let item = items[k].trim();
        if (item === '') continue;
        let qty = 1;
        const qm = item.match(/^(\d+)\s*x\s+(.+)$/i);
        if (qm) {
          qty = parseInt(qm[1], 10);
          item = qm[2].trim();
        }
        result.lines.push({ qty, name: item, pitch: null, raw: line, section });
      }
      continue;
    }

    // Card line parsing
    let rest = line;
    let qty = 1;
    let pitch = null;

    const leadQty = rest.match(/^(\d+)\s*x\s+(.+)$/i);
    if (leadQty) {
      qty = parseInt(leadQty[1], 10);
      rest = leadQty[2].trim();
    } else {
      const parenQty = rest.match(/^\((\d+)\)\s*(.+)$/);
      if (parenQty) {
        qty = parseInt(parenQty[1], 10);
        rest = parenQty[2].trim();
      }
    }

    // Trailing "xN"
    const trailX = rest.match(/^(.*?)\s*x\s*(\d+)\s*$/i);
    if (trailX) {
      qty = parseInt(trailX[2], 10);
      rest = trailX[1].trim();
    }

    // Pitch: bracket [R]/[Y]/[B]
    const bracket = rest.match(/^(.*?)\s*\[\s*([RYB])\s*\]\s*$/i);
    if (bracket) {
      pitch = BRACKET_PITCH[bracket[2].toLowerCase()];
      rest = bracket[1].trim();
    }

    // Pitch: parenthesized color
    const parenPitch = rest.match(/^(.*?)\s*\(\s*(red|yellow|blue)\s*\)\s*$/i);
    if (parenPitch) {
      pitch = PITCH_TOKENS[parenPitch[2].toLowerCase()];
      rest = parenPitch[1].trim();
    }

    // Pitch: trailing " - Color"
    const dashColor = rest.match(/^(.*?)\s*-\s*(red|yellow|blue)\s*$/i);
    if (dashColor) {
      pitch = PITCH_TOKENS[dashColor[2].toLowerCase()];
      rest = dashColor[1].trim();
    }

    // Clean name: strip surrounding quotes, trailing whitespace
    let name = rest.trim();
    name = name.replace(/^["']+|["']+$/g, '').trim();
    if (name === '') continue;

    if (!Number.isFinite(qty) || qty < 1 || qty > 99) {
      result.errors.push(line);
      continue;
    }

    result.lines.push({ qty, name, pitch, raw: line, section });
  }

  return result;
}

/**
 * Resolve a parsed deck against the card database.
 * @param {{heroName: string|null, deckName: string|null, format: string|null, lines: Array<{qty:number,name:string,pitch:number|null,raw:string,section:string|null}>}} parsed
 * @param {Array<object>} cards
 * @returns {{hero: number|null, weapons: number[], equipment: number[], deck: number[], extras: number[], unknown: string[], ambiguous: string[], deckName: string|null, format: string|null}}
 */
export function resolveDeck(parsed, cards) {
  const index = new Map();
  for (let i = 0; i < cards.length; i++) {
    const key = normName(cards[i].name);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(i);
  }

  const out = { hero: null, weapons: [], equipment: [], deck: [], extras: [], unknown: [], ambiguous: [], deckName: parsed.deckName || null, format: parsed.format || null };

  function pushToBucket(idx) {
    const c = cards[idx];
    const cls = classify(c);
    if (cls === 'hero') {
      if (out.hero == null) out.hero = idx;
    } else if (cls === 'weapon') {
      out.weapons.push(idx);
    } else if (cls === 'equipment') {
      out.equipment.push(idx);
    } else {
      out.deck.push(idx);
    }
  }

  // Resolve hero name first
  if (parsed.heroName) {
    const key = normName(parsed.heroName);
    let cands = index.get(key) || [];
    const heroes = cands.filter((i) => classify(cards[i]) === 'hero');
    if (heroes.length > 0) out.hero = heroes[0];
  }

  for (let i = 0; i < parsed.lines.length; i++) {
    const line = parsed.lines[i];
    const key = normName(line.name);
    let cands = index.get(key) || [];
    if (line.pitch != null) {
      cands = cands.filter((i) => cards[i].pitch === line.pitch);
    }
    if (cands.length === 0) {
      out.unknown.push(line.raw);
      continue;
    }
    let chosen = cands[0];
    if (cands.length > 1) {
      const pitches = new Set(cands.map((i) => cards[i].pitch));
      if (pitches.size > 1) out.ambiguous.push(line.raw);
    }
    if ((cards[chosen].types || []).includes('Token')) continue;
    
    for (let q = 0; q < line.qty; q++) {
      const cls = classify(cards[chosen]);
      if (line.section === 'arena' && cls !== 'hero' && cls !== 'weapon' && cls !== 'equipment') {
        out.extras.push(chosen);
      } else {
        pushToBucket(chosen);
      }
    }
  }

  return out;
}

/**
 * Build a deck from a preconstructed deck definition.
 * @param {{heroes: string[], pool: Array<{id:string, img?:string}>, list?: string}} precon
 * @param {Array<object>} cards
 * @returns {{hero: number|null, weapons: number[], equipment: number[], deck: number[], extras: number[], imgs: Map<number,string>, exact: boolean, deckName: string|null, format: string|null}}
 */
export function deckFromPrecon(precon, cards) {
  if (typeof precon.list === 'string' && precon.list.trim()) {
    const res = resolveDeck(parseDeckText(precon.list), cards);
    const out = { ...res, imgs: new Map(), exact: true };
    if (out.hero == null) {
      const idMap = new Map();
      for (let i = 0; i < cards.length; i++) idMap.set(cards[i].id, i);
      for (let i = 0; i < precon.heroes.length; i++) {
        if (idMap.has(precon.heroes[i])) {
          out.hero = idMap.get(precon.heroes[i]);
          break;
        }
      }
    }
    return out;
  }

  const idMap = new Map();
  for (let i = 0; i < cards.length; i++) idMap.set(cards[i].id, i);

  const out = { hero: null, weapons: [], equipment: [], deck: [], extras: [], imgs: new Map(), exact: false, deckName: null, format: null };

  // Hero: first heroes id that exists
  for (let i = 0; i < precon.heroes.length; i++) {
    if (idMap.has(precon.heroes[i])) {
      out.hero = idMap.get(precon.heroes[i]);
      break;
    }
  }

  // Pool cards
  for (let i = 0; i < precon.pool.length; i++) {
    const p = precon.pool[i];
    if (!idMap.has(p.id)) continue;
    const idx = idMap.get(p.id);
    if (p.img != null) out.imgs.set(idx, p.img);

    if ((cards[idx].types || []).includes('Token')) continue; // tokens (e.g. Might) are made during play, not in the deck
    const cls = classify(cards[idx]);
    if (cls === 'hero') {
      if (out.hero == null) out.hero = idx;
      continue; // skip extra hero cards
    }
    if (cls === 'weapon') out.weapons.push(idx);
    else if (cls === 'equipment') out.equipment.push(idx);
    else out.deck.push(idx);
  }

  return out;
}

/**
 * Summarize a deck's main deck by pitch color.
 * @param {{deck: number[]}} d
 * @param {Array<object>} cards
 * @returns {{total: number, red: number, yellow: number, blue: number, other: number}}
 */
export function deckSummary(d, cards) {
  const sum = { total: d.deck.length, red: 0, yellow: 0, blue: 0, other: 0 };
  for (let i = 0; i < d.deck.length; i++) {
    const c = cards[d.deck[i]];
    if (c.pitch === PITCH.red) sum.red++;
    else if (c.pitch === PITCH.yellow) sum.yellow++;
    else if (c.pitch === PITCH.blue) sum.blue++;
    else sum.other++;
  }
  return sum;
}


/**
 * Mat slot for a weapon/equipment card from its type text.
 * Equipment: Head/Chest/Arms/Legs (incl. "Base"/"Evo" variants); Off-Hand and Quiver sit in the right weapon slot.
 * @param {{typeText?: string, types?: string[]}} card
 * @returns {'head'|'chest'|'arms'|'legs'|'offhand'|'weapon'|null}
 */
export function slotFor(card) {
  const t = String(card?.typeText || '');
  const types = card?.types || [];
  if (types.includes('Weapon')) return 'weapon';
  if (!types.includes('Equipment')) return null;
  const sub = t.split(/\s[-–]\s/).slice(1).join(' ');
  if (/\bHead\b/i.test(sub)) return 'head';
  if (/\bChest\b/i.test(sub)) return 'chest';
  if (/\bArms\b/i.test(sub)) return 'arms';
  if (/\bLegs\b/i.test(sub)) return 'legs';
  if (/Off-Hand|Quiver/i.test(sub)) return 'offhand';
  return null;
}

/**
 * Lay a deck's weapons and equipment out on the FaB mat: weapons fill Weapon L then Weapon R
 * (a two-handed weapon takes Weapon L), off-hand/quiver go to Weapon R, armour to its body slot.
 * Extra cards for an occupied slot stack in that slot.
 * @param {number[]} weaponIdx card indexes
 * @param {number[]} equipIdx card indexes
 * @param {Array} cards
 * @returns {{weapons: {id:string, slot:string}[], equipment: {id:string, slot:string}[]}}
 */
export function assignSlots(weaponIdx, equipIdx, cards) {
  const weapons = [];
  const equipment = [];
  const used = new Set();
  for (const i of weaponIdx) {
    const slot = !used.has('weaponL') ? 'weaponL' : !used.has('weaponR') ? 'weaponR' : 'weaponL';
    used.add(slot);
    weapons.push({ id: cards[i].id, slot });
  }
  for (const i of equipIdx) {
    const s = slotFor(cards[i]);
    let slot;
    if (s === 'offhand') slot = 'weaponR';
    else if (s === 'head' || s === 'chest' || s === 'arms' || s === 'legs') slot = s;
    else slot = ['head', 'chest', 'arms', 'legs'].find((x) => !used.has(x)) || 'arms';
    used.add(slot);
    equipment.push({ id: cards[i].id, slot });
  }
  return { weapons, equipment };
}

/**
 * Generate loadout options for a deck.
 * @param {number[]} weaponIdx
 * @param {number[]} equipIdx
 * @param {Array<object>} cards
 * @returns {{weapons: number[], head: number[], chest: number[], arms: number[], legs: number[]}}
 */
export function loadoutOptions(weaponIdx, equipIdx, cards) {
  const seen = new Set();
  const weapons = [];
  const head = [];
  const chest = [];
  const arms = [];
  const legs = [];

  for (const idx of weaponIdx) weapons.push(idx);

  for (const idx of equipIdx) {
    if (seen.has(cards[idx].id)) continue;
    seen.add(cards[idx].id);
    const slot = slotFor(cards[idx]);
    if (slot === 'offhand') {
      weapons.push(idx);
    } else if (slot === 'head') {
      head.push(idx);
    } else if (slot === 'chest') {
      chest.push(idx);
    } else if (slot === 'arms') {
      arms.push(idx);
    } else if (slot === 'legs') {
      legs.push(idx);
    } else {
      arms.push(idx);
    }
  }

  return { weapons, head, chest, arms, legs };
}

/**
 * Determine the default loadout from options.
 * @param {{weapons: number[], head: number[], chest: number[], arms: number[], legs: number[]}} opts
 * @param {Array<object>} cards
 * @returns {{weapon1: number|null, weapon2: number|null, head: number|null, chest: number|null, arms: number|null, legs: number|null}}
 */
export function defaultLoadout(opts, cards) {
  const weapon1 = opts.weapons.length > 0 ? opts.weapons[0] : null;
  let weapon2 = null;
  
  if (weapon1 != null) {
    const w1Card = cards[weapon1];
    const isTwoHanded = /\b2H\b/i.test(w1Card.typeText || '');
    if (!isTwoHanded) {
      if (opts.weapons.length > 1) weapon2 = opts.weapons[1];
    }
  }

  return {
    weapon1,
    weapon2,
    head: opts.head.length > 0 ? opts.head[0] : null,
    chest: opts.chest.length > 0 ? opts.chest[0] : null,
    arms: opts.arms.length > 0 ? opts.arms[0] : null,
    legs: opts.legs.length > 0 ? opts.legs[0] : null
  };
}

/**
 * Apply a loadout choice to the deck slots.
 * @param {{weapon1: number|null, weapon2: number|null, head: number|null, chest: number|null, arms: number|null, legs: number|null}} choice
 * @param {Array<object>} cards
 * @returns {{weapons: {id:string, slot:string}[], equipment: {id:string, slot:string}[]}}
 */
export function applyLoadout(choice, cards) {
  const weaponIdxList = [];
  const equipIdxList = [];

  if (choice.weapon1 != null && classify(cards[choice.weapon1]) === 'weapon') {
    weaponIdxList.push(choice.weapon1);
  } else if (choice.weapon1 != null && classify(cards[choice.weapon1]) === 'equipment') {
    equipIdxList.push(choice.weapon1);
  }

  if (choice.weapon2 != null && classify(cards[choice.weapon2]) === 'weapon') {
    weaponIdxList.push(choice.weapon2);
  } else if (choice.weapon2 != null && classify(cards[choice.weapon2]) === 'equipment') {
    equipIdxList.push(choice.weapon2);
  }

  if (choice.head != null) equipIdxList.push(choice.head);
  if (choice.chest != null) equipIdxList.push(choice.chest);
  if (choice.arms != null) equipIdxList.push(choice.arms);
  if (choice.legs != null) equipIdxList.push(choice.legs);

  return assignSlots(weaponIdxList, equipIdxList, cards);
}
