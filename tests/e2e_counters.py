"""E2E test for counters on camera tiles."""
import asyncio, sys, time
from e2e_common import (open_table, ok, js, until, run, connected, TEST_RESULTS)


async def body(pw, checks, details):
    table = await open_table(pw, ["Alice", "Bob"])
    a = table["people"]["Alice"]["page"]
    b = table["people"]["Bob"]["page"]
    pidA = table["people"]["Alice"]["pid"]
    pidB = table["people"]["Bob"]["pid"]

    for pg in (a, b):
        await until(pg, "() => !!window.__tileLayer && !!document.querySelector('.tile[data-pid] .tl-layer')", 60)

    for pg in (a, b):
        await connected(pg)

    async def box(page, pid):
        return await page.evaluate(
            """(pid) => {
                const el = document.querySelector(`.tile[data-pid="${pid}"] .tl-layer`);
                const r = el.getBoundingClientRect();
                return {x: r.x, y: r.y, w: r.width, h: r.height};
            }""", pid)

    async def cnt(page, pid):
        return await page.evaluate(
            """(pid) => document.querySelectorAll(`.tile[data-pid="${pid}"] .tl-counter`).length""", pid)

    async def val(page, pid):
        return await page.evaluate(
            """(pid) => {
                const el = document.querySelector(`.tile[data-pid="${pid}"] .tl-counter .tl-c-val`);
                return el ? el.textContent : null;
            }""", pid)

    # counterBtnShown
    await ok(checks, "counterBtnShown", js(a, "() => { const e = document.querySelector('#ctl-counter'); return !!e && !e.classList.contains('is-hidden'); }"))

    # Activate counter tool and place a counter on Alice's tile
    await a.click("#ctl-counter")
    r = await box(a, pidA)
    await a.mouse.click(r["x"] + 0.4 * r["w"], r["y"] + 0.5 * r["h"])

    # placed
    await ok(checks, "placed", until(a, f"""() => {{
        const c = document.querySelector('.tile[data-pid="{pidA}"] .tl-counter');
        return !!c && c.classList.contains('is-mine') && c.querySelector('.tl-c-val')?.textContent === '1';
    }}""", 3))

    # bobSees
    await ok(checks, "bobSees", until(b, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter').length === 1""", 6))

    # bobReadOnly
    await ok(checks, "bobReadOnly", js(b, f"""() => {{
        const c = document.querySelector('.tile[data-pid="{pidA}"] .tl-counter');
        return !!c && !c.classList.contains('is-mine') && c.querySelectorAll('button').length === 0;
    }}"""))

    # Turn off tool, then click plus twice
    await a.keyboard.press("Escape")
    for _ in range(2):
        await a.evaluate(f"""() => {{
            const btn = document.querySelector('.tile[data-pid="{pidA}"] .tl-counter .tl-c-plus');
            if (btn) btn.click();
        }}""")

    # plusWorks
    await ok(checks, "plusWorks", until(a, f"""() => {{
        const el = document.querySelector('.tile[data-pid="{pidA}"] .tl-counter .tl-c-val');
        return el && el.textContent === '3';
    }}""", 3))

    # Screenshot right after plusWorks
    await a.screenshot(path=str(TEST_RESULTS / "counters_alice.png"))

    # bobSeesValue
    await ok(checks, "bobSeesValue", until(b, f"""() => {{
        const el = document.querySelector('.tile[data-pid="{pidA}"] .tl-counter .tl-c-val');
        return el && el.textContent === '3';
    }}""", 6))

    # notOnOthers — try placing counter on Bob's tile while tool is active
    await a.click("#ctl-counter")
    rb = await box(a, pidB)
    await a.mouse.click(rb["x"] + 0.5 * rb["w"], rb["y"] + 0.5 * rb["h"])
    await ok(checks, "notOnOthers", js(a, f"""() => {{
        const cnt = document.querySelectorAll('.tile[data-pid="{pidB}"] .tl-counter').length;
        const toast = document.querySelector('#toast');
        return cnt === 0 && !!toast && toast.textContent.includes('own cards');
    }}"""))
    await a.keyboard.press("Escape")

    # bobCannotForge — forged broadcast should be ignored
    await b.evaluate(f"""() => {{
        window.__pit.mesh.broadcast({{t:'ctr', tile: '{pidA}', list: []}});
    }}""")
    await asyncio.sleep(1.5)
    await ok(checks, "bobCannotForge", (await cnt(a, pidA)) == 1)

    # persistsReload
    await a.reload()
    await until(a, "() => !!window.__tileLayer && !!document.querySelector('.tl-layer')", 60)
    await ok(checks, "persistsReload", until(a, f"""() => {{
        const c = document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter');
        return c.length === 1 && c[0].querySelector('.tl-c-val')?.textContent === '3';
    }}""", 10))

    # bobStillSees
    await ok(checks, "bobStillSees", until(b, f"""() => {{
        const c = document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter');
        return c.length === 1 && c[0].querySelector('.tl-c-val')?.textContent === '3';
    }}""", 30))

    # autoCounter — pinning a card that auto-creates a counter
    await a.evaluate("""(pid) => {
        const ui = window.__pit.cardUI;
        const c = window.__pit.cards.find(x => x.id === 'countdown-to-extinction-red');
        ui.onPinned(pid, 0.2, 0.2, c);
        ui.onPinned(pid, 0.2, 0.2, c);
        const plain = window.__pit.cards.find(x => !x.extras && !/counter/i.test(x.text || ''));
        ui.onPinned(pid, 0.8, 0.2, plain);
    }""", pidA)
    await ok(checks, "autoCounter", js(a, f"""() => {{
        const tile = document.querySelector('.tile[data-pid="{pidA}"]');
        if (!tile) return false;
        const counters = tile.querySelectorAll('.tl-counter').length;
        const labels = [...tile.querySelectorAll('.tl-c-label')];
        return counters === 2 && labels.some(l => l.textContent.includes("Gate to i'Arathael"));
    }}"""))

    # labelEscaped — XSS in counter label should be escaped
    await a.evaluate("""(pid) => {
        window.__tileLayer.addCounter(pid, 0.7, 0.7, '<img src=x onerror=window.__x=1>');
    }""", pidA)
    await asyncio.sleep(0.5)
    await ok(checks, "labelEscaped", js(a, f"""() => {{
        if (window.__x !== undefined) return false;
        const tile = document.querySelector('.tile[data-pid="{pidA}"]');
        if (!tile) return false;
        const labels = [...tile.querySelectorAll('.tl-c-label')];
        const hasEscaped = labels.some(l => l.textContent.startsWith('<img'));
        const noImg = !tile.querySelector('.tl-c-label img');
        return hasEscaped && noImg;
    }}"""))

    # removed — delete all counters on Alice's tile
    for _ in range(10):
        remaining = await a.evaluate(f"""() => {{
            const btns = document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter .tl-c-del');
            if (btns.length === 0) return true;
            btns[0].click();
            return false;
        }}""")
        if remaining:
            break
        await asyncio.sleep(0.3)

    await ok(checks, "removed", until(a, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter').length === 0""", 3))

    # bobSeesRemoved
    await ok(checks, "bobSeesRemoved", until(b, f"""() => document.querySelectorAll('.tile[data-pid="{pidA}"] .tl-counter').length === 0""", 20))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_counters", body)))
