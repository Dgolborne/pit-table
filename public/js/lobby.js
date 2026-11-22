// public/js/lobby.js
import { api, ApiError, me, setName, setToken, getToken, FORMATS, LANGUAGES, escapeHtml, timeAgo, cardImg } from './api.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// --- Icons helper ---
function icons() {
  window.lucide?.createIcons();
}

// --- Modals ---
function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('is-active');
}
function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('is-active');
}

// Close on [data-close] or .modal-background click
document.addEventListener('click', (e) => {
  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) {
    const modal = closeBtn.closest('.modal');
    if (modal) closeModal(modal.id);
    return;
  }
  const bg = e.target.closest('.modal-background');
  if (bg) {
    const modal = bg.closest('.modal');
    if (modal) closeModal(modal.id);
  }
});

// Escape closes all modals
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $$('.modal.is-active').forEach((m) => m.classList.remove('is-active'));
  }
});

// --- Name handling ---
let pendingNameResolve = null;

function updateNameLabel() {
  const name = me().name;
  $('#name-label').textContent = name || 'Set name';
}

$('#btn-name').addEventListener('click', () => {
  $('#name-input').value = me().name || '';
  openModal('modal-name');
});

$('#name-submit').addEventListener('click', () => {
  const val = $('#name-input').value.trim();
  if (val.length < 1 || val.length > 24) return;
  setName(val);
  updateNameLabel();
  closeModal('modal-name');
  if (pendingNameResolve) {
    pendingNameResolve(val);
    pendingNameResolve = null;
  }
});

function ensureName() {
  const current = me().name;
  if (current) return Promise.resolve(current);
  $('#name-input').value = '';
  openModal('modal-name');
  return new Promise((resolve) => {
    pendingNameResolve = resolve;
  });
}

// --- Populate selects ---
function populateSelects() {
  const fFormat = $('#f-format');
  FORMATS.forEach((f) => {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    fFormat.appendChild(opt);
  });

  const cFormat = $('#c-format');
  FORMATS.forEach((f) => {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    if (f === 'Ultimate Pit Fight') opt.selected = true;
    cFormat.appendChild(opt);
  });

  const fLanguage = $('#f-language');
  LANGUAGES.forEach((l) => {
    const opt = document.createElement('option');
    opt.value = l;
    opt.textContent = l;
    fLanguage.appendChild(opt);
  });

  const cLanguage = $('#c-language');
  LANGUAGES.forEach((l) => {
    const opt = document.createElement('option');
    opt.value = l;
    opt.textContent = l;
    if (l === 'English') opt.selected = true;
    cLanguage.appendChild(opt);
  });
}

// --- Toast helper ---
function showToast(message, duration = 4000) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.style.cssText = `position:fixed;bottom:2rem;left:50%;transform:translateX(-50%);z-index:100;padding:0.75rem 1.5rem;background:var(--panel-2,#111a2e);border:1px solid var(--line,#1e2a44);border-radius:10px;color:var(--text,#e6e9f2);font-size:0.9rem;box-shadow:0 4px 12px rgba(0,0,0,0.3);`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, duration);
}

// --- Lobby polling ---
const gamesMap = new Map();
let pollTimer = null;

function buildQuery() {
  const params = new URLSearchParams();
  const format = $('#f-format').value;
  const status = $('#f-status').value;
  const language = $('#f-language').value;
  if (format) params.set('format', format);
  if (status) params.set('status', status);
  if (language) params.set('language', language);
  const qs = params.toString();
  return '/api/lobby' + (qs ? '?' + qs : '');
}

