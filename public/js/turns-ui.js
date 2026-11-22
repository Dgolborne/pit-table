import { escapeHtml } from './api.js';
import { loadMat, MatOverlay, calibrate, ZoneTracker, zoneToVideo, ZONES, loadPitchSpot, savePitchSpot, saveMat, pickPoint, pickCard, zoneWidthNorm, isQuadMat } from './mat.js';

export class TurnsUI {
  constructor({ S, act, toast, recognizeSelf, scanSelf, cards, sendTo, isLocalCam, targetPid }) {
    this.S = S;
    this.act = act;
    this.toast = toast;
    this.sendTo = sendTo || (() => false);
    this.isLocalCam = isLocalCam || ((pid) => pid === S.you?.pid);
    this.targetPid = targetPid || (() => S.you?.pid);
    this.recognizeSelf = recognizeSelf;
    this.cards = cards;
    this.mat = loadMat();
    this.pitchSpot = loadPitchSpot();
    this.autoPitch = true;
    try {
      this.autoPitch = localStorage.getItem('pit:autopitch') !== '0';
    } catch {}
    // Resources are derived from what is currently on the mat: PITCH stack (gen) and COMBAT CHAIN costs (used).
    this.watcher = new ZoneTracker({
      recognize: (nx, ny) => recognizeSelf(nx, ny, { detect: { cardW: this._zoneCardW() } }),
      scan: (rect) => scanSelf(rect, { cardWNorm: this._zoneCardWNorm(), max: 8 }),
      cards,
      onState: (st) => this._syncState(st),
    });
    this.watcher.onTick = (s) => this._showWatch(s);
    this.isRotatedFn = () => false;
    this._mounted = false;
    this._lastTurnN = null;
  }

  setRotatedFn(fn) {
    this.isRotatedFn = fn;
  }

  isRotated(pid) {
    return this.isRotatedFn ? this.isRotatedFn(pid) : false;
  }

