// public/js/cards-ui.js
import { cardImg, searchCards, escapeHtml, pitchClass } from './api.js';
import { CardNotes } from './card-notes.js';
import { CropTransfer } from './crop-xfer.js';
import { loadGlossary, buildMatcher, renderTypeLine } from './card-terms.js';

/** Below this confidence a camera guess is shown as "not sure" with one-tap alternatives. */
const LOW_CONF = 0.33;
/** How long to wait for the owner's full-resolution crop before guessing from the stream as well (ms). */
const CROP_FIRST_MS = 1200;
import { renderPitchSwitch, renderCardText, loadKeywords, showKeywordPopover } from './card-panel.js';

export class CardUI {
  constructor({ cards, selfPid, sendData, getVideo, isRotated, onHeroPick, submitFeedback, askShare, toast, notesRequest, onPinned, learnRequest }) {
    this.onPinned = onPinned;
    this.learnRequest = learnRequest;
    /** Version tag of the loaded index (learned examples belong to one index). */
    this.indexVer = null;
    this.crop = new CropTransfer({ sendData, getOwnVideo: () => this.getVideo(this.selfPid) });
    /** Card width per camera as a fraction of the frame width, learned from confident outlines (last 9). */
    this.cardSizes = new Map();
    const notesEl = document.getElementById('card-notes');
    this.notes = notesRequest && notesEl ? new CardNotes({ el: notesEl, request: notesRequest, toast }) : null;
    this.cards = cards;
    this.selfPid = selfPid;
    this.sendData = sendData;
    this.getVideo = getVideo;
    this.isRotated = isRotated;
    this.onHeroPick = onHeroPick;

    this.byName = new Map();
    for (const c of cards) {
      if (!this.byName.has(c.name)) this.byName.set(c.name, []);
      this.byName.get(c.name).push(c);
    }
    for (const list of this.byName.values()) {
      list.sort((a, b) => (a.pitch || 0) - (b.pitch || 0));
    }

    this.cardsById = new Map(cards.map((c) => [c.id, c]));
    this.indexById = new Map(cards.map((c, i) => [c.id, i]));
    this.glossary = {};
    /** Rules glossary (Comprehensive Rules): matcher + terms for tappable words in card text and type line. */
    this.terms = null;
    loadGlossary().then((g) => {
      this.terms = { matcher: buildMatcher(g.terms || {}), terms: g.terms || {}, source: g.source || '' };
      if (this._currentCard) { this.renderText(this._currentCard); this.renderType(this._currentCard); }
    });
    loadKeywords().then((g) => { this.glossary = g; if (this._currentCard) this.renderText(this._currentCard); });

    this.worker = null;
    this.recogReady = false;
    this.pendingJobs = new Map();
    this.pendingReplies = new Map();
    this.cache = new Map();
    this.lastEvent = null;
    this.stillTimer = null;
    this._searchDebounce = null;
    this.submitFeedback = submitFeedback;
    this.askShare = askShare;
    this.toast = toast;
    this.lastPin = null;
  }

