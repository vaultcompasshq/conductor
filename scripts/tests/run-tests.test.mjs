// The two passes of `pnpm test` (issue 137): the wall-clock suites run
// serially after the rest, and every other suite still runs in the first pass.

import { describe, expect, test } from '@jest/globals';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SERIAL_SUITES, exactPathPattern, passes } from '../run-tests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const testFiles = readdirSync(path.join(ROOT, 'tests'))
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => `tests/${name}`);

/** Whether the first pass ignores this repository-relative file. */
function ignoredByParallelPass(relative) {
  const args = passes()[0].args;
  const patterns = args.slice(args.indexOf('--testPathIgnorePatterns') + 1);
  return patterns.some((pattern) => new RegExp(pattern).test(path.join(ROOT, relative)));
}

describe('the two passes of pnpm test', () => {
  test('every serial suite is a file on disk', () => {
    for (const relative of SERIAL_SUITES) {
      expect(existsSync(path.join(ROOT, relative))).toBe(true);
    }
  });

  test('the parallel pass leaves out exactly the serial suites, so every other suite still runs there', () => {
    expect(testFiles.filter(ignoredByParallelPass).sort()).toEqual([...SERIAL_SUITES].sort());
  });

  test('the serial pass runs only those suites, by path, one at a time', () => {
    const serial = passes()[1].args;
    expect(serial).toContain('--runInBand');
    expect(serial.slice(serial.indexOf('--runTestsByPath') + 1)).toEqual(SERIAL_SUITES);
  });

  test('a path pattern matches its own file and no other name sharing part of it', () => {
    const pattern = new RegExp(exactPathPattern('tests/timed-out.test.ts'));
    expect(pattern.test(path.join(ROOT, 'tests/timed-out.test.ts'))).toBe(true);
    expect(pattern.test(path.join(ROOT, 'tests/timed-out-more.test.ts'))).toBe(false);
    expect(pattern.test(path.join(ROOT, 'tests/xtimed-out.test.ts'))).toBe(false);
    expect(pattern.test(path.join(ROOT, 'tests/timed-outXtest.ts'))).toBe(false);
  });
});
