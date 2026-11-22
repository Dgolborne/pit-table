/**
 * Flesh and Blood playmat helpers for an overhead webcam view.
 * @module mat
 */

/** Normalized zone rectangles relative to the mat (top-left = top-left of mat). */
export const ZONES = {
  // Banner strip + the open area under it (cards are taller than the printed strip).
  combat:   { x0: 0.137, y0: 0.000, x1: 0.861, y1: 0.415 },
  head:     { x0: 0.012, y0: 0.137, x1: 0.124, y1: 0.395 },
  chest:    { x0: 0.012, y0: 0.423, x1: 0.124, y1: 0.681 },
  legs:     { x0: 0.012, y0: 0.709, x1: 0.124, y1: 0.967 },
  arms:     { x0: 0.137, y0: 0.423, x1: 0.247, y1: 0.681 },
  weaponL:  { x0: 0.322, y0: 0.423, x1: 0.430, y1: 0.681 },
  hero:     { x0: 0.445, y0: 0.423, x1: 0.552, y1: 0.681 },
  weaponR:  { x0: 0.567, y0: 0.423, x1: 0.675, y1: 0.681 },
  pitch:    { x0: 0.749, y0: 0.423, x1: 0.861, y1: 0.681 },
  deck:     { x0: 0.874, y0: 0.423, x1: 0.987, y1: 0.681 },
  graveyard:{ x0: 0.874, y0: 0.137, x1: 0.987, y1: 0.395 },
  arsenal:  { x0: 0.445, y0: 0.709, x1: 0.552, y1: 0.967 },
  banished: { x0: 0.874, y0: 0.709, x1: 0.987, y1: 0.967 },
};

/** Display names for zones (weaponL/weaponR -> 'Weapon'). */
export const ZONE_LABELS = {
  combat: 'Combat Chain',
  head: 'Head',
  chest: 'Chest',
  legs: 'Legs',
  arms: 'Arms',
  weaponL: 'Weapon',
  hero: 'Hero',
  weaponR: 'Weapon',
  pitch: 'Pitch',
  deck: 'Deck',
  graveyard: 'Graveyard',
  arsenal: 'Arsenal',
  banished: 'Banished',
};

const LS_KEY = 'pit:mat';

/**
 * Return the quad for a mat, falling back to axis-aligned from tl/br.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @returns {[number,number][]}
 */
export function matQuad(mat) {
  if (mat.quad && Array.isArray(mat.quad) && mat.quad.length === 4 &&
      mat.quad.every(p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
    return mat.quad;
  }
  const [tlx, tly] = mat.tl;
  const [brx, bry] = mat.br;
  return [[tlx, tly], [brx, tly], [brx, bry], [tlx, bry]];
}

/**
 * Compute a homography from the unit square to quad q.
 * @param {[number,number][]} q - four corners TL, TR, BR, BL
 * @returns {(u:number, v:number) => [number,number]}
 */
export function squareToQuad(q) {
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) > 1e-12) {
      g = (sx * dy2 - dx2 * sy) / den;
      h = (dx1 * sy - sx * dy1) / den;
    }
  }
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, c = x0;
  const d = y1 - y0 + g * y1, e = y3 - y0 + h * y3, f = y0;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
  };
}

/**
 * Map normalized mat coords to normalized video coords.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @param {number} u
 * @param {number} v
 * @returns {[number,number]}
 */
export function matToVideo(mat, u, v) {
  return squareToQuad(matQuad(mat))(u, v);
}

/**
 * Map a zone rect to its four video-space corners.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @param {{x0:number,y0:number,x1:number,y1:number}} zone
 * @returns {[number,number][]}
 */
export function zoneQuad(mat, zone) {
  const map = squareToQuad(matQuad(mat));
  return [
    map(zone.x0, zone.y0),
    map(zone.x1, zone.y0),
    map(zone.x1, zone.y1),
    map(zone.x0, zone.y1),
  ];
}

/**
 * Check whether a mat object has a valid quad.
 * @param {any} m
 * @returns {boolean}
 */
export function isQuadMat(m) {
  if (!m || !Array.isArray(m.quad) || m.quad.length !== 4) return false;
  return m.quad.every(p => Array.isArray(p) && p.length === 2 &&
    Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1);
}

