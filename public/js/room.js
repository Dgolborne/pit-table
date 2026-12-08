import { initMobileNav } from './mobile-nav.js';
import { createOrientedStream, autoRotation } from './cam-orient.js';
import { api, ApiError, me, setName, getToken, setToken, clearToken, loadCards, escapeHtml, cardImg } from './api.js';
import { Mesh } from './rtc.js';
import { startTelemetry, stopTelemetry, noteEvent } from './telemetry.js';
import { CardUI } from './cards-ui.js';
import { TurnsUI } from './turns-ui.js';
import { clearMat, clearPitchSpot } from './mat.js';
import { DigitalTable } from './digital/table-ui.js';
import { TablePanel } from './digital/table-panel.js';
import { initMirrorZoom } from './digital/card-zoom.js';
import { mountLifeDock, setLifeDock, showLifeDock } from './life-dock.js';
import { maybeShowDiceRoll, noteRollLog } from './dice-ui.js';
import { TileLayer } from './tile-layer.js';
import { detectPhoneCam, setPhoneCam, watchDeviceOrientation, trackMismatchesScreen, isPortraitScreen, focusAt, cameraControls, setFocusDistance, setZoom, showFocusRing } from './phone-cam.js';

/** Phone used as a webcam: only my own camera + camera/mic/mat setup; no card recognition. */
const PHONE_CAM = detectPhoneCam();
/** Camera-only view applies to seated camera players (not spectators); a phone playing digital cards keeps its board. */
const phoneCam = () => PHONE_CAM && S.you?.role === 'player' && S.myMode !== 'digital';

const S = {
  id: '', token: '', you: null, game: null, seats: [], spectators: [], log: [], seq: -1,
  mesh: null, cardUI: null, cards: [], localStream: null, focusPid: sessionStorage.getItem('pit:focus') || null,
  rotated: new Set(JSON.parse(localStorage.getItem('pit:rot') || '[]')),
  remoteStreams: new Map(), peerStates: new Map(),
  timers: { hb: null, sig: null, safety: null },
  lastTilePids: '', lifeBatches: new Map(), leaveArmed: false,
};

window.__pit = S; // debug/test hook
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

/** Ask before sending a still of our camera to the server (someone flagged a wrong card on our tile). One prompt at a time; 20 s timeout = no. */
let _sharePrompt = null;
function askShareFrame(pid) {
  if (_sharePrompt) return Promise.resolve(false);
  const who = S.seats?.find((s) => s.pid === pid)?.name || S.spectators?.find((s) => s.pid === pid)?.name || 'Another player';
  return (_sharePrompt = new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'notification is-warning share-ask';
    box.setAttribute('role', 'alertdialog');
    const p = document.createElement('p');
    p.textContent = `${who} marked a card on your camera as wrong. Send one still of your camera to help fix recognition? It is kept for 60 days.`;
    const row = document.createElement('div');
    row.className = 'buttons mt-2';
    const yes = document.createElement('button'); yes.className = 'button is-small is-dark share-yes'; yes.textContent = 'Send still';
    const no = document.createElement('button'); no.className = 'button is-small share-no'; no.textContent = 'No';
    row.append(yes, no); box.append(p, row);
    document.body.appendChild(box);
    const done = (v) => { clearTimeout(t); box.remove(); _sharePrompt = null; resolve(v); };
    const t = setTimeout(() => done(false), 20000);
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
  }));
}

/** Ask the user to confirm an action; one prompt at a time, 30 s timeout = false. */
let _confirmPrompt = null;
function askConfirm(text, yesLabel) {
  if (_confirmPrompt) return Promise.resolve(false);
  return (_confirmPrompt = new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'notification is-warning share-ask';
    box.setAttribute('role', 'alertdialog');
    const p = document.createElement('p');
    p.textContent = text;
    const row = document.createElement('div');
    row.className = 'buttons mt-2';
    const yes = document.createElement('button'); yes.className = 'button is-small is-dark share-yes'; yes.textContent = yesLabel;
    const no = document.createElement('button'); no.className = 'button is-small share-no'; no.textContent = 'Cancel';
    row.append(yes, no); box.append(p, row);
    document.body.appendChild(box);
    const done = (v) => { clearTimeout(t); box.remove(); _confirmPrompt = null; resolve(v); };
    const t = setTimeout(() => done(false), 30000);
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
  }));
}

function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.remove('is-hidden');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.add('is-hidden'), 3000);
}

/** Start a <video>; if the browser blocks autoplay with sound, start it muted and unmute on the next tap. */
function playVideo(v) {
  if (!v) return;
  v.play().catch(() => {
    if (v.muted) return;
    v.muted = true;
    v.dataset.autoMuted = '1';
    v.play().catch(() => {});
    if (!S.unmuteHint) { S.unmuteHint = true; toast('Tap anywhere to turn on sound'); }
  });
}

document.addEventListener('pointerdown', () => {
  const autoMuted = $$('video[data-auto-muted="1"]');
  if (!autoMuted.length) return;
  for (const v of autoMuted) {
    v.muted = false;
    delete v.dataset.autoMuted;
    v.play().catch(() => {});
  }
  S.unmuteHint = false;
}, { capture: true });

/** Read a saved linked-seat record for this game; null when absent or malformed. */
function readLink(id) {
  try {
    const raw = localStorage.getItem(`pit:link:${id}`);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (typeof o?.pid === 'string' && o.pid.length < 64 && typeof o?.token === 'string' && o.token.length < 512) return { pid: o.pid, token: o.token };
    return null;
  } catch (_) { return null; }
}

function icons() { window.lucide?.createIcons(); }

async function boot() {
  S.id = location.pathname.split('/')[2];
  if (!/^[a-z0-9]{8}$/.test(S.id)) { location.href = '/'; return; }
  S.token = getToken(S.id);
  if (!S.token) { showJoinPanel(); return; }
  const link = readLink(S.id);
  if (link) { S.linked = link; S.meshToken = S.token; S.token = link.token; document.documentElement.classList.add('is-linked'); }
  try { await enterRoom(); }
  catch (e) {
    if (S.linked && e instanceof ApiError && (e.status === 401 || e.status === 404)) {
      localStorage.removeItem(`pit:link:${S.id}`);
      toast('That seat is gone — unlinked');
      setTimeout(() => location.reload(), 800);
      return;
    }
    if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
      S.prevToken = getToken(S.id); clearToken(S.id); showJoinPanel(); // keep it: proves this pid is ours on rejoin
    } else toast(e.message);
  }
}

async function showJoinPanel() {
  $('#jp-join').onclick = () => doJoin('player');
  $('#jp-spectate').onclick = () => doJoin('spectator');
  $('#jp-claim').onclick = async () => { const code = $('#jp-code').value.trim(); if (!code) { $('#jp-error').textContent = 'Enter your seat code'; return; } try { await claimWithCode(code, $('#jp-name').value.trim()); } catch (e) { $('#jp-error').textContent = codeError(e); } };
  document.querySelectorAll('[data-jp-mode]').forEach((b) => {
    b.onclick = () => {
      S.joinMode = b.dataset.jpMode === 'digital' ? 'digital' : 'cam';
      document.querySelectorAll('[data-jp-mode]').forEach((x) => x.classList.toggle('is-selected', x === b));
      document.querySelectorAll('[data-jp-mode]').forEach((x) => x.classList.toggle('is-link', x === b));
    };
  });
  $('#join-panel').classList.remove('is-hidden');
  $('#room').classList.add('is-hidden');
  const title = $('#jp-title'), meta = $('#jp-meta');
  try {
    const info = await api('GET', `/api/games/${S.id}/info`);
    title.textContent = info.name;
    meta.textContent = `${info.format} · ${info.seatsTaken}/${info.seatLimit} seated`;
    $('#jp-password-field').classList.toggle('is-hidden', !info.hasPassword);
    $('#jp-spectate').classList.toggle('is-hidden', !info.spectators);
  } catch (e) {
    title.textContent = 'Table not found';
    meta.textContent = '';
    $('#jp-join').disabled = true;
    $('#jp-spectate').disabled = true;
    return;
  }
  const m = me();
  if (m?.name) $('#jp-name').value = m.name;
  if (new URLSearchParams(location.search).get('spectate') === '1') {
    $('#jp-spectate').focus();
  }
  icons();
}

