import { cards, releases } from '@flesh-and-blood/cards';
import { readFile, writeFile, readdir } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const cardsJsonPath = path.join(repoRoot, 'public/data/cards.json');
const outPath = path.join(repoRoot, 'public/data/precons.json');

// Official exact lists (Fabrary "Copy deck list" text), one file per precon slug.
const listDir = path.join(repoRoot, 'data/precon-lists');
const lists = new Map();
try {
  for (const f of await readdir(listDir)) {
    if (!f.endsWith('.txt')) continue;
    const text = (await readFile(path.join(listDir, f), 'utf8')).trim();
    if (text) lists.set(f.slice(0, -4), text.slice(0, 20000));
  }
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}

const cardsJson = JSON.parse(await readFile(cardsJsonPath, 'utf8'));
const cardIds = new Set(cardsJson.map((c) => c.id));

const keepTypes = new Set([
  'Welcome Deck',
  'Hero Deck',
  'Blitz Deck',
  'Armory Deck',
  'Silver Age Deck',
  'Classic Battles',
  'Demo Deck',
]);

function shouldKeep(rel) {
  if (keepTypes.has(rel.releaseType)) return true;
  const name = rel.release || '';
  if (name.endsWith('Deck')) return true;
  if (name.startsWith('Classic Battles')) return true;
  return false;
}

const allCards = Array.isArray(cards) ? cards : Object.values(cards);

const precons = [];

for (const release of Object.values(releases)) {
  if (!shouldKeep(release)) continue;

  const pool = [];
  for (const card of allCards) {
    const printings = card.printings || [];
    const match = printings.find((p) => p.set === release.release);
    if (!match) continue;
    if (!cardIds.has(card.cardIdentifier)) continue;
    pool.push({ id: card.cardIdentifier, img: match.image });
  }

  if (pool.length < 8) continue;

  const heroes = (release.heroIdentifiers || []).filter((id) => cardIds.has(id));

  const slug = release.release
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  precons.push({
    slug,
    name: release.release,
    type: release.releaseType,
    date: release.releaseDate.slice(0, 10),
    cards: release.cards,
    heroes,
    fabrary: (release.deckLinks?.[0]?.url) || null,
    pool,
    ...(lists.has(slug) ? { list: lists.get(slug) } : {}),
  });
}

precons.sort((a, b) => {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return a.name.localeCompare(b.name);
});

await writeFile(outPath, JSON.stringify(precons));

const totalPool = precons.reduce((sum, p) => sum + p.pool.length, 0);
console.log(`${precons.length} precons, ${totalPool} pool cards, ${precons.filter((p) => p.list).length} with official lists`);