  mountControls() {
    if (this._mounted) return;
    this._mounted = true;

    const controls = document.getElementById('controls');
    if (controls) {
      const frag = document.createDocumentFragment();

      const btnStart = document.createElement('button');
      btnStart.id = 'btn-start';
      btnStart.className = 'button is-small btn-ghost';
      btnStart.innerHTML = `<i data-lucide="play"></i> Start game`;
      frag.appendChild(btnStart);

      const btnEndTurn = document.createElement('button');
      btnEndTurn.id = 'btn-end-turn';
      btnEndTurn.className = 'button is-small btn-grad';
      btnEndTurn.innerHTML = `<i data-lucide="skip-forward"></i> End turn`;
      frag.appendChild(btnEndTurn);

      const btnCalibrate = document.createElement('button');
      btnCalibrate.id = 'btn-calibrate';
      btnCalibrate.className = 'button is-small btn-ghost';
      btnCalibrate.innerHTML = `<i data-lucide="scan"></i> Calibrate mat`;
      frag.appendChild(btnCalibrate);

      const btnPitchSpot = document.createElement('button');
      btnPitchSpot.id = 'btn-pitchspot';
      btnPitchSpot.className = 'button is-small btn-ghost';
      btnPitchSpot.innerHTML = `<i data-lucide="crosshair"></i> Set pitch spot`;
      btnPitchSpot.title = 'Tap your pitch pile once so pitched cards are counted (no mat calibration needed)';
      frag.appendChild(btnPitchSpot);

      const label = document.createElement('label');
      label.className = 'pt-chip';
      label.title = 'Auto-count cards placed in your PITCH zone during your turn';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.id = 'chk-autopitch';
      chk.checked = this.autoPitch;
      label.appendChild(chk);
      label.append(' Auto pitch');
      frag.appendChild(label);

      const watch = document.createElement('span');
      watch.id = 'pitch-watch';
      watch.className = 'pt-chip pitch-watch';
      watch.textContent = 'Pitch watch: off';
      frag.appendChild(watch);

      controls.appendChild(frag);
    }

    const tableFormat = document.getElementById('table-format');
    if (tableFormat && tableFormat.parentNode) {
      const banner = document.createElement('span');
      banner.id = 'turn-banner';
      banner.className = 'pt-chip is-hidden';
      tableFormat.parentNode.insertBefore(banner, tableFormat.nextSibling);
    }

    window.lucide?.createIcons();

    // Bind start button with confirm toggle
    const btnStart = document.getElementById('btn-start');
    if (btnStart) {
      let confirming = false;
      let confirmTimer = null;
      let originalText = '';
      btnStart.addEventListener('click', async () => {
        if (!this.S.turn) {
          try { await this.act({ type: 'start' }); } catch (err) { this.toast(err.message || 'Failed to start game'); }
          return;
        }
        if (!confirming) {
          confirming = true;
          originalText = btnStart.innerHTML;
          btnStart.innerHTML = `<i data-lucide="play"></i> Click again to restart`;
          window.lucide?.createIcons();
          confirmTimer = setTimeout(() => {
            confirming = false;
            btnStart.innerHTML = originalText;
            window.lucide?.createIcons();
          }, 3000);
        } else {
          clearTimeout(confirmTimer);
          confirming = false;
          btnStart.innerHTML = originalText;
          window.lucide?.createIcons();
          try {
            await this.act({ type: 'start' });
          } catch (err) {
            this.toast(err.message || 'Failed to start game');
          }
        }
      });
    }

    const btnEndTurn = document.getElementById('btn-end-turn');
    if (btnEndTurn) {
      btnEndTurn.addEventListener('click', async () => {
        try {
          await this.act({ type: 'endTurn' });
        } catch (err) {
          this.toast(err.message || 'Failed to end turn');
        }
      });
    }

    const btnSpot = document.getElementById('btn-pitchspot');
    if (btnSpot) {
      btnSpot.addEventListener('click', () => {
        const target = this.targetPid();
        const tile = document.querySelector(`.tile[data-pid="${target}"]`);
        if (!tile) { this.toast('Player tile not found'); return; }
        const local = this.isLocalCam(target);
        const name = this._nameFor(target);
        pickCard(tile, {
          isRotated: () => this.isRotated(target),
          onDone: (p) => {
            if (local) {
              this.pitchSpot = p;
              savePitchSpot(p);
              this.watcher.setPitchSpot(p);
              this.render();
              this.toast('Pitch spot set — pitched cards are counted (before the game starts and on your turn)');
            } else if (this.sendTo(target, { t: 'spot-set', p })) {
              this.toast(`Pitch spot sent to ${name}`);
            } else {
              this.toast(`Not connected to ${name} yet`);
            }
          },
          onCancel: () => this.toast('Cancelled'),
        });
      });
    }

    const btnCalibrate = document.getElementById('btn-calibrate');
    if (btnCalibrate) {
      btnCalibrate.addEventListener('click', () => {
        const target = this.targetPid();
        const tile = document.querySelector(`.tile[data-pid="${target}"]`);
        if (!tile) {
          this.toast('Player tile not found');
          return;
        }
        const local = this.isLocalCam(target);
        const name = this._nameFor(target);
        calibrate(tile, {
          isRotated: () => this.isRotated(target),
          save: local,
          onDone: (m) => {
            if (local) {
              this.mat = m;
              this.watcher.setMat(m);
              this.render(); // start watching immediately if it's my turn
              this.showOverlay(4000);
              this.toast('Mat calibrated');
            } else if (this.sendTo(target, { t: 'mat-set', m })) {
              this.toast(`Mat calibration sent to ${name}`);
            } else {
              this.toast(`Not connected to ${name} yet`);
            }
          },
          onCancel: () => this.toast('Calibration cancelled'),
        });
      });
    }

    const chkAutoPitch = document.getElementById('chk-autopitch');
    if (chkAutoPitch) {
      chkAutoPitch.addEventListener('change', () => {
        this.autoPitch = chkAutoPitch.checked;
        try {
          localStorage.setItem('pit:autopitch', this.autoPitch ? '1' : '0');
        } catch {}
      });
    }

    // Event delegation on #tiles for pitch buttons
    const tiles = document.getElementById('tiles');
    if (tiles) {
      tiles.addEventListener('click', async (e) => {
        const useBtn = e.target.closest('.pitch-use');
        const gainBtn = e.target.closest('.pitch-gain');
        const resetBtn = e.target.closest('.pitch-reset');
        if (!useBtn && !gainBtn && !resetBtn) return;

        e.stopPropagation();
        e.preventDefault();

        const tile = e.target.closest('.tile');
        if (!tile) return;
        const pid = tile.dataset.pid;
        if (!pid) return;

        let body;
        if (useBtn) {
          body = { type: 'pitch', op: 'use', amount: e.shiftKey ? 3 : 1, target: pid };
        } else if (gainBtn) {
          body = { type: 'pitch', op: 'gain', amount: 1, target: pid };
        } else {
          body = { type: 'pitch', op: 'reset', target: pid };
        }

        try {
          await this.act(body);
        } catch (err) {
          this.toast(err.message || 'Pitch action failed');
        }
      });
    }
  }

