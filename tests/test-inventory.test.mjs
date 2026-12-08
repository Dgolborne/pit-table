import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { nodeTestNames, pyDocLine, pyCheckNames, render } from '../scripts/dev/test-inventory.mjs';

const Q = '"""';

// ── nodeTestNames ──────────────────────────────────────────────────────

test('nodeTestNames – single, double and backtick quoted names', () => {
  const src = [
    `test('alpha', () => {});`,
    `it("beta", () => {});`,
    'describe(`gamma`, () => {});',
  ].join('\n');
  assert.deepEqual(nodeTestNames(src), ['alpha', 'beta', 'gamma']);
});

test('nodeTestNames – it( and describe( are recognised', () => {
  const src = [
    `it('works', () => {});`,
    `describe('suite', () => {});`,
  ].join('\n');
  assert.deepEqual(nodeTestNames(src), ['works', 'suite']);
});

test('nodeTestNames – duplicates returned once', () => {
  const src = [
    `test('dup', () => {});`,
    `it("dup", () => {});`,
  ].join('\n');
  assert.deepEqual(nodeTestNames(src), ['dup']);
});

test('nodeTestNames – names in order of appearance', () => {
  const src = [
    `test('first', () => {});`,
    `test('second', () => {});`,
    `test('third', () => {});`,
  ].join('\n');
  assert.deepEqual(nodeTestNames(src), ['first', 'second', 'third']);
});

test('nodeTestNames – name containing the other quote type', () => {
  const src = `it("it's fine", () => {});`;
  assert.deepEqual(nodeTestNames(src), ["it's fine"]);
});

test('nodeTestNames – no tests returns []', () => {
  assert.deepEqual(nodeTestNames('const x = 1;\n'), []);
});

// ── pyDocLine ──────────────────────────────────────────────────────────

test('pyDocLine – one-line docstring', () => {
  const src = Q + 'Text here.' + Q;
  assert.equal(pyDocLine(src), 'Text here.');
});

test('pyDocLine – multi-line docstring whose first line is text', () => {
  const src = [Q + 'First line', 'Second line', Q].join('\n');
  assert.equal(pyDocLine(src), 'First line');
});

test('pyDocLine – docstring whose text starts on the second line', () => {
  const src = [Q, 'Actual text.', Q].join('\n');
  assert.equal(pyDocLine(src), 'Actual text.');
});

test('pyDocLine – triple single quotes', () => {
  const src = "'''Single quoted.'''";
  assert.equal(pyDocLine(src), 'Single quoted.');
});

test('pyDocLine – leading BOM', () => {
  const src = '\uFEFF' + Q + 'BOM doc.' + Q;
  assert.equal(pyDocLine(src), 'BOM doc.');
});

test('pyDocLine – leading blank lines before docstring', () => {
  const src = ['', '', Q + 'After blanks.' + Q].join('\n');
  assert.equal(pyDocLine(src), 'After blanks.');
});

test('pyDocLine – # File: comment followed by imports returns empty string', () => {
  const src = ['# File: tests/x.py', 'import os'].join('\n');
  assert.equal(pyDocLine(src), '');
});

test('pyDocLine – shebang then useful comment then imports', () => {
  const src = ['#!/usr/bin/env python', '# Runs the thing', 'import os'].join('\n');
  assert.equal(pyDocLine(src), 'Runs the thing');
});

test('pyDocLine – comment then docstring: docstring wins', () => {
  const src = ['# A comment', Q + 'The doc.' + Q].join('\n');
  assert.equal(pyDocLine(src), 'The doc.');
});

test('pyDocLine – CRLF line endings', () => {
  const src = '#!/usr/bin/env python\r\n# CRLF comment\r\nimport os\r\n';
  assert.equal(pyDocLine(src), 'CRLF comment');
});

test('pyDocLine – no docstring or comment returns empty string', () => {
  const src = 'import os\nx = 1\n';
  assert.equal(pyDocLine(src), '');
});

// ── pyCheckNames ───────────────────────────────────────────────────────

test('pyCheckNames – direct check calls and assignments', () => {
  const src = [
    'await ok(checks, "a", cond)',
    'checks["b"] = True',
    "checks['c'] = x",
    'c["d"] = 1',
    'check("e")',
  ].join('\n');
  assert.deepEqual(pyCheckNames(src), ['a', 'b', 'c', 'd', 'e']);
});

