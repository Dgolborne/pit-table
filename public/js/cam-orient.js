// public/js/cam-orient.js
/** Supported clockwise rotation angles (degrees). */
export const ROTATIONS = [0, 90, 180, 270];

/** Infer a rotation from a track's aspect ratio; returns 90 for portrait, else 0. Never throws. */
export function autoRotation(track) {
  try {
    if (!track || typeof track.getSettings !== 'function') return 0;
    const s = track.getSettings();
    if (typeof s.width === 'number' && typeof s.height === 'number' && s.height > s.width * 1.05) return 90;
  } catch (_) {}
  return 0;
}

/** Wrap a raw MediaStream in a canvas stream rotated clockwise by `rotation` degrees. */
export function createOrientedStream(raw, rotation = 0, opts = {}) {
  const norm = (r) => (((Math.round(r / 90) * 90) % 360) + 360) % 360;

  if (!raw || !raw.getVideoTracks().length) {
    return { stream: raw, rawStream: raw, getRotation: () => 0, setRotation() {}, stop() {} };
  }

  let rot = norm(rotation);
  const fps = opts.fps ?? 24;
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.autoplay = true;
  v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:-10px';
  v.srcObject = new MediaStream(raw.getVideoTracks());
  v.play().catch(() => {});

  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { alpha: false });

  const s = raw.getVideoTracks()[0].getSettings();
  let sw = (typeof s.width === 'number' && s.width) || 1280;
  let sh = (typeof s.height === 'number' && s.height) || 720;
  if (rot === 90 || rot === 270) { const t = sw; sw = sh; sh = t; }
  canvas.width = sw; canvas.height = sh;

  const out = canvas.captureStream(fps);
  try { out.getVideoTracks()[0].contentHint = 'detail'; } catch (_) {}
  const stream = new MediaStream([...out.getVideoTracks(), ...raw.getAudioTracks()]);

  let stopped = false, interval = null;

  function draw() {
    if (stopped || !v.videoWidth) return;
    const w = v.videoWidth, h = v.videoHeight;
    const tw = (rot === 90 || rot === 270) ? h : w;
    const th = (rot === 90 || rot === 270) ? w : h;
    if (canvas.width !== tw) canvas.width = tw;
    if (canvas.height !== th) canvas.height = th;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (rot === 90) { g.translate(canvas.width, 0); g.rotate(Math.PI / 2); }
    else if (rot === 180) { g.translate(canvas.width, canvas.height); g.rotate(Math.PI); }
    else if (rot === 270) { g.translate(0, canvas.height); g.rotate(-Math.PI / 2); }
    g.drawImage(v, 0, 0);
  }

  function schedule() {
    if (stopped) return;
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => { draw(); schedule(); });
  }

  document.body.appendChild(v);
  if (v.requestVideoFrameCallback) schedule();
  else interval = setInterval(draw, Math.round(1000 / fps));

  return {
    stream, rawStream: raw,
    getRotation: () => rot,
    setRotation(r) { rot = norm(r); draw(); },
    stop() {
      if (stopped) return; stopped = true;
      if (interval) clearInterval(interval);
      out.getVideoTracks().forEach((t) => t.stop());
      v.srcObject = null;
      if (v.parentNode) v.parentNode.removeChild(v);
    }
  };
}
