// public/js/tile-layer.js

const SVG_NS = 'http://www.w3.org/2000/svg';
const FADE_MS = 4000;
const PING_MS = 1500;
const SEND_MS = 80;
const MIN_STEP = 0.004;
const MAX_PTS_MSG = 64;
const MAX_PTS_STROKE = 600;
const MAX_MSGS_PER_SEC = 40;
const MAX_COUNTERS = 24;
const V_MIN = -99;
const V_MAX = 999;
const LABEL_MAX = 24;
const TAP_MOVE = 0.012;
const COMMIT_DEBOUNCE_MS = 60;
const RESYNC_MS = 8000;
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Generate a random id of the given length using [a-z0-9]. */
function genId(len = 8) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let s = '';
  for (let i = 0; i < len; i++) s += ID_CHARS[arr[i] % 36];
  return s;
}

/** Clamp a number between min and max inclusive. */
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** Returns true when p is an array of two finite numbers in [0,1]. */
export function validPoint(p) {
  if (!Array.isArray(p) || p.length !== 2) return false;
  return Number.isFinite(p[0]) && Number.isFinite(p[1])
    && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
}

/** Returns a cleaned counter object or null if invalid. */
export function validCounter(c) {
  if (!c || typeof c !== 'object') return null;
  if (typeof c.id !== 'string' || !/^[a-z0-9]{1,12}$/.test(c.id)) return null;
  if (!Number.isFinite(c.x) || c.x < 0 || c.x > 1) return null;
  if (!Number.isFinite(c.y) || c.y < 0 || c.y > 1) return null;
  const v = Number.isInteger(c.v) ? c.v : Math.round(Number(c.v));
  if (!Number.isFinite(v) || v < V_MIN || v > V_MAX) return null;
  let label = '';
  if (typeof c.label === 'string') label = c.label.slice(0, LABEL_MAX);
  return { id: c.id, x: c.x, y: c.y, v, label };
}

/** Overlay layer for ink strokes and counters on a player camera tile. */
export class TileLayer {
  /** Create a TileLayer with the given option bag. */
  constructor(opts) {
    this.opts = opts;
    this.tool = null;
    this.layers = new Map();
    this.counters = new Map();
    this.strokes = new Map();
    this.rate = new Map();
    this._commitTimers = new Map();
    this._onResize = () => { for (const pid of this.layers.keys()) this.renderCounters(pid); };
    window.addEventListener('resize', this._onResize);
    // Counters are owner-authoritative: repeat my list now and then so a peer that missed a message (reconnect) catches up.
    this._resync = setInterval(() => this.resync(), RESYNC_MS);
  }

  /** Attach overlay to a tile element; removes previous layer if present. */
  attach(tileEl, tilePid) {
    const old = tileEl.querySelector('.tl-layer');
    if (old) old.remove();

    const root = document.createElement('div');
    root.className = 'tl-layer';
    root.dataset.pid = tilePid;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'tl-ink');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');

    const box = document.createElement('div');
    box.className = 'tl-counters';

    root.appendChild(svg);
    root.appendChild(box);

    const recogBox = tileEl.querySelector('.recog-box');
    if (recogBox && recogBox.nextSibling) {
      tileEl.insertBefore(root, recogBox.nextSibling);
    } else if (recogBox) {
      recogBox.after(root);
    } else {
      tileEl.appendChild(root);
    }

    const video = tileEl.querySelector('video');
    this.layers.set(tilePid, { root, svg, box, video });

    root.addEventListener('pointerdown', this._onPointerDown.bind(this, tilePid));
    root.addEventListener('pointermove', this._onPointerMove.bind(this, tilePid));
    root.addEventListener('pointerup', this._onPointerUp.bind(this, tilePid));
    root.addEventListener('pointercancel', this._onPointerUp.bind(this, tilePid));

    if (video) {
      video.addEventListener('loadedmetadata', () => this.renderCounters(tilePid));
      video.addEventListener('resize', () => this.renderCounters(tilePid));
    }

    this.renderCounters(tilePid);

