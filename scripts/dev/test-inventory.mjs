#!/usr/bin/env node
/**
 * test-inventory.mjs – Generates docs/testing.md, a deterministic inventory
 * of every test in the repo. Run with --check to verify the file is current.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Extract test names from a Node.js test file source.
 * Matches test('name', test("name", test(`name`, and likewise for it( and describe(.
 * @param {string} source - The full source of a .test.mjs file.
 * @returns {string[]} Ordered list of unique test/describe names.
 */
export function nodeTestNames(source) {
  const re = /(?:test|it|describe)\(\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)/g;
  const names = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(source)) !== null) {
    const name = m[1] ?? m[2] ?? m[3];
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/**
 * Extract the first line of a Python module docstring, falling back to the
 * first non-File/non-shebang comment line.
 * Strips a leading BOM, skips blank lines and `#` comments (remembering the
 * first useful comment as fallback). If the remaining text starts with triple
 * quotes, returns the first non-empty line of the docstring; otherwise returns
 * the fallback or ''.
 * @param {string} source - The full source of a .py file.
 * @returns {string} The first meaningful documentation line, or '' if none.
 */
export function pyDocLine(source) {
  // Strip leading BOM
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);

  const lines = source.split(/\r?\n/);
  let fallback = "";
  let i = 0;

  // Skip leading blank lines and comment lines
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    if (/^\s*#/.test(line)) {
      if (!fallback) {
        const text = line.replace(/^\s*#\s?/, "");
        if (!text.startsWith("File:") && !text.startsWith("!")) {
          fallback = text.trim();
        }
      }
      i++;
      continue;
    }
    break;
  }

  // Check for triple-quoted docstring starting at position i
  const remaining = lines.slice(i).join("\n");

  if (remaining.startsWith('"""') || remaining.startsWith("'''")) {
    const quote = remaining.slice(0, 3);
    const rest = remaining.slice(3);
    const closeIdx = rest.indexOf(quote);
    let content;
    if (closeIdx !== -1) {
      content = rest.slice(0, closeIdx);
    } else {
      content = rest;
    }
    // Return first non-empty line of the docstring content
    for (const dl of content.split(/\r?\n/)) {
      const trimmed = dl.trim();
      if (trimmed) return trimmed;
    }
  }

  return fallback || "";
}

/**
 * Extract check names from a Python E2E test file source.
 * Matches ok(checks, "name", checks["name"] =, checks['name'] =, c["name"] =,
 * c['name'] =, and check("name". Also extracts keys from dictionary literals
 * inside blocks starting with `"checks": {`, and names from list literals
 * assigned to variables like ALL_CHECKS.
 * @param {string} source - The full source of a .py file.
 * @returns {string[]} Ordered list of unique check names.
 */
export function pyCheckNames(source) {
  const names = [];
  const seen = new Set();

  function add(name) {
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }

  // Regex matches for direct check assignments/calls (not == comparisons)
  const re = /(?:ok\(checks,\s*"([^"]+)"|checks\["([^"]+)"\]\s*=(?!=)|checks\['([^']+)'\]\s*=(?!=)|\bc\["([^"]+)"\]\s*=(?!=)|\bc\['([^']+)'\]\s*=(?!=)|check\("([^"]+)")/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
    add(name);
  }

  // Dictionary-literal keys inside "checks": { ... } blocks
  const lines = source.split(/\r?\n/);
  let inDictBlock = false;
  let keyIndent = -1;
  for (const line of lines) {
    if (!inDictBlock) {
      if (line.includes('"checks": {')) {
        inDictBlock = true;
        keyIndent = -1;
      }
      continue;
    }
    const keyMatch = line.match(/^(\s*)"([A-Za-z][A-Za-z0-9_]*)"\s*:/);
    if (keyMatch) {
      if (keyIndent === -1) keyIndent = keyMatch[1].length;
      if (keyMatch[1].length === keyIndent) add(keyMatch[2]);
      continue;
    }
    const indent = line.match(/^\s*/)[0].length;
    if (/^\s*\}/.test(line) && (keyIndent === -1 || indent < keyIndent)) inDictBlock = false;
  }

  // List-of-names blocks: ALL_CHECKS = [ ... ]
  let inListBlock = false;
  for (const line of lines) {
    if (!inListBlock) {
      if (/^\s*\w*CHECK\w*\s*=\s*\[/.test(line)) {
        inListBlock = true;
        // Extract strings from the opening line
        const strRe = /(?:"([A-Za-z][A-Za-z0-9_]*)"|'([A-Za-z][A-Za-z0-9_]*)')/g;
        let sm;
        while ((sm = strRe.exec(line)) !== null) {
          add(sm[1] ?? sm[2]);
        }
        // Check if list closes on the same line
        if (line.includes("]")) {
          inListBlock = false;
        }
      }
    } else {
      // Extract strings from this line
      const strRe = /(?:"([A-Za-z][A-Za-z0-9_]*)"|'([A-Za-z][A-Za-z0-9_]*)')/g;
      let sm;
      while ((sm = strRe.exec(line)) !== null) {
        add(sm[1] ?? sm[2]);
      }
      if (line.includes("]")) {
        inListBlock = false;
      }
    }
  }

  return names;
}

