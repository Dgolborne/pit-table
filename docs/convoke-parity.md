# Convoke parity — lobby + create game (scope of MVP)

Reference: convoke.games/en/lobby (observed 2026-11-18 in the user's logged-in browser). "Bracket" is a Magic: The Gathering
Commander power scale; Flesh and Blood has no equivalent, so Pit Table uses Format (Ultimate Pit Fight default) instead.

| Convoke feature | Pit Table | Notes |
|---|---|---|
| Hero "Ready to Battle?" + stats (tables / playing / online) | ✅ | "Ready to Fight?", live stats from presence |
| Create Game button | ✅ | |
| Find Match button | ✅ | joins the fullest open, password-free public table matching filters |
| Filters: game mode / tables (open, in progress) / language | ✅ | Format, Open seats / In progress, Language |
| Filters: Preset | ✅ | save / apply / clear filter presets (per browser) |
| Filters / create: Bracket | ↔ | MTG Commander power scale; FaB equivalent is Format + Competitive mode |
| Table cards: 2x2 seats w/ avatar + name, OPEN SEAT, badge, viewers, x/N, title, description, chips, Join / Spectate, elapsed time | ✅ | + lock badge for passworded tables, hero names |
| Seat tiles show each player's commander art (in-progress tables) | ✅ | hero card art fills the seat |
| Create: Visibility Private / Public | ✅ | private tables hidden from lobby, joinable by link |
| Create: Name (optional), Format, Description | ✅ | |
| Create: Seat limit, Language | ✅ | 2–6 seats |
| Create: Spectators, Allow spectator chat | ✅ | enforced server-side |
| Create: Competitive mode | ✅ | stored + ⚔ badge |
| Create: Password | ✅ | scrypt-hashed, required for players and spectators |
| Create: Advanced → Use last settings | ✅ | localStorage, password never stored |
| Create: Advanced → Server | ✅ | "Auto (recommended)" (single Vercel region) |
| Join by link / password prompt / share URL | ✅ | /game/<id> |
| In game: webcams, card recognition (hover / click), life tracking | ✅ | owner-side full-res recognition, shared life ±1/±5/set |
| Friends dock, guilds, accounts | ➖ | out of MVP scope |

Card database: `@flesh-and-blood/cards` (Fabrary) — 5,341 cards / 17,702 printings, images from content.fabrary.net; all printings indexed for recognition.

## Side-by-side check (2026-11-19)
Convoke lobby captured live in the user's browser and compared with https://pit-table.vercel.app at the same viewport: same hero/stats/toolbar order (Create Game, Find Match, Preset, mode, tables, (brackets), language), same 4-column table cards with seat grid, corner badge, viewers/x-N/elapsed row, title, chips and Join/Spectate. Found + fixed during the check: toolbar wrapping, badge covering a seat, missing seat art.
