"""E2E test for card notes."""
import asyncio, sys, time
from e2e_common import (open_table, ok, js, until, run, TEST_RESULTS)


async def body(pw, checks, details):
    table = await open_table(pw, ["Alice", "Bob"])
    a = table["people"]["Alice"]["page"]
    b = table["people"]["Bob"]["page"]

    for pg in (a, b):
        await until(pg, "() => window.__pit.cardUI && window.__pit.cards.length > 1000", 60)

    seed = int(time.time())
    cid = await js(a, "(seed) => { const cs = window.__pit.cards.filter(c => !c.hero && c.text); return cs[seed % cs.length].id; }", seed)

    async def show(page):
        await js(page, "(id) => { window.__pit.cardUI.preview(window.__pit.cards.find(c => c.id === id)); }", cid)

    # Show card on a and wait for notes to load
    await show(a)
    await until(a, "() => { const l = document.querySelector('#notes-list'); return !!l && [...l.children].every(c => c.textContent !== 'Loading…'); }", 10)
    n0 = int(await js(a, "() => parseInt(document.querySelector('#notes-count').textContent) || 0"))

    # Check 1: panelShown
    await ok(checks, "panelShown", js(a, """() => {
        return !!document.querySelector('#card-notes #notes-form') && document.querySelector('#notes-add')?.disabled === true;
    }"""))

    # Check 2: counterUpdates + addEnabled
    text = f"Test note <b>x</b> {seed}"
    await a.fill("#notes-input", text)
    await ok(checks, "counterUpdates", js(a, """(expected) => {
        return document.querySelector('#notes-left')?.textContent === expected;
    }""", str(280 - len(text))))
    await ok(checks, "addEnabled", js(a, "() => !document.querySelector('#notes-add').disabled"))

    # Check 3: Click add
    await a.click("#notes-add")
    await ok(checks, "noteAppears", until(a, """(text) => {
        const el = document.querySelector('#notes-list .note .note-text');
        return el && el.textContent === text;
    }""", 5, text))
    await ok(checks, "htmlNotRendered", js(a, "() => !document.querySelector('#notes-list .note-text b')"))
    await ok(checks, "countUp", js(a, """(expected) => {
        return document.querySelector('#notes-count')?.textContent === expected;
    }""", str(n0 + 1)))
    await ok(checks, "inputCleared", js(a, "() => document.querySelector('#notes-input').value === ''"))
    await ok(checks, "authorShown", js(a, """() => {
        const el = document.querySelector('#notes-list .note .note-by');
        return el && el.textContent === 'Alice';
    }"""))
    await ok(checks, "ownDelete", js(a, "() => !!document.querySelector('#notes-list .note .note-del')"))

    # Screenshot after step 3
    await a.screenshot(path=str(TEST_RESULTS / "notes.png"))

    # Check 4: Bob sees note
    await show(b)
    await ok(checks, "bobSeesNote", until(b, """(text) => {
        const el = document.querySelector('#notes-list .note .note-text');
        return el && el.textContent === text;
    }""", 8, text))
    await ok(checks, "bobNoDelete", js(b, "() => !document.querySelector('#notes-list .note .note-del')"))

    # Check 5: Delete note from a
    await a.click("#notes-list .note .note-del")
    await ok(checks, "deleted", until(a, """(text) => {
        const els = document.querySelectorAll('#notes-list .note-text');
        return [...els].every(el => el.textContent !== text);
    }""", 5, text))

    # Check 6: slashFocusesLookup on b
    await b.click("#table-name")
    await b.keyboard.press("/")
    await ok(checks, "slashFocusesLookup", js(b, "() => document.activeElement.id === 'search'"))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_notes", body)))
