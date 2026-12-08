import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cropRect, grabCrop, CropTransfer, CROP_LIMITS } from '../public/js/crop-xfer.js';

// ── cropRect ────────────────────────────────────────────────────────────────

test('cropRect centred on 1920x1080 at (0.5,0.5)', () => {
  const r = cropRect(1920, 1080, 0.5, 0.5);
  assert.equal(r.w, 653);
  assert.equal(r.h, 653);
  assert.equal(r.ox, 634);
  assert.equal(r.oy, 214);
});

test('cropRect clamped at top-left corner', () => {
  const r = cropRect(1920, 1080, 0, 0);
  assert.equal(r.ox, 0);
  assert.equal(r.oy, 0);
  assert.ok(r.ox >= 0 && r.oy >= 0);
});

test('cropRect clamped at top-right corner', () => {
  const r = cropRect(1920, 1080, 1, 0);
  assert.equal(r.ox, 1920 - r.w);
  assert.equal(r.oy, 0);
  assert.ok(r.ox + r.w <= 1920);
});

test('cropRect clamped at bottom-left corner', () => {
  const r = cropRect(1920, 1080, 0, 1);
  assert.equal(r.ox, 0);
  assert.equal(r.oy, 1080 - r.h);
  assert.ok(r.oy + r.h <= 1080);
});

test('cropRect clamped at bottom-right corner', () => {
  const r = cropRect(1920, 1080, 1, 1);
  assert.equal(r.ox, 1920 - r.w);
  assert.equal(r.oy, 1080 - r.h);
  assert.ok(r.ox + r.w <= 1920 && r.oy + r.h <= 1080);
});

test('cropRect small frame 640x360 side limited by height', () => {
  const r = cropRect(640, 360, 0.5, 0.5);
  assert.equal(r.w, 360);
  assert.equal(r.h, 360);
});

test('cropRect tiny frame 300x200 side equals height', () => {
  const r = cropRect(300, 200, 0.5, 0.5);
  assert.equal(r.w, 200);
  assert.equal(r.h, 200);
});

test('cropRect result values are integers and w === h', () => {
  const r = cropRect(1920, 1080, 0.3, 0.7);
  assert.ok(Number.isInteger(r.ox));
  assert.ok(Number.isInteger(r.oy));
  assert.ok(Number.isInteger(r.w));
  assert.ok(Number.isInteger(r.h));
  assert.equal(r.w, r.h);
});

// ── grabCrop ────────────────────────────────────────────────────────────────

test('grabCrop returns null for null video', () => {
  assert.equal(grabCrop(null, 0.5, 0.5), null);
});

test('grabCrop returns null for videoWidth 0', () => {
  assert.equal(grabCrop({ videoWidth: 0, videoHeight: 0 }, 0.5, 0.5), null);
});

// ── CropTransfer helpers ────────────────────────────────────────────────────

function makeRecorder() {
  const msgs = [];
  return {
    msgs,
    sendData(pid, m) { msgs.push({ pid, m }); return true; },
  };
}

function makeCT(overrides = {}) {
  const rec = overrides.rec || makeRecorder();
  const ct = new CropTransfer({
    sendData: rec.sendData,
    getOwnVideo: () => null,
  });
  return { ct, rec };
}

// ── request() sends crop-req and resolves null after timeout ────────────────

test('request() sends crop-req with valid id and resolves null on timeout', async () => {
  const { ct, rec } = makeCT();
  const p = ct.request('peer1', 0.5, 0.5, 30);
  assert.equal(rec.msgs.length, 1);
  const msg = rec.msgs[0].m;
  assert.equal(msg.t, 'crop-req');
  assert.match(msg.id, /^[a-z0-9]{6,16}$/);
  assert.equal(msg.x, 0.5);
  assert.equal(msg.y, 0.5);
  const result = await p;
  assert.equal(result, null);
});

test('request() resolves null immediately when sendData returns false', async () => {
  const ct = new CropTransfer({
    sendData: () => false,
    getOwnVideo: () => null,
  });
  const result = await ct.request('peer1', 0.5, 0.5, 30);
  assert.equal(result, null);
  assert.equal(ct.pending.size, 0);
});

