/**
 * Telemetry module for WebRTC video game sessions.
 * Collects performance data and POSTs compact reports every 30 s.
 */

const FIRST_MS = 10000;
const REPORT_MS = 30000;
const STATS_TIMEOUT_MS = 3000;
const MAX_EVENTS = 50;
const MAX_ERRS = 3;
const MAX_API_SAMPLES = 200;
const MAX_BODY_CHARS = 15000;
const ERR_MSG_LEN = 200;

let timerId = null;
let gameId = null;
let getTokenFn = null;
let getMeshFn = null;
let running = false;
let lastReportTime = 0;
let lastReportObj = null;
let eventsBuffer = [];
let apiBuckets = {};
let longTaskCount = 0;
let longTaskMs = 0;
let errCount = 0;
let errLast = [];
let prevPeerCounters = new Map();
let listenersInstalled = false;

/**
 * Derive a short user agent string from navigator.
 * @returns {string} e.g. 'iPhone|Safari' or 'Windows|Chrome'
 */
function getShortUA() {
  try {
    const nav = navigator;
    if (nav.userAgentData && nav.userAgentData.platform) {
      let platform = nav.userAgentData.platform;
      let browser = 'Unknown';
      const brands = nav.userAgentData.brands || [];
      for (const b of brands) {
        const name = (b.brand || '').toLowerCase();
        if (name.includes('chrome') && !name.includes('chromium')) browser = 'Chrome';
        else if (name.includes('safari')) browser = 'Safari';
        else if (name.includes('firefox') || name.includes('mozilla')) browser = 'Firefox';
        else if (name.includes('edge')) browser = 'Edge';
      }
      return `${platform}|${browser}`;
    }
    const ua = nav.userAgent || '';
    let platform = 'Unknown';
    if (/iPhone/i.test(ua)) platform = 'iPhone';
    else if (/iPad/i.test(ua)) platform = 'iPad';
    else if (/Android/i.test(ua)) platform = 'Android';
    else if (/Windows/i.test(ua)) platform = 'Windows';
    else if (/Mac/i.test(ua)) platform = 'Mac';
    else if (/Linux/i.test(ua)) platform = 'Linux';

    let browser = 'Unknown';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/Chrome\//i.test(ua)) browser = 'Chrome';
    else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';

    return `${platform}|${browser}`;
  } catch {
    return 'Unknown|Unknown';
  }
}

/**
 * Compute percentile from a sorted array.
 * @param {number[]} arr - sorted array of numbers
 * @param {number} p - percentile (0-100)
 * @returns {number} the value at the given percentile
 */
function percentile(arr, p) {
  if (!arr.length) return 0;
  const idx = Math.min(Math.ceil((p / 100) * arr.length) - 1, arr.length - 1);
  return arr[Math.max(0, idx)];
}

/**
 * Build the API bucket summary from recorded samples.
 * @param {Object} buckets - map of bucket key to { n, err, samples }
 * @returns {Object} compact api report
 */
function buildApiReport(buckets) {
  const out = {};
  for (const key in buckets) {
    const b = buckets[key];
    if (!b.samples.length) continue;
    const sorted = [...b.samples].sort((a, c) => a - c);
    out[key] = {
      n: b.n,
      err: b.err,
      p50: Math.round(percentile(sorted, 50)),
      p95: Math.round(percentile(sorted, 95)),
      max: Math.round(sorted[sorted.length - 1]),
    };
  }
  return out;
}

/**
 * Get peer stats for a single RTCPeerConnection with timeout.
 * @param {RTCPeerConnection} pc - the peer connection
 * @param {string} pid - peer id
 * @returns {Promise<Object>} peer stats object
 */
