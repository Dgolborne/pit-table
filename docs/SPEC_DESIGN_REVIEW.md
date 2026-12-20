# SPEC: Pit Table design-review capture + local Qwen vision review

## 1. `tests/design_capture.py` (Playwright async, Python, run on PD2 from the repo root)
Env: `BASE` (default `https://pit-table-demo.vercel.app`), `OUT` (default `test-results/design`).
Reuse `tests/e2e_common.py` (`http_json`, `make_pid`, `wait`) and copy the `open_player` pattern from `tests/e2e_digital.py` (fake camera flags, localStorage pid/name/token, then `/game/<id>`). No site gate on the demo.

Two device profiles, each run fully:
- `phone`: viewport 390x844, `is_mobile=True`, `has_touch=True`, `device_scale_factor=2`, Chrome Android user agent.
- `desktop`: viewport 1440x900, scale 1.

Screens per profile (file `OUT/<profile>_<nn>_<name>.png`, viewport shots unless noted):
1. `01_lobby` home page `/` after network idle, plus `01b_lobby_full` (full_page=True).
2. `02_create` after clicking `#btn-create` (dialog open).
3. Digital game: create via API with `"mode": "digital"`, seatLimit 2, format "Blitz", host "Digi", join "Cam"; open both players in this profile. On the host: `03_digital_empty` once `#dtable:not(.is-hidden) [data-dtp="deck"]` shows; load precon "Rhinar Blitz" exactly as e2e_digital does (`[data-dtp="deck"]`, `#dk-modal.is-active`, `#dk-search`, first `.dk-item`, wait `#dk-load` enabled, click), screenshot `04_deck_modal` while the modal is open; after load click `[data-dtp="drawup"]` and shoot `05_digital_hand`; click the first `.dtp-hand .dtp-card` and shoot `06_card_menu`; press Escape. Shoot the opponent page as `07_digital_opponent`.
4. Webcam game: create a normal game (no mode) seatLimit 2, two players with the fake camera; when `#room` exists and both tiles show, shoot host `08_webcam_room` and `08b_webcam_full` (full_page=True).
Every step in try/except: on failure write `OUT/<profile>_<nn>_<name>.error.txt` and continue. Close all browsers at the end. Print one line per file written. Timeouts ≤ 60 s per wait.

## 2. `tests/design_review_vision.py` (stdlib only)
Args: `--shots DIR` (default `test-results/design`), `--url` (default `http://192.168.1.20:11434/v1/chat/completions`), `--out` (default `docs/design-review-<YYYY-MM-DD>.md`).
For each PNG (sorted), for each of two reviewers, POST an OpenAI-style chat request with the image as a `data:image/png;base64,...` `image_url` part plus text. `model: "local"`, `temperature: 0.3`, `max_tokens: 900`, timeout 300 s. One image per request.
- Reviewer A, "visual designer": alignment, spacing, overlap, clipping, consistent sizing of buttons, visual hierarchy, colour/contrast.
- Reviewer B, "mobile UX designer": tap-target size (≥ 44 px), thumb reach, overlapping or hidden controls, text that wraps badly, things off-screen, desktop space use.
Prompt context for both: "Pit Table is a web app for playing a card game (Flesh and Blood) over webcams or on a digital table. The screenshot is from <profile: phone 390x844 | desktop 1440x900>, screen <name>." Ask for at most 6 concrete findings, each one line: `[high|medium|low] what is wrong, where on screen - specific CSS-level fix`, then `VERDICT: ship | fix first`. Be adversarial; no praise.
Write markdown: `# Pit Table design review (<date>)`, then per screenshot `## <file>` with `### Reviewer A` / `### Reviewer B` and the raw answers. End with a section `## All high findings` listing every line containing `[high]` with its file. Print progress lines. Handle HTTP errors per call (record the error text, continue).
