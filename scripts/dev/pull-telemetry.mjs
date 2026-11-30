/**
 * scripts/dev/pull-telemetry.mjs
 *
 * Pulls telemetry reports from Upstash Redis and prints a summary.
 *
 * Usage (from repo root, Node 22):
 *   node scripts/dev/pull-telemetry.mjs <gameId> [--env FILE] [--json] [--since MIN]
 */

import fs from 'node:fs';

// --- Thresholds ---
const RTT_P95_MS = 300;
const FPS_MEDIAN_MIN = 10;
const FREEZE_MS_TOTAL = 5000;
const QLR_RATIO_MAX = 0.2;
const API_P95_MS = 1500;
const API_ERRORS_MAX = 5;
const PEER_NOT_CONNECTED_RATIO = 0.1;

// --- Parse CLI args ---
function parseArgs(argv) {
  const args = { gameId: null, env: null, json: false, since: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--env' && i + 1 < argv.length) {
      args.env = argv[++i];
    } else if (argv[i] === '--json') {
      args.json = true;
    } else if (argv[i] === '--since' && i + 1 < argv.length) {
      args.since = Number(argv[++i]);
    } else if (!args.gameId && !argv[i].startsWith('--')) {
      args.gameId = argv[i];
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
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

// --- Fetch LRANGE from Upstash REST API ---
async function fetchLrange(url, token, key) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(['LRANGE', key, '0', '-1']),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.result || [];
}

// --- Parse raw items into report objects ---
function parseItems(raw, sinceMin) {
  const now = Date.now();
  const cutoff = sinceMin ? now - sinceMin * 60000 : 0;
  const out = [];
  for (const item of raw) {
    try {
      const obj = JSON.parse(item);
      if (obj.t >= cutoff) out.push(obj);
    } catch {}
  }
  return out;
}

// --- Median ignoring null/undefined/NaN ---
function median(arr) {
  const v = arr.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// --- Percentile ignoring null/undefined/NaN ---
function pct(arr, p) {
  const v = arr.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const idx = Math.ceil((p / 100) * v.length) - 1;
  return v[Math.max(0, idx)];
}

// --- Format time span ---
function formatSpan(reports) {
  if (reports.length === 0) return 'N/A';
  const times = reports.map((r) => r.t).sort((a, b) => a - b);
  const fmt = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${fmt(times[0])}–${fmt(times[times.length - 1])}`;
}

// --- Aggregate API stats per bucket across reports for a pid ---
function aggregateApi(reports) {
  const buckets = {};
  for (const r of reports) {
    if (!r.r || !r.r.api) continue;
    for (const [bucket, s] of Object.entries(r.r.api)) {
      if (!buckets[bucket]) buckets[bucket] = { calls: 0, errors: 0, p95s: [], maxes: [] };
      buckets[bucket].calls += s.n || 0;
      buckets[bucket].errors += s.err || 0;
      if (s.p95 != null) buckets[bucket].p95s.push(s.p95);
      if (s.max != null) buckets[bucket].maxes.push(s.max);
    }
  }
  return buckets;
}

// --- Aggregate link stats for a fromPid -> peerPid pair ---
function aggregateLink(samples) {
  const rtt = samples.map((s) => s.rtt).filter((x) => x != null);
  const fpsIn = samples.map((s) => (s.in && s.in.fps != null ? s.in.fps : null));
  const kbpsIn = samples.map((s) => (s.in && s.in.kbps != null ? s.in.kbps : null));
  const lost = samples.reduce((a, s) => a + ((s.in && s.in.lost) || 0), 0);
  const frz = samples.reduce((a, s) => a + ((s.in && s.in.frz) || 0), 0);
  const frzMs = samples.reduce((a, s) => a + ((s.in && s.in.frzMs) || 0), 0);
  const notConnected = samples.filter((s) => s.cs !== 'connected').length;
  const pathTypes = {};
  for (const s of samples) {
    if (s.path && (s.path.l || s.path.r)) {
      const k = `${s.path.l || '?'}/${s.path.r || '?'}/${s.path.proto || '?'}`; // e.g. host/srflx/udp, relay = TURN
      pathTypes[k] = (pathTypes[k] || 0) + 1;
    }
  }
  const qlrCounts = { none: 0, cpu: 0, bandwidth: 0, other: 0 };
  for (const s of samples) {
    if (s.out && s.out.qlr != null) {
      if (s.out.qlr === 'none') qlrCounts.none++;
      else if (s.out.qlr === 'cpu') qlrCounts.cpu++;
      else if (s.out.qlr === 'bandwidth') qlrCounts.bandwidth++;
      else qlrCounts.other++;
    }
  }
  return {
    samples: samples.length,
    notConnectedPct: samples.length ? (notConnected / samples.length) * 100 : 0,
    pathTypes,
    rttMedian: median(rtt),
    rttP95: pct(rtt, 95),
    fpsInMedian: median(fpsIn),
    fpsInMin: fpsIn.filter((x) => x != null).length ? Math.min(...fpsIn.filter((x) => x != null)) : null,
    kbpsInMedian: median(kbpsIn),
    lost,
    frz,
    frzMs,
    qlrCounts,
  };
}

// --- Collect problems ---
function collectProblems(reporters, links) {
  const problems = [];
  for (const [key, agg] of Object.entries(links)) {
    if (agg.rttP95 != null && agg.rttP95 > RTT_P95_MS) {
      problems.push(`Link ${key}: rtt p95 ${Math.round(agg.rttP95)}ms > ${RTT_P95_MS}ms`);
    }
    if (agg.fpsInMedian != null && agg.fpsInMedian < FPS_MEDIAN_MIN) {
      problems.push(`Link ${key}: inbound fps median ${agg.fpsInMedian.toFixed(1)} < ${FPS_MEDIAN_MIN}`);
    }
    if (agg.frzMs > FREEZE_MS_TOTAL) {
      problems.push(`Link ${key}: freeze ms total ${agg.frzMs} > ${FREEZE_MS_TOTAL}`);
    }
    const qlrTotal = agg.qlrCounts.cpu + agg.qlrCounts.bandwidth;
    if (agg.samples > 0 && qlrTotal / agg.samples > QLR_RATIO_MAX) {
      problems.push(`Link ${key}: qlr cpu/bandwidth in ${(qlrTotal / agg.samples * 100).toFixed(0)}% of samples`);
    }
    if (agg.notConnectedPct > PEER_NOT_CONNECTED_RATIO * 100) {
      problems.push(`Link ${key}: peer not connected in ${agg.notConnectedPct.toFixed(0)}% of samples`);
    }
  }
  for (const [pid, info] of Object.entries(reporters)) {
    for (const [bucket, s] of Object.entries(info.api)) {
      const worstP95 = s.p95s.length ? Math.max(...s.p95s) : null;
      if (worstP95 != null && worstP95 > API_P95_MS) {
        problems.push(`Reporter ${pid}: API ${bucket} p95 ${Math.round(worstP95)}ms > ${API_P95_MS}ms`);
      }
      if (s.errors > API_ERRORS_MAX) {
        problems.push(`Reporter ${pid}: API ${bucket} errors ${s.errors} > ${API_ERRORS_MAX}`);
      }
    }
    if (info.errsN > 0) {
      problems.push(`Reporter ${pid}: ${info.errsN} error(s), last: ${info.lastErr || 'n/a'}`);
    }
  }
  return problems;
}

// --- Main ---
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.gameId) {
    console.error('Usage: node scripts/dev/pull-telemetry.mjs <gameId> [--env FILE] [--json] [--since MIN]');
    process.exit(1);
  }
  if (args.env) loadEnvFile(args.env);

  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    console.error('Error: Missing Redis credentials. Set KV_REST_API_URL (or UPSTASH_REDIS_REST_URL) and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_TOKEN), or provide them via --env FILE.');
    process.exit(1);
  }

  const key = `pit:g:${args.gameId}:tel`;
  let raw;
  try {
    raw = await fetchLrange(url, token, key);
  } catch (e) {
    console.error(`Error fetching telemetry: ${e.message}`);
    process.exit(1);
  }

  const reports = parseItems(raw, args.since);

  if (args.json) {
    console.log(JSON.stringify(reports, null, 2));
    return;
  }

  // Build per-reporter and per-link aggregates
  const reporters = {};
  const linkSamples = {};
  for (const r of reports) {
    const pid = r.pid || 'unknown';
    if (!reporters[pid]) {
      reporters[pid] = { pid, ua: '', cores: null, reports: 0, hidden: 0, maxMem: 0, ltN: 0, ltMs: 0, errsN: 0, lastErr: null, api: {} };
    }
    const info = reporters[pid];
    info.reports++;
    if (r.r) {
      if (r.r.ua) info.ua = r.r.ua;
      if (r.r.cores != null) info.cores = r.r.cores;
      if (r.r.vis && r.r.vis !== 'visible') info.hidden++;
      if (r.r.mem != null && r.r.mem > info.maxMem) info.maxMem = r.r.mem;
      if (r.r.lt) {
        info.ltN += r.r.lt.n || 0;
        info.ltMs += r.r.lt.ms || 0;
      }
      if (r.r.errs) {
        info.errsN += r.r.errs.n || 0;
        if (r.r.errs.last && r.r.errs.last.length > 0) info.lastErr = r.r.errs.last[r.r.errs.last.length - 1];
      }
    }
    // Aggregate API
    const apiAgg = aggregateApi([r]);
    for (const [bucket, s] of Object.entries(apiAgg)) {
      if (!info.api[bucket]) info.api[bucket] = { calls: 0, errors: 0, p95s: [], maxes: [] };
      info.api[bucket].calls += s.calls;
      info.api[bucket].errors += s.errors;
      info.api[bucket].p95s.push(...s.p95s);
      info.api[bucket].maxes.push(...s.maxes);
    }
    // Collect link samples
    if (r.r && r.r.peers) {
      for (const [peerPid, peer] of Object.entries(r.r.peers)) {
        const lk = `${pid} -> ${peerPid}`;
        if (!linkSamples[lk]) linkSamples[lk] = [];
        linkSamples[lk].push(peer);
      }
    }
  }

  // Print summary
  console.log(`Game: ${args.gameId}`);
  console.log(`Reports: ${reports.length}`);
  console.log(`Time span: ${formatSpan(reports)}`);
  console.log(`Distinct reporters: ${Object.keys(reporters).length}`);
  console.log('');

  for (const info of Object.values(reporters)) {
    const label = `${info.pid} (${info.ua || 'unknown'}, ${info.cores != null ? info.cores : '?'} cores)`;
    console.log(`Reporter: ${label}`);
    console.log(`  Reports: ${info.reports}, hidden: ${(info.hidden / Math.max(1, info.reports) * 100).toFixed(0)}%`);
    console.log(`  Max mem: ${info.maxMem} MB`);
    console.log(`  Long tasks: n=${info.ltN}, ms=${info.ltMs}`);
    console.log(`  Errors: ${info.errsN}${info.lastErr ? ` (last: ${info.lastErr})` : ''}`);
    if (Object.keys(info.api).length > 0) {
      console.log('  API:');
      for (const [bucket, s] of Object.entries(info.api)) {
        const worstP95 = s.p95s.length ? Math.max(...s.p95s) : null;
        const worstMax = s.maxes.length ? Math.max(...s.maxes) : null;
        console.log(`    ${bucket}: calls=${s.calls}, errors=${s.errors}, p95=${worstP95 != null ? Math.round(worstP95) : 'n/a'}ms, max=${worstMax != null ? Math.round(worstMax) : 'n/a'}ms`);
      }
    }
    console.log('');
  }

  const links = {};
  for (const [lk, samples] of Object.entries(linkSamples)) {
    links[lk] = aggregateLink(samples);
  }

  for (const [lk, agg] of Object.entries(links)) {
    console.log(`Link: ${lk}`);
    console.log(`  Samples: ${agg.samples}, not connected: ${agg.notConnectedPct.toFixed(0)}%`);
    const pathStr = Object.entries(agg.pathTypes).map(([k, v]) => `${k}:${v}`).join(', ') || 'n/a';
    console.log(`  Path types: ${pathStr}`);
    console.log(`  RTT: median=${agg.rttMedian != null ? Math.round(agg.rttMedian) : 'n/a'}ms, p95=${agg.rttP95 != null ? Math.round(agg.rttP95) : 'n/a'}ms`);
    console.log(`  Inbound fps: median=${agg.fpsInMedian != null ? agg.fpsInMedian.toFixed(1) : 'n/a'}, min=${agg.fpsInMin != null ? agg.fpsInMin.toFixed(1) : 'n/a'}`);
    console.log(`  Inbound kbps: median=${agg.kbpsInMedian != null ? Math.round(agg.kbpsInMedian) : 'n/a'}`);
    console.log(`  Lost: ${agg.lost}, freezes: ${agg.frz} (${agg.frzMs}ms)`);
    const q = agg.qlrCounts;
    console.log(`  QLR: none=${q.none}, cpu=${q.cpu}, bandwidth=${q.bandwidth}, other=${q.other}`);
    console.log('');
  }

  const problems = collectProblems(reporters, links);
  if (problems.length === 0) {
    console.log('No problems detected');
  } else {
    console.log('Problems:');
    for (const p of problems) console.log(`  - ${p}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