async function getPeerStats(pc, pid) {
  const fallback = { cs: pc.connectionState };
  try {
    const stats = await Promise.race([
      pc.getStats(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), STATS_TIMEOUT_MS)),
    ]);

    // Find selected candidate pair
    let path = null;
    let selPair = null; // rtt + available bitrate live on the selected candidate pair
    let transportReport = null;
    for (const report of stats.values()) {
      if (report.type === 'transport') {
        transportReport = report;
        break;
      }
    }
    if (transportReport && transportReport.selectedCandidatePairId) {
      const pair = stats.get(transportReport.selectedCandidatePairId);
      if (pair) {
        selPair = pair;
        const localCand = stats.get(pair.localCandidateId);
        const remoteCand = stats.get(pair.remoteCandidateId);
        path = {
          l: localCand ? localCand.candidateType : null,
          r: remoteCand ? remoteCand.candidateType : null,
          proto: (localCand && localCand.protocol) || null,
        };
      }
    } else {
      // Fallback: find candidate-pair with nominated && state === 'succeeded'
      for (const report of stats.values()) {
        if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') {
          selPair = report;
          const localCand = stats.get(report.localCandidateId);
          const remoteCand = stats.get(report.remoteCandidateId);
          path = {
            l: localCand ? localCand.candidateType : null,
            r: remoteCand ? remoteCand.candidateType : null,
            proto: (localCand && localCand.protocol) || null,
          };
          break;
        }
      }
    }

    // Find inbound-rtp video
    let inVideo = null;
    for (const report of stats.values()) {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        inVideo = report;
        break;
      }
    }

    // Find outbound-rtp video (sum if several)
    let outFps = 0, outW = 0, outH = 0, outBytesSent = 0, outQlr = null;
    for (const report of stats.values()) {
      if (report.type === 'outbound-rtp' && report.kind === 'video') {
        outFps += report.framesPerSecond || 0;
        outW = report.frameWidth || 0;
        outH = report.frameHeight || 0;
        outBytesSent += report.bytesSent || 0;
        if (report.qualityLimitationReason) outQlr = report.qualityLimitationReason;
      }
    }

    // Previous counters
    const hadPrev = prevPeerCounters.has(pid);
    const prev = prevPeerCounters.get(pid) || {};
    const now = Date.now();
    const dtSec = Math.max((now - (prev.ts || now)) / 1000, 0.001);
    // First sample for a peer: counters are cumulative since connect, so report 0 deltas.
    const d = (cur, old) => (hadPrev ? (cur || 0) - (old || 0) : 0);

    const inKbps = inVideo ? Math.round(d(inVideo.bytesReceived, prev.inBytes) * 8 / dtSec / 1000) : 0;
    const inLost = inVideo ? d(inVideo.packetsLost, prev.inLost) : 0;
    const inDrop = inVideo ? d(inVideo.framesDropped, prev.inDrop) : 0;
    const inFrz = inVideo ? d(inVideo.freezeCount, prev.inFrz) : 0;
    const inFrzMs = inVideo ? Math.round(d(inVideo.totalFreezesDuration, prev.inFrzDur) * 1000) : 0;

    const outKbps = Math.round(d(outBytesSent, prev.outBytes) * 8 / dtSec / 1000);

    // Store new counters
    prevPeerCounters.set(pid, {
      ts: now,
      inBytes: inVideo ? inVideo.bytesReceived || 0 : 0,
      inLost: inVideo ? inVideo.packetsLost || 0 : 0,
      inDrop: inVideo ? inVideo.framesDropped || 0 : 0,
      inFrz: inVideo ? inVideo.freezeCount || 0 : 0,
      inFrzDur: inVideo ? inVideo.totalFreezesDuration || 0 : 0,
      outBytes: outBytesSent,
    });

    return {
      cs: pc.connectionState,
      ice: pc.iceConnectionState,
      path: path,
      rtt: selPair && selPair.currentRoundTripTime != null ? Math.round(selPair.currentRoundTripTime * 1000) : null,
      outKbps: selPair && selPair.availableOutgoingBitrate != null ? Math.round(selPair.availableOutgoingBitrate / 1000) : null,
      in: inVideo ? {
        fps: Math.round(inVideo.framesPerSecond || 0),
        w: inVideo.frameWidth || 0,
        h: inVideo.frameHeight || 0,
        kbps: inKbps,
        lost: inLost,
        jit: Math.round((inVideo.jitter || 0) * 1000),
        drop: inDrop,
        frz: inFrz,
        frzMs: inFrzMs,
      } : null,
      out: {
        fps: Math.round(outFps),
        w: outW,
        h: outH,
        kbps: outKbps,
        qlr: outQlr,
      },
    };
  } catch {
    return fallback;
  }
}

