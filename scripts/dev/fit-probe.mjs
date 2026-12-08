import { fitCardBox } from '../../public/js/detect.js';
import { pathToFileURL } from 'node:url';

/** Build a synthetic RGBA scene with background noise and axis-aligned rectangles. */
export function scene(W, H, rects, { bg = 60, noise = 4 } = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const v = Math.min(255, Math.max(0, bg + ((i * 7919) % (noise + 1))));
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  for (const r of rects) {
    const bw = r.border?.w ?? 0, bv = r.border?.v ?? 0;
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (x < 0 || x >= W || y < 0 || y >= H) continue;
        const edge = x - r.x < bw || r.x + r.w - x <= bw || y - r.y < bw || r.y + r.h - y <= bw;
        const v = edge ? bv : r.v;
        const i = (y * W + x) * 4;
        data[i] = v; data[i + 1] = v; data[i + 2] = v;
      }
    }
  }
  return { data, width: W, height: H };
}

/** Compute the centroid of a quad [[x,y], …]. */
export function centre(quad) {
  let sx = 0, sy = 0;
  for (const [x, y] of quad) { sx += x; sy += y; }
  return [sx / quad.length, sy / quad.length];
}

/** Compute the axis-aligned bounding box { x, y, w, h } of a quad. */
export function bboxOf(quad) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of quad) {
    if (x < x0) x0 = x; if (y < y0) y0 = y;
    if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Measure fitCardBox result against a known true rectangle. */
export function measure(img, px, py, cardW, trueRect) {
  const r = fitCardBox(img, px, py, cardW);
  if (!r) return { found: false, dx: null, dy: null, dw: null, dh: null };
  const [cx, cy] = centre(r.quad);
  const bb = bboxOf(r.quad);
  const tcx = trueRect.x + trueRect.w / 2;
  const tcy = trueRect.y + trueRect.h / 2;
  const rd = (v) => Math.round(v * 10) / 10;
  return { found: true, dx: rd(cx - tcx), dy: rd(cy - tcy), dw: rd(bb.w - trueRect.w), dh: rd(bb.h - trueRect.h) };
}

/** Sweep card overlap: second card covers increasing px of the first card's right side. */
export function overlapSweep() {
  const rows = [];
  for (const cover of [0, 10, 20, 30, 40, 50, 60]) {
    const img = scene(640, 480, [
      { x: 260, y: 177, w: 90, h: 126, v: 200, border: { w: 3, v: 40 } },
      { x: 350 - cover, y: 177, w: 90, h: 126, v: 200, border: { w: 3, v: 40 } },
    ]);
    const px = 260 + (90 - cover) / 2;
    rows.push({ cover, visible: 90 - cover, ...measure(img, px, 240, 90, { x: 260, y: 177, w: 90, h: 126 }) });
  }
  return rows;
}

/** Sweep click position across and beyond the card width. */
export function clickSweep() {
  const rows = [];
  for (const f of [-0.2, -0.1, 0.05, 0.25, 0.5, 0.75, 0.95, 1.1, 1.2]) {
    const img = scene(640, 480, [{ x: 275, y: 177, w: 90, h: 126, v: 200, border: { w: 3, v: 40 } }]);
    rows.push({ f, ...measure(img, 275 + f * 90, 240, 90, { x: 275, y: 177, w: 90, h: 126 }) });
  }
  return rows;
}

/** Sweep card-to-background contrast (no border) to find detection threshold. */
export function contrastSweep() {
  const rows = [];
  for (const v of [64, 68, 72, 78, 90, 120, 200]) {
    const img = scene(640, 480, [{ x: 275, y: 177, w: 90, h: 126, v }]);
    rows.push({ delta: v - 60, ...measure(img, 320, 240, 90, { x: 275, y: 177, w: 90, h: 126 }) });
  }
  return rows;
}

/** Sweep the cardW prior parameter to see sensitivity to size estimate. */
export function priorSweep() {
  const rows = [];
  for (const s of [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5]) {
    const img = scene(640, 480, [{ x: 275, y: 177, w: 90, h: 126, v: 200, border: { w: 3, v: 40 } }]);
    rows.push({ s, cardW: Math.round(90 * s), ...measure(img, 320, 240, 90 * s, { x: 275, y: 177, w: 90, h: 126 }) });
  }
  return rows;
}

/** Format an array of row objects as a titled plain-text table with aligned columns. */
function table(title, rows) {
  if (!rows.length) return `${title}\n  (empty)`;
  const keys = Object.keys(rows[0]);
  const fmt = (v) => v === null || v === undefined ? '-' : String(v);
  const widths = keys.map((k) => Math.max(k.length, ...rows.map((r) => fmt(r[k]).length)));
  const pad = (s, w, right) => right ? s.padStart(w) : s.padEnd(w);
  const sep = '  ';
  const hdr = keys.map((k, i) => pad(k, widths[i], false)).join(sep);
  const lines = [title, hdr, widths.map((w) => '-'.repeat(w)).join(sep)];
  for (const row of rows) {
    lines.push(keys.map((k, i) => pad(fmt(row[k]), widths[i], true)).join(sep));
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const experiments = [
    ['overlapSweep', overlapSweep],
    ['clickSweep', clickSweep],
    ['contrastSweep', contrastSweep],
    ['priorSweep', priorSweep],
  ];

  if (process.argv.includes('--json')) {
    const out = {};
    for (const [name, fn] of experiments) out[name] = fn();
    console.log(JSON.stringify(out, null, 2));
  } else {
    const overlap = overlapSweep();
    console.log(table('overlapSweep', overlap));
    const okOverlap = overlap.filter((r) => r.found && Math.abs(r.dx) <= 8);
    console.log(`Summary: largest cover with |dx|<=8: ${okOverlap.length ? Math.max(...okOverlap.map((r) => r.cover)) : 'none'}\n`);

    const click = clickSweep();
    console.log(table('clickSweep', click));
    const okClick = click.filter((r) => r.found && Math.abs(r.dx) <= 8 && Math.abs(r.dy) <= 8);
    console.log(`Summary: f range with |dx|<=8 & |dy|<=8: ${okClick.length ? `${Math.min(...okClick.map((r) => r.f))} to ${Math.max(...okClick.map((r) => r.f))}` : 'none'}\n`);

    const contrast = contrastSweep();
    console.log(table('contrastSweep', contrast));
    const okContrast = contrast.filter((r) => r.found && Math.abs(r.dx) <= 8 && Math.abs(r.dy) <= 8);
    console.log(`Summary: smallest delta found with |dx|<=8 & |dy|<=8: ${okContrast.length ? Math.min(...okContrast.map((r) => r.delta)) : 'none'}\n`);

    const prior = priorSweep();
    console.log(table('priorSweep', prior));
    const okPrior = prior.filter((r) => r.found && Math.abs(r.dx) <= 8 && Math.abs(r.dy) <= 8);
    console.log(`Summary: s range with |dx|<=8 & |dy|<=8: ${okPrior.length ? `${Math.min(...okPrior.map((r) => r.s))} to ${Math.max(...okPrior.map((r) => r.s))}` : 'none'}`);
  }
}
