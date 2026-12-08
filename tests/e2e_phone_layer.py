"""E2E test: overlay must not interfere with phone camera-only view, and phone must still show what others draw."""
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
OUT = Path("test-results")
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


async def main():
    OUT.mkdir(parents=True, exist_ok=True)

    prefix = "pPhl"
    pd = prefix + secrets.token_hex(10)  # Dana (desktop)
    pp = prefix + secrets.token_hex(10)  # Phil (phone)

    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Ultimate Pit Fight",
            "language": "English",
            "visibility": "private",
            "seatLimit": 4,
            "playerName": "Dana",
            "pid": pd,
        },
    )
    j2 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pp, "name": "Phil"})

    checks = {}
    details = {}
    browsers = []
    page_errors = []

    async with async_playwright() as pw:
        bd, desk, err_d = await open_player(
            pw, g["id"], pd, "Dana", g["token"], {"width": 1400, "height": 900}, False, ""
        )
        bp, phone, err_p = await open_player(
            pw,
            g["id"],
            pp,
            "Phil",
            j2["token"],
            {"width": 844, "height": 390},
            True,
            "",
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        )
        browsers.extend([bd, bp])

        phone.on("pageerror", lambda exc: page_errors.append(str(exc)))

        # Wait for both rooms ready (seats.length === 2) and phone has class phone-cam
        deadline = asyncio.get_event_loop().time() + 90
        while asyncio.get_event_loop().time() < deadline:
            try:
                seats_d = await desk.evaluate("() => window.__pit && window.__pit.seats && window.__pit.seats.length")
                seats_p = await phone.evaluate("() => window.__pit && window.__pit.seats && window.__pit.seats.length")
                phone_cam = await phone.evaluate("() => document.documentElement.classList.contains('phone-cam')")
                if seats_d == 2 and seats_p == 2 and phone_cam:
                    break
            except Exception:
                pass
            await asyncio.sleep(1)

        deadline = asyncio.get_event_loop().time() + 30
        while asyncio.get_event_loop().time() < deadline:
            try:
                if await phone.evaluate("() => !!document.querySelector('.tile.is-self .tl-layer')"):
                    break
            except Exception:
                pass
            await asyncio.sleep(0.5)
        details["phoneTiles"] = await phone.evaluate("() => [...document.querySelectorAll('.tile')].map(t => t.className + ' | layer=' + !!t.querySelector('.tl-layer'))")

        # ---- phoneHasLayer ----
        try:
            has_layer = await phone.evaluate("() => !!document.querySelector('.tile.is-self .tl-layer')")
            checks["phoneHasLayer"] = bool(has_layer)
        except Exception as e:
            checks["phoneHasLayer"] = False
            details["phoneHasLayer"] = str(e)

        # ---- phoneLayerInert ----
        try:
            pe = await phone.evaluate("""() => {
                const el = document.querySelector('.tile.is-self .tl-layer');
                if (!el) return null;
                return getComputedStyle(el).pointerEvents;
            }""")
            checks["phoneLayerInert"] = pe == 'none'
        except Exception as e:
            checks["phoneLayerInert"] = False
            details["phoneLayerInert"] = str(e)

        # ---- phoneNoDock ----
        try:
            no_dock = await phone.evaluate("""() => {
                const el = document.querySelector('#life-dock');
                if (!el) return true;
                return el.offsetParent === null;
            }""")
            checks["phoneNoDock"] = bool(no_dock)
        except Exception as e:
            checks["phoneNoDock"] = False
            details["phoneNoDock"] = str(e)

        # ---- phoneToolButtons (details only, no assertion) ----
        try:
            draw_visible = await phone.evaluate("""() => {
                const el = document.querySelector('#ctl-draw');
                return !!el && el.offsetParent !== null;
            }""")
            details["phoneDrawButtonVisible"] = draw_visible
        except Exception as e:
            details["phoneDrawButtonVisible"] = str(e)

        # Wait until both pages show N/N connected
        deadline = asyncio.get_event_loop().time() + 60
        while asyncio.get_event_loop().time() < deadline:
            try:
                d_conn = await desk.evaluate("""() => {
                    const m = /^(\\d+)\\/(\\d+) connected/.exec((document.querySelector('#conn-status')?.textContent || '').trim());
                    return m && m[1] === m[2] ? true : false;
                }""")
                p_conn = await phone.evaluate("""() => {
                    const m = /^(\\d+)\\/(\\d+) connected/.exec((document.querySelector('#conn-status')?.textContent || '').trim());
                    return m && m[1] === m[2] ? true : false;
                }""")
                if d_conn and p_conn:
                    break
            except Exception:
                pass
            await asyncio.sleep(1)

        # ---- Desktop draws on Phil's tile ----
        await desk.click("#ctl-draw")

        async def box(page, pid):
            return await page.evaluate(
                """(pid) => {
                    const el = document.querySelector(`.tile[data-pid="${pid}"] .tl-layer`);
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return {x: r.x, y: r.y, w: r.width, h: r.height};
                }""", pid)

        async def drag(page, r, x0, y0, x1, y1):
            sx, sy = r["x"] + x0 * r["w"], r["y"] + y0 * r["h"]
            ex, ey = r["x"] + x1 * r["w"], r["y"] + y1 * r["h"]
            await page.mouse.move(sx, sy)
            await page.mouse.down()
            for i in range(1, 9):
                t = i / 8
                await page.mouse.move(sx + (ex - sx) * t, sy + (ey - sy) * t)
                await asyncio.sleep(0.04)
            await page.mouse.up()

        r_phil = await box(desk, pp)
        if r_phil:
            await drag(desk, r_phil, 0.3, 0.4, 0.6, 0.55)

        # ---- phoneSeesInk ----
        try:
            deadline = asyncio.get_event_loop().time() + 6
            sees_ink = False
            while asyncio.get_event_loop().time() < deadline:
                ink_count = await phone.evaluate("""() => {
                    const container = document.querySelector('.tile.is-self .tl-ink');
                    if (!container) return 0;
                    return container.querySelectorAll('path.tl-stroke').length;
                }""")
                if ink_count >= 1:
                    sees_ink = True
                    break
                await asyncio.sleep(0.3)
            checks["phoneSeesInk"] = sees_ink
        except Exception as e:
            checks["phoneSeesInk"] = False
            details["phoneSeesInk"] = str(e)

        # ---- inkFadesOnPhone ----
        try:
            deadline = asyncio.get_event_loop().time() + 9
            faded = False
            while asyncio.get_event_loop().time() < deadline:
                ink_count = await phone.evaluate("""() => {
                    const container = document.querySelector('.tile.is-self .tl-ink');
                    if (!container) return 0;
                    return container.querySelectorAll('path.tl-stroke').length;
                }""")
                if ink_count == 0:
                    faded = True
                    break
                await asyncio.sleep(0.3)
            checks["inkFadesOnPhone"] = faded
        except Exception as e:
            checks["inkFadesOnPhone"] = False
            details["inkFadesOnPhone"] = str(e)

        # ---- Desktop clicks Phil's tile centre (ping) ----
        r_phil2 = await box(desk, pp)
        if r_phil2:
            cx = r_phil2["x"] + 0.5 * r_phil2["w"]
            cy = r_phil2["y"] + 0.5 * r_phil2["h"]
            await desk.mouse.click(cx, cy)

        # ---- phoneSeesPing ----
        try:
            deadline = asyncio.get_event_loop().time() + 4
            sees_ping = False
            while asyncio.get_event_loop().time() < deadline:
                ping = await phone.evaluate("() => !!document.querySelector('circle.tl-ping')")
                if ping:
                    sees_ping = True
                    break
                await asyncio.sleep(0.3)
            checks["phoneSeesPing"] = sees_ping
        except Exception as e:
            checks["phoneSeesPing"] = False
            details["phoneSeesPing"] = str(e)

        # ---- tapToFocusStillWorks / noPageErrors ----
        try:
            vbb = await phone.locator(".tile.is-self video").bounding_box()
            if vbb:
                cx = vbb["x"] + vbb["width"] / 2
                cy = vbb["y"] + vbb["height"] / 2
                await phone.touchscreen.tap(cx, cy)
            await asyncio.sleep(1)
            checks["noPageErrors"] = len(page_errors) == 0
            if page_errors:
                details["pageErrors"] = page_errors[:5]
        except Exception as e:
            checks["noPageErrors"] = False
            details["noPageErrors"] = str(e)

    # Close browsers
    for b in browsers:
        try:
            await b.close()
        except Exception:
            pass

    # Print PASS/FAIL per check
    for name, val in checks.items():
        status = "PASS" if val else "FAIL"
        print(f"{status} {name}")

    passed = all(bool(v) for v in checks.values())
    result = {"pass": bool(passed), "checks": checks, "details": details}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "e2e_phone_layer.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    sys.exit(0 if passed else 1)


asyncio.run(main())