/**
 * Build the full report object.
 * @returns {Promise<Object>} the report
 */
async function buildReport() {
  const now = Date.now();
  const dt = lastReportTime ? now - lastReportTime : 0;

  // Network info
  let net = null;
  try {
    const conn = navigator.connection;
    if (conn) {
      net = { type: conn.effectiveType || null, down: conn.downlink || null, rtt: conn.rtt || null };
    }
  } catch {}

  // Memory
  let mem = null;
  try {
    if (performance.memory) {
      mem = Math.round(performance.memory.usedJSHeapSize / 1024 / 1024);
    }
  } catch {}

  // Peers
  const peers = {};
  let mesh = null;
  try {
    if (getMeshFn) mesh = getMeshFn();
  } catch {}

  if (mesh && mesh.peers instanceof Map) {
    const currentPids = new Set();
    for (const [pid, peer] of mesh.peers) {
      currentPids.add(pid);
      try {
        peers[pid] = await getPeerStats(peer.pc, pid);
      } catch {
        peers[pid] = { cs: 'unknown' };
      }
    }
    // Drop stale entries
    for (const key of prevPeerCounters.keys()) {
      if (!currentPids.has(key)) prevPeerCounters.delete(key);
    }
  }

  const report = {
    v: 1,
    t: now,
    dt: Math.round(dt),
    vis: document.visibilityState || 'unknown',
    ua: getShortUA(),
    cores: navigator.hardwareConcurrency || null,
    mem: mem,
    net: net,
    lt: { n: longTaskCount, ms: Math.round(longTaskMs) },
    api: buildApiReport(apiBuckets),
    peers: peers,
    ev: eventsBuffer.slice(),
    errs: { n: errCount, last: errLast.slice() },
  };

  // Reset counters
  apiBuckets = {};
  longTaskCount = 0;
  longTaskMs = 0;
  eventsBuffer = [];
  errCount = 0;
  errLast = [];
  lastReportTime = now;

  return report;
}

/**
 * Send the report to the server.
 * @param {Object} report - the report object
 * @param {boolean} keepalive - whether to use keepalive
 */
function sendReport(report, keepalive) {
  try {
    let token = null;
    if (getTokenFn) token = getTokenFn();
    if (!token) return;

    let body = JSON.stringify(report);

    // Trim if too large
    if (body.length > MAX_BODY_CHARS) {
      report.ev = [];
      body = JSON.stringify(report);
    }
    if (body.length > MAX_BODY_CHARS) {
      for (const key in report.api) {
        delete report.api[key].p50;
        delete report.api[key].p95;
        delete report.api[key].max;
      }
      body = JSON.stringify(report);
    }

    fetch('/api/games/' + gameId + '/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: body,
      keepalive: keepalive || false,
    }).catch(() => {});

    lastReportObj = report;
  } catch {}
}

/**
 * Perform a telemetry report cycle.
 */
async function doReport() {
  if (!running) return;
  try {
    const report = await buildReport();
    sendReport(report, false);
  } catch {}
}

/**
 * Install global listeners (once).
 */
