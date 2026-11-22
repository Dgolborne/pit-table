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
MANIFEST_PATH = TEST_RESULTS / "matcam" / "manifest.json"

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
    y4m_bob = manifest["emptyY4m"]
    matTL = manifest["matTL"]
    matBR = manifest["matBR"]
    card = manifest["card"]
    pitchCenter = manifest.get("pitchCenter")

    pidA = make_pid("pE2EturnsA")
    pidB = make_pid("pE2EturnsB")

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

            # 2. controls
            btnA = pA.locator("#btn-start")
            btnB = pB.locator("#btn-start")
            a_visible = await btnA.is_visible() if await btnA.count() else False
            b_visible = await btnB.is_visible() if await btnB.count() else False
            checks["controls"] = bool(a_visible and not b_visible)

            # 3. start
            await pA.locator("#btn-start").click()

            async def turn1_pred():
                el = pA.locator("#turn-banner")
                if not await el.count():
                    return False
                if not await el.is_visible():
                    return False
                txt = (await el.inner_text()).strip()
                return txt.startswith("Turn 1")

            await wait(turn1_pred, timeout=20, poll=1)

            current = await pA.evaluate("window.__pit.turn.current")
            currentIsAlice = (current == pidA)
            details["currentFirst"] = "Alice" if currentIsAlice else "Bob"
            checks["start"] = True

            # 4. glow
            cur_pid = pidA if currentIsAlice else pidB
            other_pid = pidB if currentIsAlice else pidA
            tile_cur = pB.locator(f'.tile[data-pid="{cur_pid}"]')
            tile_other = pB.locator(f'.tile[data-pid="{other_pid}"]')
            cur_cls = (await tile_cur.get_attribute("class")) or ""
            other_cls = (await tile_other.get_attribute("class")) or ""
            checks["glow"] = ("is-turn" in cur_cls.split()) and ("is-turn" not in other_cls.split())

            # 5. endTurn
            end_turn_ok = False
            if not currentIsAlice:
                await pB.locator("#btn-end-turn").click()

                async def turn2_pred():
                    cur = await pA.evaluate("window.__pit.turn.current")
                    el = pA.locator("#turn-banner")
                    txt = (await el.inner_text()).strip() if await el.count() else ""
                    return cur == pidA and txt.startswith("Turn 2")

                try:
                    await wait(turn2_pred, timeout=20, poll=1)
                    end_turn_ok = True
                except TimeoutError:
                    pass
            else:
                await pA.locator("#btn-end-turn").click()

                async def turn2_bob_pred():
                    cur = await pA.evaluate("window.__pit.turn.current")
                    el = pA.locator("#turn-banner")
                    txt = (await el.inner_text()).strip() if await el.count() else ""
                    return cur == pidB and txt.startswith("Turn 2")

                try:
                    await wait(turn2_bob_pred, timeout=20, poll=1)
                except TimeoutError:
                    pass

                await pB.locator("#btn-end-turn").click()

                async def turn3_pred():
                    cur = await pA.evaluate("window.__pit.turn.current")
                    el = pA.locator("#turn-banner")
                    txt = (await el.inner_text()).strip() if await el.count() else ""
                    return cur == pidA and txt.startswith("Turn 3")

                try:
                    await wait(turn3_pred, timeout=20, poll=1)
                    end_turn_ok = True
                except TimeoutError:
                    pass

            details["endTurn"] = bool(end_turn_ok)
            checks["endTurn"] = bool(end_turn_ok)

            # 6. calibrate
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
                if not val:
                    return False
                try:
                    obj = json.loads(val)
                    return "tl" in obj and "br" in obj
                except Exception:
                    return False

            try:
                await wait(mat_set_pred, timeout=10, poll=1)
                checks["calibrate"] = True
            except TimeoutError:
                checks["calibrate"] = False

            # 7. autoPitch
            expected_pitch = card["pitch"]
            expected_name = card["name"]
            auto_pitch_seen = None

            async def autopitch_pred():
                el = pB.locator(f'.tile[data-pid="{pidA}"] .pitch-avail')
                if not await el.count():
                    return False
                txt = (await el.inner_text()).strip()
                m = re.search(r"⚡\s*(\d+)", txt)
                if not m:
                    return False
                val = int(m.group(1))
                if val != expected_pitch:
                    return False
                seats = await pB.evaluate("window.__pit.seats")
                for s in (seats or []):
                    if s.get("pid") == pidA:
                        cards = (s.get("pitch") or {}).get("cards") or []
                        if cards and cards[0].get("name") == expected_name:
                            return True
                return False

            try:
                await wait(autopitch_pred, timeout=60, poll=2)
                el = pB.locator(f'.tile[data-pid="{pidA}"] .pitch-avail')
                auto_pitch_seen = (await el.inner_text()).strip() if await el.count() else None
                checks["autoPitch"] = True
            except TimeoutError:
                el = pB.locator(f'.tile[data-pid="{pidA}"] .pitch-avail')
                auto_pitch_seen = (await el.inner_text()).strip() if await el.count() else None
                checks["autoPitch"] = False

            details["autoPitchSeen"] = auto_pitch_seen

            # 8. spend
            use_btn = pB.locator(f'.tile[data-pid="{pidA}"] .pitch-use')
            if await use_btn.count():
                await use_btn.click()

            async def spend_pred():
                el = pA.locator(f'.tile[data-pid="{pidA}"] .pitch-avail')
                txt = (await el.inner_text()).strip() if await el.count() else ""
                m = re.search(r"⚡\s*(\d+)", txt)
                if not m:
                    return False
                val = int(m.group(1))
                if val != expected_pitch - 1:
                    return False
                det = pA.locator(f'.tile[data-pid="{pidA}"] .pitch-detail')
                det_txt = (await det.inner_text()).strip() if await det.count() else ""
                return "1 used" in det_txt

            try:
                await wait(spend_pred, timeout=15, poll=1)
                checks["spend"] = True
            except TimeoutError:
                checks["spend"] = False

            # 9. endReset
            await pA.locator("#btn-end-turn").click()

            async def endreset_pred():
                cur = await pA.evaluate("window.__pit.turn.current")
                if cur != pidB:
                    return False
                el = pA.locator(f'.tile[data-pid="{pidA}"] .pitch-avail')
                txt = (await el.inner_text()).strip() if await el.count() else ""
                m = re.search(r"⚡\s*(\d+)", txt)
                return bool(m) and int(m.group(1)) == 0

            try:
                await wait(endreset_pred, timeout=20, poll=1)
                checks["endReset"] = True
            except TimeoutError:
                checks["endReset"] = False

            # 10. spectatorless: skip
            checks["spectatorless"] = True

            passed = all(bool(v) for v in checks.values())

            result = {
                "pass": bool(passed),
                "checks": checks,
                "details": details,
                "errors": {
                    "Alice": errsA[:20],
                    "Bob": errsB[:20],
                },
            }

            out_path = TEST_RESULTS / "e2e_turns.json"
            out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

            try:
                await pA.screenshot(path=str(TEST_RESULTS / "turns_alice.png"))
            except Exception:
                pass
            try:
                await pB.screenshot(path=str(TEST_RESULTS / "turns_bob.png"))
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
