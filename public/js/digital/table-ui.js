import * as B from './board.js';
import { cardImg, escapeHtml } from '../api.js';

/**
 * DigitalTable: manages a local board state and syncs it with peers over WebRTC.
 */
export class DigitalTable {
  /**
   * @param {{gameId:string, selfPid:string, cards:Array, sendData:Function, broadcast:Function, onChange?:Function}} opts
   */
  constructor({ gameId, selfPid, cards, sendData, broadcast, onChange }) {
    this.gameId = gameId;
    this.selfPid = selfPid;
    this.cards = cards;
    this.sendData = sendData;
    this.broadcast = broadcast;
    this.onChange = onChange;

    this.byId = new Map(cards.map(c => [c.id, c]));
    this.isKnown = (id) => this.byId.has(id);

    this.views = new Map();
    this.st = null;
    this.gen = 0;

    const key = `pit:board:${gameId}:${selfPid}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.state === 'string') {
          this.st = B.deserialize(parsed.state);
          this.gen = Number(parsed.gen) || 0;
        }
      }
    } catch (e) { /* ignore */ }

    this._lastSent = 0;
    this._pendingTimer = null;
    this._intervalId = setInterval(() => this._broadcastNow(), 5000);
  }

  /** @returns {boolean} whether a board is loaded. */
  hasBoard() { return !!this.st; }

  /**
   * Load a new deck and initialize the board.
   * @param {{heroId:string, life:number, weapons:Array, equipment:Array, deck:Array}} cfg
   * @param {number} seed
   */
  loadDeck({ heroId, life, weapons, equipment, deck }, seed) {
    this.st = B.createBoard({ heroId, life, weapons, equipment, deck }, seed);
    B.shuffle(this.st);
    this.gen = Date.now();
    this._changed();
  }

  /**
   * Perform an action on the board.
   * @param {Function} fn
   * @param {...*} args
   * @returns {string|undefined} lastUid
   */
  act(fn, ...args) {
    if (!this.st) return;
    const r = fn(this.st, ...args);
    this._changed();
    return this.st.lastUid;
  }

  /** Save state and notify UI/broadcast. */
  _changed() {
    try {
      localStorage.setItem(`pit:board:${this.gameId}:${this.selfPid}`, JSON.stringify({ gen: this.gen, state: B.serialize(this.st) }));
    } catch (e) { /* ignore */ }
    this.onChange?.();

    const now = Date.now();
    if (now - this._lastSent < 100) {
      if (!this._pendingTimer) {
        this._pendingTimer = setTimeout(() => {
          this._pendingTimer = null;
          this._broadcastNow();
        }, 100);
      }
    } else {
      this._broadcastNow();
    }
  }

  /** @returns {{t:string, gen:number, view:Object}} */
  _msg() {
    return { t: 'board', gen: this.gen, view: B.publicView(this.st) };
  }

  /** Send current board state to all peers. */
  _broadcastNow() {
    if (!this.st) return;
    this._lastSent = Date.now();
    this.broadcast(this._msg());
  }

  /**
   * Called when a data channel opens for a peer.
   * @param {string} pid
   */
  onDataOpen(pid) {
    if (this.st) this.sendData(pid, this._msg());
    this.sendData(pid, { t: 'board-req' });
  }

  /**
   * Handle incoming data from a peer.
   * @param {string} pid
   * @param {Object} obj
   * @returns {boolean} true if handled
   */
  handleData(pid, obj) {
    if (obj.t === 'board-req') {
      if (this.st) this.sendData(pid, this._msg());
      return true;
    }
    if (obj.t === 'board') {
      const view = B.validateView(obj.view, this.isKnown);
      if (!view) return true;
      const gen = Number(obj.gen) || 0;
      const cur = this.views.get(pid);
      if (!cur || gen > cur.gen || (gen === cur.gen && view.v > cur.v)) {
        this.views.set(pid, { gen, v: view.v, view });
        this.onRemote?.(pid);
      }
      return true;
    }
    return false;
  }

  /**
   * Get the public view for a player.
   * @param {string} pid
   * @returns {Object|null}
   */
  viewOf(pid) {
    if (pid === this.selfPid) return this.st ? B.publicView(this.st) : null;
    return this.views.get(pid)?.view || null;
  }

  /**
   * Get card by id.
   * @param {string} id
   * @returns {Object|null}
   */
  card(id) { return this.byId.get(id) || null; }

  /**
   * Get image URL for a card.
   * @param {string} id
   * @returns {string}
   */
  imgFor(id) {
    const c = this.card(id);
    return c ? cardImg(c.img) : '';
  }

  /**
   * Render a read-only mirror of a player's board.
   * @param {HTMLElement} root
   * @param {string} pid
   */
  renderMirror(root, pid) {
    const view = this.viewOf(pid);
    if (!view) {
      root.innerHTML = '<div class="dt-empty">No deck loaded yet</div>';
      return;
    }

    const key = JSON.stringify(view);
    if (root.dataset.key === key) return;
    root.dataset.key = key;

    let html = '<div class="dt-mat"><div class="dt-arena">';
    for (const a of view.arena) {
      const c = this.card(a.id);
      const name = c ? escapeHtml(c.name) : '';
      const img = this.imgFor(a.id);
      const rotCls = a.rot === 90 ? ' is-rot' : '';
      const backCls = a.faceDown ? ' is-back' : '';
      html += `<div class="dt-card${backCls}${rotCls}" data-id="${a.id || ''}" style="left:${a.x * 100}%;top:${a.y * 100}%">`;
      if (!a.faceDown) {
        html += `<img src="${img}" alt="${name}" loading="lazy" draggable="false">`;
      }
      if (a.counters !== 0) html += `<span class="dt-count">${a.counters}</span>`;
      html += '</div>';
    }
    html += '</div><div class="dt-row">';

    // Gear zone: hero + weapons + equipment
    html += '<div class="dt-zone dt-gear">';
    if (view.heroId) {
      const c = this.card(view.heroId);
      const name = c ? escapeHtml(c.name) : '';
      html += `<div class="dt-card" data-id="${view.heroId}"><img src="${this.imgFor(view.heroId)}" alt="${name}" loading="lazy" draggable="false"></div>`;
    }
    for (const w of view.weapons) {
      const c = this.card(w.id);
      const name = c ? escapeHtml(c.name) : '';
      html += `<div class="dt-card dt-small" data-id="${w.id}"><img src="${this.imgFor(w.id)}" alt="${name}" loading="lazy" draggable="false"></div>`;
    }
    for (const e of view.equipment) {
      const c = this.card(e.id);
      const name = c ? escapeHtml(c.name) : '';
      const backCls = e.faceDown ? ' is-back' : '';
      html += `<div class="dt-card dt-small${backCls}" data-id="${e.id}">`;
      if (!e.faceDown) html += `<img src="${this.imgFor(e.id)}" alt="${name}" loading="lazy" draggable="false">`;
      html += '</div>';
    }
    html += '</div>';

    // Arsenal
    html += '<div class="dt-zone dt-arsenal"><span class="dt-label">Arsenal</span>';
    for (const a of view.arsenal) {
      const c = this.card(a.id);
      const name = c ? escapeHtml(c.name) : '';
      const backCls = a.faceDown ? ' is-back' : '';
      html += `<div class="dt-card${backCls}" data-id="${a.id}">`;
      if (!a.faceDown) html += `<img src="${this.imgFor(a.id)}" alt="${name}" loading="lazy" draggable="false">`;
      html += '</div>';
    }
    html += '</div>';

    // Pitch
    html += '<div class="dt-zone dt-pitch"><span class="dt-label">Pitch</span>';
    for (const p of view.pitch) {
      const c = this.card(p.id);
      const name = c ? escapeHtml(c.name) : '';
      html += `<div class="dt-card" data-id="${p.id}"><img src="${this.imgFor(p.id)}" alt="${name}" loading="lazy" draggable="false"></div>`;
    }
    html += '</div>';

    // Deck
    html += `<div class="dt-zone dt-pile"><span class="dt-label">Deck</span><b>${view.deckCount}</b></div>`;

    // Graveyard
    html += '<div class="dt-zone dt-pile dt-grave"><span class="dt-label">Graveyard</span>';
    if (view.graveyard.length > 0) {
      const top = view.graveyard[view.graveyard.length - 1];
      const c = this.card(top.id);
      const name = c ? escapeHtml(c.name) : '';
      html += `<img src="${this.imgFor(top.id)}" alt="${name}" loading="lazy" draggable="false">`;
    }
    html += `<b>${view.graveyard.length}</b></div>`;

    // Banished
    html += `<div class="dt-zone dt-pile"><span class="dt-label">Banished</span><b>${view.banished.length}</b></div>`;

    // Hand
    html += `<div class="dt-zone dt-pile"><span class="dt-label">Hand</span><b>${view.handCount}</b></div>`;

    html += '</div></div>';
    root.innerHTML = html;
  }

  /** Clean up timers. */
  destroy() {
    clearInterval(this._intervalId);
    if (this._pendingTimer) {
      clearTimeout(this._pendingTimer);
      this._pendingTimer = null;
    }
  }
}

export { B };
