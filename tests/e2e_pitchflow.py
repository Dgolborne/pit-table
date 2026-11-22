import asyncio
import json
import os
import re
import secrets
import sys
import time
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TEST_RESULTS = REPO_ROOT / "test-results"
MANIFEST_PATH = TEST_RESULTS / "matseq" / "manifest.json"
BASE = os.environ.get("BASE", "http://localhost:8130")


def http_json(method, url, payload=None):
    data = None
    headers = {"Content-Type": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def make_pid(prefix):
    return prefix + secrets.token_hex(11)


async def wait(pred, timeout, poll=2.0):
    deadline = time.monotonic() + timeout
    last_err = None
    while time.monotonic() < deadline:
        try:
            if await pred():
                return True
        except Exception as e:  # noqa: BLE001
            last_err = e
        await asyncio.sleep(poll)
    raise TimeoutError(f"wait timed out after {timeout}s: {last_err}")


async def main():
    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    TEST_RESULTS.mkdir(parents=True, exist_ok=True)

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    y4m_alice = manifest["y4m"]
    y4m_bob = (TEST_RESULTS / "matcam" / "manifest.json")
    bob_manifest = json.loads(y4m_bob.read_text(encoding="utf-8"))
    y4m_bob = bob_manifest["emptyY4m"]
    matTL = manifest["matTL"]
    matBR = manifest["matBR"]
    secs = manifest.get("secs", 5)
    expected = manifest["expected"]

    pidA = make_pid("pE2EpitchA")
    pidB = make_pid("pE2EpitchB")

    game = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Ultimate Pit Fight",
            "language": "English",
            "visibility": "private",
            "seatLimit": 2,
            "playerName": "Alice",
            "pid": pidA,
        },
    )
    game_id = game["id"]
    tokenA = game["token"]

    join = http_json(
        "POST",
        f"{BASE}/api/games/{game_id}/join",
        {"pid": pidB, "name": "Bob"},
    )
    tokenB = join["token"]

    browser_args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
    ]

    async def launch_player(pid, name, token, y4m):
        args = list(browser_args) + [f"--use-file-for-fake-video-capture={y4m}"]
        browser = await pw.chromium.launch(headless=True, args=args)
        context = await browser.new_context(viewport={"width": 1400, "height": 900})
        page = await context.new_page()
        await unlock(page)
        errors = []

        def on_console(msg):
            if msg.type in ("error", "warning"):
                text = msg.text or ""
                if "content-length" in text.lower():
                    return
                errors.append(text)

        page.on("console", on_console)

        await page.goto(BASE + "/", wait_until="domcontentloaded")
        await page.evaluate(
            """([pid, name, tokKey, token]) => {
                localStorage.setItem('pit:pid', pid);
                localStorage.setItem('pit:name', name);
                localStorage.setItem(tokKey, token);
                localStorage.setItem('pit:autopitch', '1');
                localStorage.removeItem('pit:mat');
                localStorage.removeItem('pit:pitchspot');
            }""",
            [pid, name, f"pit:tok:{game_id}", token],
        )
        await page.goto(BASE + f"/game/{game_id}", wait_until="domcontentloaded")
        return browser, page, errors

    async def point(page, pid, nx, ny):
        return await page.evaluate(
            """([pid, nx, ny]) => {
                const el = document.querySelector(`.tile[data-pid="${pid}"] video`);
                if (!el) return null;
                const r = el.getBoundingClientRect();
                const vw = el.videoWidth || 0;
                const vh = el.videoHeight || 0;
                const w = r.width;
                const h = r.height;
                if (!vw || !vh || !w || !h) return null;
                const scale = Math.min(w / vw, h / vh);
                const dispW = vw * scale;
                const dispH = vh * scale;
                const offX = (w - dispW) / 2;
                const offY = (h - dispH) / 2;
                return {
                    x: r.left + offX + nx * dispW,
                    y: r.top + offY + ny * dispH
                };
            }""",
            [pid, nx, ny],
        )

    checks = {}
    details = {}

    async with async_playwright() as pw:
        try:
            bA, pA, errsA = await launch_player(pidA, "Alice", tokenA, y4m_alice)
            bB, pB, errsB = await launch_player(pidB, "Bob", tokenB, y4m_bob)

            # 1. ready + video
            async def ready_pred(page):
                el = page.locator("#recog-status")
                txt = (await el.inner_text()) if await el.count() else ""
                return "ready" in txt.lower()

            await wait(lambda: ready_pred(pA), timeout=300, poll=2)
            await wait(lambda: ready_pred(pB), timeout=300, poll=2)

            async def video_ready():
                el = pB.locator(f'.tile[data-pid="{pidA}"] video')
                if not await el.count():
                    return False
                vw = await el.evaluate("el => el.videoWidth")
                return (vw or 0) > 16

            await wait(video_ready, timeout=120, poll=1)
            checks["ready"] = True

            # 2. start + ensure Alice's turn
            await pA.locator("#btn-start").click()

            async def turn_pred():
                return await pA.evaluate("window.__pit.turn") is not None

            await wait(turn_pred, timeout=30, poll=1)

            current = await pA.evaluate("window.__pit.turn.current")
            if current != pidA:
                await pB.locator("#btn-end-turn").click()

                async def alice_turn_pred():
                    cur = await pA.evaluate("window.__pit.turn.current")
                    return cur == pidA

                await wait(alice_turn_pred, timeout=30, poll=1)

            current = await pA.evaluate("window.__pit.turn.current")
            checks["myTurn"] = (current == pidA)

            # 3. calibrate
            spot_mode = os.environ.get("PITCH_SPOT") == "1"
            if spot_mode:
                await pA.locator("#btn-pitchspot").click()
                # 2 taps: top-left and bottom-right corner of the top card on the pitch pile
                for u, v in ((0.755, 0.43), (0.855, 0.675)):
                    p_ps = await point(pA, pidA, matTL[0] + (matBR[0] - matTL[0]) * u, matTL[1] + (matBR[1] - matTL[1]) * v)
                    if p_ps:
                        await pA.mouse.click(p_ps["x"], p_ps["y"])

                async def pitchspot_pred():
                    val = await pA.evaluate("localStorage.getItem('pit:pitchspot')")
                    return bool(val)

                try:
                    await wait(pitchspot_pred, timeout=10, poll=1)
                    checks["calibrate"] = True
                except TimeoutError:
                    checks["calibrate"] = False

                expected = [e for e in expected if e["used"] == 0]
            else:
                await pA.locator("#btn-calibrate").click()
                p_tl = await point(pA, pidA, matTL[0], matTL[1])
                if p_tl:
                    await pA.mouse.click(p_tl["x"], p_tl["y"])
                # 4-corner calibration: TL, TR, BR, BL
                for cx, cy in ((matBR[0], matTL[1]), (matBR[0], matBR[1]), (matTL[0], matBR[1])):
                    pc = await point(pA, pidA, cx, cy)
                    if pc:
                        await pA.mouse.click(pc["x"], pc["y"])

                async def mat_set_pred():
                    val = await pA.evaluate("localStorage.getItem('pit:mat')")
                    return bool(val)

                try:
                    await wait(mat_set_pred, timeout=10, poll=1)
                    checks["calibrate"] = True
                except TimeoutError:
                    checks["calibrate"] = False

            # 4. sample timeline
            total_timeout = 2 * 5 * secs + 60
            start_time = time.monotonic()
            timeline = []
            details["chainAtC"] = None
            details["cardsAtC"] = None

            def is_subsequence(expected, timeline):
                it = iter(timeline)
                for exp in expected:
                    found = False
                    for item in it:
                        if item[0] == exp["gen"] and item[1] == exp["used"]:
                            found = True
                            break
                    if not found:
                        return False
                return True

            while time.monotonic() - start_time < total_timeout:
                seats = await pB.evaluate("window.__pit.seats")
                alice_seat = None
                for s in (seats or []):
                    if s.get("pid") == pidA:
                        alice_seat = s
                        break

                if alice_seat and "pitch" in alice_seat:
                    pitch = alice_seat["pitch"]
                    gen = pitch.get("gen", 0)
                    used = pitch.get("used", 0)
                    elapsed = time.monotonic() - start_time
                    val = (gen, used)

                    if not timeline or timeline[-1][0] != gen or timeline[-1][1] != used:
                        timeline.append((gen, used, round(elapsed, 1)))

                    # Capture chain/cards when state equals expected[2]
                    if len(expected) > 2 and gen == expected[2]["gen"] and used == expected[2]["used"]:
                        if details["chainAtC"] is None:
                            chain = pitch.get("chain") or []
                            cards = pitch.get("cards") or []
                            details["chainAtC"] = [c.get("name") for c in chain]
                            details["cardsAtC"] = [c.get("name") for c in cards]

                    if is_subsequence(expected, timeline):
                        break

                await asyncio.sleep(1)

            # 5. checks
            timeline_vals = [(g, u) for (g, u, _) in timeline]
            checks["sequence"] = is_subsequence(expected, timeline_vals)
            if os.environ.get("PITCH_SPOT") == "1":
                checks["usedStaysZero"] = all(u == 0 for (g, u, _) in timeline)

            no_negative = all((g - u) >= -5 for (g, u, _) in timeline)
            checks["noNegativeAvail"] = no_negative

            passed = all(bool(v) for v in checks.values())

            result = {
                "pass": bool(passed),
                "checks": checks,
                "timeline": [{"gen": g, "used": u, "elapsed": e} for (g, u, e) in timeline],
                "expected": expected,
                "details": details,
                "errors": {
                    "Alice": errsA[:20],
                    "Bob": errsB[:20],
                },
            }

            out_path = TEST_RESULTS / "e2e_pitchflow.json"
            out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

            try:
                await pB.screenshot(path=str(TEST_RESULTS / "pitchflow_bob.png"))
            except Exception:
                pass

            print(json.dumps(result, indent=2))

            return 0 if passed else 1
        finally:
            for b in (locals().get("bA"), locals().get("bB")):
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
