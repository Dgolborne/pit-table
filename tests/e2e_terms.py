"""E2E test for card preview terms rendering."""
import asyncio, sys
from e2e_common import (open_table, ok, js, until, run, TEST_RESULTS, BASE, make_pid, http_json)


async def body(pw, checks, details):
    """Run the terms E2E test against a single-player game."""
    table = await open_table(pw, ["Alice"], seat_limit=2)
    p = table["people"]["Alice"]["page"]

    await until(p, "() => window.__pit.cardUI && window.__pit.cards.length > 1000 && window.__pit.cardUI.terms && window.__pit.cardUI.terms.matcher", 60)

    async def show(id):
        """Preview a card by id."""
        await js(p, "(id) => { window.__pit.cardUI.preview(window.__pit.cards.find(c => c.id === id)); }", id)

    # Check 1: term links in preview text and type line
    await show('countdown-to-extinction-red')
    await asyncio.sleep(0.3)
    await ok(checks, "termInText", js(p, """() => !!document.querySelector('#preview-text .term-link[data-term="Banish"]')"""))
    await ok(checks, "oncePerCard", js(p, """() => {
        const links = document.querySelectorAll('#preview-text .term-link');
        const seen = {};
        for (const l of links) {
            const t = l.getAttribute('data-term');
            if (seen[t]) return false;
            seen[t] = true;
        }
        return true;
    }"""))
    await ok(checks, "commonNotInText", js(p, """() => !document.querySelector('#preview-text .term-link[data-term="Card"]')"""))
    await ok(checks, "typeLineTerms", js(p, """() => {
        const links = document.querySelectorAll('#preview-type .term-link');
        if (links.length < 2) return false;
        for (const l of links) { if (l.getAttribute('data-term') === 'Action') return true; }
        return false;
    }"""))
    await ok(checks, "keywordChipKept", js(p, """() => !!document.querySelector('#preview-text .kw-chip[data-kw="Blood Debt"]')"""))

    # Check 2: click Banish term link opens popover
    await p.click('#preview-text .term-link[data-term="Banish"]')
    await ok(checks, "popover", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            const pop = document.querySelector('#kw-pop');
            if (pop) {
                const name = pop.querySelector('.kw-pop-name');
                const text = pop.querySelector('.kw-pop-text');
                if (name && name.textContent.trim() === 'Banish' && text && text.textContent.includes('banished zone')) return true;
            }
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))
    await ok(checks, "popoverRule", js(p, """() => {
        const el = document.querySelector('.kw-pop-rule');
        return el && el.textContent.includes('8.5.1');
    }"""))

    # Screenshot after check 2 click (before Escape)
    await p.screenshot(path=str(TEST_RESULTS / "terms.png"))

    await p.keyboard.press("Escape")
    await ok(checks, "popoverCloses", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            if (!document.querySelector('#kw-pop')) return true;
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))

    # Check 3: click first type-line term link opens popover
    await p.click('#preview-type .term-link')
    await ok(checks, "typePopover", js(p, """async () => {
        for (let i = 0; i < 7; i++) {
            const pop = document.querySelector('#kw-pop');
            if (pop) {
                const text = pop.querySelector('.kw-pop-text');
                if (text && text.textContent.length > 20) return true;
            }
            await new Promise(r => setTimeout(r, 300));
        }
        return false;
    }"""))
    await p.keyboard.press("Escape")

    # Check 4: coverage - ratio of cards with term-links or kw-chips
    ratio = await js(p, """async () => {
        const cards = window.__pit.cards.filter(c => c.text).slice(0, 250);
        let hit = 0;
        for (let i = 0; i < cards.length; i += 23) {
            window.__pit.cardUI.preview(cards[i]);
            await new Promise(r => setTimeout(r, 50));
            const el = document.querySelector('#preview-text');
            if (el && (el.querySelector('.term-link') || el.querySelector('.kw-chip'))) hit++;
        }
        return hit / Math.ceil(cards.length / 23);
    }""")
    details["coverage"] = ratio
    await ok(checks, "coverage", ratio >= 0.6)

    # Check 5: textUnchanged - preview text matches card text after stripping markup
    mismatch = await js(p, """async () => {
        const cards = window.__pit.cards.filter(c => c.text).slice(0, 250);
        for (let i = 0; i < cards.length; i += 23) {
            const card = cards[i];
            window.__pit.cardUI.preview(card);
            await new Promise(r => setTimeout(r, 50));
            const lines = document.querySelectorAll('#preview-text p.ct-line');
            let rendered = '';
            for (const l of lines) rendered += (rendered ? '\\n' : '') + l.textContent;
            let expected = card.text.replace(/\\*\\*/g, '').replace(/\\*/g, '');
            expected = expected.replace(/(\\d?)\\{([rpdih])\\}/g, (_, d, t) => {
                const map = {r:'Resource',p:'Power',d:'Defense',i:'Intellect',h:'Life'};
                return (d ? d + ' ' : '') + map[t];
            });
            expected = expected.split('\\n').filter(l => l.trim()).join('\\n');
            const norm = s => s.replace(/\\s+/g, '');
            if (norm(rendered) !== norm(expected)) return card.id;
        }
        return null;
    }""")
    details["mismatch"] = mismatch
    await ok(checks, "textUnchanged", mismatch is None)

    # Check 6: xssSafe - inject XSS payload in typeText and text
    await ok(checks, "xssSafe", js(p, """() => {
        window.__pit.cardUI.preview({ id: 'x', name: 'X', img: 'AMA008', images: [], types: [], typeText: 'Action <img src=x onerror=window.__x=1>', text: 'Banish <img src=x onerror=window.__x=1> then intimidate.' });
        return window.__x === undefined && !document.querySelector('#preview-text img, #preview-type img') && !!document.querySelector('#preview-text .term-link[data-term="Banish"]');
    }"""))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_terms", body)))