/**
 * Load the stored mat calibration.
 * @returns {{tl:[number,number], br:[number,number]}|null}
 */
export function loadMat() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const m = JSON.parse(raw);
    if (m && Array.isArray(m.tl) && Array.isArray(m.br)) return m;
    return null;
  } catch {
    return null;
  }
}

/**
 * Persist the mat calibration.
 * @param {{tl:[number,number], br:[number,number]}} m
 */
export function saveMat(m) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(m)); } catch {}
}

/** Remove the stored mat calibration. */
export function clearMat() {
  try { localStorage.removeItem(LS_KEY); } catch {}
}

const SPOT_KEY = 'pit:pitchspot';
/** Stored pitch-pile point in normalized video coords ([x, y] or [x, y, cardWidth]), or null. @returns {[number,number]|[number,number,number]|null} */
export function loadPitchSpot() {
  try { const p = JSON.parse(localStorage.getItem(SPOT_KEY) || 'null'); return Array.isArray(p) && (p.length === 2 || p.length === 3) ? p : null; } catch { return null; }
}
export function savePitchSpot(p) { try { localStorage.setItem(SPOT_KEY, JSON.stringify(p)); } catch {} }
export function clearPitchSpot() { try { localStorage.removeItem(SPOT_KEY); } catch {} }

/**
 * Map a normalized mat zone rect to a bounding box in normalized VIDEO coords.
 * Perspective-aware: uses the homography from matQuad, then min/max.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @param {{x0:number,y0:number,x1:number,y1:number}} zone
 * @returns {{x0:number,y0:number,x1:number,y1:number}}
 */
export function zoneToVideo(mat, zone) {
  const pts = zoneQuad(mat, zone);
  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  return {
    x0: Math.min(...xs), y0: Math.min(...ys),
    x1: Math.max(...xs), y1: Math.max(...ys),
  };
}

/**
 * Center of a zone in normalized VIDEO coords.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @param {string} key
 * @returns {[number, number]}
 */
export function zoneCenter(mat, key) {
  const z = ZONES[key];
  if (!z) return [0.5, 0.5];
  return matToVideo(mat, (z.x0 + z.x1) / 2, (z.y0 + z.y1) / 2);
}

/**
 * Horizontal width of a zone in normalized video x at the vertical midpoint.
 * @param {{tl:[number,number], br:[number,number], quad?:[number,number][]}} mat
 * @param {string} key
 * @returns {number}
 */
export function zoneWidthNorm(mat, key) {
  const z = ZONES[key];
  if (!z) return 0;
  const ym = (z.y0 + z.y1) / 2;
  const [x0] = matToVideo(mat, z.x0, ym);
  const [x1] = matToVideo(mat, z.x1, ym);
  return Math.abs(x1 - x0);
}

/**
 * Compute the displayed video content rect within an element using object-fit: contain.
 * @param {HTMLElement} el
 * @param {number} vw
 * @param {number} vh
 * @returns {{x:number,y:number,w:number,h:number}}
 */
function contentRect(el, vw, vh) {
  const ew = el.clientWidth || 1;
  const eh = el.clientHeight || 1;
  if (!vw || !vh) return { x: 0, y: 0, w: ew, h: eh };
  const scale = Math.min(ew / vw, eh / vh);
  const w = vw * scale;
  const h = vh * scale;
  return { x: (ew - w) / 2, y: (eh - h) / 2, w, h };
}

/**
 * Convert client coords to normalized video coords (contain math + rotation).
 * @param {HTMLElement} el
 * @param {number} vw
 * @param {number} vh
 * @param {boolean} rotated
 * @param {number} clientX
 * @param {number} clientY
 * @returns {[number,number]|null} null if outside content
 */
function clientToVideoNorm(el, vw, vh, rotated, clientX, clientY) {
  const r = el.getBoundingClientRect();
  const px = clientX - r.left;
  const py = clientY - r.top;
  const c = contentRect(el, vw, vh);
  if (px < c.x || px > c.x + c.w || py < c.y || py > c.y + c.h) return null;
  let nx = (px - c.x) / c.w;
  let ny = (py - c.y) / c.h;
  if (rotated) { nx = 1 - nx; ny = 1 - ny; }
  return [nx, ny];
}