/**
 * Render the full markdown inventory document.
 * @param {{ file: string, names: string[] }[]} nodeFiles - Node test files with their test names.
 * @param {{ file: string, doc: string, checks: string[] }[]} pyFiles - Browser test files with doc and checks.
 * @returns {string} The complete markdown content ending with a single newline.
 */
export function render(nodeFiles, pyFiles) {
  const lines = [];

  lines.push("# Test inventory");
  lines.push("");
  lines.push(
    "Generated by `node scripts/dev/test-inventory.mjs` – do not edit by hand."
  );
  lines.push("");

  // How to run
  lines.push("## How to run");
  lines.push("");
  lines.push("- `node --test tests/*.test.mjs`");
  lines.push(
    "- `scripts/dev/pw.sh tests/<name>.py` for one browser test against the dev stack on port 8130"
  );
  lines.push("- `scripts/dev/test-all.sh` for everything");
  lines.push("");

  // Totals
  const totalNodeTests = nodeFiles.reduce((s, f) => s + f.names.length, 0);
  const totalBrowserChecks = pyFiles.reduce((s, f) => s + f.checks.length, 0);

  lines.push("## Totals");
  lines.push("");
  lines.push(`- Node test files: ${nodeFiles.length}`);
  lines.push(`- Node tests: ${totalNodeTests}`);
  lines.push(`- Browser test files: ${pyFiles.length}`);
  lines.push(`- Browser checks: ${totalBrowserChecks}`);
  lines.push("");

  // Node tests table
  lines.push("## Node tests");
  lines.push("");
  lines.push("| File | Tests |");
  lines.push("| --- | --- |");
  for (const f of nodeFiles) {
    const escaped = f.file.replace(/\|/g, "\\|");
    lines.push(`| ${escaped} | ${f.names.length} |`);
  }
  lines.push("");

  // Node tests detail
  for (const f of nodeFiles) {
    lines.push(`### ${f.file}`);
    lines.push("");
    for (const name of f.names) {
      lines.push(`- ${name}`);
    }
    lines.push("");
  }

  // Browser tests table
  lines.push("## Browser tests");
  lines.push("");
  lines.push("| File | Checks | What it covers |");
  lines.push("| --- | --- | --- |");
  for (const f of pyFiles) {
    const escapedFile = f.file.replace(/\|/g, "\\|");
    const escapedDoc = f.doc.replace(/\|/g, "\\|");
    lines.push(`| ${escapedFile} | ${f.checks.length} | ${escapedDoc} |`);
  }
  lines.push("");

  // Browser tests detail
  for (const f of pyFiles) {
    lines.push(`### ${f.file}`);
    lines.push("");
    lines.push("`" + f.checks.join(", ") + "`");
    lines.push("");
  }

  return lines.join("\n").replace(/\n+$/, "") + "\n";
}

// --- CLI entry point ---
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checkOnly = process.argv.includes("--check");

  // Gather Node test files
  const testsDir = join(ROOT, "tests");
  const allFiles = readdirSync(testsDir);

  const nodeFileNames = allFiles
    .filter((f) => f.endsWith(".test.mjs"))
    .sort();

  const nodeFiles = nodeFileNames.map((f) => {
    const source = readFileSync(join(testsDir, f), "utf8");
    return { file: f, names: nodeTestNames(source) };
  });

  // Gather browser test files
  const pyFileNames = allFiles
    .filter((f) => f.startsWith("e2e_") && f.endsWith(".py") && f !== "e2e_common.py")
    .sort();

  const pyFiles = pyFileNames.map((f) => {
    const source = readFileSync(join(testsDir, f), "utf8");
    return {
      file: f,
      doc: pyDocLine(source),
      checks: pyCheckNames(source),
    };
  });

  const output = render(nodeFiles, pyFiles);
  const outPath = join(ROOT, "docs", "testing.md");

  if (checkOnly) {
    let existing = "";
    try {
      existing = readFileSync(outPath, "utf8").replace(/\r\n/g, "\n");
    } catch {
      // file missing
    }
    const normalised = output.replace(/\r\n/g, "\n");
    if (existing !== normalised) {
      process.stdout.write(
        "docs/testing.md is out of date. Run `node scripts/dev/test-inventory.mjs` to regenerate.\n"
      );
      process.exit(1);
    } else {
      process.stdout.write("docs/testing.md is up to date\n");
    }
  } else {
    writeFileSync(outPath, output, "utf8");
    process.stdout.write("Wrote docs/testing.md\n");
  }
}
