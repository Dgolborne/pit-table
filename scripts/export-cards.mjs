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
const cardsSizeKB = (Buffer.byteLength(cardsJson, "utf-8") / 1024).toFixed(2);
const printingsSizeKB = (Buffer.byteLength(printingsJson, "utf-8") / 1024).toFixed(2);

console.log(
  `Cards: ${cardEntries.length} | Printings: ${printingsArray.length} | Heroes: ${heroCount} | cards.json: ${cardsSizeKB} KB | printings.json: ${printingsSizeKB} KB`
);
