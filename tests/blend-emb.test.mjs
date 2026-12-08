import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const D = 768;
const SECTION_BYTES = D * 4;
const EXPECTED_SIZE = SECTION_BYTES * 2 + 2 * 4 + 1;
const ROOT = fileURLToPath(new URL('..', import.meta.url));

function unit(pos) { const v = new Float32Array(D); v[pos] = 1; return v; }
function makeFile({ art, full, hash, pitch }) {
  const buf = Buffer.alloc(EXPECTED_SIZE);
  for (let s = 0; s < 2; s++) {
    const src = s === 0 ? art : full;
    new Float32Array(buf.buffer, buf.byteOffset + s * SECTION_BYTES, D).set(src);
  }
  buf.writeUInt32LE(hash[0], SECTION_BYTES * 2);
  buf.writeUInt32LE(hash[1], SECTION_BYTES * 2 + 4);
  buf.writeInt8(pitch, SECTION_BYTES * 2 + 8);
  return buf;
}
function readFileParts(buf) {
  const art = new Float32Array(buf.buffer, buf.byteOffset, D).slice();
  const full = new Float32Array(buf.buffer, buf.byteOffset + SECTION_BYTES, D).slice();
  const hash = [buf.readUInt32LE(SECTION_BYTES * 2), buf.readUInt32LE(SECTION_BYTES * 2 + 4)];
  const pitch = buf.readInt8(SECTION_BYTES * 2 + 8);
  return { art, full, hash, pitch };
}
function norm(v) { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s); }
function cos(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d += a[i] * b[i]; return d; }
function run(args) { return spawnSync(process.execPath, ['scripts/blend-emb.mjs', ...args], { cwd: ROOT, encoding: 'utf8' }); }

