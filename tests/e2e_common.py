"""Shared helpers for Playwright async E2E tests."""
import asyncio, json, os, secrets, sys, time, urllib.request, traceback
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TEST_RESULTS = REPO_ROOT / "test-results"
BASE = os.environ.get("BASE", "http://localhost:8130")

_browsers = []


def http_json(method, url, payload=None, token=None):
    """Send an HTTP JSON request and return parsed response."""
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode())


def make_pid(prefix):
    """Generate a unique player ID with the given prefix."""
    return prefix + secrets.token_hex(11)


async def wait(pred, timeout, poll=0.5):
    """Poll pred until truthy or raise TimeoutError after timeout seconds."""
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


async def open_table(pw, names, spectators=(), seat_limit=None, viewport=(1400, 900), extra_args=None):
    """Create a private game, launch browsers for each person, and wait for room ready."""
    from gate_unlock import unlock

    browser_args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                    "--no-sandbox", "--disable-setuid-sandbox"]
    limit = seat_limit or max(2, len(names))
    pid0 = make_pid("pE2E")
    game = http_json("POST", BASE + "/api/games", {
        "format": "Ultimate Pit Fight", "language": "English",
        "visibility": "private", "seatLimit": limit,
        "playerName": names[0], "pid": pid0,
    })
    game_id = game["id"]
    people = {names[0]: {"pid": pid0, "token": game["token"], "page": None}}

    for name in names[1:]:
        pid = make_pid("pE2E")
        join = http_json("POST", f"{BASE}/api/games/{game_id}/join", {"pid": pid, "name": name})
        people[name] = {"pid": pid, "token": join["token"], "page": None}

    for name in spectators:
        pid = make_pid("pE2ESpec")
        join = http_json("POST", f"{BASE}/api/games/{game_id}/join",
                         {"pid": pid, "name": name, "as": "spectator"})
        people[name] = {"pid": pid, "token": join["token"], "page": None}

    browsers_list = []
    for name in list(names) + list(spectators):
        info = people[name]
        # extra_args: {name: [chromium flags]}, e.g. a fake camera file for one player
        browser = await pw.chromium.launch(headless=True, args=browser_args + list((extra_args or {}).get(name, [])))
        _browsers.append(browser)
        browsers_list.append(browser)
        ctx = await browser.new_context(viewport={"width": viewport[0], "height": viewport[1]})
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
            }""", [info["pid"], name, f"pit:tok:{game_id}", info["token"]])
        await page.goto(BASE + f"/game/{game_id}", wait_until="domcontentloaded")
        info["page"] = page

    expected_seats = len(names)
    for name in list(names) + list(spectators):
        page = people[name]["page"]
        await wait(
            lambda pg=page: pg.evaluate(
                "()=>!!document.querySelector('#room')&&"
                f"!!(window.__pit&&window.__pit.seats&&window.__pit.seats.length==={expected_seats})"),
            timeout=60, poll=1)

    return {"game_id": game_id, "browsers": browsers_list, "people": people}


async def ok(checks, name, coro_or_value):
    """Await result (if awaitable), store bool in checks, catch exceptions."""
    try:
        result = await coro_or_value if asyncio.iscoroutine(coro_or_value) or asyncio.isfuture(coro_or_value) else coro_or_value
        checks[name] = bool(result)
    except Exception as e:
        checks[name] = False
        print(f"  ({name}: {e})", file=sys.stderr)
    return checks[name]


async def js(page, expr, arg=None):
    """Shorthand for page.evaluate."""
    return await page.evaluate(expr, arg)


async def until(page, expr, timeout=5, arg=None):
    """Poll page.evaluate(expr, arg) until truthy or raise TimeoutError."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if await page.evaluate(expr, arg):
            return True
        await asyncio.sleep(0.3)
    raise TimeoutError(f"until timed out after {timeout}s")


def finish(test_name, checks, details=None):
    """Print PASS/FAIL per check, write JSON result, return exit code."""
    TEST_RESULTS.mkdir(parents=True, exist_ok=True)
    for name, val in checks.items():
        status = "PASS" if val else "FAIL"
        print(f"{status} {name}")
    passed = all(bool(v) for v in checks.values())
    result = {"pass": bool(passed), "checks": checks, "details": details or {}}
    (TEST_RESULTS / f"{test_name}.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return 0 if passed else 1


async def run(test_name, body):
    """Run an async test body with Playwright lifecycle management."""
    from playwright.async_api import async_playwright

    checks = {}
    details = {}
    async with async_playwright() as pw:
        try:
            await body(pw, checks, details)
            checks["noException"] = True
        except Exception:
            traceback.print_exc()
            checks["noException"] = False
        finally:
            for b in _browsers:
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass
            _browsers.clear()
    return finish(test_name, checks, details)

async def connected(page, timeout=60):
    """Wait until every peer connection of this page is up (status chip shows N/N connected, N >= 1)."""
    return await until(page, "() => { const m = /^(\\d+)\\/(\\d+) connected/.exec((document.querySelector('#conn-status')?.textContent || '').trim()); return !!m && m[1] === m[2] && Number(m[1]) >= 1; }", timeout)
