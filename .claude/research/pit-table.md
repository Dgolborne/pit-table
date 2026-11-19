# Pit Table — research (2026-11-18)

Goal: Convoke-style webcam table for Flesh and Blood (4 players, Ultimate Pit Fight), shared life totals, hover/click card recognition on remote webcam feeds, password-protected shareable rooms. Own name/branding (no Convoke trademarks/assets).

## Convoke reference (observed in user's logged-in browser)
Lobby `/en/lobby`:
- Hero "Ready to Battle?" + stats row: N tables, N playing, N online players.
- Toolbar: Create Game (primary gradient), Find Match, filters: Preset, All Game Modes, All Tables (open/in progress), All Brackets, All Languages.
- Table cards (4-col grid, dark navy, purple/blue gradient): 2x2 seat grid with avatar initial + name or "OPEN SEAT" chair icon; bracket badge top-right; footer "N viewers" + "x/4"; title, optional description, format chip, language chip; Join button (gradient) or Spectate when full; full tables show elapsed time.
- Create Game modal: Visibility Private/Public segmented; Name (optional, placeholder); Format select; Bracket (required for public); Description textarea; Seat Limit select (4); Language select; Spectators toggle; Allow Spectator Chat toggle; Competitive mode toggle; Password toggle (private only); Advanced: "Use last settings", Server (Auto). Cancel / Create Game.
- In game: overhead webcam of playmat; "Opponents can read and click every card"; card recognition, life tracking.
- Friends dock bottom-right.

## FaB card data
- `@flesh-and-blood/cards@7.3.21` (Fabrary): 5,371 cards, 17,823 printings (unique images 17,823), 5,299 UPF-legal.
- Fields: name, cardIdentifier, pitch, types, typeText, functionalText, life, intellect, defaultImage, printings[{identifier,image,set,treatments,oppositeImage}], legalFormats includes "Ultimate Pit Fight".
- Image URL: `https://content.fabrary.net/cards/{image}.webp` (~230 KB each, ~4 GB all).
- Red/yellow/blue pitch versions often share art → embedding can't separate; disambiguate by sampling pitch-strip color at top of warped card, and let user cycle variants.

## Recognition design
- Owner-side capture: when viewer hovers/clicks a point on player B's tile, request goes to B's browser, which crops its **local full-res camera frame** around the point and uploads to recognizer → much sharper than the compressed WebRTC frame. Fallback: viewer crops received frame.
- Recognizer (Python FastAPI): OpenCV find card quad containing point (contours / minAreaRect, aspect ~0.716), perspective warp to 450x628, DINOv2-small embeddings (full card + art box), cosine top-k over prebuilt index (numpy), pitch color check, return top 5.
- Index built once on PD2 (2 CPU, 14 GB RAM) in background, resumable.

## Infra
- PD2: Docker 29, no host npm (use node image), 163 GB free, tailnet `*.tail80519b.ts.net`.
- Pattern from Pocketplan: source at `C:\Users\dgolb\pit-table`, push to PD2 bare repo, compose on PD2.
- WebRTC mesh (4 peers = 12 streams, fine). STUN public; TURN optional via env (coturn needs router forward — user action).
- getUserMedia needs HTTPS (or localhost) → Tailscale Funnel for public HTTPS URL.
