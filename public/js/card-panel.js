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
    const btn = e.target.closest('.pitch-btn');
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
    btn.className = `pitch-btn pitch-btn-${key}`;
    btn.dataset.pitch = String(pitch);

    const dot = document.createElement('span');
    dot.className = 'pitch-btn-dot';
    btn.appendChild(dot);
    btn.appendChild(document.createTextNode(label));

    const num = document.createElement('span');
    num.className = 'pitch-btn-num';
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
