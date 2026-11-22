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
FAKE_CAMS = TEST_RESULTS / "fakecams"
MANIFEST_PATH = FAKE_CAMS / "manifest.json"
CARDS_JSON = REPO_ROOT / "public" / "data" / "cards.json"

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


async def wait_for(page, predicate, timeout_s, poll_s=2.0):
    deadline = time.monotonic() + timeout_s
    last_err = None
    while time.monotonic() < deadline:
        try:
            if await predicate():
                return True
        except Exception as e:  # noqa: BLE001
            last_err = e
        await asyncio.sleep(poll_s)
    raise TimeoutError(f"wait_for timed out after {timeout_s}s: {last_err}")


async def main():
    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    TEST_RESULTS.mkdir(parents=True, exist_ok=True)

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    cards_data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))

    # Map player index -> entry
    by_player = {}
    for entry in manifest:
        by_player[entry["player"]] = entry

    alice_entry = by_player.get(0)
    bob_entry = by_player.get(1)
    if alice_entry is None or bob_entry is None:
        raise RuntimeError("manifest must contain player 0 and player 1")

    def card_name(card_index):
        return cards_data[card_index]["name"]

    pidA = make_pid("pE2ErecogA")
    pidB = make_pid("pE2ErecogB")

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
            }""",
            [pid, name, f"pit:tok:{game_id}", token],
        )
        await page.goto(BASE + f"/game/{game_id}", wait_until="domcontentloaded")
        return browser, page, errors

    async with async_playwright() as pw:
        try:
            # ALICE_PORTRAIT=1: Alice's camera sends the same scene turned 90° counter-clockwise (phone on a stand);
            # auto-rotation must turn it back to landscape so the manifest coordinates still hold.
            portrait = os.environ.get("ALICE_PORTRAIT") == "1"
            alice_y4m = alice_entry["y4m"].replace(".y4m", "_portrait.y4m") if portrait else alice_entry["y4m"]
            bA, pA, errsA = await launch_player(pidA, "Alice", tokenA, alice_y4m)
            bB, pB, errsB = await launch_player(pidB, "Bob", tokenB, bob_entry["y4m"])

            async def ready_pred(page):
                el = page.locator("#recog-status")
                txt = (await el.inner_text()) if await el.count() else ""
                return "ready" in txt.lower()

            await wait_for(pA, lambda: ready_pred(pA), timeout_s=300, poll_s=2)
            await wait_for(pB, lambda: ready_pred(pB), timeout_s=300, poll_s=2)

            # Bob's page Alice tile video width > 16
            start = time.monotonic()

            async def video_ready():
                el = pB.locator(f'.tile[data-pid="{pidA}"] video')
                if not await el.count():
                    return False
                vw = await el.evaluate("el => el.videoWidth")
                return (vw or 0) > 16

            await wait_for(pB, video_ready, timeout_s=120, poll_s=1)
            connect_seconds = time.monotonic() - start

            async def point(page, pid, nx, ny):
                # Clicking a small spotlight-side tile only makes it large: spotlight it first.
                if await page.evaluate("(pid) => { const t = document.querySelector(`.tile[data-pid=\"${pid}\"]`); if (t && t.closest('#tiles.has-focus') && !t.classList.contains('is-focus')) { t.querySelector('.tile-focus')?.click(); return true; } return false; }", pid):
                    await asyncio.sleep(0.8)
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

            async def hover_check(page, pid, card, who):
                p = await point(page, pid, card["nx"], card["ny"])
                if not p:
                    return {
                        "who": who,
                        "expected": card_name(card["cardIndex"]),
                        "got": None,
                        "note": None,
                        "ms": None,
                        "hit": False,
                    }
                x, y = p["x"], p["y"]
                await page.evaluate("() => { const n = document.querySelector('#preview-name'); if (n) n.textContent = ''; }")
                await page.mouse.click(x, y)  # cards are only guessed on click

                t0 = time.monotonic()
                deadline = t0 + 30.0
                got_name = None
                note = None
                hit = False
                while time.monotonic() < deadline:
                    try:
                        name_txt = await page.evaluate(
                            "() => document.querySelector('#preview-card:not(.is-hidden) #preview-name')?.textContent || ''")
                        if name_txt.strip():
                            got_name = name_txt.strip()
                            note = await page.evaluate("() => document.querySelector('#preview-source')?.textContent || ''")
                            hit = True
                            break
                    except Exception:
                        pass
                    await asyncio.sleep(0.2)

                ms = int((time.monotonic() - t0) * 1000)
                expected = card_name(card["cardIndex"])
                return {
                    "who": who,
                    "expected": expected,
                    "got": got_name,
                    "note": note,
                    "ms": ms,
                    "hit": hit and (got_name == expected),
                }

            hover_results = []
            # 1. Remote hover: Alice's 3 cards on Bob's page
            for card in alice_entry["cards"][:3]:
                res = await hover_check(pB, pidA, card, "Alice")
                hover_results.append(res)
                await pB.mouse.move(5, 5)
                await asyncio.sleep(0.6)

            # 2. Local hover: Bob's own tile card 0
            bob_card = bob_entry["cards"][0]
            res = await hover_check(pB, pidB, bob_card, "Bob")
            hover_results.append(res)
            await pB.mouse.move(5, 5)
            await asyncio.sleep(0.6)

            # 3. Pin: click Alice's card 1 on Bob's page
            pin_card = alice_entry["cards"][1]
            pin_expected = card_name(pin_card["cardIndex"])
            p = await point(pB, pidA, pin_card["nx"], pin_card["ny"])
            pin_got = None
            pin_hit = False
            if p:
                x, y = p["x"], p["y"]
                await pB.mouse.click(x, y)

                async def pin_pred():
                    el = pB.locator("#preview-name")
                    if not await el.count():
                        return None
                    txt = (await el.inner_text()).strip()
                    return txt or None

                deadline = time.monotonic() + 30.0
                while time.monotonic() < deadline:
                    txt = await pin_pred()
                    if txt and txt == pin_expected:
                        pin_got = txt
                        pin_hit = True
                        break
                    await asyncio.sleep(0.2)

                if not pin_hit:
                    # record whatever we got at the end
                    final = await pin_pred()
                    if final:
                        pin_got = final

            hover_hits = sum(1 for r in hover_results if r["hit"])
            alice_dims = await pB.locator(f'.tile[data-pid="{pidA}"] video').evaluate("v => [v.videoWidth, v.videoHeight]")
            landscape = alice_dims[0] > alice_dims[1]
            passed = (hover_hits >= len(hover_results) - 1) and pin_hit and landscape

            result = {
                "pass": bool(passed),
                "connectSeconds": round(connect_seconds, 3),
                "alicePortraitCam": portrait, "aliceSeenAs": alice_dims,
                "hover": hover_results,
                "pin": {"expected": pin_expected, "got": pin_got, "hit": bool(pin_hit)},
                "errors": {
                    "Alice": errsA[:20],
                    "Bob": errsB[:20],
                },
            }

            out_path = TEST_RESULTS / "e2e_recog.json"
            out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

            try:
                await pB.screenshot(path=str(TEST_RESULTS / "recog_bob.png"))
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
