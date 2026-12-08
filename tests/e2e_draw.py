"""E2E test for draw/ink tool on camera tiles."""
import asyncio, sys, time
from e2e_common import (open_table, ok, js, until, run, connected, TEST_RESULTS)


async def body(pw, checks, details):
    table = await open_table(pw, ["Alice", "Bob"], spectators=["Sam"])
    a = table["people"]["Alice"]["page"]
    b = table["people"]["Bob"]["page"]
    s = table["people"]["Sam"]["page"]
    pidA = table["people"]["Alice"]["pid"]
    pidB = table["people"]["Bob"]["pid"]

    for pg in (a, b, s):
        await until(pg, "() => !!window.__tileLayer && !!document.querySelector('.tile[data-pid] .tl-layer')", 60)

    for pg in (a, b, s):
        await connected(pg)

    async def box(page, pid):
        return await page.evaluate(
            """(pid) => {
                const el = document.querySelector(`.tile[data-pid="${pid}"] .tl-layer`);
                const r = el.getBoundingClientRect();
                return {x: r.x, y: r.y, w: r.width, h: r.height};
            }""", pid)

    async def drag(page, r, x0, y0, x1, y1):
        sx, sy = r["x"] + x0 * r["w"], r["y"] + y0 * r["h"]
        ex, ey = r["x"] + x1 * r["w"], r["y"] + y1 * r["h"]
        await page.mouse.move(sx, sy)
        await page.mouse.down()
        for i in range(1, 9):
            t = i / 8
            await page.mouse.move(sx + (ex - sx) * t, sy + (ey - sy) * t)
            await asyncio.sleep(0.04)
        await page.mouse.up()

    async def strokes(page, pid):
        return await page.evaluate(
            """(pid) => document.querySelectorAll(`.tile[data-pid="${pid}"] .tl-ink path.tl-stroke`).length""", pid)

    # drawBtnAll
    await ok(checks, "drawBtnAll", js(a, "() => { const e = document.querySelector('#ctl-draw'); return !!e && e.offsetParent !== null; }") and
          js(b, "() => { const e = document.querySelector('#ctl-draw'); return !!e && e.offsetParent !== null; }") and
          js(s, "() => { const e = document.querySelector('#ctl-draw'); return !!e && e.offsetParent !== null; }"))

    # Record focusBefore
    focus_before = await js(b, "() => document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null")

    # Activate draw tool on b
    await b.click("#ctl-draw")
    await ok(checks, "toolOn", js(b, """() => {
        return document.documentElement.classList.contains('tl-tool-draw') &&
               document.querySelector('#ctl-draw')?.getAttribute('aria-pressed') === 'true';
    }"""))

    # Draw a stroke on Alice's tile from b
    r = await box(b, pidA)
    await drag(b, r, 0.3, 0.4, 0.6, 0.55)

    # localStroke
    await ok(checks, "localStroke", (await strokes(b, pidA)) >= 1)

    # remoteStroke on a
    await ok(checks, "remoteStroke", until(a, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-ink path.tl-stroke').length >= 1""", 5))

    # Screenshot right after remoteStroke
    await a.screenshot(path=str(TEST_RESULTS / "draw_alice.png"))

    # spectatorSees on s
    await ok(checks, "spectatorSees", until(s, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-ink path.tl-stroke').length >= 1""", 5))

    # colourBySeat — stroke color on a should be Alice's seat color
    await ok(checks, "colourBySeat", js(a, f"""() => {{
        const p = document.querySelector('.tile[data-pid="{pidA}"] .tl-ink path.tl-stroke');
        return p && p.getAttribute('stroke') === '#38bdf8';
    }}"""))

    # samePlace — normalised centre of stroke on a vs b within 0.12
    async def norm_centre(page, pid):
        return await page.evaluate("""(pid) => {
            const path = document.querySelector(`.tile[data-pid="${pid}"] .tl-ink path.tl-stroke`);
            const layer = document.querySelector(`.tile[data-pid="${pid}"] .tl-layer`);
            if (!path || !layer) return null;
            const pr = path.getBoundingClientRect();
            const lr = layer.getBoundingClientRect();
            return {cx: (pr.x + pr.width/2 - lr.x) / lr.width, cy: (pr.y + pr.height/2 - lr.y) / lr.height};
        }""", pid)

    nc_b = await norm_centre(b, pidA)
    nc_a = await norm_centre(a, pidA)
    same_place = False
    if nc_a and nc_b:
        same_place = abs(nc_a["cx"] - nc_b["cx"]) < 0.12 and abs(nc_a["cy"] - nc_b["cy"]) < 0.12
    await ok(checks, "samePlace", same_place)

    # spotlightUnchanged
    focus_after = await js(b, "() => document.querySelector('#tiles .tile.is-focus')?.dataset.pid || null")
    await ok(checks, "spotlightUnchanged", focus_after == focus_before)

    # noRecognition
    await ok(checks, "noRecognition", js(b, "() => { const el = document.querySelector('#preview-card'); return !el || el.classList.contains('is-hidden'); }"))

    # fades — strokes disappear after timeout
    await ok(checks, "fades", until(a, """() => document.querySelectorAll('.tl-ink path.tl-stroke').length === 0""", 8))

    # Ping: click on Alice's tile from b
    r = await box(b, pidA)
    await b.mouse.click(r["x"] + 0.5 * r["w"], r["y"] + 0.5 * r["h"])
    await ok(checks, "pingSeen", until(a, f"""() => !!document.querySelector('.tile[data-pid="{pidA}"] circle.tl-ping')""", 3))
    await ok(checks, "pingGone", until(a, """() => !document.querySelector('circle.tl-ping')""", 4))

    # badInkIgnored — malformed broadcasts should not create strokes
    await b.evaluate(f"""() => {{
        window.__pit.mesh.broadcast({{t:'ink', tile: '{pidA}', id:'x1', pts:[[5,5]]}});
        window.__pit.mesh.broadcast({{t:'ink', tile: '{pidA}', id:'<img>', pts:[[0.5,0.5]]}});
        window.__pit.mesh.broadcast({{t:'ink', tile:'nobody', id:'x2', pts:[[0.5,0.5]]}});
    }}""")
    await asyncio.sleep(1.5)
    await ok(checks, "badInkIgnored", (await strokes(a, pidA)) == 0)

    # toolOffOnEscape
    await b.keyboard.press("Escape")
    await ok(checks, "toolOffOnEscape", js(b, "() => !document.documentElement.classList.contains('tl-tool-draw')"))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_draw", body)))