function renderGameCard(game) {
  const seats = game.seats || [];
  const seatLimit = game.seatLimit || 4;
  const hasPassword = game.hasPassword;
  const viewers = game.viewers || 0;
  const startedAt = game.startedAt;
  const desc = game.desc;

  // Seats grid
  let seatsHtml = '';
  const bySeat = new Map(seats.map((s) => [s.seat, s]));
  for (let i = 0; i < seatLimit; i++) {
    if (bySeat.has(i)) {
      const seat = bySeat.get(i);
      const name = seat.name || 'Player';
      const initial = escapeHtml(name.charAt(0).toUpperCase());
      const heroName = seat.hero ? `<small class="pt-muted">${escapeHtml(seat.hero.name)}</small>` : '';
      // Like Convoke's commander art: a seated player's hero art fills their seat tile.
      const art = seat.hero && /^[A-Za-z0-9_-]+$/.test(seat.hero.img || '')
        ? ` has-art" style="background-image:linear-gradient(180deg,rgba(7,11,20,.15),rgba(7,11,20,.85)),url('${cardImg(seat.hero.img)}')` : '';
      seatsHtml += `
        <div class="seat${art}">
          <span class="avatar">${initial}</span>
          <span class="name">${escapeHtml(name)}</span>
          ${heroName}
        </div>`;
    } else {
      seatsHtml += `
        <div class="seat seat-empty">
          <i data-lucide="armchair"></i>
          <span class="label">Open seat</span>
        </div>`;
    }
  }

  // Lock badge
  const lockBadge = hasPassword ? `<span class="lock-badge"><i data-lucide="lock"></i></span>` : '';

  // Card badge (format)
  const SHORT = { 'Ultimate Pit Fight': 'UPF', 'Classic Constructed': 'CC', 'Living Legend': 'LL', 'Silver Age': 'SA' };
  const cardBadge = game.format ? `<span class="card-badge" title="${escapeHtml(game.format)}${game.competitive ? ' · Competitive' : ''}">${game.competitive ? '⚔ ' : ''}${escapeHtml(SHORT[game.format] || game.format)}</span>` : '';

  // Card meta
  let metaHtml = `
    <span><i data-lucide="eye"></i> ${viewers} viewers</span>
    <span><i data-lucide="users"></i> ${seats.length}/${seatLimit}</span>`;
  if (startedAt) {
    metaHtml += `<span><i data-lucide="clock"></i> ${timeAgo(startedAt)}</span>`;
  }

  // Title
  const title = game.name || 'Untitled Table';

  // Desc
  const descHtml = desc ? `<p class="card-desc">${escapeHtml(desc)}</p>` : '';

  // Chips
  const chipsHtml = `
    <span class="pt-chip">${escapeHtml(game.format || '')}</span>
    <span class="pt-chip">${escapeHtml(game.language || '')}</span>`;

  // Button
  let buttonHtml;
  if (seats.length < seatLimit) {
    buttonHtml = `<button class="button btn-grad" data-join="${game.id}"><i data-lucide="play"></i> Join</button>`;
  } else if (game.spectators) {
    buttonHtml = `<button class="button btn-ghost" data-spectate="${game.id}"><i data-lucide="eye"></i> Spectate</button>`;
  } else {
    buttonHtml = `<button class="button btn-ghost" disabled>Full</button>`;
  }

  return `
    <div class="table-card">
      ${lockBadge}
      ${cardBadge}
      <button class="card-del" data-del="${game.id}" title="Delete this table" aria-label="Delete this table"><i data-lucide="trash-2"></i></button>
      <div class="seats">${seatsHtml}</div>
      <div class="card-body">
        <div class="card-meta">${metaHtml}</div>
        <h3 class="card-title">${escapeHtml(title)}</h3>
        ${descHtml}
        <div class="chips">${chipsHtml}</div>
        ${buttonHtml}
      </div>
    </div>`;
}

async function deleteTable(id) {
  const game = gamesMap.get(id);
  const name = game?.name || 'this table';
  if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
  try {
    await api('POST', `/api/games/${id}/delete`, {}, getToken(id) || undefined);
    showToast('Table deleted');
    refresh();
  } catch (e) {
    showToast(e.code === 'in_use' ? 'Someone is still at that table — it can be deleted once everyone has left' : (e.message || 'Could not delete'));
  }
}

async function refresh() {
  if (document.hidden) return;
  try {
    const data = await api('GET', buildQuery());
    // Update stats
    $('#stat-tables').textContent = data.stats?.tables ?? 0;
    $('#stat-playing').textContent = data.stats?.playing ?? 0;
    $('#stat-online').textContent = data.stats?.online ?? 0;

    // Store games in map for lookup
    gamesMap.clear();
    const games = data.games || [];
    games.forEach((g) => gamesMap.set(g.id, g));

    // Render games
    const container = $('#games');
    if (games.length === 0) {
      container.innerHTML = '';
      $('#empty').classList.remove('is-hidden');
    } else {
      $('#empty').classList.add('is-hidden');
      container.innerHTML = games.map(renderGameCard).join('');
    }
    icons();
  } catch (err) {
    console.warn('Lobby refresh failed:', err);
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => {
    refresh().then(schedulePoll);
  }, 5000);
}

// Filter change triggers immediate refresh
['f-format', 'f-status', 'f-language'].forEach((id) => {
  document.getElementById(id).addEventListener('change', () => {
    clearTimeout(pollTimer);
    refresh().then(schedulePoll);
  });
});