test('blending two unit vectors with --wa 0.3 produces correct output', () => {
  // blend() does l2norm(a), l2norm(b), then wa*a+(1-wa)*b, then l2norm(dst)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b'), dO = path.join(dir, 'out');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const a = unit(0), b = unit(1);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: a, full: a, hash: [0, 0], pitch: 0 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), makeFile({ art: b, full: b, hash: [0, 0], pitch: 0 }));
    const r = run(['--a', dA, '--b', dB, '--out', dO, '--wa', '0.3']);
    assert.equal(r.status, 0);
    const outBuf = fs.readFileSync(path.join(dO, 'x.bin'));
    assert.equal(outBuf.length, EXPECTED_SIZE);
    const { art, full } = readFileParts(outBuf);
    assert.ok(Math.abs(norm(art) - 1) < 1e-5, 'art norm ~1');
    assert.ok(Math.abs(norm(full) - 1) < 1e-5, 'full norm ~1');
    const wa = 0.3;
    const expArt = new Float32Array(D); expArt[0] = wa; expArt[1] = 1 - wa;
    const nA = Math.sqrt(expArt[0]*expArt[0]+expArt[1]*expArt[1]);
    assert.ok(Math.abs(art[0] - expArt[0]/nA) < 1e-5);
    assert.ok(Math.abs(art[1] - expArt[1]/nA) < 1e-5);
    assert.ok(cos(art, b) > cos(art, a), 'cosine with b larger');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('--wa 1 reproduces input a and --wa 0 reproduces input b', () => {
  // dst[i] = wa*a[i]+(1-wa)*b[i]; wa=1 -> a, wa=0 -> b (after l2norm)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const a = unit(0), b = unit(1);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: a, full: a, hash: [0, 0], pitch: 0 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), makeFile({ art: b, full: b, hash: [0, 0], pitch: 0 }));
    const o1 = path.join(dir, 'o1'), o2 = path.join(dir, 'o2');
    run(['--a', dA, '--b', dB, '--out', o1, '--wa', '1']);
    run(['--a', dA, '--b', dB, '--out', o2, '--wa', '0']);
    const p1 = readFileParts(fs.readFileSync(path.join(o1, 'x.bin')));
    const p2 = readFileParts(fs.readFileSync(path.join(o2, 'x.bin')));
    for (let i = 0; i < D; i++) assert.ok(Math.abs(p1.art[i] - a[i]) < 1e-6);
    for (let i = 0; i < D; i++) assert.ok(Math.abs(p2.art[i] - b[i]) < 1e-6);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('hash words and pitch byte come from bufB', () => {
  // const out = Buffer.from(bufB) — only vector sections are overwritten
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: unit(0), full: unit(0), hash: [111, 222], pitch: 42 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), makeFile({ art: unit(1), full: unit(1), hash: [333, 444], pitch: -7 }));
    const o = path.join(dir, 'out');
    run(['--a', dA, '--b', dB, '--out', o, '--wa', '0.5']);
    const { hash, pitch } = readFileParts(fs.readFileSync(path.join(o, 'x.bin')));
    assert.deepEqual(hash, [333, 444]);
    assert.equal(pitch, -7);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('identical inputs give same vectors for --wa 0.5', () => {
  // wa*a+(1-wa)*b with a==b yields same direction after l2norm
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const v = unit(5);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: v, full: v, hash: [0, 0], pitch: 0 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), makeFile({ art: v, full: v, hash: [0, 0], pitch: 0 }));
    const o = path.join(dir, 'out');
    run(['--a', dA, '--b', dB, '--out', o, '--wa', '0.5']);
    const { art } = readFileParts(fs.readFileSync(path.join(o, 'x.bin')));
    for (let i = 0; i < D; i++) assert.ok(Math.abs(art[i] - v[i]) < 1e-6);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('file only in one directory is skipped and counted', () => {
  // const common = [...setA].filter(f => setB.has(f)); onlyOne counts non-common
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const v = unit(0);
    fs.writeFileSync(path.join(dA, 'only-a.bin'), makeFile({ art: v, full: v, hash: [0, 0], pitch: 0 }));
    fs.writeFileSync(path.join(dB, 'only-b.bin'), makeFile({ art: v, full: v, hash: [0, 0], pitch: 0 }));
    const o = path.join(dir, 'out');
    const r = run(['--a', dA, '--b', dB, '--out', o, '--wa', '0.5']);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes('Files written: 0'));
    assert.ok(r.stdout.includes('Files only in one cache: 2'));
    const files = fs.readdirSync(o).filter(f => f.endsWith('.bin'));
    assert.equal(files.length, 0);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('file with wrong size is counted as mismatch', () => {
  // if (bufA.length !== bufB.length || bufA.length !== EXPECTED_SIZE) return 'mismatch'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const v = unit(0);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: v, full: v, hash: [0, 0], pitch: 0 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), Buffer.alloc(EXPECTED_SIZE - 1));
    const o = path.join(dir, 'out');
    const r = run(['--a', dA, '--b', dB, '--out', o, '--wa', '0.5']);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes('Mismatches: 1'));
    assert.ok(r.stdout.includes('Files written: 0'));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('missing required option causes non-zero exit and usage message', () => {
  // if (!args.a || !args.b || !args.out || args.wa == null) throw new Error('Usage: ...')
  const r = run(['--a', '/tmp/a']);
  assert.notEqual(r.status, 0);
  assert.ok((r.stderr + r.stdout).includes('Usage'));
});

test('three files all written and output dir created if missing', () => {
  // await mkdir(dirOut, { recursive: true }) creates nested dirs
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    for (const n of ['x.bin', 'y.bin', 'z.bin']) {
      const v = unit(0);
      fs.writeFileSync(path.join(dA, n), makeFile({ art: v, full: v, hash: [1, 2], pitch: 3 }));
      fs.writeFileSync(path.join(dB, n), makeFile({ art: v, full: v, hash: [1, 2], pitch: 3 }));
    }
    const o = path.join(dir, 'deep', 'nested', 'out');
    const r = run(['--a', dA, '--b', dB, '--out', o, '--wa', '0.5']);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes('Files written: 3'));
    for (const n of ['x.bin', 'y.bin', 'z.bin']) {
      assert.ok(fs.existsSync(path.join(o, n)));
    }
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('running twice produces byte-identical output', () => {
  // blend is deterministic (no randomness)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-'));
  try {
    const dA = path.join(dir, 'a'), dB = path.join(dir, 'b');
    fs.mkdirSync(dA); fs.mkdirSync(dB);
    const a = unit(0), b = unit(1);
    fs.writeFileSync(path.join(dA, 'x.bin'), makeFile({ art: a, full: a, hash: [9, 8], pitch: 5 }));
    fs.writeFileSync(path.join(dB, 'x.bin'), makeFile({ art: b, full: b, hash: [7, 6], pitch: -3 }));
    const o1 = path.join(dir, 'o1'), o2 = path.join(dir, 'o2');
    run(['--a', dA, '--b', dB, '--out', o1, '--wa', '0.4']);
    run(['--a', dA, '--b', dB, '--out', o2, '--wa', '0.4']);
    const b1 = fs.readFileSync(path.join(o1, 'x.bin'));
    const b2 = fs.readFileSync(path.join(o2, 'x.bin'));
    assert.ok(b1.equals(b2), 'outputs are byte-identical');
  } finally { fs.rmSync(dir, { recursive: true }); }
});
