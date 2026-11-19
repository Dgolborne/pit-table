"""Dev probe: can a browser obtain TURN relay candidates from /api/ice? (relay-only ICE policy)"""
import asyncio
import os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "https://pit-table.vercel.app")
JS = """async () => {
  const { iceServers } = await (await fetch('/api/ice')).json();
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' });
  pc.createDataChannel('x');
  const types = new Set();
  pc.onicecandidate = (e) => { if (e.candidate) types.add(e.candidate.type); };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => setTimeout(r, 6000));
  pc.close();
  return [...types];
}"""


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page()
        await pg.goto(BASE + "/")
        print("relay-only candidate types:", await pg.evaluate(JS))
        await b.close()

asyncio.run(main())
