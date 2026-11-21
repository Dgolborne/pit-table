# Digital card table — research (2026-11-20)

## Source video (Convoke "Playtest" mode, MTG used only as the example)
Screen recording 2026-11-20 4:37 PM, 4 min, 57 scene frames reviewed.

### General / webcam-game features seen
- Pre-join screen: tabs **Device Camera / Phone Camera / Playtest (digital)**; live preview; MIC + CAM device dropdowns; gear (settings); "Join as spectator" / "Join Room".
- Clear banner when camera/mic is blocked ("allow in the address bar, then reload").
- Loading screen "Entering the table N%" with a tip card (their recognition mini-game).
- In room: Ready / BRB / AFK status chips; host "Randomize & Start Match"; per-turn "Your turn" popup (Untap / Draw, "show every turn").
- Right rail tabs: Game, Logs (filterable game log of every card move), Cards (search), Deck (deck list grouped by type with hover preview), Chat, Settings (view, playmat, camera, microphone, sound, card size, accessibility, language, keyboard shortcuts).
- Actions panel: roll dice, flip coin; notepad; rules.
- Cosmetics (turn-pass/turn-order animations, cursors) — skip.

### Digital table features seen
- Each seat gets a playmat (colour choice: Green/Teal…) instead of video; opponents shown as small live mirrors of their board.
- Deck Manager: "Play your previous deck", **Try a precon** (official product list, recent releases), **My Decks**, **Import from URL**.
- "Draw opening hand" → Opening hand screen (keep / mulligan).
- Hand fanned along the bottom; drag cards onto a free-form battlefield; zone slots bottom-right: Library (count), Graveyard, Exile, Command.
- Hover = large card preview; card stacks (×5 badge); counters (+/−); tap/rotate.
- Card context menu: add to selection, quantity, counters, tap, lock, flip (face down), attach/equip, copy as token, move to zone, draw, undo, view/change printing, send to graveyard, delete.
- Game log entries for every move.

## FaB mapping (build FaB only)
Zones: Hero (life), Weapon(s), Equipment (head/chest/arms/legs), Arsenal (face up/down), Deck, Graveyard, Banished, Pitch, Arena (free-form: auras, items, allies, attacks/combat chain), Hand.
Turn helpers: draw up to intellect, "pitch → bottom of deck" at end of turn, Blitz 20/Classic 40 life from hero card.

## Deck data
- Cards: `@flesh-and-blood/cards` (already the source of `public/data/cards.json`).
- Official precons: same package exports `releases` (113 products). Deck-type products (Welcome/Hero/Blitz/Armory/Silver Age/Classic Battles) carry hero ids, card count and `deckLinks` to the official Fabrary list. Card pool per product = printings whose `set` equals the product name. **Copy counts are not in the package.**
- Fabrary deck pages are a client-side app (AppSync GraphQL). Reading decks needs their API; not used without the user's OK (permission gate tripped). Text export from Fabrary (copy deck list) is the supported import path now.