  // --- Recognizer worker ---
  startRecognizer() {
    if (this.worker) return;
    const status = document.getElementById('recog-status');
    this.worker = new Worker('/js/recog-worker.js');
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        if (status) status.textContent = `Card recognition: loading ${Math.round(m.pct)}%`;
      } else if (m.type === 'ready') {
        this.recogReady = true;
        this.indexVer = m.ver || null;
        this.loadLearned();
        if (status) { status.textContent = 'Card recognition: ready'; status.classList.add('is-green'); }
      } else if (m.type === 'error') {
        if (status) status.textContent = 'Card recognition: error';
        console.error('Recognizer error', m);
      } else if (m.type === 'result' || m.type === 'scanResult') {
        const job = this.pendingJobs.get(m.id);
        if (job) { clearTimeout(job.timer); this.pendingJobs.delete(m.id); job.resolve(m.error ? { error: m.error } : m); }
      }
    };
    this.worker.onerror = (err) => {
      console.error('Recognizer worker error', err);
      if (status) status.textContent = 'Card recognition: error';
    };
    this.worker.postMessage({ type: 'init' });
  }

  _recognizeFrame(source, nx, ny, opts) {
    return new Promise((resolve) => {
      if (!this.recogReady || !source || source.videoWidth === 0) { resolve(null); return; }
      const w = source.videoWidth, h = source.videoHeight;
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0, w, h);
      let imageData;
      try { imageData = ctx.getImageData(0, 0, w, h); } catch { resolve(null); return; }
      const id = 'r' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const timer = setTimeout(() => { this.pendingJobs.delete(id); resolve(null); }, 15000);
      this.pendingJobs.set(id, { resolve, timer });
      const buf = imageData.data.buffer;
      this.worker.postMessage({ type: 'recognize', id, image: { data: buf, width: w, height: h }, x: nx * w, y: ny * h, opts: this._pxOpts(opts, w) }, [buf]);
    });
  }

  /** Recognize a card at pixel (px, py) of an ImageData (e.g. a crop received from the camera owner). */
  _recognizeImageData(imageData, px, py, opts) {
    return new Promise((resolve) => {
      if (!this.recogReady || !imageData) { resolve(null); return; }
      const w = imageData.width, h = imageData.height;
      const id = 'c' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const timer = setTimeout(() => { this.pendingJobs.delete(id); resolve(null); }, 15000);
      this.pendingJobs.set(id, { resolve, timer });
      const buf = imageData.data.buffer;
      this.worker.postMessage({ type: 'recognize', id, image: { data: buf, width: w, height: h }, x: px, y: py, opts: this._pxOpts(opts, w) }, [buf]);
    });
  }

  /** Turn { cardWNorm } (fraction of the image width) into the detector's pixel option. */
  _pxOpts(opts, width) {
    if (!opts || !opts.cardWNorm) return opts;
    const { cardWNorm, ...rest } = opts;
    return { ...rest, detect: { ...(rest.detect || {}), cardW: cardWNorm * width } };
  }

  /** Detector options for a camera: its usual card width, scaled for a crop (scale = frame width / crop width). */
  sizeOpts(pid, scale = 1) {
    const list = this.cardSizes.get(pid);
    if (!list || list.length < 2) return undefined;
    const sorted = [...list].sort((a, b) => a - b);
    return { cardWNorm: sorted[Math.floor(sorted.length / 2)] * scale };
  }

  /** Remember the card width of a confident outline (quad in full-frame normalised coordinates). */
  noteSize(pid, result) {
    if (!result || result.error || result.method !== 'quad' || !(result.conf >= LOW_CONF) || !result.quad) return;
    const [a, b] = result.quad;
    const w = Math.hypot(b[0] - a[0], (b[1] - a[1]) * 9 / 16);
    if (!(w > 0.02 && w < 0.4)) return;
    const list = this.cardSizes.get(pid) || [];
    list.push(w);
    if (list.length > 9) list.shift();
    this.cardSizes.set(pid, list);
  }

  /**
   * Find and recognize every card inside a normalized rect of a video frame.
   * @returns {Promise<{cards: Array, ms: number}|null>}
   */
  _scanFrame(source, rectNorm, opts) {
    return new Promise((resolve) => {
      if (!this.recogReady || !source || source.videoWidth === 0) { resolve(null); return; }
      const w = source.videoWidth, h = source.videoHeight;
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0, w, h);
      let imageData;
      try { imageData = ctx.getImageData(0, 0, w, h); } catch { resolve(null); return; }
      const id = 's' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const timer = setTimeout(() => { this.pendingJobs.delete(id); resolve(null); }, 30000);
      this.pendingJobs.set(id, { resolve, timer });
      const rect = { x0: rectNorm.x0 * w, y0: rectNorm.y0 * h, x1: rectNorm.x1 * w, y1: rectNorm.y1 * h };
      const opt = { ...(opts || {}) };
      if (opt.cardWNorm) { opt.cardW = opt.cardWNorm * w; delete opt.cardWNorm; }
      const buf = imageData.data.buffer;
      this.worker.postMessage({ type: 'scan', id, image: { data: buf, width: w, height: h }, rect, opts: opt }, [buf]);
    });
  }

  // --- Coordinates ---
  _eventToVideoNorm(e, video, rotated) {
    const rect = video.getBoundingClientRect();
    const elW = rect.width, elH = rect.height;
    if (elW === 0 || elH === 0) return null;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(elW / vw, elH / vh);
    const cw = vw * scale, ch = vh * scale;
    const offX = (elW - cw) / 2, offY = (elH - ch) / 2;
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (x < offX || x > offX + cw || y < offY || y > offY + ch) return null;
    let nx = (x - offX) / cw, ny = (y - offY) / ch;
    if (rotated) { nx = 1 - nx; ny = 1 - ny; }
    return { nx, ny };
  }

  _normToDisplay(video, rotated, nx, ny) {
    const rect = video.getBoundingClientRect();
    const elW = rect.width, elH = rect.height;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return { x: 0, y: 0 };
    const scale = Math.min(elW / vw, elH / vh);
    const cw = vw * scale, ch = vh * scale;
    const offX = (elW - cw) / 2, offY = (elH - ch) / 2;
    let x = nx, y = ny;
    if (rotated) { x = 1 - x; y = 1 - y; }
    return { x: offX + x * cw, y: offY + y * ch };
  }

  // --- Tile attach ---
  attachTile(tileEl, pid) {
    const video = tileEl.querySelector('video');
    if (!video) return;
    const rotated = () => this.isRotated(pid);

    // Cards are only guessed on click (no hover guesses).
    video.addEventListener('mouseleave', () => {
      clearTimeout(this.stillTimer);
      this.lastEvent = null;
      this.hideHover();
      const box = tileEl.querySelector('.recog-box');
      if (box) box.innerHTML = '';
    });

    video.addEventListener('click', (e) => {
      if (e.target.closest('.tile-life') || e.target.closest('.tile-top')) return;
      if (tileEl.closest('#tiles.has-focus') && !tileEl.classList.contains('is-focus')) return; // small tile: click picks it as the large view
      const n = this._eventToVideoNorm(e, video, rotated());
      if (n) this.lookup(pid, n.nx, n.ny, 'pin', e.clientX, e.clientY);
    });
  }

  // --- Lookup ---
  async lookup(pid, nx, ny, mode, cx, cy) {
    if (mode === 'pin') this.lastPinXY = { nx, ny };
    // Only the newest click may change what is shown: answers for earlier clicks arrive late and are dropped.
    const seq = this.lookupSeq = (this.lookupSeq || 0) + 1;
    const current = () => seq === this.lookupSeq;
    const key = `${pid}:${Math.round(nx * 25)}:${Math.round(ny * 25)}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && now - hit.t < 6000) {
      this.show(pid, hit.r, mode, cx, cy);
      return;
    }

    let result;
    if (pid === this.selfPid) {
      result = await this._recognizeFrame(this.getVideo(this.selfPid), nx, ny, this.sizeOpts(pid));
      if (result) result.source = 'local';
    } else {
      // Sharper picture: ask the owner's browser for a native-resolution crop around the point and recognize
      // it here (phones are too slow to run the model themselves). Only when the crop is slow to arrive do we
      // also guess from the stream, so a click normally costs one recognition, not two.
      const sharpOf = async (crop) => {
        if (!crop) return null;
        const r = await this._recognizeImageData(crop.imageData, nx * crop.fw - crop.ox, ny * crop.fh - crop.oy, this.sizeOpts(pid, crop.fw / crop.w));
        if (!r || r.error || !r.results?.length || !r.quad) return null;
        r.quad = r.quad.map(([qx, qy]) => [(qx * crop.w + crop.ox) / crop.fw, (qy * crop.h + crop.oy) / crop.fh]);
        r.source = 'owner-crop';
        return r;
      };
      const cropP = this.crop.request(pid, nx, ny);
      const early = await Promise.race([cropP, new Promise((res) => setTimeout(() => res(undefined), CROP_FIRST_MS))]);
      if (early) {
        result = await sharpOf(early);
      }
      if (!result) {
        // No crop yet (slow link, older client, or the crop was unusable): show a stream guess, then upgrade.
        const low = await this._recognizeFrame(this.getVideo(pid), nx, ny, this.sizeOpts(pid));
        if (low && !low.error) low.lowRes = true;
        if (!current()) return;
        const lowOk = low && !low.error && low.results?.length;
        if (lowOk) this.show(pid, low, mode, cx, cy);
        const sharp = early === undefined ? await sharpOf(await cropP) : null;
        if (!current()) return;
        result = sharp && (!lowOk || (sharp.conf ?? 0) >= (low.conf ?? 0) - 0.05) ? sharp : low;
        if (result === low && lowOk) { this.noteSize(pid, result); this.cache.set(key, { t: now, r: result }); return; }
      }
    }

    // Stale guard for hover
    if (mode === 'hover' && this.lastEvent) {
      const video = this.getVideo(pid);
      if (video) {
        const n2 = this._eventToVideoNorm(this.lastEvent, video, this.isRotated(pid));
        if (n2) {
          const key2 = `${pid}:${Math.round(n2.nx * 25)}:${Math.round(n2.ny * 25)}`;
          if (key2 !== key) return;
        }
      }
    }

    if (!current()) return;
    this.noteSize(pid, result);
    this.cache.set(key, { t: now, r: result });
    this.show(pid, result, mode, cx, cy);
  }

  async handleData(pid, msg) {
    if (!msg || !msg.t) return;
    if (this.crop.handleData(pid, msg)) return;
    if (msg.t === 'recog-req') {
      const r = await this._recognizeFrame(this.getVideo(this.selfPid), msg.x, msg.y);
      this.sendData(pid, { t: 'recog-res', id: msg.id, r });
    } else if (msg.t === 'recog-res') {
      const cb = this.pendingReplies.get(msg.id);
      if (cb) { this.pendingReplies.delete(msg.id); cb(msg.r); }
    } else if (msg.t === 'snap-req' && typeof msg.rid === 'string' && /^[a-z0-9]{12}$/.test(msg.rid)) {
      // Never upload our camera silently: the owner confirms each request.
      if (!this.askShare || !(await this.askShare(pid))) return;
      const frame = this.grabFrame(this.getVideo(this.selfPid), 1920);
      if (frame && this.submitFeedback) {
        this.submitFeedback({ rid: msg.rid, kind: 'frame', who: 'owner', frame }).catch(() => {});
      }
    }
  }

  // --- Resolve & show ---
  resolveCard(result) {
    if (!result || result.error || !result.results?.length) return null;
    const top = result.results[0];
    let card = this.cards[top.cardIndex];
    if (!card) return null;
    const detected = result.pitch?.pitch;
    if (detected && card.pitch && detected !== card.pitch) {
      const variants = this.byName.get(card.name);
      if (variants) {
        const v = variants.find(c => c.pitch === detected);
        if (v) card = v;
      }
    }
    const image = card.images.includes(top.image) ? top.image : card.img;
    return {
      card,
      image,
      conf: result.conf,
      alts: result.results.slice(1, 5).map(a => this.cards[a.cardIndex]).filter(Boolean),
      lowRes: !!result.lowRes,
    };
  }

  show(pid, result, mode, cx, cy) {
    const res = this.resolveCard(result);
    // Draw quad
    const tile = document.querySelector(`.tile[data-pid="${pid}"]`);
    if (tile) {
      const box = tile.querySelector('.recog-box');
      const video = tile.querySelector('video');
      if (box && video && result?.quad) {
        const rect = video.getBoundingClientRect();
        const elW = rect.width, elH = rect.height;
        const rotated = this.isRotated(pid);
        const pts = result.quad.map(p => {
          const d = this._normToDisplay(video, rotated, p[0], p[1]);
          return `${d.x},${d.y}`;
        }).join(' ');
        box.innerHTML = `<svg width="100%" height="100%" viewBox="0 0 ${elW} ${elH}"><polygon points="${pts}" fill="rgba(168,85,247,0.15)" stroke="#a855f7" stroke-width="2"/></svg>`;
      } else if (box) {
        box.innerHTML = '';
      }
    }

    const hover = document.getElementById('hover-card');
    if (!hover) return;

    if (mode === 'hover') {
      if (res) {
        document.getElementById('hover-img').src = cardImg(res.image);
        document.getElementById('hover-name').textContent = res.card.name;
        const confEl = document.getElementById('hover-conf');
        confEl.style.width = Math.round((res.conf || 0) * 100) + '%';
        document.getElementById('hover-note').textContent = res.lowRes ? 'Low-res guess' : ((res.conf || 0) < 0.2 ? 'Not sure — click to try again' : '');
      } else {
        document.getElementById('hover-img').src = '';
        document.getElementById('hover-name').textContent = '';
        document.getElementById('hover-conf').style.width = '0%';
        document.getElementById('hover-note').textContent = 'No card found';
      }
      // Position
      const hw = 260, hh = hover.offsetHeight || 380;
      let left = cx + 18, top = cy + 18;
      if (left + hw > window.innerWidth) left = cx - hw - 18;
      if (top + hh > window.innerHeight) top = cy - hh - 18;
      hover.style.left = left + 'px';
      hover.style.top = top + 'px';
      hover.classList.add('show');
    } else if (mode === 'pin') {
      if (res) this.preview(res.card, { image: res.image, source: result.results?.[0]?.learned ? 'Recognized from an earlier confirmation' : 'Recognized on camera', alts: res.alts, conf: res.conf, pin: { pid, result, name: res.card.name } });
      if (res) {
        this.lastPin = { pid, result, name: res.card.name };
        if (this.onPinned && this.lastPinXY) this.onPinned(pid, this.lastPinXY.nx, this.lastPinXY.ny, res.card);
        window.dispatchEvent(new CustomEvent('pit:pinned'));
        const up = document.getElementById('fb-up');
        const down = document.getElementById('fb-down');
        if (up) { up.classList.remove('is-hidden'); up.removeAttribute('disabled'); }
        if (down) { down.classList.remove('is-hidden'); down.removeAttribute('disabled'); }
        document.getElementById('fb-fix')?.classList.remove('is-hidden');
        const status = document.getElementById('fb-status');
        if (status) status.textContent = '';
      } else {
        this.lastPin = null;
      }
    }
  }

  grabFrame(video, maxW) {
    if (!video || video.videoWidth === 0) return null;
    const vw = video.videoWidth, vh = video.videoHeight;
    let w = vw, h = vh;
    if (maxW && w > maxW) {
      const scale = maxW / w;
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);
    let url = canvas.toDataURL('image/jpeg', 0.85);
    if (url.length > 900000) url = canvas.toDataURL('image/jpeg', 0.6);
    return url.length > 940000 ? null : url;
  }

  async sendFeedback(verdict, extra = {}) {
    if (!this.lastPin || !this.submitFeedback) return;
    const rid = Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
    const { pid, result, name } = this.lastPin;
    const meta = {
      ownerPid: pid,
      viewerPid: this.selfPid,
      predName: name,
      conf: result.conf ?? null,
      pitch: result.pitch?.pitch ?? null,
      lowRes: !!result.lowRes,
      quad: result.quad ?? null,
      results: (result.results || []).slice(0, 5).map(r => ({ cardIndex: r.cardIndex, name: this.cards[r.cardIndex]?.name, image: r.image, score: r.score })),
      click: this.lastPinXY || null,
      ...extra
    };
    const frame = this.grabFrame(this.getVideo(pid), 1280);
    const up = document.getElementById('fb-up');
    const down = document.getElementById('fb-down');
    if (up) up.setAttribute('disabled', '');
    if (down) down.setAttribute('disabled', '');
    const status = document.getElementById('fb-status');
    if (status) status.textContent = 'Saving…';
    try {
      await this.submitFeedback({ rid, kind: 'report', who: 'viewer', verdict, meta, frame: frame || undefined });
      if (pid !== this.selfPid) {
        this.sendData(pid, { t: 'snap-req', rid });
      }
      // Teach the recognizer: a confirmed or corrected guess becomes a learned example for everyone.
      if (extra.correctedTo) this.teach(result, this.cards[extra.correctedTo.cardIndex], 'fix', pid);
      else if (verdict === 'up') this.teach(result, this.resolveCard(result)?.card, 'up', pid);
      if (status) status.textContent = extra.correctedTo ? `Corrected to ${extra.correctedTo.name} — saved as a test case`
        : verdict === 'down' ? 'Thanks — saved. Which card was it?' : 'Thanks!';
      return rid;
    } catch (e) {
      if (up) up.removeAttribute('disabled');
      if (down) down.removeAttribute('disabled');
      if (status) status.textContent = 'Could not save (' + (e.message || 'error') + ')';
    }
  }

  bindFeedback() {
    const up = document.getElementById('fb-up');
    const down = document.getElementById('fb-down');
    if (up) up.addEventListener('click', () => this.sendFeedback('up'));
    if (down) down.addEventListener('click', async () => {
      const pin = this.lastPin;
      const rid = await this.sendFeedback('down');
      if (rid && pin) this.openFix(pin, rid);
    });
    document.getElementById('fb-fix')?.addEventListener('click', () => { if (this.lastPin) this.openFix(this.lastPin, null); });
    document.querySelectorAll('[data-fix-close]').forEach((el) => el.addEventListener('click', () => this.closeFix()));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.fixing) this.closeFix(); });
    const fs = document.getElementById('fix-search');
    if (fs) fs.addEventListener('input', () => {
      clearTimeout(this._fixDebounce);
      this._fixDebounce = setTimeout(() => this.renderFixResults(fs.value.trim()), 120);
    });
  }

  /** Show the correction panel for a pinned recognition: top candidates + search. */
  openFix(pin, reportRid) {
    this.fixing = { pin, reportRid, xy: this.lastPinXY };
    const panel = document.getElementById('fix-panel');
    const cands = document.getElementById('fix-cands');
    if (!panel || !cands) return;
    cands.innerHTML = '';
    const seen = new Set();
    for (const r of (pin.result?.results || [])) {
      const c = this.cards[r.cardIndex];
      if (!c || seen.has(c.name) || c.name === pin.name) continue;
      seen.add(c.name);
      cands.appendChild(this.fixItem(c, r.image));
      if (seen.size >= 5) break;
    }
    if (!seen.size) cands.innerHTML = '<span class="is-size-7 pt-muted">No close matches — search below.</span>';
    document.getElementById('fix-results').innerHTML = '';
    const fs = document.getElementById('fix-search');
    if (fs) fs.value = '';
    panel.classList.remove('is-hidden');
    document.documentElement.classList.add('fix-open');
    if (fs && !matchMedia('(pointer: coarse)').matches) fs.focus();
  }

  /** Hide the correction sheet without saving. */
  closeFix() {
    this.fixing = null;
    document.getElementById('fix-panel')?.classList.add('is-hidden');
    document.documentElement.classList.remove('fix-open');
  }

  /** One clickable candidate (thumbnail + name). */
  fixItem(card, image) {
    const b = document.createElement('button');
    b.className = 'fix-item';
    b.type = 'button';
    b.title = card.name;
    b.innerHTML = `<img src="${cardImg(image || card.img)}" alt="" loading="lazy"><span class="fix-name"><span class="pitch-dot ${pitchClass(card.pitch)}"></span>${escapeHtml(card.name)}</span>`;
    b.addEventListener('click', () => this.applyFix(card, image));
    return b;
  }

  renderFixResults(q) {
    const ul = document.getElementById('fix-results');
    if (!ul) return;
    ul.innerHTML = '';
    if (!q) return;
    for (const c of searchCards(this.cards, q, { limit: 12 })) ul.appendChild(this.fixItem(c));
  }

  /** User picked the right card: show it and save a labelled report (with a frame) for the test set. */
  async applyFix(card, image) {
    const f = this.fixing;
    if (!f) return;
    this.fixing = null;
    this.closeFix();
    this.preview(card, { image, source: `Corrected by you (camera said ${f.pin.name})` });
    this.lastPin = f.pin;
    this.lastPinXY = f.xy;
    await this.sendFeedback('down', { correctedTo: { cardIndex: this.cards.indexOf(card), name: card.name, id: card.id ?? null }, correctsRid: f.reportRid || null });
    this.lastPin = null;
    for (const id of ['fb-up', 'fb-down', 'fb-fix']) document.getElementById(id)?.classList.add('is-hidden');
  }

  hideHover() {
    const hover = document.getElementById('hover-card');
    if (hover) hover.classList.remove('show');
  }

  // --- Sidebar preview ---
  preview(card, opts = {}) {
    const { image, source, alts } = opts;
    const empty = document.getElementById('preview-empty');
    const pc = document.getElementById('preview-card');
    if (!empty || !pc) return;
    empty.classList.add('is-hidden');
    pc.classList.remove('is-hidden');
    // Feedback buttons belong to a camera recognition; show() re-enables them after a pin.
    this.lastPin = null;
    for (const id of ['fb-up', 'fb-down', 'fb-fix']) document.getElementById(id)?.classList.add('is-hidden');
    if (!this._keepFix) document.getElementById('fix-panel')?.classList.add('is-hidden');
    const fbs = document.getElementById('fb-status'); if (fbs) fbs.textContent = '';

    document.getElementById('preview-img').src = cardImg(image || card.img);
    document.getElementById('preview-name').textContent = card.name;
    const pitchEl = document.getElementById('preview-pitch');
    pitchEl.className = 'pitch-dot ' + pitchClass(card.pitch);
    this.renderType(card);

    // Stats
    const stats = [];
    if (card.cost !== undefined) stats.push(`Cost ${card.cost}`);
    if (card.power !== undefined) stats.push(`Power ${card.power}`);
    if (card.defense !== undefined) stats.push(`Defense ${card.defense}`);
    if (card.life !== undefined) stats.push(`Life ${card.life}`);
    if (card.intellect !== undefined) stats.push(`Int ${card.intellect}`);
    document.getElementById('preview-stats').textContent = stats.join(' · ');

    this.renderText(card);
    if (card.id && card.id !== 'x') this.notes?.show(card);

    document.getElementById('preview-source').textContent = source || '';

    // Variants
    const list = this.byName.get(card.name) || [card];
    const idx = list.findIndex(c => c === card);
    const label = document.getElementById('variant-label');
    if (list.length > 1) {
      label.textContent = `${idx + 1}/${list.length}`;
      document.querySelector('.variant-nav').style.display = '';
    } else {
      label.textContent = '';
      document.querySelector('.variant-nav').style.display = 'none';
    }

    // Red / yellow / blue buttons replace the small ‹ › arrows when the card has colour versions.
    const sw = document.getElementById('pitch-switch');
    if (sw && renderPitchSwitch(sw, list, card, (v) => this.pickVariant(v, opts))) {
      document.querySelector('.variant-nav').style.display = 'none';
    }

    this.renderAlts(card, opts);

    // Variant nav handlers (rebind to avoid duplicates)
    const prevBtn = document.getElementById('variant-prev');
    const nextBtn = document.getElementById('variant-next');
    if (prevBtn && nextBtn) {
      prevBtn.onclick = () => {
        const i2 = list.findIndex(c => c === this._currentCard);
        const ni = (i2 - 1 + list.length) % list.length;
        this.preview(list[ni], { source, alts });
      };
      nextBtn.onclick = () => {
        const i2 = list.findIndex(c => c === this._currentCard);
        const ni = (i2 + 1) % list.length;
        this.preview(list[ni], { source, alts });
      };
    }
    this._currentCard = card;
  }

  /** Type line ("Shadow Action - Attack") with every rules term tappable. */
  renderType(card) {
    const el = document.getElementById('preview-type');
    if (!el) return;
    if (!this.terms || !this.terms.matcher) { el.textContent = card.typeText || ''; return; }
    renderTypeLine(el, card.typeText || '', this.terms);
    if (!el._termHandler) {
      el._termHandler = (e) => {
        const b = e.target.closest('.term-link');
        if (b && this.terms) showKeywordPopover(b, b.dataset.term, this.terms.terms[b.dataset.term], this.terms.source);
      };
      el.addEventListener('click', el._termHandler);
    }
  }

  /** Card rules text with clickable keywords (rules popover) and links to created / mentioned cards. */
  renderText(card) {
    const el = document.getElementById('preview-text');
    if (el) renderCardText(el, card, { glossary: this.glossary, cardsById: this.cardsById, onCard: (c) => this.preview(c), terms: this.terms });
  }

  /** Download the learned examples for this index and hand them to the recognizer. */
  loadLearned() {
    if (!this.learnRequest || !this.indexVer || !this.worker) return;
    this.learnRequest('GET', this.indexVer).then((res) => {
      const items = [];
      for (const it of (res && Array.isArray(res.items) ? res.items : [])) {
        const ci = this.indexById.get(it.c);
        if (ci != null && typeof it.a === 'string' && typeof it.f === 'string') items.push({ ci, a: it.a, f: it.f });
      }
      this.learnedCount = items.length;
      this.worker.postMessage({ type: 'learned', replace: true, items });
    }).catch(() => { /* learning is optional: recognition works without it */ });
  }

  /** Remember that this crop (its embedding) shows `card`: at once in this browser, and on the server for everyone. */
  teach(result, card, kind, pid) {
    if (!result || !result.fa || !result.ff || !card || !card.id || !this.indexVer) return;
    // Automated browsers (E2E tests) must not teach the shared recognizer unless a test asks for it.
    if (navigator.webdriver && !window.__pitTeach) return;
    // Never learn from a bad outline (measured on real reports: such crops match each other, not the card):
    // the centred fallback box, or an outline far from this camera's usual card size.
    if (result.method === 'box') return;
    const usual = pid ? this.sizeOpts(pid)?.cardWNorm : null;
    if (usual && result.quad) {
      const [a, b] = result.quad;
      const w = Math.hypot(b[0] - a[0], (b[1] - a[1]) * 9 / 16);
      if (w < usual * 0.6 || w > usual * 1.6) return;
    }
    const ci = this.indexById.get(card.id);
    if (ci == null) return;
    this.worker?.postMessage({ type: 'learned', items: [{ ci, a: result.fa, f: result.ff }] });
    this.cache.clear();
    this.learnRequest?.('POST', { v: this.indexVer, card: card.id, art: result.fa, full: result.ff, kind })
      .catch(() => { /* optional */ });
  }

  /** Other candidates under the card. After an unsure camera guess they are large one-tap corrections. */
  renderAlts(card, opts) {
    const el = document.getElementById('preview-alts');
    if (!el) return;
    el.replaceChildren();
    const unsure = !!opts.pin && (opts.conf ?? 1) < LOW_CONF;
    document.getElementById('preview-card')?.classList.toggle('is-unsure', unsure);
    if (unsure) {
      const src = document.getElementById('preview-source');
      if (src) src.textContent = 'Not sure about this one — tap the right card below, or "Wrong card?" to search.';
    }
    for (const alt of (opts.alts || []).slice(0, 4)) {
      if (!alt || alt.name === card.name) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'alt-pick';
      b.title = alt.name;
      const img = document.createElement('img');
      img.src = cardImg(alt.img);
      img.alt = '';
      img.loading = 'lazy';
      const name = document.createElement('span');
      name.className = 'alt-pick-name';
      name.textContent = alt.name;
      b.append(img, name);
      b.addEventListener('click', () => (opts.pin ? this.pickAlt(alt, opts) : this.preview(alt, { source: opts.source })));
      el.appendChild(b);
    }
  }

  /** An alternative picked after a camera guess: show it and save the correction (it also teaches the recognizer). */
  async pickAlt(alt, opts) {
    const pin = opts.pin;
    this.preview(alt, { source: `Corrected by you (camera said ${pin.name})` });
    this.lastPin = pin;
    await this.sendFeedback('down', { correctedTo: { cardIndex: this.cards.indexOf(alt), name: alt.name, id: alt.id ?? null }, altPick: true });
    this.lastPin = null;
  }

  /** Colour button picked. After a camera guess of the same card this is a correction: saved as a labelled report. */
  async pickVariant(v, opts) {
    const pin = opts.pin;
    this.preview(v, { source: opts.source, alts: opts.alts, pin });
    if (!pin || pin.name !== v.name) return;
    this.lastPin = pin;
    await this.sendFeedback('down', { correctedTo: { cardIndex: this.cards.indexOf(v), name: v.name, id: v.id ?? null }, pitchFix: true });
    this.lastPin = null;
  }

  // --- Search ---
  bindSearch() {
    const input = document.getElementById('search');
    const results = document.getElementById('search-results');
    if (!input || !results) return;

    input.addEventListener('input', () => {
      clearTimeout(this._searchDebounce);
      this._searchDebounce = setTimeout(() => {
        const q = input.value.trim();
        if (!q) { results.innerHTML = ''; return; }
        const found = searchCards(this.cards, q, { limit: 12 });
        results.innerHTML = '';
        for (const c of found) {
          const li = document.createElement('li');
          li.dataset.i = this.cards.indexOf(c);
          li.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px;cursor:pointer;border-radius:4px';
          li.innerHTML = `<img src="${cardImg(c.img)}" alt="" loading="lazy" style="width:36px;height:36px;object-fit:cover"><span class="is-size-7">${escapeHtml(c.name)}</span><span class="pitch-dot ${pitchClass(c.pitch)}"></span>`;
          li.addEventListener('click', () => this.preview(c));
          results.appendChild(li);
        }
      }, 120);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { input.value = ''; results.innerHTML = ''; }
    });
    // "/" jumps to card lookup from anywhere (not while typing in another field).
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      input.focus();
      input.select();
    });
  }

  // --- Hero picker ---
  openHeroPicker() {
    const modal = document.getElementById('modal-hero');
    const searchInput = document.getElementById('hero-search');
    const results = document.getElementById('hero-results');
    if (!modal || !searchInput || !results) return;

    modal.classList.add('is-active');
    searchInput.value = '';
    searchInput.focus();

    const renderList = (list) => {
      results.innerHTML = '';
      for (const c of list) {
        const li = document.createElement('li');
        li.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px;cursor:pointer;border-radius:4px';
        li.innerHTML = `<img src="${cardImg(c.img)}" alt="" loading="lazy" style="width:36px;height:36px;object-fit:cover"><span class="is-size-7">${escapeHtml(c.name)}</span><span class="tag is-small ${/Young/.test(c.typeText || '') ? 'is-info' : 'is-warning'} is-light">${/Young/.test(c.typeText || '') ? 'Young' : 'Adult'}</span><span class="pt-muted is-size-7">Life ${c.life ?? '?'}</span>`;
        li.addEventListener('click', () => {
          const setLife = document.getElementById('hero-setlife')?.checked ?? false;
          this.onHeroPick(c, setLife);
          modal.classList.remove('is-active');
        });
        results.appendChild(li);
      }
    };

    // Initial list
    // Every hero: adult (40-ish life, Classic Constructed) and young (20-ish life, Blitz/UPF) versions.
    let heroes = this.cards.filter(c => c.hero);
    heroes.sort((a, b) => a.name.localeCompare(b.name));
    renderList(heroes);

    searchInput.oninput = () => {
      const q = searchInput.value.trim();
      if (!q) { renderList(heroes); return; }
      const found = searchCards(this.cards, q, { heroOnly: true, limit: 200 });
      renderList(found);
    };

    // Close handlers
    const close = () => modal.classList.remove('is-active');
    modal.querySelectorAll('[data-close]').forEach(btn => btn.onclick = close);
    modal.querySelector('.modal-background')?.addEventListener('click', close);
  }
}
