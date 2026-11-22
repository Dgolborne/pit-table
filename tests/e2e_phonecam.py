"""E2E phone-cam test: two players (one desktop + one phone), camera-only view on the phone, full-table toggle, and console-error hygiene.

Run from the repo root on PD2 with the Playwright venv. Writes screenshots to test-results/phonecam/.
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
OUT = Path("test-results/phonecam")
CAM = json.loads(Path("test-results/fakecams/manifest.json").read_text())[0]["y4m"]


def http_json(method, url, payload=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


async def open_player(pw, game_id, pid, name, token, viewport, mobile, query, user_agent=None):
    args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-video-capture={CAM}",
    ]
    b = await pw.chromium.launch(args=args)
    ctx_kwargs = dict(
        viewport=viewport,
        is_mobile=mobile,
        has_touch=mobile,
        permissions=["camera", "microphone"],
    )
    if user_agent:
        ctx_kwargs["user_agent"] = user_agent
    ctx = await b.new_context(**ctx_kwargs)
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
    await p.goto(f"{BASE}/game/{game_id}?norecog=1{query}", wait_until="domcontentloaded")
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

    prefix = "pPhc"
    pa = prefix + secrets.token_hex(10)  # Desk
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
    j2 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pp, "name": "Phone"})

    checks = {}
    notes = {}
    browsers = []

    async with async_playwright() as pw:
        bd, desk, err_d = await open_player(
            pw, g["id"], pa, "Desk", g["token"], {"width": 1400, "height": 900}, False, ""
        )
        bp, phone, err_p = await open_player(
            pw,
            g["id"],
            pp,
            "Phone",
            j2["token"],
            {"width": 844, "height": 390},
            True,
            "",
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        )
        browsers.extend([bd, bp])

        # Wait for the phone's own video to be playing and for Desk to see both tiles.
        deadline = asyncio.get_event_loop().time() + 90
        while asyncio.get_event_loop().time() < deadline:
            try:
                vw = await phone.locator(".tile.is-self video").evaluate("el => el.videoWidth || 0")
                desk_n = await desk.locator(".tile[data-pid]").count()
                if vw > 16 and desk_n == 2:
                    break
            except Exception:
                pass
            await asyncio.sleep(1)

        # ---- 1. phoneCamClass ----
        try:
            phone_cls = await phone.evaluate("document.documentElement.classList.contains('phone-cam')")
            desk_cls = await desk.evaluate("document.documentElement.classList.contains('phone-cam')")
            checks["phoneCamClass"] = bool(phone_cls) and not desk_cls
        except Exception as e:
            checks["phoneCamClass"] = False
            notes["phoneCamClass"] = str(e)

        # ---- 2. onlyOwnTile ----
        try:
            desk_tile_visible = await phone.locator(f'.tile[data-pid="{pa}"]').is_visible()
            own_tile_visible = await phone.locator(".tile.is-self").is_visible()
            checks["onlyOwnTile"] = (not desk_tile_visible) and own_tile_visible
        except Exception as e:
            checks["onlyOwnTile"] = False
            notes["onlyOwnTile"] = str(e)

        # ---- 3. setupControlsVisible ----
        try:
            ids = ["#controls", "#btn-calibrate", "#btn-pitchspot", "#sel-camera", "#sel-mic", "#ctl-mic", "#ctl-cam", "#btn-phonecam"]
            ok = True
            for sel in ids:
                if not await phone.locator(sel).is_visible():
                    ok = False
                    break
            checks["setupControlsVisible"] = ok
        except Exception as e:
            checks["setupControlsVisible"] = False
            notes["setupControlsVisible"] = str(e)

        # ---- 4. noRecognitionUi ----
        try:
            ids = ["#sidebar", "#recog-status", "#mobile-tabs", "#btn-hero", "#btn-end-turn"]
            ok = True
            for sel in ids:
                if await phone.locator(sel).is_visible():
                    ok = False
                    break
            checks["noRecognitionUi"] = ok
        except Exception as e:
            checks["noRecognitionUi"] = False
            notes["noRecognitionUi"] = str(e)

        # ---- 5. landscapeSideControls ----
        try:
            cbb = await phone.locator("#controls").bounding_box()
            tbb = await phone.locator("#tiles").bounding_box()
            ok = bool(cbb and tbb) and (cbb["x"] >= tbb["x"] + tbb["width"] - 2) and (tbb["width"] > 400)
            checks["landscapeSideControls"] = ok
        except Exception as e:
            checks["landscapeSideControls"] = False
            notes["landscapeSideControls"] = str(e)

        await phone.screenshot(path=str(OUT / "landscape.png"))

        # ---- 6. tapFocusRing ----
        try:
            vbb = await phone.locator(".tile.is-self video").bounding_box()
            cx = vbb["x"] + vbb["width"] / 2
            cy = vbb["y"] + vbb["height"] / 2
            await phone.mouse.click(cx, cy)
            await asyncio.sleep(0.5)
            ring_count = await phone.locator(".tile.is-self .focus-ring").count()
            preview_hidden = await phone.evaluate("document.querySelector('#preview-card')?.classList.contains('is-hidden')")
            checks["tapFocusRing"] = ring_count >= 1 and bool(preview_hidden)
        except Exception as e:
            checks["tapFocusRing"] = False
            notes["tapFocusRing"] = str(e)

        # ---- 7. portraitControlsBelow ----
        try:
            await phone.set_viewport_size({"width": 390, "height": 844})
            await asyncio.sleep(1.2)
            cbb = await phone.locator("#controls").bounding_box()
            tbb = await phone.locator("#tiles").bounding_box()
            ok = bool(cbb and tbb) and (cbb["y"] >= tbb["y"] + tbb["height"] - 2)
            checks["portraitControlsBelow"] = ok
        except Exception as e:
            checks["portraitControlsBelow"] = False
            notes["portraitControlsBelow"] = str(e)

        await phone.screenshot(path=str(OUT / "portrait.png"))

        # ---- 8. deskHoverNoGuess ----
        try:
            vbb = await desk.locator(f'.tile[data-pid="{pp}"] video').bounding_box()
            cx = vbb["x"] + vbb["width"] / 2
            cy = vbb["y"] + vbb["height"] / 2
            await desk.mouse.move(cx, cy)
            await desk.mouse.move(cx + 3, cy + 3)
            await asyncio.sleep(1.5)
            hover_show = await desk.evaluate("document.querySelector('#hover-card')?.classList.contains('show')")
            checks["deskHoverNoGuess"] = not hover_show
        except Exception as e:
            checks["deskHoverNoGuess"] = False
            notes["deskHoverNoGuess"] = str(e)

        # ---- 9. fullTableToggle ----
        try:
            await phone.locator("#btn-phonecam").click()
            await phone.wait_for_load_state("domcontentloaded")
            await asyncio.sleep(3)
            phone_cls = await phone.evaluate("document.documentElement.classList.contains('phone-cam')")
            desk_tile_count = await phone.locator(f'.tile[data-pid="{pa}"]').count()
            checks["fullTableToggle"] = (not phone_cls) and desk_tile_count == 1
        except Exception as e:
            checks["fullTableToggle"] = False
            notes["fullTableToggle"] = str(e)

        # ---- 10. noConsoleErrors ----
        try:
            all_errors = err_d + err_p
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
