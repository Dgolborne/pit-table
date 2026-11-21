/**
 * Flesh and Blood playmat renderer.
 * @module digital/mat-layout
 */

const VALID_EQUIP_SLOTS = ['head', 'chest', 'arms', 'legs'];
const VALID_WEAPON_SLOTS = ['weaponL', 'weaponR'];

/**
 * Build a public-view model from a full own board state.
 * @param {object} st - Own board state.
 * @returns {object} Model shape for matHtml.
 */
export function modelFromState(st) {
  const zones = st.zones || {};
  const cards = st.cards || {};

  const weapons = (zones.weapons || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null, slot: c.slot ?? null };
  });

  const equipment = (zones.equipment || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null, faceDown: !!c.faceDown, slot: c.slot ?? null };
  });

  const arena = (st.arena || []).map((a) => {
    const c = cards[a.uid] || {};
    return {
      k: a.uid,
      id: c.id ?? null,
      faceDown: !!c.faceDown,
      x: a.x,
      y: a.y,
      rot: c.rot ?? 0,
      counters: c.counters ?? 0,
    };
  });

  const arsenal = (zones.arsenal || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null, faceDown: !!c.faceDown };
  });

  const pitch = (zones.pitch || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null };
  });

  const graveyard = (zones.graveyard || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null };
  });

  const banished = (zones.banished || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null };
  });

  const chain = (zones.chain || []).map((uid) => {
    const c = cards[uid] || {};
    return { k: uid, id: c.id ?? null };
  });

  return {
    heroId: st.heroId ?? null,
    weapons,
    equipment,
    arena,
    arsenal,
    pitch,
    graveyard,
    banished,
    chain,
    deckCount: (zones.deck || []).length,
    handCount: (zones.hand || []).length,
  };
}

/**
 * Render a Flesh and Blood playmat as an HTML string.
 * @param {object} model - Model shape from modelFromState or public view.
 * @param {object} [opts]
 * @param {boolean} [opts.interactive=false] - Add interactive classes.
 * @param {(id:string)=>string} opts.imgFor - Card image URL.
 * @param {(id:string)=>string} opts.nameOf - Card name.
 * @param {(id:string)=>number} opts.pitchOf - Pitch value 0..3.
 * @param {(str:string)=>string} opts.esc - HTML escape.
 * @returns {string} HTML string.
 */
