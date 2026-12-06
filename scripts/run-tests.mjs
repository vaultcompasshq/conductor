// `pnpm test`: the whole suite, in two passes (issue 137).
//
// A handful of suites assert real wall-clock deadlines against stub gates: a
// limit of one or a few seconds that a fast step has to finish inside and a
// slow stub has to outlive, with the step the limit was reached at checked.
// Under a loaded full-suite run (every jest worker spawning gates and git at
// once) the fast steps can take longer than the limit, so the limit is
// reached at the wrong step and the suite fails, while it passes alone every
// time. Widening those limits would widen the thing under test, so instead
// they run AFTER the rest, one file at a time in a single process
// (--runInBand, which is maxWorkers 1), when nothing else from this suite is
// competing for the machine.
//
// The first pass is every other suite, in parallel as before. Both passes
// always run and the exit status is the first non-zero one, so a failure in
// the first pass never hides the second.
//
// Arguments are passed straight to ONE jest run with the ordinary config,
// so `pnpm test tests/some.test.ts` and `pnpm test -t name` behave exactly
// as before. `pnpm exec jest` with no arguments also still runs everything,
// in one parallel pass.
//
// NODE_OPTIONS (--experimental-vm-modules) is set by the package.json script
// and inherited by both jest processes.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The suites that run in the second, serial pass. Repository-relative.
 * Every one of them sets a deadline of a few seconds on a real clock and
 * asserts which step reached it, or that a fast stub finished inside it.
 */
export const SERIAL_SUITES = [
  'tests/gate-runner-timeout.test.ts',
  'tests/osv-base-comparison.test.ts',
  'tests/osv-emptied-base.test.ts',
  'tests/timed-out.test.ts',
];

/** A jest path pattern matching exactly one repository-relative file. */
export function exactPathPattern(relative) {
  return `/${relative.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

/** The jest arguments for each pass, given no arguments of the caller's own. */
export function passes() {
  return [
    {
      name: 'parallel',
      args: ['--testPathIgnorePatterns', '/node_modules/', ...SERIAL_SUITES.map(exactPathPattern)],
    },
    { name: 'serial', args: ['--runInBand', '--runTestsByPath', ...SERIAL_SUITES] },
  ];
}

function jest(args) {
  const bin = createRequire(import.meta.url).resolve('jest/bin/jest');
  const child = spawnSync(process.execPath, [bin, ...args], { cwd: ROOT, stdio: 'inherit' });
  if (child.error !== undefined) {
    process.stderr.write(`run-tests: could not start jest: ${child.error.message}\n`);
    return 1;
  }
  return child.status ?? 1;
}

function main() {
  const given = process.argv.slice(2);
  if (given.length > 0) {
    return jest(given);
  }
  // A suite renamed or removed without this list being updated would leave
  // the second pass silently smaller, so a missing file fails the run.
  const missing = SERIAL_SUITES.filter((relative) => !existsSync(path.join(ROOT, relative)));
  if (missing.length > 0) {
    process.stderr.write(
      `run-tests: listed in SERIAL_SUITES (scripts/run-tests.mjs) but not on disk: ${missing.join(', ')}\n`
    );
    return 1;
  }
  let status = 0;
  for (const pass of passes()) {
    process.stdout.write(`\nrun-tests: ${pass.name} pass\n`);
    const result = jest(pass.args);
    if (status === 0 && result !== 0) {
      status = result;
    }
  }
  return status;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
