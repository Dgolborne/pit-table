import asyncio
import json
import os
import sys
import time
from pathlib import Path

BASE = os.environ.get("BASE", "http://localhost:8130")
MODE = os.environ.get("MODE", "full")  # full | mesh (recognizer off, recognition not graded)
CAMDIR = os.environ.get("CAMDIR", "fakecams")
ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "test-results"
MANIFEST_PATH = RESULTS / CAMDIR / "manifest.json"
CARDS_PATH = ROOT / "public" / "data" / "cards.json"


def load_manifest():
    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def load_cards():
    with open(CARDS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def card_name(cards, idx):
    try:
        c = cards[int(idx)]
        return c.get("name", "")
    except Exception:
        return ""


async def wait_until(fn, timeout=30.0, interval=0.25):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if await fn():
                return True
        except Exception:
            pass
        await asyncio.sleep(interval)
    return False


async def main():
    manifest = load_manifest()
    cards = load_cards()

    # Build player list from manifest (player 0..3)
    players = []
    for i in range(4):
        entry = next((m for m in manifest if int(m.get("player", -1)) == i), None)
        name = ["Alice", "Bob", "Cara", "Dan"][i]
        y4m = entry["y4m"] if entry else ""
        cards_list = entry["cards"] if entry else []
        players.append({"name": name, "y4m": y4m, "cards": cards_list})

    # Spectator (no fake video file)
    spectator_name = "Eve"

    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    pw = await async_playwright().start()
    browsers = []
    pages = {}  # name -> page
    errors = {}  # name -> list of error strings
    game_url = None
    alice_pid = None
    pass_ = False

    def make_args(y4m):
        args = [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
        ]
        if y4m:
            args.append(f"--use-file-for-fake-video-capture={y4m}")
        return args

    try:
        # ---------- P0: Alice creates the room ----------
        b = await pw.chromium.launch(headless=True, args=make_args(players[0]["y4m"]))
        browsers.append(b)
        ctx = await b.new_context(viewport={"width": 1400, "height": 900})
        page = await ctx.new_page()
        await unlock(page)
        errors["Alice"] = []

        def _collect_console(msg):
            if msg.type in ("error", "warning"):
                errors["Alice"].append(f"[console:{msg.type}] {msg.text}")

        def _collect_pageerror(err):
            errors["Alice"].append(f"[pageerror] {err}")

        page.on("console", _collect_console)
        page.on("pageerror", _collect_pageerror)

        await page.goto(BASE + "/", wait_until="domcontentloaded")
        await page.click("#btn-create")

        # Name modal (if shown)
        try:
            await page.wait_for_selector("#modal-name:not(.is-hidden)", timeout=3000)
            await page.fill("#name-input", "Alice")
            await page.click("#name-submit")
            await page.wait_for_selector("#modal-name", state="hidden", timeout=5000)
        except Exception:
            pass

        # Create modal
        await page.wait_for_selector("#modal-create:not(.is-hidden)", timeout=10000)
        await page.click('[data-vis="private"]')
        await page.click("#c-has-password + .knob")
        await page.fill("#c-password", "pit123")
        await page.fill("#c-player-name", "Alice")
        await page.click("#c-submit")

        # Wait for navigation to /game/<id> and room visible
        await page.wait_for_url("**/game/**", timeout=30000)
        await page.wait_for_selector("#room:not(.is-hidden)", timeout=30000)
        game_url = page.url
        if MODE == "mesh":
            game_url = game_url + "?norecog=1"
            await page.goto(game_url)
            await page.wait_for_selector("#room:not(.is-hidden)", timeout=30000)
        pages["Alice"] = page

        # Get Alice's pid from her own page (muted video tile)
        alice_pid = await page.evaluate(
            "async () => { for (let i = 0; i < 100 && !(window.__pit && window.__pit.you); i++) await new Promise(r => setTimeout(r, 200)); return window.__pit && window.__pit.you ? window.__pit.you.pid : null; }"
        )

        # ---------- P1..P3: Bob, Cara, Dan join ----------
        for i in range(1, 4):
            p = players[i]
            b = await pw.chromium.launch(headless=True, args=make_args(p["y4m"]))
            browsers.append(b)
            ctx = await b.new_context(viewport={"width": 1400, "height": 900})
            page = await ctx.new_page()
            await unlock(page)
            errors[p["name"]] = []

            def _cc(msg, nm=p["name"]):
                if msg.type in ("error", "warning"):
                    errors[nm].append(f"[console:{msg.type}] {msg.text}")

            def _pe(err, nm=p["name"]):
                errors[nm].append(f"[pageerror] {err}")

            page.on("console", _cc)
            page.on("pageerror", _pe)

            await page.goto(game_url, wait_until="domcontentloaded")
            await page.wait_for_selector("#join-panel:not(.is-hidden)", timeout=30000)
            await page.fill("#jp-name", p["name"])
            # Password field may be hidden; force fill
            try:
                await page.fill("#jp-password", "pit123")
            except Exception:
                pass
            await page.click("#jp-join")
            await page.wait_for_selector("#room:not(.is-hidden)", timeout=30000)
            pages[p["name"]] = page

        # ---------- Spectator Eve (no fake video file) ----------
        b = await pw.chromium.launch(headless=True, args=make_args(""))
        browsers.append(b)
        ctx = await b.new_context(viewport={"width": 1400, "height": 900})
        page = await ctx.new_page()
        await unlock(page)
        errors[spectator_name] = []

        def _cc_s(msg):
            if msg.type in ("error", "warning"):
                errors[spectator_name].append(f"[console:{msg.type}] {msg.text}")

        def _pe_s(err):
            errors[spectator_name].append(f"[pageerror] {err}")

        page.on("console", _cc_s)
        page.on("pageerror", _pe_s)

        await page.goto(game_url, wait_until="domcontentloaded")
        await page.wait_for_selector("#join-panel:not(.is-hidden)", timeout=30000)
        await page.fill("#jp-name", spectator_name)
        try:
            await page.fill("#jp-password", "pit123")
        except Exception:
            pass
        await page.click("#jp-spectate")
        await page.wait_for_selector("#room:not(.is-hidden)", timeout=30000)
        pages[spectator_name] = page

        all_pages = list(pages.values())
        player_names = ["Alice", "Bob", "Cara", "Dan"]

        # ---------- Check A: tiles ----------
        async def tiles_ready():
            for nm in player_names + [spectator_name]:
                count = await pages[nm].evaluate(
                    "() => document.querySelectorAll('#tiles .tile[data-pid]').length"
                )
                if count != 4:
                    return False
            return True

        tiles_ok = await wait_until(tiles_ready, timeout=30.0, interval=1.0)

        # ---------- Check B: video mesh ----------
        async def mesh_ready():
            for nm in player_names + [spectator_name]:
                pg = pages[nm]
                n = await pg.evaluate(
                    "() => Array.from(document.querySelectorAll('#tiles .tile video'))"
                    ".filter(v => v.videoWidth > 16).length"
                )
                if n != 4:
                    return False
            return True

        t0 = time.time()
        mesh_ok = await wait_until(mesh_ready, timeout=150.0, interval=1.0)
        mesh_seconds = round(time.time() - t0, 2)
        mesh_stats = {}
        for nm in player_names + [spectator_name]:
            mesh_stats[nm] = await pages[nm].evaluate(
                "() => ({me: window.__pit?.you?.pid?.slice(0,6), stats: (window.__pit?.mesh?.stats() || []).map(s => [s.pid.slice(0,6), s.state, s.initiator]),"
                " vids: Array.from(document.querySelectorAll('#tiles .tile video')).map(v => v.videoWidth)})"
            )

        # ---------- Check C: shared life ----------
        life_ok = False
        try:
            bob_page = pages["Bob"]
            alice_page = pages["Alice"]

            # Click life-minus 3 times on Alice's tile from Bob's page
            for _ in range(3):
                await bob_page.click(f'.tile[data-pid="{alice_pid}"] .life-minus')
                await asyncio.sleep(0.5)

            async def alice_life_is(val):
                for nm in player_names + [spectator_name]:
                    pg = pages[nm]
                    txt = await pg.evaluate(
                        "(pid) => { const el = document.querySelector('.tile[data-pid=\"' + pid + '\"] .life-value'); return el ? el.textContent.trim() : null; }",
                        alice_pid,
                    )
                    if txt != val:
                        return False
                return True

            life_ok = await wait_until(lambda: alice_life_is("17"), timeout=30.0, interval=0.5)

            # Shift+click life-plus once on Cara's page for Alice -> 22
            cara_page = pages["Cara"]
            await cara_page.click(
                f'.tile[data-pid="{alice_pid}"] .life-plus', modifiers=["Shift"]
            )
            life_ok = life_ok and await wait_until(
                lambda: alice_life_is("22"), timeout=30.0, interval=0.5
            )
        except Exception as e:
            print(f"Life check error: {e}")
            life_ok = False

        life_snapshot = {}
        for nm in player_names + [spectator_name]:
            life_snapshot[nm] = await pages[nm].evaluate(
                "(pid) => { const el = document.querySelector('.tile[data-pid=\"' + pid + '\"] .life-value'); const S = window.__pit; return [el ? el.textContent : null, S.seq, S.lastHb ? Date.now() - S.lastHb : null, S.lastHbErr || '', (S.seats.find(x => x.pid === pid) || {}).life]; }", alice_pid)
        # ---------- Check D: hero ----------
        hero_ok = False
        try:
            dan_page = pages["Dan"]
            await dan_page.click("#btn-hero")
            await dan_page.wait_for_selector("#modal-hero:not(.is-hidden)", timeout=10000)
            await dan_page.fill("#hero-search", "Kano")
            await asyncio.sleep(1.0)
            await dan_page.click("#hero-results li")

            # Get Dan's pid from his own page
            dan_pid = await dan_page.evaluate(
                "async () => { for (let i = 0; i < 100 && !(window.__pit && window.__pit.you); i++) await new Promise(r => setTimeout(r, 200)); return window.__pit && window.__pit.you ? window.__pit.you.pid : null; }"
            )

            async def hero_shown():
                for nm in player_names + [spectator_name]:
                    pg = pages[nm]
                    txt = await pg.evaluate(
                        "(pid) => { const el = document.querySelector('.tile[data-pid=\"' + pid + '\"] .hero-chip'); return el ? el.textContent : null; }",
                        dan_pid,
                    )
                    if not txt or "Kano" not in txt:
                        return False
                return True

            hero_ok = await wait_until(hero_shown, timeout=30.0, interval=0.5)
        except Exception as e:
            print(f"Hero check error: {e}")
            hero_ok = False

        # ---------- Check E: recognition ----------
        if MODE == "mesh":
            raise_skip = True
        recog_hits = 0
        recog_total = 0
        recog_details = []

        try:
            # Wait for recognition ready on Alice and Bob pages
            async def recog_ready(nm):
                pg = pages[nm]
                txt = await pg.evaluate(
                    "() => { const el = document.querySelector('#recog-status'); "
                    "return el ? el.textContent : ''; }"
                )
                return "ready" in (txt or "").lower()

            if MODE == "mesh":
                raise RuntimeError("recognition skipped in mesh mode")
            alice_ready = await wait_until(lambda: recog_ready("Alice"), timeout=240.0, interval=2.0)
            bob_ready = await wait_until(lambda: recog_ready("Bob"), timeout=240.0, interval=2.0)

            if not (alice_ready and bob_ready):
                print(f"Recognition not ready: alice={alice_ready}, bob={bob_ready}")

            # Helper to compute hover point on a tile video
            async def hover_card(pg, tile_pid, nx, ny):
                # Clicking a small spotlight-side tile only makes it large: spotlight it first.
                if await pg.evaluate("(pid) => { const t = document.querySelector(`.tile[data-pid=\"${pid}\"]`); if (t && t.closest('#tiles.has-focus') && !t.classList.contains('is-focus')) { t.querySelector('.tile-focus')?.click(); return true; } return false; }", tile_pid):
                    await asyncio.sleep(0.8)
                info = await pg.evaluate(
                    """(pid) => {
                        const tile = document.querySelector('.tile[data-pid="' + pid + '"]');
                        if (!tile) return null;
                        const v = tile.querySelector('video');
                        if (!v) return null;
                        const rect = v.getBoundingClientRect();
                        const vw = v.videoWidth, vh = v.videoHeight;
                        if (!vw || !vh) return null;
                        // object-fit: contain
                        const scale = Math.min(rect.width / vw, rect.height / vh);
                        const cw = vw * scale, ch = vh * scale;
                        const offX = (rect.width - cw) / 2;
                        const offY = (rect.height - ch) / 2;
                        return { left: rect.left, top: rect.top, cw: cw, ch: ch, offX: offX, offY: offY };
                    }""",
                    tile_pid,
                )
                if not info:
                    return False, None
                x = info["left"] + info["offX"] + nx * info["cw"]
                y = info["top"] + info["offY"] + ny * info["ch"]
                await pg.evaluate("() => { const n = document.querySelector('#preview-name'); if (n) n.textContent = ''; }")
                await pg.mouse.click(x, y)  # cards are only guessed on click

                async def hover_shown():
                    shown = await pg.evaluate(
                        "() => !document.querySelector('#preview-card')?.classList.contains('is-hidden')"
                    )
                    name = await pg.evaluate(
                        "() => { const el = document.querySelector('#preview-name'); "
                        "return el ? el.textContent.trim() : ''; }"
                    )
                    return bool(shown) and bool(name)

                ok = await wait_until(hover_shown, timeout=30.0, interval=0.3)
                name = ""
                if ok:
                    name = await pg.evaluate(
                        "() => { const el = document.querySelector('#preview-name'); "
                        "return el ? el.textContent.trim() : ''; }"
                    )
                # Move mouse away
                await pg.mouse.move(5, 5)
                await asyncio.sleep(0.4)
                return ok, name

            # Alice's cards on Bob's page (remote recognition)
            alice_entry = next((m for m in manifest if int(m.get("player", -1)) == 0), None)
            if alice_entry:
                bob_page = pages["Bob"]
                for card in alice_entry["cards"]:
                    expected = card_name(cards, card["cardIndex"])
                    recog_total += 1
                    ok, got = await hover_card(bob_page, alice_pid, card["nx"], card["ny"])
                    hit = ok and (got == expected)
                    if hit:
                        recog_hits += 1
                    recog_details.append(
                        {
                            "player": "Alice",
                            "cardIndex": card["cardIndex"],
                            "expected": expected,
                            "got": got or "",
                            "hit": hit,
                        }
                    )

            # Bob's own tile card 0 (local recognition)
            bob_entry = next((m for m in manifest if int(m.get("player", -1)) == 1), None)
            if bob_entry and bob_entry["cards"]:
                bob_page = pages["Bob"]
                bob_pid = await bob_page.evaluate(
                    "() => { const v = document.querySelector('.tile video[muted]'); "
                    "return v ? v.closest('.tile').dataset.pid : null; }"
                )
                card = bob_entry["cards"][0]
                expected = card_name(cards, card["cardIndex"])
                recog_total += 1
                ok, got = await hover_card(bob_page, bob_pid, card["nx"], card["ny"])
                hit = ok and (got == expected)
                if hit:
                    recog_hits += 1
                recog_details.append(
                    {
                        "player": "Bob",
                        "cardIndex": card["cardIndex"],
                        "expected": expected,
                        "got": got or "",
                        "hit": hit,
                    }
                )
        except Exception as e:
            print(f"Recognition check error: {e}")

        # ---------- Screenshots ----------
        RESULTS.mkdir(parents=True, exist_ok=True)
        for nm in player_names + [spectator_name]:
            pg = pages[nm]
            try:
                await pg.screenshot(path=str(RESULTS / f"room_{nm}.png"))
            except Exception as e:
                print(f"Screenshot error for {nm}: {e}")

        # ---------- Result ----------
        pass_ = (
            tiles_ok
            and mesh_ok
            and life_ok
            and hero_ok
            and (MODE == "mesh" or recog_hits >= recog_total - 1)
        )

        result = {
            "pass": pass_,
            "checks": {
                "tiles": tiles_ok,
                "mesh": mesh_ok,
                "life": life_ok,
                "hero": hero_ok,
                "recognition": {
                    "hits": recog_hits,
                    "total": recog_total,
                    "details": recog_details,
                },
            },
            "meshSeconds": mesh_seconds,
            "meshStats": mesh_stats,
            "lifeSnapshot": life_snapshot,
            "alicePid": alice_pid,
            "errors": {nm: errs[:20] for nm, errs in errors.items()},
        }

        out_path = RESULTS / "e2e_room.json"
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(result, f, indent=2)

        print(json.dumps(result, indent=2))

    finally:
        for b in browsers:
            try:
                await b.close()
            except Exception:
                pass
        await pw.stop()

    sys.exit(0 if pass_ else 1)


if __name__ == "__main__":
    asyncio.run(main())
