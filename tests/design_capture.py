"""Design-review screenshot capture for Pit Table.

Runs two device profiles (phone, desktop), captures screenshots of key screens,
and writes them to OUT/<profile>_<nn>_<name>.png. On failure writes .error.txt and continues.

Usage: python tests/design_capture.py
Env:   BASE  (default https://pit-table-demo.vercel.app)
       OUT   (default test-results/design)
"""
import asyncio
import json
import os
import secrets
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from playwright.async_api import async_playwright  # noqa: E402
from e2e_common import http_json, make_pid, wait  # noqa: E402

BASE = os.environ.get("BASE", "https://pit-table-demo.vercel.app")
OUT = Path(os.environ.get("OUT", "test-results/design"))

PROFILES = {
    "phone": {
        "viewport": {"width": 390, "height": 844},
        "is_mobile": True,
        "has_touch": True,
        "device_scale_factor": 2,
        "user_agent": (
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.6099.115 Mobile Safari/537.36"
        ),
    },
    "desktop": {
        "viewport": {"width": 1440, "height": 900},
        "is_mobile": False,
        "has_touch": False,
        "device_scale_factor": 1,
        "user_agent": None,
    },
}

FAKE_CAM_ARGS = [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
]


def _shot_path(profile: str, nn: str, name: str) -> Path:
    return OUT / f"{profile}_{nn}_{name}.png"


def _err_path(profile: str, nn: str, name: str) -> Path:
    return OUT / f"{profile}_{nn}_{name}.error.txt"


async def _screenshot(page, profile: str, nn: str, name: str, *, full_page: bool = False):
    """Take a screenshot and print the file written."""
    path = _shot_path(profile, nn, name)
    await page.screenshot(path=str(path), full_page=full_page)
    print(f"  wrote {path}")


async def _safe_step(coro, profile: str, nn: str, name: str):
    """Run an async screenshot step; on failure write .error.txt and continue."""
    try:
        await coro
    except Exception as exc:
        err = _err_path(profile, nn, name)
        err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
        print(f"  ERROR {profile}_{nn}_{name}: {exc}")


async def open_player(pw, game_id, pid, name, token, profile_cfg, args=None):
    """Launch a browser context for one player following the e2e_digital pattern."""
    launch_args = list(args or []) + ["--no-sandbox", "--disable-setuid-sandbox"]
    browser = await pw.chromium.launch(args=launch_args)

    ctx_kwargs = {
        "viewport": profile_cfg["viewport"],
        "is_mobile": profile_cfg["is_mobile"],
        "has_touch": profile_cfg["has_touch"],
        "device_scale_factor": profile_cfg["device_scale_factor"],
        "permissions": ["camera", "microphone"],
    }
    if profile_cfg.get("user_agent"):
        ctx_kwargs["user_agent"] = profile_cfg["user_agent"]

    ctx = await browser.new_context(**ctx_kwargs)
    page = await ctx.new_page()

    # Set localStorage identity then navigate to game
    await page.goto(BASE + "/", wait_until="domcontentloaded")
    await page.evaluate(
        "([pid, name, tokKey, token]) => {"
        "  localStorage.setItem('pit:pid', pid);"
        "  localStorage.setItem('pit:name', name);"
        "  localStorage.setItem(tokKey, token);"
        "}",
        [pid, name, f"pit:tok:{game_id}", token],
    )
    await page.goto(f"{BASE}/game/{game_id}?norecog=1", wait_until="domcontentloaded")
    return browser, page


async def capture_lobby(page, profile: str):
    """Screens 01 and 01b."""
    await page.goto(BASE + "/", wait_until="networkidle")
    await asyncio.sleep(1)

    async def _shot():
        await _screenshot(page, profile, "01", "lobby")

    async def _shot_full():
        await _screenshot(page, profile, "01b", "lobby_full", full_page=True)

    await _safe_step(_shot(), profile, "01", "lobby")
    await _safe_step(_shot_full(), profile, "01b", "lobby_full")


async def capture_create_dialog(page, profile: str):
    """Screen 02: click #btn-create and screenshot the dialog."""

    async def _step():
        await page.click("#btn-create")
        await asyncio.sleep(1)
        await _screenshot(page, profile, "02", "create")

    await _safe_step(_step(), profile, "02", "create")


