"""Dev probe: does owner-side recognition answer over the WebRTC data channel? Run on PD2 against the dev server."""
import asyncio
import json
import urllib.request
from playwright.async_api import async_playwright

B = "http://localhost:8130"
CAM = "/mnt/storage/projects/pit-table/test-results/fakecams/p0.y4m"


def call(m, p, b=None, t=None):
    h = {"Content-Type": "application/json"}
    if t:
        h["Authorization"] = "Bearer " + t
    r = urllib.request.Request(B + p, data=json.dumps(b).encode() if b is not None else None, headers=h, method=m)
    return json.load(urllib.request.urlopen(r))


A = "pprobeA00000000000000000000000004"
BP = "pprobeB00000000000000000000000004"
g = call("POST", "/api/games", {"format": "Ultimate Pit Fight", "language": "English", "visibility": "private", "seatLimit": 2, "playerName": "A", "pid": A})
GID = g["id"]
jb = call("POST", f"/api/games/{GID}/join", {"pid": BP, "name": "B"})


async def open_page(p, pid, name, tok):
    b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-video-capture=" + CAM])
    pg = await b.new_page()
    pg.on('console', lambda m: print(name, m.text) if '[rtc]' in m.text else None)
    await pg.goto(B + "/")
    await pg.evaluate("([pid, name, k, tok]) => { localStorage.setItem('pit:pid', pid); localStorage.setItem('pit:name', name); localStorage.setItem(k, tok); localStorage.setItem('pit:debug', '1'); }",
                      [pid, name, "pit:tok:" + GID, tok])
    await pg.goto(B + "/game/" + GID)
    return b, pg


async def main():
    async with async_playwright() as p:
        ba, pa = await open_page(p, A, "A", g["token"])
        bb, pb = await open_page(p, BP, "B", jb["token"])
        await pa.wait_for_function("() => window.__pit && window.__pit.cardUI && window.__pit.cardUI.recogReady", timeout=300000)
        await pb.wait_for_timeout(4000)
        dc = "(pid) => { const p = window.__pit.mesh.peers.get(pid); return p ? [p.pc.connectionState, p.dc.readyState] : null; }"
        print("B->A dc", await pb.evaluate(dc, A), "A->B dc", await pa.evaluate(dc, BP))
        await pa.evaluate("() => { window.__got = []; const ui = window.__pit.cardUI; const orig = ui.handleData.bind(ui); ui.handleData = (pid, m) => { window.__got.push(m.t); return orig(pid, m); }; }")
        r = await pb.evaluate("""async (pid) => {
            const ui = window.__pit.cardUI; const t0 = Date.now();
            const p = new Promise(res => ui.pendingReplies.set('x1', r => res(r)));
            const ok = window.__pit.mesh.sendData(pid, {t: 'recog-req', id: 'x1', x: 0.2, y: 0.4});
            const r = await Promise.race([p, new Promise(res => setTimeout(() => res('timeout'), 15000))]);
            return {ok, ms: Date.now() - t0, r: typeof r === 'string' ? r : (r ? (r.error || (r.results || []).length) : null)};
        }""", A)
        print("B->A recog", r, "A got", await pa.evaluate("() => window.__got"))
        await ba.close()
        await bb.close()


asyncio.run(main())
