// scripts/blend-emb.mjs
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';

/** Number of floats per vector section (2 × model dim). */
const D = 768; // index dimension (cache files are 2 * 768 * 4 + 9 bytes)
/** Bytes for one Float32Array(D) section. */
const SECTION_BYTES = D * 4;
/** Expected total file size: art + full + hash(2×u32) + pitch(i8). */
const EXPECTED_SIZE = SECTION_BYTES * 2 + 2 * 4 + 1;
/** Concurrency batch size for parallel I/O. */
const BATCH = 64;

/** Parse CLI arguments into a config object. */
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--a') args.a = argv[++i];
    else if (argv[i] === '--b') args.b = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--wa') args.wa = parseFloat(argv[++i]);
  }
  return args;
}

/** L2-normalise a Float32Array in place and return it. */
function l2norm(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum);
  if (norm > 0) for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

/** Cosine similarity between two Float32Arrays. */
function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** Blend art and full sections of bufA and bufB with weight wa. */
function blend(bufA, bufB, wa) {
  const out = Buffer.from(bufB);
  for (let s = 0; s < 2; s++) {
    const off = s * SECTION_BYTES;
    const a = new Float32Array(bufA.buffer, bufA.byteOffset + off, D);
    const b = new Float32Array(bufB.buffer, bufB.byteOffset + off, D);
    l2norm(a);
    l2norm(b);
    const dst = new Float32Array(out.buffer, out.byteOffset + off, D);
    for (let i = 0; i < D; i++) dst[i] = wa * a[i] + (1 - wa) * b[i];
    l2norm(dst);
  }
  return out;
}

/** Process one batch of filenames, returning stats and first-file sanity data. */
async function processBatch(names, dirA, dirB, dirOut, wa) {
  let written = 0, mismatch = 0;
  let firstSanity = null;

  const results = await Promise.all(names.map(async (name) => {
    const [bufA, bufB] = await Promise.all([
      readFile(path.join(dirA, name)),
      readFile(path.join(dirB, name)),
    ]);
    if (bufA.length !== bufB.length || bufA.length !== EXPECTED_SIZE) return 'mismatch';

    const blended = blend(bufA, bufB, wa);
    await writeFile(path.join(dirOut, name), blended);

    if (!firstSanity) {
      const artA = new Float32Array(bufA.buffer, bufA.byteOffset, D);
      const artB = new Float32Array(bufB.buffer, bufB.byteOffset, D);
      const artBl = new Float32Array(blended.buffer, blended.byteOffset, D);
      firstSanity = { name, cosA: cosine(artBl, l2norm(Float32Array.from(artA))), cosB: cosine(artBl, l2norm(Float32Array.from(artB))) };
    }
    return 'written';
  }));

  for (const r of results) {
    if (r === 'written') written++;
    else mismatch++;
  }
  return { written, mismatch, firstSanity };
}

/** Main entry: blend two embedding caches file-by-file. */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.a || !args.b || !args.out || args.wa == null) {
    throw new Error('Usage: node scripts/blend-emb.mjs --a <dir> --b <dir> --out <dir> --wa <weight>');
  }

  const dirA = path.resolve(args.a);
  const dirB = path.resolve(args.b);
  const dirOut = path.resolve(args.out);
  await mkdir(dirOut, { recursive: true });

  const [filesA, filesB] = await Promise.all([readdir(dirA), readdir(dirB)]);
  const setA = new Set(filesA.filter(f => f.endsWith('.bin')));
  const setB = new Set(filesB.filter(f => f.endsWith('.bin')));

  const common = [...setA].filter(f => setB.has(f));
  const onlyOne = filesA.length + filesB.length - 2 * common.length;

  let totalWritten = 0, totalMismatch = 0, firstSanity = null;

  for (let i = 0; i < common.length; i += BATCH) {
    const batch = common.slice(i, i + BATCH);
    const stats = await processBatch(batch, dirA, dirB, dirOut, args.wa);
    totalWritten += stats.written;
    totalMismatch += stats.mismatch;
    if (!firstSanity && stats.firstSanity) firstSanity = stats.firstSanity;
  }

  console.log(`Files written: ${totalWritten}`);
  console.log(`Files only in one cache: ${onlyOne}`);
  console.log(`Mismatches: ${totalMismatch}`);
  if (firstSanity) {
    console.log(`Sanity (${firstSanity.name}): cos(blended, artA)=${firstSanity.cosA.toFixed(6)}, cos(blended, artB)=${firstSanity.cosB.toFixed(6)}`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