async def capture_digital_game(pw, profile: str, profile_cfg: dict):
    """Screens 03-07: create a digital game, load precon, draw hand, card menu, opponent."""
    pa = make_pid("pDes")
    pb = make_pid("pDes")

    # Create game via API
    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Blitz",
            "language": "English",
            "visibility": "private",
            "seatLimit": 2,
            "playerName": "Digi",
            "pid": pa,
            "mode": "digital",
        },
    )
    ta = g["token"]
    j1 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pb, "name": "Cam", "as": "player"})
    tb = j1["token"]

    # Start game (ignore errors)
    try:
        http_json("POST", f"{BASE}/api/games/{g['id']}/action", {"type": "start"}, token=ta)
    except Exception:
        pass

    browsers = []
    host_page = None
    opp_page = None

    try:
        bh, host_page = await open_player(pw, g["id"], pa, "Digi", ta, profile_cfg, FAKE_CAM_ARGS)
        browsers.append(bh)
        bo, opp_page = await open_player(pw, g["id"], pb, "Cam", tb, profile_cfg, FAKE_CAM_ARGS)
        browsers.append(bo)

        # 03_digital_empty: wait for deck button to appear
        async def _step_03():
            await host_page.wait_for_selector('#dtable:not(.is-hidden) [data-dtp="deck"]', timeout=60000)
            await asyncio.sleep(1)
            await _screenshot(host_page, profile, "03", "digital_empty")

        await _safe_step(_step_03(), profile, "03", "digital_empty")

        # 04_deck_modal: open deck modal, search Rhinar Blitz, screenshot while modal is open
        async def _step_04():
            if await host_page.locator("#dice-overlay button", has_text="Close").is_visible():
                await host_page.locator("#dice-overlay button", has_text="Close").click()
            await host_page.click('[data-dtp="deck"]')
            await host_page.wait_for_selector("#dk-modal.is-active", timeout=15000)
            await host_page.fill("#dk-search", "Rhinar Blitz")
            await host_page.wait_for_selector(".dk-item:first-child:has-text('Rhinar')", timeout=15000)
            await asyncio.sleep(0.5)
            await _screenshot(host_page, profile, "04", "deck_modal")

        await _safe_step(_step_04(), profile, "04", "deck_modal")

        # Load the precon (click first .dk-item, wait for #dk-load enabled, click it)
        async def _load_precon():
            await host_page.locator(".dk-item").first.click()
            for _ in range(60):
                if await host_page.locator("#dk-load").is_enabled():
                    break
                await asyncio.sleep(0.25)
            await host_page.click("#dk-load")
            # Wait for hand to appear
            await host_page.wait_for_selector(".dtp-hand", timeout=30000)

        try:
            await _load_precon()
        except Exception as exc:
            err = _err_path(profile, "04b", "load_precon")
            err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
            print(f"  ERROR {profile}_04b_load_precon: {exc}")

        # 05_digital_hand: click drawup and screenshot
        async def _step_05():
            await host_page.click('[data-dtp="drawup"]')
            for _ in range(60):
                n = await host_page.locator(".dtp-hand .dtp-card").count()
                if n >= 4:
                    break
                await asyncio.sleep(0.25)
            await asyncio.sleep(1)
            await _screenshot(host_page, profile, "05", "digital_hand")

        await _safe_step(_step_05(), profile, "05", "digital_hand")

        # 06_card_menu: click first card in hand and screenshot the menu
        async def _step_06():
            await host_page.locator(".dtp-hand .dtp-card").first.click()
            await host_page.wait_for_selector(".dtp-menu", timeout=15000)
            await asyncio.sleep(0.5)
            await _screenshot(host_page, profile, "06", "card_menu")

        await _safe_step(_step_06(), profile, "06", "card_menu")

        # Press Escape to close menu
        try:
            await host_page.keyboard.press("Escape")
            await asyncio.sleep(0.5)
        except Exception:
            pass

        # 07_digital_opponent: screenshot the opponent page
        async def _step_07():
            await asyncio.sleep(2)
            await _screenshot(opp_page, profile, "07", "digital_opponent")

        await _safe_step(_step_07(), profile, "07", "digital_opponent")

    finally:
        for b in browsers:
            try:
                await b.close()
            except Exception:
                pass


