import asyncio
import json
import os
import re
import secrets
import shlex
import shutil
import subprocess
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

    pidA = make_pid("pE2EfbA")
    pidB = make_pid("pE2EfbB")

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
            bA, pA, errsA = await launch_player(pidA, "Alice", tokenA, alice_entry["y4m"])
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

            # 1. Pin Alice's first card on Bob's page and check feedback buttons appear
            c = alice_entry["cards"][0]
            p = await point(pB, pidA, c["nx"], c["ny"])
            if p:
                x, y = p["x"], p["y"]
                await pB.mouse.click(x, y)

            async def buttons_pred():
                preview = pB.locator("#preview-card")
                if not await preview.count() or not await preview.is_visible():
                    return False
                fb_down = pB.locator("#fb-down")
                if not await fb_down.count():
                    return False
                cls = (await fb_down.get_attribute("class")) or ""
                return "is-hidden" not in cls.split()

            try:
                await wait_for(pB, buttons_pred, timeout_s=30, poll_s=1)
                checks["buttonsShownOnPin"] = True
            except TimeoutError:
                checks["buttonsShownOnPin"] = False
                await pB.screenshot(path=str(TEST_RESULTS / "e2e_feedback_pin_fail.png"))
                print("debug:", await pB.evaluate("""() => ({ name: document.querySelector('#preview-name')?.textContent, fb: document.querySelector('#fb-down')?.className, hidden: document.querySelector('#preview-card')?.className })"""))

            # 2. Bob clicks #fb-down and waits for "saved" in #fb-status
            if checks.get("buttonsShownOnPin"):
                await pB.locator("#fb-down").click()
                # Alice (card owner) must be asked before her camera still is uploaded.
                try:
                    await wait_for(pA, lambda: pA.evaluate("() => !!document.querySelector('.share-ask .share-yes')"), timeout_s=20, poll_s=0.3)
                    checks["ownerAskedToShare"] = True
                    await pA.locator(".share-ask .share-yes").click()
                except TimeoutError:
                    checks["ownerAskedToShare"] = False

            async def down_saved_pred():
                el = pB.locator("#fb-status")
                if not await el.count():
                    return False
                txt = (await el.inner_text()).lower()
                return "saved" in txt

            try:
                await wait_for(pB, down_saved_pred, timeout_s=20, poll_s=1)
                checks["downSaved"] = True
            except TimeoutError:
                checks["downSaved"] = False

            # 2b. Correction: the fix panel opens after 👎; search the true card and pick it
            try:
                await wait_for(pB, lambda: pB.evaluate("() => !document.querySelector('#fix-panel')?.classList.contains('is-hidden')"), timeout_s=10, poll_s=0.5)
                checks["fixPanelOpens"] = True
            except TimeoutError:
                checks["fixPanelOpens"] = False
            if checks["fixPanelOpens"]:
                await pB.locator("#fix-search").fill("Command and Conquer")
                try:
                    await wait_for(pB, lambda: pB.evaluate("() => document.querySelectorAll('#fix-results .fix-item').length > 0"), timeout_s=5, poll_s=0.3)
                    await pB.locator("#fix-results .fix-item").first.click()
                    await wait_for(pB, lambda: pB.evaluate("() => (document.querySelector('#fb-status')?.textContent || '').includes('Corrected to')"), timeout_s=20, poll_s=0.5)
                    checks["correctionSaved"] = True
                    checks["previewShowsCorrection"] = (await pB.locator("#preview-name").inner_text()).strip() == "Command and Conquer"
                except TimeoutError:
                    checks["correctionSaved"] = False
                    checks["previewShowsCorrection"] = False
            else:
                checks["correctionSaved"] = False
                checks["previewShowsCorrection"] = False

            # 3. Run pull-feedback script and verify stored report
            fb_out_dir = TEST_RESULTS / "fb-e2e"
            found_case_dir = None
            owner_appeared = False
            deadline = time.monotonic() + 30.0
            while time.monotonic() < deadline:
                try:
                    # Dev Redis is only reachable inside the dev compose stack; FB_PULL_CMD overrides (e.g. prod env file).
                    pull = shlex.split(os.environ.get("FB_PULL_CMD", "docker compose -p pitdev -f docker-compose.dev.yml exec -T app node scripts/dev/pull-feedback.mjs"))
                    subprocess.run(
                        pull + ["--out", "test-results/fb-e2e", "--verdict", "down"],
                        cwd=REPO_ROOT,
                        capture_output=True,
                        timeout=15,
                    )
                except Exception:
                    pass

                if fb_out_dir.exists():
                    for d in fb_out_dir.iterdir():
                        if not d.is_dir():
                            continue
                        meta_path = d / "meta.json"
                        if not meta_path.exists():
                            continue
                        try:
                            meta = json.loads(meta_path.read_text(encoding="utf-8"))
                        except Exception:
                            continue
                        if meta.get("gameId") == game_id and not meta.get("correctedTo"):
                            found_case_dir = d
                            break

                if found_case_dir is not None:
                    checks["reportStored"] = True
                    viewer_img = found_case_dir / "viewer.jpg"
                    owner_img = found_case_dir / "owner.jpg"
                    checks["viewerImage"] = (
                        viewer_img.exists() and viewer_img.stat().st_size > 5000
                    )

                    if owner_img.exists() and owner_img.stat().st_size > 5000:
                        checks["ownerImage"] = True
                        owner_appeared = True
                        try:
                            meta = json.loads((found_case_dir / "meta.json").read_text(encoding="utf-8"))
                            checks["metaHasResults"] = (
                                meta.get("verdict") == "down"
                                and len(meta.get("results", [])) >= 1
                                and meta.get("ownerPid") == pidA
                            )
                        except Exception:
                            checks["metaHasResults"] = False
                        break
                    else:
                        # Delete case dir so it is re-downloaded on next pull
                        try:
                            shutil.rmtree(found_case_dir)
                        except Exception:
                            pass
                        found_case_dir = None

                await asyncio.sleep(3.0)

            if "reportStored" not in checks:
                checks["reportStored"] = False
            if "viewerImage" not in checks:
                checks["viewerImage"] = False
            if "ownerImage" not in checks:
                checks["ownerImage"] = False
            if "metaHasResults" not in checks:
                checks["metaHasResults"] = False

            # 3b. The correction report is stored with the corrected card name
            checks["correctionStored"] = False
            if fb_out_dir.exists():
                for d in fb_out_dir.iterdir():
                    mp = d / "meta.json"
                    if not mp.exists():
                        continue
                    try:
                        m = json.loads(mp.read_text(encoding="utf-8"))
                    except Exception:
                        continue
                    if m.get("gameId") == game_id and (m.get("correctedTo") or {}).get("name") == "Command and Conquer":
                        checks["correctionStored"] = bool(m.get("correctsRid")) and m.get("verdict") == "down"
                        break

            # 4. Manual preview hides feedback buttons on Alice's page
            await pA.locator("#search").fill("Command and Conquer")
            await asyncio.sleep(2)

            search_item = pA.locator("#search-results .search-item, #search-results li, #search-results a").first
            if await search_item.count():
                try:
                    await search_item.click()
                except Exception:
                    pass
                await asyncio.sleep(1)

            async def hidden_pred():
                fb_down = pA.locator("#fb-down")
                if not await fb_down.count():
                    return True
                cls = (await fb_down.get_attribute("class")) or ""
                return "is-hidden" in cls.split()

            try:
                await wait_for(pA, hidden_pred, timeout_s=10, poll_s=1)
                checks["hiddenForManualPreview"] = True
            except TimeoutError:
                checks["hiddenForManualPreview"] = False

            # 5. Console errors
            all_errors = errsA + errsB
            checks["noConsoleErrors"] = len(all_errors) == 0

            result = {
                "checks": checks,
                "game_id": game_id,
            }

            out_path = TEST_RESULTS / "e2e_feedback.json"
            out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

            print(json.dumps(result, indent=2))

            return 0 if all(checks.values()) else 1
        finally:
            for b in (locals().get("bA"), locals().get("bB")):
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