/** Claim a seat using a 6-character code from another device. */
async function claimWithCode(code, name) {
  const body = { pid: me().pid, name: name || 'Second screen', code };
  const proof = getToken(S.id) || S.prevToken;
  if (proof) body.token = proof;
  const res = await api('POST', `/api/games/${S.id}/claim`, body);
  if (name) setName(name);
  setToken(S.id, res.token);
  if (res.seatPid !== me().pid) localStorage.setItem(`pit:link:${S.id}`, JSON.stringify({ pid: res.seatPid, token: res.seatToken }));
  else localStorage.removeItem(`pit:link:${S.id}`);
  location.reload();
}

/** Map a claim error code to a user-friendly message. */
function codeError(e) {
  if (e.code === 'bad_code') return 'Wrong seat code';
  if (e.code === 'rate_limited') return 'Too many tries — wait a few minutes';
  if (e.code === 'already_seated') return 'This browser already has its own seat here';
  if (e.code === 'pid_taken') return 'This browser is already at the table';
  return e.message;
}

async function doJoin(as) {
  const name = $('#jp-name').value.trim();
  if (!name) { toast('Enter your name'); return; }
  const body = { pid: me().pid, name, as, mode: S.joinMode || 'cam' };
  const proof = getToken(S.id) || S.prevToken;
  if (proof) body.token = proof;
  if ($('#jp-password-field').classList.contains('is-hidden') === false && $('#jp-password').value) {
    body.password = $('#jp-password').value;
  }
  try {
    const res = await api('POST', `/api/games/${S.id}/join`, body);
    setName(name);
    setToken(S.id, res.token);
    S.token = res.token;
    $('#join-panel').classList.add('is-hidden');
    await enterRoom();
  } catch (e) {
    const msg = e.code === 'bad_password' ? 'Wrong password'
      : e.code === 'full' ? 'Table is full — you can spectate'
      : e.code === 'forbidden' ? 'Spectating is disabled'
      : e.code === 'pid_taken' ? 'You are already at this table in another browser or tab'
      : e.code === 'rate_limited' ? 'Too many tries — wait a few minutes'
      : e.message;
    $('#jp-error').textContent = msg;
  }
}

async function enterRoom() {
  $('#room').classList.remove('is-hidden');
  await refreshState();
  S.mePid = S.linked ? me().pid : S.you.pid; // my own identity on the mesh (differs from S.you.pid when linked)
  S.cards = await loadCards();
  S.myMode = S.seats.find((s) => s.pid === S.you.pid)?.mode || 'cam';
  if (S.you.role === 'player' && S.myMode !== 'digital' && !S.linked) await startCamera();
  const { iceServers } = await api('GET', '/api/ice');
  S.mesh = new Mesh({
    selfPid: S.mePid, iceServers,
    send: (to, data) => api('POST', `/api/games/${S.id}/signal`, { to, data }, S.meshToken || S.token),
    onTrack: (pid, stream) => {
      S.remoteStreams.set(pid, stream);
      const v = document.querySelector(`.tile[data-pid="${pid}"] video`);
      if (v) { v.srcObject = stream; playVideo(v); clearWait(v.closest('.tile')); }
    },
    onData: (pid, obj) => handleData(pid, obj),
    onPeerState: (pid, state) => { S.peerStates.set(pid, state); updateConnStatus(); noteEvent('peer', { pid, state }); },
    onDataOpen: (pid) => { S.dtable?.onDataOpen(pid); S.tileLayer?.onDataOpen(pid); },
  });
  // Performance telemetry every 30 s (pull with scripts/dev/pull-telemetry.mjs <gameId>)
  startTelemetry({ gameId: S.id, getToken: () => S.meshToken || S.token, getMesh: () => S.mesh });
  S.dtable = new DigitalTable({
    gameId: S.id, selfPid: S.you.pid, cards: S.cards,
    sendData: (pid, o) => S.mesh.sendData(pid, o),
    broadcast: (o) => S.mesh.broadcast(o),
    onChange: () => renderDigitalMirrors(),
  });
  S.dtable.onRemote = () => renderDigitalMirrors();
  window.__dtable = S.dtable; // E2E hook
  S.dpanel = new TablePanel({
    root: $('#dtable'), table: S.dtable, cards: S.cards, toast,
    log: (text) => api('POST', `/api/games/${S.id}/action`, { type: 'log', text }, S.token)
      .then((res) => { if (res && res.seq) S.mesh?.broadcast({ t: 'seq', seq: res.seq }); })
      .catch(() => {}),
    onPitch: (info) => syncDigitalPitch(info),
    onDeckLoaded: (d) => {
      const c = S.cards.find((x) => x.id === d.heroId);
      if (c) setHero(c, true);
    },
  });
  updateDigitalPanel();
  initMirrorZoom(document.getElementById('tiles'));
  if (S.localStream) S.mesh.setLocalStream(S.localStream);
  S.tileLayer = new TileLayer({
    gameId: S.id,
    seatPid: () => (S.you?.role === 'player' ? S.you.pid : null),
    isRotated: (pid) => S.rotated.has(pid),
    canAuthor: (sender, tilePid) => sender === tilePid || S.spectators.some((s) => s.pid === sender && s.companion === tilePid),
    colourOf: inkColour,
    broadcast: (o) => S.mesh?.broadcast(o),
    sendTo: (pid, o) => S.mesh?.sendData(pid, o) || false,
    toast,
    blocked: () => !!document.querySelector('.calib-banner'),
  });
  window.__tileLayer = S.tileLayer; // E2E hook
  S.cardUI = new CardUI({
    cards: S.cards, selfPid: S.mePid,
    sendData: (pid, o) => S.mesh.sendData(pid, o),
    getVideo: (pid) => document.querySelector(`.tile[data-pid="${pid}"] video`),
    isRotated: (pid) => S.rotated.has(pid),
    onHeroPick: setHero,
    submitFeedback: (body) => api('POST', `/api/games/${S.id}/feedback`, body, S.token),
    askShare: (pid) => askShareFrame(pid),
    onPinned: autoCounter,
    toast,
    notesRequest: (method, slug, body) => api(method, `/api/games/${S.id}/notes?card=${encodeURIComponent(slug)}`, body ?? undefined, S.token),
    learnRequest: (method, arg) => (method === 'GET'
      ? api('GET', `/api/games/${S.id}/learn?v=${encodeURIComponent(arg)}`, undefined, S.token)
      : api('POST', `/api/games/${S.id}/learn`, arg, S.token)),
  });
  S.cardUI.bindSearch();
  S.cardUI.bindFeedback();
  initMobileNav();
  S.turnsUI = new TurnsUI({
    S, toast, cards: S.cards,
    sendTo: (pid, o) => S.mesh?.sendData(pid, o),
    isLocalCam: (pid) => pid === S.you?.pid && !S.linked,
    // Calibrate / pitch spot target: the player I spotlighted by hand, else my own seat, else (spectators) the large tile.
    targetPid: () => {
      const picked = S.focusPid && S.focusPid !== 'none' && document.querySelector(`#tiles .tile.is-focus[data-pid="${S.focusPid}"]`);
      if (picked) return S.focusPid;
      if (S.you?.role === 'player') return S.you.pid;
      return document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null;
    },
    act: async (body) => {
      const res = await api('POST', `/api/games/${S.id}/action`, body, S.token);
      if (res && res.seq) S.mesh?.broadcast({ t: 'seq', seq: res.seq });
      await refreshState();
      return res;
    },
    recognizeSelf: (nx, ny, opts) => S.cardUI._recognizeFrame(
      document.querySelector(`.tile[data-pid="${S.you.pid}"] video`), nx, ny, opts),
    scanSelf: (rect, opts) => S.cardUI._scanFrame(
      document.querySelector(`.tile[data-pid="${S.you.pid}"] video`), rect, opts),
  });
  S.turnsUI.setRotatedFn((pid) => S.rotated.has(pid));
  S.turnsUI.mountControls(); // render() hides player-only controls for spectators
  S.lastTilePids = ''; // force rebuild so every tile gets hover/click recognition listeners
  renderTiles();
  startLoops();
  // ?norecog=1 skips loading the recognizer (low-power devices / load tests)
  // Phones keep the recognizer (pitch tracking + full-res answers for other players) but never show guesses.
  if (!new URLSearchParams(location.search).has('norecog')) setTimeout(() => S.cardUI?.startRecognizer(), 1500);
  mountLifeDock({ host: $('#life-dock-host'), onDelta: (d) => { if (S.you?.role === 'player') queueLifeDelta(S.you.pid, d); } });
  await refreshState();
  bindControls();
  if (S.linked) {
    const name = S.seats.find((s) => s.pid === S.you?.pid)?.name || 'that player';
    toast(`This browser controls the seat of ${name}. Tap your name to unlink.`);
  }
  icons();
}

