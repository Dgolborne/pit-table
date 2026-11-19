// Compare pitchFromStrip on clean index images (pitch.i8) with card data pitch.
import { readFile } from 'node:fs/promises';
const dir = process.argv[2] || 'cache/spike-index';
const meta = JSON.parse(await readFile(dir + '/meta.json', 'utf8'));
const p = new Int8Array((await readFile(dir + '/pitch.i8')).buffer.slice(0));
const cards = JSON.parse(await readFile('public/data/cards.json', 'utf8'));
const conf = {};
meta.entries.forEach(([img, ci], i) => { const k = `${cards[ci].pitch ?? '-'}->${p[i]}`; conf[k] = (conf[k] || 0) + 1; });
console.log(conf);
const bad = meta.entries.filter(([img, ci], i) => cards[ci].pitch && p[i] && cards[ci].pitch !== p[i]).slice(0, 8).map(e => e[0]);
console.log('wrong examples', bad.join(' '));
const miss = meta.entries.filter(([img, ci], i) => cards[ci].pitch && !p[i]).slice(0, 8).map(e => e[0]);
console.log('missed examples', miss.join(' '));