// ── Owner side: handleData crop-req ─────────────────────────────────────────

test('owner replies crop-no when no video available', () => {
  const { ct, rec } = makeCT();
  ct.handleData('peer1', { t: 'crop-req', id: 'abcdef1234', x: 0.5, y: 0.5 });
  assert.equal(rec.msgs.length, 1);
  assert.equal(rec.msgs[0].m.t, 'crop-no');
  assert.equal(rec.msgs[0].m.id, 'abcdef1234');
});

test('owner ignores invalid id', () => {
  const { ct, rec } = makeCT();
  ct.handleData('peer1', { t: 'crop-req', id: 'INVALID!', x: 0.5, y: 0.5 });
  assert.equal(rec.msgs.length, 0);
});

test('owner ignores x out of range', () => {
  const { ct, rec } = makeCT();
  ct.handleData('peer1', { t: 'crop-req', id: 'abcdef1234', x: 1.5, y: 0.5 });
  assert.equal(rec.msgs.length, 0);
});

test('owner ignores non-number y', () => {
  const { ct, rec } = makeCT();
  ct.handleData('peer1', { t: 'crop-req', id: 'abcdef1234', x: 0.5, y: 'abc' });
  assert.equal(rec.msgs.length, 0);
});

test('owner rate-limits second request within gap', () => {
  const { ct, rec } = makeCT();
  ct.handleData('peer1', { t: 'crop-req', id: 'abcdef1234', x: 0.5, y: 0.5 });
  // First request already sent crop-no (no video). Now send another immediately.
  rec.msgs.length = 0;
  ct.handleData('peer1', { t: 'crop-req', id: 'abcdef1234', x: 0.5, y: 0.5 });
  assert.equal(rec.msgs.length, 1);
  assert.equal(rec.msgs[0].m.t, 'crop-no');
});

// ── Requester side: crop-no handling ────────────────────────────────────────

test('crop-no from correct pid resolves pending request with null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  // Simulate crop-no from the same pid
  ct.handleData('peer1', { t: 'crop-no', id });
  const result = await p;
  assert.equal(result, null);
});

test('crop-no from another pid is ignored and request times out', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 30);
  const id = rec.msgs[0].m.id;
  // Send crop-no from a DIFFERENT pid
  ct.handleData('other-peer', { t: 'crop-no', id });
  // Should still be pending, then timeout
  const result = await p;
  assert.equal(result, null);
});

// ── crop-res validation ─────────────────────────────────────────────────────

test('crop-res with n=0 resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 0, d: 'A' });
  assert.equal(await p, null);
});

test('crop-res with n=61 (> MAX_CHUNKS) resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 61, d: 'A' });
  assert.equal(await p, null);
});

test('crop-res with d containing * resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 1, d: 'abc*def' });
  assert.equal(await p, null);
});

test('crop-res with d longer than CHUNK_CHARS resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  const longD = 'A'.repeat(CROP_LIMITS.CHUNK_CHARS + 1);
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 1, d: longD });
  assert.equal(await p, null);
});

test('crop-res first chunk with ox+w > fw resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 1, d: 'A'.repeat(10), ox: 600, oy: 0, w: 100, h: 100, fw: 640, fh: 360 });
  assert.equal(await p, null);
});

test('crop-res first chunk with non-integer w resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 1, d: 'A'.repeat(10), ox: 0, oy: 0, w: 32.5, h: 32, fw: 640, fh: 360 });
  assert.equal(await p, null);
});

test('crop-res later chunk with different n resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  // First chunk sets n=2
  ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 2, d: 'A'.repeat(10), ox: 0, oy: 0, w: 32, h: 32, fw: 640, fh: 360 });
  // Second chunk with n=3 should fail
  ct.handleData('peer1', { t: 'crop-res', id, i: 1, n: 3, d: 'B'.repeat(10) });
  assert.equal(await p, null);
});