async def capture_webcam_game(pw, profile: str, profile_cfg: dict):
    """Screens 08 and 08b: create a normal game with fake camera, screenshot room."""
    pa = make_pid("pDes")
    pb = make_pid("pDes")

    # Create game via API (no mode = webcam)
    g = http_json(
        "POST",
        BASE + "/api/games",
        {
            "format": "Blitz",
            "language": "English",
            "visibility": "private",
            "seatLimit": 2,
            "playerName": "Host",
            "pid": pa,
        },
    )
    ta = g["token"]
    j1 = http_json("POST", f"{BASE}/api/games/{g['id']}/join", {"pid": pb, "name": "Guest", "as": "player"})
    tb = j1["token"]

    # Start game (ignore errors)
    try:
        http_json("POST", f"{BASE}/api/games/{g['id']}/action", {"type": "start"}, token=ta)
    except Exception:
        pass

    browsers = []
    host_page = None

    try:
        bh, host_page = await open_player(pw, g["id"], pa, "Host", ta, profile_cfg, FAKE_CAM_ARGS)
        browsers.append(bh)
        bo, opp_page = await open_player(pw, g["id"], pb, "Guest", tb, profile_cfg, FAKE_CAM_ARGS)
        browsers.append(bo)

        # Wait for #room and both tiles to show
        async def _wait_room():
            await host_page.wait_for_selector("#room", timeout=60000)
            await wait(
                lambda: host_page.evaluate(
                    "() => document.querySelectorAll('.tile').length >= 2"
                ),
                timeout=60,
                poll=1,
            )

        try:
            await _wait_room()
        except Exception as exc:
            err = _err_path(profile, "08w", "webcam_wait")
            err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
            print(f"  ERROR {profile}_08w_webcam_wait: {exc}")

        # 08_webcam_room
        async def _step_08():
            await asyncio.sleep(2)
            await _screenshot(host_page, profile, "08", "webcam_room")

        await _safe_step(_step_08(), profile, "08", "webcam_room")

        # 08b_webcam_full (full page)
        async def _step_08b():
            await _screenshot(host_page, profile, "08b", "webcam_full", full_page=True)

        await _safe_step(_step_08b(), profile, "08b", "webcam_full")

    finally:
        for b in browsers:
            try:
                await b.close()
            except Exception:
                pass


async def run_profile(pw, profile_name: str, profile_cfg: dict):
    """Run all screens for one device profile."""
    print(f"\n=== Profile: {profile_name} ===")

    # Screens 01, 01b, 02 — lobby and create dialog (no game needed)
    launch_args = ["--no-sandbox", "--disable-setuid-sandbox"]
    browser = await pw.chromium.launch(args=launch_args)
    ctx_kwargs = {
        "viewport": profile_cfg["viewport"],
        "is_mobile": profile_cfg["is_mobile"],
        "has_touch": profile_cfg["has_touch"],
        "device_scale_factor": profile_cfg["device_scale_factor"],
    }
    if profile_cfg.get("user_agent"):
        ctx_kwargs["user_agent"] = profile_cfg["user_agent"]
    ctx = await browser.new_context(**ctx_kwargs)
    page = await ctx.new_page()

    try:
        await capture_lobby(page, profile_name)
        await capture_create_dialog(page, profile_name)
    finally:
        try:
            await browser.close()
        except Exception:
            pass

    # Screens 03-07 — digital game
    try:
        await capture_digital_game(pw, profile_name, profile_cfg)
    except Exception as exc:
        err = _err_path(profile_name, "dig", "digital_game")
        err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
        print(f"  ERROR {profile_name}_dig_digital_game: {exc}")

    # Screens 08, 08b — webcam game
    try:
        await capture_webcam_game(pw, profile_name, profile_cfg)
    except Exception as exc:
        err = _err_path(profile_name, "wc", "webcam_game")
        err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
        print(f"  ERROR {profile_name}_wc_webcam_game: {exc}")


async def main():
    OUT.mkdir(parents=True, exist_ok=True)
    print(f"BASE={BASE}  OUT={OUT}")

    async with async_playwright() as pw:
        for profile_name, profile_cfg in PROFILES.items():
            try:
                await run_profile(pw, profile_name, profile_cfg)
            except Exception as exc:
                err = _err_path(profile_name, "all", "profile")
                err.write_text(f"{type(exc).__name__}: {exc}\n\n{traceback.format_exc()}", encoding="utf-8")
                print(f"  FATAL profile {profile_name}: {exc}")

    print("\nDone.")


if __name__ == "__main__":
    asyncio.run(main())
