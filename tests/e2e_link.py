"""E2E link test: a desktop player links to a phone player's seat, shares controls, and unlinks.

Run from the repo root on PD2 with the Playwright venv. Writes screenshots to test-results/link/.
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
OUT = Path("test-results/link")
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


async def confirm_yes(page, timeout=15):
    deadline = asyncio.get_event_loop().time() + timeout
    while asyncio.get_event_loop().time() < deadline:
        try:
            btn = page.locator(".share-ask .share-yes")
            if await btn.is_visible():
                await btn.click()
                return True
        except Exception:
            pass
        await asyncio.sleep(0.5)
    return False


async def click_norm(page, pid, nx, ny):
    box = await page.locator(f'.tile[data-pid="{pid}"] video').bounding_box()
    vw, vh = await page.locator(f'.tile[data-pid="{pid}"] video').evaluate("el => [el.videoWidth || 0, el.videoHeight || 0]")
    w, h = box["width"], box["height"]
    scale = min(w / vw, h / vh) if vw and vh else 1.0
    disp_w = vw * scale
    disp_h = vh * scale
    off_x = (w - disp_w) / 2
    off_y = (h - disp_h) / 2
    cx = box["x"] + off_x + nx * disp_w
    cy = box["y"] + off_y + ny * disp_h
    await page.mouse.click(cx, cy)


async def main():
    OUT.mkdir(parents=True, exist_ok=True)

    prefix = "pLnk"
    pp = prefix + secrets.token_hex(10)  # Phone
    po = prefix + secrets.token_hex(10)  # Other
    pd = prefix + secrets.token_hex(10)  # Desk

    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Ultimate Pit Fight",
            "language": "English",
            "visibility": "private",
            "seatLimit": 4,
            "playerName": "Phone",
            "pid": pp,
        },
    )
    jo = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": po, "name": "Other"})
    jd = http_json(
        "POST",
        f"{BASE}/api/games/{g['id']}/join",
        {"pid": pd, "name": "Desk", "as": "spectator"},
    )

    checks = {}
    notes = {}
    browsers = []

    async with async_playwright() as pw:
        bp, phone, err_p = await open_player(
            pw,
            g["id"],
            pp,
            "Phone",
            g["token"],
            {"width": 844, "height": 390},
            True,
            "",
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        )
        bo, other, err_o = await open_player(
            pw, g["id"], po, "Other", jo["token"], {"width": 1400, "height": 900}, False, ""
        )
        bd, desk, err_d = await open_player(
            pw, g["id"], pd, "Desk", jd["token"], {"width": 1400, "height": 900}, False, ""
        )
        browsers.extend([bp, bo, bd])

        # Wait until Desk and Other both see the phone's video playing.
        deadline = asyncio.get_event_loop().time() + 90
        while asyncio.get_event_loop().time() < deadline:
            try:
                vw_d = await desk.locator(f'.tile[data-pid="{pp}"] video').evaluate("el => el.videoWidth || 0")
                vw_o = await other.locator(f'.tile[data-pid="{pp}"] video').evaluate("el => el.videoWidth || 0")
                if vw_d > 16 and vw_o > 16:
                    break
            except Exception:
                pass
            await asyncio.sleep(1)

        # ---- 1. linkRequestApproved ----
        try:
            await desk.locator(f'.tile[data-pid="{pp}"] .name-chip').click()
            ok_d = await confirm_yes(desk)
            deadline = asyncio.get_event_loop().time() + 20
            prompt_seen = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    txt = await phone.locator(".share-ask").inner_text()
                    if "wants to control your seat" in txt:
                        prompt_seen = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            ok_p = await confirm_yes(phone)
            deadline = asyncio.get_event_loop().time() + 20
            linked_pid = None
            while asyncio.get_event_loop().time() < deadline:
                try:
                    linked_pid = await desk.evaluate("() => window.__pit && window.__pit.linked && window.__pit.linked.pid")
                    if linked_pid == pp:
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["linkRequestApproved"] = bool(ok_d and prompt_seen and ok_p and linked_pid == pp)
        except Exception as e:
            checks["linkRequestApproved"] = False
            notes["linkRequestApproved"] = str(e)

        # ---- 2. linkedIdentity ----
        try:
            you_pid = await desk.evaluate("() => window.__pit.you.pid")
            me_pid = await desk.evaluate("() => window.__pit.mePid")
            ls_val = await desk.evaluate(f"() => localStorage.getItem('pit:link:{g['id']}')")
            checks["linkedIdentity"] = (you_pid == pp) and (me_pid == pd) and (ls_val is not None)
        except Exception as e:
            checks["linkedIdentity"] = False
            notes["linkedIdentity"] = str(e)

        # ---- 3. linkedSeesPhoneVideo ----
        try:
            deadline = asyncio.get_event_loop().time() + 60
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    vw = await desk.locator(f'.tile.is-self[data-pid="{pp}"] video').evaluate("el => el.videoWidth || 0")
                    if vw > 16:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(1)
            checks["linkedSeesPhoneVideo"] = ok
        except Exception as e:
            checks["linkedSeesPhoneVideo"] = False
            notes["linkedSeesPhoneVideo"] = str(e)

        await desk.screenshot(path=str(OUT / "desk-linked.png"))

        # ---- 3b. linkedNoCamControls: camera/mic controls are hidden on the linked computer ----
        try:
            vis = [await desk.locator(sel).is_visible() for sel in ("#ctl-mic", "#ctl-cam", "#sel-camera", "#sel-mic", "#ctl-rotate")]
            checks["linkedNoCamControls"] = not any(vis)
            if any(vis):
                notes["linkedNoCamControls"] = str(vis)
        except Exception as e:
            checks["linkedNoCamControls"] = False
            notes["linkedNoCamControls"] = str(e)

        # ---- 4. linkedLifeChange ----
        try:
            before = await phone.evaluate(f"() => {{ const s = window.__pit.seats; for (const k in s) if (s[k].pid === '{pp}') return s[k].life; return null; }}")
            # Spotlight the linked seat on Desk (default spotlight is the other player).
            dt = desk.locator(f'.tile[data-pid="{pp}"]')
            if not await dt.evaluate("el => el.classList.contains('is-focus')"):
                await dt.locator(".tile-focus").click()
                await asyncio.sleep(0.5)
            await desk.locator(f'.tile[data-pid="{pp}"] .life-plus').click()
            deadline = asyncio.get_event_loop().time() + 15
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    after = await other.evaluate(f"() => {{ const s = window.__pit.seats; for (const k in s) if (s[k].pid === '{pp}') return s[k].life; return null; }}")
                    if before is not None and after == before + 1:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["linkedLifeChange"] = ok
        except Exception as e:
            checks["linkedLifeChange"] = False
            notes["linkedLifeChange"] = str(e)

        # ---- 5. remoteCalibrate ----
        try:
            tile = other.locator(f'.tile[data-pid="{pp}"]')
            # Manual spotlight pick (a default spotlight would toggle back to the grid on first click).
            if await tile.evaluate("el => el.classList.contains('is-focus')"):
                await tile.locator(".tile-focus").click()
                await asyncio.sleep(0.4)
            await tile.locator(".tile-focus").click()
            await asyncio.sleep(0.5)
            await other.evaluate("() => localStorage.removeItem('pit:mat')")
            await other.locator("#btn-calibrate").click()
            # 4-corner calibration (TL, TR, BR, BL) of an angled mat: far edge narrower
            for cx, cy in ((0.25, 0.2), (0.75, 0.2), (0.85, 0.8), (0.15, 0.8)):
                await click_norm(other, pp, cx, cy)
            deadline = asyncio.get_event_loop().time() + 10
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    mat = await phone.evaluate("() => window.__pit.turnsUI.mat")
                    other_ls = await other.evaluate("() => localStorage.getItem('pit:mat')")
                    if isinstance(mat, dict) and isinstance(mat.get("quad"), list) and len(mat["quad"]) == 4:
                        tl0 = mat["tl"][0]
                        if 0.15 <= tl0 <= 0.35 and abs(mat["quad"][3][0] - 0.15) < 0.05 and other_ls is None:
                            ok = True
                            break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["remoteCalibrate"] = ok
        except Exception as e:
            checks["remoteCalibrate"] = False
            notes["remoteCalibrate"] = str(e)

        # ---- 5b. calibCancel: a half-done calibration can be cancelled with the banner button, then the spotlight button works again ----
        try:
            await other.locator("#btn-calibrate").click()
            await click_norm(other, pp, 0.25, 0.2)
            n1 = await other.locator(".calib-banner").count()
            await other.locator(".calib-banner .calib-cancel").click()
            await asyncio.sleep(0.3)
            n2 = await other.locator(".calib-banner").count() + await other.locator(".calib-dot").count()
            before = await other.evaluate("() => window.__pit.focusPid")
            await other.locator(f'.tile[data-pid="{pp}"] .tile-focus').click()
            await asyncio.sleep(0.3)
            after = await other.evaluate("() => window.__pit.focusPid")
            checks["calibCancel"] = n1 == 1 and n2 == 0 and before != after
        except Exception as e:
            checks["calibCancel"] = False
            notes["calibCancel"] = str(e)

        # ---- 6. linkedPitchSpot ----
        try:
            await desk.locator("#btn-pitchspot").click()
            await click_norm(desk, pp, 0.47, 0.55)  # top card corners: centre (0.5, 0.6), width 0.06
            await click_norm(desk, pp, 0.53, 0.65)
            deadline = asyncio.get_event_loop().time() + 10
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    ps = await phone.evaluate("() => window.__pit.turnsUI.pitchSpot")
                    if isinstance(ps, list) and len(ps) == 3 and 0.5 <= ps[1] <= 0.7 and 0.04 <= ps[2] <= 0.08:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["linkedPitchSpot"] = ok
        except Exception as e:
            checks["linkedPitchSpot"] = False
            notes["linkedPitchSpot"] = str(e)

        # ---- 7. unlink ----
        try:
            await desk.locator(f'.tile[data-pid="{pp}"] .name-chip').click()
            ok_d = await confirm_yes(desk)
            deadline = asyncio.get_event_loop().time() + 20
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    role = await desk.evaluate("() => window.__pit && window.__pit.you && window.__pit.you.role")
                    ls_val = await desk.evaluate(f"() => localStorage.getItem('pit:link:{g['id']}')")
                    if role == "spectator" and ls_val is None:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["unlink"] = bool(ok_d and ok)
        except Exception as e:
            checks["unlink"] = False
            notes["unlink"] = str(e)

        # ---- 7b. seatCodeLink: Desk (spectator again) enters the code shown on the phone ----
        try:
            txt = (await phone.locator("#btn-seatcode span").inner_text()).strip()
            code = txt.split()[-1]
            await desk.locator("#btn-usecode").click()
            await desk.locator(".share-ask input").fill(code.lower())
            await desk.locator(".share-ask .share-yes").click()
            deadline = asyncio.get_event_loop().time() + 20
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    lp = await desk.evaluate("() => window.__pit && window.__pit.linked && window.__pit.linked.pid")
                    if lp == pp and await desk.evaluate("() => window.__pit.you && window.__pit.you.pid") == pp:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["seatCodeLink"] = ok and len(code) == 6
        except Exception as e:
            checks["seatCodeLink"] = False
            notes["seatCodeLink"] = str(e)

        # ---- 7c. kickPlayer: Other kicks the phone seat; phone returns to the join screen, Desk (linked) unlinks ----
        try:
            await other.locator(f'.tile[data-pid="{pp}"] .kick-btn').click()
            ok_k = await confirm_yes(other)
            deadline = asyncio.get_event_loop().time() + 25
            ok = False
            while asyncio.get_event_loop().time() < deadline:
                try:
                    gone = await other.evaluate(f"() => !(window.__pit.seats || []).some(s => s.pid === '{pp}')")
                    jp = await phone.evaluate("() => !document.querySelector('#join-panel')?.classList.contains('is-hidden')")
                    dl = await desk.evaluate(f"() => localStorage.getItem('pit:link:{g['id']}')")
                    if gone and jp and dl is None:
                        ok = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)
            checks["kickPlayer"] = bool(ok_k and ok)
        except Exception as e:
            checks["kickPlayer"] = False
            notes["kickPlayer"] = str(e)

        # ---- 8. noConsoleErrors ----
        try:
            all_errors = err_d + err_o + err_p
            filtered = [e for e in all_errors if "favicon" not in e and "Failed to load resource" not in e and "net::ERR" not in e]
            checks["noConsoleErrors"] = len(filtered) == 0
            if filtered:
                notes["noConsoleErrors"] = "; ".join(filtered[:5])
        except Exception as e:
            checks["noConsoleErrors"] = False
            notes["noConsoleErrors"] = str(e)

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
