/** Crop-transfer module for peer-to-peer camera crop requests over WebRTC data channels. */

const CHUNK_CHARS = 12000;
const MAX_CHUNKS = 60;
const MAX_TOTAL_CHARS = 700000;
const CROP_FRAC = 0.34;
const CROP_MIN_PX = 420;
const CROP_MAX_PX = 900;
const JPEG_QUALITY = 0.9;
const REQUEST_TIMEOUT_MS = 5000;
const OWNER_MIN_GAP_MS = 400;
const ID_RE = /^[a-z0-9]{6,16}$/;
const B64_RE = /^[A-Za-z0-9+/=]+$/;
const DATA_PREFIX_LEN = 23;
const DIM_MIN = 16;
const DIM_MAX = 8192;
const ID_LEN = 10;

/** Clamp a value between lo and hi inclusive. */
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** Generate a random alphanumeric id of given length. */
function genId(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < len; i++) s += chars[buf[i] % chars.length];
  return s;
}

/** Compute a square crop rectangle centred on normalised coordinates. */
export function cropRect(fw, fh, nx, ny) {
  let side = clamp(Math.round(fw * CROP_FRAC), CROP_MIN_PX, CROP_MAX_PX);
  side = Math.min(side, fw, fh);
  let ox = Math.round(nx * fw - side / 2);
  let oy = Math.round(ny * fh - side / 2);
  ox = clamp(ox, 0, fw - side);
  oy = clamp(oy, 0, fh - side);
  return { ox, oy, w: side, h: side };
}

/** Grab a crop from the video element at native resolution. */
export function grabCrop(video, nx, ny) {
  if (!video || video.videoWidth === 0) return null;
  try {
    const fw = video.videoWidth;
    const fh = video.videoHeight;
    const { ox, oy, w, h } = cropRect(fw, fh, nx, ny);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, ox, oy, w, h, 0, 0, w, h);
    const full = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    return { data: full.slice(DATA_PREFIX_LEN), ox, oy, w, h, fw, fh };
  } catch {
    return null;
  }
}

/** Peer-to-peer crop request / response transfer manager. */
export class CropTransfer {
  constructor({ sendData, getOwnVideo }) {
    this._sendData = sendData;
    this._getOwnVideo = getOwnVideo;
    this.pending = new Map();
    this.lastServed = new Map();
  }

  /** Request a crop from a remote peer. Resolves to metadata+ImageData or null. */
  request(pid, nx, ny, timeoutMs = REQUEST_TIMEOUT_MS) {
    return new Promise((resolve) => {
      const id = genId(ID_LEN);
      const timer = setTimeout(() => this.finish(id, null), timeoutMs);
      this.pending.set(id, { pid, resolve, timer, parts: [], n: 0, got: 0, chars: 0, meta: null });
      const ok = this._sendData(pid, { t: 'crop-req', id, x: nx, y: ny });
      if (!ok) { clearTimeout(timer); this.pending.delete(id); resolve(null); }
    });
  }

  /** Handle an incoming data-channel message. Returns true if consumed. */
  handleData(pid, m) {
    if (!m || typeof m !== 'object') return false;
    if (m.t === 'crop-req') { this._onReq(pid, m); return true; }
    if (m.t === 'crop-res') { this._onRes(pid, m); return true; }
    if (m.t === 'crop-no')  { this._onNo(pid, m); return true; }
    return false;
  }

  /** Resolve a pending request and clean up. */
  finish(id, value) {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.resolve(value);
  }

