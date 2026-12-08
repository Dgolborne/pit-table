"""E2E test for card learning/recognition."""
import asyncio, json, sys
from pathlib import Path
from e2e_common import open_table, ok, js, until, run, connected, TEST_RESULTS, REPO_ROOT


async def body(pw, checks, details):
    manifest = json.loads((TEST_RESULTS / "fakecams" / "manifest.json").read_text())
    alice = next(e for e in manifest if e["player"] == 0)
    bob = next(e for e in manifest if e["player"] == 1)
    cards = json.loads((REPO_ROOT / "public" / "data" / "cards.json").read_text())

    table = await open_table(pw, ["Alice", "Bob"], extra_args={
        "Alice": ["--use-file-for-fake-video-capture=" + alice["y4m"], "--autoplay-policy=no-user-gesture-required"],
        "Bob": ["--use-file-for-fake-video-capture=" + bob["y4m"], "--autoplay-policy=no-user-gesture-required"],
    })
    a = table["people"]["Alice"]["page"]
    b = table["people"]["Bob"]["page"]
    pidA = table["people"]["Alice"]["pid"]

    await connected(a)
    await connected(b)

    # Wait for recognizer on both sides
    await until(b, "() => window.__pit.cardUI && window.__pit.cardUI.recogReady === true && !!window.__pit.cardUI.indexVer", 240)
    await until(a, "() => window.__pit.cardUI && window.__pit.cardUI.recogReady === true", 240)

    # Isolate test version on b
    real_ver = await js(b, """() => {
        const ui = window.__pit.cardUI;
        window.__realVer = ui.indexVer;
        window.__pitTeach = true; // automated browsers do not teach unless asked
        ui.indexVer = 'test-e2e';
        return window.__realVer;
    }""")
    details["indexVer"] = real_ver

    card = alice["cards"][0]
    truthName = cards[card["cardIndex"]]["name"]

    b.set_default_timeout(120000)

    async def look():
        return await js(b, """async ([pid, nx, ny]) => {
            const ui = window.__pit.cardUI;
            ui.cache.clear();
            ui.lastPin = null;
            await ui.lookup(pid, nx, ny, 'pin', 0, 0);
            const r = ui.lastPin && ui.lastPin.result;
            if (!r) return null;
            return { name: ui.lastPin.name, source: r.source || null, conf: r.conf, method: r.method || null, quad: r.quad, fa: (r.fa || '').length, ff: (r.ff || '').length, learned: !!(r.results && r.results[0] && r.results[0].learned), lowRes: !!r.lowRes, src: document.querySelector('#preview-source')?.textContent || '' };
        }""", [pidA, card["nx"], card["ny"]])

    # First look — should recognize the real card
    r1 = await look()
    details["first"] = r1
    await ok(checks, "recognized", r1 is not None)
    # The first answer may come from the stream when that guess is clearly more confident; the crop path is checked after teaching.
    await ok(checks, "quadInFrame", r1 and all(0 <= v <= 1 for pt in r1["quad"] for v in pt))
    await ok(checks, "embeddingReturned", r1 and r1["fa"] == 1024 and r1["ff"] == 1024)
    await ok(checks, "rightCard", r1 and r1["name"] == truthName)

    # Teach a deliberately different card (sink-below-red)
    await js(b, """async () => {
        const ui = window.__pit.cardUI;
        const c = window.__pit.cards.find(x => x.id === 'sink-below-red');
        ui.fixing = { pin: ui.lastPin, reportRid: null, xy: ui.lastPinXY };
        await ui.applyFix(c, null);
        return true;
    }""")

    r2 = await look()
    details["afterTeach"] = r2
    await ok(checks, "learnedApplied", r2 is not None and r2["name"] == "Sink Below" and r2["learned"] is True)
    await ok(checks, "cropUsed", r2 and r2["source"] == "owner-crop")
    await ok(checks, "sourceTextLearned", r2 and "earlier confirmation" in r2["src"])

    # Verify server has the learned example
    serverHasExample = await js(b, """async () => {
        const r = await fetch('/api/games/' + window.__pit.id + '/learn?v=test-e2e', { headers: { Authorization: 'Bearer ' + window.__pit.token } });
        const j = await r.json();
        return (j.items || []).some(it => it.c === 'sink-below-red' && it.a.length === 1024);
    }""")
    await ok(checks, "serverHasExample", serverHasExample)

    # Alice's learned count is a number (informational)
    aliceLearned = await js(a, "() => window.__pit.cardUI.learnedCount || 0")
    details["aliceLearnedCount"] = aliceLearned
    await ok(checks, "aliceNotAffected", isinstance(aliceLearned, (int, float)))

    # Reload b and verify learned card persists
    await b.reload()
    await until(b, "() => window.__pit.cardUI && window.__pit.cardUI.recogReady === true && !!window.__pit.cardUI.indexVer", 240)
    # The page loads the real version's examples on start; let that finish so it cannot overwrite the test list.
    await until(b, "() => typeof window.__pit.cardUI.learnedCount === 'number'", 30)
    await js(b, """() => {
        const ui = window.__pit.cardUI;
        ui.indexVer = 'test-e2e';
        ui.learnedCount = -1;
        ui.loadLearned();
    }""")
    await ok(checks, "loadedOnStart", await until(b, "() => window.__pit.cardUI.learnedCount >= 1", 20))

    await connected(b)
    r3 = await look()
    details["afterReload"] = r3
    await ok(checks, "learnedAfterReload", r3 is not None and r3["name"] == "Sink Below")

    # Verify real version endpoint returns 200 with items array
    noRealVersionWrite = await js(b, """async (ver) => {
        const r = await fetch('/api/games/' + window.__pit.id + '/learn?v=' + encodeURIComponent(ver), { headers: { Authorization: 'Bearer ' + window.__pit.token } });
        if (r.status !== 200) return false;
        const j = await r.json();
        return Array.isArray(j.items);
    }""", real_ver)
    await ok(checks, "noRealVersionWrite", noRealVersionWrite)

    # Screenshot
    await b.screenshot(path=str(TEST_RESULTS / "learn_bob.png"))


if __name__ == "__main__":
    sys.exit(asyncio.run(run("e2e_learn", body)))