test('pyCheckNames – == comparisons are NOT names', () => {
  const src = [
    'checks["z"] == True',
    'if c["y"] == 1:',
  ].join('\n');
  assert.deepEqual(pyCheckNames(src), []);
});

test('pyCheckNames – abc["n"] = 1 is not matched by the c[...] rule', () => {
  const src = 'abc["n"] = 1';
  assert.deepEqual(pyCheckNames(src), []);
});

test('pyCheckNames – duplicates returned once, order of appearance', () => {
  const src = [
    'check("first")',
    'check("second")',
    'check("first")',
  ].join('\n');
  assert.deepEqual(pyCheckNames(src), ['first', 'second']);
});

test('pyCheckNames – dictionary block extracts top-level keys only', () => {
  const src = [
    '    "checks": {',
    '        "tiles": 1,',
    '        "mesh": {',
    '            "hits": 2,',
    '        },',
    '        "life": 3,',
    '    },',
    '    "details": {}',
  ].join('\n');
  const result = pyCheckNames(src);
  assert.ok(result.includes('tiles'));
  assert.ok(result.includes('mesh'));
  assert.ok(result.includes('life'));
  assert.ok(!result.includes('hits'), 'nested key hits should not appear');
  assert.ok(!result.includes('details'), 'key outside checks block should not appear');
});

test('pyCheckNames – ALL_CHECKS list block', () => {
  const src = [
    'ALL_CHECKS = [',
    '    "one",',
    "    'two',",
    ']',
  ].join('\n');
  assert.deepEqual(pyCheckNames(src), ['one', 'two']);
});

test('pyCheckNames – list assigned to perms adds nothing', () => {
  const src = 'perms = ["camera", "microphone"]';
  assert.deepEqual(pyCheckNames(src), []);
});

test('pyCheckNames – one-line CHECKS list and next line excluded', () => {
  const src = [
    'CHECKS = ["p", "q"]',
    'x = "r"',
  ].join('\n');
  assert.deepEqual(pyCheckNames(src), ['p', 'q']);
});

// ── render ─────────────────────────────────────────────────────────────

test('render – full output with node and py files', () => {
  const nodeFiles = [{ file: 'a.test.mjs', names: ['one', 'two'] }];
  const pyFiles = [{ file: 'e2e_x.py', doc: 'Covers a | b', checks: ['k1', 'k2'] }];
  const out = render(nodeFiles, pyFiles);

  assert.ok(out.startsWith('# Test inventory\n'), 'starts with heading');
  assert.ok(out.endsWith('\n'), 'ends with newline');
  assert.ok(!out.endsWith('\n\n'), 'ends with exactly one newline');
  assert.ok(out.includes('- Node tests: 2'), 'contains node test count');
  assert.ok(out.includes('- Browser checks: 2'), 'contains browser check count');
  assert.ok(out.includes('| a.test.mjs | 2 |'), 'node table row');
  assert.ok(out.includes('| e2e_x.py | 2 | Covers a \\| b |'), 'py table row with escaped pipe');
  assert.ok(out.includes('`k1, k2`'), 'check names line');
  assert.ok(out.includes('### a.test.mjs'), 'node detail heading');
  assert.ok(out.includes('### e2e_x.py'), 'py detail heading');
});

test('render – deterministic (two calls produce identical output)', () => {
  const nodeFiles = [{ file: 'a.test.mjs', names: ['one', 'two'] }];
  const pyFiles = [{ file: 'e2e_x.py', doc: 'Covers a | b', checks: ['k1', 'k2'] }];
  assert.equal(render(nodeFiles, pyFiles), render(nodeFiles, pyFiles));
});

test('render – empty inputs still produce all four section headings', () => {
  const out = render([], []);
  assert.ok(out.includes('# Test inventory'), 'top heading');
  assert.ok(out.includes('## How to run'), 'how to run heading');
  assert.ok(out.includes('## Node tests'), 'node tests heading');
  assert.ok(out.includes('## Browser tests'), 'browser tests heading');
});

// ── Integration ────────────────────────────────────────────────────────

test('integration – --check exits 0 with up to date message', () => {
  const repoRoot = new URL('..', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1');
  const result = spawnSync(process.execPath, ['scripts/dev/test-inventory.mjs', '--check'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(
    result.status,
    0,
    `docs/testing.md is stale: run node scripts/dev/test-inventory.mjs`
  );
  assert.ok(result.stdout.includes('up to date'));
});
