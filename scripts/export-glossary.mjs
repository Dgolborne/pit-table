import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const INPUT_PATH = 'data/rules/en-fab-cr.txt';
const OUTPUT_DIR = 'public/data';
const OUTPUT_PATH = `${OUTPUT_DIR}/glossary.json`;
const TEXT_MAX = 420;
const GLOSSARY_MARKER = 'Glossary';
const RULE_REF_RE = /\[(\d+(?:\.\d+)*[a-z]?)\]/;
const SEE_RE = /^See (.+?)\.$/;
const COMMON_SET = new Set([
  'Card', 'Player', 'Hero', 'Turn', 'Hand', 'Deck', 'Game', 'Object',
  'Effect', 'Ability', 'Cost', 'Zone', 'Control', 'Controller', 'Owner',
  'Opponent', 'Name', 'Text', 'Type', 'Play', 'Source', 'Target', 'Event',
  'Property', 'Value', 'Attack', 'Action', 'Damage', 'Become', 'Clear',
  'Class', 'Token', 'Hit', 'Life', 'Power', 'Defense', 'Weapon', 'Equipment',
  'Layer', 'Draw', 'Pay', 'Gain', 'Lose', 'Deal', 'Put', 'Look', 'Choose',
  'Permanent', 'Public', 'Private', 'Instant', 'Item', 'Ally', 'Base',
  'Block', 'Search', 'Reveal', 'Shuffle', 'Create', 'Destroy', 'Discard',
  'Prevent', 'Counter', 'Color', 'Pitch Value', 'Rule', 'Supertype',
  'Subtype', 'Talent', 'Chest', 'Arms', 'Legs', 'Head',
]);

/** Determines whether a trimmed line is a definition continuation. */
function isDefinitionLine(trimmed) {
  return trimmed.endsWith(']') || trimmed.endsWith('.') || trimmed.split(/\s+/).length > 7;
}

/** Truncates text at the last sentence end before TEXT_MAX, keeping the period. */
function truncateText(text) {
  if (text.length <= TEXT_MAX) {
    return text;
  }
  const slice = text.slice(0, TEXT_MAX);
  const lastPeriod = slice.lastIndexOf('. ');
  if (lastPeriod !== -1) {
    return slice.slice(0, lastPeriod + 1);
  }
  return slice;
}

/** Parses the glossary section from raw rules text into a Map of term to definition. */
function parseGlossary(raw) {
  const lines = raw.split('\n');
  const markerIdx = lines.findIndex((l) => l.trim() === GLOSSARY_MARKER);
  if (markerIdx === -1) {
    throw new Error('Glossary marker not found in rules file');
  }
  const glossaryLines = lines.slice(markerIdx + 1);
  const entries = new Map();
  let currentTerm = null;
  let defParts = [];

  for (const rawLine of glossaryLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    if (isDefinitionLine(trimmed)) {
      defParts.push(trimmed);
    } else {
      if (currentTerm !== null && defParts.length > 0) {
        entries.set(currentTerm, defParts.join(' '));
      }
      currentTerm = trimmed;
      defParts = [];
    }
  }
  if (currentTerm !== null && defParts.length > 0) {
    entries.set(currentTerm, defParts.join(' '));
  }
  return entries;
}

/** Builds the output terms object from parsed glossary entries. */
function buildTerms(parsed) {
  const lowerMap = new Map();
  for (const [key] of parsed) {
    lowerMap.set(key.toLowerCase(), key);
  }

  const result = {};
  let aliasCount = 0;

  for (const [term, definition] of parsed) {
    if (term.startsWith('(') || term.includes(' / ')) {
      continue;
    }

    const seeMatch = SEE_RE.exec(definition);
    let text;
    let rule;
    let see;

    if (seeMatch) {
      const targetLower = seeMatch[1].toLowerCase();
      const actualTarget = lowerMap.get(targetLower);
      if (!actualTarget || !parsed.has(actualTarget)) {
        continue;
      }
      const targetDef = parsed.get(actualTarget);
      const targetSee = SEE_RE.exec(targetDef);
      if (targetSee) {
        continue;
      }
      text = targetDef.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      const ruleMatch = RULE_REF_RE.exec(targetDef);
      rule = ruleMatch ? ruleMatch[1] : null;
      see = actualTarget;
      aliasCount++;
    } else {
      text = definition.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      const ruleMatch = RULE_REF_RE.exec(definition);
      rule = ruleMatch ? ruleMatch[1] : null;
    }

    if (!text) {
      continue;
    }

    text = truncateText(text);

    const entry = { text, rule };
    if (COMMON_SET.has(term)) {
      entry.common = true;
    }
    if (see) {
      entry.see = see;
    }
    result[term] = entry;
  }

  return { result, aliasCount };
}

/** Main entry point: reads rules, builds glossary JSON, writes output, prints stats. */
async function main() {
  const raw = readFileSync(INPUT_PATH, 'utf8');
  const parsed = parseGlossary(raw);
  const { result, aliasCount } = buildTerms(parsed);

  const sortedKeys = Object.keys(result).sort((a, b) => a.localeCompare(b));
  const sorted = {};
  for (const key of sortedKeys) {
    sorted[key] = result[key];
  }

  const output = {
    source: 'Flesh and Blood Comprehensive Rules, rules.fabtcg.com',
    terms: sorted,
  };

  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 1), 'utf8');

  const termCount = Object.keys(sorted).length;
  const commonCount = Object.values(sorted).filter((e) => e.common === true).length;
  const longest = Object.entries(sorted)
    .sort((a, b) => b[1].text.length - a[1].text.length)
    .slice(0, 5)
    .map(([name]) => name);

  console.log(`Terms: ${termCount}`);
  console.log(`Common: ${commonCount}`);
  console.log(`Aliases: ${aliasCount}`);
  console.log(`Longest texts: ${longest.join(', ')}`);
}

main();
