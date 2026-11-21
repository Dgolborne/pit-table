/**
 * @file public/js/digital/deck-modal.js
 * Browser ESM module that renders and manages the "Choose your deck" modal.
 */

import { parseDeckText, resolveDeck, deckFromPrecon, deckSummary, classify } from './decks.js';
import { escapeHtml } from '../api.js';

/** @type {Promise<any[]>|null} Cached precons fetch result. */
let _preconsCache = null;
/** @type {((e: KeyboardEvent) => void)|null} Escape handler of the currently open modal. */
let _keyHandler = null;

/**
 * Opens (or reuses) the deck selection modal.
 * @param {{ cards: Array<{id:string,name:string,pitch?:string,img?:string,life?:number,intellect?:number}>, onLoad: (deck:{heroId:string,life:number,intellect:number,weapons:string[],equipment:string[],deck:string[],label:string})=>void, toast: (msg:string)=>void }} opts
 * @returns {void}
 */
export function openDeckModal({ cards, onLoad, toast }) {
  // Rebuild every time so listeners close over this call's onLoad/toast/pending.
  document.getElementById('dk-modal')?.remove();
  if (_keyHandler) document.removeEventListener('keydown', _keyHandler);
  let modal = null;

  {
    modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'dk-modal';
    modal.innerHTML = `
      <div class="modal-background" data-dk-close></div>
      <div class="modal-card dk-card">
        <header class="modal-card-head"><p class="modal-card-title">Choose your deck</p><button class="delete" aria-label="close" data-dk-close></button></header>
        <section class="modal-card-body">
          <div class="tabs is-small"><ul><li class="is-active" data-dk-tab="precon"><a>Official precons</a></li><li data-dk-tab="paste"><a>Paste a list</a></li></ul></div>
          <div data-dk-pane="precon">
            <input class="input is-small" id="dk-search" placeholder="Search hero or product…">
            <div id="dk-list" class="dk-list"></div>
          </div>
          <div data-dk-pane="paste" class="is-hidden">
            <p class="help mb-2">Paste a deck list (Fabrary: Copy deck list). One card per line, e.g. <code>(3) Wrecker Romp (red)</code>.</p>
            <textarea class="textarea is-small" id="dk-text" rows="10" placeholder="Hero: Rhinar, Reckless Rampage&#10;(3) Wrecker Romp (red)"></textarea>
          </div>
          <div id="dk-summary" class="dk-summary"></div>
        </section>
        <footer class="modal-card-foot"><button class="button is-primary" id="dk-load" disabled>Load deck</button><button class="button" data-dk-close>Cancel</button></footer>
      </div>`;
    document.body.appendChild(modal);

    // Close handlers
    modal.querySelectorAll('[data-dk-close]').forEach((el) => {
      el.addEventListener('click', () => closeModal());
    });

    // Tabs
    const tabs = modal.querySelectorAll('[data-dk-tab]');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        tabs.forEach((t) => t.classList.remove('is-active'));
        tab.classList.add('is-active');
        const name = tab.dataset.dkTab;
        modal.querySelectorAll('[data-dk-pane]').forEach((pane) => {
          pane.classList.toggle('is-hidden', pane.dataset.dkPane !== name);
        });
        clearPending();
      });
    });

    // Precons search
    const searchInput = modal.querySelector('#dk-search');
    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => renderPreconList(searchInput.value), 150);
    });

    // Paste input
    const textArea = modal.querySelector('#dk-text');
    let pasteTimer = null;
    textArea.addEventListener('input', () => {
      clearTimeout(pasteTimer);
      pasteTimer = setTimeout(() => handlePaste(textArea.value), 250);
    });

    // Load button
    const loadBtn = modal.querySelector('#dk-load');
    loadBtn.addEventListener('click', () => {
      if (!pending) return;
      if (pending.hero == null) {
        toast('Pick a deck with a hero');
        return;
      }
      const heroCard = cards[pending.hero];
      const deckObj = {
        heroId: heroCard.id,
        life: heroCard.life ?? 20,
        intellect: heroCard.intellect ?? 4,
        weapons: (pending.weapons || []).map((i) => cards[i].id),
        equipment: (pending.equipment || []).map((i) => cards[i].id),
        deck: (pending.deck || []).map((i) => cards[i].id),
        label: pending.label,
      };
      closeModal();
      onLoad(deckObj);
    });

    // Escape key
    _keyHandler = onKeydown;
    document.addEventListener('keydown', onKeydown);
  }

  /** @returns {void} */
  function onKeydown(e) {
    if (e.key === 'Escape' && modal.classList.contains('is-active')) {
      closeModal();
    }
  }

  /** @returns {void} */
  function closeModal() {
    modal.classList.remove('is-active');
    document.documentElement.classList.remove('is-clipped');
  }

  /** @type {{hero:number|null,weapons:number[],equipment:number[],deck:number[],label:string}|null} */
  let pending = null;

  /** @returns {void} */
  function clearPending() {
    pending = null;
    modal.querySelector('#dk-summary').innerHTML = '';
    modal.querySelector('#dk-load').disabled = true;
    const list = modal.querySelector('#dk-list');
    if (list) list.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
  }

  /** @returns {void} */
  function renderPreconList(query) {
    const listEl = modal.querySelector('#dk-list');
    if (!_preconsCache) {
      _preconsCache = fetch('/data/precons.json').then((r) => r.json());
    }
    _preconsCache.then((precons) => {
      const q = (query || '').toLowerCase();
      const filtered = precons.filter((p) => {
        if (!q) return true;
        if (p.name.toLowerCase().includes(q)) return true;
        return (p.heroes || []).some((hid) => {
          const c = cards.find((cc) => cc.id === hid);
          return c && c.name.toLowerCase().includes(q);
        });
      }).slice(0, 80);

      listEl.innerHTML = filtered.map((p) => {
        const heroNames = (p.heroes || []).map((hid) => {
          const c = cards.find((cc) => cc.id === hid);
          return c ? c.name : '';
        }).filter(Boolean).join(', ');
        return `<button class="dk-item" data-slug="${escapeHtml(p.slug)}"><b>${escapeHtml(p.name)}</b><span class="tag is-small">${escapeHtml(p.type || '')}</span><small>${escapeHtml(p.date || '')}</small></button>`;
      }).join('');

      listEl.querySelectorAll('.dk-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          listEl.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
          btn.classList.add('is-selected');
          const slug = btn.dataset.slug;
          const p = precons.find((pp) => pp.slug === slug);
          if (!p) return;
          const d = deckFromPrecon(p, cards);
          showSummary(d, p.name, p.fabrary);
          pending = {
            hero: d.hero,
            weapons: d.weapons || [],
            equipment: d.equipment || [],
            deck: d.deck || [],
            label: p.name,
          };
          modal.querySelector('#dk-load').disabled = false;
        });
      });
    }).catch(() => {
      listEl.innerHTML = '<p class="help">Failed to load precons.</p>';
    });
  }

  /**
   * @param {{hero:number|null,weapons:number[],equipment:number[],deck:number[],imgs?:any,exact?:boolean}} d
   * @param {string} label
   * @param {string|null} fabrary
   * @returns {void}
   */
  function showSummary(d, label, fabrary) {
    const summaryEl = modal.querySelector('#dk-summary');
    const s = deckSummary(d, cards);
    const heroCard = d.hero != null ? cards[d.hero] : null;
    let html = '';
    if (heroCard) {
      html += `<p class="has-text-weight-bold">${escapeHtml(heroCard.name)}</p>`;
    }
    html += `<p class="is-size-7">Deck ${s.total} cards · red ${s.red} · yellow ${s.yellow} · blue ${s.blue}</p>`;

    const weaponNames = (d.weapons || []).map((i) => cards[i] ? cards[i].name : '').filter(Boolean);
    if (weaponNames.length) {
      html += `<p class="is-size-7">Weapons: ${weaponNames.map(escapeHtml).join(', ')}</p>`;
    }
    const equipNames = (d.equipment || []).map((i) => cards[i] ? cards[i].name : '').filter(Boolean);
    if (equipNames.length) {
      html += `<p class="is-size-7">Equipment: ${equipNames.map(escapeHtml).join(', ')}</p>`;
    }

    if (d.exact === false) {
      html += `<div class="notification is-warning is-light is-size-7 mb-2">Official copy counts are not in our card data yet: this loads one copy of each card printed in this product.`;
      if (fabrary && fabrary.startsWith('https://fabrary.net/')) {
        html += ` <a href="${escapeHtml(fabrary)}" target="_blank" rel="noopener noreferrer">Open the official list on Fabrary</a> — copy it and use Paste a list for the exact deck.`;
      }
      html += `</div>`;
    }

    summaryEl.innerHTML = html;
  }

  /** @param {string} text @returns {void} */
  function handlePaste(text) {
    const parsed = parseDeckText(text);
    const r = resolveDeck(parsed, cards);
    const s = deckSummary(r, cards);
    const summaryEl = modal.querySelector('#dk-summary');
    let html = '';

    if (r.hero != null) {
      const heroCard = cards[r.hero];
      html += `<p class="has-text-weight-bold">${escapeHtml(heroCard.name)}</p>`;
    }
    html += `<p class="is-size-7">Deck ${s.total} cards · red ${s.red} · yellow ${s.yellow} · blue ${s.blue}</p>`;

    if (r.unknown && r.unknown.length) {
      const items = r.unknown.slice(0, 8).map((u) => escapeHtml(typeof u === 'string' ? u : JSON.stringify(u))).join(', ');
      html += `<div class="notification is-danger is-light is-size-7 mb-2">Unknown: ${items}${r.unknown.length > 8 ? '…' : ''}</div>`;
    }

    if (r.ambiguous && r.ambiguous.length) {
      const items = r.ambiguous.slice(0, 8).map((a) => escapeHtml(typeof a === 'string' ? a : JSON.stringify(a))).join(', ');
      html += `<div class="notification is-warning is-light is-size-7 mb-2">Ambiguous: ${items}${r.ambiguous.length > 8 ? '…' : ''}</div>`;
    }

    summaryEl.innerHTML = html;

    const valid = r.hero != null && r.deck && r.deck.length > 0;
    modal.querySelector('#dk-load').disabled = !valid;

    if (valid) {
      pending = {
        hero: r.hero,
        weapons: r.weapons || [],
        equipment: r.equipment || [],
        deck: r.deck || [],
        label: 'Pasted deck',
      };
    } else {
      pending = null;
    }
  }

  // Show modal
  modal.classList.add('is-active');
  document.documentElement.classList.add('is-clipped');

  // Initial render of precons list
  renderPreconList('');
}