// Visibility change
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    clearTimeout(pollTimer);
    refresh().then(schedulePoll);
  } else {
    clearTimeout(pollTimer);
  }
});

// --- Join/Spectate delegation ---
$('#games').addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-del]');
    if (delBtn) { e.stopPropagation(); deleteTable(delBtn.dataset.del); return; }
  const joinBtn = e.target.closest('[data-join]');
  if (joinBtn) {
    const id = joinBtn.dataset.join;
    const game = gamesMap.get(id);
    joinGame(id, 'player', game?.hasPassword, game?.name);
    return;
  }
  const spectateBtn = e.target.closest('[data-spectate]');
  if (spectateBtn) {
    const id = spectateBtn.dataset.spectate;
    const game = gamesMap.get(id);
    joinGame(id, 'spectator', game?.hasPassword, game?.name);
  }
});

let pendingJoin = null; // {id, as, hasPassword}

async function joinGame(id, as, hasPassword, name) {
  try {
    await ensureName();
  } catch {
    return;
  }

  if (hasPassword) {
    pendingJoin = { id, as };
    $('#pw-title').textContent = `Join “${name || 'Table'}”`;
    $('#pw-input').value = '';
    $('#pw-error').textContent = '';
    openModal('modal-password');
  } else {
    await doJoin(id, as, '');
  }
}

async function doJoin(id, as, password) {
  try {
    const res = await api('POST', `/api/games/${id}/join`, {
      pid: me().pid,
      name: me().name,
      password,
      as,
      token: getToken(id) || undefined,
    });
    setToken(id, res.token);
    location.href = '/game/' + id + (as === 'spectator' ? '?spectate=1' : '');
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'bad_password') {
        $('#pw-error').textContent = 'Wrong password';
      } else if (err.code === 'full') {
        closeModal('modal-password');
        showToast('Table is full — try spectating.');
      } else {
        closeModal('modal-password');
        showToast(err.message || 'Failed to join table.');
      }
    } else {
      closeModal('modal-password');
      showToast('Failed to join table.');
    }
  }
}

$('#pw-submit').addEventListener('click', () => {
  if (!pendingJoin) return;
  const password = $('#pw-input').value;
  const { id, as } = pendingJoin;
  pendingJoin = null;
  doJoin(id, as, password);
});

// --- Create game ---
let createVisibility = 'private';

$('#btn-create').addEventListener('click', async () => {
  try {
    await ensureName();
  } catch {
    return;
  }
  $('#c-player-name').value = me().name || '';
  $('#c-error').textContent = '';
  applyLastSettings();
  openModal('modal-create');
});

// Segmented visibility buttons
$$('[data-vis]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('[data-vis]').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    createVisibility = btn.dataset.vis;
  });
});

// Password toggle
$('#c-has-password').addEventListener('change', (e) => {
  const field = $('#c-password-field');
  if (e.target.checked) {
    field.classList.remove('is-hidden');
  } else {
    field.classList.add('is-hidden');
  }
});

async function submitCreate() {
  const playerName = $('#c-player-name').value.trim();
  if (!playerName) {
    $('#c-error').textContent = 'Please enter your name.';
    return;
  }

  const hasPassword = $('#c-has-password').checked;
  const password = hasPassword ? $('#c-password').value : '';
  if (hasPassword && !password) {
    $('#c-error').textContent = 'Please enter a password.';
    return;
  }

  const btn = $('#c-submit');
  btn.disabled = true;
  $('#c-error').textContent = '';

  try {
    const body = {
      name: $('#c-name').value.trim(),
      desc: $('#c-desc').value.trim(),
      format: $('#c-format').value,
      language: $('#c-language').value,
      visibility: createVisibility,
      seatLimit: Number($('#c-seats').value),
      spectators: $('#c-spectators').checked,
      spectatorChat: $('#c-spectator-chat').checked,
      competitive: $('#c-competitive').checked,
      pid: me().pid,
      playerName,
    };
    if (hasPassword) {
      body.password = password;
    }

    saveLastSettings(body);
    const res = await api('POST', '/api/games', body);
    setName(playerName);
    setToken(res.id, res.token);
    location.href = '/game/' + res.id;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'rate_limited') {
      $('#c-error').textContent = 'Slow down — too many tables created';
    } else {
      $('#c-error').textContent = err.message || 'Failed to create game.';
    }
  } finally {
    btn.disabled = false;
  }
}

