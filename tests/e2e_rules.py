"""E2E test for card preview rules rendering."""
import asyncio, sys
from e2e_common import (open_table, ok, js, until, run, TEST_RESULTS, BASE, make_pid, http_json)


async def body(pw, checks, details):
    """Run the rules E2E test against a single-player game."""
    table = await open_table(pw, ["Alice"], seat_limit=2)
    p = table["people"]["Alice"]["page"]

    await until(p, "() => window.__pit.cardUI && window.__pit.cards.length > 1000 && Object.keys(window.__pit.cardUI.glossary || {}).length > 50", 60)

    async def show(id):
        """Preview a card by id."""
        await js(p, "(id) => { window.__pit.cardUI.preview(window.__pit.cards.find(c => c.id === id)); }", id)

    # Check 1: countdown-to-extinction-red keyword chips and rows
    await show('countdown-to-extinction-red')
    await ok(checks, "kwChip", until(p, "() => !!document.querySelector('#preview-text .kw-chip[data-kw=\"Blood Debt\"]')", 3))
    await ok(checks, "createsRow", js(p, """() => {
        const el = document.querySelector('#preview-text [data-row="creates"] .card-link');
        return el && el.textContent.trim() === "Gate to i'Arathael";
    }"""))
    await ok(checks, "mentionsRow", js(p, """() => {
        const links = document.querySelectorAll('#preview-text [data-row="mentions"] .card-link');
        return links.length === 1 && links[0].textContent.trim() === "Darkest Hour";
    }"""))

    # Check 2: Blood Debt chip click opens popover
    await p.click('#preview-text .kw-chip[data-kw="Blood Debt"]')
    await ok(checks, "popoverOpens", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            const pop = document.querySelector('#kw-pop');
            if (pop) {
                const name = pop.querySelector('.kw-pop-name');
                const text = pop.querySelector('.kw-pop-text');
                if (name && name.textContent.trim() === 'Blood Debt' && text && text.textContent.includes('banished zone')) return true;
            }
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))
    await ok(checks, "popoverRule", js(p, """() => {
        const el = document.querySelector('.kw-pop-rule');
        return el && el.textContent.includes('8.3.11');
    }"""))
    await ok(checks, "popoverInView", js(p, """() => {
        const el = document.querySelector('.kw-pop-rule');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
    }"""))

    # Screenshot after check 2
    await p.screenshot(path=str(TEST_RESULTS / "rules.png"))

    # Check 3: Escape closes popover
    await p.keyboard.press("Escape")
    await ok(checks, "popoverCloses", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            if (!document.querySelector('#kw-pop')) return true;
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))

    # Check 4: Click creates link opens card
    await p.click('#preview-text [data-row="creates"] .card-link')
    await ok(checks, "linkOpensCard", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            const el = document.querySelector('#preview-name');
            if (el && el.textContent.trim() === "Gate to i'Arathael") return true;
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))

    # Check 5: numberedKeyword - find card with **Ward and preview it
    await ok(checks, "numberedKeyword", js(p, """async () => {
        const card = window.__pit.cards.find(c => c.text && c.text.includes('**Ward '));
        if (!card) return false;
        window.__pit.cardUI.preview(card);
        await new Promise(r => setTimeout(r, 500));
        return !!document.querySelector('#preview-text .kw-chip[data-kw="Ward"]');
    }"""))

    # Check 6: noRawAsterisks - scan 300 cards for raw ** in preview text
    await ok(checks, "noRawAsterisks", js(p, """async () => {
        const cards = window.__pit.cards.filter(c => c.text);
        let count = 0;
        for (let i = 0; i < cards.length; i += 17) {
            window.__pit.cardUI.preview(cards[i]);
            await new Promise(r => setTimeout(r, 50));
            const el = document.querySelector('#preview-text');
            if (el && el.textContent.includes('**')) count++;
        }
        return count === 0;
    }"""))

    # Check 7: xssSafe - inject XSS payload and verify it's neutralized
    await ok(checks, "xssSafe", js(p, """() => {
        window.__pit.cardUI.preview({ id: 'x', name: 'X', img: 'AMA008', images: [], types: [], text: '**<img src=x onerror=window.__xss=1>** <b>hi</b>' });
        return window.__xss !== 1 && document.querySelector('#preview-text img') === null && document.querySelector('#preview-text').textContent.includes('<b>hi</b>');
    }"""))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_rules", body)))