/**
 * SVG overlay that draws mat zones on top of the video tile.
 */
export class MatOverlay {
  /**
   * @param {HTMLElement} tileEl
   * @param {{isRotated: () => boolean}} opts
   */
  constructor(tileEl, { isRotated }) {
    this.tileEl = tileEl;
    this.isRotated = isRotated;
    let svg = tileEl.querySelector('svg.mat-overlay');
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'mat-overlay');
      svg.style.position = 'absolute';
      svg.style.inset = '0';
      svg.style.width = '100%';
      svg.style.height = '100%';
      svg.style.pointerEvents = 'none';
      svg.style.zIndex = '2';
      tileEl.appendChild(svg);
    }
    this.svg = svg;
  }

  /**
   * Draw all zones, highlighting one.
   * @param {{tl:[number,number], br:[number,number]}} mat
   * @param {{highlight?: string, show?: boolean}} [opts]
   */
  draw(mat, { highlight = 'pitch', show = true } = {}) {
    const svg = this.svg;
    if (!show) { this.hide(); return; }
    const video = this.tileEl.querySelector('video');
    const vw = video ? (video.videoWidth || 0) : 0;
    const vh = video ? (video.videoHeight || 0) : 0;
    const ew = this.tileEl.clientWidth || 1;
    const eh = this.tileEl.clientHeight || 1;
    svg.setAttribute('viewBox', `0 0 ${ew} ${eh}`);
    svg.innerHTML = '';
    const c = contentRect(this.tileEl, vw, vh);
    const rotated = this.isRotated();

    /** Convert normalized video coords to element px. */
    const toPx = (nx, ny) => {
      let x = nx, y = ny;
      if (rotated) { x = 1 - x; y = 1 - y; }
      return [c.x + x * c.w, c.y + y * c.h];
    };

    // Mat outline polygon
    const matPts = matQuad(mat).map(([nx, ny]) => toPx(nx, ny));
    const matOutline = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    matOutline.setAttribute('points', matPts.map(p => p[0] + ',' + p[1]).join(' '));
    matOutline.setAttribute('stroke', 'rgba(250,204,21,.8)');
    matOutline.setAttribute('stroke-width', '2');
    matOutline.setAttribute('fill', 'none');
    svg.appendChild(matOutline);

    for (const key of Object.keys(ZONES)) {
      const pts = zoneQuad(mat, ZONES[key]).map(([nx, ny]) => toPx(nx, ny));
      const isHi = key === highlight;
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', pts.map(p => p[0] + ',' + p[1]).join(' '));
      if (isHi) {
        poly.setAttribute('stroke', '#a855f7');
        poly.setAttribute('stroke-width', '2');
        poly.setAttribute('fill', 'rgba(168,85,247,.12)');
      } else {
        poly.setAttribute('stroke', 'rgba(255,255,255,.35)');
        poly.setAttribute('stroke-width', '1');
        poly.setAttribute('stroke-dasharray', '4 3');
        poly.setAttribute('fill', 'none');
      }
      svg.appendChild(poly);

      const minX = Math.min(...pts.map(p => p[0]));
      const minY = Math.min(...pts.map(p => p[1]));
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', minX + 3);
      label.setAttribute('y', minY + 11);
      label.setAttribute('font-size', '10px');
      label.setAttribute('fill', 'white');
      label.setAttribute('opacity', '.7');
      label.textContent = ZONE_LABELS[key] || key;
      svg.appendChild(label);
    }
  }

  /** Clear the overlay. */
  hide() { this.svg.innerHTML = ''; }
}

/**
 * Interactive four-click mat calibration (TL, TR, BR, BL corners).
 * @param {HTMLElement} tileEl
 * @param {{isRotated: () => boolean, onDone?: (m:{tl:[number,number],br:[number,number],quad:[number,number][]})=>void, onCancel?: ()=>void}} opts
 * @returns {() => void} cancel function
 */
