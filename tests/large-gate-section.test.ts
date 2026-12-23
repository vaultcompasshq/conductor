// Issue 297: a gate section past the engine's argument limit.
//
// The text renderer spread a whole gate section into Array.prototype.push.
// A call can take only so many arguments (about 125,000 on Node 22), so a
// section longer than that threw "Maximum call stack size exceeded", the
// command exited 2 and printed no report at all. A gate that could not run
// prints its stderr into its section one line per line, and --verbose
// prints every finding, so either can pass the limit; the Action always
// passes --verbose.
//
// Each test here goes past the limit with 200,000 lines or findings and
// checks the output is complete: the last line or finding is in it, and the
// counts match.

import { afterEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Finding } from '../src/envelope.js';
import type { GateOutcome } from '../src/gate-runner.js';
import { normalizeDepGuard } from '../src/normalize.js';
import { renderSarif } from '../src/output-sarif.js';
import { renderText } from '../src/output-text.js';
import type { RunResult } from '../src/run.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import { CLEAN_INTENT_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

interface Summary {
  built: boolean;
  lines: string[];
  reason?: string;
}
const { buildSummary } = (await import(new URL('../scripts/lib/summary.mjs', import.meta.url).href)) as {
  buildSummary: (text: string, context?: object) => Summary;
};
const { buildCommentBody } = (await import(new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href)) as {
  buildCommentBody: (text: string) => string;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');

/** Past the argument limit the issue measured (renders at 125,375, throws at 126,152). */
const LARGE = 200_000;

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-large-'));
  temps.push(dir);
  return dir;
}

const POLICY = [
  'version: 1',
  'gates:',
  '  dependencies:',
  '    product: dep-guard',
  '  secrets:',
  '    product: vault-guard',
  '  intent:',
  '    product: intent-guard',
  '',
].join('\n');

/** A repository with one staged file and a dep-guard that cannot run and prints LARGE stderr lines. */
function longStderrRun(args: string[]) {
  const repo = tempDir();
  spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo });
  writeFileSync(path.join(repo, '.guardrails.yaml'), POLICY);
  writeFileSync(path.join(repo, 'staged.txt'), 'staged\n');
  spawnSync('git', ['add', 'staged.txt'], { cwd: repo });
  const bin = tempDir();
  const stderr = Array.from({ length: LARGE }, (_, index) => `line ${index}`).join('\n') + '\n';
  stubGate(bin, 'dep-guard', { stdout: '', stderr, exit: 2 });
  stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
  stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
  shimGit(bin);
  const child = spawnSync(process.execPath, [CLI, 'run', '--staged', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: childEnv(bin),
    maxBuffer: 256 * 1024 * 1024,
  });
  return { repo, status: child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? '' };
}

function outcome(overrides: Partial<GateOutcome>): GateOutcome {
  return {
    role: 'dependencies',
    product: 'dep-guard',
    productVersion: '0.2.0',
    argv: [],
    binary: null,
    exitCode: 1,
    durationMs: 10,
    stage: 'commit',
    enforce: true,
    couldNotRun: null,
    findings: [],
    run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: '',
    ...overrides,
  } as GateOutcome;
}

function result(gates: GateOutcome[]): RunResult {
  const findings = gates.flatMap((gate) => gate.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-09-02T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: null,
    proposals: [],
    summary: { blocking: findings.filter((finding) => finding.blocking).length, byProduct: {}, bySeverity: {} },
    exitCode: 1,
  };
}

/** LARGE distinct dep-guard findings, each on its own package name, so none collapse into one entry. */
function manyFindings(): Finding[] {
  const fixture = JSON.parse(readFileSync(path.join(FIXTURES, 'dep-guard-0.2.0-blocking.json'), 'utf8'));
  const first = normalizeDepGuard(fixture, '0.2.0').findings[0] as Finding;
  return Array.from({ length: LARGE }, (_, index) => ({
    ...first,
    message: `finding number ${index}`,
    subject: { ...first.subject, name: `package-${index}` },
    fingerprint: first.fingerprint === null ? null : { ...first.fingerprint, value: `fp-${index}` },
  })) as Finding[];
}