  /** Owner side: handle an incoming crop request from a peer. */
  _onReq(pid, m) {
    const id = m.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) return;
    const x = m.x, y = m.y;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
    const now = Date.now();
    const last = this.lastServed.get(pid) || 0;
    if (now - last < OWNER_MIN_GAP_MS) {
      this._sendData(pid, { t: 'crop-no', id });
      return;
    }
    this.lastServed.set(pid, now);
    const crop = grabCrop(this._getOwnVideo(), x, y);
    if (!crop || crop.data.length > MAX_TOTAL_CHARS) {
      this._sendData(pid, { t: 'crop-no', id });
      return;
    }
    const chunks = [];
    for (let i = 0; i < crop.data.length; i += CHUNK_CHARS) {
      chunks.push(crop.data.slice(i, i + CHUNK_CHARS));
    }
    const n = chunks.length;
    if (n > MAX_CHUNKS) { this._sendData(pid, { t: 'crop-no', id }); return; }
    for (let i = 0; i < n; i++) {
      const msg = { t: 'crop-res', id, i, n, d: chunks[i] };
      if (i === 0) Object.assign(msg, { ox: crop.ox, oy: crop.oy, w: crop.w, h: crop.h, fw: crop.fw, fh: crop.fh });
      this._sendData(pid, msg);
    }
  }

  /** Requester side: handle a refusal from the owner. */
  _onNo(pid, m) {
    const id = m.id;
    if (typeof id !== 'string') return;
    const entry = this.pending.get(id);
    if (!entry || entry.pid !== pid) return;
    this.finish(id, null);
  }

  /** Requester side: handle a chunked crop response. */
  _onRes(pid, m) {
    const id = m.id;
    if (typeof id !== 'string') return;
    const entry = this.pending.get(id);
    if (!entry || entry.pid !== pid) return;
    const n = m.n, i = m.i, d = m.d;
    if (!Number.isInteger(n) || n < 1 || n > MAX_CHUNKS) { this.finish(id, null); return; }
    if (!Number.isInteger(i) || i < 0 || i >= n) return;
    if (typeof d !== 'string' || d.length < 1 || d.length > CHUNK_CHARS || !B64_RE.test(d)) { this.finish(id, null); return; }
    if (entry.n === 0) entry.n = n;
    else if (entry.n !== n) { this.finish(id, null); return; }
    if (i < entry.parts.length && entry.parts[i] !== undefined) return;
    entry.chars += d.length;
    if (entry.chars > MAX_TOTAL_CHARS) { this.finish(id, null); return; }
    if (i === 0) {
      const meta = this._validateMeta(m);
      if (!meta) { this.finish(id, null); return; }
      entry.meta = meta;
    }
    entry.parts[i] = d;
    entry.got++;
    if (entry.got === entry.n && entry.meta) this._decode(entry, id);
  }

  /** Validate metadata fields from the first chunk. */
  _validateMeta(m) {
    const { ox, oy, w, h, fw, fh } = m;
    if (!Number.isInteger(ox) || !Number.isInteger(oy) ||
        !Number.isInteger(w) || !Number.isInteger(h) ||
        !Number.isInteger(fw) || !Number.isInteger(fh)) return null;
    if (fw < DIM_MIN || fw > DIM_MAX || fh < DIM_MIN || fh > DIM_MAX) return null;
    if (w < DIM_MIN || w > CROP_MAX_PX || h < DIM_MIN || h > CROP_MAX_PX) return null;
    if (ox < 0 || oy < 0 || ox + w > fw || oy + h > fh) return null;
    return { ox, oy, w, h, fw, fh };
  }

  /** Decode assembled base64 chunks into ImageData. */
  async _decode(entry, id) {
    try {
      const meta = entry.meta;
      const blob = await (await fetch('data:image/jpeg;base64,' + entry.parts.join(''))).blob();
      const bmp = await createImageBitmap(blob);
      if (bmp.width !== meta.w || bmp.height !== meta.h) { this.finish(id, null); return; }
      let canvas;
      if (typeof OffscreenCanvas !== 'undefined') {
        canvas = new OffscreenCanvas(meta.w, meta.h);
      } else {
        canvas = document.createElement('canvas');
        canvas.width = meta.w;
        canvas.height = meta.h;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const imageData = ctx.getImageData(0, 0, meta.w, meta.h);
      this.finish(id, { imageData, ox: meta.ox, oy: meta.oy, w: meta.w, h: meta.h, fw: meta.fw, fh: meta.fh });
    } catch {
      this.finish(id, null);
    }
  }
}

export const CROP_LIMITS = { CHUNK_CHARS, MAX_CHUNKS, MAX_TOTAL_CHARS, CROP_MAX_PX };