function installListeners() {
  if (listenersInstalled) return;
  listenersInstalled = true;

  window.addEventListener('error', (e) => {
    if (!running) return;
    try {
      errCount++;
      const msg = (e.message || 'unknown').slice(0, ERR_MSG_LEN);
      errLast.push(msg);
      if (errLast.length > MAX_ERRS) errLast.shift();
    } catch {}
  });

  window.addEventListener('unhandledrejection', (e) => {
    if (!running) return;
    try {
      errCount++;
      let msg = 'unknown';
      if (e.reason) {
        msg = typeof e.reason === 'string' ? e.reason : (e.reason.message || String(e.reason));
      }
      errLast.push(msg.slice(0, ERR_MSG_LEN));
      if (errLast.length > MAX_ERRS) errLast.shift();
    } catch {}
  });

  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const po = new PerformanceObserver((list) => {
        if (!running) return;
        try {
          for (const entry of list.getEntries()) {
            longTaskCount++;
            longTaskMs += entry.duration;
          }
        } catch {}
      });
      po.observe({ entryTypes: ['longtask'] });
    }
  } catch {}

  window.addEventListener('pagehide', () => {
    if (!running) return;
    try {
      const report = buildReport();
      // buildReport is async, but for pagehide we need sync-ish. Use a simplified approach.
      // Actually buildReport is async due to getStats. For pagehide, send what we can synchronously.
      // We'll do a quick fire-and-forget.
      report.then((r) => {
        sendReport(r, true);
      }).catch(() => {});
    } catch {}
  });
}

/**
 * Start telemetry collection.
 * @param {Object} opts - configuration
 * @param {string} opts.gameId - the game id
 * @param {Function} opts.getToken - returns Bearer token string or null
 * @param {Function} opts.getMesh - returns mesh object with peers Map or null
 */
function startTelemetry({ gameId: gid, getToken, getMesh }) {
  // Stop previous if running
  stopTelemetry();

  gameId = gid;
  getTokenFn = getToken;
  getMeshFn = getMesh;
  running = true;
  lastReportTime = Date.now();
  eventsBuffer = [];
  apiBuckets = {};
  longTaskCount = 0;
  longTaskMs = 0;
  errCount = 0;
  errLast = [];
  prevPeerCounters = new Map();

  installListeners();

  // First report after FIRST_MS, then every REPORT_MS
  timerId = setTimeout(() => {
    doReport();
    timerId = setInterval(doReport, REPORT_MS);
  }, FIRST_MS);
}

/**
 * Stop telemetry collection. Listeners remain but become no-ops.
 */
function stopTelemetry() {
  running = false;
  if (timerId !== null) {
    clearTimeout(timerId);
    clearInterval(timerId);
    timerId = null;
  }
}

/**
 * Record an API call for telemetry.
 * @param {string} method - HTTP method
 * @param {string} path - request path
 * @param {number} ms - latency in milliseconds
 * @param {number} status - HTTP status code (0 for network error)
 */
function noteApi(method, path, ms, status) {
  if (!running) return;
  try {
    if (path.endsWith('/telemetry')) return;

    const segments = path.split('/').filter(Boolean);
    const lastSeg = segments.length ? segments[segments.length - 1] : 'root';
    const bucketKey = `${method} ${lastSeg}`;

    if (!apiBuckets[bucketKey]) {
      apiBuckets[bucketKey] = { n: 0, err: 0, samples: [] };
    }
    const b = apiBuckets[bucketKey];
    b.n++;
    if (status === 0 || status >= 400) b.err++;
    if (b.samples.length < MAX_API_SAMPLES) {
      b.samples.push(ms);
    }
  } catch {}
}

/**
 * Record a custom event for telemetry.
 * @param {string} name - event name
 * @param {Object} data - additional data to spread into the event
 */
function noteEvent(name, data) {
  if (!running) return;
  try {
    const evt = { t: Date.now(), name };
    if (data && typeof data === 'object') {
      for (const k in data) evt[k] = data[k];
    }
    eventsBuffer.push(evt);
    if (eventsBuffer.length > MAX_EVENTS) eventsBuffer.shift();
  } catch {}
}

/**
 * Get the last sent report object.
 * @returns {Object|null} the last report or null
 */
function lastReport() {
  return lastReportObj;
}

// Expose for debugging
try {
  window.__ptTel = { lastReport };
} catch {}

export { startTelemetry, stopTelemetry, noteApi, noteEvent, lastReport };