export function calibrate(tileEl, { isRotated, onDone, onCancel, save = true }) {
  tileEl.querySelectorAll('.calib-banner').forEach((b) => b._cancel?.()); // starting again cancels a stuck pick
  const banner = document.createElement('div');
  banner.className = 'calib-banner';
  Object.assign(banner.style, {
    position: 'absolute', top: '12px', left: '50%', transform: 'translateX(-50%)',
    zIndex: '5', padding: '10px 16px', borderRadius: '8px',
    background: 'rgba(17,24,39,.9)', color: '#fff', fontSize: '13px',
    fontFamily: 'system-ui, sans-serif', textAlign: 'center', pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0,0,0,.4)', maxWidth: '80%',
  });
  const stepEl = document.createElement('div');
  banner.appendChild(stepEl);
  tileEl.appendChild(banner);

  let clicks = [];
  let done = false;
  const dots = [];

  function setStep(n) {
    const texts = {
      1: 'Click the TOP-LEFT corner of your mat (Combat Chain edge is the top)',
      2: 'Click the TOP-RIGHT corner',
      3: 'Click the BOTTOM-RIGHT corner',
      4: 'Click the BOTTOM-LEFT corner',
    };
    stepEl.textContent = `Step ${n}/4: ${texts[n]}`;
  }
  setStep(1);

  const video = tileEl.querySelector('video');

  function onClick(e) {
    if (done || !video) return;
    e.stopPropagation();
    e.preventDefault();
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    const p = clientToVideoNorm(tileEl, vw, vh, isRotated(), e.clientX, e.clientY);
    if (!p) return;
    clicks.push(p);

    // Add marker dot
    const r = tileEl.getBoundingClientRect();
    const c = contentRect(tileEl, vw, vh);
    let nx = p[0], ny = p[1];
    if (isRotated()) { nx = 1 - nx; ny = 1 - ny; }
    const px = c.x + nx * c.w;
    const py = c.y + ny * c.h;
    const dot = document.createElement('div');
    dot.className = 'calib-dot';
    Object.assign(dot.style, {
      position: 'absolute', width: '10px', height: '10px', borderRadius: '50%',
      background: '#facc15', border: '2px solid #111',
      left: (px - 5) + 'px', top: (py - 5) + 'px',
      zIndex: '6', pointerEvents: 'none',
    });
    tileEl.appendChild(dot);
    dots.push(dot);

    if (clicks.length < 4) { setStep(clicks.length + 1); return; }
    done = true;
    const m = { tl: clicks[0], br: clicks[2], quad: clicks.slice(0, 4) };
    if (save) saveMat(m);
    cleanup();
    if (onDone) onDone(m);
  }

  function onKey(e) {
    if (e.key === 'Escape' && !done) {
      done = true;
      cleanup();
      if (onCancel) onCancel();
    }
  }

  video.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey);

  function cleanup() {
    video.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey);
    for (const d of dots) { if (d.parentNode) d.parentNode.removeChild(d); }
    dots.length = 0;
    if (banner.parentNode) banner.parentNode.removeChild(banner);
  }

  const cancel = () => { if (!done) { done = true; cleanup(); if (onCancel) onCancel(); } };
  // Phones have no Esc key: Cancel button on the banner.
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'calib-cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); cancel(); });
  banner.appendChild(cancelBtn);
  banner._cancel = cancel;
  return cancel;
}

/**
 * Interactive single-click point picker.
 * @param {HTMLElement} tileEl
 * @param {{isRotated: () => boolean, prompt?: string, onDone?: ([number,number])=>void, onCancel?: ()=>void}} opts
 * @returns {() => void} cancel function
 */