$('#c-submit').addEventListener('click', (e) => {
  e.preventDefault();
  submitCreate();
});

$('#form-create').addEventListener('submit', (e) => {
  e.preventDefault();
  submitCreate();
});

// --- Filter presets (Convoke "Preset"): save / apply / delete combinations of lobby filters ---
const PRESET_KEY = 'pit:presets';
function loadPresets() { try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '[]'); } catch { return []; } }
function renderPresets() {
  const sel = $('#f-preset');
  const presets = loadPresets();
  sel.innerHTML = '<option value="">Preset</option>'
    + presets.map((p, i) => `<option value="${i}">${escapeHtml(p.name)}</option>`).join('')
    + '<option value="__save">+ Save current filters…</option>'
    + (presets.length ? '<option value="__clear">Clear presets</option>' : '');
}
$('#f-preset').addEventListener('change', (e) => {
  const v = e.target.value;
  const presets = loadPresets();
  if (v === '__save') {
    const name = [$('#f-format').value, $('#f-status').value, $('#f-language').value].filter(Boolean).join(' · ') || 'All tables';
    presets.push({ name, format: $('#f-format').value, status: $('#f-status').value, language: $('#f-language').value });
    try { localStorage.setItem(PRESET_KEY, JSON.stringify(presets.slice(-10))); } catch {}
    showToast(`Saved preset “${name}”`);
  } else if (v === '__clear') {
    try { localStorage.removeItem(PRESET_KEY); } catch {}
  } else if (v !== '') {
    const p = presets[Number(v)];
    if (p) { $('#f-format').value = p.format; $('#f-status').value = p.status; $('#f-language').value = p.language; }
    clearTimeout(pollTimer);
    refresh().then(schedulePoll);
  }
  renderPresets();
});
renderPresets();

// --- Use last settings (Convoke "Advanced") ---
const LAST_KEY = 'pit:lastCreate';
function saveLastSettings(body) {
  try {
    const { password, pid, playerName, ...rest } = body; // never store the password
    localStorage.setItem(LAST_KEY, JSON.stringify(rest));
  } catch {}
}
function applyLastSettings() {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch {}
  if (!last || !$('#c-use-last').checked) return;
  if (last.name) $('#c-name').value = last.name;
  if (last.desc) $('#c-desc').value = last.desc;
  if (last.format) $('#c-format').value = last.format;
  if (last.language) $('#c-language').value = last.language;
  if (last.seatLimit) $('#c-seats').value = String(last.seatLimit);
  $('#c-spectators').checked = last.spectators !== false;
  $('#c-spectator-chat').checked = last.spectatorChat !== false;
  $('#c-competitive').checked = !!last.competitive;
  if (last.visibility) $$('[data-vis]').forEach((b) => b.classList.toggle('is-active', b.dataset.vis === last.visibility));
  if (last.visibility) createVisibility = last.visibility;
}

// --- Find Match: join the fullest open public table matching current filters (no password) ---
$('#btn-find-match').addEventListener('click', async () => {
  try {
    const data = await api('GET', buildQuery());
    const open = (data.games || [])
      .filter((g) => !g.hasPassword && g.seats.length < g.seatLimit)
      .sort((a, b) => (b.seats.length / b.seatLimit) - (a.seats.length / a.seatLimit));
    if (!open.length) { showToast('No open tables match — create one!'); return; }
    await joinGame(open[0].id, 'player', false, open[0].name);
  } catch (err) {
    showToast(err.message || 'Find Match failed');
  }
});

// --- Join by code ---
$('#btn-join-code').addEventListener('click', () => {
  $('#code-input').value = '';
  $('#code-error').textContent = '';
  openModal('modal-join-code');
});

$('#code-submit').addEventListener('click', () => {
  const input = $('#code-input').value.trim();
  const match = input.match(/\/game\/([a-z0-9]{8})\b/i) || input.match(/^([a-z0-9]{8})$/i);
  if (!match) {
    $('#code-error').textContent = "That doesn't look like a table link";
    return;
  }
  location.href = '/game/' + match[1].toLowerCase();
});

// --- How it works ---
$('#btn-how').addEventListener('click', (e) => {
  e.preventDefault();
  openModal('modal-how');
});

// --- Init ---
function init() {
  populateSelects();
  updateNameLabel();
  icons();
  refresh().then(schedulePoll);
}

init();

// Lucide loads deferred, so also call on window load
window.addEventListener('load', () => {
  icons();
});
