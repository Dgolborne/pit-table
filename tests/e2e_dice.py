# File: tests/e2e_dice.py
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


ALL_CHECKS = [
    "diceButtonsPlayer",
    "diceButtonsSpectatorHidden",
    "overlayAlice",
    "overlayBob",
    "overlaySpectator",
    "twoDice",
    "finalsMatchServer",
    "shownEqualsFinal",
    "oneWinner",
    "resultText",
    "overlayCloses",
    "notShownAgain",
    "manualRollInLog",
    "manualRollToast",
]


async def main():
    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    TEST_RESULTS.mkdir(parents=True, exist_ok=True)

    pidA = make_pid("pE2EdiceA")
    pidB = make_pid("pE2EdiceB")
    pidS = make_pid("pE2EdiceS")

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

    joinB = http_json(
        "POST",
        f"{BASE}/api/games/{game_id}/join",
        {"pid": pidB, "name": "Bob"},
    )
    tokenB = joinB["token"]

    joinS = http_json(
        "POST",
        f"{BASE}/api/games/{game_id}/join",
        {"pid": pidS, "name": "Sam", "as": "spectator"},
    )
    tokenS = joinS["token"]

    browser_args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--no-sandbox",
        "--disable-setuid-sandbox",
    ]

    checks = {name: False for name in ALL_CHECKS}
    details = {}
    browsers = []

    async with async_playwright() as pw:
        try:
            async def launch_context(pid, name, token):
                browser = await pw.chromium.launch(headless=True, args=browser_args)
                browsers.append(browser)
                context = await browser.new_context(viewport={"width": 1400, "height": 900})
                page = await context.new_page()
                await unlock(page)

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
                return browser, context, page

            bA, cA, pA = await launch_context(pidA, "Alice", tokenA)
            bB, cB, pB = await launch_context(pidB, "Bob", tokenB)
            bS, cS, pS = await launch_context(pidS, "Sam", tokenS)

            # 1. All three open the room page and wait until #room is visible
            #    and window.__pit && window.__pit.seats.length === 2
            async def room_ready(page):
                return await page.evaluate(
                    "() => {"
                    "  const r = document.querySelector('#room');"
                    "  if (!r) return false;"
                    "  const style = getComputedStyle(r);"
                    "  if (style.display === 'none' || style.visibility === 'hidden') return false;"
                    "  return !!(window.__pit && window.__pit.seats && window.__pit.seats.length === 2);"
                    "}"
                )

            await wait(lambda: room_ready(pA), timeout=30, poll=1)
            await wait(lambda: room_ready(pB), timeout=30, poll=1)
            await wait(lambda: room_ready(pS), timeout=30, poll=1)

            # 2. Check diceButtonsPlayer and diceButtonsSpectatorHidden
            async def dice_buttons_player():
                el = pA.locator("#dice-buttons")
                if not await el.count():
                    return False
                return await el.is_visible()

            async def dice_buttons_spectator_hidden():
                el = pS.locator("#dice-buttons")
                if not await el.count():
                    return False
                cls = (await el.get_attribute("class")) or ""
                return "is-hidden" in cls.split()

            try:
                checks["diceButtonsPlayer"] = await dice_buttons_player()
            except Exception:
                pass

            try:
                checks["diceButtonsSpectatorHidden"] = await dice_buttons_spectator_hidden()
            except Exception:
                pass

            # 3. Alice starts the game through the page
            start = await pA.evaluate(
                "fetch('/api/games/' + window.__pit.id + '/action',"
                " {method:'POST',"
                " headers:{'Content-Type':'application/json',"
                " 'Authorization':'Bearer ' + window.__pit.token},"
                " body: JSON.stringify({type:'start'})}).then(r => r.json())"
            )

            # Wait for the room to poll state (up to 25 s)
            await asyncio.sleep(3)

            # 4. For each of the 3 pages wait (timeout 25 s, poll 0.5 s)
            #    for document.querySelector('#dice-overlay') to exist
            async def overlay_exists(page):
                return await page.evaluate("() => !!document.querySelector('#dice-overlay')")

            try:
                await wait(lambda: overlay_exists(pA), timeout=25, poll=0.5)
                checks["overlayAlice"] = True
            except TimeoutError:
                pass

            try:
                await wait(lambda: overlay_exists(pB), timeout=25, poll=0.5)
                checks["overlayBob"] = True
            except TimeoutError:
                pass

            try:
                await wait(lambda: overlay_exists(pS), timeout=25, poll=0.5)
                checks["overlaySpectator"] = True
            except TimeoutError:
                pass

            # 5. On Bob's page wait up to 20 s for #dice-overlay[data-state="done"]
            async def dice_done():
                return await pB.evaluate(
                    "() => !!document.querySelector('#dice-overlay[data-state=\"done\"]')"
                )

            try:
                await wait(dice_done, timeout=20, poll=0.5)

                # Read all dice data from Bob's page
                dice_data = await pB.evaluate("""() => {
                    const players = Array.from(document.querySelectorAll('.dice-player'));
                    const entries = players.map(el => ({
                        pid: el.dataset.pid,
                        final: Number(el.dataset.final),
                        shown: Number(el.querySelector('.dice-num').textContent),
                        winner: el.classList.contains('is-winner')
                    }));
                    const resultEl = document.querySelector('.dice-result');
                    const resultText = resultEl ? resultEl.textContent : '';
                    return {entries, resultText};
                }""")

                entries = dice_data["entries"]
                result_text = dice_data["resultText"]

                # twoDice: exactly 2 players listed
                checks["twoDice"] = len(entries) == 2

                # finalsMatchServer: for each entry, final equals the last value
                # of that pid's rolls in start['turn']['rolls']
                rolls_by_pid = {}
                for roll_entry in (start.get("turn", {}).get("rolls") or []):
                    rpid = roll_entry.get("pid")
                    if rpid:
                        rolls_by_pid[rpid] = roll_entry.get("rolls") or []

                finals_ok = True
                for entry in entries:
                    epid = entry["pid"]
                    efinal = entry["final"]
                    server_rolls = rolls_by_pid.get(epid, [])
                    if not server_rolls or server_rolls[-1] != efinal:
                        finals_ok = False
                        break
                checks["finalsMatchServer"] = finals_ok

                # shownEqualsFinal: shown == final for every entry
                checks["shownEqualsFinal"] = all(
                    e["shown"] == e["final"] for e in entries
                )

                # oneWinner: exactly one entry has winner true and its pid equals
                # start['turn']['order'][start['turn']['idx']]
                winners = [e for e in entries if e["winner"]]
                turn_data = start.get("turn", {})
                order = turn_data.get("order") or []
                idx = turn_data.get("idx", 0)
                expected_winner_pid = order[idx] if idx < len(order) else None
                checks["oneWinner"] = (
                    len(winners) == 1 and winners[0]["pid"] == expected_winner_pid
                )

                # resultText: result text ends with 'goes first'
                checks["resultText"] = result_text.strip().endswith("goes first")

                details["diceEntries"] = entries
                details["diceResultText"] = result_text
            except TimeoutError:
                pass

            # Screenshot of Bob's page right after step 5
            try:
                await pB.screenshot(path=str(TEST_RESULTS / "dice_bob.png"))
            except Exception:
                pass

            # 6. overlayCloses: on Bob's page wait up to 12 s until
            #    #dice-overlay no longer exists
            async def overlay_gone():
                return await pB.evaluate(
                    "() => !document.querySelector('#dice-overlay')"
                )

            try:
                await wait(overlay_gone, timeout=12, poll=0.5)
                checks["overlayCloses"] = True
            except TimeoutError:
                pass

            # 7. notShownAgain: reload Bob's page, wait for #room visible and
            #    seats loaded, wait 6 s, assert #dice-overlay does not exist
            try:
                await pB.reload(wait_until="domcontentloaded")
                await wait(lambda: room_ready(pB), timeout=30, poll=1)
                await asyncio.sleep(6)
                overlay_present = await pB.evaluate(
                    "() => !!document.querySelector('#dice-overlay')"
                )
                checks["notShownAgain"] = not overlay_present
            except Exception:
                pass

            # 8. Manual roll: on Alice's page click #btn-roll-d20
            try:
                await pA.locator("#btn-roll-d20").click()

                # On Alice's page check #toast text contains 'd20' within 2 s
                async def toast_has_d20():
                    el = pA.locator("#toast")
                    if not await el.count():
                        return False
                    txt = (await el.inner_text()).strip()
                    return "d20" in txt.lower()

                try:
                    checks["manualRollToast"] = await wait(
                        toast_has_d20, timeout=2, poll=0.3
                    )
                except TimeoutError:
                    pass

                # On Bob's page wait up to 20 s until some #log .entry textContent
                # matches the regex rolled a d20: \d+
                async def log_has_manual_roll():
                    return await pB.evaluate("""() => {
                        const entries = document.querySelectorAll('#log .entry');
                        for (const el of entries) {
                            if (/rolled a d20: \\d+/.test(el.textContent)) return true;
                        }
                        return false;
                    }""")

                try:
                    checks["manualRollInLog"] = await wait(
                        log_has_manual_roll, timeout=20, poll=0.5
                    )
                except TimeoutError:
                    pass
            except Exception:
                pass

        except Exception as exc:
            print(f"Exception: {exc}", file=sys.stderr)
            import traceback
            traceback.print_exc()
        finally:
            # Print results
            for name in ALL_CHECKS:
                status = "PASS" if checks.get(name) else "FAIL"
                print(f"{status} {name}")

            passed = all(bool(v) for v in checks.values())

            result = {
                "pass": bool(passed),
                "checks": checks,
                "details": details,
            }

            out_path = TEST_RESULTS / "e2e_dice.json"
            out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

            for b in browsers:
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass

            return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
