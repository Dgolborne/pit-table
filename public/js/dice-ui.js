const TUMBLE_TICK_MS = 70;
const ROUND_MS_FIRST = 1800;
const ROUND_MS_LATER = 1300;
const CLOSE_AFTER_MS = 5000;
const TIE_DISPLAY_MS = 700;
const DICE_SIDES = 20;

let lastRollSeq = null;

/**
 * Show the dice-roll overlay if a new multi-player roll is detected.
 * @param {{ gameId: string, turn: object|null, seats: Array }} opts
 * @returns {boolean} true when the overlay was opened
 */
export function maybeShowDiceRoll({ gameId, turn, seats }) {
  if (!turn || !turn.rollAt || !Array.isArray(turn.rolls) || turn.rolls.length < 2) return false;
  const key = `pit:dice:${gameId}`;
  try {
    if (sessionStorage.getItem(key) === String(turn.rollAt)) return false;
    sessionStorage.setItem(key, String(turn.rollAt));
  } catch (_e) { /* storage unavailable */ }
  document.getElementById('dice-overlay')?.remove();
  showDiceOverlay({ turn, seats });
  return true;
}

/**
 * Build and animate the dice-roll overlay.
 * @param {{ turn: object, seats: Array }} opts
 */
export function showDiceOverlay({ turn, seats }) {
  const timers = [];
  const root = buildOverlay(turn, seats);
  document.body.appendChild(root);
  const players = [...root.querySelectorAll('.dice-player')];
  const resultEl = root.querySelector('.dice-result');
  const closeBtn = root.querySelector('.dice-close');

  /** Remove overlay and clear all timers. */
  function closeOverlay() {
    timers.forEach(clearTimeout);
    timers.length = 0;
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  closeBtn.addEventListener('click', closeOverlay);
  root.addEventListener('click', (e) => { if (e.target === root) closeOverlay(); });

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) {
    players.forEach((p) => { p.querySelector('.dice-num').textContent = p.dataset.final; });
    finish(root, players, resultEl, turn, seats);
    timers.push(setTimeout(closeOverlay, CLOSE_AFTER_MS));
    return;
  }

  const maxRounds = Math.max(...turn.rolls.map((r) => r.rolls.length));
  let round = 0;

  /** Run a single animation round. */
  function runRound() {
    if (round >= maxRounds) {
      finish(root, players, resultEl, turn, seats);
      timers.push(setTimeout(closeOverlay, CLOSE_AFTER_MS));
      return;
    }
    const isTie = round > 0 && turn.rolls.some((r) => r.rolls.length === round + 1);
    if (isTie) {
      resultEl.textContent = 'Tie \u2014 rolling again';
      timers.push(setTimeout(() => { resultEl.textContent = ''; doRound(); }, TIE_DISPLAY_MS));
    } else {
      doRound();
    }
  }

  /** Start tumbling for the current round. */
  function doRound() {
    const r = round;
    players.forEach((p) => {
      const entry = turn.rolls.find((e) => e.pid === p.dataset.pid);
      if (!entry || entry.rolls.length <= r) {
        p.classList.add('is-out');
      } else {
        p.querySelector('.dice-die').classList.add('is-rolling');
      }
    });
    const iv = setInterval(() => {
      players.forEach((p) => {
        if (p.classList.contains('is-out')) return;
        p.querySelector('.dice-num').textContent = String(1 + Math.floor(Math.random() * DICE_SIDES));
      });
    }, TUMBLE_TICK_MS);
    timers.push(iv);
    const delay = r === 0 ? ROUND_MS_FIRST : ROUND_MS_LATER;
    timers.push(setTimeout(() => {
      clearInterval(iv);
      players.forEach((p) => {
        const entry = turn.rolls.find((e) => e.pid === p.dataset.pid);
        if (entry && entry.rolls.length > r) {
          p.querySelector('.dice-num').textContent = String(entry.rolls[r]);
          p.querySelector('.dice-die').classList.remove('is-rolling');
        }
      });
      round++;
      timers.push(setTimeout(runRound, 300));
    }, delay));
  }

  runRound();
}

/** Build the overlay DOM tree. */
function buildOverlay(turn, seats) {
  const root = document.createElement('div');
  root.id = 'dice-overlay';
  root.className = 'dice-overlay';
  root.dataset.state = 'rolling';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Rolling for first player');

  const card = document.createElement('div');
  card.className = 'dice-card';

  const title = document.createElement('h2');
  title.className = 'dice-title';
  title.textContent = 'Rolling for first player';
  card.appendChild(title);

  const row = document.createElement('div');
  row.className = 'dice-row';
  turn.rolls.forEach((entry) => {
    const seat = seats.find((s) => s.pid === entry.pid);
    const player = document.createElement('div');
    player.className = 'dice-player';
    player.dataset.pid = entry.pid;
    player.dataset.final = String(entry.rolls[entry.rolls.length - 1]);

    const die = document.createElement('div');
    die.className = 'dice-die';
    const num = document.createElement('span');
    num.className = 'dice-num';
    num.textContent = '\u2014';
    die.appendChild(num);
    player.appendChild(die);

    const name = document.createElement('div');
    name.className = 'dice-name';
    name.textContent = seat ? seat.name : 'Player';
    player.appendChild(name);

    row.appendChild(player);
  });
  card.appendChild(row);

  const result = document.createElement('p');
  result.className = 'dice-result';
  result.setAttribute('aria-live', 'polite');
  card.appendChild(result);

  const btn = document.createElement('button');
  btn.className = 'button is-small btn-ghost dice-close';
  btn.textContent = 'Close';
  card.appendChild(btn);

  root.appendChild(card);
  return root;
}

/** Mark winner and set done state. */
function finish(root, players, resultEl, turn, seats) {
  const winnerSeat = seats.find((s) => s.pid === turn.current);
  const winnerName = winnerSeat ? winnerSeat.name : 'Player';
  players.forEach((p) => {
    if (p.dataset.pid === turn.current) p.classList.add('is-winner');
  });
  resultEl.textContent = `${winnerName} goes first`;
  root.dataset.state = 'done';
}

/**
 * Show toasts for new roll log entries.
 * @param {Array<{seq: number, kind: string, text: string}>} log
 * @param {(text: string) => void} toast
 */
export function noteRollLog(log, toast) {
  if (!log || !log.length) return;
  const maxSeq = Math.max(...log.map((e) => e.seq));
  if (lastRollSeq === null) {
    lastRollSeq = maxSeq;
    return;
  }
  const newRolls = log.filter((e) => e.kind === 'roll' && e.seq > lastRollSeq);
  if (newRolls.length) toast(newRolls[newRolls.length - 1].text);
  lastRollSeq = maxSeq;
}
