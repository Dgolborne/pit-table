import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cards } from "@flesh-and-blood/cards";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const dataDir = path.join(repoRoot, "public", "data");

await mkdir(dataDir, { recursive: true });

// Filter out card backs
const nonCardBacks = cards.filter((c) => c.isCardBack !== true);

// Compute hero-pool list: sorted unique union of every card's legalHeroes
const poolSet = new Set();
for (const card of nonCardBacks) {
  if (Array.isArray(card.legalHeroes)) {
    for (const h of card.legalHeroes) poolSet.add(h);
  }
}
const heroPools = [...poolSet].sort((a, b) => a.localeCompare(b));

await writeFile(
  path.join(dataDir, "heropools.json"),
  JSON.stringify(heroPools),
  "utf-8"
);

// Build card entries
const cardEntries = nonCardBacks.map((card) => {
  const entry = {
    id: card.cardIdentifier,
    name: card.name,
  };

  if (card.pitch !== undefined) entry.pitch = card.pitch;
  entry.types = card.types;
  entry.typeText = card.typeText;
  if (card.functionalText !== undefined) entry.text = card.functionalText;

  if (card.cost !== undefined) entry.cost = card.cost;
  if (card.power !== undefined) entry.power = card.power;
  if (card.defense !== undefined) entry.defense = card.defense;
  if (card.life !== undefined) entry.life = card.life;
  if (card.intellect !== undefined) entry.intellect = card.intellect;

  entry.img = card.defaultImage;
  entry.upf = card.legalFormats.includes("Ultimate Pit Fight");
  entry.hero = card.types.includes("Hero");

  // Unique list of printing.image values
  const images = [];
  const seen = new Set();
  for (const p of card.printings) {
    if (p.image && !seen.has(p.image)) {
      seen.add(p.image);
      images.push(p.image);
    }
  }
  entry.images = images;

  // kw: card.keywords when non-empty
  if (Array.isArray(card.keywords) && card.keywords.length > 0) {
    entry.kw = card.keywords;
  }

  // extras: card.createdExtras when non-empty
  const extrasSet = new Set();
  if (Array.isArray(card.createdExtras) && card.createdExtras.length > 0) {
    for (const e of card.createdExtras) extrasSet.add(e);
    entry.extras = [...extrasSet];
  }

  // refs: card.referencedCards minus anything in extras, when non-empty after removal
  if (Array.isArray(card.referencedCards) && card.referencedCards.length > 0) {
    const refs = card.referencedCards.filter((r) => !extrasSet.has(r));
    if (refs.length > 0) entry.refs = refs;
  }

  // legal: indices into heroPools for card.legalHeroes, sorted ascending;
  // omit when legal for every pool or when missing/empty
  if (Array.isArray(card.legalHeroes) && card.legalHeroes.length > 0) {
    const isLegalForAll = heroPools.every((p) => card.legalHeroes.includes(p));
    if (!isLegalForAll) {
      const indices = [];
      for (let i = 0; i < heroPools.length; i++) {
        if (card.legalHeroes.includes(heroPools[i])) indices.push(i);
      }
      indices.sort((a, b) => a - b);
      entry.legal = indices;
    }
  }

  // pool: for hero cards, card.heroPool ?? card.hero ?? null (omit when null)
  if (entry.hero) {
    const pool = card.heroPool ?? card.hero ?? null;
    if (pool !== null) entry.pool = pool;
  }

  return entry;
});

// Sort by name then pitch (undefined pitch last)
cardEntries.sort((a, b) => {
  const nameCmp = a.name.localeCompare(b.name);
  if (nameCmp !== 0) return nameCmp;
  const pa = a.pitch ?? Infinity;
  const pb = b.pitch ?? Infinity;
  return pa - pb;
});

// Build printings: unique image -> first card index
const printingMap = new Map(); // image -> cardIndex
for (let i = 0; i < cardEntries.length; i++) {
  for (const img of cardEntries[i].images) {
    if (!printingMap.has(img)) {
      printingMap.set(img, i);
    }
  }
}

const printingsArray = [...printingMap.entries()].map(([image, cardIndex]) => [image, cardIndex]);

// Write files
const cardsJson = JSON.stringify(cardEntries);
const printingsJson = JSON.stringify(printingsArray);

await writeFile(path.join(dataDir, "cards.json"), cardsJson, "utf-8");
await writeFile(path.join(dataDir, "printings.json"), printingsJson, "utf-8");

// Summary
const heroCount = cardEntries.filter((c) => c.hero).length;
const kwCount = cardEntries.filter((c) => c.kw).length;
const extrasCount = cardEntries.filter((c) => c.extras).length;
const legalCount = cardEntries.filter((c) => c.legal).length;
const cardsSizeKB = (Buffer.byteLength(cardsJson, "utf-8") / 1024).toFixed(2);
const printingsSizeKB = (Buffer.byteLength(printingsJson, "utf-8") / 1024).toFixed(2);

console.log(
  `Cards: ${cardEntries.length} | Printings: ${printingsArray.length} | Heroes: ${heroCount} | Pools: ${heroPools.length} | With kw: ${kwCount} | With extras: ${extrasCount} | With legal: ${legalCount} | cards.json: ${cardsSizeKB} KB | printings.json: ${printingsSizeKB} KB`
);
