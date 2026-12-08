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

## v3 additions: dice, notes, learned examples, overlay, crop transfer (2026-12-08)

### Dice — from `lib/turns.js`

- `rollForFirst(pids)` rolls a d20 (`1 + rand(20)`) for each pid in round 1; ties for the highest value re-roll among tied pids up to 9 additional rounds (10 total). If still tied after 10 rounds, first in `pids` order wins. Returns `{ rolls, winner }`.
- Each entry in `rolls` is `{ pid, rolls: number[] }` — one array of values per player across all rounds.
- Turn object stored in Redis (`pit:g:<id>:turn`, TTL `TTL`) contains `order`, `dir`, `idx`, `n`, `startedAt`, `rollAt`, and `rolls`.
- `decorate(turn, pitchMap, seats)` returns `{ turn: decoratedTurn, seatPitch }` where `decoratedTurn` exposes `order`, `dir`, `idx`, `n`, `current`, `rolls`, `rollAt`.
- Manual roll action `{type:'roll', sides}` via `rollDice`: caller must be seated (`isSeated`). Allowed `sides` values: `6` or `20` only. Rate limit: 30 rolls per 60 s per game+pid (`rateLimit(redis, 'roll', '<id>:<pid>', 30, 60)`).
- Response shape: `{ ok: true, seq, sides, value }`. Log entry kind `'roll'`, text `"<name> rolled a d<sides>: <value>"`, with extra fields `sides` and `value`.

### Card notes — from `lib/notes.js`

- **GET** `/api/games/:id/notes?card=<slug>` — requires auth (`requireAuth`). Returns `{ notes: [{ id, by, text, at, mine }] }`. The `pid` field is **not** returned. If `NOTES_DISABLED === '1'`, returns `{ notes: [], disabled: true }`.
- **POST** `/api/games/:id/notes?card=<slug>` body `{ text }` — requires auth; throws 403 `'disabled'` if `NOTES_DISABLED === '1'`. Text is stripped of control chars (`\u0000-\u0008`, `\u000B-\u001F`, `\u007F`) and trimmed; length must be 1–`TEXT_MAX` (280). Caller must resolve a display name via seat or spectator record. Rate limits: 20 notes/hour per pid (`'note'`), 40/hour per IP (`'note-ip'`). Returns `{ ok: true, note: { id, by, text, at, mine: true } }`.
- **DELETE** `/api/games/:id/notes?card=<slug>` body `{ noteId }` — requires auth; throws 403 `'disabled'` if disabled. `noteId` must match `/^[A-Za-z0-9_-]{6,20}$/`. Only the author (`found.pid === claims.pid`) may delete; otherwise 403 `'forbidden'`. Returns `{ ok: true }`.
- Slug format: `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, max length `SLUG_MAX` (80). Notes per card capped at `NOTES_PER_CARD` (50) via `ltrim`. Max distinct card slugs tracked in set `pit:notes:keys`: `MAX_CARD_KEYS` (6000).
- Redis key per card: `pit:notes:c:<slug>` (list, no explicit TTL). Note id generated by `newId(10)`.
- Error codes: 400 `'bad_request'`, 403 `'forbidden'` / `'disabled'`, 404 `'not_found'`.

### Learned examples — from `lib/learn.js`

- **POST** `/api/games/:id/learn` body `{ v, card, art, full, kind }` — requires auth; throws 403 `'disabled'` if `LEARN_DISABLED === '1'`. Caller must be seated (player) or have a spectator record.
- Validation: `v` matches `/^[a-z0-9._-]{1,40}$/`; `card` matches `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, max 80 chars; `art` and `full` must match `/^[A-Za-z0-9+/]{1024}$/` (base64 of `DIM`=768 bytes); `kind` must be `'up'` or `'fix'`.
- Rate limits: 60/hour per pid (`'learn'`), 120/hour per IP (`'learn-ip'`).
- Caps: `MAX_ROWS` (2000) rows kept per version via `ltrim`; `MAX_RETURN` (1200) rows returned on GET; `PER_CARD_RETURN` (6) rows per card in GET results; `MAX_VERSIONS` (4) distinct versions tracked in set `pit:learn:versions`.
- Redis key per version: `pit:learn:v:<v>` (list). Row shape stored: `{ c, a, f, k, p, t }`.
- **GET** `/api/games/:id/learn?v=<ver>` — requires auth. If disabled returns `{ items: [], disabled: true }`. Otherwise returns `{ v, items: [{ c, a, f }] }` (at most `MAX_RETURN`, respecting `PER_CARD_RETURN`).
- Error codes: 400 `'bad_request'`, 403 `'forbidden'` / `'disabled'`.

