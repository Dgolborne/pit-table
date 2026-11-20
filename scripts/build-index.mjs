// scripts/build-index.mjs
import * as T from '@huggingface/transformers';
import sharp from 'sharp';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModel, featurize, canonFromRGBA, MODEL_ID, MODEL_DTYPE, DIM } from '../public/js/featurize.js';
import { quantize } from '../public/js/embed-core.js';
import { jitterCanon, lowresCanon } from './lib/canon-jitter.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// --- CLI parsing ---
function parseArgs(argv) {
  const args = { limit: null, seed: 1, concurrency: 3, out: 'public/index', assembleOnly: false, aug: 0, augWeight: 0.5, augMode: 'jitter', embCache: null, onlyList: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit') args.limit = parseInt(argv[++i], 10);
    else if (a === '--seed') args.seed = parseInt(argv[++i], 10);
    else if (a === '--concurrency') args.concurrency = parseInt(argv[++i], 10);
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--assemble-only') args.assembleOnly = true;
    else if (a === '--aug') args.aug = parseInt(argv[++i], 10);
    else if (a === '--aug-weight') args.augWeight = parseFloat(argv[++i]);
    else if (a === '--aug-mode') args.augMode = argv[++i];
    else if (a === '--emb-cache') args.embCache = argv[++i];
    else if (a === '--only-list') args.onlyList = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

// --- Paths ---
const DATA_PATH = path.join(ROOT, 'public/data/printings.json');
const CACHE_IMG = path.join(ROOT, 'cache/img');
let CACHE_EMB;
if (args.embCache) {
  CACHE_EMB = path.resolve(ROOT, args.embCache);
} else if (args.aug > 0) {
  CACHE_EMB = path.join(ROOT, `cache/emb-aug${args.aug}${args.augMode === 'lowres' ? '-lowres' : ''}`);
} else {
  CACHE_EMB = path.join(ROOT, 'cache/emb');
}
const OUT_DIR = path.resolve(ROOT, args.out);

await mkdir(CACHE_IMG, { recursive: true });
await mkdir(CACHE_EMB, { recursive: true });
await mkdir(OUT_DIR, { recursive: true });

// --- Step 1: Read and select entries ---
const raw = await readFile(DATA_PATH, 'utf8');
const printings = JSON.parse(raw); // array of [image, cardIndex]

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function l2norm(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm === 0) return new Float32Array(vec);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

let sel;
if (args.limit != null && args.limit > 0) {
  const rng = mulberry32(args.seed);
  // Fisher-Yates shuffle indices
  const indices = printings.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const chosen = indices.slice(0, args.limit);
  // Sort by original order
  chosen.sort((a, b) => a - b);
  sel = chosen.map(i => ({ image: printings[i][0], cardIndex: printings[i][1], i }));
} else {
  sel = printings.map(([image, cardIndex], i) => ({ image, cardIndex, i }));
}

if (args.onlyList) {
  const listPath = path.resolve(ROOT, args.onlyList);
  const onlyArr = JSON.parse(await readFile(listPath, 'utf8'));
  const onlySet = new Set(onlyArr);
  sel = sel.filter(e => onlySet.has(e.image));
}

console.log(`Selected ${sel.length} entries`);

// --- Step 2: Download phase ---
const missingImages = new Set();

async function downloadOne(image) {
  const dest = path.join(CACHE_IMG, `${image}.webp`);
  try {
    await stat(dest);
    return; // already cached
  } catch {
    // not present
  }

  const url = `https://content.fabrary.net/cards/${image}.webp`;
  const maxRetries = 3;
  const backoffs = [1000, 3000, 9000];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'pit-table-indexer/0.1 (personal non-commercial project)' },
      });

      if (res.status === 404) {
        console.warn(`404 not found: ${image}`);
        missingImages.add(image);
        return;
      }

      if (res.status >= 500 || res.status === 429) {
        throw new Error(`HTTP ${res.status}`);
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const buf = Buffer.from(await res.arrayBuffer());
      const tmp = dest + '.tmp';
      await writeFile(tmp, buf);
      await rename(tmp, dest);
      return;
    } catch (err) {
      if (attempt < maxRetries) {
        const delay = backoffs[attempt];
        console.warn(`Download attempt ${attempt + 1} failed for ${image}: ${err.message}. Retrying in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
      } else {
        console.error(`Failed to download ${image} after ${maxRetries + 1} attempts: ${err.message}`);
        missingImages.add(image);
      }
    }
  }
}

async function downloadPool(items, concurrency) {
  const queue = [...items];
  let done = 0;

  async function worker() {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      await downloadOne(item.image);
      done++;
      if (done % 200 === 0) {
        console.log(`Downloaded ${done}/${items.length}`);
      }
      // sleep 150ms between requests per worker
      await new Promise(r => setTimeout(r, 150));
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);
}

if (!args.assembleOnly) {
  console.log('Starting download phase...');
  await downloadPool(sel, args.concurrency);
  console.log(`Download phase complete. Missing: ${missingImages.size}`);
} else {
  console.log('Skipping download phase (--assemble-only)');
}

// --- Step 3: Embed phase ---
if (!args.assembleOnly) {
  console.log('Loading model...');
  const model = await loadModel(T);
  console.log('Model loaded. Starting embed phase...');

  const t0 = Date.now();
  let embedded = 0;
  let skipped = 0;

  for (let idx = 0; idx < sel.length; idx++) {
    const { image } = sel[idx];

    if (missingImages.has(image)) {
      skipped++;
      continue;
    }

    const imgPath = path.join(CACHE_IMG, `${image}.webp`);
    const embPath = path.join(CACHE_EMB, `${image}.bin`);

    // Check if already embedded
    try {
      await stat(embPath);
      skipped++;
      continue;
    } catch {
      // not present, proceed
    }

    try {
      const { data, info } = await sharp(imgPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const canon = canonFromRGBA(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height);
      const f = await featurize(canon, model);

      let artVec;
      let fullVec;

      if (args.aug > 0) {
        const rng = mulberry32(hashStr(image) ^ args.seed);
        const augArtSum = new Float32Array(f.art.length);
        const augFullSum = new Float32Array(f.full.length);
        for (let k = 0; k < args.aug; k++) {
          const fa = await featurize((args.augMode === 'lowres' ? lowresCanon : jitterCanon)(canon, rng), model);
          for (let j = 0; j < f.art.length; j++) augArtSum[j] += fa.art[j];
          for (let j = 0; j < f.full.length; j++) augFullSum[j] += fa.full[j];
        }
        const W = args.augWeight;
        const artMean = new Float32Array(f.art.length);
        const fullMean = new Float32Array(f.full.length);
        for (let j = 0; j < f.art.length; j++) artMean[j] = augArtSum[j] / args.aug;
        for (let j = 0; j < f.full.length; j++) fullMean[j] = augFullSum[j] / args.aug;

        const cleanArtNormed = l2norm(f.art);
        const augArtNormed = l2norm(artMean);
        artVec = new Float32Array(f.art.length);
        for (let j = 0; j < f.art.length; j++) artVec[j] = W * cleanArtNormed[j] + (1 - W) * augArtNormed[j];
        artVec = l2norm(artVec);

        const cleanFullNormed = l2norm(f.full);
        const augFullNormed = l2norm(fullMean);
        fullVec = new Float32Array(f.full.length);
        for (let j = 0; j < f.full.length; j++) fullVec[j] = W * cleanFullNormed[j] + (1 - W) * augFullNormed[j];
        fullVec = l2norm(fullVec);
      } else {
        artVec = f.art;
        fullVec = f.full;
      }

      // Build binary: Float32Array(2*DIM) art, Float32Array(2*DIM) full, Uint32Array(2) hash, Int8Array(1) pitch
      const D = 2 * DIM;
      const artArr = new Float32Array(D);
      const fullArr = new Float32Array(D);


      const artLen = artVec.length;
      for (let k = 0; k < Math.min(artLen, D); k++) artArr[k] = artVec[k];

      const fullLen = fullVec.length;
      for (let k = 0; k < Math.min(fullLen, D); k++) fullArr[k] = fullVec[k];

      const hashArr = new Uint32Array(2);
      if (f.hash && f.hash.length >= 2) {
        hashArr[0] = f.hash[0];
        hashArr[1] = f.hash[1];
      } else if (f.hash instanceof Uint32Array) {
        // If it's a single value or different structure, handle accordingly
        for (let k = 0; k < Math.min(f.hash.length, 2); k++) hashArr[k] = f.hash[k];
      }

      const pitchVal = f.pitch && f.pitch.pitch != null ? f.pitch.pitch : 0;
      const pitchArr = new Int8Array(1);
      pitchArr[0] = pitchVal;

      // Concatenate into a single buffer
      const totalBytes = artArr.byteLength + fullArr.byteLength + hashArr.byteLength + pitchArr.byteLength;
      const buf = Buffer.alloc(totalBytes);
      let offset = 0;
      buf.set(Buffer.from(artArr.buffer, artArr.byteOffset, artArr.byteLength), offset);
      offset += artArr.byteLength;
      buf.set(Buffer.from(fullArr.buffer, fullArr.byteOffset, fullArr.byteLength), offset);
      offset += fullArr.byteLength;
      buf.set(Buffer.from(hashArr.buffer, hashArr.byteOffset, hashArr.byteLength), offset);
      offset += hashArr.byteLength;
      buf.set(Buffer.from(pitchArr.buffer, pitchArr.byteOffset, pitchArr.byteLength), offset);

      const tmp = embPath + '.tmp';
      await writeFile(tmp, buf);
      await rename(tmp, embPath);

      embedded++;
      if (embedded % 100 === 0) {
        const elapsed = (Date.now() - t0) / 1000;
        const rate = embedded / elapsed;
        const remaining = sel.length - idx - 1;
        const eta = remaining / rate;
        console.log(`Embedded ${embedded}/${sel.length} (${rate.toFixed(1)} items/s, ETA ${eta.toFixed(0)}s)`);
      }
    } catch (err) {
      console.error(`Error embedding ${image}: ${err.message}`);
    }
  }

  console.log(`Embed phase complete. Embedded: ${embedded}, Skipped: ${skipped}`);
} else {
  console.log('Skipping embed phase (--assemble-only)');
}

// --- Step 4: Assemble phase ---
console.log('Assembling index...');

const D = 2 * DIM;
const validEntries = [];

for (const entry of sel) {
  const embPath = path.join(CACHE_EMB, `${entry.image}.bin`);
  try {
    await stat(embPath);
    validEntries.push(entry);
  } catch {
    // no emb file
  }
}

const N = validEntries.length;
console.log(`Assembling index for ${N} entries`);

// Read all embeddings and build arrays
const artI8 = new Int8Array(N * D);
const artScale = new Float32Array(N);
const fullI8 = new Int8Array(N * D);
const fullScale = new Float32Array(N);
const hashU32 = new Uint32Array(N * 2);
const pitchI8 = new Int8Array(N);

for (let i = 0; i < N; i++) {
  const entry = validEntries[i];
  const embPath = path.join(CACHE_EMB, `${entry.image}.bin`);
  const raw = await readFile(embPath);
  const buf = Buffer.from(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); // 4-byte aligned copy

  // Parse binary: art (D*4), full (D*4), hash (2*4), pitch (1)
  let offset = 0;
  const artF32 = new Float32Array(buf.buffer, buf.byteOffset + offset, D);
  offset += D * 4;
  const fullF32 = new Float32Array(buf.buffer, buf.byteOffset + offset, D);
  offset += D * 4;
  const hashU32Row = new Uint32Array(buf.buffer, buf.byteOffset + offset, 2);
  offset += 2 * 4;
  const pitchI8Row = new Int8Array(buf.buffer, buf.byteOffset + offset, 1);

  // Quantize art
  const { q: artQ, scale: artS } = quantize(artF32);
  for (let k = 0; k < D; k++) artI8[i * D + k] = artQ[k];
  artScale[i] = artS;

  // Quantize full
  const { q: fullQ, scale: fullS } = quantize(fullF32);
  for (let k = 0; k < D; k++) fullI8[i * D + k] = fullQ[k];
  fullScale[i] = fullS;

  hashU32[i * 2] = hashU32Row[0];
  hashU32[i * 2 + 1] = hashU32Row[1];
  pitchI8[i] = pitchI8Row[0];
}

// Write output files
const writeBinary = async (name, typedArray) => {
  const p = path.join(OUT_DIR, name);
  const buf = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  await writeFile(p, buf);
  console.log(`Wrote ${name}: ${buf.length} bytes`);
};

await writeBinary('art.i8', artI8);
await writeBinary('art.scale.f32', artScale);
await writeBinary('full.i8', fullI8);
await writeBinary('full.scale.f32', fullScale);
await writeBinary('hash.u32', hashU32);
await writeBinary('pitch.i8', pitchI8);

const meta = {
  version: 1,
  model: MODEL_ID,
  dtype: MODEL_DTYPE,
  dim: D,
  n: N,
  created: new Date().toISOString(),
  entries: validEntries.map(e => [e.image, e.cardIndex]),
  aug: args.aug,
  augWeight: args.aug > 0 ? args.augWeight : undefined,
  augMode: args.aug > 0 ? args.augMode : undefined,
};

const metaPath = path.join(OUT_DIR, 'meta.json');
await writeFile(metaPath, JSON.stringify(meta, null, 2));
console.log(`Wrote meta.json`);

console.log('Build complete.');
process.exit(0);