async function startCamera() {
  const saved = localStorage.getItem('pit:cam');
  const base = { audio: { echoCancellation: true, noiseSuppression: true } };
  const tryOpts = (video) => ({ ...base, video });
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(tryOpts(videoConstraints(saved)));
  } catch {
    try { stream = await navigator.mediaDevices.getUserMedia(tryOpts(true)); }
    catch {
      // No camera: try mic only; if that is blocked too, still join so others see the seat and life.
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); toast('Camera unavailable — you can still play'); }
      catch { stream = null; toast('Camera and mic blocked — allow them in browser settings and reload'); }
    }
  }
  const vt = stream?.getVideoTracks()[0];
  if (vt) vt.contentHint = 'detail';
  S.rawStream = stream;
  applyOrientation(initialRotation(vt));
  populateCameras();
  refreshCamControls();
  if (phoneCam() && !S.orientUnsub) {
    S.orientUnsub = watchDeviceOrientation(async () => {
      const t = S.rawStream?.getVideoTracks()[0];
      if (!t) return;
      if (S.camRot) applyOrientation(0);
      if (trackMismatchesScreen(t)) await openCamera(t.getSettings?.().deviceId || localStorage.getItem('pit:cam'));
    });
  }
}

/** Camera constraints for the current device and orientation. */
function videoConstraints(deviceId) {
  const tall = phoneCam() && isPortraitScreen();
  return {
    width: { ideal: tall ? 1080 : 1920 },
    height: { ideal: tall ? 1920 : 1080 },
    frameRate: { ideal: 24 },
    deviceId: deviceId ? { exact: deviceId } : undefined,
  };
}

/** Show or hide the zoom/focus sliders based on what the current camera supports. */
function refreshCamControls() {
  const t = S.rawStream?.getVideoTracks()[0];
  const c = t ? cameraControls(t) : { focus: null, zoom: null };
  for (const [key, setter] of [['zoom', setZoom], ['focus', setFocusDistance]]) {
    const wrap = document.getElementById('wrap-' + key);
    const rng = document.getElementById('rng-' + key);
    if (!wrap || !rng) continue;
    wrap.classList.toggle('is-hidden', !c[key]);
    if (c[key]) {
      rng.min = c[key].min;
      rng.max = c[key].max;
      rng.step = c[key].step;
      rng.value = c[key].value;
      rng.oninput = () => setter(S.rawStream?.getVideoTracks()[0], Number(rng.value));
    }
  }
}

/** Tap-to-focus: map the click to normalized video coords and ask the camera to focus there. */
async function tapToFocus(e, tile) {
  const v = tile.querySelector('video');
  const t = S.rawStream?.getVideoTracks()[0];
  if (!v || !t || !v.videoWidth) return;
  const rect = v.getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (rect.width - dw) / 2, oy = (rect.height - dh) / 2;
  let nx = (e.clientX - rect.left - ox) / dw;
  let ny = (e.clientY - rect.top - oy) / dh;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
  const rot = S.camRot || 0;
  if (rot === 90) { const a = nx; nx = ny; ny = 1 - a; }
  else if (rot === 180) { nx = 1 - nx; ny = 1 - ny; }
  else if (rot === 270) { const a = nx; nx = 1 - ny; ny = a; }
  showFocusRing(tile, e.clientX, e.clientY);
  const how = await focusAt(t, nx, ny);
  if (how === 'none' && !S.focusToasted) {
    S.focusToasted = true;
    toast(cameraControls(t).focus ? 'Use the Focus slider: this camera ignores tap-to-focus' : 'This camera does not take focus from the browser. Try the main back camera (Back Camera or Dual Wide): many ultra-wide lenses are fixed focus.');
  }
}

/** Saved camera rotation for this device, else 90 when the camera sends portrait video. */
function initialRotation(track) {
  if (phoneCam()) return 0; // phones turn their own picture with the device
  const saved = localStorage.getItem('pit:camrot');
  if (saved !== null && [0, 90, 180, 270].includes(Number(saved))) return Number(saved);
  return autoRotation(track);
}

/** Send the raw camera rotated clockwise by rot degrees (0 sends it as is) to every peer and the self tile. */
function applyOrientation(rot) {
  const prev = S.camOrient;
  const wasOn = S.localStream?.getVideoTracks()[0]?.enabled ?? true;
  S.camOrient = (S.rawStream && rot) ? createOrientedStream(S.rawStream, rot) : null;
  S.localStream = S.camOrient ? S.camOrient.stream : S.rawStream;
  S.camRot = S.camOrient ? rot : 0;
  const vt = S.localStream?.getVideoTracks()[0];
  if (vt) vt.enabled = wasOn;
  S.mesh?.setLocalStream(S.localStream);
  const v = document.querySelector(`.tile[data-pid="${S.you?.pid}"] video`);
  if (v && S.localStream && v.srcObject !== S.localStream) { v.srcObject = S.localStream; playVideo(v); }
  prev?.stop();
  const btn = document.getElementById('ctl-rotate');
  if (btn) btn.title = `Rotate my camera (now ${S.camRot}°) — everyone sees it`;
}

/** Rotate my own camera a further 90° clockwise and remember it on this device. */
function cycleCamRotation() {
  if (!S.rawStream?.getVideoTracks().length) { toast('No camera to rotate'); return; }
  const next = ((S.camRot || 0) + 90) % 360;
  if (!phoneCam()) localStorage.setItem('pit:camrot', String(next));
  applyOrientation(next);
  // Mat calibration and pitch spot were in the old picture's coordinates.
  const hadSpot = !!(S.turnsUI?.mat || S.turnsUI?.pitchSpot);
  clearMat(); clearPitchSpot();
  if (S.turnsUI) { S.turnsUI.mat = null; S.turnsUI.pitchSpot = null; S.turnsUI.render(); }
  toast(`Camera rotated to ${next}°` + (hadSpot ? ' — set your pitch spot again' : ''));
}

/** Phones held upright send portrait video: tell the player to turn the phone sideways. */
function watchOrientation() {
  const v = document.querySelector(`.tile[data-pid="${S.you?.pid}"] video`);
  if (!v || v.dataset.orientWatch) return;
  if (S.linked) return; // the camera is on the linked device
  v.dataset.orientWatch = '1';
  const check = () => {
    const tile = v.closest('.tile');
    if (!tile || !v.videoWidth) return;
    const portrait = v.videoHeight > v.videoWidth * 1.05;
    let tip = tile.querySelector('.orient-tip');
    if (portrait && !tip) {
      tip = document.createElement('div');
      tip.className = 'orient-tip';
      tip.textContent = phoneCam() ? 'Your video is portrait — turn your phone sideways (rotation lock off)' : 'Your video is portrait — tap here to rotate it to landscape';
      if (!phoneCam()) tip.onclick = cycleCamRotation;
      tile.appendChild(tip);
      if (!phoneCam() && !S.orientToasted) { S.orientToasted = true; toast('Video is portrait — tap ⟳ to rotate your camera'); }
    } else if (!portrait && tip) tip.remove();
  };
  v.addEventListener('resize', check);
  v.addEventListener('loadedmetadata', check);
  check();
}

