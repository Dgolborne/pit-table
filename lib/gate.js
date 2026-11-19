// lib/gate.js
// Site-wide single-password gate compatible with Vercel Edge Middleware and Node 22.
// Uses only Web standard APIs (Request, Response, URL, TextEncoder, crypto.subtle, crypto.getRandomValues).

const GATE_COOKIE = 'pit_gate';
const COOKIE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const FAILURE_DELAY_MS = 600;

/**
 * Encode a Uint8Array as lowercase hex.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Constant-time comparison of two hex strings. Returns true if equal.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEqual(a, b) {
  let result = 0;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    result |= ca ^ cb;
  }
  return result === 0;
}

/**
 * Escape a string for safe inclusion in HTML.
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Compute the hex SHA-256 of a text string.
 * @param {string} text
 * @returns {Promise<string>} lowercase hex digest
 */
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(new Uint8Array(digest));
}

/**
 * Hash a password with a salt: SHA-256(salt + password).
 * @param {string} salt
 * @param {string} password
 * @returns {Promise<string>} lowercase hex digest
 */
export async function hashPassword(salt, password) {
  return sha256Hex((salt || '') + (password || ''));
}

/**
 * Import an HMAC key from raw bytes.
 * @param {string} secret
 * @returns {Promise<CryptoKey>}
 */
async function importHmacKey(secret) {
  const data = new TextEncoder().encode(secret);
  return crypto.subtle.importKey(
    'raw',
    data,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Compute hex HMAC-SHA256 of a message using the given secret.
 * @param {string} secret
 * @param {string} message
 * @returns {Promise<string>} lowercase hex HMAC
 */
async function hmacHex(secret, message) {
  const key = await importHmacKey(secret);
  const data = new TextEncoder().encode(message);
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return toHex(new Uint8Array(sig));
}

/**
 * Parse the pit_gate cookie from a Request.
 * @param {Request} request
 * @returns {{exp: number, sig: string}|null}
 */
function parseGateCookie(request) {
  const cookieHeader = request.headers.get('cookie') || '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(GATE_COOKIE + '=')) {
      const value = trimmed.slice(GATE_COOKIE.length + 1);
      const dotIndex = value.lastIndexOf('.');
      if (dotIndex === -1) return null;
      const expStr = value.slice(0, dotIndex);
      const sig = value.slice(dotIndex + 1);
      // exp must be all digits
      if (!/^\d+$/.test(expStr)) return null;
      return { exp: parseInt(expStr, 10), sig };
    }
  }
  return null;
}

/**
 * Validate a gate cookie.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<boolean>}
 */
async function isValidCookie(request, env) {
  const parsed = parseGateCookie(request);
  if (!parsed) return false;
  const now = Math.floor(Date.now() / 1000);
  if (parsed.exp <= now) return false;
  const expectedSig = await hmacHex(
    env.PIT_SECRET,
    `gate|${parsed.exp}|${env.SITE_PASSWORD_HASH}`
  );
  return constantTimeEqual(parsed.sig, expectedSig);
}

/**
 * Check if a "next" URL is safe (relative path only).
 * @param {string} next
 * @returns {boolean}
 */
function isSafeNext(next) {
  if (!next || typeof next !== 'string') return false;
  if (!next.startsWith('/')) return false;
  if (next.startsWith('//')) return false;
  if (next.includes('\\')) return false;
  return true;
}

/**
 * Build the login page HTML.
 * @param {string} next - safe relative path to redirect after login
 * @param {string|null} error - optional error message
 * @returns {string}
 */
