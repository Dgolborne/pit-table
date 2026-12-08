"""E2E test guarding how the draw/counter overlay coexists with other features."""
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
        await until(pg, "() => !!window.__tileLayer && !!document.querySelector('.tl-layer')", 60)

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

    # ---- 1. layerInertByDefault ----
    pe = await js(b, f"""() => {{
        const el = document.querySelector('.tile[data-pid="{pidA}"] .tl-layer');
        if (!el) return null;
        return getComputedStyle(el).pointerEvents;
    }}""")
    await ok(checks, "layerInertByDefault", pe == 'none')

    # ---- 2. clickStillFocuses ----
    has_other = await js(b, f"""() => !!document.querySelector('#tiles.has-focus .tile[data-pid]:not(.is-focus)')""")
    if not has_other:
        await ok(checks, "clickStillFocuses", True)
    else:
        target_pid = await js(b, """() => document.querySelector('#tiles.has-focus .tile[data-pid]:not(.is-focus)').dataset.pid""")
        tile_box = await b.evaluate("""(pid) => {
            const el = document.querySelector(`#tiles.has-focus .tile[data-pid="${pid}"]:not(.is-focus)`);
            const r = el.getBoundingClientRect();
            return {x: r.x, y: r.y};
        }""", target_pid)
        await b.mouse.click(tile_box["x"] + 30, tile_box["y"] + 60)
        focused_ok = False
        try:
            await until(b, f"""() => {{
                const el = document.querySelector('#tiles .tile.is-focus');
                return el && el.dataset.pid === '{target_pid}';
            }}""", 3)
            focused_ok = True
        except TimeoutError:
            pass
        await ok(checks, "clickStillFocuses", focused_ok)

    # ---- 3. spectatorNoCounterTool / spectatorCanDraw ----
    counter_hidden = await js(s, """() => {
        const el = document.querySelector('#ctl-counter');
        return !!el && el.classList.contains('is-hidden');
    }""")
    await ok(checks, "spectatorNoCounterTool", counter_hidden)

    await s.click("#ctl-draw")
    r_s = await box(s, pidA)
    await drag(s, r_s, 0.3, 0.4, 0.6, 0.55)
    stroke_ok = False
    try:
        await until(a, f"""() => {{
            const p = document.querySelector('.tile[data-pid="{pidA}"] path.tl-stroke');
            return !!p && p.getAttribute('stroke') === '#ffffff';
        }}""", 5)
        stroke_ok = True
    except TimeoutError:
        pass
    await ok(checks, "spectatorCanDraw", stroke_ok)
    await s.keyboard.press("Escape")

    # earlier strokes fade after 4 s; start this step from a clean tile so counts are stable
    try:
        await until(a, "() => document.querySelectorAll('path.tl-stroke').length === 0", 8)
    except TimeoutError:
        pass

    # ---- 4. Calibration blocks drawing ----
    await a.click("#ctl-draw")
    await a.click("#btn-calibrate")
    calib_banner_shown = False
    try:
        await until(a, "() => !!document.querySelector('.calib-banner')", 5)
        calib_banner_shown = True
    except TimeoutError:
        pass
    await ok(checks, "calibBannerShown", calib_banner_shown)

    n0 = await strokes(a, pidA)
    r_a = await box(a, pidA)
    await drag(a, r_a, 0.3, 0.4, 0.6, 0.55)
    await asyncio.sleep(0.5)
    n1 = await strokes(a, pidA)
    await ok(checks, "noInkWhileCalibrating", n1 == n0)

    # Cancel calibration
    await a.keyboard.press("Escape")
    calib_cancelled = False
    try:
        await until(a, "() => !document.querySelector('.calib-banner')", 5)
        calib_cancelled = True
    except TimeoutError:
        pass
    await ok(checks, "calibCancelled", calib_cancelled)

    # Drag again after calibration cancelled
    if await js(a, "() => document.querySelector('#ctl-draw')?.getAttribute('aria-pressed')") != 'true':
        await a.click("#ctl-draw")
    r_a2 = await box(a, pidA)
    await drag(a, r_a2, 0.3, 0.4, 0.6, 0.55)
    ink_after = False
    try:
        await until(a, "() => document.querySelectorAll('.tile.is-self .tl-ink path.tl-stroke').length >= 1", 3)
        ink_after = True
    except TimeoutError:
        pass
    await ok(checks, "inkAfterCalibration", ink_after)
    if await js(a, "() => document.querySelector('#ctl-draw')?.getAttribute('aria-pressed')") == 'true':
        await a.click("#ctl-draw")

    # ---- 5. toolButtonsToggle ----
    await a.click("#ctl-draw")
    draw_pressed = await js(a, """() => document.querySelector('#ctl-draw')?.getAttribute('aria-pressed')""")
    await ok(checks, "drawPressed", draw_pressed == 'true')

    await a.click("#ctl-counter")
    counter_state = await js(a, """() => ({
        counter: document.querySelector('#ctl-counter')?.getAttribute('aria-pressed'),
        draw: document.querySelector('#ctl-draw')?.getAttribute('aria-pressed'),
        htmlCounter: document.documentElement.classList.contains('tl-tool-counter'),
        htmlDraw: document.documentElement.classList.contains('tl-tool-draw'),
    })""")
    await ok(checks, "counterToggleOn", (
        counter_state["counter"] == 'true' and
        counter_state["draw"] == 'false' and
        counter_state["htmlCounter"] and
        not counter_state["htmlDraw"]
    ))

    await a.click("#ctl-counter")
    counter_state2 = await js(a, """() => ({
        counter: document.querySelector('#ctl-counter')?.getAttribute('aria-pressed'),
        draw: document.querySelector('#ctl-draw')?.getAttribute('aria-pressed'),
        htmlCounter: document.documentElement.classList.contains('tl-tool-counter'),
        htmlDraw: document.documentElement.classList.contains('tl-tool-draw'),
    })""")
    await ok(checks, "counterToggleOff", (
        counter_state2["counter"] == 'false' and
        counter_state2["draw"] == 'false' and
        not counter_state2["htmlCounter"] and
        not counter_state2["htmlDraw"]
    ))

    # ---- 6. counterLimit ----
    count_len = await js(a, f"""() => {{
        for (let i = 0; i < 30; i++) {{
            window.__tileLayer.addCounter('{pidA}', 0.1 + i * 0.02, 0.1 + i * 0.01);
        }}
        return window.__tileLayer.counters.get('{pidA}').length;
    }}""")
    await ok(checks, "counterLimit", count_len == 24)

    # Remove all counters
    remaining = await js(a, f"""() => {{
        const list = (window.__tileLayer.counters.get('{pidA}') || []).slice();
        for (const c of list) window.__tileLayer.removeCounter('{pidA}', c.id);
        return (window.__tileLayer.counters.get('{pidA}') || []).length;
    }}""")
    await ok(checks, "countersRemoved", remaining == 0)

    # ---- 7. hostileCounterMessages ----
    await js(a, f"""() => {{
        window.__tileLayer.addCounter('{pidA}', 0.5, 0.5, 'ok', 3);
    }}""")

    # Wait until b shows 1 .tl-counter in tile A
    try:
        await until(b, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter').length >= 1""", 6)
    except TimeoutError:
        pass

    # Forged messages from spectator s
    await s.evaluate(f"""() => {{
        window.__pit.mesh.broadcast({{t:'ctr', tile: '{pidA}', list: [{{id:'zz', x:.1, y:.1, v:9, label:'hack'}}]}});
    }}""")

    # Forged messages from b (not the owner)
    await b.evaluate(f"""() => {{
        window.__pit.mesh.broadcast({{t:'ctr', tile: '{pidA}', list: [{{id:'zz', x:.1, y:.1, v:9, label:'hack'}}]}});
    }}""")

    await asyncio.sleep(1.5)

    # On a the counters map for pidA still has exactly 1 entry with v 3
    hostile_a = await js(a, f"""() => {{
        const list = window.__tileLayer.counters.get('{pidA}') || [];
        return list.length === 1 && list[0].v === 3;
    }}""")
    await ok(checks, "hostileIgnoredOnOwner", hostile_a)

    # On b the tile A still shows exactly 1 counter with value text '3'
    hostile_b = await js(b, f"""() => {{
        const counters = document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter');
        if (counters.length !== 1) return false;
        return counters[0].textContent.trim().includes('3');
    }}""")
    await ok(checks, "hostileIgnoredOnPeer", hostile_b)

    # Owner broadcasts a message with invalid entries mixed in
    await a.evaluate(f"""() => {{
        const list = [
            {{id:'ok1', x:.2, y:.2, v:5, label:'<b>x</b>'}},
            {{id:'BAD!', x:.2, y:.2, v:1}},
            {{id:'ok2', x:2, y:.2, v:1}},
            {{id:'ok3', x:.3, y:.3, v:5000}}
        ];
        window.__pit.mesh.broadcast({{t:'ctr', tile: '{pidA}', list}});
    }}""")

    owner_validated = False
    try:
        await until(b, f"""() => {{
            const counters = document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter');
            if (counters.length !== 1) return false;
            const label = counters[0].querySelector('.tl-c-label');
            if (!label) return false;
            if (label.querySelector('b')) return false;
            return label.textContent.trim() === '<b>x</b>';
        }}""", 6)
        owner_validated = True
    except TimeoutError:
        pass
    await ok(checks, "ownerListValidated", owner_validated)

    # Screenshot
    TEST_RESULTS.mkdir(parents=True, exist_ok=True)
    await a.screenshot(path=str(TEST_RESULTS / "layer_guard.png"))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_layer_guard", body)))
