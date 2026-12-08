# tests/e2e_life.py
import asyncio, json, os, secrets, sys, time, urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TEST_RESULTS = REPO_ROOT / "test-results"
BASE = os.environ.get("BASE", "http://localhost:8130")


def http_json(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode())


def make_pid(prefix):
    return prefix + secrets.token_hex(11)


async def wait(pred, timeout, poll=2.0):
    deadline = time.monotonic() + timeout
    last_err = None
    while time.monotonic() < deadline:
        try:
            if await pred():
                return True
        except Exception as e:
            last_err = e
        await asyncio.sleep(poll)
    raise TimeoutError(f"wait timed out after {timeout}s: {last_err}")


ALL_CHECKS = [
    "dockVisibleBob", "spotlightOnAlice", "dockShows12", "ownTileShows12",
    "aliceSees12", "serverLife12", "smallTileButtons", "aliceDock21",
    "bobSeesAlice21", "lowLifeClass",
]


async def main():
    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    TEST_RESULTS.mkdir(parents=True, exist_ok=True)
    pidA = make_pid("pE2ElifeA")
    pidB = make_pid("pE2ElifeB")

    game = http_json("POST", BASE + "/api/games", {
        "format": "Ultimate Pit Fight", "language": "English",
        "visibility": "private", "seatLimit": 2,
        "playerName": "Alice", "pid": pidA,
    })
    game_id, tokenA = game["id"], game["token"]
    joinB = http_json("POST", f"{BASE}/api/games/{game_id}/join", {"pid": pidB, "name": "Bob"})
    tokenB = joinB["token"]

    browser_args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                    "--no-sandbox", "--disable-setuid-sandbox"]
    checks = {n: False for n in ALL_CHECKS}
    details = {}
    browsers = []

    async with async_playwright() as pw:
        exit_code = 1
        try:
            async def launch_context(pid, name, token):
                browser = await pw.chromium.launch(headless=True, args=browser_args)
                browsers.append(browser)
                ctx = await browser.new_context(viewport={"width": 1400, "height": 900})
                page = await ctx.new_page()
                await unlock(page)
                await page.goto(BASE + "/", wait_until="domcontentloaded")
                await page.evaluate(
                    """([pid,name,tokKey,token])=>{
                        localStorage.setItem('pit:pid',pid);
                        localStorage.setItem('pit:name',name);
                        localStorage.setItem(tokKey,token);
                        localStorage.setItem('pit:autopitch','1');
                        localStorage.removeItem('pit:mat');
                    }""", [pid, name, f"pit:tok:{game_id}", token])
                await page.goto(BASE + f"/game/{game_id}", wait_until="domcontentloaded")
                return browser, ctx, page

            bA, cA, pA = await launch_context(pidA, "Alice", tokenA)
            bB, cB, pB = await launch_context(pidB, "Bob", tokenB)

            async def room_ready(page):
                return await page.evaluate(
                    "()=>{const r=document.querySelector('#room');"
                    "if(!r)return false;const s=getComputedStyle(r);"
                    "if(s.display==='none'||s.visibility==='hidden')return false;"
                    "return !!(window.__pit&&window.__pit.seats&&window.__pit.seats.length===2);}")

            await wait(lambda: room_ready(pA), timeout=30, poll=1)
            await wait(lambda: room_ready(pB), timeout=30, poll=1)

            try:
                checks["dockVisibleBob"] = await wait(lambda: pB.evaluate(
                    "()=>{const d=document.querySelector('#life-dock');"
                    "if(!d||!d.offsetParent)return false;"
                    "return document.querySelector('#life-dock-value')?.textContent.trim()==='20';}"),
                    timeout=15, poll=0.5)
            except TimeoutError:
                pass

            try:
                checks["spotlightOnAlice"] = await wait(lambda: pB.evaluate(
                    f"()=>{{const t=document.querySelector('#tiles');"
                    f"if(!t||!t.classList.contains('has-focus'))return false;"
                    f"const f=t.querySelector('.tile.is-focus');"
                    f"return !!f&&f.dataset.pid==='{pidA}';}}"), timeout=15, poll=0.5)
            except TimeoutError:
                pass

            for delta in ["-1", "-1", "-1", "-5"]:
                await pB.locator(f'#life-dock [data-delta="{delta}"]').click()
                await asyncio.sleep(0.1)

            try:
                checks["dockShows12"] = await wait(lambda: pB.evaluate(
                    "()=>document.querySelector('#life-dock-value')?.textContent.trim()==='12'"),
                    timeout=2, poll=0.3)
            except TimeoutError:
                pass

            try:
                checks["ownTileShows12"] = await wait(lambda: pB.evaluate(
                    f"()=>document.querySelector('.tile[data-pid=\"{pidB}\"] .life-value')"
                    f"?.textContent.trim()==='12'"), timeout=3, poll=0.5)
            except TimeoutError:
                pass

            try:
                checks["aliceSees12"] = await wait(lambda: pA.evaluate(
                    f"()=>document.querySelector('.tile[data-pid=\"{pidB}\"] .life-value')"
                    f"?.textContent.trim()==='12'"), timeout=20, poll=0.5)
            except TimeoutError:
                pass

            try:
                checks["serverLife12"] = await wait(lambda: asyncio.get_event_loop().run_in_executor(
                    None, lambda: (lambda s: any(x.get("pid") == pidB and x.get("life") == 12
                    for x in s.get("seats", [])))(http_json("GET",
                    f"{BASE}/api/games/{game_id}/state", token=tokenA))), timeout=10, poll=0.5)
            except TimeoutError:
                pass

            try:
                checks["smallTileButtons"] = await pB.evaluate(
                    "()=>{const t=document.querySelector('#tiles.has-focus .tile[data-pid]:not(.is-focus)');"
                    "if(!t)return false;const b=t.querySelector('.life-plus');"
                    "return !!b&&b.getBoundingClientRect().height>10;}")
            except Exception:
                pass

            try:
                await pA.locator('#life-dock [data-delta="1"]').click()
                checks["aliceDock21"] = await wait(lambda: pA.evaluate(
                    "()=>document.querySelector('#life-dock-value')?.textContent.trim()==='21'"),
                    timeout=2, poll=0.3)
            except TimeoutError:
                pass

            try:
                checks["bobSeesAlice21"] = await wait(lambda: pB.evaluate(
                    f"()=>document.querySelector('.tile[data-pid=\"{pidA}\"] .life-value')"
                    f"?.textContent.trim()==='21'"), timeout=20, poll=0.5)
            except TimeoutError:
                pass

            try:
                for _ in range(2):
                    await pB.locator('#life-dock [data-delta="-5"]').click()
                    await asyncio.sleep(0.1)
                checks["lowLifeClass"] = await wait(lambda: pB.evaluate(
                    "()=>document.querySelector('#life-dock')?.classList.contains('is-low')"),
                    timeout=2, poll=0.3)
            except TimeoutError:
                pass

            try:
                await pB.screenshot(path=str(TEST_RESULTS / "life_bob.png"))
            except Exception:
                pass

        except Exception as exc:
            print(f"Exception: {exc}", file=sys.stderr)
            import traceback; traceback.print_exc()
        finally:
            for name in ALL_CHECKS:
                status = "PASS" if checks.get(name) else "FAIL"
                print(f"{status} {name}")
            passed = all(bool(v) for v in checks.values())
            result = {"pass": bool(passed), "checks": checks, "details": details}
            (TEST_RESULTS / "e2e_life.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
            for b in browsers:
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass
            exit_code = 0 if passed else 1

    return exit_code


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