describe('a gate section past the argument limit (issue 297)', () => {
  it('text, --verbose: a 200,000-line stderr is printed whole and the run still exits 2 with a report', () => {
    const run = longStderrRun(['--verbose']);
    expect(run.stderr).not.toMatch(/Maximum call stack size exceeded/);
    expect(run.status).toBe(2);
    expect(run.stdout).toMatch(/^verdict-token: could-not-run$/m);
    const dumped = run.stdout.split('\n').filter((line) => line.startsWith('    | line '));
    expect(dumped).toHaveLength(LARGE);
    expect(dumped[0]).toBe('    | line 0');
    expect(dumped[LARGE - 1]).toBe(`    | line ${LARGE - 1}`);
    // The verdict is still the last thing the report says.
    expect(run.stdout.trimEnd().split('\n').at(-1)).toMatch(/could not run|did not run|could-not-run/i);
  }, 30_000);

  it('text, --verbose: 200,000 findings in one section are all printed', () => {
    const findings = manyFindings();
    const text = renderText(result([outcome({ findings })]), { verbose: true });
    const heads = text.split('\n').filter((line) => /^  (BLOCKING|  report)  /.test(line));
    expect(heads).toHaveLength(LARGE);
    expect(text).toContain(`finding number ${LARGE - 1}`);
  }, 30_000);

  it('text, --text-report beside SARIF: a 200,000-line stderr is written whole to the file', () => {
    const textReport = path.join(tempDir(), 'report.txt');
    const run = longStderrRun(['--verbose', '--format', 'sarif', '--text-report', textReport]);
    expect(run.stderr).not.toMatch(/Maximum call stack size exceeded/);
    expect(run.status).toBe(2);
    // The SARIF log is rendered first and written only after the text
    // report: when the text report threw, neither was written.
    const sarif = JSON.parse(run.stdout) as { runs: Array<{ results: Array<{ ruleId: string }> }> };
    expect(sarif.runs.flatMap((each) => each.results).filter((each) => each.ruleId === 'conductor/gate-failed')).toHaveLength(1);
    const text = readFileSync(textReport, 'utf8');
    expect(text).toMatch(/^verdict-token: could-not-run$/m);
    expect(text.split('\n').filter((line) => line.startsWith('    | line '))).toHaveLength(LARGE);
    // The Action reads that file for the step summary and the pull request
    // comment: both still build from a report this long.
    const summary = buildSummary(text, { surface: 'step-summary' });
    expect(summary.built).toBe(true);
    expect(summary.lines.join('\n')).toMatch(/could not run|could-not-run/);
    const comment = buildCommentBody(text);
    expect(comment).toMatch(/conductor verdict: could-not-run/);
  }, 30_000);

  it('SARIF, --verbose: a 200,000-line stderr gives one gate-failed result and exit 2', () => {
    const run = longStderrRun(['--verbose', '--format', 'sarif']);
    expect(run.stderr).not.toMatch(/Maximum call stack size exceeded/);
    expect(run.status).toBe(2);
    const sarif = JSON.parse(run.stdout) as { runs: Array<{ results: Array<{ ruleId: string }> }> };
    const failed = sarif.runs.flatMap((each) => each.results).filter((each) => each.ruleId === 'conductor/gate-failed');
    expect(failed).toHaveLength(1);
  }, 30_000);

  it('SARIF: 200,000 findings in one section give 200,000 results', () => {
    const findings = manyFindings();
    const sarif = JSON.parse(renderSarif(result([outcome({ findings })]), '1.4.0')) as {
      runs: Array<{ tool: { driver: { name: string } }; results: unknown[] }>;
    };
    const total = sarif.runs.reduce((sum, each) => sum + each.results.length, 0);
    expect(total).toBe(LARGE);
  }, 30_000);
});

describe('the pull-request-mode block past the argument limit (issue 297)', () => {
  it('text: 200,000 proposals in pull-request mode are all printed', () => {
    const run = { ...result([outcome({})]), trustBase: { ref: 'origin/main', policyChanged: false, refusal: null } } as RunResult;
    run.proposals = Array.from({ length: LARGE }, (_, index) => ({
      product: 'dep-guard',
      role: 'dependencies',
      line: `proposal number ${index}`,
    })) as RunResult['proposals'];
    const text = renderText(run);
    const proposed = text.split('\n').filter((line) => line.startsWith('  proposed  '));
    expect(proposed).toHaveLength(LARGE);
    expect(text).toContain(`proposal number ${LARGE - 1}`);
  }, 30_000);
});
