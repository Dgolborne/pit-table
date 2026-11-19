"""Shared E2E helper: pass the site password gate when SITE_PW is set (no-op otherwise)."""
import os


async def unlock(page, base=None):
    pw = os.environ.get("SITE_PW")
    if not pw:
        return
    base = base or os.environ.get("BASE", "http://localhost:8130")
    r = await page.request.post(base + "/__gate", form={"password": pw, "next": "/"}, max_redirects=0)
    assert r.status == 303, f"site gate login failed: {r.status}"
