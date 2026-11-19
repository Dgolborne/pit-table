/**
 * Flesh and Blood playmat helpers for an overhead webcam view.
 * @module mat
 */

/** Normalized zone rectangles relative to the mat (top-left = top-left of mat). */
export const ZONES = {
  combat:   { x0: 0.015, y0: 0.000, x1: 0.985, y1: 0.110 },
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

/**
 * Map a normalized mat zone rect to normalized VIDEO coords via linear map
 * p = tl + (br - tl) * (u, v), then min/max so it works when the mat is upside down.
 * @param {{tl:[number,number], br:[number,number]}} mat
 * @param {{x0:number,y0:number,x1:number,y1:number}} zone
 * @returns {{x0:number,y0:number,x1:number,y1:number}}
 */
export function zoneToVideo(mat, zone) {
  const [tlx, tly] = mat.tl;
  const [brx, bry] = mat.br;
  const pts = [
    [zone.x0, zone.y0],
    [zone.x1, zone.y0],
    [zone.x0, zone.y1],
    [zone.x1, zone.y1],
  ].map(([u, v]) => [tlx + (brx - tlx) * u, tly + (bry - tly) * v]);
  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  return {
    x0: Math.min(...xs), y0: Math.min(...ys),
    x1: Math.max(...xs), y1: Math.max(...ys),
  };
}

/**
 * Center of a zone in normalized VIDEO coords.
 * @param {{tl:[number,number], br:[number,number]}} mat
 * @param {string} key
 * @returns {[number, number]}
 */
export function zoneCenter(mat, key) {
  const z = ZONES[key];
  if (!z) return [0.5, 0.5];
  const v = zoneToVideo(mat, z);
  return [(v.x0 + v.x1) / 2, (v.y0 + v.y1) / 2];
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

    for (const key of Object.keys(ZONES)) {
      const v = zoneToVideo(mat, ZONES[key]);
      const [x0, y0] = toPx(v.x0, v.y0);
      const [x1, y1] = toPx(v.x1, v.y1);
      const rx = Math.min(x0, x1), ry = Math.min(y0, y1);
      const rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
      const isHi = key === highlight;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', rx);
      rect.setAttribute('y', ry);
      rect.setAttribute('width', rw);
      rect.setAttribute('height', rh);
      if (isHi) {
        rect.setAttribute('stroke', '#a855f7');
        rect.setAttribute('stroke-width', '2');
        rect.setAttribute('fill', 'rgba(168,85,247,.12)');
      } else {
        rect.setAttribute('stroke', 'rgba(255,255,255,.35)');
        rect.setAttribute('stroke-width', '1');
        rect.setAttribute('stroke-dasharray', '4 3');
        rect.setAttribute('fill', 'none');
      }
      svg.appendChild(rect);

      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', rx + 3);
      label.setAttribute('y', ry + 11);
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
 * Interactive two-click mat calibration.
 * @param {HTMLElement} tileEl
 * @param {{isRotated: () => boolean, onDone?: (m:{tl:[number,number],br:[number,number]})=>void, onCancel?: ()=>void}} opts
 * @returns {() => void} cancel function
 */
export function calibrate(tileEl, { isRotated, onDone, onCancel }) {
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

  function setStep(n) {
    stepEl.textContent = n === 1
      ? 'Click the TOP-LEFT corner of your mat (Combat Chain side up)'
      : 'Click the BOTTOM-RIGHT corner';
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
    if (clicks.length === 1) { setStep(2); return; }
    done = true;
    const m = { tl: clicks[0], br: clicks[1] };
    saveMat(m);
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
    if (banner.parentNode) banner.parentNode.removeChild(banner);
  }

  return () => { if (!done) { done = true; cleanup(); if (onCancel) onCancel(); } };
}

/**
 * Watches the pitch zone and reports when a NEW card lands on top.
 */
export class PitchWatcher {
  /**
   * @param {{
   *   recognize: (nx:number, ny:number) => Promise<any|null>,
   *   cards: Array<{name:string, pitch?:number}>,
   *   onPitch: ({name:string, pitch:number, cardIndex:number}) => void,
   *   intervalMs?: number
   * }} opts
   */
  constructor({ recognize, cards, onPitch, intervalMs = 2500 }) {
    this.recognize = recognize;
    this.cards = cards;
    this.onPitch = onPitch;
    this.intervalMs = intervalMs;
    this.mat = null;
    this.active = false;
    this.timer = null;
    this.busy = false;
    this.lastStable = null;
    this.candidate = null;
    this.count = 0;
  }

  /** Start/stop the watch loop. */
  setActive(bool) {
    if (bool === this.active) return;
    this.active = bool;
    if (bool) {
      this.lastStable = null;
      this.candidate = null;
      this.count = 0;
      this._loop();
    } else {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    }
  }

  /** Set the mat calibration. @param {{tl:[number,number],br:[number,number]}} mat */
  setMat(mat) { this.mat = mat; }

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
      if (this.mat) {
        const [nx, ny] = zoneCenter(this.mat, 'pitch');
        const r = await this.recognize(nx, ny);
        let key;
        let pitchVal = 0;
        let top = null;
        if (r && r.results && r.results.length && (r.conf ?? 0) >= 0.25) {
          top = r.results[0];
          const card = this.cards[top.cardIndex];
          pitchVal = r.pitch?.pitch || (card && card.pitch) || 0;
          key = `${card ? card.name : '?'}|${pitchVal}|${top.image}`;
        } else {
          key = 'empty';
        }
        if (key === this.candidate) {
          this.count++;
        } else {
          this.candidate = key;
          this.count = 1;
        }
        if (this.count === 2 && key !== this.lastStable) {
          this.lastStable = key;
          if (key !== 'empty' && pitchVal > 0 && top) {
            const card = this.cards[top.cardIndex];
            this.onPitch({ name: card ? card.name : '?', pitch: pitchVal, cardIndex: top.cardIndex });
          }
        }
      }
    } catch (err) {
      console.warn('PitchWatcher tick error:', err);
    } finally {
      this.busy = false;
      this._loop();
    }
  }
}
