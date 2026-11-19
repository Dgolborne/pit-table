import { createServer } from 'node:http';
import { gate } from '../lib/gate.js';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = resolve(__filename, '..', '..');

// Load .env.local if present
const envPath = join(repoRoot, '.env.local');
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Strip optional surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

// Dynamically import the API handler AFTER env loading
let handler;
try {
  const mod = await import('../api/index.js');
  handler = mod.default;
} catch (err) {
  console.error('Failed to load API handler:', err);
  process.exit(1);
}

const publicDir = join(repoRoot, 'public');

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.i8': 'application/octet-stream',
  '.f32': 'application/octet-stream',
  '.u32': 'application/octet-stream',
  '.y4m': 'application/octet-stream',
};

function getContentType(filePath) {
  const ext = extname(filePath).toLowerCase();
  return contentTypes[ext] || 'application/octet-stream';
}

function shouldCache(pathname) {
  return pathname.startsWith('/index/') || pathname.startsWith('/vendor/');
}

const server = createServer(async (req, res) => {
  const start = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);

  let status = 200;

  // Site password gate (same module as Vercel middleware); off unless SITE_PASSWORD_HASH is set.
  if (process.env.SITE_PASSWORD_HASH) {
    const isLogin = pathname === '/__gate' && req.method === 'POST';
    let body;
    if (isLogin) { const chunks = []; for await (const c of req) chunks.push(c); body = Buffer.concat(chunks); }
    const wreq = new Request(url.href, { method: req.method, headers: { cookie: req.headers.cookie || '' }, body });
    const gated = await gate(wreq, process.env);
    if (gated) {
      res.writeHead(gated.status, Object.fromEntries(gated.headers));
      res.end(Buffer.from(await gated.arrayBuffer()));
      return;
    }
  }

  try {
    if (pathname.startsWith('/api/')) {
      await handler(req, res);
      status = res.statusCode || 200;
    } else {
      // Static file serving
      let filePath;

      if (pathname === '/') {
        filePath = join(publicDir, 'index.html');
      } else if (pathname.startsWith('/game/')) {
        filePath = join(publicDir, 'game.html');
      } else {
        // Check if path has no extension and <path>.html exists
        const ext = extname(pathname);
        if (!ext) {
          const htmlPath = join(publicDir, pathname + '.html');
          if (existsSync(htmlPath)) {
            filePath = htmlPath;
          } else {
            filePath = join(publicDir, pathname);
          }
        } else {
          filePath = join(publicDir, pathname);
        }
      }

      // Prevent path traversal
      const resolvedPath = resolve(filePath);
      if (resolvedPath !== publicDir && !resolvedPath.startsWith(publicDir + sep)) {
        status = 403;
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }

      if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) {
        status = 404;
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      const contentType = getContentType(resolvedPath);
      const headers = {
        'Content-Type': contentType,
        'Cache-Control': shouldCache(pathname) ? 'public, max-age=31536000, immutable' : 'no-cache',
      };

      // COOP/COEP for HTML responses
      if (true) { // COOP/COEP on every static response (workers need it too; matches vercel.json)
        headers['Cross-Origin-Opener-Policy'] = 'same-origin';
        headers['Cross-Origin-Embedder-Policy'] = 'credentialless';
      }

      res.writeHead(200, headers);

      if (req.method === 'HEAD') {
        res.end();
      } else {
        const stream = createReadStream(resolvedPath);
        stream.pipe(res);
        stream.on('error', () => {
          res.destroy();
        });
      }
    }
  } catch (err) {
    status = 500;
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
    }
    res.end(JSON.stringify({ error: 'Internal Server Error', message: err.message }));
  }

  const ms = Date.now() - start;
  console.log(`${req.method} ${pathname} ${status} ${ms}ms`);
});

server.listen(PORT, HOST, () => {
  console.log(`Dev server running at http://${HOST}:${PORT}`);
});