async function populateCameras() {
  const sel = $('#sel-camera');
  sel.innerHTML = '';
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const vids = devs.filter(d => d.kind === 'videoinput');
    if (!vids.length) return;
    const cur = S.localStream?.getVideoTracks()[0]?.getSettings?.().deviceId || localStorage.getItem('pit:cam');
    for (const d of vids) {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Camera ${d.deviceId.slice(0, 4)}`;
      if (d.deviceId === cur) o.selected = true;
      sel.appendChild(o);
    }
    const micSel = document.getElementById('sel-mic');
    if (micSel) {
      micSel.innerHTML = '';
      const mics = devs.filter(d => d.kind === 'audioinput');
      const curMic = S.rawStream?.getAudioTracks()[0]?.getSettings?.().deviceId;
      for (const d of mics) {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `Mic ${d.deviceId.slice(0, 4)}`;
        if (d.deviceId === curMic) o.selected = true;
        micSel.appendChild(o);
      }
    }
  } catch { /* ignore */ }
}

const INK_COLOURS = ['#f472b6', '#38bdf8', '#a3e635', '#fbbf24', '#c084fc', '#fb7185'];

/** Ink colour of a player: by seat; a linked browser uses the colour of its seat; spectators are white. */
function inkColour(pid) {
  let seat = S.seats.find((s) => s.pid === pid);
  if (!seat) {
    const comp = S.spectators.find((s) => s.pid === pid)?.companion;
    seat = comp ? S.seats.find((s) => s.pid === comp) : null;
  }
  return seat ? INK_COLOURS[seat.seat % INK_COLOURS.length] : '#ffffff';
}

/** Put a counter on my own card when I identify a card that makes tokens or uses counters. */
function autoCounter(pid, nx, ny, card) {
  if (!(S.tileLayer && S.you?.role === 'player' && pid === S.you.pid)) return;
  if (!((card.extras && card.extras.length) || /counter/i.test(card.text || ''))) return;
  const near = (S.tileLayer.counters.get(pid) || []).some((c) => Math.hypot(c.x - nx, c.y - ny) < 0.05);
  if (near) return;
  const token = card.extras?.length ? S.cards.find((c) => c.id === card.extras[0]) : null;
  const label = (token?.name || 'counter').slice(0, 24);
  const id = S.tileLayer.addCounter(pid, nx, ny, label, 1);
  if (id) toast(`Counter added on ${card.name} — tap × on it to remove`);
}

/** Switch the draw / counter tool (same tool again = off) and show the state on the buttons. */
function setLayerTool(tool) {
  if (!S.tileLayer) return;
  const next = S.tileLayer.getTool() === tool ? null : tool;
  S.tileLayer.setTool(next);
  for (const name of ['draw', 'counter']) {
    const b = $('#ctl-' + name);
    if (b) {
      b.classList.toggle('is-on', next === name);
      b.setAttribute('aria-pressed', String(next === name));
    }
  }
}

function handleData(pid, obj) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.t === 'seq' && obj.seq > S.seq) { refreshState(); return; }
  if (obj.t === 'life') { updateLifeDisplay(obj.pid, obj.life); return; }
  if (obj.t === 'link-req' || obj.t === 'link-ok' || obj.t === 'link-no') { handleLink(pid, obj); return; }
  if ((obj.t === 'mat-set' || obj.t === 'spot-set')) { if (S.you?.role === 'player' && !S.linked) S.turnsUI?.applyRemote(pid, obj); return; }
  if ((obj.t === 'board' || obj.t === 'board-req') && S.dtable?.handleData(pid, obj)) return;
  if (S.tileLayer?.handleData(pid, obj)) return;
  S.cardUI?.handleData(pid, obj);
}

/** Handle linked-seat messages: approve a request, store the token on approval, or report a decline. */
async function handleLink(pid, obj) {
  const who = S.seats?.find((s) => s.pid === pid)?.name || S.spectators?.find((s) => s.pid === pid)?.name || 'Someone';
  if (obj.t === 'link-req') {
    if (!(S.you?.role === 'player' && !S.linked)) return;
    const mySeat = S.seats.find((s) => s.pid === S.you?.pid);
    if (mySeat?.mode === 'digital') return;
    const ok = await askConfirm(`${who} wants to control your seat from another browser (life, turns, hero, chat). Your camera stays on this device.`, 'Allow');
    if (!ok) { S.mesh?.sendData(pid, { t: 'link-no' }); return; }
    try {
      const { code } = await api('POST', `/api/games/${S.id}/seatcode`, {}, S.token);
      localStorage.setItem(`pit:scode:${S.id}:${S.you.pid}`, code);
      showSeatCode();
      S.mesh?.sendData(pid, { t: 'link-ok', code });
    } catch (e) { toast(e.message); S.mesh?.sendData(pid, { t: 'link-no' }); }
  } else if (obj.t === 'link-ok') {
    if (S.linkReq !== pid || typeof obj.code !== 'string' || obj.code.length > 12) return;
    S.linkReq = null;
    toast('Approved — linking this browser');
    claimWithCode(obj.code, me()?.name).catch((e) => toast(codeError(e)));
  } else if (obj.t === 'link-no') {
    if (S.linkReq !== pid) return;
    S.linkReq = null;
    toast(`${who} declined`);
  }
}

/** Show my interactive board when my seat plays digital cards; re-render every digital tile mirror. */
function updateDigitalPanel() {
  const mine = S.seats.find((s) => s.pid === S.you?.pid);
  const on = S.you?.role === 'player' && mine?.mode === 'digital';
  const el = $('#dtable');
  if (!el) return;
  el.classList.toggle('is-hidden', !on);
  document.documentElement.classList.toggle('has-dtable', on);
  document.documentElement.classList.toggle('phone-cam', phoneCam());
  if (on && S.dpanel && !el.dataset.rendered) { S.dpanel.render(); el.dataset.rendered = '1'; }
}

function renderDigitalMirrors() {
  if (!S.dtable) return;
  document.querySelectorAll('.tile.is-digital[data-pid]').forEach((t) => {
    const root = t.querySelector('.dt-mirror');
    if (root) S.dtable.renderMirror(root, t.dataset.pid);
  });
}

/** Push my digital pitch zone to the shared pitch tracker (keeps camera/manual "used"). */
async function syncDigitalPitch(info = {}) {
  const st = S.dtable?.st;
  if (!st) return;
  // Spent this turn on already-closed combat chains (kept per game in localStorage; reset at end of turn).
  const spentKey = `pit:dspent:${S.id}`;
  let spent = 0;
  try { spent = Number(localStorage.getItem(spentKey)) || 0; } catch (_) {}
  if (info.endTurn) spent = 0;
  if (info.closed) spent += Number(info.closed) || 0;
  try { localStorage.setItem(spentKey, String(spent)); } catch (_) {}
  const cards = st.zones.pitch.map((uid) => S.dtable.card(st.cards[uid]?.id)).filter(Boolean)
    .slice(-20).map((c) => ({ name: c.name, pitch: c.pitch || 0 }));
  const gen = cards.reduce((a, c) => a + c.pitch, 0);
  // Resources spent = cost of the cards I put on the combat chain this turn.
  const chain = (st.zones.chain || []).map((uid) => S.dtable.card(st.cards[uid]?.id)).filter(Boolean)
    .slice(-20).map((c) => ({ name: c.name, cost: Math.max(0, Math.min(20, Number(c.cost) || 0)) }));
  const used = Math.min(60, spent + chain.reduce((a, c) => a + c.cost, 0));
  try {
    const res = await api('POST', `/api/games/${S.id}/action`, { type: 'pitch', op: 'set', gen: Math.min(60, gen), used, cards, chain }, S.token);
    if (res && res.seq) S.mesh?.broadcast({ t: 'seq', seq: res.seq });
  } catch (_) { /* not seated / no game started: tracker stays manual */ }
}

/** Seat tile for a player using digital cards: a read-only mirror of their board instead of video. */
function buildDigitalTile(tile, seat) {
  const self = seat.pid === S.you?.pid;
  const isSpec = S.you?.role === 'spectator';
  tile.className = 'tile is-digital' + (self ? ' is-self' : '') + (seat.life <= 5 ? ' low-life' : '');
  tile.dataset.pid = seat.pid;
  tile.dataset.seat = seat.seat;
  tile.dataset.mode = 'digital';
  tile.innerHTML = `
    <div class="dt-mirror"></div>
    <div class="tile-overlay">
      <div class="tile-top">${tileTopHtml(seat, self)}</div>
      <button class="tile-focus" title="Watch this player large"><i data-lucide="maximize-2"></i></button>
      <div class="tile-hero">${heroStripHtml(seat, self)}</div>
      <div class="tile-life" style="${isSpec ? 'display:none' : ''}">
        <button class="life-minus">−</button>
        <span class="life-value">${seat.life}</span>
        <button class="life-plus">+</button>
      </div>
    </div>`;
  S.dtable?.renderMirror(tile.querySelector('.dt-mirror'), seat.pid);
}

function updateDigitalTile(tile, seat) {
  const self = seat.pid === S.you?.pid;
  tile.classList.toggle('low-life', seat.life <= 5);
  if (!S.lifeBatches.has(seat.pid)) tile.querySelector('.life-value').textContent = seat.life;
  const topHtml = tileTopHtml(seat, self);
  const top = tile.querySelector('.tile-top');
  if (top.dataset.html !== topHtml) { top.innerHTML = topHtml; top.dataset.html = topHtml; }
  const heroHtml = heroStripHtml(seat, self);
  const strip = tile.querySelector('.tile-hero');
  if (strip && strip.dataset.html !== heroHtml) { strip.innerHTML = heroHtml; strip.dataset.html = heroHtml; }
  S.dtable?.renderMirror(tile.querySelector('.dt-mirror'), seat.pid);
}

async function refreshState() {
  const st = await api('GET', `/api/games/${S.id}/state`, undefined, S.token);
  S.you = st.you; S.game = st.game; S.seats = st.seats;
  S.spectators = st.spectators; S.log = st.log; S.seq = st.seq; S.turn = st.turn || null;
  renderTopbar();
  renderTiles();
  updateDigitalPanel();
  renderLog();
  renderPlayers();
  updateConnStatus();
  S.turnsUI?.render();
  const mine = S.seats.find((x) => x.pid === S.you?.pid);
  showLifeDock(!!mine);
  if (mine && !S.lifeBatches.has(mine.pid)) setLifeDock(mine.life);
  if (!phoneCam()) maybeShowDiceRoll({ gameId: S.id, turn: S.turn, seats: S.seats });
  noteRollLog(S.log, toast);
}

function renderTopbar() {
  $('#table-name').textContent = S.game?.name || '';
  $('#table-format').textContent = S.game?.format || '';
  $('#table-lock').classList.toggle('is-hidden', S.game?.visibility !== 'private');
  const isSpec = S.you?.role === 'spectator';
  $('#btn-hero').classList.toggle('is-hidden', isSpec);
}

function renderTiles() {
  const limit = S.game?.seatLimit || 4;
  const tiles = $('#tiles');
  tiles.className = limit <= 2 ? 'tiles-2' : limit <= 4 ? 'tiles-4' : 'tiles-6';
  const pids = S.seats.map(s => s.pid).join(',');
  const rebuild = pids !== S.lastTilePids;
  if (rebuild) { tiles.innerHTML = ''; S.lastTilePids = pids; }
  for (let i = 0; i < limit; i++) {
    const seat = S.seats.find(s => s.seat === i);
    let tile = tiles.children[i];
    if (!tile || rebuild) {
      tile = document.createElement('div');
      tiles.appendChild(tile);
    }
    if (seat && seat.mode === 'digital') {
      if (tile.dataset.pid === seat.pid && tile.dataset.mode === 'digital') updateDigitalTile(tile, seat);
      else buildDigitalTile(tile, seat);
      continue;
    }
    if (tile.dataset.mode) delete tile.dataset.mode;
    if (seat && tile.dataset.pid === seat.pid && tile.querySelector('video')) updateOccupiedTile(tile, seat);
    else if (seat) buildOccupiedTile(tile, seat);
    else buildEmptyTile(tile);
  }
  S.tileLayer?.prune(S.seats.map((s) => s.pid));
  watchOrientation();
  applyFocus();
}

/** Name chip for a tile header (top right). */
function tileTopHtml(seat, self) {
  const kickBtn = !self && S.you?.role === 'player' ? `<button class="kick-btn" title="Remove ${escapeHtml(seat.name)} from the seat" aria-label="Remove ${escapeHtml(seat.name)} from the seat"><i data-lucide="user-x"></i></button>` : '';
  return `<span class="pt-chip name-chip" title="${self ? (S.linked ? 'Tap to unlink this browser' : 'You') : 'Tap to control this seat from this browser'}"><span class="dot ${seat.online ? 'on' : 'off'}"></span> ${escapeHtml(seat.name)}${self ? ' (you)' : ''}</span>${kickBtn}`;
}

/** Hero strip along the bottom of a tile. Your own tile offers "Choose hero" until you pick one. */
function heroStripHtml(seat, self) {
  const isSpec = S.you?.role === 'spectator';
  if (seat.hero) {
    const img = seat.hero.img ? `<img class="hero-thumb" src="${cardImg(seat.hero.img)}" alt="">` : '';
    return `<span class="hero-chip${self && !isSpec ? ' is-mine' : ''}" title="${self ? 'Change hero' : escapeHtml(seat.hero.name)}">${img}<span class="hero-name">${escapeHtml(seat.hero.name)}</span></span>`;
  }
  return self && !isSpec ? `<button class="hero-chip hero-choose" title="Pick your hero">Choose hero</button>` : `<span class="hero-none">No hero yet</span>`;
}
/** Phones (portrait) and short landscape screens get a spotlight by default. */
const COMPACT_MQ = matchMedia('(max-width: 768px), (max-height: 500px) and (orientation: landscape)');
const LANDSCAPE_MQ = matchMedia('(max-height: 500px) and (orientation: landscape)');

/** The tile to show large: the one the viewer picked, else the active player if it is not you, else the first other player. Default on every screen. */
function effectiveFocus(occupied) {
  if (S.focusPid === 'none') return null;
  const pids = occupied.map(t => t.dataset.pid);
  if (S.focusPid && pids.includes(S.focusPid)) return S.focusPid;
  if (pids.length < 2) return null;
  // Default large view: the active player, unless that is you (your own board/camera is already in front of you).
  if (S.turn?.current && pids.includes(S.turn.current) && S.turn.current !== S.you?.pid) return S.turn.current;
  return pids.find(p => p !== S.you?.pid) || pids[0];
}

/** Viewer-only spotlight: one tile large, the rest in a side column (desktop/landscape) or strip (phone). */
function applyFocus() {
  const tiles = $('#tiles');
  const occupied = [...tiles.querySelectorAll('.tile[data-pid]')];
  // A hand-picked spotlight works even with one player (effectiveFocus needs 2+ otherwise).
  const fp = !phoneCam() && occupied.length ? effectiveFocus(occupied) : null;
  tiles.classList.toggle('has-focus', !!fp);
  tiles.classList.toggle('is-solo', !!fp && occupied.length === 1);
  tiles.style.setProperty('--others', String(Math.max(1, occupied.length - 1)));
  for (const t of tiles.children) {
    const f = !!fp && t.dataset.pid === fp;
    t.classList.toggle('is-focus', f);
    const b = t.querySelector('.tile-focus');
    if (b) {
      b.title = f ? 'Show all players' : 'Watch this player large';
      b.innerHTML = `<i data-lucide="${f ? 'minimize-2' : 'maximize-2'}"></i>`;
    }
  }
  icons();
}

/** Tap a tile's focus button: watch it large, or (if it is already large) go back to the grid. */
function setFocus(pid) {
  const occupied = [...$('#tiles').querySelectorAll('.tile[data-pid]')];
  S.focusPid = pid && pid !== effectiveFocus(occupied) ? pid : 'none';
  sessionStorage.setItem('pit:focus', S.focusPid);
  applyFocus();
}
COMPACT_MQ.addEventListener?.('change', () => applyFocus());
LANDSCAPE_MQ.addEventListener?.('change', () => applyFocus());
function buildOccupiedTile(tile, seat) {
  const self = seat.pid === S.you?.pid;
  const isSpec = S.you?.role === 'spectator';
  tile.className = 'tile' + (self ? ' is-self' : '') + (S.rotated.has(seat.pid) ? ' is-rotated' : '') + (seat.life <= 5 ? ' low-life' : '');
  tile.dataset.pid = seat.pid;
  tile.dataset.seat = seat.seat;
  const stream = self && !S.linked ? S.localStream : S.remoteStreams.get(seat.pid);
  tile.innerHTML = `
    <video playsinline autoplay ${self ? 'muted' : ''}></video>
    <div class="recog-box"></div>
    ${stream ? '' : `<div class="tile-wait has-text-centered">Connecting…</div>`}
    <div class="tile-overlay">
      <div class="tile-top">${tileTopHtml(seat, self)}</div>
      <button class="tile-focus" title="Watch this player large"><i data-lucide="maximize-2"></i></button>
      <div class="tile-hero">${heroStripHtml(seat, self)}</div>
      <div class="tile-life" style="${isSpec ? 'display:none' : ''}">
        <button class="life-minus">−</button>
        <span class="life-value">${seat.life}</span>
        <button class="life-plus">+</button>
      </div>
    </div>`;
  const v = tile.querySelector('video');
  if (stream) { v.srcObject = stream; playVideo(v); }
  if (!phoneCam()) S.cardUI?.attachTile(tile, seat.pid);
  S.tileLayer?.attach(tile, seat.pid);
}

/** Update an existing tile in place (keeps the <video> so streams don't blink). */
function updateOccupiedTile(tile, seat) {
  const self = seat.pid === S.you?.pid;
  tile.classList.toggle('is-rotated', S.rotated.has(seat.pid));
  tile.classList.toggle('low-life', seat.life <= 5);
  if (!S.lifeBatches.has(seat.pid)) tile.querySelector('.life-value').textContent = seat.life;
  const topHtml = tileTopHtml(seat, self);
  const top = tile.querySelector('.tile-top');
  if (top.dataset.html !== topHtml) { top.innerHTML = topHtml; top.dataset.html = topHtml; }
  const heroHtml = heroStripHtml(seat, self);
  const strip = tile.querySelector('.tile-hero');
  if (strip && strip.dataset.html !== heroHtml) { strip.innerHTML = heroHtml; strip.dataset.html = heroHtml; }
  const v = tile.querySelector('video');
  const stream = self && !S.linked ? S.localStream : S.remoteStreams.get(seat.pid);
  if (stream && v.srcObject !== stream) { v.srcObject = stream; playVideo(v); }
  if (stream) clearWait(tile);
}

function clearWait(tile) {
  const w = tile && tile.querySelector('.tile-wait');
  if (w) w.style.display = 'none';
}

function buildEmptyTile(tile) {
  tile.className = 'tile is-empty';
  tile.removeAttribute('data-pid');
  tile.removeAttribute('data-seat');
  tile.innerHTML = `<div class="has-text-centered"><p>Waiting for player…</p><button class="button btn-ghost is-small mt-2 invite-btn">Copy invite link</button></div>`;
}

function updateLifeDisplay(pid, life) {
  const el = document.querySelector(`.tile[data-pid="${pid}"] .life-value`);
  if (el) el.textContent = life;
  if (pid === S.you?.pid) setLifeDock(life);
}

function renderLog() {
  const log = $('#log');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.innerHTML = S.log.map(e => {
    const time = new Date(e.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const body = e.kind === 'chat' ? `<span class="name">${escapeHtml(e.by)}</span>: ${escapeHtml(e.text)}` : escapeHtml(e.text);
    return `<div class="entry log-${e.kind}"><span class="pt-muted is-size-7">${time}</span> ${body}</div>`;
  }).join('');
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

function renderPlayers() {
  const el = $('#players');
  const players = S.seats.map(s => `<li>${escapeHtml(s.name)} — life ${s.life}${s.hero ? ` · ${escapeHtml(s.hero.name)}` : ''}</li>`).join('');
  const specs = S.spectators.map(s => `<li>${escapeHtml(s.name)} <span class="pt-muted">watching</span></li>`).join('');
  el.innerHTML = `<h4 class="is-size-7 pt-muted">Players</h4><ul>${players}</ul>${specs ? `<h4 class="is-size-7 pt-muted mt-2">Spectators</h4><ul>${specs}</ul>` : ''}`;
}

function updateConnStatus() {
  const stats = S.mesh?.stats() || [];
  const el = $('#conn-status');
  if (!stats.length) { el.textContent = ''; el.className = 'pt-chip'; return; }
  const connected = stats.filter(s => s.state === 'connected').length;
  el.textContent = `${connected}/${stats.length} connected`;
  el.className = 'pt-chip' + (connected === stats.length ? ' is-green' : '');
}

// Phones pause timers in the background: report in as soon as the tab is visible again.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.mesh) { clearTimeout(S.timers.hb); heartbeat(); }
});

function startLoops() {
  stopLoops();
  S.timers.hb = setTimeout(heartbeat, 300);
  S.timers.sig = setTimeout(signalPoll, 900);
  S.timers.safety = setTimeout(safetyRefresh, 15000);
}

function stopLoops() {
  clearTimeout(S.timers.hb);
  clearTimeout(S.timers.sig);
  clearTimeout(S.timers.safety);
}

/** This browser or the seat it controls is no longer at the table. */
function onRemoved() {
  if (S.removed) return;
  S.removed = true;
  stopLoops();
  stopTelemetry();
  if (S.linked) localStorage.removeItem(`pit:link:${S.id}`);
  else clearToken(S.id);
  toast(S.linked ? 'The seat you controlled was removed' : 'You were removed from your seat');
  setTimeout(() => location.reload(), 1800);
}

async function heartbeat() {
  try {
    const res = await api('POST', `/api/games/${S.id}/heartbeat`, {}, S.meshToken || S.token);
    if (res.seq !== S.seq) await refreshState();
    const peers = (res.online || []).filter(p => p !== S.mePid &&
      (S.seats.some(s => s.pid === p) || S.spectators.some(s => s.pid === p)));
    S.mesh?.sync(peers);
    S.lastHb = Date.now();
  } catch (err) { S.lastHbErr = String(err && err.message || err); if (err instanceof ApiError && err.status === 401) { onRemoved(); return; } }
  S.timers.hb = setTimeout(heartbeat, 5000);
}

async function signalPoll() {
  try {
    const res = await api('GET', `/api/games/${S.id}/signal`, undefined, S.meshToken || S.token);
    for (const m of res.messages || []) S.mesh?.handleSignal(m.from, m.data);
  } catch { /* ignore */ }
  const stats = S.mesh?.stats() || [];
  const notReady = stats.length === 0 || stats.some(s => s.state !== 'connected');
  S.timers.sig = setTimeout(signalPoll, notReady ? 900 : 3000);
}

async function safetyRefresh() {
  try { await refreshState(); } catch (e) { if (e instanceof ApiError && e.status === 401 && S.linked) { onRemoved(); return; } }
  S.timers.safety = setTimeout(safetyRefresh, 15000);
}

/** Switch my seat between camera and digital cards (reload re-runs setup: camera or no camera). */
async function toggleSeatMode() {
  const mode = S.myMode === 'digital' ? 'cam' : 'digital';
  try {
    await api('POST', `/api/games/${S.id}/action`, { type: 'mode', mode }, S.token);
    location.reload();
  } catch (e) { toast(e.message); }
}

/** Prompt the user for a seat code; resolves the trimmed value or null on cancel/timeout. */
function askCode() {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'notification is-warning share-ask';
    box.setAttribute('role', 'alertdialog');
    const p = document.createElement('p');
    p.textContent = 'Enter the seat code shown on your other device';
    const input = document.createElement('input');
    input.className = 'input is-small mt-2';
    input.maxLength = 9;
    const row = document.createElement('div');
    row.className = 'buttons mt-2';
    const yes = document.createElement('button'); yes.className = 'button is-small is-dark share-yes'; yes.textContent = 'Use seat';
    const no = document.createElement('button'); no.className = 'button is-small share-no'; no.textContent = 'Cancel';
    row.append(yes, no); box.append(p, input, row);
    document.body.appendChild(box);
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(t); box.remove(); resolve(v); };
    const t = setTimeout(() => finish(null), 60000);
    yes.onclick = () => finish(input.value.trim() || null);
    no.onclick = () => finish(null);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim() || null); } });
    input.focus();
  });
}

/** Show the seat-code button (for camera players) or the enter-code button (for spectators). */
async function showSeatCode() {
  const btn = $('#btn-seatcode');
  const use = $('#btn-usecode');
  if (!btn || !use) return;
  if (S.you?.role === 'player' && !S.linked) {
    btn.classList.remove('is-hidden');
    use.classList.add('is-hidden');
    const key = `pit:scode:${S.id}:${S.you.pid}`;
    let code = localStorage.getItem(key);
    if (!code) {
      try {
        code = (await api('POST', `/api/games/${S.id}/seatcode`, {}, S.token)).code;
        localStorage.setItem(key, code);
      } catch { btn.classList.add('is-hidden'); return; }
    }
    btn.querySelector('span').textContent = `Seat code ${code}`;
    btn.onclick = () => navigator.clipboard?.writeText(code).then(() => toast('Seat code copied — enter it on your other device'), () => toast(`Seat code: ${code}`));
  } else if (S.you?.role === 'spectator' && !S.linked) {
    use.classList.remove('is-hidden');
    btn.classList.add('is-hidden');
    use.onclick = async () => { const code = await askCode(); if (!code) return; try { await claimWithCode(code, me()?.name); } catch (e) { toast(codeError(e)); } };
  } else {
    btn.classList.add('is-hidden');
    use.classList.add('is-hidden');
  }
}

function bindControls() {
  const md = $('#ctl-digital');
  if (md) {
    md.classList.toggle('is-hidden', S.you?.role !== 'player');
    md.title = S.myMode === 'digital' ? 'Switch to camera' : 'Play with digital cards';
    md.onclick = toggleSeatMode;
  }
  const dice = $('#dice-buttons');
  if (dice) {
    dice.classList.toggle('is-hidden', S.you?.role !== 'player');
    dice.onclick = (e) => { const b = e.target.closest('[data-roll]'); if (b) rollDie(Number(b.dataset.roll)); };
  }
  const drawBtn = $('#ctl-draw');
  if (drawBtn) drawBtn.onclick = () => setLayerTool('draw');
  const ctrBtn = $('#ctl-counter');
  if (ctrBtn) {
    ctrBtn.classList.toggle('is-hidden', !(S.you?.role === 'player' && S.myMode !== 'digital'));
    ctrBtn.onclick = () => setLayerTool('counter');
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.tileLayer?.getTool()) setLayerTool(S.tileLayer.getTool()); });
  const tiles = $('#tiles');
  tiles.addEventListener('click', onTileClick);
  tiles.addEventListener('dblclick', (e) => {
    const v = e.target.closest('video');
    if (!v) return;
    const tile = v.closest('.tile');
    const pid = tile?.dataset.pid;
    if (!pid) return;
    toggleRotate(pid);
  });

  $('#ctl-mic').onclick = () => {
    const t = S.localStream?.getAudioTracks()[0];
    if (t) { t.enabled = !t.enabled; $('#ctl-mic').classList.toggle('is-off', !t.enabled); }
  };
  $('#ctl-cam').onclick = () => {
    const t = S.localStream?.getVideoTracks()[0];
    if (t) { t.enabled = !t.enabled; $('#ctl-cam').classList.toggle('is-off', !t.enabled); }
  };
  $('#sel-camera').onchange = switchCamera;
  const micSel = document.getElementById('sel-mic');
  if (micSel) micSel.onchange = switchMic;
  const btnPhonecam = document.getElementById('btn-phonecam');
  if (btnPhonecam) {
    btnPhonecam.classList.toggle('is-hidden', S.you?.role !== 'player' || S.myMode === 'digital' || (!phoneCam() && !matchMedia('(pointer: coarse)').matches));
    btnPhonecam.textContent = phoneCam() ? 'Show whole table' : 'Camera-only view';
    btnPhonecam.onclick = () => setPhoneCam(!phoneCam());
  }
  $('#ctl-rotate').onclick = cycleCamRotation;
  $('#btn-invite').onclick = copyInvite;
  $('#btn-leave').onclick = leaveRoom;
  $('#btn-hero').onclick = () => S.cardUI?.openHeroPicker();

  $$('.tabs-mini button').forEach(b => b.onclick = () => {
    $$('.tabs-mini button').forEach(x => x.classList.remove('is-active'));
    b.classList.add('is-active');
    $('#log').classList.toggle('is-hidden', b.dataset.tab !== 'log');
    $('#players').classList.toggle('is-hidden', b.dataset.tab !== 'players');
  });

  $('#chat-form').onsubmit = sendChat;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });
  $$('[data-close], .modal-background').forEach(el => el.onclick = closeModals);
  $('#life-save').onclick = saveLife;
  showSeatCode();
}

/** Kick a seated player from their seat (they can rejoin via the invite link). */
/** Roll a d6/d20 on the server; everyone gets the result in the log and as a toast. */
async function rollDie(sides) {
  try {
    const res = await api('POST', `/api/games/${S.id}/action`, { type: 'roll', sides }, S.token);
    toast(`You rolled a d${sides}: ${res.value}`);
    if (res.seq) S.mesh?.broadcast({ t: 'seq', seq: res.seq });
    await refreshState();
  } catch (e) { toast(e.message); }
}

async function kickPlayer(pid) {
  const seat = S.seats.find((s) => s.pid === pid);
  if (!seat) return;
  if (!(await askConfirm(`Remove ${seat.name} from their seat? They can rejoin from the invite link.`, 'Remove'))) return;
  try {
    const res = await api('POST', `/api/games/${S.id}/action`, { type: 'kick', target: pid }, S.token);
    if (res && res.seq) S.mesh?.broadcast({ t: 'seq', seq: res.seq });
    await refreshState();
  } catch (e) { toast(e.message); }
}

/** Click a name chip: unlink if it is your own linked seat, otherwise ask to link that seat. */
async function onNameChip(pid) {
  if (!pid) return;
  if (pid === S.you?.pid) {
    if (S.linked && await askConfirm('Unlink this browser from the seat? The camera device keeps the seat.', 'Unlink')) {
      localStorage.removeItem(`pit:link:${S.id}`);
      location.reload();
    }
    return;
  }
  const seat = S.seats.find((s) => s.pid === pid);
  if (!seat) return;
  if (seat.mode === 'digital') { toast('Digital seats cannot be linked'); return; }
  if (S.linked) { toast('Unlink first: tap your own name'); return; }
  const _confirmText = S.you?.role === 'player' ? `Control the seat of ${seat.name} from this browser? Your own seat here will be removed. Their device will be asked to approve.` : `Control the seat of ${seat.name} from this browser? Their device will be asked to approve.`;
  if (!(await askConfirm(_confirmText, 'Ask'))) return;
  S.linkReq = pid;
  const sent = S.mesh?.sendData(pid, { t: 'link-req' });
  toast(sent ? `Waiting for approval on the device of ${seat.name}` : `Not connected to ${seat.name} yet`);
}

function onTileClick(e) {
  const btn = e.target.closest('.life-minus, .life-plus');
  if (btn) { handleLifeDelta(btn, e); return; }
  const val = e.target.closest('.life-value');
  if (val) { openLifeModal(val.closest('.tile').dataset.pid); return; }
  const foc = e.target.closest('.tile-focus');
  if (foc) { setFocus(foc.closest('.tile').dataset.pid); return; }
  const chip = e.target.closest('.name-chip');
  if (chip) { onNameChip(chip.closest('.tile')?.dataset.pid); return; }
  const kick = e.target.closest('.kick-btn');
  if (kick) { kickPlayer(kick.closest('.tile')?.dataset.pid); return; }
  const hero = e.target.closest('.hero-chip');
  if (hero && hero.closest('.tile').dataset.pid === S.you?.pid) { S.cardUI?.openHeroPicker(); return; }
  const inv = e.target.closest('.invite-btn');
  if (inv) { copyInvite(); return; }
  if (phoneCam()) {
    const own = e.target.closest('.tile.is-self');
    if (own && e.target.closest('video') && !own.querySelector('.calib-banner, [class*="banner"]')) { tapToFocus(e, own); return; }
  }
  if (S.tileLayer?.getTool()) return; // drawing / placing counters: a click must not change the spotlight
  // Spotlight: clicking a small tile in the side column makes it the large one.
  const small = e.target.closest('#tiles.has-focus .tile[data-pid]:not(.is-focus)');
  if (small && !e.target.closest('button, a, input, .tile-life, .dt-mirror .dt-card')) setFocus(small.dataset.pid);
}

function handleLifeDelta(btn, e) {
  const sign = btn.classList.contains('life-minus') ? -1 : 1;
  queueLifeDelta(btn.closest('.tile').dataset.pid, (e.shiftKey ? 5 : 1) * sign);
}

/** Change a player's life by delta: shown at once (tile + My life dock), sent to the server in one batch after 350 ms. */
function queueLifeDelta(target, delta) {
  const el = document.querySelector(`.tile[data-pid="${target}"] .life-value`);
  const seatLife = S.seats.find((s) => s.pid === target)?.life ?? 20;
  let batch = S.lifeBatches.get(target);
  const cur = el ? parseInt(el.textContent, 10) : seatLife + (batch?.acc || 0);
  if (!batch) {
    batch = { acc: 0, timer: null };
    S.lifeBatches.set(target, batch);
  }
  batch.acc += delta;
  updateLifeDisplay(target, cur + delta);
  clearTimeout(batch.timer);
  batch.timer = setTimeout(() => flushLife(target), 350);
}

async function flushLife(target) {
  const batch = S.lifeBatches.get(target);
  if (!batch || !batch.acc) return;
  const delta = batch.acc;
  S.lifeBatches.delete(target);
  try {
    const res = await api('POST', `/api/games/${S.id}/action`, { type: 'life', target, delta }, S.token);
    S.seq = res.seq;
    S.mesh?.broadcast({ t: 'seq', seq: res.seq });
    S.mesh?.broadcast({ t: 'life', pid: target, life: res.life });
  } catch (err) { toast(err.message); refreshState(); }
}

function openLifeModal(pid) {
  const seat = S.seats.find(s => s.pid === pid);
  if (!seat) return;
  $('#life-title').textContent = `Set ${seat.name}'s life`;
  $('#life-input').value = seat.life;
  $('#modal-life').dataset.target = pid;
  $('#modal-life').classList.add('is-active');
}

async function saveLife() {
  const target = $('#modal-life').dataset.target;
  const value = parseInt($('#life-input').value, 10);
  try {
    await api('POST', `/api/games/${S.id}/action`, { type: 'life', target, value }, S.token);
    closeModals();
    refreshState();
  } catch (e) { toast(e.message); }
}

async function setHero(card, setLife) {
  try {
    await api('POST', `/api/games/${S.id}/action`, { type: 'hero', card: { id: card.id, name: card.name, img: card.img, life: card.life }, setLife }, S.token);
    closeModals();
    refreshState();
  } catch (e) { toast(e.message); }
}

async function switchCamera() {
  const deviceId = $('#sel-camera').value;
  await openCamera(deviceId);
}

/** Open the given camera, keeping the current audio track. */
async function openCamera(deviceId) {
  if (!deviceId) return;
  try {
    const audioTrack = S.rawStream?.getAudioTracks()[0];
    const wasOn = S.localStream?.getVideoTracks()[0]?.enabled ?? true;
    S.rawStream?.getVideoTracks().forEach(t => t.stop());
    const newStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(deviceId), audio: false });
    if (!wasOn) newStream.getVideoTracks().forEach(t => { t.enabled = false; });
    if (audioTrack) newStream.addTrack(audioTrack);
    const vt = newStream.getVideoTracks()[0];
    if (vt) vt.contentHint = 'detail';
    S.rawStream = newStream;
    localStorage.setItem('pit:cam', deviceId);
    applyOrientation(initialRotation(vt));
    refreshCamControls();
  } catch (e) { toast(e.message); }
}