  render() {
    const S = this.S;
    const me = S.you?.pid;
    const isSpectator = S.you?.role === 'spectator';
    const isHost = me === S.game?.hostPid;
    const turn = S.turn;

    // Banner
    const banner = document.getElementById('turn-banner');
    if (banner) {
      if (turn) {
        const currentName = this._nameFor(turn.current);
        const youSuffix = turn.current === me ? ' (you)' : '';
        const dirIcon = turn.dir === 1 ? '↻' : '↺';
        const cur = S.seats?.find(s => s.pid === turn.current);
        const avail = cur?.pitch?.avail ?? 0;
        banner.innerHTML = `Turn ${turn.n} · ${escapeBanner(currentName)}${youSuffix} ${dirIcon} <span class="banner-avail" title="Resources available to the active player">⚡ ${avail}</span>`;
        banner.classList.remove('is-hidden');
      } else {
        banner.classList.add('is-hidden');
      }
    }

    // Start button visibility
    const btnStart = document.getElementById('btn-start');
    if (btnStart) {
      const hostSeated = (S.seats || []).some((s) => s.pid === S.game?.hostPid);
      const show = !isSpectator && (isHost || !hostSeated) && S.you?.role === 'player';
      btnStart.style.display = show ? '' : 'none';
      if (show) {
        const label = turn ? 'Restart' : 'Start game';
        const icon = btnStart.querySelector('i');
        const textNode = [...btnStart.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
        if (textNode) textNode.textContent = ` ${label}`;
      }
    }

    // End turn button visibility
    const btnEndTurn = document.getElementById('btn-end-turn');
    if (btnEndTurn) {
      const show = !isSpectator && turn && (me === turn.current || isHost);
      btnEndTurn.style.display = show ? '' : 'none';
    }

    // Calibrate and autopitch visibility
    const btnCalibrate = document.getElementById('btn-calibrate');
    if (btnCalibrate) {
      btnCalibrate.style.display = ''; // anyone can calibrate the spotlighted player
    }
    const btnSpot = document.getElementById('btn-pitchspot');
    if (btnSpot) btnSpot.style.display = '';
    const chkAutoPitch = document.getElementById('chk-autopitch');
    if (chkAutoPitch) {
      const parentLabel = chkAutoPitch.closest('label');
      if (parentLabel) parentLabel.style.display = isSpectator ? 'none' : '';
    }

    // Tiles: turn highlight + pitch UI
    for (const tile of document.querySelectorAll('.tile[data-pid]')) {
      const pid = tile.dataset.pid;
      const isCurrent = turn && pid === turn.current;
      tile.classList.toggle('is-turn', !!isCurrent);

      let overlay = tile.querySelector('.tile-overlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'tile-overlay';
        tile.appendChild(overlay);
      }

      let pitchEl = overlay.querySelector('.tile-pitch');
      if (!pitchEl) {
        pitchEl = document.createElement('div');
        pitchEl.className = 'tile-pitch';
        pitchEl.innerHTML = `
          <span class="pitch-avail" title="Available resources"></span>
          <span class="pitch-detail pt-muted"></span>
          <button class="pitch-btn pitch-use" title="Spend 1 (shift = 3)">−</button>
          <button class="pitch-btn pitch-gain" title="Gain 1 resource">+</button>
          <button class="pitch-btn pitch-reset" title="Reset pitch">⟲</button>
        `;
        overlay.appendChild(pitchEl);
      }

      const seat = S.seats?.find(s => s.pid === pid);
      const pitch = seat?.pitch || { gen: 0, used: 0, avail: 0, cards: [] };

      const availEl = pitchEl.querySelector('.pitch-avail');
      if (availEl) availEl.textContent = `⚡ ${pitch.avail}`;

      const detailEl = pitchEl.querySelector('.pitch-detail');
      if (detailEl) {
        detailEl.textContent = `${pitch.gen} pitched · ${pitch.used} used`;
        const pitched = pitch.cards.map(c => `${c.name} (+${c.pitch})`).join('\n') || 'nothing';
        const played = (pitch.chain || []).map(c => `${c.name} (cost ${c.cost})`).join('\n') || 'nothing';
        const cardList = `Pitched:\n${pitched}\n\nCombat chain:\n${played}`;
        detailEl.title = cardList;
      }

      // Hide buttons for spectators
      const btns = pitchEl.querySelectorAll('.pitch-btn');
      for (const b of btns) {
        b.style.display = isSpectator ? 'none' : '';
      }
    }

    // Watcher
    const active = this.autoPitch && (this.mat || this.pitchSpot) && (!turn || turn.current === me) && S.you?.role === 'player' && !S.linked; // no game started yet: always count pitch
    this.watcher.setMat(this.mat);
    this.watcher.setPitchSpot(this.pitchSpot);
    this.watcher.setActive(active);
    this._showWatch(this.watcher.lastSeen);

    if (turn && turn.current === me && this._lastTurnN !== turn.n) {
      this.showOverlay(3000);
    }
    this._lastTurnN = turn ? turn.n : null;
  }

  /** Another player calibrated my mat or set my pitch spot from their screen; returns true when handled */
  applyRemote(fromPid, msg) {
    const inUnit = (a) => Array.isArray(a) && a.length === 2 && a.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
    if (msg.t === 'mat-set') {
      const m = msg.m;
      let mat;
      if (m && isQuadMat(m)) {
        mat = { tl: [m.quad[0][0], m.quad[0][1]], br: [m.quad[2][0], m.quad[2][1]], quad: m.quad.map((p) => [p[0], p[1]]) };
      } else if (m && inUnit(m.tl) && inUnit(m.br) && m.tl[0] < m.br[0] && m.tl[1] < m.br[1]) {
        mat = { tl: [m.tl[0], m.tl[1]], br: [m.br[0], m.br[1]] };
      } else return true;
      saveMat(mat);
      this.mat = mat;
      this.watcher.setMat(mat);
      this.render();
      this.showOverlay(4000);
      this.toast(`${this._nameFor(fromPid)} calibrated your mat`);
      return true;
    }
    if (msg.t === 'spot-set') {
      const ok2 = inUnit(msg.p);
      const ok3 = Array.isArray(msg.p) && msg.p.length === 3 && inUnit(msg.p.slice(0, 2)) && Number.isFinite(msg.p[2]) && msg.p[2] > 0.01 && msg.p[2] <= 0.5;
      if (!ok2 && !ok3) return true;
      const p = ok3 ? [msg.p[0], msg.p[1], msg.p[2]] : [msg.p[0], msg.p[1]];
      this.pitchSpot = p;
      savePitchSpot(p);
      this.watcher.setPitchSpot(p);
      this.render();
      this.toast(`${this._nameFor(fromPid)} set your pitch spot`);
      return true;
    }
    return false;
  }

  _showWatch(s) {
    const el = document.getElementById('pitch-watch');
    if (!el) return;
    if (this.S.linked) { el.textContent = 'Pitch watch: runs on your camera device'; return; }
    if (!this.watcher.active) {
      el.textContent = (this.mat || this.pitchSpot) ? 'Pitch watch: waiting for your turn' : 'Pitch watch: off — set your pitch spot';
      return;
    }
    el.textContent = s && s.name ? `Pitch watch: sees ${s.name} (${Math.round((s.conf || 0) * 100)}%)` : 'Pitch watch: watching — no card found';
    el.classList.toggle('is-green', !!(s && s.name && (s.conf || 0) >= 0.25));
  }

  _nameFor(pid) {
    if (!pid) return '?';
    const seat = this.S.seats?.find(s => s.pid === pid);
    const spectator = this.S.spectators?.find(s => s.pid === pid);
    return (seat || spectator)?.name || 'Unknown';
  }

  _syncState(st) {
    this.act({ type: 'pitch', op: 'set', gen: st.gen, used: st.used, cards: st.pitchStack, chain: st.chain })
      .catch((err) => this.toast(err.message || 'Pitch sync failed'));
  }

  _zoneCardWNorm() {
    if (this.mat) return zoneWidthNorm(this.mat, 'pitch');
    return this.pitchSpot && this.pitchSpot.length === 3 ? this.pitchSpot[2] : undefined;
  }

  _autoPitch(c) {
    this.act({ type: 'pitch', op: 'add', card: { name: c.name, pitch: c.pitch } })
      .then(() => this.toast(`Pitched ${c.name} (+${c.pitch})`))
      .catch((err) => this.toast(err.message || 'Auto-pitch failed'));
  }

  _zoneCardW() {
    const wn = this._zoneCardWNorm();
    if (!wn) return undefined;
    const tile = document.querySelector(`.tile[data-pid="${this.S.you?.pid}"]`);
    if (!tile) return undefined;
    const video = tile.querySelector('video');
    if (!video || !video.videoWidth) return undefined;
    return wn * video.videoWidth;
  }

  showOverlay(ms) {
    if (!this.mat) return;
    const tile = document.querySelector(`.tile[data-pid="${this.S.you?.pid}"]`);
    if (!tile) return;
    const ov = new MatOverlay(tile, { isRotated: () => this.isRotated(this.S.you.pid) });
    ov.draw(this.mat, { highlight: 'pitch' });
    setTimeout(() => ov.hide(), ms);
  }

  destroy() {
    this.watcher.stop();
  }
}

/** Minimal HTML escape for the banner name. */
function escapeBanner(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
