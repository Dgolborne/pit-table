/** @type {string} */
const DOCK_ID = 'life-dock';

/** @type {string} */
const VALUE_ID = 'life-dock-value';

/** @type {number} */
const LOW_THRESHOLD = 5;

/**
 * Mount the life dock into the given host element.
 * If `#life-dock` already exists it is reused and only the onDelta callback is rebound.
 * @param {{ host: HTMLElement, onDelta: (delta: number) => void }} opts
 * @returns {HTMLElement} The root `.life-dock` element.
 */
export function mountLifeDock({ host, onDelta }) {
  let dock = document.getElementById(DOCK_ID);

  if (!dock) {
    dock = buildDock();
    host.appendChild(dock);
  }

  /* Remove previous listener by replacing the node's clone-free approach:
     store reference and rebind via a wrapper. */
  if (dock._onDeltaHandler) {
    dock.removeEventListener('click', dock._onDeltaHandler);
  }

  /** @param {MouseEvent} e */
  const handler = (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('[data-delta]');
    if (!btn) return;
    const delta = Number(btn.dataset.delta);
    if (Number.isFinite(delta)) onDelta(delta);
  };

  dock.addEventListener('click', handler);
  dock._onDeltaHandler = handler;

  return /** @type {HTMLElement} */ (dock);
}

/**
 * Update the displayed life total and toggle low-life styling.
 * No-op when the dock element does not exist in the DOM.
 * @param {number} life - The current life total (must be finite).
 * @returns {void}
 */
export function setLifeDock(life) {
  const valueEl = document.getElementById(VALUE_ID);
  if (!valueEl) return;

  if (Number.isFinite(life)) {
    valueEl.textContent = String(life);
  }

  const dock = document.getElementById(DOCK_ID);
  if (!dock) return;

  if (Number.isFinite(life) && life <= LOW_THRESHOLD) {
    dock.classList.add('is-low');
  } else {
    dock.classList.remove('is-low');
  }
}

/**
 * Show or hide the life dock by toggling Bulma's `is-hidden` class.
 * No-op when the dock element does not exist in the DOM.
 * @param {boolean} visible - Whether the dock should be visible.
 * @returns {void}
 */
export function showLifeDock(visible) {
  const dock = document.getElementById(DOCK_ID);
  if (!dock) return;

  if (visible) {
    dock.classList.remove('is-hidden');
  } else {
    dock.classList.add('is-hidden');
  }
}

/**
 * Build the life-dock DOM tree entirely with createElement.
 * @returns {HTMLElement} The root `.life-dock` element.
 */
function buildDock() {
  const dock = document.createElement('div');
  dock.id = DOCK_ID;
  dock.className = 'life-dock';
  dock.setAttribute('role', 'group');
  dock.setAttribute('aria-label', 'My life');

  const label = document.createElement('span');
  label.className = 'life-dock-label';
  label.textContent = 'My life';
  dock.appendChild(label);

  /** @type {Array<{ delta: string, ariaLabel: string, text: string, big?: boolean }>} */
  const buttonsBefore = [
    { delta: '-5', ariaLabel: 'Lose 5 life', text: '\u22125' },
    { delta: '-1', ariaLabel: 'Lose 1 life', text: '\u22121', big: true },
  ];

  for (const cfg of buttonsBefore) {
    dock.appendChild(makeButton(cfg));
  }

  const value = document.createElement('span');
  value.id = VALUE_ID;
  value.className = 'life-dock-value';
  value.setAttribute('aria-live', 'polite');
  value.textContent = '\u2013';
  dock.appendChild(value);

  /** @type {Array<{ delta: string, ariaLabel: string, text: string, big?: boolean }>} */
  const buttonsAfter = [
    { delta: '1', ariaLabel: 'Gain 1 life', text: '+1', big: true },
    { delta: '5', ariaLabel: 'Gain 5 life', text: '+5' },
  ];

  for (const cfg of buttonsAfter) {
    dock.appendChild(makeButton(cfg));
  }

  return dock;
}

/**
 * Create a single life-dock button.
 * @param {{ delta: string, ariaLabel: string, text: string, big?: boolean }} cfg
 * @returns {HTMLButtonElement}
 */
function makeButton(cfg) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'life-dock-btn' + (cfg.big ? ' is-big' : '');
  btn.dataset.delta = cfg.delta;
  btn.setAttribute('aria-label', cfg.ariaLabel);
  btn.textContent = cfg.text;
  return btn;
}