test('crop-res total size over MAX_TOTAL_CHARS resolves null', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 5000);
  const id = rec.msgs[0].m.id;
  // Send chunks of CHUNK_CHARS 'A's with n=60 until total exceeds MAX_TOTAL_CHARS
  const chunkSize = CROP_LIMITS.CHUNK_CHARS;
  let sentFirst = false;
  for (let i = 0; i < 60; i++) {
    const msg = { t: 'crop-res', id, i, n: 60, d: 'A'.repeat(chunkSize) };
    if (i === 0) {
      Object.assign(msg, { ox: 0, oy: 0, w: 32, h: 32, fw: 640, fh: 360 });
      sentFirst = true;
    }
    ct.handleData('peer1', msg);
    if (ct.pending.size === 0) break; // already resolved
  }
  assert.equal(await p, null);
});

test('crop-res from another pid is ignored', async () => {
  const rec = makeRecorder();
  const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
  const p = ct.request('peer1', 0.5, 0.5, 30);
  const id = rec.msgs[0].m.id;
  // Send crop-res from wrong pid — should be ignored
  ct.handleData('other-peer', { t: 'crop-res', id, i: 0, n: 1, d: 'A'.repeat(10), ox: 0, oy: 0, w: 32, h: 32, fw: 640, fh: 360 });
  // Should still be pending and timeout
  assert.equal(await p, null);
});

// ── handleData return values ────────────────────────────────────────────────

test('handleData returns true for crop-req', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', { t: 'crop-req', id: 'abcdef1234', x: 0.5, y: 0.5 }), true);
});

test('handleData returns true for crop-res', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', { t: 'crop-res', id: 'abcdef1234', i: 0, n: 1, d: 'A' }), true);
});

test('handleData returns true for crop-no', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', { t: 'crop-no', id: 'abcdef1234' }), true);
});

test('handleData returns false for unknown type', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', { t: 'other' }), false);
});

test('handleData returns false for null', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', null), false);
});

test('handleData returns false for a string', () => {
  const { ct } = makeCT();
  assert.equal(ct.handleData('p', 'hello'), false);
});

// ── Happy path with stubbed browser globals ─────────────────────────────────

test('happy path: out-of-order chunks assemble correctly', async () => {
  const origCreateImageBitmap = globalThis.createImageBitmap;
  const origOffscreenCanvas = globalThis.OffscreenCanvas;
  const origFetch = globalThis.fetch;

  try {
    globalThis.createImageBitmap = async () => ({ width: 32, height: 32 });
    globalThis.OffscreenCanvas = class {
      constructor(w, h) { this.w = w; this.h = h; }
      getContext() {
        return {
          drawImage() {},
          getImageData: (x, y, w, h) => ({
            width: w, height: h, data: new Uint8ClampedArray(w * h * 4),
          }),
        };
      }
    };
    globalThis.fetch = async () => ({ blob: async () => ({}) });

    const rec = makeRecorder();
    const ct = new CropTransfer({ sendData: rec.sendData, getOwnVideo: () => null });
    const p = ct.request('peer1', 0.5, 0.5, 5000);
    const id = rec.msgs[0].m.id;

    // Send chunks out of order: i=2, i=0 (with meta), i=1
    const chunkD = 'A'.repeat(32);
    ct.handleData('peer1', { t: 'crop-res', id, i: 2, n: 3, d: chunkD });
    ct.handleData('peer1', {
      t: 'crop-res', id, i: 0, n: 3, d: chunkD,
      ox: 10, oy: 20, w: 32, h: 32, fw: 640, fh: 360,
    });
    ct.handleData('peer1', { t: 'crop-res', id, i: 1, n: 3, d: chunkD });

    // Duplicate chunk index should be ignored
    ct.handleData('peer1', { t: 'crop-res', id, i: 0, n: 3, d: chunkD });

    const result = await p;
    assert.ok(result !== null);
    assert.equal(result.imageData.width, 32);
    assert.equal(result.ox, 10);
    assert.equal(result.oy, 20);
    assert.equal(result.fw, 640);
    assert.equal(result.fh, 360);
  } finally {
    globalThis.createImageBitmap = origCreateImageBitmap;
    globalThis.OffscreenCanvas = origOffscreenCanvas;
    globalThis.fetch = origFetch;
  }
});
