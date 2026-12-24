// Every key a gate's facts line can carry is in the summary's closed list
// for that gate, in the order it is printed. A key the list does not know
// means no summary on every run that reaches the state that writes it, so a
// new run detail fails here first, in CI. The keys are read two ways:
// - from the sources: every key of a run-level details object in
//   src/normalize.ts (the one in the same object as failOn, never a
//   finding's), by the normalizer it is in, conditional ones included, and
//   every key of the details objects src/gate-runner.ts writes on the
//   vulnerabilities run;
// - from the built normalizers in dist/, run on the fixtures under
//   tests/fixtures, for the order they print in.
// The renderer prints only string, number and boolean values that are not
// empty, and never ignoredReported or skipReason (src/output-text.ts,
// gateSection); NOT_PRINTED holds the keys that are therefore never on the
// line, each checked at run time where a fixture writes it.

import { describe, expect, it } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FACT_ORDER } from '../lib/summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const normalize = await import(new URL('../../dist/normalize.js', import.meta.url).href);

/** Keys the renderer never prints on the facts line, and why. */
const NOT_PRINTED = {
  ignoredReported: 'filtered by gateSection',
  skipReason: 'filtered by gateSection',
  driftCategories: 'an object',
  reasons: 'an array',
  suppressions: 'an object, or null',
};
const PRODUCT_OF_NORMALIZER = {
  normalizeDepGuard: 'dep-guard',
  normalizeVaultGuard: 'vault-guard',
  normalizeIntentGuard: 'intent-guard',
  normalizeGitleaks: 'gitleaks',
  normalizeOsvScanner: 'osv-scanner',
};

/** The text of the balanced braces that open at `open`. */
function braces(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === '{') {
      depth++;
    } else if (text[at] === '}' && --depth === 0) {
      return text.slice(open, at + 1);
    }
  }
  throw new Error('unbalanced braces');
}

/** The keys an object literal can write, its spread branches included. */
function literalKeys(block) {
  const keys = new Set();
  for (const match of block.matchAll(/(?:^|[{,])\s*['"]?([A-Za-z][A-Za-z0-9.-]*)['"]?\s*:(?=\s)/gm)) {
    keys.add(match[1]);
  }
  // Shorthand properties: `driftAction,` and `{ skipReason }`.
  for (const match of block.matchAll(/(?:^|[{,])\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?=[,}])/gm)) {
    keys.add(match[1]);
  }
  return keys;
}

const stripComments = (text) => text.replace(/\/\/[^\n]*/g, '');

/** Run-level details keys per product, read from the sources. */
function sourceKeys() {
  const byProduct = new Map(Object.values(PRODUCT_OF_NORMALIZER).map((product) => [product, new Set()]));
  const text = stripComments(read('src/normalize.ts'));
  const starts = [...text.matchAll(/^export function (normalize[A-Za-z]+)\(/gm)].map((match) => [match.index, match[1]]);
  for (const match of text.matchAll(/\bdetails: \{/g)) {
    const before = text.slice(0, match.index);
    // A run's details sit in the same object as its failOn; a finding's after its fingerprint.
    if (before.lastIndexOf('failOn:') < before.lastIndexOf('fingerprint')) {
      continue;
    }
    const owner = starts.filter(([at]) => at < match.index).pop()[1];
    expect([owner, Object.hasOwn(PRODUCT_OF_NORMALIZER, owner)]).toEqual([owner, true]);
    for (const key of literalKeys(braces(text, match.index + match[0].length - 1))) {
      byProduct.get(PRODUCT_OF_NORMALIZER[owner]).add(key);
    }
  }
  const runner = stripComments(read('src/gate-runner.ts'));
  for (const match of runner.matchAll(/\bdetails: \{/g)) {
    for (const key of literalKeys(braces(runner, match.index + match[0].length - 1))) {
      byProduct.get('osv-scanner').add(key);
    }
  }
  return byProduct;
}

const fixtures = readdirSync(path.join(ROOT, 'tests', 'fixtures')).filter((name) => name.endsWith('.json'));
const fixture = (name) => JSON.parse(read(path.join('tests', 'fixtures', name)));
const filtered = read('tests/fixtures/osv-scanner-2.4.0-filtered.stderr.txt');
const RUNS = {
  'dep-guard': (raw) => [normalize.normalizeDepGuard(raw, '0.2.0'), normalize.normalizeDepGuard(raw, '0.2.0', true)],
  'vault-guard': (raw) => [normalize.normalizeVaultGuard(raw, '1.4.2')],
  'intent-guard': (raw) => [normalize.normalizeIntentGuard(raw, '1.2.1')],
  gitleaks: (raw) => [normalize.normalizeGitleaks(raw, '8.30.1', false)],
  'osv-scanner': (raw) => [normalize.normalizeOsvScanner(raw, '2.6.0', false, [], ['a/package-lock.json'], filtered)],
};
const printed = (value) => ['string', 'number', 'boolean'].includes(typeof value) && value !== '';

describe('the facts every gate can print are the ones the summary reads', () => {
  const found = sourceKeys();

  it.each(Object.keys(FACT_ORDER))('%s: every run detail in the sources is in its list, and every key in its list is in the sources', (product) => {
    const keys = [...found.get(product)].filter((key) => !Object.hasOwn(NOT_PRINTED, key));
    expect(keys.filter((key) => !FACT_ORDER[product].includes(key))).toEqual([]);
    expect(FACT_ORDER[product].filter((key) => !keys.includes(key))).toEqual([]);
  });

  it.each(Object.keys(FACT_ORDER))('%s: on the fixtures, the facts print in the order of its list', (product) => {
    let runs = 0;
    for (const name of fixtures.filter((entry) => entry.startsWith(product + '-'))) {
      let outs;
      try {
        outs = RUNS[product](fixture(name));
      } catch (error) {
        // A fixture of another command's output (an intent-guard freeze, say).
        expect(error.name).toBe('NormalizeError');
        continue;
      }
      for (const out of outs) {
        runs++;
        const keys = Object.entries(out.run.details)
          .filter(([key, value]) => printed(value) && key !== 'ignoredReported' && key !== 'skipReason')
          .map(([key]) => key);
        expect(keys).toEqual(FACT_ORDER[product].filter((key) => keys.includes(key)));
        for (const [key, value] of Object.entries(out.run.details)) {
          if (Object.hasOwn(NOT_PRINTED, key) && NOT_PRINTED[key] !== 'filtered by gateSection') {
            expect([key, printed(value)]).toEqual([key, false]);
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(0);
  });

  it('the renderer still filters the two keys this file says it does', () => {
    const text = read('src/output-text.ts');
    expect(text).toContain("key !== 'ignoredReported'");
    expect(text).toContain("key !== 'skipReason'");
  });
});
