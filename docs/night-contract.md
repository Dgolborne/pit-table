# Pit Table — conventions for new front-end code (context for every build task)

- Plain ES modules in `public/js/`, served as-is. No build step, no npm imports, no frameworks, no TypeScript.
- Import helpers from `./api.js`: `api(method, path, body, token)`, `escapeHtml(s)`, `cardImg(imageId)`,
  `pitchClass(pitch)`, `searchCards(cards, q, {limit})`, `normalize(s)`.
- NEVER put untrusted text into innerHTML without `escapeHtml`. Player names, chat, notes, card text and anything
  received over the WebRTC data channel are untrusted. Prefer `textContent` / `document.createElement`.
- Every message received from another player is validated before use: check `typeof`, `Number.isFinite`,
  clamp numbers to their range, cap string lengths and array lengths; drop the message silently when invalid.
- Styling: Bulma 1.0 classes first (`button`, `is-small`, `tag`, `box`, `modal`, `field`, `control`, `input`,
  `is-hidden`, `buttons has-addons`, `notification`). Site classes: `pt-panel` (dark card), `pt-chip` (pill),
  `pt-muted` (grey text), `btn-grad` (primary gradient button), `btn-ghost` (outline button), `ctrl` (round
  icon button in the bottom control bar), `pitch-dot` + `pitchClass(p)`.
- Theme CSS variables (dark theme): `--bg`, `--panel`, `--panel-2`, `--line`, `--text`, `--muted`, `--grad`,
  `--accent1`, `--accent2`, `--ok`, `--warn`, `--danger`. Pitch colours: red `#ef4444`, yellow `#eab308`, blue `#3b82f6`.
- New CSS goes in `public/css/features.css` (already linked after app.css). Prefix classes per feature.
- Icons: `<i data-lucide="name"></i>` then call `window.lucide?.createIcons()`.
- Touch + mouse: use pointer events. Buttons at least 36 px high on touch screens.
- Respect `prefers-reduced-motion`.
- Tests read `data-*` attributes and stable ids; keep the ones named in the task exactly.
- Code style: 2 spaces, single quotes, semicolons, JSDoc on every exported function, functions under 50 lines,
  named constants instead of magic numbers, errors handled (no empty catch without a comment).
