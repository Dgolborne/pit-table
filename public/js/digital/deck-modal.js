/**
 * @file public/js/digital/deck-modal.js
 * Browser ESM module that renders and manages the "Choose your deck" modal.
 */

import { parseDeckText, resolveDeck, deckFromPrecon, deckSummary, classify, loadoutOptions, defaultLoadout, applyLoadout } from './decks.js';
import { escapeHtml } from '../api.js';

/** @type {Promise<any[]>|null} Cached precons fetch result. */
let _preconsCache = null;
/** @type {((e: KeyboardEvent) => void)|null} Escape handler of the currently open modal. */
let _keyHandler = null;

const MY_DECKS_KEY = 'pit:dt:decks';
const MAX_MY_DECKS = 20;

function loadMyDecks() {
  try {
    const raw = localStorage.getItem(MY_DECKS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveMyDecks(list) {
  try {
    localStorage.setItem(MY_DECKS_KEY, JSON.stringify(list));
  } catch (e) {
    // ignore quota / privacy errors
  }
}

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
          <div class="tabs is-small"><ul><li class="is-active" data-dk-tab="precon"><a>Official precons</a></li><li data-dk-tab="paste"><a>Paste a list</a></li><li data-dk-tab="mydecks"><a>My decks</a></li></ul></div>
          <div data-dk-pane="precon">
            <input class="input is-small" id="dk-search" placeholder="Search hero or product…">
            <div id="dk-list" class="dk-list"></div>
          </div>
          <div data-dk-pane="paste" class="is-hidden">
            <p class="help mb-2">Paste a deck list (Fabrary: Copy deck list). One card per line, e.g. <code>(3) Wrecker Romp (red)</code>.</p>
            <textarea class="textarea is-small" id="dk-text" rows="10" placeholder="Hero: Rhinar, Reckless Rampage&#10;(3) Wrecker Romp (red)"></textarea>
          </div>
          <div data-dk-pane="mydecks" class="is-hidden">
            <div id="dk-mydecks-list" class="dk-list"></div>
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
        if (name === 'mydecks') renderMyDecksList();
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
      const slots = applyLoadout(pending.loadout, cards);
      const deckObj = {
        heroId: heroCard.id,
        life: heroCard.life ?? 20,
        intellect: heroCard.intellect ?? 4,
        ...slots,
        deck: (pending.deck || []).map((i) => cards[i].id),
        label: pending.label,
      };

      if (pending.fromPaste && pending.pasteText != null) {
        const list = loadMyDecks();
        const idx = list.findIndex((e) => e.name === pending.label);
        const entry = { name: pending.label, text: pending.pasteText, at: Date.now() };
        if (idx >= 0) list[idx] = entry; else list.unshift(entry);
        while (list.length > MAX_MY_DECKS) list.pop();
        saveMyDecks(list);
      }

      closeModal();
      onLoad(deckObj);
    });

    // Loadout select delegation
    modal.addEventListener('change', (e) => {
      const sel = e.target;
      if (!sel || !sel.hasAttribute('data-dk-slot')) return;
      if (!pending || !pending.opts) return;
      const key = sel.dataset.dkSlot;
      const val = sel.value;
      const pos = val === '' ? null : parseInt(val, 10);
      pending.pos[key] = pos;
      const source = (key === 'weapon1' || key === 'weapon2') ? pending.opts.weapons : pending.opts[key];
      pending.loadout[key] = pos == null ? null : source[pos];
    });

    // My decks list delegation
    modal.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-dk-del]');
      if (delBtn) {
        e.stopPropagation();
        const idx = parseInt(delBtn.dataset.dkDel, 10);
        const list = loadMyDecks();
        if (idx >= 0 && idx < list.length) {
          list.splice(idx, 1);
          saveMyDecks(list);
        }
        renderMyDecksList();
        return;
      }
      const itemBtn = e.target.closest('[data-dk-mydeck]');
      if (itemBtn) {
        const idx = parseInt(itemBtn.dataset.dkMydeck, 10);
        const list = loadMyDecks();
        const entry = list[idx];
        if (!entry) return;
        // Switch to paste tab and run paste handling
        tabs.forEach((t) => t.classList.remove('is-active'));
        const pasteTab = modal.querySelector('[data-dk-tab="paste"]');
        if (pasteTab) pasteTab.classList.add('is-active');
        modal.querySelectorAll('[data-dk-pane]').forEach((pane) => {
          pane.classList.toggle('is-hidden', pane.dataset.dkPane !== 'paste');
        });
        const textArea = modal.querySelector('#dk-text');
        if (textArea) textArea.value = entry.text;
        handlePaste(entry.text);
      }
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

  /** @type {{hero:number|null,weapons:number[],equipment:number[],deck:number[],label:string,opts?:any,loadout?:any,pos?:any,fromPaste?:boolean,pasteText?:string}|null} */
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
  function renderMyDecksList() {
    const listEl = modal.querySelector('#dk-mydecks-list');
    if (!listEl) return;
    const decks = loadMyDecks();
    if (!decks.length) {
      listEl.innerHTML = '<p class="help">No saved decks yet. Paste a list from Fabrary (Copy deck list) and load it once.</p>';
      return;
    }
    listEl.innerHTML = decks.map((d, i) => {
      const dateStr = d.at ? new Date(d.at).toLocaleDateString() : '';
      return `<div class="dk-item" role="button" tabindex="0" data-dk-mydeck="${i}"><b>${escapeHtml(d.name)}</b><small>${escapeHtml(dateStr)}</small><button class="delete is-small" data-dk-del="${i}" aria-label="Delete deck"></button></div>`;
    }).join('');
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
          pending = {
            hero: d.hero,
            weapons: d.weapons || [],
            equipment: d.equipment || [],
            deck: d.deck || [],
            label: p.name,
            opts: loadoutOptions(d.weapons, d.equipment, cards),
            loadout: defaultLoadout(loadoutOptions(d.weapons, d.equipment, cards), cards),
            pos: {},
          };
          // Set pos from defaults
          const opts = pending.opts;
          const ld = pending.loadout;
          pending.pos.weapon1 = 0;
          pending.pos.weapon2 = (ld.weapon2 != null) ? 1 : null;
          ['head', 'chest', 'arms', 'legs'].forEach((k) => {
            if (ld[k] == null) pending.pos[k] = null;
            else {
              const src = opts[k];
              const idx = src.indexOf(ld[k]);
              pending.pos[k] = idx >= 0 ? idx : null;
            }
          });
          showSummary(d, p.name, p.fabrary);
          modal.querySelector('#dk-load').disabled = false;
        });
      });
    }).catch(() => {
      listEl.innerHTML = '<p class="help">Failed to load precons.</p>';
    });
  }

  /**
   * @param {{hero:number|null,weapons:number[],equipment:number[],deck:number[],imgs?:any,exact?:boolean,extras?:number[],deckName?:string|null,format?:string|null}} d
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

    // Loadout block
    if (pending && pending.opts && pending.loadout) {
      const opts = pending.opts;
      const ld = pending.loadout;
      const pos = pending.pos;
      const slotOrder = ['weapon1', 'weapon2', 'head', 'chest', 'arms', 'legs'];
      const slotLabels = { weapon1: 'Weapon', weapon2: 'Second weapon / off-hand', head: 'Head', chest: 'Chest', arms: 'Arms', legs: 'Legs' };
      let loadoutHtml = '';
      for (const key of slotOrder) {
        const source = (key === 'weapon1' || key === 'weapon2') ? opts.weapons : opts[key];
        if (!source || source.length === 0) continue;
        const showRow = source.length > 1 || (key === 'weapon2' && opts.weapons.length > 1);
        if (!showRow) continue;
        let optionsHtml = '';
        if (key === 'weapon2' || key === 'head' || key === 'chest' || key === 'arms' || key === 'legs') {
          optionsHtml += `<option value="">(none)</option>`;
        }
        for (let i = 0; i < source.length; i++) {
          const cardIdx = source[i];
          const c = cards[cardIdx];
          if (!c) continue;
          let text = escapeHtml(c.name);
          if (c.pitch != null && c.pitch !== '') {
            // "pitch-less" means just the name, no pitch appended
          }
          const selected = (key === 'weapon1' || key === 'weapon2') ? (pos[key] === i) : (ld[key] === cardIdx);
          optionsHtml += `<option value="${i}"${selected ? ' selected' : ''}>${text}</option>`;
        }
        loadoutHtml += `<div class="field is-grouped mb-1"><label class="label is-small">${slotLabels[key]}</label><div class="select is-small"><select data-dk-slot="${key}">${optionsHtml}</select></div></div>`;
      }
      if (loadoutHtml) {
        html += `<div class="mb-3"><p class="has-text-weight-bold is-size-7 mb-1">Loadout</p>${loadoutHtml}</div>`;
      }

      // Extras
      if (d.extras && d.extras.length) {
        const names = [...new Set(d.extras.map((i) => cards[i] ? cards[i].name : '').filter(Boolean))];
        if (names.length) {
          html += `<p class="is-size-7 has-text-grey">Outside the game: ${names.map(escapeHtml).join(', ')}</p>`;
        }
      }
    }

    if (d.exact === false) {
      html += `<div class="notification is-warning is-light is-size-7 mb-2">Official copy counts are not in our card data yet: this loads one copy of each card printed in this product.`;
      if (fabrary && fabrary.startsWith('https://fabrary.net/')) {
        html += ` <a href="${escapeHtml(fabrary)}" target="_blank" rel="noopener noreferrer">Open the official list on Fabrary</a> — copy it and use Paste a list for the exact deck.`;
      }
      html += `</div>`;
    } else if (d.exact === true) {
      html += `<p class="help is-success">Official deck list</p>`;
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

    // Loadout block for paste path
    const valid = r.hero != null && r.deck && r.deck.length > 0;
    if (valid) {
      const opts = loadoutOptions(r.weapons, r.equipment, cards);
      const ld = defaultLoadout(opts, cards);
      const pos = {};
      pos.weapon1 = 0;
      pos.weapon2 = (ld.weapon2 != null) ? 1 : null;
      ['head', 'chest', 'arms', 'legs'].forEach((k) => {
        if (ld[k] == null) pos[k] = null;
        else {
          const src = opts[k];
          const idx = src.indexOf(ld[k]);
          pos[k] = idx >= 0 ? idx : null;
        }
      });

      let loadoutHtml = '';
      const slotOrder = ['weapon1', 'weapon2', 'head', 'chest', 'arms', 'legs'];
      const slotLabels = { weapon1: 'Weapon', weapon2: 'Second weapon / off-hand', head: 'Head', chest: 'Chest', arms: 'Arms', legs: 'Legs' };
      for (const key of slotOrder) {
        const source = (key === 'weapon1' || key === 'weapon2') ? opts.weapons : opts[key];
        if (!source || source.length === 0) continue;
        const showRow = source.length > 1 || (key === 'weapon2' && opts.weapons.length > 1);
        if (!showRow) continue;
        let optionsHtml = '';
        if (key === 'weapon2' || key === 'head' || key === 'chest' || key === 'arms' || key === 'legs') {
          optionsHtml += `<option value="">(none)</option>`;
        }
        for (let i = 0; i < source.length; i++) {
          const cardIdx = source[i];
          const c = cards[cardIdx];
          if (!c) continue;
          let text = escapeHtml(c.name);
          const selected = (key === 'weapon1' || key === 'weapon2') ? (pos[key] === i) : (ld[key] === cardIdx);
          optionsHtml += `<option value="${i}"${selected ? ' selected' : ''}>${text}</option>`;
        }
        loadoutHtml += `<div class="field is-grouped mb-1"><label class="label is-small">${slotLabels[key]}</label><div class="select is-small"><select data-dk-slot="${key}">${optionsHtml}</select></div></div>`;
      }
      if (loadoutHtml) {
        html += `<div class="mb-3"><p class="has-text-weight-bold is-size-7 mb-1">Loadout</p>${loadoutHtml}</div>`;
      }

      // Extras
      if (r.extras && r.extras.length) {
        const names = [...new Set(r.extras.map((i) => cards[i] ? cards[i].name : '').filter(Boolean))];
        if (names.length) {
          html += `<p class="is-size-7 has-text-grey">Outside the game: ${names.map(escapeHtml).join(', ')}</p>`;
        }
      }

      pending = {
        hero: r.hero,
        weapons: r.weapons || [],
        equipment: r.equipment || [],
        deck: r.deck || [],
        label: r.deckName || 'Pasted deck',
        opts: opts,
        loadout: ld,
        pos: pos,
        fromPaste: true,
        pasteText: text,
      };
    } else {
      pending = null;
    }

    summaryEl.innerHTML = html;
    modal.querySelector('#dk-load').disabled = !valid;
  }

  // Show modal
  modal.classList.add('is-active');
  document.documentElement.classList.add('is-clipped');

  // Initial render of precons list
  renderPreconList('');
}
