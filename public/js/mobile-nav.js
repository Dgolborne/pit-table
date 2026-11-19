/**
 * Mobile bottom-tab navigation for the in-game room.
 * @module mobile-nav
 */

const TABS = ['table', 'card', 'chat', 'me'];
const KEY = 'pit:mtab';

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

  // Pin event: jump to card view on mobile
  window.addEventListener('pit:pinned', () => {
    if (window.matchMedia('(max-width: 768px)').matches) setTab('card');
  });
}