async function switchMic() {
  const deviceId = document.getElementById('sel-mic')?.value;
  if (!deviceId || !S.rawStream) return;
  try {
    const fresh = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true } });
    const oldAudio = S.rawStream.getAudioTracks()[0];
    const newAudio = fresh.getAudioTracks()[0];
    if (oldAudio && newAudio) newAudio.enabled = oldAudio.enabled;
    oldAudio?.stop();
    S.rawStream = new MediaStream([...S.rawStream.getVideoTracks(), newAudio]);
    applyOrientation(S.camRot || 0);
  } catch (e) { toast(e.message); }
}

function toggleRotate(pid) {
  if (!pid) return;
  if (S.rotated.has(pid)) S.rotated.delete(pid); else S.rotated.add(pid);
  localStorage.setItem('pit:rot', JSON.stringify([...S.rotated]));
  const tile = document.querySelector(`.tile[data-pid="${pid}"]`);
  if (tile) tile.classList.toggle('is-rotated', S.rotated.has(pid));
}

function copyInvite() {
  navigator.clipboard.writeText(location.origin + '/game/' + S.id).then(() => toast('Invite link copied'));
}

async function leaveRoom() {
  if (S.linked) { localStorage.removeItem(`pit:link:${S.id}`); location.reload(); return; }
  const btn = $('#btn-leave');
  if (!S.leaveArmed) {
    S.leaveArmed = true;
    btn.textContent = 'Click again to leave';
    setTimeout(() => { S.leaveArmed = false; btn.innerHTML = '<i data-lucide="log-out"></i> Leave'; icons(); }, 3000);
    return;
  }
  try { await api('POST', `/api/games/${S.id}/action`, { type: 'leave' }, S.token); } catch { /* ignore */ }
  clearToken(S.id);
  stopLoops();
  S.mesh?.close();
  S.camOrient?.stop();
  S.rawStream?.getTracks().forEach(t => t.stop());
  location.href = '/';
}

async function sendChat(e) {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  try {
    await api('POST', `/api/games/${S.id}/action`, { type: 'chat', text }, S.token);
    input.value = '';
    refreshState();
  } catch (err) { toast(err.message); }
}

function closeModals() {
  $$('.modal').forEach(m => m.classList.remove('is-active'));
}

boot();