### Data-channel messages: overlay — from `public/js/tile-layer.js`

- **`ink` message** (sent and received): fields `{ t:'ink', tile, id, pts, end, ping? }`. `id` must match `/^[a-z0-9]{1,12}$/`. `pts` is an array of `[x,y]` pairs; each point validated by `validPoint` (two finite numbers in `[0,1]`). Max points per message: `MAX_PTS_MSG` (64). Max points per stroke: `MAX_PTS_STROKE` (600). Rate limit on receipt: `MAX_MSGS_PER_SEC` (40) messages/sec per sender.
- **`ctr` message** (sent and received): fields `{ t:'ctr', tile, list }`. `list` length capped at `MAX_COUNTERS` (24). Each counter validated by `validCounter`: `id` matches `/^[a-z0-9]{1,12}$/`, `x`/`y` in `[0,1]`, `v` integer in `V_MIN` (`-99`) to `V_MAX` (`999`), `label` truncated to `LABEL_MAX` (24) chars.
- Authorisation: ink messages accepted from any sender; counter messages require `opts.canAuthor(senderPid, m.tile)` — counters are owner-authoritative (only the tile's seat may author them).
- Tools: `'draw'` and `'counter'`. Counter placement/editing restricted to own tile (`canEdit`).
- Stroke fade time: `FADE_MS` (4000 ms). Ping display time: `PING_MS` (1500 ms). Resync interval: `RESYNC_MS` (8000 ms) — broadcasts own counter list. Commit debounce: `COMMIT_DEBOUNCE_MS` (60 ms). Send throttle during stroke: `SEND_MS` (80 ms). Minimum step between points: `MIN_STEP` (0.004). Tap threshold: `TAP_MOVE` (0.012).
- `onDataOpen(peerPid)` sends current counter list to a newly connected peer.

### Data-channel messages: crop transfer — from `public/js/crop-xfer.js`

- **`crop-req`** fields: `{ t:'crop-req', id, x, y }`. `id` matches `/^[a-z0-9]{6,16}$/`; `x`, `y` finite in `[0,1]`.
- **`crop-res`** fields: `{ t:'crop-res', id, i, n, d, ox?, oy?, w?, h?, fw?, fh? }`. Metadata (`ox`,`oy`,`w`,`h`,`fw`,`fh`) present only on chunk `i===0`. `d` is a base64 string matching `/^[A-Za-z0-9+/=]+$/`, max length `CHUNK_CHARS` (12000).
- **`crop-no`** fields: `{ t:'crop-no', id }` — sent by owner on refusal or rate-limit.
- Chunking: data split into chunks of `CHUNK_CHARS` (12000) characters; max `MAX_CHUNKS` (60); max total `MAX_TOTAL_CHARS` (700000).
- Owner-side rate limit: `OWNER_MIN_GAP_MS` (400 ms) between served requests per peer.
- Requester-side timeout: `REQUEST_TIMEOUT_MS` (5000 ms). Validates chunk count (`n` in `[1, MAX_CHUNKS]`), chunk index, base64 content, total chars, and metadata geometry (`fw`/`fh` in `DIM_MIN`=`16` to `DIM_MAX`=`8192`; `w`/`h` in `DIM_MIN` to `CROP_MAX_PX`=`900`).
- Crop geometry: `cropRect(fw, fh, nx, ny)` computes a square crop centred on `(nx,ny)`. Side length = `fw * CROP_FRAC` (`0.34`) clamped to `[CROP_MIN_PX]` (420)–`[CROP_MAX_PX]` (900), further capped by frame dimensions. JPEG quality: `JPEG_QUALITY` (0.9).
- `CROP_LIMITS` exports `{ CHUNK_CHARS, MAX_CHUNKS, MAX_TOTAL_CHARS, CROP_MAX_PX }`.

- In the room, `canAuthor(sender, tile)` is true for the seat itself and for a spectator linked to that seat as its companion (`public/js/room.js`).
