"""E2E digital card table test.

Run from the repo root on PD2 with the Playwright venv. Writes screenshots to test-results/digital/.
"""
import asyncio
import json
import secrets
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, "tests")
from playwright.async_api import async_playwright  # noqa: E402
from gate_unlock import unlock  # noqa: E402

BASE = "http://localhost:8130"
OUT = Path("test-results/digital")
CAM = json.loads(Path("test-results/fakecams/manifest.json").read_text())[0]["y4m"]


def http_json(method, url, payload=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


async def open_player(pw, game_id, pid, name, token, args, viewport, mobile, perms):
    b = await pw.chromium.launch(args=args)
    ctx = await b.new_context(viewport=viewport, is_mobile=mobile, has_touch=mobile, permissions=perms)
    p = await ctx.new_page()
    errors = []

    def _on_console(msg):
        if msg.type == "error":
            errors.append(msg.text)

    p.on("console", _on_console)
    await unlock(p)
    await p.goto(BASE + "/", wait_until="domcontentloaded")
    await p.evaluate(
        "([pid,name,k,t]) => { localStorage.setItem('pit:pid',pid); localStorage.setItem('pit:name',name); localStorage.setItem(k,t); }",
        [pid, name, f"pit:tok:{game_id}", token],
    )
    await p.goto(f"{BASE}/game/{game_id}?norecog=1", wait_until="domcontentloaded")
    return b, p, errors


async def main():
    OUT.mkdir(parents=True, exist_ok=True)

    prefix = "pDig"
    pa = prefix + secrets.token_hex(10)  # Digi (host)
    pb = prefix + secrets.token_hex(10)  # Cam
    pc = prefix + secrets.token_hex(10)  # Watch (spectator)

    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Blitz",
            "language": "English",
            "visibility": "private",
            "seatLimit": 2,
            "playerName": "Digi",
            "pid": pa,
            "mode": "digital",
        },
    )
    ta = g["token"]

    j1 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pb, "name": "Cam", "as": "player"})
    tb = j1["token"]

    # Start game (ignore errors)
    try:
        http_json("POST", f"{BASE}/api/games/{g['id']}/action", {"type": "start"}, token=ta)
    except Exception:
        pass

    fake = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-video-capture={CAM}",
    ]

    checks = {}
    notes = {}
    browsers = []
    played_name = None

    async with async_playwright() as pw:
        ba, A, err_a = await open_player(
            pw, g["id"], pa, "Digi", ta, fake, {"width": 1400, "height": 900}, False, ["camera", "microphone"]
        )
        bb, B, err_b = await open_player(
            pw, g["id"], pb, "Cam", tb, fake, {"width": 1400, "height": 900}, False, ["camera", "microphone"]
        )
        browsers.extend([ba, bb])

        # ---- 3. panelShown ----
        try:
            await A.wait_for_selector('#dtable:not(.is-hidden) [data-dtp="deck"]', timeout=30000)
            checks["panelShown"] = True
        except Exception as e:
            checks["panelShown"] = False
            notes["panelShown"] = str(e)

        # ---- 4. noCameraPrompt ----
        try:
            val = await A.evaluate(
                "pid => !document.querySelector('.tile[data-pid=\"'+pid+'\"] video')",
                pa,
            )
            checks["noCameraPrompt"] = bool(val)
        except Exception as e:
            checks["noCameraPrompt"] = False
            notes["noCameraPrompt"] = str(e)

        # ---- 5. Load precon on A ----
        try:
            await A.click('[data-dtp="deck"]')
            await A.wait_for_selector("#dk-modal.is-active", timeout=10000)
            await A.fill("#dk-search", "Rhinar Blitz")
            await A.wait_for_selector(".dk-item:first-child:has-text('Rhinar')", timeout=10000)  # search filter applied
            await A.locator(".dk-item").first.click()
            # wait until '#dk-load' is enabled
            for _ in range(40):
                if await A.locator("#dk-load").is_enabled():
                    break
                await asyncio.sleep(0.25)
            await A.click("#dk-load")
            checks["deckLoaded"] = False
            try:
                await A.wait_for_selector(".dtp-hand", timeout=15000)
                await A.wait_for_selector('[data-dtp="drawup"]', timeout=15000)
                checks["deckLoaded"] = True
            except Exception as e2:
                notes["deckLoaded"] = str(e2)
        except Exception as e:
            checks["deckLoaded"] = False
            notes["deckLoaded"] = str(e)

        # ---- 5b. matLaidOut: gear in its mat slots, open zones start empty ----
        try:
            gear = await A.evaluate("""() => {
                const q = (s) => document.querySelectorAll('#dtable ' + s).length;
                return { hero: q('.fm-hero .fm-hero-card'), weapon: q('.fm-wl .dt-card'), head: q('.fm-head .dt-card'), chest: q('.fm-chest .dt-card'),
                         arms: q('.fm-arms .dt-card'), legs: q('.fm-legs .dt-card'), pitch: q('.fm-pitch .dt-card'), grave: q('.fm-grave .dt-card'),
                         chain: q('.fm-chain .dt-card'), arsenal: q('.fm-arsenal .dt-card'), deckLabel: !!document.querySelector('#dtable .fm-deck .fm-n') };
            }""")
            notes["matLaidOut"] = gear
            checks["matLaidOut"] = (gear["hero"] == 1 and gear["weapon"] >= 1 and gear["head"] >= 1 and gear["chest"] >= 1 and gear["arms"] >= 1
                                    and gear["legs"] >= 1 and gear["pitch"] == 0 and gear["grave"] == 0 and gear["chain"] == 0 and gear["arsenal"] == 0 and gear["deckLabel"])
        except Exception as e:
            checks["matLaidOut"] = False
            notes["matLaidOut"] = str(e)

        # ---- 6. openingHand ----
        try:
            await A.click('[data-dtp="drawup"]')
            for _ in range(40):
                n = await A.locator(".dtp-hand .dtp-card").count()
                if n >= 4:
                    break
                await asyncio.sleep(0.25)
            n = await A.locator(".dtp-hand .dtp-card").count()
            checks["openingHand"] = n >= 4
            if not checks["openingHand"]:
                notes["openingHand"] = f"hand count={n}"
        except Exception as e:
            checks["openingHand"] = False
            notes["openingHand"] = str(e)

        # ---- 7. Play a card by DRAG ----
        try:
            first_card = A.locator(".dtp-hand .dtp-card").first
            played_name = await first_card.locator("img").get_attribute("alt") or ""
            await first_card.scroll_into_view_if_needed()
            cb = await first_card.bounding_box()
            ab = await A.locator("#dtable .fm-arena").bounding_box()
            sx, sy = cb["x"] + cb["width"] / 2, cb["y"] + cb["height"] / 2
            ex, ey = ab["x"] + ab["width"] / 2, ab["y"] + ab["height"] / 2
            await A.mouse.move(sx, sy)
            await A.mouse.down()
            for i in range(1, 11):
                await A.mouse.move(sx + (ex - sx) * i / 10, sy + (ey - sy) * i / 10)
            await A.mouse.up()
            checks["playToArena"] = False
            try:
                for _ in range(20):
                    n = await A.locator("#dtable .fm-arena .dtp-card").count()
                    if n == 1:
                        checks["playToArena"] = True
                        break
                    await asyncio.sleep(0.25)
            except Exception as e2:
                notes["playToArena"] = str(e2)
        except Exception as e:
            checks["playToArena"] = False
            notes["playToArena"] = str(e)

        # ---- 8. remoteSeesPlay ----
        try:
            await B.wait_for_function(
                "pid => { const el = document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm-arena .dt-card img'); return !!el && (el.alt || '') === window.__played; }",
                arg=pa,
                timeout=25000,
            ) if False else None
            # Use a simpler approach: poll
            ok = False
            deadline = asyncio.get_event_loop().time() + 25
            while asyncio.get_event_loop().time() < deadline:
                try:
                    alt = await B.evaluate(
                        "pid => { const el = document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm-arena .dt-card img'); return el ? (el.alt || '') : null; }",
                        pa,
                    )
                    if alt == played_name:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["remoteSeesPlay"] = ok
            if not ok:
                notes["remoteSeesPlay"] = f"expected alt={played_name!r}"
        except Exception as e:
            checks["remoteSeesPlay"] = False
            notes["remoteSeesPlay"] = str(e)

        # ---- 9. Pitch by menu ----
        try:
            await A.locator(".dtp-hand .dtp-card").first.click()
            await A.wait_for_selector(".dtp-menu", timeout=10000)
            await A.locator(".dtp-menu button", has_text="Pitch").click()
            checks["pitchZone"] = False
            try:
                for _ in range(20):
                    n = await A.locator('[data-zone="pitch"] .dtp-card').count()
                    if n == 1:
                        checks["pitchZone"] = True
                        break
                    await asyncio.sleep(0.25)
            except Exception as e2:
                notes["pitchZone"] = str(e2)

            # remoteSeesPitch
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                try:
                    n = await B.locator(f'.tile[data-pid="{pa}"] .fm-pitch .dt-card').count()
                    if n >= 1:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["remoteSeesPitch"] = ok
            if not ok:
                notes["remoteSeesPitch"] = "no pitch card seen on B"

            # pitchTracker
            gen_val = None
            deadline = asyncio.get_event_loop().time() + 15
            while asyncio.get_event_loop().time() < deadline:
                try:
                    state = http_json("GET", f"{BASE}/api/games/{g['id']}/state", token=tb)
                    seats = state.get("seats") or []
                    for s in seats:
                        if s.get("pid") == pa:
                            gen = (s.get("pitch") or {}).get("gen")
                            if isinstance(gen, int) and gen > 0:
                                gen_val = gen
                                break
                    if gen_val is not None:
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["pitchTracker"] = gen_val is not None
            notes["pitchTracker"] = f"pitch.gen={gen_val}"
        except Exception as e:
            checks["pitchZone"] = checks.get("pitchZone", False)
            checks["remoteSeesPitch"] = checks.get("remoteSeesPitch", False)
            checks["pitchTracker"] = checks.get("pitchTracker", False)
            notes["pitch"] = str(e)

        # ---- 9b. Mat colour: A picks red, own mat is solid colour (no texture), B's mirror shows red ----
        try:
            await A.locator('.dtp-mat[data-dtp-mat="red"]').click()
            own = await A.evaluate("() => { const el = document.querySelector('#dtable .fm'); const cs = getComputedStyle(el); return { mat: el.dataset.mat, img: cs.backgroundImage, bg: cs.backgroundColor }; }")
            checks["matColourOwn"] = own.get("mat") == "red" and own.get("img") == "none" and own.get("bg") == "rgb(90, 31, 34)"
            notes["matColourOwn"] = str(own)
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                try:
                    m = await B.evaluate("pid => document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm')?.dataset.mat || null", pa)
                    if m == "red":
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["remoteSeesMatColour"] = ok
            if not ok:
                notes["remoteSeesMatColour"] = "B mirror mat not red"
        except Exception as e:
            checks["matColourOwn"] = checks.get("matColourOwn", False)
            checks["remoteSeesMatColour"] = False
            notes["matColour"] = str(e)

        # ---- 10. Arsenal face down ----
        try:
            await A.locator(".dtp-hand .dtp-card").first.click()
            await A.wait_for_selector(".dtp-menu", timeout=10000)
            await A.locator(".dtp-menu button", has_text="Arsenal (face down)").click()

            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                try:
                    exists = await B.evaluate(
                        "pid => { const el = document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm-arsenal .dt-card.is-back'); return !!el && !el.querySelector('img'); }",
                        pa,
                    )
                    if exists:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["arsenalHidden"] = ok
            if not ok:
                notes["arsenalHidden"] = "no face-down arsenal card on B"
            await B.screenshot(path=str(OUT / "b_view.png"))
        except Exception as e:
            checks["arsenalHidden"] = False
            notes["arsenalHidden"] = str(e)

        # ---- 10b. Combat chain: play, opponent sees it, close chain -> graveyard ----
        try:
            await A.locator(".dtp-hand .dtp-card").first.click()
            await A.wait_for_selector(".dtp-menu", timeout=10000)
            await A.locator(".dtp-menu button", has_text="Combat chain").click()
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                if await B.locator(f'.tile[data-pid="{pa}"] .fm-chain .dt-card').count() >= 1:
                    ok = True
                    break
                await asyncio.sleep(0.5)
            checks["chainSeen"] = ok
            await A.click('[data-dtp="closechain"]')
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                n_chain = await B.locator(f'.tile[data-pid="{pa}"] .fm-chain .dt-card').count()
                n_grave = await B.locator(f'.tile[data-pid="{pa}"] .fm-grave .dt-card').count()
                if n_chain == 0 and n_grave >= 1:
                    ok = True
                    break
                await asyncio.sleep(0.5)
            checks["closeChainToGraveyard"] = ok
        except Exception as e:
            checks["chainSeen"] = checks.get("chainSeen", False)
            checks["closeChainToGraveyard"] = False
            notes["chain"] = str(e)

        # ---- 11. logLine ----
        try:
            found = False
            deadline = asyncio.get_event_loop().time() + 10
            while asyncio.get_event_loop().time() < deadline:
                try:
                    state = http_json("GET", f"{BASE}/api/games/{g['id']}/state", token=tb)
                    log = state.get("log") or []
                    for entry in log:
                        if entry.get("kind") == "play" and "plays" in (entry.get("text") or ""):
                            found = True
                            break
                    if found:
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["logLine"] = found
            if not found:
                notes["logLine"] = "no play log entry containing 'plays'"
        except Exception as e:
            checks["logLine"] = False
            notes["logLine"] = str(e)

        # ---- 12. Spectator joins mid-game ----
        try:
            j3 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pc, "name": "Watch", "as": "spectator"})
            tc = j3["token"]
            bc, C, err_c = await open_player(
                pw, g["id"], pc, "Watch", tc, fake, {"width": 1280, "height": 800}, False, ["camera", "microphone"]
            )
            browsers.append(bc)

            ok = False
            deadline = asyncio.get_event_loop().time() + 30
            while asyncio.get_event_loop().time() < deadline:
                try:
                    alt = await C.evaluate(
                        "pid => { const el = document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm-arena .dt-card img'); return el ? (el.alt || '') : null; }",
                        pa,
                    )
                    if alt == played_name:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["spectatorSnapshot"] = ok
            if not ok:
                notes["spectatorSnapshot"] = f"expected alt={played_name!r}"
        except Exception as e:
            checks["spectatorSnapshot"] = False
            notes["spectatorSnapshot"] = str(e)

        # ---- 13. restoreAfterReload ----
        try:
            await A.reload()
            await A.wait_for_selector("#dtable:not(.is-hidden)", timeout=20000)
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                try:
                    n = await A.locator("#dtable .fm-arena .dtp-card").count()
                    if n == 1:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["restoreAfterReload"] = ok
            if not ok:
                notes["restoreAfterReload"] = "arena card count != 1 after reload"
            await A.screenshot(path=str(OUT / "a_desktop.png"))
        except Exception as e:
            checks["restoreAfterReload"] = False
            notes["restoreAfterReload"] = str(e)

        # ---- 14. Paste import UI ----
        try:
            await A.click('[data-dtp="deck"]')
            await A.wait_for_selector("#dk-modal.is-active", timeout=10000)
            await A.locator('li[data-dk-tab="paste"]').click()
            paste_text = (
                "Hero: Rhinar, Reckless Rampage\n"
                "Weapons: Bone Basher\n"
                "(3) Wrecker Romp (red)\n"
                "2x Pack Hunt (yellow)\n"
                "Not A Real Card (red)"
            )
            await A.fill("#dk-text", paste_text)
            await asyncio.sleep(0.6)

            load_enabled = await A.locator("#dk-load").is_enabled()
            summary = await A.locator("#dk-summary").inner_text()
            checks["pasteParsed"] = load_enabled and "Deck 5" in summary and "Not A Real Card" in summary
            if not checks["pasteParsed"]:
                notes["pasteParsed"] = f"enabled={load_enabled} summary={summary!r}"

            await A.keyboard.press("Escape")
            for _ in range(20):
                cls = await A.locator("#dk-modal").get_attribute("class") or ""
                if "is-active" not in cls:
                    break
                await asyncio.sleep(0.1)
            cls = await A.locator("#dk-modal").get_attribute("class") or ""
            checks["modalCloses"] = "is-active" not in cls
            if not checks["modalCloses"]:
                notes["modalCloses"] = f"class={cls!r}"
        except Exception as e:
            checks["pasteParsed"] = False
            checks["modalCloses"] = False
            notes["pasteImport"] = str(e)

        # ---- 14a. Card zoom stays fully on screen (hand at bottom/right edge, remote mirror) ----
        try:
            for _ in range(3):
                await A.locator('[data-dtp="draw"]').first.click()
                await asyncio.sleep(0.2)
            hand = A.locator(".dtp-hand .dtp-card")
            n = await hand.count()
            last = hand.nth(n - 1)
            await last.scroll_into_view_if_needed()
            await last.hover()
            await asyncio.sleep(0.4)
            zr = await A.evaluate("""() => { const el = document.querySelector('#dtp-preview.is-on');
                if (!el) return null; const r = el.getBoundingClientRect();
                return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight }; }""")
            checks["handZoomInView"] = bool(zr) and zr["l"] >= 0 and zr["t"] >= 0 and zr["r"] <= zr["w"] and zr["b"] <= zr["h"] and (zr["b"] - zr["t"]) > 150
            notes["handZoomInView"] = str(zr)
            await A.mouse.move(5, 5)
            mc = B.locator(f'.tile[data-pid="{pa}"] .dt-mirror .dt-card img').first
            await mc.hover()
            await asyncio.sleep(0.4)
            mr = await B.evaluate("""() => { const el = document.querySelector('#dt-zoom-mirror.is-on');
                if (!el) return null; const r = el.getBoundingClientRect();
                return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight }; }""")
            checks["mirrorZoomInView"] = bool(mr) and mr["l"] >= 0 and mr["t"] >= 0 and mr["r"] <= mr["w"] and mr["b"] <= mr["h"] and (mr["b"] - mr["t"]) > 150
            notes["mirrorZoomInView"] = str(mr)
            await B.mouse.move(5, 5)
        except Exception as e:
            checks["handZoomInView"] = checks.get("handZoomInView", False)
            checks["mirrorZoomInView"] = checks.get("mirrorZoomInView", False)
            notes["zoom"] = str(e)

        # ---- 14b. Fabrary export paste (exact list), loadout on the mat, My decks, official precon list ----
        try:
            mort = open("tests/fixtures/mortimer-armory.txt", encoding="utf-8").read()
            await A.locator('[data-dtp="deck"]').first.click()
            await A.wait_for_selector("#dk-modal.is-active", timeout=10000)
            await A.locator('li[data-dk-tab="paste"]').click()
            await A.fill("#dk-text", mort)
            await asyncio.sleep(0.8)
            summary = await A.locator("#dk-summary").inner_text()
            checks["fabraryExportParsed"] = "Dr. Mortimer" in summary and "Deck 60 cards" in summary and "Unknown" not in summary
            notes["fabraryExportParsed"] = summary[:300]
            await A.click("#dk-load")
            await asyncio.sleep(1.0)
            mat = await A.evaluate("""() => { const q = s => document.querySelectorAll('#dtable ' + s).length;
                const id = s => document.querySelector('#dtable ' + s + ' .dt-card img')?.alt || null;
                return { wl: id('.fm-wl'), wr: id('.fm-wr'), head: q('.fm-head .dt-card'), chest: q('.fm-chest .dt-card'),
                         arms: q('.fm-arms .dt-card'), legs: q('.fm-legs .dt-card'),
                         deck: document.querySelector('#dtable .fm-deck .fm-n')?.textContent || null }; }""")
            checks["exactDeckOnMat"] = (mat.get("wl") == "Humour Plunge" and mat.get("wr") == "Humour Plunge"
                                        and mat.get("head") == 1 and mat.get("chest") == 1 and mat.get("arms") == 1
                                        and mat.get("legs") == 1 and mat.get("deck") == "60")
            notes["exactDeckOnMat"] = str(mat)
            ok = False
            deadline = asyncio.get_event_loop().time() + 20
            while asyncio.get_event_loop().time() < deadline:
                hid = await B.evaluate("pid => document.querySelector('.tile[data-pid=\"'+pid+'\"] .fm-hero .dt-card')?.dataset.id || null", pa)
                if hid and "mortimer" in hid:
                    ok = True
                    break
                await asyncio.sleep(0.5)
            checks["remoteSeesNewHero"] = ok
            await A.locator('[data-dtp="deck"]').first.click()
            await A.wait_for_selector("#dk-modal.is-active", timeout=10000)
            await A.locator('li[data-dk-tab="mydecks"]').click()
            await asyncio.sleep(0.3)
            mine = await A.locator("#dk-mydecks-list").inner_text()
            checks["myDecksSaved"] = "Armory Deck: Dr. Mortimer" in mine
            notes["myDecksSaved"] = mine[:200]
            await A.locator('li[data-dk-tab="precon"]').click()
            await A.fill("#dk-search", "Mortimer")
            await asyncio.sleep(0.8)
            await A.locator("#dk-list .dk-item").first.click()
            await asyncio.sleep(0.5)
            psum = await A.locator("#dk-summary").inner_text()
            checks["officialPreconList"] = "Official deck list" in psum and "Deck 60 cards" in psum
            notes["officialPreconList"] = psum[:300]
            await A.keyboard.press("Escape")
            await asyncio.sleep(0.3)
        except Exception as e:
            for k in ("fabraryExportParsed", "exactDeckOnMat", "remoteSeesNewHero", "myDecksSaved", "officialPreconList"):
                checks[k] = checks.get(k, False)
            notes["fabraryExport"] = str(e)

        # ---- 15. Phone layout ----
        try:
            await A.set_viewport_size({"width": 390, "height": 844})
            await asyncio.sleep(0.8)
            sw_ok = await A.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
            checks["phoneNoHScroll"] = bool(sw_ok)

            ok_btns = True
            for i in range(await A.locator(".dtp-bar .button").count()):
                btn = A.locator(".dtp-bar .button").nth(i)
                if not await btn.is_visible():
                    continue
                h = await btn.evaluate("el => el.offsetHeight")
                if h < 40:
                    ok_btns = False
                    break
            checks["phoneButtons"] = ok_btns
            if not ok_btns:
                notes["phoneButtons"] = "some .dtp-bar .button height < 40"
            await A.screenshot(path=str(OUT / "a_phone.png"))
        except Exception as e:
            checks["phoneNoHScroll"] = False
            checks["phoneButtons"] = False
            notes["phoneLayout"] = str(e)

        # ---- 16. noConsoleErrors ----
        try:
            all_errors = err_a + err_b
            filtered = [
                e for e in all_errors
                if "favicon" not in e and "ERR_NAME_NOT_RESOLVED" not in e and "content.fabrary.net" not in e
            ]
            checks["noConsoleErrors"] = len(filtered) == 0
            if filtered:
                notes["noConsoleErrors"] = "; ".join(filtered[:5])
        except Exception as e:
            checks["noConsoleErrors"] = False
            notes["noConsoleErrors"] = str(e)

    # Close all browsers in finally
    for b in browsers:
        try:
            await b.close()
        except Exception:
            pass

    result = {
        "pass": all(checks.values()),
        "checks": checks,
        "notes": notes,
    }
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["pass"] else 1)


asyncio.run(main())