export function matHtml(model, { interactive = false, imgFor, nameOf, pitchOf, esc }) {
  const card = (e, pos) => {
    let cls = 'dt-card';
    if (interactive) cls += ' dtp-card';
    if (e.faceDown) cls += ' is-back';
    if (e.rot === 90) cls += ' is-rot';
    const style = pos ? ` style="left:${(e.x * 100).toFixed(2)}%;top:${(e.y * 100).toFixed(2)}%"` : '';
    let inner = '';
    if (e.id && (interactive || !e.faceDown)) {
      inner += `<img src="${imgFor(e.id)}" alt="${esc(nameOf(e.id))}" loading="lazy" draggable="false">`;
    }
    if (e.counters) {
      inner += `<span class="dt-count">${Number(e.counters)}</span>`;
    }
    return `<div class="${cls}" data-uid="${Number(e.k)}"${style}>${inner}</div>`;
  };

  const stack = (list) => {
    let s = '<div class="fm-stack">';
    for (const e of list) s += card(e, false);
    if (list.length > 1) s += `<span class="fm-n">${list.length}</span>`;
    s += '</div>';
    return s;
  };

  const slot = (area, label, zone, inner, extra = '') => {
    return `<div class="fm-slot fm-${area}" data-zone="${zone}"${extra}><span class="fm-label">${label}</span>${inner}</div>`;
  };

  // Distribute weapons by slot
  const weaponMap = {};
  for (const w of model.weapons) {
    if (VALID_WEAPON_SLOTS.includes(w.slot)) {
      (weaponMap[w.slot] ||= []).push(w);
    } else {
      if (!weaponMap.weaponL || weaponMap.weaponL.length === 0) {
        (weaponMap.weaponL ||= []).push(w);
      } else {
        (weaponMap.weaponR ||= []).push(w);
      }
    }
  }

  // Distribute equipment by slot
  const equipMap = {};
  for (const eq of model.equipment) {
    if (VALID_EQUIP_SLOTS.includes(eq.slot)) {
      (equipMap[eq.slot] ||= []).push(eq);
    } else {
      let placed = false;
      for (const s of VALID_EQUIP_SLOTS) {
        if (!equipMap[s] || equipMap[s].length === 0) {
          (equipMap[s] ||= []).push(eq);
          placed = true;
          break;
        }
      }
      if (!placed) {
        (equipMap.arms ||= []).push(eq);
      }
    }
  }

  const head = equipMap.head || [];
  const chest = equipMap.chest || [];
  const arms = equipMap.arms || [];
  const legs = equipMap.legs || [];
  const weaponL = weaponMap.weaponL || [];
  const weaponR = weaponMap.weaponR || [];

  // Arena cards with position
  let arenaHtml = '';
  for (const a of model.arena) {
    arenaHtml += card(a, true);
  }

  // Graveyard: top card only + count
  const graveyard = model.graveyard;
  let graveInner = '';
  if (graveyard.length > 0) {
    graveInner += card(graveyard[graveyard.length - 1], false);
    graveInner += `<span class="fm-n">${graveyard.length}</span>`;
  }

  // Banished: top card + count
  const banished = model.banished;
  let banishInner = '';
  if (banished.length > 0) {
    banishInner += card(banished[banished.length - 1], false);
    banishInner += `<span class="fm-n">${banished.length}</span>`;
  }

  // Pitch total
  let pitchTotal = 0;
  for (const p of model.pitch) {
    if (p.id) pitchTotal += pitchOf(p.id);
  }

  // Chain cards
  let chainHtml = '';
  for (const c of model.chain) {
    chainHtml += card(c, false);
  }

  // Pitch fan
  let pitchHtml = '';
  for (const p of model.pitch) {
    pitchHtml += card(p, false);
  }

  const heroId = model.heroId;
  const deckCount = Number(model.deckCount || 0);

  const mat = /^[a-z]{1,12}$/.test(model.mat || '') ? model.mat : 'teal';
  return `<div class="fm${interactive ? ' fm-own' : ' fm-mirror'}" data-mat="${mat}">
  ${slot('chain', 'Combat chain', 'chain', `<div class="fm-row">${chainHtml}</div>`)}
  ${slot('head', 'Head', 'equipment', stack(head), ' data-slot="head"')}
  <div class="fm-arena" data-zone="arena"><span class="fm-label">Arena</span>${arenaHtml}</div>
  ${slot('grave', 'Graveyard', 'graveyard', graveInner)}
  ${slot('chest', 'Chest', 'equipment', stack(chest), ' data-slot="chest"')}
  ${slot('arms', 'Arms', 'equipment', stack(arms), ' data-slot="arms"')}
  ${slot('wl', 'Weapon', 'weapons', stack(weaponL), ' data-slot="weaponL"')}
  <div class="fm-slot fm-hero" data-zone="hero"><span class="fm-label">Hero</span>${heroId ? `<div class="dt-card fm-hero-card" data-id="${esc(heroId)}"><img src="${imgFor(heroId)}" alt="${esc(nameOf(heroId))}" loading="lazy" draggable="false"></div>` : ''}</div>
  ${slot('wr', 'Weapon', 'weapons', stack(weaponR), ' data-slot="weaponR"')}
  ${slot('pitch', `Pitch${pitchTotal ? ` <b class="fm-pitch">⚡ ${pitchTotal}</b>` : ''}`, 'pitch', `<div class="fm-fan">${pitchHtml}</div>`)}
  ${slot('deck', 'Deck', 'deck', (deckCount > 0 ? '<div class="dt-card is-back fm-deckback"></div>' : '') + `<span class="fm-n">${Number(deckCount)}</span>`)}
  ${slot('legs', 'Legs', 'equipment', stack(legs), ' data-slot="legs"')}
  ${slot('arsenal', 'Arsenal', 'arsenal', stack(model.arsenal))}
  ${slot('banish', 'Banished', 'banished', banishInner)}
</div>`;
}
