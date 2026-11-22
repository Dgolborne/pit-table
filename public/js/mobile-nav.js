/**
 * Mobile bottom-tab navigation for the in-game room.
 * @module mobile-nav
 */

const TABS = ['table', 'card', 'chat', 'me'];
const KEY = 'pit:mtab';
/** Short landscape screens (phone on its side): video fills the screen, card/chat/controls live in a drawer. */
const LANDSCAPE = window.matchMedia('(max-height: 500px) and (orientation: landscape)');
let controlsAnchor = null;

/** Open or close the side drawer (landscape phones). */
export function setDrawer(open) {
  const room = document.getElementById('room');
  const btn = document.getElementById('drawer-toggle');
  if (!room) return;
  room.classList.toggle('drawer-open', !!open);
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** In landscape the controls move into the drawer (under card + chat); back to their own row otherwise. */
function placeControls() {
  const controls = document.getElementById('controls');
  const sidebar = document.getElementById('sidebar');
  if (!controls || !sidebar) return;
  if (!controlsAnchor) {
    controlsAnchor = document.createComment('controls-home');
    controls.parentNode.insertBefore(controlsAnchor, controls);
  }
  const phoneCam = document.documentElement.classList.contains('phone-cam'); // camera-only view keeps controls beside the video
  if (LANDSCAPE.matches && !phoneCam) {
    if (controls.parentNode !== sidebar) sidebar.appendChild(controls);
  } else {
    if (controls.parentNode === sidebar) controlsAnchor.parentNode.insertBefore(controls, controlsAnchor.nextSibling);
    setDrawer(false);
  }
}

/**
 * Switch the active mobile tab, updating DOM state and persistence.
 * @param {string} name - One of 'table' | 'card' | 'chat' | 'me'.
 */
export function setTab(name) {
  const room = document.getElementById('room');
  if (!room || !TABS.includes(name)) return;

  room.dataset.mtab = name;

  document.querySelectorAll('#mobile-tabs [data-mtab]').forEach((li) => {
    li.classList.toggle('is-active', li.dataset.mtab === name);
  });

  try { sessionStorage.setItem(KEY, name); } catch (_) { /* ignore */ }
}

/**
 * Initialize the mobile tab bar: wire clicks, restore last tab,
 * and react to pin events. Safe to call once on load.
 */
export function initMobileNav() {
  const room = document.getElementById('room');
  if (!room) return;

  const tabs = document.querySelectorAll('#mobile-tabs [data-mtab]');

  // Restore last tab, defaulting to 'table'
  let initial = 'table';
  try {
    const saved = sessionStorage.getItem(KEY);
    if (saved && TABS.includes(saved)) initial = saved;
  } catch (_) { /* ignore */ }
  setTab(initial);

  // Click handlers
  tabs.forEach((li) => {
    li.addEventListener('click', () => setTab(li.dataset.mtab));
  });

  // Pin event: landscape phones open the drawer; portrait phones jump to the card tab.
  window.addEventListener('pit:pinned', () => {
    if (LANDSCAPE.matches) setDrawer(true);
    else if (window.matchMedia('(max-width: 768px)').matches) setTab('card');
  });

  // Landscape drawer: edge handle toggles it; tapping the table closes it.
  document.getElementById('drawer-toggle')?.addEventListener('click', () => setDrawer(!room.classList.contains('drawer-open')));
  document.getElementById('tiles')?.addEventListener('click', () => { if (room.classList.contains('drawer-open')) setDrawer(false); });
  placeControls();
  LANDSCAPE.addEventListener?.('change', placeControls);
}