function buildLoginPage(next, error) {
  const safeNext = isSafeNext(next) ? next : '/';
  const errorHtml = error
    ? `<p class="error">${escapeHtml(error)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PIT TABLE</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #070b14;
    color: #fff;
    font-family: system-ui, -apple-system, 'Inter', sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 1rem;
  }
  .card {
    background: #0d1424;
    border-radius: 16px;
    padding: 2.5rem 2rem;
    width: 100%;
    max-width: 380px;
    box-shadow: 0 8px 32px rgba(0,0,0,0.4);
  }
  h1 {
    font-size: 1.75rem;
    font-weight: 700;
    text-align: center;
    margin-bottom: 0.5rem;
    background: linear-gradient(90deg, #6366f1, #a855f7);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
  }
  .subtitle {
    text-align: center;
    color: #94a3b8;
    font-size: 0.9rem;
    margin-bottom: 1.5rem;
  }
  form { display: flex; flex-direction: column; gap: 1rem; }
  input[type="password"] {
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 8px;
    padding: 0.75rem 1rem;
    color: #fff;
    font-size: 1rem;
    outline: none;
    transition: border-color 0.2s;
  }
  input[type="password"]:focus {
    border-color: #6366f1;
  }
  button {
    background: linear-gradient(90deg, #6366f1, #a855f7);
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 0.75rem 1rem;
    font-size: 1rem;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.2s;
  }
  button:hover { opacity: 0.9; }
  .error {
    color: #ef4444;
    font-size: 0.85rem;
    text-align: center;
    margin-bottom: 1rem;
  }
</style>
</head>
<body>
<div class="card">
  <h1>PIT TABLE</h1>
  <p class="subtitle">This table is private. Enter the password to continue.</p>
  ${errorHtml}
  <form method="POST" action="/__gate">
    <input type="password" name="password" autofocus autocomplete="current-password" required placeholder="Password">
    <input type="hidden" name="next" value="${escapeHtml(safeNext)}">
    <button type="submit">Enter</button>
  </form>
</div>
</body>
</html>`;
}

/**
 * Gate middleware. Returns null if the request is allowed to continue,
 * or a Response if the request should be intercepted.
 * @param {Request} request
 * @param {object} env - { SITE_PASSWORD_HASH, SITE_GATE_SALT, PIT_SECRET }
 * @returns {Promise<Response|null>}
 */
export async function gate(request, env) {
  // Gate disabled
  if (!env.SITE_PASSWORD_HASH || typeof env.SITE_PASSWORD_HASH !== 'string' || env.SITE_PASSWORD_HASH.length === 0) {
    return null;
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Handle /__gate POST (login attempt)
  if (path === '/__gate' && method === 'POST') {
    let bodyText = '';
    try {
      bodyText = await request.text();
    } catch {
      bodyText = '';
    }
    const params = new URLSearchParams(bodyText);
    const password = params.get('password') || '';
    const next = params.get('next') || '/';

    const hash = await hashPassword(env.SITE_GATE_SALT, password);
    if (!constantTimeEqual(hash, env.SITE_PASSWORD_HASH)) {
      // Failure: delay and return login page with error
      await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
      const html = buildLoginPage(next, 'Invalid password. Please try again.');
      return new Response(html, {
        status: 401,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex',
          'Cross-Origin-Opener-Policy': 'same-origin',
        },
      });
    }

    // Success: create cookie and redirect
    const now = Math.floor(Date.now() / 1000);
    const exp = now + COOKIE_TTL_SECONDS;
    const sig = await hmacHex(
      env.PIT_SECRET,
      `gate|${exp}|${env.SITE_PASSWORD_HASH}`
    );
    const cookieValue = `${exp}.${sig}`;
    const safeNext = isSafeNext(next) ? next : '/';

    return new Response(null, {
      status: 303,
      headers: {
        Location: safeNext,
        'Set-Cookie': `pit_gate=${cookieValue}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`,
      },
    });
  }

  // Check if cookie is valid
  const cookieValid = await isValidCookie(request, env);

  if (cookieValid) {
    // If on /__gate GET with valid cookie, redirect to /
    if (path === '/__gate' && method === 'GET') {
      return new Response(null, {
        status: 303,
        headers: { Location: '/' },
      });
    }
    // Allowed
    return null;
  }

  // No valid cookie
  if (path.startsWith('/api/')) {
    const body = JSON.stringify({ error: 'locked', message: 'Site is password protected' });
    return new Response(body, {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  // Return login page
  const next = path + url.search;
  const html = buildLoginPage(next, null);
  return new Response(html, {
    status: 401,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  });
}
