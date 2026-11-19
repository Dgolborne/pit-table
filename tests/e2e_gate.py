"""Site password gate E2E (prod or dev): login form, wrong pw, right pw returns to deep link, cookie unlocks pages/API/assets.
Env: BASE, SITE_PW."""
import asyncio, json, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "https://pit-table.vercel.app")


async def main():
    c = {}
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page()
        await pg.goto(BASE + "/game/zzzz9999?x=1")
        c["loginForm"] = await pg.locator("input[name=password]").count() == 1
        await pg.fill("input[name=password]", "wrong")
        await pg.click("button[type=submit]")
        c["wrongRejected"] = await pg.locator(".error").count() == 1
        await pg.fill("input[name=password]", os.environ["SITE_PW"])
        await pg.click("button[type=submit]")
        await pg.wait_for_load_state("domcontentloaded")
        c["deepLinkKept"] = "/game/zzzz9999?x=1" in pg.url
        await pg.goto(BASE + "/")
        await pg.wait_for_selector("#btn-create", timeout=15000)
        c["lobby"] = True
        c["apiAndAssets"] = await pg.evaluate(
            "async () => [(await fetch('/api/lobby')).status, (await fetch('/index/meta.json')).status]") == [200, 200]
        await b.close()
    ok = all(c.values())
    print(json.dumps({"pass": ok, "checks": c}))
    return 0 if ok else 1

sys.exit(asyncio.run(main()))
