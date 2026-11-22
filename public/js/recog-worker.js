// public/js/recog-worker.js
// Classic Web Worker for card recognition.

let cv = null;
let model = null;
let index = null;
let ready = false;
let initPromise = null;

const post = (msg) => self.postMessage(msg);

function errMsg(err) {
  if (err && typeof err === 'number' && cv && cv.exceptionFromPtr) {
    try { return cv.exceptionFromPtr(err).msg; } catch (_) {}
  }
  return String(err && err.message || err);
}

async function init() {
  // a. opencv
  post({ type: 'progress', stage: 'opencv', pct: 5, text: 'Loading OpenCV' });
  importScripts('/vendor/opencv.js');
  cv = self.cv;
  if (cv && typeof cv.then === 'function' && !cv.Mat) {
    cv = await cv;
  }
  if (!cv.Mat) {
    await new Promise((r) => { cv.onRuntimeInitialized = r; });
  }
  post({ type: 'progress', stage: 'opencv', pct: 20, text: 'OpenCV ready' });

  // b. model
  const T = await import('/vendor/transformers/transformers.min.js');
  T.env.allowRemoteModels = false;
  T.env.allowLocalModels = true;
  T.env.localModelPath = '/models/';
  T.env.backends.onnx.wasm.wasmPaths = '/vendor/transformers/';
  T.env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
    ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
    : 1;

  const { loadModel } = await import('/js/featurize.js');
  model = await loadModel(T, {
    device: 'wasm',
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        post({ type: 'progress', stage: 'model', pct: 20 + 50 * (p.loaded / p.total), text: 'Loading model' });
      }
    },
  });
  post({ type: 'progress', stage: 'model', pct: 70, text: 'Model ready' });

  // c. index
  const { CardIndex } = await import('/js/match.js');
  index = await CardIndex.load((name) =>
    fetch('/index/' + name, { cache: 'no-cache' })
      .then((r) => {
        if (!r.ok) throw new Error('index ' + name + ' ' + r.status);
        return r.arrayBuffer();
      })
  );
  post({ type: 'progress', stage: 'index', pct: 95, text: 'Index ready' });

  // Warm-up: first ORT inference compiles kernels (seconds); do it now, not on the first hover.
  post({ type: 'progress', stage: 'warmup', pct: 97, text: 'Warming up' });
  const { featurize, CANON_W, CANON_H } = await import('/js/featurize.js');
  await featurize({ data: new Uint8ClampedArray(CANON_W * CANON_H * 4).fill(128), width: CANON_W, height: CANON_H }, model);

  // d. ready
  ready = true;
  post({ type: 'ready', n: index.n });
}

// Recognize queue: one job at a time, keep at most 2 waiting (drop oldest).
const pending = [];
let busy = false;

function enqueueRecognize(msg) {
  // Clicks (recognize) jump ahead of pitch scans; only the newest scan waits.
  const drop = (m) => post({ type: m.type === 'scan' ? 'scanResult' : 'result', id: m.id, error: 'dropped' });
  if (msg.type === 'scan') {
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].type === 'scan') drop(pending.splice(i, 1)[0]);
    pending.push(msg);
  } else {
    const at = pending.findIndex((m) => m.type === 'scan');
    pending.splice(at < 0 ? pending.length : at, 0, msg);
  }
  while (pending.length > 3) drop(pending.pop());
  pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  while (pending.length) await handleRecognize(pending.shift());
  busy = false;
}

async function handleScan(msg) {
  try {
    const { scanRect } = await import('/js/match.js');
    const { width, height } = msg.image;
    const r = await scanRect({ cv, model, index }, { data: new Uint8ClampedArray(msg.image.data), width, height }, msg.rect, msg.opts || {});
    post({ type: 'scanResult', id: msg.id, cards: r.cards, ms: r.ms });
  } catch (err) {
    post({ type: 'scanResult', id: msg.id, error: errMsg(err) });
  }
}

async function handleRecognize(msg) {
  if (msg.type === 'scan') return handleScan(msg);
  if (!ready) {
    post({ type: 'result', id: msg.id, error: 'not_ready' });
    return;
  }

  try {
    const { recognizeAt, confidence } = await import('/js/match.js');
    const r = await recognizeAt(
      { cv, model, index },
      { data: new Uint8ClampedArray(msg.image.data), width: msg.image.width, height: msg.image.height },
      msg.x,
      msg.y,
      msg.opts || {}
    );

    post({
      type: 'result',
      id: msg.id,
      results: r.results.slice(0, 5).map(({ cardIndex, image, score, cosArt }) => ({ cardIndex, image, score, cosArt })),
      pitch: r.pitch,
      quad: r.det.quad.map(([qx, qy]) => [qx / msg.image.width, qy / msg.image.height]),
      method: r.det.method,
      rotation: r.rotation,
      ms: r.ms,
      conf: confidence(r.results),
    });
  } catch (err) {
    post({ type: 'result', id: msg.id, error: errMsg(err) });
  }
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || !msg.type) return;

  try {
    if (msg.type === 'init') {
      if (!initPromise) {
        initPromise = init().catch((err) => {
          post({ type: 'error', message: errMsg(err) });
        });
      } else {
        // Re-post current status.
        if (ready) {
          post({ type: 'ready', n: index.n });
        } else {
          post({ type: 'progress', stage: 'init', pct: 0, text: 'Initializing' });
        }
      }
    } else if (msg.type === 'scan') {
      if (!ready) post({ type: 'scanResult', id: msg.id, error: 'not_ready' });
      else enqueueRecognize(msg);
    } else if (msg.type === 'recognize') {
      if (!ready) post({ type: 'result', id: msg.id, error: 'not_ready' });
      else enqueueRecognize(msg);
    }
  } catch (err) {
    post({ type: 'error', message: errMsg(err) });
  }
};
