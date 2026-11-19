"""Lobby parity E2E: Competitive mode badge, Use last settings, Find Match. BASE env (default dev)."""
import asyncio, json, os, sys
from playwright.async_api import async_playwright
from gate_unlock import unlock

BASE = os.environ.get("BASE", "http://localhost:8130")


async def new_page(p, name):
    b = await p.chromium.launch()
    pg = await b.new_page(viewport={"width": 1400, "height": 900})
    await unlock(pg)
    await pg.goto(BASE + "/")
    await pg.evaluate("(n) => { localStorage.clear(); localStorage.setItem('pit:name', n); }", name)
    await pg.goto(BASE + "/")
    return b, pg


async def main():
    checks = {}
    async with async_playwright() as p:
        ba, a = await new_page(p, "Host")
        bb, b = await new_page(p, "Finder")
        try:
            # Create a public competitive table with a unique name.
            name = "Parity " + os.urandom(3).hex()
            await a.click("#btn-create")
            await a.click('[data-vis="public"]')
            await a.fill("#c-name", name)
            await a.select_option("#c-seats", "3")
            await a.click("#c-competitive + .knob")
            await a.click("#c-submit")
            await a.wait_for_url("**/game/**", timeout=30000)
            game_url = a.url
            # Use last settings: reopen the create dialog -> fields restored.
            await a.goto(BASE + "/")
            await a.click("#btn-create")
            checks["lastSettings"] = (await a.input_value("#c-name")) == name and \
                (await a.input_value("#c-seats")) == "3" and await a.is_checked("#c-competitive")
            # Lobby shows the competitive badge.
            await b.wait_for_selector(f'.table-card:has-text("{name}")', timeout=15000)
            badge = await b.inner_text(f'.table-card:has-text("{name}") .card-badge')
            checks["competitiveBadge"] = "⚔" in badge
            # Find Match joins an open public table (ours is fullest-first candidate or another open one).
            await b.click("#btn-find-match")
            await b.wait_for_url("**/game/**", timeout=30000)
            checks["findMatch"] = "/game/" in b.url
            checks["findMatchSameTable"] = b.url.split("?")[0] == game_url.split("?")[0]
        finally:
            await ba.close(); await bb.close()
    ok = checks.get("lastSettings") and checks.get("competitiveBadge") and checks.get("findMatch")
    print(json.dumps({"pass": bool(ok), "checks": checks}))
    return 0 if ok else 1

sys.exit(asyncio.run(main()))