export function pickPoint(tileEl, { isRotated, prompt, onDone, onCancel }) {
  tileEl.querySelectorAll('.calib-banner').forEach((b) => b._cancel?.()); // starting again cancels a stuck pick
  const banner = document.createElement('div');
  banner.className = 'calib-banner';
  Object.assign(banner.style, {
    position: 'absolute', top: '12px', left: '50%', transform: 'translateX(-50%)',
    zIndex: '5', padding: '10px 16px', borderRadius: '8px',
    background: 'rgba(17,24,39,.9)', color: '#fff', fontSize: '13px',
    fontFamily: 'system-ui, sans-serif', textAlign: 'center', pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0,0,0,.4)', maxWidth: '80%',
  });
  const stepEl = document.createElement('div');
  banner.appendChild(stepEl);
  tileEl.appendChild(banner);

  let done = false;
  stepEl.textContent = prompt || 'Click the centre of your pitch pile (Esc to cancel)';

  const video = tileEl.querySelector('video');

  function onClick(e) {
    if (done || !video) return;
    e.stopPropagation();
    e.preventDefault();
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    const p = clientToVideoNorm(tileEl, vw, vh, isRotated(), e.clientX, e.clientY);
    if (!p) return;
    done = true;
    cleanup();
    if (onDone) onDone([Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1]))]);
  }

  function onKey(e) {
    if (e.key === 'Escape' && !done) {
      done = true;
      cleanup();
      if (onCancel) onCancel();
    }
  }

  video.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey);

  function cleanup() {
    video.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey);
    if (banner.parentNode) banner.parentNode.removeChild(banner);
  }

  const cancel = () => { if (!done) { done = true; cleanup(); if (onCancel) onCancel(); } };
  // Phones have no Esc key: Cancel button on the banner.
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'calib-cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); cancel(); });
  banner.appendChild(cancelBtn);
  banner._cancel = cancel;
  return cancel;
}

/**
 * Pure function implementing the pitch stack rules.
 * @param {Array<{key:string, name:string, pitch:number}>} stack
 * @param {string|{key:string, name:string, pitch:number}} obs - 'empty' or observation object
 * @returns {Array<{key:string, name:string, pitch:number}>} new stack array
 */
export function applyStackObservation(stack, obs) {
  if (obs === 'empty') return [];

  const s = [...stack];
  const topIdx = s.length - 1;

  // If the second-to-top card matches, pop the top (card taken back)
  if (s.length >= 2 && s[topIdx - 1].key === obs.key) {
    s.pop();
    return s;
  }

  // If the current top matches, do nothing
  if (s.length > 0 && s[topIdx].key === obs.key) {
    return s;
  }

  // If a deeper entry has that key, truncate to that entry
  const deepIdx = s.findIndex(entry => entry.key === obs.key);
  if (deepIdx !== -1) {
    s.length = deepIdx + 1;
    return s;
  }

  // Otherwise push the new card
  s.push({ key: obs.key, name: obs.name, pitch: obs.pitch });
  return s;
}

/**
 * Derives a player's resources from what is currently on their mat.
 */
export function pickCard(tileEl, { isRotated, onDone, onCancel }) {
  tileEl.querySelectorAll('.calib-banner').forEach((b) => b._cancel?.());
  const banner = document.createElement('div');
  banner.className = 'calib-banner';
  Object.assign(banner.style, {
    position: 'absolute', top: '12px', left: '50%', transform: 'translateX(-50%)',
    zIndex: '5', padding: '10px 16px', borderRadius: '8px',
    background: 'rgba(17,24,39,.9)', color: '#fff', fontSize: '13px',
    fontFamily: 'system-ui, sans-serif', textAlign: 'center', pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0,0,0,.4)', maxWidth: '80%',
  });
  const stepEl = document.createElement('div');
  banner.appendChild(stepEl);
  tileEl.appendChild(banner);

  let clicks = [];
  let done = false;
  const dots = [];

  function setStep(n) {
    const texts = {
      1: 'Click the TOP-LEFT corner of the top card on your pitch pile',
      2: 'Click its BOTTOM-RIGHT corner',
    };
    stepEl.textContent = `Step ${n}/2: ${texts[n]}`;
  }
  setStep(1);

  const video = tileEl.querySelector('video');

  function onClick(e) {
    if (done || !video) return;
    e.stopPropagation();
    e.preventDefault();
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    const p = clientToVideoNorm(tileEl, vw, vh, isRotated(), e.clientX, e.clientY);
    if (!p) return;
    clicks.push(p);

    const r = tileEl.getBoundingClientRect();
    const c = contentRect(tileEl, vw, vh);
    let nx = p[0], ny = p[1];
    if (isRotated()) { nx = 1 - nx; ny = 1 - ny; }
    const px = c.x + nx * c.w;
    const py = c.y + ny * c.h;
    const dot = document.createElement('div');
    dot.className = 'calib-dot';
    Object.assign(dot.style, {
      position: 'absolute', width: '10px', height: '10px', borderRadius: '50%',
      background: '#facc15', border: '2px solid #111',
      left: (px - 5) + 'px', top: (py - 5) + 'px',
      zIndex: '6', pointerEvents: 'none',
    });
    tileEl.appendChild(dot);
    dots.push(dot);

    if (clicks.length < 2) { setStep(clicks.length + 1); return; }
    done = true;
    const a = clicks[0];
    const b = clicks[1];
    let result = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0])];
    if (result[2] < 0.01 || result[2] > 0.5) {
      result = [result[0], result[1]];
    }
    cleanup();
    if (onDone) onDone(result);
  }

  function onKey(e) {
    if (e.key === 'Escape' && !done) {
      done = true;
      cleanup();
      if (onCancel) onCancel();
    }
  }

  video.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey);

  function cleanup() {
    video.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey);
    for (const d of dots) { if (d.parentNode) d.parentNode.removeChild(d); }
    dots.length = 0;
    if (banner.parentNode) banner.parentNode.removeChild(banner);
  }

  const cancel = () => { if (!done) { done = true; cleanup(); if (onCancel) onCancel(); } };
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'calib-cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); cancel(); });
  banner.appendChild(cancelBtn);
  banner._cancel = cancel;
  return cancel;
}

