import { appendAnnotated } from './card-terms.js';

const PITCH_COLOURS = [
  { pitch: 1, key: 'red', label: 'Red' },
  { pitch: 2, key: 'yellow', label: 'Yellow' },
  { pitch: 3, key: 'blue', label: 'Blue' }
];

/**
 * Render the red / yellow / blue version switch for a card.
 * @param {HTMLElement} el container (emptied first)
 * @param {Array<{name:string, pitch?:number}>} variants all cards with the same name
 * @param {object} current the variant shown now (one of `variants`, same object reference)
 * @param {(variant: object) => void} onPick called when the user picks another version
 * @returns {boolean} true when the colour switch was rendered
 */
export function renderPitchSwitch(el, variants, current, onPick) {
  el.replaceChildren();

  const pitches = new Set();
  for (const v of variants) {
    if (!Number.isFinite(v.pitch) || v.pitch < 1 || v.pitch > 3) return hideSwitch(el);
    if (pitches.has(v.pitch)) return hideSwitch(el);
    pitches.add(v.pitch);
  }
  if (variants.length < 2) return hideSwitch(el);

  el.classList.remove('is-hidden');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Card colour');

  const variantByPitch = new Map();
  for (const v of variants) variantByPitch.set(v.pitch, v);

  if (el._pitchHandler) {
    el.removeEventListener('click', el._pitchHandler);
    el._pitchHandler = null;
  }

  el._pitchHandler = (e) => {
    const btn = e.target.closest('.pcol-btn');
    if (!btn || !el.contains(btn)) return;
    if (btn.disabled || btn.classList.contains('is-current')) return;
    const pitch = Number(btn.dataset.pitch);
    const variant = variantByPitch.get(pitch);
    if (variant) onPick(variant);
  };
  el.addEventListener('click', el._pitchHandler);

  for (const { pitch, key, label } of PITCH_COLOURS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pcol-btn pcol-btn-${key}`;
    btn.dataset.pitch = String(pitch);

    const dot = document.createElement('span');
    dot.className = 'pcol-btn-dot';
    btn.appendChild(dot);
    btn.appendChild(document.createTextNode(label));

    const num = document.createElement('span');
    num.className = 'pcol-btn-num';
    num.textContent = String(pitch);
    btn.appendChild(num);

    if (!variantByPitch.has(pitch)) {
      btn.disabled = true;
      btn.title = `No ${label.toLowerCase()} version of this card`;
    }

    if (current.pitch === pitch) {
      btn.classList.add('is-current');
      btn.setAttribute('aria-pressed', 'true');
    } else {
      btn.setAttribute('aria-pressed', 'false');
    }

    el.appendChild(btn);
  }

  return true;
}

function hideSwitch(el) {
  el.classList.add('is-hidden');
  return false;
}

// ── Keyword / card-text rendering ────────────────────────────────────────

const SYMBOL_MAP = { r: 'Resource', p: 'Power', d: 'Defense', i: 'Intellect', h: 'Life' };
const POPUP_WIDTH = 320;
const VIEWPORT_MARGIN = 8;
const TRAILING_PUNCT_RE = /[\s.,;:!?\u2019\u201D]+$/;
const TRAILING_NUM_RE = /\s+(?:\d+|X)$/i;

let _keywordsPromise = null;

/**
 * Fetch and cache the keywords glossary from '/data/keywords.json'.
 * @returns {Promise<object>} glossary object keyed by keyword name
 */
export function loadKeywords() {
  if (!_keywordsPromise) {
    _keywordsPromise = fetch('/data/keywords.json')
      .then((r) => r.ok ? r.json() : {})
      .catch(() => ({}));
  }
  return _keywordsPromise;
}

/**
 * Replace {r}, {p}, {d}, {i}, {h} symbols with their full names.
 * @param {string} s raw text potentially containing symbol placeholders
 * @returns {string} text with symbols replaced
 */
function replaceSymbols(s) {
  return s.replace(/(\d?)\{([rpdih])\}/g, (_, d, k) => (d ? d + ' ' : '') + SYMBOL_MAP[k]);
}

/**
 * Parse a single line of card text into an array of typed segments.
 * @param {string} line raw text (no newlines)
 * @returns {Array<{t: string, s: string}>} segments
 */
function parseLine(line) {
  const segs = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '*' && line[i + 1] === '*') {
      const end = line.indexOf('**', i + 2);
      if (end !== -1) {
        segs.push({ t: 'bold', s: replaceSymbols(line.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (line[i] === '*') {
      const end = line.indexOf('*', i + 1);
      if (end !== -1 && end > i + 1) {
        segs.push({ t: 'italic', s: replaceSymbols(line.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    const next = line.length;
    let j = i + 1;
    while (j < line.length) {
      if (line[j] === '*' && ((line[j + 1] === '*') || (j > i && line[j - 1] !== '\\'))) break;
      j++;
    }
    segs.push({ t: 'text', s: replaceSymbols(line.slice(i, j)) });
    i = j;
  }
  return segs.length ? segs : [{ t: 'text', s: '' }];
}

/**
 * Parse card rules text into an array of lines, each an array of segments.
 * @param {string} text raw card text with markdown-like formatting
 * @returns {Array<Array<{t: string, s: string}>>} parsed lines
 */
export function parseCardText(text) {
  return String(text || '').split('\n').map((line) => parseLine(line));
}

/**
 * Find the glossary key matching a bold phrase from card text.
 * @param {string} boldText the bold segment text
 * @param {object} glossary keyword glossary object
 * @returns {string|null} matching glossary key or null
 */
export function keywordOf(boldText, glossary) {
  if (!glossary || typeof glossary !== 'object') return null;
  const trimmed = String(boldText || '').trim().replace(TRAILING_PUNCT_RE, '');
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  const keys = Object.keys(glossary).filter((k) => !k.startsWith('_'));

  for (const k of keys) {
    if (k.toLowerCase() === lower) return k;
  }

  const stripped = trimmed.replace(TRAILING_NUM_RE, '').trim();
  if (stripped && stripped !== trimmed) {
    const sl = stripped.toLowerCase();
    for (const k of keys) {
      if (k.toLowerCase() === sl) return k;
    }
  }

  for (const sep of [' - ', ' \u2014 ']) {
    const idx = trimmed.indexOf(sep);
    if (idx > 0) {
      const prefix = trimmed.slice(0, idx).trim().toLowerCase();
      for (const k of keys) {
        if (k.toLowerCase() === prefix) return k;
      }
    }
  }

  return null;
}

/**
 * Create a keyword chip button element.
 * @param {string} key glossary key
 * @param {string} label display text
 * @returns {HTMLButtonElement} chip button
 */
function makeKwChip(key, label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'kw-chip';
  btn.dataset.kw = key;
  btn.textContent = label;
  return btn;
}

/**
 * Create a card-link button element.
 * @param {string} id card id
 * @param {string} name card display name
 * @returns {HTMLButtonElement} link button
 */
function makeCardLink(id, name) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'card-link';
  btn.dataset.cardId = id;
  btn.textContent = name;
  return btn;
}

/**
 * Resolve card ids to unique cards by name, preserving order.
 * @param {string[]|undefined} ids array of card ids
 * @param {Map<string, object>} cardsById lookup map
 * @returns {object[]} resolved unique cards
 */
function resolveCards(ids, cardsById) {
  if (!ids || !Array.isArray(ids)) return [];
  const seen = new Set();
  const result = [];
  for (const id of ids) {
    const card = cardsById?.get(id);
    if (card && !seen.has(card.name)) {
      seen.add(card.name);
      result.push(card);
    }
  }
  return result;
}

/**
 * Build a labelled row of buttons.
 * @param {string} rowName data-row value
 * @param {string} label display label
 * @param {HTMLButtonElement[]} buttons child buttons
 * @returns {HTMLDivElement} the row element
 */
function makeRow(rowName, label, buttons) {
  const row = document.createElement('div');
  row.className = 'ct-row';
  row.dataset.row = rowName;
  const span = document.createElement('span');
  span.className = 'ct-label';
  span.textContent = label;
  row.appendChild(span);
  for (const b of buttons) row.appendChild(b);
  return row;
}

/**
 * Attach click delegation for keyword chips and card links on el.
 * @param {HTMLElement} el container element
 * @param {object} glossary keyword glossary
 * @param {Map<string, object>} cardsById card lookup map
 * @param {(card: object) => void} onCard callback when a card link is clicked
 */
function attachCtHandler(el, glossary, cardsById, onCard, terms) {
  if (el._ctHandler) {
    el.removeEventListener('click', el._ctHandler);
    el._ctHandler = null;
  }
  el._ctHandler = (e) => {
    const chip = e.target.closest('.kw-chip');
    if (chip && el.contains(chip)) {
      const key = chip.dataset.kw;
      showKeywordPopover(chip, key, glossary[key], glossary._source?.text);
      return;
    }
    const term = e.target.closest('.term-link');
    if (term && el.contains(term) && terms) {
      const key = term.dataset.term;
      showKeywordPopover(term, key, terms.terms[key], terms.source);
      return;
    }
    const link = e.target.closest('.card-link');
    if (link && el.contains(link)) {
      const card = cardsById.get(link.dataset.cardId);
      if (card) onCard(card);
    }
  };
  el.addEventListener('click', el._ctHandler);
}

/**
 * Render parsed card text into a container element with keyword chips and links.
 * @param {HTMLElement} el container (emptied first)
 * @param {object} card card data object with text, kw, extras, refs
 * @param {{glossary: object, cardsById: Map<string,object>, onCard: Function}} opts rendering options
 */
export function renderCardText(el, card, { glossary, cardsById, onCard, terms }) {
  el.replaceChildren();

  const lines = parseCardText(card.text || '');
  const chipKeys = new Set();
  const termsSeen = new Set();

  for (const segs of lines) {
    if (!segs.length || (segs.length === 1 && !segs[0].s)) {
      const gap = document.createElement('p');
      gap.className = 'ct-gap';
      el.appendChild(gap);
      continue;
    }
    const p = document.createElement('p');
    p.className = 'ct-line';
    for (const seg of segs) {
      if (seg.t === 'text') {
        // Rules terms from the Comprehensive Rules glossary become tappable (each term once per card).
        if (terms && terms.matcher) appendAnnotated(p, seg.s, { matcher: terms.matcher, terms: terms.terms, seen: termsSeen, skipCommon: true });
        else p.appendChild(document.createTextNode(seg.s));
      } else if (seg.t === 'italic') {
        const em = document.createElement('em');
        em.textContent = seg.s;
        p.appendChild(em);
      } else {
        const key = keywordOf(seg.s, glossary);
        if (key) {
          chipKeys.add(key);
          p.appendChild(makeKwChip(key, seg.s));
        } else {
          const strong = document.createElement('strong');
          strong.textContent = seg.s;
          p.appendChild(strong);
        }
      }
    }
    el.appendChild(p);
  }

  appendExtraKeywordRow(el, card.kw, glossary, chipKeys);
  appendRelatedRows(el, card, cardsById);
  attachCtHandler(el, glossary, cardsById, onCard, terms);
}

/**
 * Append a keyword row for glossary entries not already rendered as chips.
 * @param {HTMLElement} el container
 * @param {string[]|undefined} kwNames keyword names from card data
 * @param {object} glossary keyword glossary
 * @param {Set<string>} chipKeys keys already rendered as chips
 */
function appendExtraKeywordRow(el, kwNames, glossary, chipKeys) {
  if (!Array.isArray(kwNames) || !kwNames.length) return;
  const extra = [];
  for (const name of kwNames) {
    if (chipKeys.has(name) || !glossary[name] || name.startsWith('_')) continue;
    chipKeys.add(name);
    extra.push(makeKwChip(name, name));
  }
  if (extra.length) el.appendChild(makeRow('keywords', 'Keywords', extra));
}

/**
 * Append "Creates" and "Mentions" rows for related cards.
 * @param {HTMLElement} el container
 * @param {object} card card data with extras and refs
 * @param {Map<string, object>} cardsById card lookup map
 */
function appendRelatedRows(el, card, cardsById) {
  const creates = resolveCards(card.extras, cardsById);
  if (creates.length) {
    el.appendChild(makeRow('creates', 'Creates',
      creates.map((c) => makeCardLink(c.id || c.name, c.name))));
  }
  const refs = resolveCards(card.refs, cardsById);
  if (refs.length) {
    el.appendChild(makeRow('mentions', 'Mentions',
      refs.map((c) => makeCardLink(c.id || c.name, c.name))));
  }
}

/**
 * Build the popover body content.
 * @param {HTMLElement} pop popover container
 * @param {string} name keyword display name
 * @param {object} entry glossary entry
 */
function buildPopoverBody(pop, name, entry) {
  const head = document.createElement('div');
  head.className = 'kw-pop-head';
  const strong = document.createElement('strong');
  strong.className = 'kw-pop-name';
  strong.textContent = name;
  head.appendChild(strong);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kw-pop-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '\u00D7';
  head.appendChild(closeBtn);
  pop.appendChild(head);

  const textP = document.createElement('p');
  textP.className = 'kw-pop-text';
  textP.textContent = entry?.text || 'No summary yet for this keyword.';
  pop.appendChild(textP);

  if (entry?.rule) {
    const ruleP = document.createElement('p');
    ruleP.className = 'kw-pop-rule';
    ruleP.textContent = `Rule ${entry.rule} \u00B7 Comprehensive Rules`;
    pop.appendChild(ruleP);
  } else if (Array.isArray(entry?.examples) && entry.examples.length) {
    const exP = document.createElement('p');
    exP.className = 'kw-pop-rule';
    exP.textContent = `On cards like ${entry.examples.join(', ')}`;
    pop.appendChild(exP);
  }

  return closeBtn;
}

/**
 * Position the popover relative to its anchor element.
 * @param {HTMLElement} pop popover element
 * @param {HTMLElement} anchor element to position near
 */
function positionPopover(pop, anchor) {
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const maxW = Math.min(POPUP_WIDTH, vw - VIEWPORT_MARGIN * 2);
  let left = rect.left;
  if (left + maxW > vw - VIEWPORT_MARGIN) left = vw - VIEWPORT_MARGIN - maxW;
  if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;

  pop.style.position = 'fixed';
  pop.style.width = `${maxW}px`;
  pop.style.left = `${left}px`;

  const ph = pop.offsetHeight;
  if (rect.bottom + 4 + ph > window.innerHeight - VIEWPORT_MARGIN) {
    pop.style.top = `${Math.max(VIEWPORT_MARGIN, rect.top - ph - 4)}px`;
  } else {
    pop.style.top = `${rect.bottom + 4}px`;
  }
}

/**
 * Show a keyword popover anchored to a button element.
 * @param {HTMLElement} anchor element to position the popover near
 * @param {string} name keyword display name
 * @param {object} entry glossary entry for this keyword
 * @param {string|undefined} sourceText optional source attribution text
 * @returns {HTMLElement} the created popover element
 */
export function showKeywordPopover(anchor, name, entry, sourceText) {
  const existing = document.getElementById('kw-pop');
  if (existing) existing.remove();

  const pop = document.createElement('div');
  pop.id = 'kw-pop';
  pop.className = 'kw-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', `Rules: ${name}`);

  const closeBtn = buildPopoverBody(pop, name, entry || {});
  document.body.appendChild(pop);
  positionPopover(pop, anchor);

  const cleanup = () => {
    pop.remove();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onOutside);
    window.removeEventListener('scroll', cleanup, true);
    window.removeEventListener('resize', cleanup);
  };
  const onKey = (e) => { if (e.key === 'Escape') cleanup(); };
  const onOutside = (e) => { if (!pop.contains(e.target)) cleanup(); };

  closeBtn.addEventListener('click', cleanup);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', cleanup, true);
  window.addEventListener('resize', cleanup);
  setTimeout(() => document.addEventListener('pointerdown', onOutside), 0);

  return pop;
}
