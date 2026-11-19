# Pit Table API contract (v1)

Runtime: ONE Vercel Node function `api/index.js` (`export default async function handler(req, res)`), routed by `vercel.json` rewrite `/api/(.*)` -> `/api/index`. Router matches on `new URL(req.url, 'http://x').pathname`. Business logic lives in `lib/` (outside `api/`, so Vercel counts one function).
Storage: Upstash Redis REST via `@upstash/redis` (`new Redis({ url, token })` from env `KV_REST_API_URL`/`KV_REST_API_TOKEN`, falling back to `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`). No Lua. Atomicity via HSETNX, HINCRBY, INCR, and `redis.multi()` transactions.
Env: `PIT_SECRET` (HMAC key, required), `TURN_URLS` (comma list), `TURN_USERNAME`, `TURN_CREDENTIAL`, optional `CF_TURN_KEY_ID` + `CF_TURN_API_TOKEN` (Cloudflare TURN credential minting).

All bodies JSON. Errors: `{ error: <code>, message }` with status 400 bad_request, 401 unauthorized, 403 bad_password|forbidden, 404 not_found, 409 full|exists, 429 rate_limited, 500 internal.

## Identity
Client generates `pid` (random 16+ char [A-Za-z0-9_-]) once, stored in localStorage, plus a display `name` (1-24 chars, trimmed). Server never trusts pid alone: game calls require `Authorization: Bearer <token>` where token = base64url(`gameId.pid.role.exp`) + '.' + base64url(HMAC-SHA256(PIT_SECRET, payload)). role = `player` | `spectator`. exp = now+24h (seconds). Verify with timingSafeEqual.

## Keys (prefix `pit:`; every key gets TTL 24h on create; `touch` refreshes TTL of the game hash on heartbeat)
- `pit:lobby` ZSET member=gameId score=createdAt(ms). Lobby lists last 100, skipping ids whose game hash is missing (and ZREMs them).
- `pit:g:{id}` HASH: name, desc, format, language, visibility (`public`|`private`), pw (`salt:hashHex` scrypt N=16384 r=8 p=1 keylen 32, or ''), seatLimit, spectators ('1'|'0'), spectatorChat ('1'|'0'), hostPid, createdAt, startedAt ('' until all seats filled once or host starts).
- `pit:g:{id}:seats` HASH field=seatIndex ('0'..) value=JSON {pid, name, joinedAt}. Claim with HSETNX.
- `pit:g:{id}:pseat` HASH pid -> seatIndex (reverse map).
- `pit:g:{id}:life` HASH pid -> integer (HINCRBY for delta, HSET for absolute). Default 20 when seated.
- `pit:g:{id}:hero` HASH pid -> JSON {id, name, img, life?}.
- `pit:g:{id}:specs` HASH pid -> JSON {name, joinedAt}.
- `pit:g:{id}:hb` ZSET pid -> lastSeen(ms). Online = lastSeen > now-30s. A seat whose pid is offline > 180s may be taken by a new joiner (handler HDELs it then HSETNX).
- `pit:g:{id}:seq` STRING counter (INCR on every state change).
- `pit:g:{id}:log` LIST of JSON {seq, t, kind: 'life'|'hero'|'chat'|'join'|'leave'|'system', by: name, text, ...}; LPUSH + LTRIM 0 199.
- `pit:g:{id}:mb:{pid}` LIST signaling mailbox of JSON {from, data}; RPUSH, EXPIRE 600. Drained with multi(LRANGE 0 -1, DEL).

