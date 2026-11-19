# Pit Table UI contract

Brand: **Pit Table** (own name; do NOT use "Convoke" anywhere). Layout/feature parity with Convoke-style webcam tables.
Stack: static ES modules (no build), Bulma 1.0.2 (`https://cdn.jsdelivr.net/npm/bulma@1.0.2/css/bulma.min.css`) with `<html data-theme="dark">`, Lucide icons (`https://unpkg.com/lucide@0.460.0/dist/umd/lucide.min.js`, `<i data-lucide="name"></i>` then `lucide.createIcons()` after every render), Google font Inter. Shared CSS `public/css/app.css`.

## Theme tokens (app.css :root)
--bg #070b14; --panel #0d1424; --panel-2 #111a2e; --line #1e2a44; --text #e6e9f2; --muted #8b94ab;
--accent1 #6366f1; --accent2 #a855f7; --grad linear-gradient(90deg,#6366f1,#a855f7); --ok #22c55e; --warn #f59e0b; --danger #ef4444.
Pitch colors: red #dc2626, yellow #eab308, blue #3b82f6.
Classes: `.btn-grad` (gradient bg, white, rounded 10px, bold), `.pt-panel` (panel bg, 1px line border, radius 14px), `.pt-chip` (small rounded pill, panel-2 bg, muted text, 12px), `.pt-muted`, `.seat-empty` (dashed chair placeholder).

## Shared client module `public/js/api.js`
- `me()` -> {pid, name} from localStorage (`pit:pid`, `pit:name`); pid auto-created (`'p' + 32 hex` via crypto.getRandomValues). `setName(n)`.
- `getToken(gameId)` / `setToken(gameId, token)` / `clearToken(gameId)` (localStorage `pit:tok:<id>`).
- `api(method, path, body?, token?)` -> parsed JSON; throws `ApiError {status, code, message}` on non-2xx.
- `FORMATS`, `LANGUAGES` (same as server docs/api.md).
- `cardImg(imageId)` -> `https://content.fabrary.net/cards/${imageId}.webp`.
- `loadCards()` -> Promise<array> of `/data/cards.json` (memoized). Card: {id, name, pitch?, types, typeText, text?, cost?, power?, defense?, life?, intellect?, img, upf, hero, images[]}.
- `searchCards(cards, q, {heroOnly, limit=20})` -> ranked: exact name, prefix, word-prefix, substring; case/diacritic-insensitive; heroOnly filters `hero`.
- `escapeHtml(s)`; `timeAgo(ms)` ("12m 3s" style elapsed like Convoke full tables); `pitchClass(p)` -> 'pitch-red'|'pitch-yellow'|'pitch-blue'|''.

## Lobby `public/index.html` + `public/js/lobby.js`
Navbar: logo text "PIT TABLE" (gradient text), links: Lobby, How it works (#how modal), right: name chip (click to rename).
Hero section: H1 "Ready to **Fight**?" (gradient on Fight), subtitle "Create or join Flesh and Blood tables with friends. Point a webcam at your playmat and play.", stats row `#stats`: "N tables", "N playing" (green), "N online".
Toolbar `.pt-panel`: `#btn-create` (btn-grad "+ Create Game"), `#btn-join-code` ("Join by link/code"), selects `#f-format` (All Formats + FORMATS), `#f-status` (All Tables / Open seats / In progress), `#f-language` (All Languages + LANGUAGES).
Grid `#games` (4 cols desktop, 2 tablet, 1 mobile) of table cards: top area 2xN seat grid (seatLimit tiles; occupied: avatar circle w/ initial + name (+ hero name chip); empty: chair icon + "OPEN SEAT"); lock icon badge if hasPassword; format badge top-right; footer row: eye icon "N viewers", users icon "x/N"; title; desc (2-line clamp); chips format + language; button Join (btn-grad) or Spectate (outlined) when full; elapsed "playing for 12m" when startedAt. Empty state: "No public tables yet — create one!".
Poll `/api/lobby` every 5s (pause when document.hidden).
Create modal `#modal-create`: Visibility segmented Private/Public (default Private); Name (optional, placeholder "Friday Pit Fight"); Format select (default Ultimate Pit Fight); Description textarea; Seat limit select 2–6 (default 4); Language select; toggles Spectators, Allow spectator chat; Password toggle reveals password input; Your name input (prefilled from me()). Buttons Cancel / Create Game (btn-grad). On create -> setToken -> location = `/game/<id>`.
Join flow: clicking Join/Spectate -> if no name ask (name modal) -> if hasPassword show `#modal-password` -> POST join -> setToken -> go to `/game/<id>` (spectate adds `?spectate=1`). Errors shown inline (`bad_password` -> "Wrong password", `full` -> "Table is full — spectate instead?").
"Join by link/code": accepts full URL or 8-char id -> `/game/<id>`.

## Game room `public/game.html`
Room id from `location.pathname` (`/game/<id>`). If no token: fetch `/api/games/<id>/info`, show join panel (name, password if needed, Join as player / Spectate). 
Layout: top bar (logo, table name, format chip, `#btn-invite` copies URL, `#btn-leave`). Main: `#tiles` grid (2x2 for 3–4 seats, 1x2 for 2, 3x2 for 5–6), right sidebar `#sidebar` 340px (collapsible on mobile) with: `#preview` (big card image, name, pitch dot, variant cycler `‹ 1/3 ›`, typeText, text, stats), `#search` input + `#search-results`, tabs Log/Chat `#log` + `#chat-form`. Bottom bar `#controls`: mic toggle, cam toggle, `#sel-camera` device select, rotate 180°, `#btn-hero` (choose hero), `#recog-status` chip ("Card recognition: loading 40%" / "ready" / "off").
Tile `.tile[data-pid]`: `<video playsinline autoplay>` (muted for self), `.tile-overlay` (pointer events only on controls): top-left name + hero chip + online dot; bottom center life counter: `.life-minus` (−), `.life-value` (click to edit number), `.life-plus` (+); shift-click = ±5. `.recog-box` absolutely positioned SVG polygon outline of the recognized card quad. Empty seat tile shows "Waiting for player…" and invite button.
Floating hover preview `#hover-card` follows cursor (card image 240px wide, name, confidence bar).
