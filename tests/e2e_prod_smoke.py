"""Production smoke test: after a deploy, proves the served build works end to end (assets, API, room UI). Env: BASE (default https://pit-table.vercel.app), SITE_PW (site password; optional on dev).

Writes exactly one private table and deletes it at the end.
Posts no notes and no learned examples."""
import asyncio
import json
import os
import secrets
import sys
from pathlib import Path

from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "https://pit-table.vercel.app")


async def api(page, method, path, body=None, token=None):
    """Make an API call inside the page context so gate cookies are sent."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    result = await page.evaluate(
        """async ([method, path, body, headers]) => {
            const opts = { method, headers };
            if (body) opts.body = JSON.stringify(body);
            const r = await fetch(path, opts);
            let json = null;
            try { json = await r.json(); } catch(e) {}
            return { status: r.status, json };
        }""",
        [method, path, body, headers],
    )
    return result


async def main():
    c = {}
    details = {}
    game_id = None
    host_token = None

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            args=[
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
                "--no-sandbox",
            ]
        )
        context = await browser.new_context(
            permissions=["camera", "microphone"],
            viewport={"width": 1400, "height": 900},
        )
        page = await context.new_page()

        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))

        # --- Gate ---
        try:
            site_pw = os.environ.get("SITE_PW")
            await page.goto(BASE + "/", wait_until="domcontentloaded")

            if site_pw:
                pw_input = page.locator("input[name=password]")
                if await pw_input.count() > 0:
                    await pw_input.fill(site_pw)
                    await page.click("button[type=submit]")
                    await page.wait_for_selector("#btn-create", timeout=15000)
                    c["gate"] = True
            else:
                # No SITE_PW set — check if password is required
                pw_input = page.locator("input[name=password]")
                btn_create = page.locator("#btn-create")
                try:
                    await btn_create.wait_for(timeout=5000)
                    c["gate"] = True
                except Exception:
                    if await pw_input.count() > 0:
                        print("SITE_PW is required for this site", file=sys.stderr)
                        await browser.close()
                        sys.exit(2)
                    # Neither appeared — wait longer
                    await page.wait_for_selector("#btn-create", timeout=15000)
                    c["gate"] = True
        except Exception as e:
            c["gate"] = False
            details["gate"] = str(e)

        # --- health ---
        try:
            r = await api(page, "GET", "/api/health")
            j = r.get("json") or {}
            ok = r["status"] == 200 and j.get("ok") is True and j.get("redis") is True
            c["health"] = ok
            if not ok:
                details["health"] = {"status": r["status"], "json": j}
        except Exception as e:
            c["health"] = False
            details["health"] = str(e)

        # --- ice ---
        try:
            r = await api(page, "GET", "/api/ice")
            j = r.get("json") or {}
            servers = j.get("iceServers", [])
            ok = r["status"] == 200 and isinstance(servers, list) and len(servers) > 0
            c["ice"] = ok
            if not ok:
                details["ice"] = {"status": r["status"], "count": len(servers)}
        except Exception as e:
            c["ice"] = False
            details["ice"] = str(e)

        # --- assets ---
        try:
            asset_paths = [
                "/css/features.css",
                "/js/room.js",
                "/js/tile-layer.js",
                "/js/card-terms.js",
                "/js/dice-ui.js",
                "/js/crop-xfer.js",
                "/data/cards.json",
                "/data/keywords.json",
                "/data/glossary.json",
                "/index/meta.json",
            ]
            failing = []
            for path in asset_paths:
                r = await page.evaluate(
                    "async (path) => { const r = await fetch(path); return r.status; }",
                    path,
                )
                if r != 200:
                    failing.append({"path": path, "status": r})
            c["assets"] = len(failing) == 0
            if failing:
                details["assets"] = failing
        except Exception as e:
            c["assets"] = False
            details["assets"] = str(e)

        # --- glossary ---
        try:
            r = await page.evaluate(
                "async () => { const r = await fetch('/data/glossary.json'); return await r.json(); }"
            )
            terms = r.get("terms", {})
            count = len(terms) if isinstance(terms, dict) else 0
            c["glossary"] = count >= 250
            details["glossary"] = {"termCount": count}
        except Exception as e:
            c["glossary"] = False
            details["glossary"] = str(e)

        # --- index ---
        try:
            r = await page.evaluate(
                "async () => { const r = await fetch('/index/meta.json'); return await r.json(); }"
            )
            n = r.get("n", 0)
            dim = r.get("dim", 0)
            model = r.get("model", "")
            c["index"] = n >= 15000 and dim == 768
            details["index"] = {"n": n, "dim": dim, "model": model}
        except Exception as e:
            c["index"] = False
            details["index"] = str(e)

        # --- create ---
        try:
            pid1 = "pSmk" + secrets.token_hex(10)
            r = await api(page, "POST", "/api/games", {
                "format": "Ultimate Pit Fight",
                "language": "English",
                "visibility": "private",
                "seatLimit": 2,
                "playerName": "Smoke",
                "pid": pid1,
            })
            j = r.get("json") or {}
            game_id = j.get("id")
            host_token = j.get("token")
            c["create"] = r["status"] == 201 and game_id is not None and host_token is not None
            if not c["create"]:
                details["create"] = {"status": r["status"], "json": j}
        except Exception as e:
            c["create"] = False
            details["create"] = str(e)

        # --- join (skip if create failed) ---
        pid2 = None
        try:
            if not game_id:
                raise RuntimeError("skipped: create failed")
            pid2 = "pSmk" + secrets.token_hex(10)
            r = await api(page, "POST", f"/api/games/{game_id}/join", {
                "pid": pid2,
                "name": "Smoke2",
            })
            j = r.get("json") or {}
            join_token = j.get("token")
            c["join"] = r["status"] == 200 and join_token is not None
            if not c["join"]:
                details["join"] = {"status": r["status"], "json": j}
        except Exception as e:
            c["join"] = False
            details["join"] = str(e)

        # --- start (skip if create failed) ---
        try:
            if not game_id or not host_token:
                raise RuntimeError("skipped: create failed")
            r = await api(page, "POST", f"/api/games/{game_id}/action", {
                "type": "start"
            }, token=host_token)
            start_ok = r["status"] == 200

            # Get state to verify turn
            r2 = await api(page, "GET", f"/api/games/{game_id}/state", token=host_token)
            j2 = r2.get("json") or {}
            turn = j2.get("turn")
            rolls_ok = False
            current_ok = False
            if turn:
                rolls = turn.get("rolls", [])
                rolls_ok = isinstance(rolls, list) and len(rolls) == 2
                current = turn.get("current")
                current_ok = current in (pid1, pid2)

            c["start"] = start_ok and rolls_ok and current_ok
            if not c["start"]:
                details["start"] = {
                    "startStatus": r["status"],
                    "rollsOk": rolls_ok,
                    "currentOk": current_ok,
                    "turn": turn,
                }
        except Exception as e:
            c["start"] = False
            details["start"] = str(e)

        # --- roll (skip if create failed) ---
        try:
            if not game_id or not host_token:
                raise RuntimeError("skipped: create failed")
            r = await api(page, "POST", f"/api/games/{game_id}/action", {
                "type": "roll",
                "sides": 20
            }, token=host_token)
            j = r.get("json") or {}
            value = j.get("value", 0)
            roll_ok = r["status"] == 200 and isinstance(value, int) and 1 <= value <= 20
            c["roll"] = roll_ok
            if not roll_ok:
                details["roll"] = {"status": r["status"], "json": j}

            # rollBadSides
            r2 = await api(page, "POST", f"/api/games/{game_id}/action", {
                "type": "roll",
                "sides": 7
            }, token=host_token)
            c["rollBadSides"] = r2["status"] == 400
            if not c["rollBadSides"]:
                details["rollBadSides"] = {"status": r2["status"]}
        except Exception as e:
            c["roll"] = False
            details["roll"] = str(e)
            c.setdefault("rollBadSides", False)

        # --- notesRead (skip if create failed) ---
        try:
            if not game_id or not host_token:
                raise RuntimeError("skipped: create failed")
            r = await api(page, "GET", f"/api/games/{game_id}/notes?card=command-and-conquer", token=host_token)
            j = r.get("json") or {}
            notes = j.get("notes")
            c["notesRead"] = r["status"] == 200 and isinstance(notes, list)
            if not c["notesRead"]:
                details["notesRead"] = {"status": r["status"], "json": j}
        except Exception as e:
            c["notesRead"] = False
            details["notesRead"] = str(e)

        # --- learnRead (skip if create failed) ---
        try:
            if not game_id or not host_token:
                raise RuntimeError("skipped: create failed")
            r = await api(page, "GET", f"/api/games/{game_id}/learn?v=smoke-test", token=host_token)
            j = r.get("json") or {}
            items = j.get("items")
            c["learnRead"] = r["status"] == 200 and isinstance(items, list)
            if not c["learnRead"]:
                details["learnRead"] = {"status": r["status"], "json": j}
        except Exception as e:
            c["learnRead"] = False
            details["learnRead"] = str(e)

        # --- roomUi (skip if create failed) ---
        try:
            if not game_id or not host_token:
                raise RuntimeError("skipped: create failed")

            # Set localStorage for the room
            await page.evaluate(
                """([pid, name, gameId, token]) => {
                    localStorage.setItem('pit:pid', pid);
                    localStorage.setItem('pit:name', name);
                    localStorage.setItem('pit:tok:' + gameId, token);
                }""",
                [pid1, "Smoke", game_id, host_token],
            )

            await page.goto(f"{BASE}/game/{game_id}?norecog=1", wait_until="domcontentloaded")

            # Wait for __pit.seats to have 2 entries (up to 30s)
            seats_ready = False
            for _ in range(60):
                ready = await page.evaluate(
                    "() => window.__pit && window.__pit.seats && window.__pit.seats.length === 2"
                )
                if ready:
                    seats_ready = True
                    break
                await asyncio.sleep(0.5)

            if not seats_ready:
                raise RuntimeError("timeout waiting for __pit.seats to have 2 entries")

            # Check required selectors
            selectors = [
                "#ctl-draw",
                "#ctl-counter",
                "#life-dock-host",
                "#card-notes",
                "#pitch-switch",
            ]
            missing = []
            for sel in selectors:
                try:
                    await page.wait_for_selector(sel, timeout=5000, state="attached")
                except Exception:
                    missing.append(sel)

            # Check .tile .tl-layer (up to 20s)
            try:
                await page.wait_for_selector(".tile .tl-layer", timeout=20000, state="attached")
            except Exception:
                missing.append(".tile .tl-layer")

            c["roomUi"] = len(missing) == 0
            if missing:
                details["roomUi"] = {"missing": missing}
        except Exception as e:
            c["roomUi"] = False
            details["roomUi"] = str(e)

        # --- noPageErrors ---
        try:
            c["noPageErrors"] = len(page_errors) == 0
            if page_errors:
                details["noPageErrors"] = page_errors[:5]
        except Exception as e:
            c["noPageErrors"] = False
            details["noPageErrors"] = str(e)

        # --- cleanup (always runs) ---
        try:
            if game_id and host_token:
                r = await api(page, "POST", f"/api/games/{game_id}/delete", {}, token=host_token)
                c["cleanup"] = r["status"] == 200
                if not c["cleanup"]:
                    details["cleanup"] = {"status": r["status"]}
            else:
                c["cleanup"] = True
                details["cleanup"] = "skipped: no game to clean up"
        except Exception as e:
            c["cleanup"] = False
            details["cleanup"] = str(e)

        await browser.close()

    # --- Output results ---
    all_pass = all(c.values())

    for name, passed in c.items():
        status = "PASS" if passed else "FAIL"
        print(f"{status} {name}")

    result = {
        "pass": all_pass,
        "base": BASE,
        "checks": c,
        "details": details,
    }

    print(json.dumps(result))

    # Write to file
    out_path = Path("test-results/e2e_prod_smoke.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2))

    sys.exit(0 if all_pass else 1)


if __name__ == "__main__":
    asyncio.run(main())
