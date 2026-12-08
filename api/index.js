import { HttpError, getRedis } from '../lib/common.js';
import * as lobby from '../lib/lobby.js';
import * as seatcode from '../lib/seatcode.js';
import * as game from '../lib/game.js';
import * as feedback from '../lib/feedback.js';
import * as telemetry from '../lib/telemetry.js';
import * as notes from '../lib/notes.js';
import * as learn from '../lib/learn.js';

const SLOW_MS = 1500;

const routes = [
  { method: 'GET', path: /^\/api\/health$/, handler: lobby.health, needsRedis: true },
  { method: 'GET', path: /^\/api\/ice$/, handler: lobby.ice, needsRedis: false },
  { method: 'GET', path: /^\/api\/lobby$/, handler: lobby.lobby, needsRedis: true },
  { method: 'POST', path: /^\/api\/games$/, handler: lobby.createGame, needsRedis: true },
  { method: 'GET', path: /^\/api\/games\/([a-z0-9]{8})\/info$/, handler: lobby.info, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/join$/, handler: lobby.join, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/delete$/, handler: lobby.deleteGame, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/seatcode$/, handler: seatcode.seatCode, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/claim$/, handler: seatcode.claimSeat, needsRedis: true },
  { method: 'GET', path: /^\/api\/games\/([a-z0-9]{8})\/state$/, handler: game.state, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/action$/, handler: game.action, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/heartbeat$/, handler: game.heartbeat, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/signal$/, handler: game.sendSignal, needsRedis: true },
  { method: 'GET', path: /^\/api\/games\/([a-z0-9]{8})\/signal$/, handler: game.recvSignal, needsRedis: true },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/feedback$/, handler: feedback.submit, needsRedis: true, maxBody: 1_000_000 },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/telemetry$/, handler: telemetry.submit, needsRedis: true, maxBody: 20000 },
  { method: 'GET', path: /^\/api\/games\/([a-z0-9]{8})\/notes$/, handler: notes.list, needsRedis: true, maxBody: 2000 },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/notes$/, handler: notes.add, needsRedis: true, maxBody: 2000 },
  { method: 'DELETE', path: /^\/api\/games\/([a-z0-9]{8})\/notes$/, handler: notes.remove, needsRedis: true, maxBody: 2000 },
  { method: 'GET', path: /^\/api\/games\/([a-z0-9]{8})\/learn$/, handler: learn.list, needsRedis: true, maxBody: 2000 },
  { method: 'POST', path: /^\/api\/games\/([a-z0-9]{8})\/learn$/, handler: learn.add, needsRedis: true, maxBody: 4000 },
];

function sendJson(res, status, json) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(json));
}

async function readBody(req, maxBody = 70000) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      if (req.body.trim() === '') return {};
      try {
        return JSON.parse(req.body);
      } catch {
        throw new HttpError(400, 'bad_request');
      }
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBody) {
      throw new HttpError(413, 'too_large');
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf-8');
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'bad_request');
  }
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const query = url.searchParams;
  const method = req.method.toUpperCase();

  let matchedRoute = null;
  let pathMatched = false;

  for (const route of routes) {
    const m = pathname.match(route.path);
    if (m) {
      pathMatched = true;
      if (route.method === method) {
        matchedRoute = route;
        break;
      }
    }
  }

  if (!pathMatched) {
    return sendJson(res, 404, { error: 'not_found' });
  }

  if (!matchedRoute) {
    return sendJson(res, 405, { error: 'method_not_allowed' });
  }

  const t0 = Date.now();

  function respond(status, json) {
    sendJson(res, status, json);
    const ms = Date.now() - t0;
    if (ms > SLOW_MS || status >= 500) {
      console.warn(JSON.stringify({
        evt: status >= 500 ? 'api_error' : 'api_slow',
        method,
        path: pathname.replace(/[a-z0-9]{8}/, ':id'),
        status,
        ms,
      }));
    }
  }

  const m = pathname.match(matchedRoute.path);
  const params = {};
  if (m && m[1]) params.id = m[1];

  let body;
  try {
    body = await readBody(req, matchedRoute.maxBody);
  } catch (err) {
    if (err instanceof HttpError) {
      return respond(err.status, { error: err.code, message: err.message });
    }
    throw err;
  }

  let redis;
  if (matchedRoute.needsRedis) {
    try {
      redis = await getRedis();
    } catch (err) {
      console.error(err);
      return respond(500, { error: 'internal' });
    }
  }

  const ctx = { req, body, params, query, redis };

  try {
    const result = await matchedRoute.handler(ctx);
    const status = result.status || 200;
    return respond(status, result.json);
  } catch (err) {
    if (err instanceof HttpError) {
      return respond(err.status, { error: err.code, message: err.message });
    }
    console.error(err);
    return respond(500, { error: 'internal' });
  }
}
