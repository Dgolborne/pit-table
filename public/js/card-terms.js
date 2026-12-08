const GLOSSARY_URL = '/data/glossary.json';

let cachedPromise = null;

/** Escapes special regex characters in a string. */
export function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Fetches and caches the glossary JSON from the server. */
export function loadGlossary() {
  if (!cachedPromise) {
    cachedPromise = fetch(GLOSSARY_URL)
      .then((res) => res.json())
      .catch(() => ({ source: '', terms: {} }));
  }
  return cachedPromise;
}

/** Builds a combined RegExp and lookup Map from glossary terms. */
export function buildMatcher(terms) {
  const keys = Object.keys(terms);
  if (keys.length === 0) {
    return null;
  }
  const sorted = keys.sort((a, b) => b.length - a.length);
  const lookup = new Map();
  for (const key of sorted) {
    lookup.set(key.toLowerCase(), key);
  }
  const escaped = sorted.map(escapeRegex);
  const pattern = `(?<![A-Za-z0-9])(${escaped.join('|')})(s|es|d|ed|ing)?(?![A-Za-z0-9])`;
  const re = new RegExp(pattern, 'gi');
  return { re, lookup };
}

/** Annotates text with term segments for highlighting. */
export function annotate(text, matcher, { seen = new Set(), skipCommon = true, terms = {} } = {}) {
  if (!matcher) {
    return [{ s: text }];
  }
  const { re, lookup } = matcher;
  const segments = [];
  let lastIndex = 0;

  re.lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const matchedText = match[0];
    const termPart = match[1];
    const key = lookup.get(termPart.toLowerCase());
    if (!key) {
      continue;
    }
    const entry = terms[key];
    const isCommon = entry && entry.common === true;
    const alreadySeen = seen.has(key);

    if (skipCommon && isCommon) {
      continue;
    }
    if (alreadySeen) {
      continue;
    }

    seen.add(key);

    if (match.index > lastIndex) {
      segments.push({ s: text.slice(lastIndex, match.index) });
    }
    segments.push({ s: matchedText, term: key });
    lastIndex = re.lastIndex;
  }

  if (lastIndex < text.length) {
    segments.push({ s: text.slice(lastIndex) });
  }

  const merged = [];
  for (const seg of segments) {
    if (merged.length > 0 && !merged[merged.length - 1].term && !seg.term) {
      merged[merged.length - 1] = { s: merged[merged.length - 1].s + seg.s };
    } else {
      merged.push(seg);
    }
  }

  return merged;
}

/** Appends annotated text nodes and term buttons to a parent element. */
export function appendAnnotated(parent, text, ctx) {
  const segments = annotate(text, ctx.matcher, {
    seen: ctx.seen || new Set(),
    skipCommon: ctx.skipCommon !== undefined ? ctx.skipCommon : true,
    terms: ctx.terms || {},
  });

  for (const seg of segments) {
    if (seg.term) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'term-link';
      btn.dataset.term = seg.term;
      btn.textContent = seg.s;
      parent.appendChild(btn);
    } else {
      parent.appendChild(document.createTextNode(seg.s));
    }
  }
}

/** Renders a type line with all matching terms highlighted. */
export function renderTypeLine(el, typeText, ctx) {
  el.replaceChildren();
  appendAnnotated(el, typeText, {
    matcher: ctx.matcher,
    terms: ctx.terms || {},
    seen: new Set(),
    skipCommon: false,
  });
}