export class ZoneTracker {
  /**
   * @param {{
   *   recognize: (nx:number, ny:number) => Promise<any|null>,
   *   scan: (rectNorm:{x0:number,y0:number,x1:number,y1:number}) => Promise<any|null>,
   *   cards: Array<{name:string, pitch?:number, cost?:number}>,
   *   onState: ({gen:number, used:number, pitchStack:Array<{name:string,pitch:number}>, chain:Array<{name:string,cost:number}>}) => void,
   *   intervalMs?: number
   * }} opts
   */
  constructor({ recognize, scan, cards, onState, intervalMs = 2000 }) {
    this.recognize = recognize;
    this.scan = scan;
    this.cards = cards;
    this.onState = onState;
    this.intervalMs = intervalMs;
    this.mat = null;
    this.pitchSpot = null;
    this.active = false;
    this.timer = null;
    this.busy = false;

    // Pitch stack state
    this.pitchStack = [];
    this.lastPitchObs = null;
    this.candidatePitchObs = null;
    this.pitchCount = 0;

    // Combat chain state
    this.chain = [];
    this.lastChainKey = null;
    this.candidateChainKey = null;
    this.chainCount = 0;

    // Emission tracking
    this.lastEmitted = null;
    this.onTick = null;
    this.lastSeen = null;
  }

  /** Set the mat calibration. @param {{tl:[number,number],br:[number,number]}} mat */
  setMat(mat) { this.mat = mat; }

  /** Pitch pile point when the mat is not calibrated. @param {[number,number]|null} p */
  setPitchSpot(p) { this.pitchSpot = p; }

  /** Start/stop the watch loop. */
  setActive(bool) {
    if (bool === this.active) return;
    this.active = bool;
    if (bool) {
      // Reset all state on activation
      this.pitchStack = [];
      this.lastPitchObs = null;
      this.candidatePitchObs = null;
      this.pitchCount = 0;
      this.chain = [];
      this.lastChainKey = null;
      this.candidateChainKey = null;
      this.chainCount = 0;
      this.lastEmitted = null;
      this._loop();
    } else {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    }
  }

  /** Stop watching and clear timers. */
  stop() { this.setActive(false); }

  /** Internal loop scheduler. */
  _loop() {
    if (!this.active) return;
    this.timer = setTimeout(() => this._tick(), this.intervalMs);
  }