## Endpoints
- `GET /api/health` -> `{ ok: true, redis: true|false }`
- `GET /api/ice` -> `{ iceServers: [{urls:[stun:stun.l.google.com:19302, stun:stun1.l.google.com:19302]}, ...turn] }`. TURN from static env, or minted from Cloudflare (`POST https://rtc.live.cloudflare.com/v1/turn/keys/{CF_TURN_KEY_ID}/credentials/generate-ice-servers` with `{ttl: 86400}`) cached in-memory 1h.
- `GET /api/lobby?format=&status=open|playing&language=` -> `{ stats: {tables, playing, online}, games: [GameCard] }` public games only. GameCard = {id, name, desc, format, language, hasPassword, seatLimit, spectators, seats:[{seat, name, hero: {name,img}|null, online}], viewers, createdAt, startedAt}. status=open: seats taken < seatLimit; playing: full. stats: tables = listed count, playing = seated players online, online = distinct online pids (players+spectators).
- `POST /api/games` body {name?, desc?, format, language, visibility, password?, seatLimit (2-6), spectators, spectatorChat, pid, playerName} -> 201 `{ id, token, seat: 0 }`. id = 8 chars [a-z0-9] random (crypto). Default name `"<playerName>'s table"`. Creator seated at seat 0, life 20, log 'join'. Validates: format in FORMATS, language in LANGUAGES, desc <= 300, name <= 40, password <= 64. Rate limit: 10 creates/10 min per pid (INCR + EXPIRE key `pit:rl:create:{pid}`).
- `GET /api/games/:id/info` (no auth) -> {id, name, desc, format, language, visibility, hasPassword, seatLimit, seatsTaken, spectators, spectatorChat, startedAt}
- `POST /api/games/:id/join` body {pid, name, password?, as: 'player'|'spectator'} -> `{ token, role, seat|null }`. Password check (if set) for both roles -> 403 bad_password. If pid already seated -> same seat (reconnect, rename). as=player and no free seat (after stale-seat reclaim) -> 409 full. as=spectator and spectators disabled -> 403 forbidden. Rate limit 20 joins / 10 min per pid+game.
- `GET /api/games/:id/state` (auth) -> {game: info fields + hostPid, seats: [{seat, pid, name, life, hero, online}], spectators: [{pid, name, online}], log: last 50 (newest last), seq, you: {pid, role, seat}}
- `POST /api/games/:id/action` (auth) body one of:
  - `{type:'life', target:pid, delta:int(-99..99)}` or `{type:'life', target:pid, value:int(-99..999)}` (any seated player may change any player's life, like a shared table; spectators forbidden) -> {ok, life, seq}
  - `{type:'hero', card:{id, name, img, life?}, setLife: bool}` (self only) -> sets hero; if setLife and card.life is a number, set own life to it.
  - `{type:'chat', text (1-300)}` (spectators only if spectatorChat)
  - `{type:'leave'}` -> frees own seat/spectator entry, log 'leave'.
  - `{type:'start'}` (host only) -> sets startedAt if empty.
  - every successful action INCRs seq and LPUSHes a log entry (life entries text like "Alice: Bob 20 -> 17").
- `POST /api/games/:id/heartbeat` (auth) -> ZADD hb, touch TTLs -> `{ seq, online: [pid...] }`
- `POST /api/games/:id/signal` (auth) body {to, data} -> RPUSH to `mb:{to}` `{from: you.pid, data}`; `to` must be a seated or spectating pid in the game (404 otherwise). data JSON <= 64 KB.
- `GET /api/games/:id/signal` (auth) -> `{ messages: [{from, data}] }` (atomic drain of own mailbox).

## Constants
FORMATS = ['Ultimate Pit Fight', 'Blitz', 'Classic Constructed', 'Living Legend', 'Silver Age', 'Draft', 'Sealed', 'Open']
LANGUAGES = ['English', 'Spanish', 'Portuguese', 'French', 'German', 'Italian', 'Japanese', 'Other']

## v2 additions: turns + pitch (2026-11-18)
Keys: `pit:g:{id}:turn` STRING JSON `{order:[pid...], dir: 1|-1, idx, n, startedAt}` (absent until started). `pit:g:{id}:pitch` HASH pid -> JSON `{gen, used, cards:[{name, pitch}]}` (missing = zeros). Both get TTL like other keys.
State response adds `turn: {order, dir, idx, n, current: pid|null} | null` and per seat `pitch: {gen, used, avail, cards}` (avail = gen - used).
Actions:
- `{type:'start'}` (host only; requires >= 2 seated): order = seated pids sorted by seat index; dir = random ±1 (crypto.randomInt); if dir = -1 order is reversed; idx = random start; n = 1; resets all pitch; sets startedAt if empty. Log 'turn' text `Game started — ${name} goes first (${dir===1?'clockwise':'counter-clockwise'})`. Calling again restarts.
- `{type:'endTurn'}` (current player or host; 409 not_started if no turn): reset pitch of the ending player to zeros; advance idx = (idx+1) % order.length skipping pids that are no longer seated (drop them from order); n += 1; log 'turn' `Turn ${n}: ${name}`.
- `{type:'pitch', op, target?}` target defaults to self; seated players may edit any seated target (shared table, like life). ops: `add` with `card:{name (<=80), pitch: 0..3}` -> gen += pitch, cards.push (max 20 kept); `gain` with `amount` int 1..9 -> gen += amount; `use` with `amount` int 1..20 -> used += amount (used may not exceed gen + 20); `undoUse` amount -> used = max(0, used-amount); `reset` -> zeros. Returns {ok, pitch, seq}. Log 'pitch' entries only for add/use (`Bob pitched Lunging Press (+1)`, `Bob spent 3`).
