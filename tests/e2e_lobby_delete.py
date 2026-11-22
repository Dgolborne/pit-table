"""E2E: lobby trash icon deletes a table (the creator's token is in this browser).

Run from the repo root on PD2 with the Playwright venv.
"""
import asyncio
import json
import secrets
import sys
import urllib.request

sys.path.insert(0, "tests")
from playwright.async_api import async_playwright  # noqa: E402
from gate_unlock import unlock  # noqa: E402

BASE = "http://localhost:8130"


def http_json(method, url, payload=None):
    req = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None,
                                 headers={"Content-Type": "application/json"}, method=method)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


async def main():
    pid = "pDel" + secrets.token_hex(10)
    name = "Trash me " + secrets.token_hex(3)
    g = http_json("POST", BASE + "/api/games", {"format": "Ultimate Pit Fight", "language": "English",
                                                 "visibility": "public", "seatLimit": 2, "playerName": "Del",
                                                 "pid": pid, "name": name})
    checks = {}
    async with async_playwright() as pw:
        b = await pw.chromium.launch()
        p = await (await b.new_context(viewport={"width": 1280, "height": 900})).new_page()
        errors = []
        p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        p.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        await unlock(p)
        await p.goto(BASE + "/", wait_until="domcontentloaded")
        await p.evaluate("([k,t]) => localStorage.setItem(k,t)", [f"pit:tok:{g['id']}", g["token"]])
        await p.reload(wait_until="domcontentloaded")
        btn = p.locator(f'[data-del="{g["id"]}"]')
        await btn.wait_for(timeout=15000)
        checks["trashShown"] = await btn.is_visible()
        await btn.click()
        gone = False
        for _ in range(30):
            if await p.locator(f'[data-del="{g["id"]}"]').count() == 0:
                gone = True
                break
            await asyncio.sleep(0.5)
        checks["cardRemoved"] = gone
        try:
            http_json("GET", f"{BASE}/api/games/{g['id']}/info")
            checks["serverDeleted"] = False
        except urllib.error.HTTPError as e:
            checks["serverDeleted"] = e.code == 404
        bad = [e for e in errors if "favicon" not in e and "Failed to load resource" not in e]
        checks["noConsoleErrors"] = not bad
        await b.close()
    result = {"pass": all(checks.values()), "checks": checks, "game_id": g["id"]}
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["pass"] else 1)


asyncio.run(main())