  /** Single recognition tick (never runs concurrently). */
  async _tick() {
    if (!this.active || this.busy) return;
    this.busy = true;
    try {
      if (this.mat || this.pitchSpot) {
        // --- Pitch zone: recognize top card (calibrated mat zone, else the tapped pitch spot) ---
        const [nx, ny] = this.mat ? zoneCenter(this.mat, 'pitch') : this.pitchSpot;
        const r = await this.recognize(nx, ny);
        this.lastSeen = (r && r.results && r.results.length) ? { name: this.cards[r.results[0].cardIndex]?.name || '?', conf: r.conf ?? 0, at: Date.now() } : { name: null, conf: 0, at: Date.now() };
        try { this.onTick?.(this.lastSeen); } catch {}

        let pitchObs;
        if (!r || !r.results || r.results.length === 0 || (r.conf ?? 0) < 0.25) {
          pitchObs = 'empty';
        } else {
          const top = r.results[0];
          const card = this.cards[top.cardIndex];
          const pitchVal = r.pitch?.pitch || (card && card.pitch) || 0;
          const name = card ? card.name : '?';
          const key = `${name}|${pitchVal}|${top.image}`;
          pitchObs = { key, name, pitch: pitchVal };
        }

        // Debounce pitch observation
        if (pitchObs === this.candidatePitchObs || (pitchObs && this.candidatePitchObs && typeof pitchObs === 'object' && typeof this.candidatePitchObs === 'object' && pitchObs.key === this.candidatePitchObs.key)) {
          this.pitchCount++;
        } else {
          this.candidatePitchObs = pitchObs;
          this.pitchCount = 1;
        }

        if (this.pitchCount >= 2) {
          const stablePitchObs = this.candidatePitchObs;
          if (stablePitchObs !== this.lastPitchObs) {
            this.lastPitchObs = stablePitchObs;
            this.pitchStack = applyStackObservation(this.pitchStack, stablePitchObs);
          }
        }

        // --- Combat chain: scan all cards ---
        const s = this.mat ? await this.scan(zoneToVideo(this.mat, ZONES.combat)) : null;

        let chainEntries = [];
        if (s && s.cards) {
          for (const c of s.cards) {
            if ((c.conf ?? 0) >= 0.25) {
              const card = this.cards[c.cardIndex];
              const name = card ? card.name : '?';
              const cost = (card && card.cost != null) ? card.cost : 0;
              chainEntries.push({ name, cost });
            }
          }
        }
        // Sort for stable comparison
        chainEntries.sort((a, b) => {
          const ka = `${a.name}|${a.cost}`;
          const kb = `${b.name}|${b.cost}`;
          return ka < kb ? -1 : ka > kb ? 1 : 0;
        });
        const chainKey = chainEntries.map(e => `${e.name}|${e.cost}`).join(',');

        // Debounce chain observation
        if (chainKey === this.candidateChainKey) {
          this.chainCount++;
        } else {
          this.candidateChainKey = chainKey;
          this.chainCount = 1;
        }

        if (this.chainCount >= 2) {
          const stableChainKey = this.candidateChainKey;
          if (stableChainKey !== this.lastChainKey) {
            this.lastChainKey = stableChainKey;
            // Rebuild chain from the sorted entries
            this.chain = chainEntries.map(e => ({ name: e.name, cost: e.cost }));
          }
        }

        // --- Derive state and emit if changed ---
        const gen = this.pitchStack.reduce((sum, entry) => sum + (entry.pitch || 0), 0);
        const used = this.chain.reduce((sum, entry) => sum + (entry.cost || 0), 0);
        const pitchStackOut = this.pitchStack.map(e => ({ name: e.name, pitch: e.pitch }));
        const chainOut = this.chain.map(e => ({ name: e.name, cost: e.cost }));

        const stateObj = { gen, used, pitchStack: pitchStackOut, chain: chainOut };
        const stateJson = JSON.stringify(stateObj);

        if (this.lastEmitted === null || stateJson !== this.lastEmitted) {
          this.lastEmitted = stateJson;
          this.onState({ gen, used, pitchStack: pitchStackOut, chain: chainOut });
        }
      }
    } catch (err) {
      console.warn('ZoneTracker tick error:', err);
    } finally {
      this.busy = false;
      this._loop();
    }
  }
}

/** Backwards-compat alias. */
export const PitchWatcher = ZoneTracker;
