"""E2E layout test: three players (two desktops + one phone), side column tiles, focus/spotlight behavior, button sizing, and console-error hygiene.

Run from the repo root on PD2 with the Playwright venv. Writes screenshots to test-results/layout/.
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
OUT = Path("test-results/layout")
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
    await p.goto(f"{BASE}/game/{game_id}?norecog=1&phonecam=0", wait_until="domcontentloaded")  # full-table view; camera-only view is e2e_phonecam.py
    return b, p, errors


async def _wait_tiles(page, pid, count=3, timeout=90):
    """Poll until `count` occupied tiles are present and each remote video has width > 16."""
    deadline = asyncio.get_event_loop().time() + timeout
    while asyncio.get_event_loop().time() < deadline:
        try:
            n = await page.locator(".tile[data-pid]").count()
            if n == count:
                ok = True
                for i in range(n):
                    v = page.locator(".tile[data-pid] video").nth(i)
                    w = await v.evaluate("el => el.videoWidth || 0")
                    if w <= 16:
                        ok = False
                        break
                if ok:
                    return True
        except Exception:
            pass
        await asyncio.sleep(1)
    return False


async def main():
    OUT.mkdir(parents=True, exist_ok=True)

    prefix = "pLay"
    pa = prefix + secrets.token_hex(10)  # Desk
    pl = prefix + secrets.token_hex(10)  # Lap
    pp = prefix + secrets.token_hex(10)  # Phone

    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Ultimate Pit Fight",
            "language": "English",
            "visibility": "private",
            "seatLimit": 4,
            "playerName": "Desk",
            "pid": pa,
        },
    )
    j1 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pl, "name": "Lap"})
    j2 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pp, "name": "Phone"})

    fake = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-video-capture={CAM}",
    ]

    checks = {}
    notes = {}
    browsers = []

    async with async_playwright() as pw:
        bd, desk, err_d = await open_player(
            pw, g["id"], pa, "Desk", g["token"], fake, {"width": 1400, "height": 900}, False, ["camera", "microphone"]
        )
        bl, lap, err_l = await open_player(
            pw, g["id"], pl, "Lap", j1["token"], fake, {"width": 1400, "height": 900}, False, ["camera", "microphone"]
        )
        bp, phone, err_p = await open_player(
            pw, g["id"], pp, "Phone", j2["token"], fake, {"width": 390, "height": 844}, True, ["camera", "microphone"]
        )
        browsers.extend([bd, bl, bp])

        # Wait for all three tiles to be occupied with video on the Desk page.
        await _wait_tiles(desk, pa, count=3, timeout=90)

        # ---- 1. chooseHeroShown ----
        try:
            own_tile = desk.locator(f'.tile[data-pid="{pa}"]')
            hero = own_tile.locator(".hero-choose")
            hero_visible = await hero.is_visible()
            lap_tile = desk.locator(f'.tile[data-pid="{pl}"]')
            lap_has_hero = (await lap_tile.locator(".hero-choose").count()) > 0
            checks["chooseHeroShown"] = hero_visible and not lap_has_hero
        except Exception as e:
            checks["chooseHeroShown"] = False
            notes["chooseHeroShown"] = str(e)

        # ---- 1b. Hero picker lists adult (40 life) and young heroes; picking an adult sets life 40 ----
        try:
            await desk.locator(f'.tile[data-pid="{pa}"] .hero-choose').click()
            await desk.wait_for_selector("#modal-hero.is-active", timeout=5000)
            n_all = await desk.locator("#hero-results li").count()
            tags = await desk.evaluate("[...document.querySelectorAll('#hero-results li .tag')].map(t => t.textContent.trim())")
            await desk.locator("#hero-search").fill("Dorinthea")
            await asyncio.sleep(0.4)
            names = await desk.evaluate("[...document.querySelectorAll('#hero-results li')].map(li => li.textContent)")
            has_both = any("Dorinthea Ironsong" in t and "Adult" in t and "40" in t for t in names) and any("Young" in t and "20" in t for t in names)
            await desk.locator("#hero-results li", has_text="Dorinthea Ironsong").first.click()
            ok_hero = False
            for _ in range(20):
                strip = await desk.locator(f'.tile[data-pid="{pa}"] .tile-hero').inner_text()
                life = (await desk.locator(f'.tile[data-pid="{pa}"] .life-value').inner_text()).strip()
                if "Dorinthea Ironsong" in strip and life == "40":
                    ok_hero = True
                    break
                await asyncio.sleep(0.5)
            checks["heroPickerAdults"] = n_all > 100 and "Adult" in tags and "Young" in tags and has_both and ok_hero
            if not checks["heroPickerAdults"]:
                notes["heroPickerAdults"] = f"n_all={n_all} has_both={has_both} ok_hero={ok_hero}"
        except Exception as e:
            checks["heroPickerAdults"] = False
            notes["heroPickerAdults"] = str(e)

        # ---- 2. focusButtonsSized ----
        try:
            ok_desk = True
            for i in range(await desk.locator(".tile[data-pid] .tile-focus").count()):
                bb = await desk.locator(".tile[data-pid] .tile-focus").nth(i).bounding_box()
                if not bb or bb["width"] < 32 or bb["height"] < 32:
                    ok_desk = False
                    break

            ok_phone = True
            for i in range(await phone.locator(".tile-focus").count()):
                loc = phone.locator(".tile-focus").nth(i)
                if not await loc.is_visible():
                    continue
                bb = await loc.bounding_box()
                if not bb or bb["width"] < 36 or bb["height"] < 36:
                    ok_phone = False
                    break

            checks["focusButtonsSized"] = ok_desk and ok_phone
        except Exception as e:
            checks["focusButtonsSized"] = False
            notes["focusButtonsSized"] = str(e)

        # ---- 3a. Desktop default: spotlight on, others stacked left at 4:3 ----
        tgt = pl
        try:
            cls0 = await desk.locator("#tiles").get_attribute("class") or ""
            cur = await desk.evaluate("() => document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null")
            shapes = await desk.evaluate("() => [...document.querySelectorAll('#tiles.has-focus .tile[data-pid]:not(.is-focus)')].map(t => { const r = t.getBoundingClientRect(); return r.width / Math.max(1, r.height); })")
            checks["deskDefaultSpotlight"] = "has-focus" in cls0 and cur is not None
            checks["sideTilesNormalShape"] = len(shapes) >= 1 and all(1.2 <= s <= 1.45 for s in shapes)
            notes["deskDefault"] = f"focus={cur} shapes={shapes}"
            others = await desk.evaluate("() => [...document.querySelectorAll('#tiles .tile[data-pid]:not(.is-focus)')].map(t => t.dataset.pid)")
            tgt = pl if pl in others else (others[0] if others else pl)
            # click the body of a small tile: it becomes the large one
            await desk.locator(f'.tile[data-pid="{tgt}"]').click(position={"x": 30, "y": 60})
            await asyncio.sleep(0.5)
            now = await desk.evaluate("() => document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null")
            checks["clickSmallTileFocuses"] = now == tgt
            notes["clickSmallTileFocuses"] = f"tgt={tgt} now={now}"
        except Exception as e:
            checks["deskDefaultSpotlight"] = checks.get("deskDefaultSpotlight", False)
            checks["sideTilesNormalShape"] = checks.get("sideTilesNormalShape", False)
            checks["clickSmallTileFocuses"] = False
            notes["deskDefault"] = str(e)

        # ---- 3. Desktop spotlight ----
        try:
            if await desk.evaluate("() => document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null") != tgt:
                await desk.locator(f'.tile[data-pid="{tgt}"] .tile-focus').click()
                await asyncio.sleep(0.5)

            tiles_el = desk.locator("#tiles")
            has_focus = "has-focus" in (await tiles_el.get_attribute("class")) or False

            focused_bb = await desk.locator(f'.tile[data-pid="{tgt}"]').bounding_box()
            other_boxes = []
            for i in range(await desk.locator(".tile[data-pid]").count()):
                t = desk.locator(".tile[data-pid]").nth(i)
                pid_attr = await t.get_attribute("data-pid")
                if pid_attr == tgt:
                    continue
                bb = await t.bounding_box()
                if bb:
                    other_boxes.append(bb)

            width_ok = True
            x_same = True
            right_of = True
            if focused_bb and len(other_boxes) >= 2:
                for ob in other_boxes:
                    if focused_bb["width"] < 2.5 * ob["width"]:
                        width_ok = False
                if abs(other_boxes[0]["x"] - other_boxes[1]["x"]) >= 4:
                    x_same = False
                for ob in other_boxes:
                    if not (ob["x"] + ob["width"] < focused_bb["x"] + 2):
                        right_of = False  # now means: others are LEFT of the spotlight

            checks["deskFocusLayout"] = has_focus and width_ok and x_same and right_of
            await desk.screenshot(path=str(OUT / "desk_focus.png"))
        except Exception as e:
            checks["deskFocusLayout"] = False
            notes["deskFocusLayout"] = str(e)

        # focusPersistsReload
        try:
            game_url = f"{BASE}/game/{g['id']}?norecog=1"
            await desk.goto(game_url, wait_until="domcontentloaded")
            await _wait_tiles(desk, pa, count=3, timeout=60)

            tiles_el2 = desk.locator("#tiles")
            has_focus2 = "has-focus" in (await tiles_el2.get_attribute("class")) or False
            focus_pid = await desk.locator(".tile.is-focus").get_attribute("data-pid")
            checks["focusPersistsReload"] = has_focus2 and focus_pid == tgt
        except Exception as e:
            checks["focusPersistsReload"] = False
            notes["focusPersistsReload"] = str(e)

        # deskUnfocus
        try:
            await desk.locator(f'.tile[data-pid="{tgt}"] .tile-focus').click()
            await asyncio.sleep(0.5)
            tiles_el3 = desk.locator("#tiles")
            cls3 = await tiles_el3.get_attribute("class") or ""
            checks["deskUnfocus"] = "has-focus" not in cls3
        except Exception as e:
            checks["deskUnfocus"] = False
            notes["deskUnfocus"] = str(e)

        # ---- 4. Phone spotlight ----
        try:
            await phone.click('#mobile-tabs [data-mtab="table"]')
            await asyncio.sleep(0.5)
            auto_cls = await phone.locator("#tiles").get_attribute("class") or ""
            auto_pid = await phone.evaluate("document.querySelector('.tile.is-focus')?.dataset.pid || null")
            checks["phoneAutoFocus"] = "has-focus" in auto_cls and auto_pid == pa
            await phone.locator(f'.tile[data-pid="{pl}"] .tile-focus').click()
            await asyncio.sleep(0.5)

            focused_bb = await phone.locator(f'.tile[data-pid="{pl}"]').bounding_box()
            other_boxes = []
            for i in range(await phone.locator(".tile[data-pid]").count()):
                t = phone.locator(".tile[data-pid]").nth(i)
                pid_attr = await t.get_attribute("data-pid")
                if pid_attr == pl:
                    continue
                bb = await t.bounding_box()
                if bb:
                    other_boxes.append(bb)

            width_ok = focused_bb and (focused_bb["width"] >= 0.9 * 390 - 20)
            below_ok = True
            side_by_side = True
            if len(other_boxes) >= 2:
                for ob in other_boxes:
                    if not (ob["y"] >= focused_bb["y"] + focused_bb["height"] - 2):
                        below_ok = False
                if abs(other_boxes[0]["y"] - other_boxes[1]["y"]) >= 4:
                    side_by_side = False

            checks["phoneFocusLayout"] = bool(width_ok and below_ok and side_by_side)
        except Exception as e:
            checks["phoneFocusLayout"] = False
            notes["phoneFocusLayout"] = str(e)

        # phoneNoHScroll
        try:
            sw = await phone.evaluate("document.documentElement.scrollWidth")
            iw = await phone.evaluate("window.innerWidth")
            checks["phoneNoHScroll"] = sw <= iw + 1
            await phone.screenshot(path=str(OUT / "phone_focus.png"))
        except Exception as e:
            checks["phoneNoHScroll"] = False
            notes["phoneNoHScroll"] = str(e)

        # ---- 5. phoneButtonsMin ----
        try:
            await phone.click('#mobile-tabs [data-mtab="me"]')
            await asyncio.sleep(0.5)
            ok = True
            for i in range(await phone.locator("#controls button").count()):
                btn = phone.locator("#controls button").nth(i)
                if not await btn.is_visible():
                    continue
                bb = await btn.bounding_box()
                if not bb or bb["height"] < 40:
                    ok = False
                    break
            checks["phoneButtonsMin"] = ok
            await phone.screenshot(path=str(OUT / "phone_me.png"))
        except Exception as e:
            checks["phoneButtonsMin"] = False
            notes["phoneButtonsMin"] = str(e)

        # ---- 5b. Landscape phone: auto spotlight, left column, drawer with controls ----
        try:
            bls, land, err_ls = await open_player(
                pw, g["id"], pp, "Phone", j2["token"], fake, {"width": 844, "height": 390}, True, ["camera", "microphone"]
            )
            browsers.append(bls)
            await _wait_tiles(land, pp, count=3, timeout=90)
            await asyncio.sleep(1)
            cls = await land.locator("#tiles").get_attribute("class") or ""
            fpid = await land.evaluate("document.querySelector('.tile.is-focus')?.dataset.pid || null")
            fbb = await land.locator(".tile.is-focus").bounding_box() if fpid else None
            others = []
            for i in range(await land.locator(".tile[data-pid]").count()):
                t = land.locator(".tile[data-pid]").nth(i)
                if await t.get_attribute("data-pid") == fpid:
                    continue
                bb = await t.bounding_box()
                if bb:
                    others.append(bb)
            left_ok = bool(fbb) and len(others) == 2 and all(o["x"] + o["width"] < fbb["x"] + 2 for o in others)
            fits = bool(fbb) and fbb["y"] + fbb["height"] <= 390 + 1
            checks["landscapeSpotlight"] = "has-focus" in cls and left_ok and fits
            await land.screenshot(path=str(OUT / "landscape.png"))
            await land.locator("#drawer-toggle").click()
            await asyncio.sleep(0.6)
            open_cls = await land.locator("#room").get_attribute("class") or ""
            sbb = await land.locator("#sidebar").bounding_box()
            has_controls = await land.evaluate("!!document.querySelector('#sidebar #controls')")
            checks["landscapeDrawer"] = "drawer-open" in open_cls and bool(sbb) and sbb["x"] < 844 - 100 and has_controls
            await land.screenshot(path=str(OUT / "landscape_drawer.png"))
            err_p.extend(err_ls)
        except Exception as e:
            checks["landscapeSpotlight"] = checks.get("landscapeSpotlight", False)
            checks["landscapeDrawer"] = False
            notes["landscape"] = str(e)

        # ---- 6. noConsoleErrors ----
        try:
            all_errors = err_d + err_l + err_p
            filtered = [e for e in all_errors if "favicon" not in e and "Failed to load resource" not in e]
            checks["noConsoleErrors"] = len(filtered) == 0
            if filtered:
                notes["noConsoleErrors"] = "; ".join(filtered[:5])
        except Exception as e:
            checks["noConsoleErrors"] = False
            notes["noConsoleErrors"] = str(e)

    # Close browsers in finally (already inside async with, but close explicitly for safety)
    for b in browsers:
        try:
            await b.close()
        except Exception:
            pass

    result = {
        "pass": all(checks.values()),
        "checks": checks,
        "game_id": g["id"],
    }
    if notes:
        result["notes"] = notes
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["pass"] else 1)


asyncio.run(main())
