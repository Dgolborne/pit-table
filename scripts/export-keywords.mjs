import { mkdir, writeFile, readFile } from "node:fs/promises";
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

// Build keyword set: union of all card.keywords strings
const keywordSet = new Set();
for (const card of nonCardBacks) {
  if (Array.isArray(card.keywords)) {
    for (const kw of card.keywords) keywordSet.add(kw);
  }
}

// Case-insensitive lookup map: lowercase -> original keyword
const kwLookup = new Map();
for (const kw of keywordSet) {
  kwLookup.set(kw.toLowerCase(), kw);
}

// Regex to find bold phrase followed by italic parenthesised reminder
const reminderRegex = /\*\*([^*]+?)\*\*\s*\*\(([^)]*(?:\([^)]*\)[^)]*)*)\)\*/g;

// Map<keyword, Map<reminder, count>>
const reminderCounts = new Map();

// Map<keyword, { count: number, examples: string[] }>
const keywordMeta = new Map();

for (const card of nonCardBacks) {
  // Count how many cards list each keyword and collect examples
  if (Array.isArray(card.keywords)) {
    for (const kw of card.keywords) {
      if (!keywordMeta.has(kw)) {
        keywordMeta.set(kw, { count: 0, examples: [] });
      }
      const meta = keywordMeta.get(kw);
      meta.count++;
      if (meta.examples.length < 3 && !meta.examples.includes(card.name)) {
        meta.examples.push(card.name);
      }
    }
  }

  // Parse functionalText for bold + italic reminder patterns
  if (card.functionalText) {
    const text = card.functionalText;
    reminderRegex.lastIndex = 0;
    let match;
    while ((match = reminderRegex.exec(text)) !== null) {
      const boldPhrase = match[1];
      let reminder = match[2].trim();

      // Strip trailing number or X and trailing punctuation from bold phrase
      const stripped = boldPhrase.replace(/\s+(\d+|X)$/, "").replace(/[.,;:!?]+$/, "");

      // Find keyword case-insensitively
      const canonicalKw = kwLookup.get(stripped.toLowerCase());
      if (!canonicalKw) continue;

      // Generalise numbers: if bold phrase ended with a number N, replace standalone N in reminder with "N"
      const numMatch = boldPhrase.match(/\s+(\d+)$/);
      if (numMatch) {
        const n = numMatch[1];
        const wordBoundaryRegex = new RegExp(`\\b${n}\\b`, "g");
        reminder = reminder.replace(wordBoundaryRegex, "N");
      }

      if (!reminderCounts.has(canonicalKw)) {
        reminderCounts.set(canonicalKw, new Map());
      }
      const innerMap = reminderCounts.get(canonicalKw);
      innerMap.set(reminder, (innerMap.get(reminder) || 0) + 1);
    }
  }
}

// Load optional overrides file
const overridesPath = path.join(repoRoot, "data", "keyword-overrides.json");
let overrides = {};
try {
  const raw = await readFile(overridesPath, "utf-8");
  overrides = JSON.parse(raw);
} catch {
  // File doesn't exist or is invalid — ignore
}

// Symbol replacements for stored text
const symbolMap = {
  "{r}": "resource",
  "{p}": "power",
  "{d}": "defense",
  "{i}": "intellect",
  "{h}": "life",
};

function replaceSymbols(text) {
  let result = text;
  for (const [sym, word] of Object.entries(symbolMap)) {
    result = result.replaceAll(sym, word);
  }
  return result;
}

// Build output object
const output = {};
// Game terms that only exist in the overrides file (Banish, Arsenal, ...) are glossary entries too.
for (const k of Object.keys(overrides)) if (!k.startsWith('_')) keywordSet.add(k);
const allKeywords = [...keywordSet].sort((a, b) => a.localeCompare(b));

for (const kw of allKeywords) {
  const meta = keywordMeta.get(kw) || { count: 0, examples: [] };
  let text = null;
  let source = null;

  // Check override first
  if (overrides[kw] && overrides[kw].text) {
    text = replaceSymbols(overrides[kw].text);
    source = "override";
  } else {
    // Pick most frequent reminder; ties -> shortest
    const innerMap = reminderCounts.get(kw);
    if (innerMap && innerMap.size > 0) {
      let bestReminder = null;
      let bestCount = -1;
      for (const [rem, cnt] of innerMap.entries()) {
        if (cnt > bestCount || (cnt === bestCount && rem.length < bestReminder.length)) {
          bestReminder = rem;
          bestCount = cnt;
        }
      }
      text = replaceSymbols(bestReminder);
      source = "card";
    }
  }

  output[kw] = {
    text,
    source,
    rule: overrides[kw]?.rule ?? null,
    count: meta.count,
    examples: meta.examples,
  };
}

// Sort keys alphabetically (already sorted via allKeywords iteration)
const sortedOutput = {};
for (const kw of allKeywords) {
  sortedOutput[kw] = output[kw];
}

if (overrides._source?.text) sortedOutput._source = { text: overrides._source.text };
const jsonOut = JSON.stringify(sortedOutput, null, 2);
await writeFile(path.join(dataDir, "keywords.json"), jsonOut, "utf-8");

// Summary
const totalKeywords = allKeywords.length;
const withText = allKeywords.filter((kw) => sortedOutput[kw].text !== null).length;
const withoutText = allKeywords.filter((kw) => sortedOutput[kw].text === null);

console.log(
  `Keywords: ${totalKeywords} | With text: ${withText} | Without text: ${withoutText.join(", ") || "(none)"}`
);
