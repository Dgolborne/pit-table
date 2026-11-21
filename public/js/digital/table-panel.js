import { B } from './table-ui.js';
import { openDeckModal } from './deck-modal.js';
import { escapeHtml } from '../api.js';

/**
 * Interactive own-board panel for a Flesh and Blood digital table.
 */
export class TablePanel {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root Container element.
   * @param {import('./digital-table.js').DigitalTable} o.table DigitalTable instance.
   * @param {Array} o.cards Card catalog for deck modal.
   * @param {(msg:string)=>void} o.toast Toast function.
   * @param {(text:string)=>Promise<void>|void} o.log Public log line.
   * @param {()=>void} [o.onPitch] Called after pitch zone changes.
   * @param {(deck:{heroId:number,life:number,intellect:number,label:string})=>void} [o.onDeckLoaded] Called after a deck loads.
   */
  constructor({ root, table, cards, toast, log, onPitch, onDeckLoaded }) {
    this.root = root;
    this.table = table;
    this.cards = cards;
    this.toast = toast;
    this.log = log;
    this.onPitch = onPitch || (() => {});
    this.onDeckLoaded = onDeckLoaded || (() => {});

    let intVal = 4;
    try { intVal = parseInt(localStorage.getItem('pit:dt:int'), 10) || 4; } catch (e) {}
    this.intellect = intVal;

    this._menuEl = null;
    this._previewEl = null;
    this._drag = null;
    this._longPressTimer = null;
    this._longPressFired = false;

    // Attach listeners once.
    this._onRootClick = (e) => {
      const btn = e.target.closest('[data-dtp]');
      if (!btn || !this.root.contains(btn)) return;
      const action = btn.dataset.dtp;
      switch (action) {
        case 'draw':
          this.table.act(B.draw, 1);
          this.render();
          break;
        case 'drawup':
          this.table.act(B.drawUpTo, this.intellect);
          this.render();
          break;
        case 'shuffle':
          this.table.act(B.shuffle);
          this.toast('Deck shuffled');
          this.render();
          break;
        case 'endturn':
          this.table.act(B.pitchToBottom);
          this.onPitch();
          this.render();
          break;
        case 'undo':
          this.table.act(B.undo);
          this.onPitch();
          this.render();
          break;
        case 'deck':
          openDeckModal({
            cards: this.cards,
            toast: this.toast,
            onLoad: (d) => {
              this.table.loadDeck(d, Date.now());
              this.intellect = d.intellect || 4;
              try { localStorage.setItem('pit:dt:int', String(this.intellect)); } catch (e) {}
              this.onDeckLoaded(d);
              this.render();
              this.toast(`Loaded ${d.label}`);
            },
          });
          break;
      }
    };

    this._onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const cardEl = e.target.closest('.dtp-card');
      if (!cardEl || !this.root.contains(cardEl)) return;
      const uid = parseInt(cardEl.dataset.uid, 10);
      if (isNaN(uid)) return;

      this._drag = {
        uid,
        el: cardEl,
        startX: e.clientX,
        startY: e.clientY,
        dragging: false,
        ghost: null,
        pointerType: e.pointerType,
      };
      try { cardEl.setPointerCapture(e.pointerId); } catch (err) {}

      if (e.pointerType === 'touch') {
        this._longPressFired = false;
        const sx = e.clientX, sy = e.clientY;
        this._longPressTimer = setTimeout(() => {
          // Check if still roughly in place
          this._longPressFired = true;
          this._showPreview(uid, e.clientX, e.clientY);
        }, 450);
      }
    };

