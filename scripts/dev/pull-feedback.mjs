/**
 * scripts/dev/pull-feedback.mjs
 *
 * Downloads card-recognition feedback reports from Upstash Redis into local test-case folders.
 *
 * Usage (from repo root, Node 22):
 *   node scripts/dev/pull-feedback.mjs [options]
 *
 * Options:
 *   --out DIR        Output directory (default: test-cases/feedback)
 *   --verdict V      Filter by verdict: up | down | all (default: all)
 *   --env FILE       Path to a dotenv-style file to load credentials from
 *
 * Credentials are read from process.env:
 *   KV_REST_API_URL or UPSTASH_REDIS_REST_URL
 *   KV_REST_API_TOKEN or UPSTASH_REDIS_REST_TOKEN
 */

import { Redis } from '@upstash/redis';
import fs from 'node:fs';
import path from 'node:path';

// --- Parse CLI args ---
function parseArgs(argv) {
  const args = { out: 'test-cases/feedback', verdict: 'all', env: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && i + 1 < argv.length) {
      args.out = argv[++i];
    } else if (argv[i] === '--verdict' && i + 1 < argv.length) {
      args.verdict = argv[++i];
    } else if (argv[i] === '--env' && i + 1 < argv.length) {
      args.env = argv[++i];
    }
  }
  return args;
}

// --- Load dotenv-style file into process.env without overwriting existing values ---
function loadEnvFile(file) {
  const content = fs.readFileSync(file, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

// --- Main ---
async function main() {
  const args = parseArgs(process.argv.slice(2));

  // Load env file if specified
  if (args.env) {
    loadEnvFile(args.env);
  }

  // Resolve credentials
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    console.error('Error: Missing Redis credentials. Set KV_REST_API_URL (or UPSTASH_REDIS_REST_URL) and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_TOKEN), or provide them via --env FILE.');
    process.exit(1);
  }

  const redis = new Redis({ url, token, automaticDeserialization: false });

  // Get list of feedback rids
  const rids = await redis.lrange('pit:fb:list', 0, -1);

  let newCount = 0;
  let existingCount = 0;
  let expiredCount = 0;

  const seen = new Set();

  for (const rid of rids) {
    // Skip duplicates
    if (seen.has(rid)) continue;
    seen.add(rid);

    // Fetch meta
    const metaRaw = await redis.get('pit:fb:meta:' + rid);
    if (metaRaw === null || metaRaw === undefined) {
      expiredCount++;
      continue;
    }

    let meta;
    try {
      meta = JSON.parse(metaRaw);
    } catch {
      expiredCount++;
      continue;
    }

    // Skip reports written by the automated tests unless asked for
    if (meta.test && !process.argv.includes('--include-tests')) continue;

    // Verdict filter
    if (args.verdict !== 'all' && meta.verdict !== args.verdict) {
      continue;
    }

    const dirName = `${new Date(meta.at).toISOString().slice(0, 10)}_${meta.verdict}_${rid}`;
    const dir = path.join(args.out, dirName);
    const metaPath = path.join(dir, 'meta.json');

    // Skip if already exists
    if (fs.existsSync(metaPath)) {
      existingCount++;
      continue;
    }

    // Create directory and write meta
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');

    // Download images
    const images = [];
    for (const who of ['viewer', 'owner']) {
      const b64 = await redis.get(`pit:fb:img:${rid}:${who}`);
      if (b64 !== null && b64 !== undefined) {
        fs.writeFileSync(path.join(dir, `${who}.jpg`), Buffer.from(b64, 'base64'));
        images.push(who);
      }
    }

    newCount++;

    // Print line for new case
    const predName = meta.predName || '';
    console.log(`${dir}  ${meta.verdict}  predicted "${predName}"  images: ${images.join(',')}`);
  }

  console.log(`new ${newCount}, existing ${existingCount}, expired ${expiredCount}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
