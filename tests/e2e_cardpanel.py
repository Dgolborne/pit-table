# tests/e2e_cardpanel.py
import asyncio, json, os, secrets, sys, time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TEST_RESULTS = REPO_ROOT / "test-results"
BASE = os.environ.get("BASE", "http://localhost:8130")


def make_pid(prefix):
    return prefix + secrets.token_hex(11)


async def wait(pred, timeout, poll=2.0):
    deadline = time.monotonic() + timeout
    last_err = None
    while time.monotonic() < deadline:
        try:
            if await pred():
                return True
        except Exception as e:
            last_err = e
        await asyncio.sleep(poll)
    raise TimeoutError(f"wait timed out after {timeout}s: {last_err}")


ALL_CHECKS = [
    "switchShown", "redCurrent", "oldArrowsHidden",
    "blueCurrent", "cardChanged", "imageChanged",
    "yellowCurrent", "buttonsBigEnough",
    "missingDisabled", "hiddenForSingle",
]


async def main():
    from playwright.async_api import async_playwright
    from gate_unlock import unlock

    TEST_RESULTS.mkdir(parents=True, exist_ok=True)
    pidA = make_pid("pE2EcardA")

    checks = {n: False for n in ALL_CHECKS}
    details = {}
    browsers = []

    async with async_playwright() as pw:
        exit_code = 1
        try:
            browser = await pw.chromium.launch(headless=True, args=[
                "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                "--no-sandbox", "--disable-setuid-sandbox"])
            browsers.append(browser)
            ctx = await browser.new_context(viewport={"width": 1400, "height": 900})
            page = await ctx.new_page()
            await unlock(page)
            await page.goto(BASE + "/", wait_until="domcontentloaded")
            await page.evaluate(
                """([pid,name])=>{
                    localStorage.setItem('pit:pid',pid);
                    localStorage.setItem('pit:name',name);
                    localStorage.setItem('pit:autopitch','1');
                    localStorage.removeItem('pit:mat');
                }""", [pidA, "Alice"])

            game = await page.evaluate("""async()=>{
                const r=await fetch('/api/games',{method:'POST',headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({format:'Ultimate Pit Fight',language:'English',visibility:'private',
                        seatLimit:2,playerName:'Alice',pid:localStorage.getItem('pit:pid')})});
                return r.json();}""")
            game_id = game["id"]
            await page.evaluate("([k,t])=>localStorage.setItem(k,t)", [f"pit:tok:{game_id}", game["token"]])

            await page.goto(BASE + f"/game/{game_id}", wait_until="domcontentloaded")

            async def room_ready():
                return await page.evaluate(
                    "()=>{const r=document.querySelector('#room');if(!r)return false;"
                    "return !!(window.__pit&&window.__pit.cardUI&&window.__pit.cards.length>1000);}")

            await wait(room_ready, timeout=60, poll=1)

            async def show_card(card_id):
                return await page.evaluate(
                    "(id)=>{const c=window.__pit.cards.find(x=>x.id===id);"
                    "window.__pit.cardUI.preview(c);return !!c;}", card_id)

            test_cards = await page.evaluate("""()=>{
                const groups={};
                for(const c of window.__pit.cards){
                    if(!groups[c.name])groups[c.name]=[];
                    groups[c.name].push(c);}
                let full=null,partial=null,single=null;
                for(const[name,cards]of Object.entries(groups)){
                    const pitches=cards.map(c=>c.pitch).sort((a,b)=>a-b);
                    if(!full&&pitches.length===3&&pitches[0]===1&&pitches[1]===2&&pitches[2]===3)
                        full=cards.find(c=>c.pitch===1).id;
                    if(!partial&&pitches.length===2&&pitches[0]!==pitches[1]){
                        const missing=[1,2,3].find(p=>!pitches.includes(p));
                        partial={id:cards[0].id,missing};}
                    if(!single&&pitches.length===1) single=cards[0].id;
                    if(full&&partial&&single)break;}
                return{full,partial,single};}""")

            # Check 1: show_card(full)
            await show_card(test_cards["full"])
            checks["switchShown"] = await page.evaluate(
                "()=>{const s=document.querySelector('#pitch-switch');"
                "if(!s||s.classList.contains('is-hidden'))return false;"
                "return s.querySelectorAll('.pitch-btn').length===3;}")
            checks["redCurrent"] = await page.evaluate(
                "()=>{const b=document.querySelector('#pitch-switch [data-pitch=\"1\"]');"
                "return !!b&&b.classList.contains('is-current')&&b.getAttribute('aria-pressed')==='true';}")
            checks["oldArrowsHidden"] = await page.evaluate(
                "()=>{const n=document.querySelector('.variant-nav');"
                "if(!n)return true;return getComputedStyle(n).display==='none';}")

            # Check 2: click pitch 3
            old_src = await page.evaluate("()=>document.querySelector('#preview-img')?.src||''")
            await page.click("#pitch-switch [data-pitch=\"3\"]")
            checks["blueCurrent"] = await wait(lambda: page.evaluate(
                "()=>{const b3=document.querySelector('#pitch-switch [data-pitch=\"3\"]');"
                "const b1=document.querySelector('#pitch-switch [data-pitch=\"1\"]');"
                "return !!b3&&b3.classList.contains('is-current')&&b1&&!b1.classList.contains('is-current');}"),
                timeout=2, poll=0.3)
            checks["cardChanged"] = await page.evaluate("""()=>{
                const c=window.__pit.cardUI._currentCard;
                const orig=window.__pit.cards.find(x=>x.id==='%s');
                return !!c&&c.pitch===3&&c.name===orig.name;}""" % test_cards["full"])
            new_src = await page.evaluate("()=>document.querySelector('#preview-img')?.src||''")
            checks["imageChanged"] = new_src != old_src and len(new_src) > 0

            try:
                await page.screenshot(path=str(TEST_RESULTS / "cardpanel.png"))
            except Exception:
                pass

            # Check 3: click pitch 2
            await page.click("#pitch-switch [data-pitch=\"2\"]")
            checks["yellowCurrent"] = await wait(lambda: page.evaluate(
                "()=>{const b=document.querySelector('#pitch-switch [data-pitch=\"2\"]');"
                "return !!b&&b.classList.contains('is-current')&&window.__pit.cardUI._currentCard.pitch===2;}"),
                timeout=2, poll=0.3)

            # Check 4: buttons big enough
            checks["buttonsBigEnough"] = await page.evaluate(
                "()=>{const btns=document.querySelectorAll('.pitch-btn');"
                "return Array.from(btns).every(b=>b.getBoundingClientRect().height>=36);}")

            # Check 5: partial card - missing pitch disabled
            await show_card(test_cards["partial"]["id"])
            checks["missingDisabled"] = await page.evaluate("""(miss)=>{
                const btns=document.querySelectorAll('#pitch-switch .pitch-btn');
                let otherOk=true;
                for(const b of btns){
                    const p=parseInt(b.dataset.pitch);
                    if(p===miss){if(!b.disabled)return false;}
                    else{if(b.disabled)otherOk=false;}}
                return otherOk;}""", test_cards["partial"]["missing"])

            # Check 6: single card - pitch-switch hidden
            await show_card(test_cards["single"])
            checks["hiddenForSingle"] = await page.evaluate(
                "()=>{const s=document.querySelector('#pitch-switch');"
                "return !!s&&s.classList.contains('is-hidden');}")

        except Exception as exc:
            print(f"Exception: {exc}", file=sys.stderr)
            import traceback; traceback.print_exc()
        finally:
            for name in ALL_CHECKS:
                status = "PASS" if checks.get(name) else "FAIL"
                print(f"{status} {name}")
            passed = all(bool(v) for v in checks.values())
            result = {"pass": bool(passed), "checks": checks, "details": details}
            (TEST_RESULTS / "e2e_cardpanel.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
            for b in browsers:
                try:
                    if b is not None:
                        await b.close()
                except Exception:
                    pass
            exit_code = 0 if passed else 1

    return exit_code


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