    this._onPointerMove = (e) => {
      const d = this._drag;
      if (!d) return;
      if (!d.dragging) {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.hypot(dx, dy) > 6) {
          d.dragging = true;
          this._longPressTimer && clearTimeout(this._longPressTimer);
          // Create ghost
          const ghost = d.el.cloneNode(true);
          ghost.classList.add('dtp-ghost');
          ghost.style.position = 'fixed';
          ghost.style.pointerEvents = 'none';
          ghost.style.zIndex = '1000';
          ghost.style.left = '0';
          ghost.style.top = '0';
          document.body.appendChild(ghost);
          d.ghost = ghost;
        }
      }
      if (d.dragging && d.ghost) {
        const rect = d.ghost.getBoundingClientRect();
        d.ghost.style.left = `${e.clientX - rect.width / 2}px`;
        d.ghost.style.top = `${e.clientY - rect.height / 2}px`;
      }
    };

    this._onPointerUp = (e) => {
      const d = this._drag;
      if (!d) return;
      this._longPressTimer && clearTimeout(this._longPressTimer);
      this._hidePreview();

      if (d.dragging) {
        if (d.ghost) { d.ghost.remove(); d.ghost = null; }
        const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-zone]');
        if (target && this.root.contains(target)) {
          const zone = target.dataset.zone;
          if (zone === 'arena') {
            const arenaEl = this.root.querySelector('.dtp-arena');
            if (arenaEl) {
              const rect = arenaEl.getBoundingClientRect();
              const x = (e.clientX - rect.left) / rect.width;
              const y = (e.clientY - rect.top) / rect.height;
              this._move(d.uid, 'arena', { x, y });
            }
          } else if (zone !== undefined) {
            this._move(d.uid, zone);
          }
        }
      } else if (!this._longPressFired) {
        // Tap/click: open context menu
        this._menu(d.uid, e.clientX, e.clientY);
      }
      this._longPressFired = false;

      this._drag = null;
    };

    this._onPointerOver = (e) => {
      if (e.pointerType !== 'mouse') return;
      const cardEl = e.target.closest('.dt-card');
      if (!cardEl || !this.root.contains(cardEl)) return;
      const uid = parseInt(cardEl.dataset.uid, 10);
      if (isNaN(uid)) return;
      this._showPreview(uid, e.clientX, e.clientY);
    };

    this._onPointerOut = (e) => {
      if (e.pointerType !== 'mouse') return;
      const cardEl = e.target.closest('.dt-card');
      if (!cardEl || !this.root.contains(cardEl)) return;
      // Check if relatedTarget is still within the same card
      if (e.relatedTarget && cardEl.contains(e.relatedTarget)) return;
      this._hidePreview();
    };

    this._onKeydown = (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (document.querySelector('.modal.is-active')) return;
      if (e.key === 'd' || e.key === 'D') {
        this.table.act(B.draw, 1);
        this.render();
      } else if (e.key === 'z' || e.key === 'Z') {
        this.table.act(B.undo);
        this.onPitch();
        this.render();
      }
    };

    this._onDocClick = (e) => {
      if (this._menuEl && !this._menuEl.contains(e.target) && !(e.target.closest && e.target.closest('.dtp-card'))) {
        this._closeMenu();
      }
    };

    root.addEventListener('click', this._onRootClick);
    root.addEventListener('pointerdown', this._onPointerDown);
    root.addEventListener('pointermove', this._onPointerMove);
    root.addEventListener('pointerup', this._onPointerUp);
    this._onPointerCancel = () => {
      const d = this._drag;
      if (d && d.ghost) d.ghost.remove();
      this._drag = null;
      this._longPressTimer && clearTimeout(this._longPressTimer);
      this._hidePreview();
    };
    root.addEventListener('pointercancel', this._onPointerCancel);
    root.addEventListener('pointerover', this._onPointerOver);
    root.addEventListener('pointerout', this._onPointerOut);
    document.addEventListener('keydown', this._onKeydown);
    document.addEventListener('click', this._onDocClick);
  }

  /** Render the panel based on current board state. */
  render() {
    const st = this.table.st;
    if (!this.table.hasBoard()) {
      this.root.innerHTML = `<div class="dtp dtp-empty"><p>Play with digital cards: load an official precon or paste a deck list.</p><button class="button is-primary" data-dtp="deck">Choose deck</button></div>`;
      return;
    }

    const cardHtml = (uid, pos) => {
      const c = st.cards[uid];
      if (!c) return '';
      const info = this.table.card(c.id);
      const name = info ? info.name : 'Card';
      const img = this.table.imgFor(c.id);
      const faceDown = c.faceDown ? ' is-back' : '';
      const rot = c.rot === 90 ? ' is-rot' : '';
      const counters = c.counters ? `<span class="dt-count">${c.counters}</span>` : '';
      const styleAttr = pos ? `style="left:${pos.x * 100}%;top:${pos.y * 100}%"` : '';
      return `<div class="dt-card dtp-card${faceDown}${rot}" data-uid="${uid}" ${styleAttr}><img src="${img}" alt="${escapeHtml(name)}" draggable="false">${counters}</div>`;
    };

    // Arena cards
    let arenaCards = '';
    if (st.arena) {
      for (const a of st.arena) {
        arenaCards += cardHtml(a.uid, { x: a.x, y: a.y });
      }
    }

    // Gear zone: hero + weapons + equipment
    let gearHtml = '';
    if (st.heroId != null) {
      const heroInfo = this.table.card(st.heroId);
      const heroImg = this.table.imgFor(st.heroId);
      const heroName = heroInfo ? heroInfo.name : 'Hero';
      gearHtml += `<div class="dtp-hero"><img src="${heroImg}" alt="${escapeHtml(heroName)}" draggable="false"></div>`;
    }
    if (st.zones.weapons) {
      for (const uid of st.zones.weapons) gearHtml += cardHtml(uid);
    }
    if (st.zones.equipment) {
      for (const uid of st.zones.equipment) gearHtml += cardHtml(uid);
    }

    // Arsenal
    let arsenalCards = '';
    if (st.zones.arsenal) {
      for (const uid of st.zones.arsenal) arsenalCards += cardHtml(uid);
    }

    // Pitch
    let pitchCards = '';
    if (st.zones.pitch) {
      for (const uid of st.zones.pitch) pitchCards += cardHtml(uid);
    }

    // Deck pile
    const deckLen = st.zones.deck ? st.zones.deck.length : 0;

    // Graveyard: show top card
    let graveTop = '';
    if (st.zones.graveyard && st.zones.graveyard.length > 0) {
      const topUid = st.zones.graveyard[st.zones.graveyard.length - 1];
      graveTop = cardHtml(topUid);
    }
    const graveLen = st.zones.graveyard ? st.zones.graveyard.length : 0;

    // Banished
    const banishLen = st.zones.banished ? st.zones.banished.length : 0;

    // Hand
    let handCards = '';
    if (st.zones.hand) {
      for (const uid of st.zones.hand) handCards += cardHtml(uid);
    }

    this.root.innerHTML = `
<div class="dtp">
  <div class="dtp-bar buttons are-small">
    <button class="button" data-dtp="draw" title="Draw 1 (D)">Draw</button>
    <button class="button" data-dtp="drawup" title="Draw up to intellect">Draw to ${this.intellect}</button>
    <button class="button" data-dtp="shuffle">Shuffle</button>
    <button class="button" data-dtp="endturn" title="Put pitched cards on the bottom of your deck">Pitch → deck</button>
    <button class="button" data-dtp="undo" title="Undo (Z)">Undo</button>
    <button class="button is-ghost" data-dtp="deck">Deck…</button>
  </div>
  <div class="dtp-arena" data-zone="arena">${arenaCards}</div>
  <div class="dtp-zones">
    <div class="dtp-zone dtp-gear" data-zone="equipment">${gearHtml}</div>
    <div class="dtp-zone" data-zone="arsenal"><span class="dt-label">Arsenal</span>${arsenalCards}</div>
    <div class="dtp-zone" data-zone="pitch"><span class="dt-label">Pitch</span>${pitchCards}</div>
    <div class="dtp-zone dtp-pile" data-zone="deck"><span class="dt-label">Deck</span><b>${deckLen}</b></div>
    <div class="dtp-zone dtp-pile" data-zone="graveyard"><span class="dt-label">Graveyard</span>${graveTop}<b>${graveLen}</b></div>
    <div class="dtp-zone dtp-pile" data-zone="banished"><span class="dt-label">Banished</span><b>${banishLen}</b></div>
  </div>
  <div class="dtp-hand" data-zone="hand">${handCards}</div>
</div>`;
  }

  /**
   * Move a card to a zone.
   * @param {number} uid Card uid.
   * @param {string} zone Target zone name.
   * @param {object} [opts] Options for B.move.
   */
  _move(uid, zone, opts) {
    const st = this.table.st;
    const from = B.findZone(st, uid);
    const c = st.cards[uid];
    const id = c ? c.id : null;
    const info = id != null ? this.table.card(id) : null;
    const name = info ? info.name : 'card';

    this.table.act(B.move, uid, zone, opts);

    if (zone === 'pitch') {
      this.log(`pitches ${name}`);
      this.onPitch();
    } else if (zone === 'arena' && from !== 'arena') {
      this.log(`plays ${name}`);
    } else if (from === 'pitch') {
      this.onPitch();
    }

    this.render();
  }

  /**
   * Show the hover/long-press preview.
   * @param {number} uid Card uid.
   * @param {number} x Client X.
   * @param {number} y Client Y.
   */
  _showPreview(uid, x, y) {
    const c = this.table.st.cards[uid];
    if (!c) return;
    const img = this.table.imgFor(c.id);
    if (!this._previewEl) {
      this._previewEl = document.createElement('div');
      this._previewEl.id = 'dtp-preview';
      this._previewEl.className = 'dtp-preview';
      this._previewEl.innerHTML = '<img alt="">';
      document.body.appendChild(this._previewEl);
    }
    const imgEl = this._previewEl.querySelector('img');
    imgEl.src = img;
    const info = this.table.card(c.id);
    imgEl.alt = info ? info.name : '';
    this._previewEl.style.left = `${x + 16}px`;
    this._previewEl.style.top = `${y - 40}px`;
    this._previewEl.classList.add('is-on');
  }

  /** Hide the preview. */
  _hidePreview() {
    if (this._previewEl) {
      this._previewEl.classList.remove('is-on');
    }
  }

  /**
   * Open the context menu for a card.
   * @param {number} uid Card uid.
   * @param {number} x Client X.
   * @param {number} y Client Y.
   */
  _menu(uid, x, y) {
    this._closeMenu();

    const st = this.table.st;
    const zone = B.findZone(st, uid);
    const c = st.cards[uid];
    if (!c) return;
    const id = c.id;
    const info = this.table.card(id);
    const name = info ? escapeHtml(info.name) : 'Card';

    const menu = document.createElement('div');
    menu.className = 'dtp-menu box';

    const addBtn = (label, action) => {
      const b = document.createElement('button');
      b.className = 'button is-small is-fullwidth';
      b.textContent = label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        action();
        this._closeMenu();
      });
      menu.appendChild(b);
    };

    if (zone !== 'arena') addBtn('To arena', () => this._move(uid, 'arena', { x: 0.5, y: 0.5 }));
    if (zone !== 'pitch') addBtn('Pitch', () => this._move(uid, 'pitch'));
    addBtn('Arsenal (face down)', () => this._move(uid, 'arsenal', { faceDown: true }));
    addBtn('Graveyard', () => this._move(uid, 'graveyard'));
    addBtn('Banish', () => this._move(uid, 'banished'));
    if (zone !== 'hand') addBtn('To hand', () => this._move(uid, 'hand'));
    addBtn('Top of deck', () => this._move(uid, 'deck'));
    addBtn('Bottom of deck', () => this._move(uid, 'deck', { where: 'bottom' }));

    if (zone === 'arena' || zone === 'arsenal' || zone === 'equipment') {
      addBtn('Flip', () => { this.table.act(B.flip, uid); this.render(); });
      addBtn('+1 counter', () => { this.table.act(B.counter, uid, 1); this.render(); });
      addBtn('−1 counter', () => { this.table.act(B.counter, uid, -1); this.render(); });
    }
    if (zone === 'arena') {
      addBtn('Turn sideways', () => { this.table.act(B.rotate, uid); this.render(); });
    }

    addBtn('Close', () => {});

    document.body.appendChild(menu);
    this._menuEl = menu;

    // Position clamped to viewport
    const mw = 200;
    const mh = menu.offsetHeight || 300;
    let px = x, py = y;
    if (px + mw > window.innerWidth) px = window.innerWidth - mw - 4;
    if (py + mh > window.innerHeight) py = window.innerHeight - mh - 4;
    if (px < 0) px = 4;
    if (py < 0) py = 4;
    menu.style.left = `${px}px`;
    menu.style.top = `${py}px`;
  }

  /** Close the context menu. */
  _closeMenu() {
    if (this._menuEl) {
      this._menuEl.remove();
      this._menuEl = null;
    }
  }

  /** Remove all document-level listeners. */
  destroy() {
    document.removeEventListener('keydown', this._onKeydown);
    document.removeEventListener('click', this._onDocClick);
    this.root.removeEventListener('click', this._onRootClick);
    this.root.removeEventListener('pointerdown', this._onPointerDown);
    this.root.removeEventListener('pointermove', this._onPointerMove);
    this.root.removeEventListener('pointerup', this._onPointerUp);
    this.root.removeEventListener('pointercancel', this._onPointerCancel);
    this.root.removeEventListener('pointerover', this._onPointerOver);
    this.root.removeEventListener('pointerout', this._onPointerOut);
    this._closeMenu();
    if (this._previewEl) {
      this._previewEl.remove();
      this._previewEl = null;
    }
  }
}