    const seat = this.opts.seatPid();
    if (seat && seat === tilePid) {
      this._loadSavedCounters(tilePid);
    }
  }

  /** Remove layers for tiles not in the given pid list. */
  prune(pids) {
    const keep = new Set(pids);
    for (const [pid, layer] of this.layers) {
      if (!keep.has(pid)) {
        layer.root.remove();
        this.layers.delete(pid);
        this.counters.delete(pid);
      }
    }
  }

  /** Set the active tool and toggle document classes. */
  setTool(tool) {
    this.tool = tool;
    const html = document.documentElement;
    html.classList.toggle('tl-tool-draw', tool === 'draw');
    html.classList.toggle('tl-tool-counter', tool === 'counter');
  }

  /** Return the currently active tool. */
  getTool() { return this.tool; }

  /** Convert a pointer event to normalised video coordinates, or null if outside picture. */
  norm(e, layer) {
    const rootRect = layer.root.getBoundingClientRect();
    const vid = layer.video;
    let picLeft, picTop, picW, picH;

    if (vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
      const vRect = vid.getBoundingClientRect();
      const elW = vRect.width, elH = vRect.height;
      const vw = vid.videoWidth, vh = vid.videoHeight;
      const scale = Math.min(elW / vw, elH / vh);
      const cw = vw * scale, ch = vh * scale;
      const offX = (elW - cw) / 2, offY = (elH - ch) / 2;
      picLeft = vRect.left + offX;
      picTop = vRect.top + offY;
      picW = cw;
      picH = ch;
    } else {
      picLeft = rootRect.left;
      picTop = rootRect.top;
      picW = rootRect.width;
      picH = rootRect.height;
    }

    if (picW === 0 || picH === 0) return null;

    const x = e.clientX - picLeft;
    const y = e.clientY - picTop;
    if (x < 0 || x > picW || y < 0 || y > picH) return null;

    let nx = x / picW, ny = y / picH;
    if (this.opts.isRotated(layer.root.dataset.pid)) {
      nx = 1 - nx;
      ny = 1 - ny;
    }
    return { x: nx, y: ny };
  }

  /** Convert normalised coordinates to pixel position relative to the layer root. */
  px(layer, x, y) {
    const rootRect = layer.root.getBoundingClientRect();
    const vid = layer.video;
    let picLeft, picTop, picW, picH;

    if (vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
      const vRect = vid.getBoundingClientRect();
      const elW = vRect.width, elH = vRect.height;
      const vw = vid.videoWidth, vh = vid.videoHeight;
      const scale = Math.min(elW / vw, elH / vh);
      const cw = vw * scale, ch = vh * scale;
      const offX = (elW - cw) / 2, offY = (elH - ch) / 2;
      picLeft = vRect.left + offX;
      picTop = vRect.top + offY;
      picW = cw;
      picH = ch;
    } else {
      picLeft = rootRect.left;
      picTop = rootRect.top;
      picW = rootRect.width;
      picH = rootRect.height;
    }

    let dx = x, dy = y;
    if (this.opts.isRotated(layer.root.dataset.pid)) {
      dx = 1 - dx;
      dy = 1 - dy;
    }
    return {
      x: (picLeft - rootRect.left) + dx * picW,
      y: (picTop - rootRect.top) + dy * picH,
    };
  }

  /** Handle pointerdown for ink drawing or counter placement. */
  _onPointerDown(tilePid, e) {
    if (this.opts.blocked()) return;
    if (e.target.closest('.tl-counter')) return;
    const layer = this.layers.get(tilePid);
    if (!layer) return;

    if (this.tool === 'draw') {
      e.preventDefault();
      const n = this.norm(e, layer);
      if (!n) return;
      layer.root.setPointerCapture(e.pointerId);
      const colour = this.opts.colourOf(this.opts.seatPid()) || '#ffffff';
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('class', 'tl-stroke');
      path.setAttribute('stroke', colour);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-width', '3');
      layer.svg.appendChild(path);
      this._activeStroke = {
        id: genId(), tile: tilePid, pts: [n], sent: 0, moved: 0,
        path, colour, lastSend: 0, pointerId: e.pointerId,
      };
    } else if (this.tool === 'counter') {
      const seat = this.opts.seatPid();
      if (!seat || seat !== tilePid) {
        this.opts.toast('Counters go on your own cards only');
        return;
      }
      const n = this.norm(e, layer);
      if (!n) return;
      const list = this.counters.get(tilePid) || [];
      if (list.length >= MAX_COUNTERS) {
        this.opts.toast('Counter limit reached');
        return;
      }
      list.push({ id: genId(), x: n.x, y: n.y, v: 1, label: '' });
      this.counters.set(tilePid, list);
      this.commit(tilePid);
    }
  }

  /** Handle pointermove for ink stroke continuation. */
  _onPointerMove(tilePid, e) {
    const s = this._activeStroke;
    if (!s || s.tile !== tilePid || e.pointerId !== s.pointerId) return;
    const layer = this.layers.get(tilePid);
    if (!layer) return;
    const n = this.norm(e, layer);
    if (!n) return;

    const last = s.pts[s.pts.length - 1];
    const dx = n.x - last.x, dy = n.y - last.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < MIN_STEP) return;
    if (s.pts.length >= MAX_PTS_STROKE) return;

    s.moved += dist;
    s.pts.push(n);
    this._updatePath(s, layer);

    const now = Date.now();
    if (now - s.lastSend >= SEND_MS) {
      s.lastSend = now;
      const unsent = s.pts.slice(s.sent, s.sent + MAX_PTS_MSG);
      if (unsent.length > 0) {
        this.opts.broadcast({
          t: 'ink', tile: tilePid, id: s.id,
          pts: unsent.map(p => [p.x, p.y]), end: false,
        });
        s.sent += unsent.length;
      }
    }
  }

  /** Handle pointerup/cancel: finish stroke or convert to ping. */
  _onPointerUp(tilePid, e) {
    const s = this._activeStroke;
    if (!s || s.tile !== tilePid || e.pointerId !== s.pointerId) return;
    const layer = this.layers.get(tilePid);
    if (!layer) return;

    if (s.moved < TAP_MOVE) {
      s.path.remove();
      this._showPing(layer, s.pts[0], s.colour);
      this.opts.broadcast({
        t: 'ink', tile: tilePid, id: s.id,
        pts: [[s.pts[0].x, s.pts[0].y]], ping: true, end: true,
      });
    } else {
      const unsent = s.pts.slice(s.sent);
      if (unsent.length > 0) {
        this.opts.broadcast({
          t: 'ink', tile: tilePid, id: s.id,
          pts: unsent.map(p => [p.x, p.y]), end: true,
        });
        s.sent += unsent.length;
      }
      this._fadeStroke(s.path);
    }
    this._activeStroke = null;
  }

  /** Update the SVG path d attribute from stroke points. */
  _updatePath(s, layer) {
    let d = '';
    for (let i = 0; i < s.pts.length; i++) {
      const p = this.px(layer, s.pts[i].x, s.pts[i].y);
      d += (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ' ' + p.y.toFixed(1) + ' ';
    }
    s.path.setAttribute('d', d.trim());
  }

  /** Add fade class and schedule removal of a stroke path element. */
  _fadeStroke(pathEl) {
    pathEl.classList.add('tl-fade');
    setTimeout(() => pathEl.remove(), FADE_MS);
  }

  /** Show a ping circle at the given normalised point, auto-removed after PING_MS. */
  _showPing(layer, pt, colour) {
    const p = this.px(layer, pt.x, pt.y);
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('class', 'tl-ping');
    circle.setAttribute('cx', p.x.toFixed(1));
    circle.setAttribute('cy', p.y.toFixed(1));
    circle.setAttribute('r', '6');
    circle.setAttribute('stroke', colour);
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke-width', '2');
    layer.svg.appendChild(circle);
    setTimeout(() => circle.remove(), PING_MS);
  }

  /** Check rate limit for a sender; returns true if message should be dropped. */
  _rateLimited(senderPid) {
    const now = Date.now();
    let entry = this.rate.get(senderPid);
    if (!entry || now - entry.t > 1000) {
      entry = { t: now, n: 0 };
      this.rate.set(senderPid, entry);
    }
    entry.n++;
    return entry.n > MAX_MSGS_PER_SEC;
  }

  /** Handle an incoming ink message from a remote peer. */
  handleInk(senderPid, m) {
    if (!m || typeof m.tile !== 'string' || !this.layers.has(m.tile)) return;
    if (typeof m.id !== 'string' || !/^[a-z0-9]{1,12}$/.test(m.id)) return;
    if (!Array.isArray(m.pts) || m.pts.length < 1 || m.pts.length > MAX_PTS_MSG) return;
    for (const p of m.pts) { if (!validPoint(p)) return; }
    if (this._rateLimited(senderPid)) return;

    const layer = this.layers.get(m.tile);
    const colour = this.opts.colourOf(senderPid);

    if (m.ping) {
      this._showPing(layer, { x: m.pts[0][0], y: m.pts[0][1] }, colour);
      return;
    }

    const key = `${senderPid}:${m.id}`;
    let stroke = this.strokes.get(key);
    if (!stroke) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('class', 'tl-stroke');
      path.setAttribute('stroke', colour);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-width', '3');
      layer.svg.appendChild(path);
      stroke = { path, pts: [], timer: null };
      this.strokes.set(key, stroke);
    }

    const remaining = MAX_PTS_STROKE - stroke.pts.length;
    const toAdd = m.pts.slice(0, remaining);
    for (const p of toAdd) stroke.pts.push({ x: p[0], y: p[1] });
    this._updatePath(stroke, layer);

    clearTimeout(stroke.timer);
    if (m.end) {
      this._fadeStroke(stroke.path);
      this.strokes.delete(key);
    } else {
      stroke.timer = setTimeout(() => {
        this._fadeStroke(stroke.path);
        this.strokes.delete(key);
      }, FADE_MS);
    }
  }

  /** Returns true when the local seat owns this tile and can edit counters. */
  canEdit(tilePid) {
    const seat = this.opts.seatPid();
    return seat !== null && seat === tilePid;
  }

  /** Add a counter at (x,y) on tilePid; returns the new id or null. */
  addCounter(tilePid, x, y, label = '', v = 1) {
    const list = this.counters.get(tilePid) || [];
    if (list.length >= MAX_COUNTERS) return null;
    const c = validCounter({ id: genId(), x: clamp(x, 0, 1), y: clamp(y, 0, 1), v, label });
    if (!c) return null;
    list.push(c);
    this.counters.set(tilePid, list);
    this.commit(tilePid);
    return c.id;
  }

  /** Remove a counter by id from tilePid. */
  removeCounter(tilePid, id) {
    const list = this.counters.get(tilePid);
    if (!list) return;
    const idx = list.findIndex(c => c.id === id);
    if (idx >= 0) list.splice(idx, 1);
    this.commit(tilePid);
  }

  /** Rebuild counter DOM elements for a tile. */
  renderCounters(tilePid) {
    const layer = this.layers.get(tilePid);
    if (!layer) return;
    const container = layer.box;
    while (container.firstChild) container.removeChild(container.firstChild);

    const list = this.counters.get(tilePid) || [];
    const mine = this.canEdit(tilePid);

    for (const c of list) {
      const pos = this.px(layer, c.x, c.y);
      const div = document.createElement('div');
      div.className = 'tl-counter' + (mine ? ' is-mine' : '');
      div.dataset.id = c.id;
      div.style.left = pos.x.toFixed(1) + 'px';
      div.style.top = pos.y.toFixed(1) + 'px';

      if (mine) {
        const minus = document.createElement('button');
        minus.type = 'button';
        minus.className = 'tl-c-minus';
        minus.setAttribute('aria-label', 'Minus one');
        minus.textContent = '\u2212';
        minus.addEventListener('click', () => this._editCounter(tilePid, c.id, -1));
        div.appendChild(minus);
      }

      const val = document.createElement('span');
      val.className = 'tl-c-val';
      val.textContent = String(c.v);
      div.appendChild(val);

      if (mine) {
        const plus = document.createElement('button');
        plus.type = 'button';
        plus.className = 'tl-c-plus';
        plus.setAttribute('aria-label', 'Plus one');
        plus.textContent = '+';
        plus.addEventListener('click', () => this._editCounter(tilePid, c.id, 1));
        div.appendChild(plus);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'tl-c-del';
        del.setAttribute('aria-label', 'Remove counter');
        del.textContent = '\u00d7';
        del.addEventListener('click', () => this.removeCounter(tilePid, c.id));
        div.appendChild(del);
      }

      if (c.label) {
        const lbl = document.createElement('span');
        lbl.className = 'tl-c-label';
        lbl.textContent = c.label;
        div.appendChild(lbl);
      }

      this._bindDrag(div, tilePid, c.id);
      container.appendChild(div);
    }
  }

  /** Bind drag-to-move on a counter element. */
  _bindDrag(el, tilePid, counterId) {
    let dragging = false;
    let startX, startY, origX, origY;

    el.addEventListener('pointerdown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      if (!this.canEdit(tilePid)) return;
      e.preventDefault();
      dragging = true;
      el.setPointerCapture(e.pointerId);
      startX = e.clientX;
      startY = e.clientY;
      const list = this.counters.get(tilePid) || [];
      const c = list.find(cc => cc.id === counterId);
      origX = c ? c.x : 0;
      origY = c ? c.y : 0;
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const layer = this.layers.get(tilePid);
      if (!layer) return;
      const c = (this.counters.get(tilePid) || []).find((cc) => cc.id === counterId);
      const n = c ? this.norm(e, layer) : null;
      if (!n) return;
      c.x = n.x;
      c.y = n.y;
      const pos = this.px(layer, c.x, c.y);
      el.style.left = pos.x.toFixed(1) + 'px';
      el.style.top = pos.y.toFixed(1) + 'px';
    });

    el.addEventListener('pointerup', () => { if (dragging) { dragging = false; this.commit(tilePid); } });
    el.addEventListener('pointercancel', () => { if (dragging) { dragging = false; this.commit(tilePid); } });
  }

  /** Increment or decrement a counter value and commit. */
  _editCounter(tilePid, id, delta) {
    const list = this.counters.get(tilePid);
    if (!list) return;
    const c = list.find(cc => cc.id === id);
    if (!c) return;
    c.v = clamp(c.v + delta, V_MIN, V_MAX);
    this.commit(tilePid);
  }

  /** Render counters, persist to localStorage, and broadcast (debounced). */
  commit(tilePid) {
    this.renderCounters(tilePid);
    const list = this.counters.get(tilePid) || [];
    try {
      localStorage.setItem(`pit:ctr:${this.opts.gameId}:${tilePid}`, JSON.stringify(list));
    } catch { /* storage full or unavailable */ }

    clearTimeout(this._commitTimers.get(tilePid));
    this._commitTimers.set(tilePid, setTimeout(() => {
      this.opts.broadcast({ t: 'ctr', tile: tilePid, list });
    }, COMMIT_DEBOUNCE_MS));
  }

  /** Handle an incoming counter message from a remote peer. */
  handleCounters(senderPid, m) {
    if (!m || typeof m.tile !== 'string' || !this.layers.has(m.tile)) return;
    if (!this.opts.canAuthor(senderPid, m.tile)) return;
    if (!Array.isArray(m.list) || m.list.length > MAX_COUNTERS) return;

    const cleaned = [];
    for (const entry of m.list) {
      const c = validCounter(entry);
      if (c) cleaned.push(c);
    }

    this.counters.set(m.tile, cleaned);
    this.renderCounters(m.tile);

    if (this.canEdit(m.tile)) {
      try {
        localStorage.setItem(`pit:ctr:${this.opts.gameId}:${m.tile}`, JSON.stringify(cleaned));
      } catch { /* storage unavailable */ }
    }
  }

  /** Broadcast my seat's counter list again (cheap, a few hundred bytes); no-op for spectators. */
  resync() {
    const seat = this.opts.seatPid();
    if (!seat || !this.layers.has(seat)) return;
    this.opts.broadcast({ t: 'ctr', tile: seat, list: this.counters.get(seat) || [] });
  }

  /** Send our counters to a newly connected peer. */
  onDataOpen(peerPid) {
    const seat = this.opts.seatPid();
    if (!seat) return;
    // Always send, even an empty list: a peer that reconnects must learn that counters were removed.
    this.opts.sendTo(peerPid, { t: 'ctr', tile: seat, list: this.counters.get(seat) || [] });
  }

  /** Dispatch an incoming data message; returns true if consumed. */
  handleData(senderPid, m) {
    if (!m || typeof m.t !== 'string') return false;
    if (m.t === 'ink') { this.handleInk(senderPid, m); return true; }
    if (m.t === 'ctr') { this.handleCounters(senderPid, m); return true; }
    return false;
  }

  /** Load saved counters from localStorage for a tile. */
  _loadSavedCounters(tilePid) {
    try {
      const raw = localStorage.getItem(`pit:ctr:${this.opts.gameId}:${tilePid}`);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const cleaned = [];
      for (const entry of parsed) {
        const c = validCounter(entry);
        if (c) cleaned.push(c);
      }
      this.counters.set(tilePid, cleaned.slice(0, MAX_COUNTERS));
      this.renderCounters(tilePid);
    } catch { /* invalid JSON or storage error */ }
  }
}
