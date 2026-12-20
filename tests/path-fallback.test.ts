// A family gate that is not in the repository's own node_modules/.bin, where
// conductor looks first, and was run from PATH instead (issue 185, seen in
// the adoption dry runs: a project whose node_modules/.bin lacked one gate
// silently ran an older global copy).
//
// The run now says so: the `conductor/path-fallback` note, naming the gate,
// where conductor looked first, the version the PATH copy reported, and, in
// the job log only, the absolute path that ran. Only when the repository HAS
// a node_modules/.bin (a repository without one has no local copy to prefer),
// only for the family gates (gitleaks and osv-scanner are never installed
// there), and never on a pull-request run (which does not consult
// node_modules/.bin at all; conductor/node-modules-skipped says that).
//
// Reporting only: resolution, the exit code, the blocking count and every
// head-block and gate line are byte for byte what they were, which the
// readers of an Action of 1.2.3 are held to below.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import type { Finding } from '../src/envelope.js';
import { type GateOutcome, runGate } from '../src/gate-runner.js';
import { renderSarif } from '../src/output-sarif.js';
import { gateLogLines, gateSummaryLines, pathFallbackLogLines, renderText } from '../src/output-text.js';
import { type GatePolicy, POLICY_FILE_NAME, parsePolicy } from '../src/policy.js';
import { pathFallbackOf, resolveGateBinary } from '../src/resolve.js';
import { PATH_FALLBACK, RULE_IDS } from '../src/rule-ids.js';
import { type RunResult, runAll } from '../src/run.js';
import { CLEAN_DEP_GUARD, CLEAN_OSV_SCANNER, stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-path-fallback-'));
  temps.push(dir);
  return dir;
}

function gate(overrides: Partial<GatePolicy> = {}): GatePolicy {
  return { role: 'dependencies', product: 'dep-guard', enabled: true, options: {}, ...overrides } as GatePolicy;
}

/** A repository root with a node_modules/.bin that holds some other tool but not the gate. */
function repoWithOtherBins(): string {
  const repo = tempDir();
  stubGate(path.join(repo, 'node_modules', '.bin'), 'prettier', { stdout: '' });
  return repo;
}

describe('pathFallbackOf: when the note is owed', () => {
  it('names node_modules/.bin/<name> and the PATH copy when the repository has a node_modules/.bin without the gate', () => {
    const repo = repoWithOtherBins();
    const bin = tempDir();
    const onPath = stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const binary = resolveGateBinary(gate(), repo, bin);
    expect(binary?.source).toBe('path');
    expect(pathFallbackOf(gate(), binary, repo)).toEqual({ lookedFirst: 'node_modules/.bin/dep-guard', path: onPath });
  });

  it('says nothing when the repository has no node_modules/.bin at all', () => {
    const repo = tempDir();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    expect(pathFallbackOf(gate(), resolveGateBinary(gate(), repo, bin), repo)).toBeNull();
  });

  it('says nothing when node_modules/.bin is a file, not a directory', () => {
    const repo = tempDir();
    mkdirSync(path.join(repo, 'node_modules'));
    writeFileSync(path.join(repo, 'node_modules', '.bin'), '');
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    expect(pathFallbackOf(gate(), resolveGateBinary(gate(), repo, bin), repo)).toBeNull();
  });

  it('says nothing when the repository own copy ran', () => {
    const repo = repoWithOtherBins();
    stubGate(path.join(repo, 'node_modules', '.bin'), 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const binary = resolveGateBinary(gate(), repo, bin);
    expect(binary?.source).toBe('node_modules');
    expect(pathFallbackOf(gate(), binary, repo)).toBeNull();
  });

  it('says nothing for a policy command, which is not resolution at all', () => {
    const repo = repoWithOtherBins();
    const elsewhere = stubGate(tempDir(), 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const withCommand = gate({ command: elsewhere });
    const binary = resolveGateBinary(withCommand, repo, '');
    expect(binary?.source).toBe('policy');
    expect(pathFallbackOf(withCommand, binary, repo)).toBeNull();
  });

  it('says nothing for gitleaks or osv-scanner, which are never installed in node_modules/.bin', () => {
    const repo = repoWithOtherBins();
    const bin = tempDir();
    stubGate(bin, 'osv-scanner', { stdout: CLEAN_OSV_SCANNER });
    stubGate(bin, 'gitleaks', { stdout: '[]' });
    for (const external of [
      gate({ role: 'vulnerabilities', product: 'osv-scanner' }),
      gate({ role: 'secrets-history', product: 'gitleaks' }),
    ]) {
      const binary = resolveGateBinary(external, repo, bin);
      expect(binary?.source).toBe('path');
      expect(pathFallbackOf(external, binary, repo)).toBeNull();
    }
  });

  it('says nothing on a pull-request run, where node_modules/.bin is not a location', () => {
    const repo = repoWithOtherBins();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const binary = resolveGateBinary(gate(), repo, bin, { skipNodeModules: true });
    expect(binary?.source).toBe('path');
    expect(pathFallbackOf(gate(), binary, repo, { skipNodeModules: true })).toBeNull();
  });

  it('says nothing when nothing resolved', () => {
    expect(pathFallbackOf(gate(), null, repoWithOtherBins())).toBeNull();
  });
});

describe('runGate carries it, and changes nothing else', () => {
  it('records the fallback on the outcome of a gate that ran from PATH', () => {
    const repo = repoWithOtherBins();
    const bin = tempDir();
    const onPath = stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, version: '0.11.1' });
    const outcome = runGate(gate(), { repoRoot: repo, staged: false, pathValue: bin });
    expect(outcome.pathFallback).toEqual({ lookedFirst: 'node_modules/.bin/dep-guard', path: onPath });
    expect(outcome.productVersion).toBe('0.11.1');
    expect(outcome.couldNotRun).toBeNull();
    expect(outcome.exitCode).toBe(0);
  });

  it('does not record it on a pull-request run', () => {
    const repo = repoWithOtherBins();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, version: '0.11.1' });
    const outcome = runGate(gate(), { repoRoot: repo, staged: false, pathValue: bin, trustBase: 'origin/main' });
    expect(outcome.pathFallback).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Rendering.

function depOutcome(overrides: Partial<GateOutcome> = {}): GateOutcome {
  return {
    role: 'dependencies',
    product: 'dep-guard',
    stage: 'ci',
    enforce: true,
    productVersion: '0.11.1',
    argv: [],
    binary: null,
    exitCode: 0,
    durationMs: 1,
    couldNotRun: null,
    findings: [],
    run: { failOn: 'any', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: '',
    ...overrides,
  } as GateOutcome;
}

const FALLBACK = { lookedFirst: 'node_modules/.bin/dep-guard', path: '/opt/global/bin/dep-guard' };

function blockingFinding(): Finding {
  return {
    schemaVersion: 1,
    product: 'dep-guard',
    productVersion: '0.11.1',
    ruleId: 'dep-guard/typosquat',
    severity: 'high',
    severityIsDerived: false,
    blocking: true,
    message: 'lef-tpad looks like a typosquat of left-pad',
    subject: { kind: 'package', name: 'lef-tpad', manifest: 'package.json' },
    fingerprint: null,
    details: {},
  };
}

function result(gates: GateOutcome[], exitCode: number): RunResult {
  const findings = gates.flatMap((each) => each.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-20T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: null,
    proposals: [],
    summary: { blocking: findings.filter((each) => each.blocking).length, byProduct: {}, bySeverity: {} },
    exitCode,
  };
}

const blocked = (fallback: boolean): RunResult =>
  result(
    [depOutcome({ exitCode: 1, findings: [blockingFinding()], ...(fallback ? { pathFallback: FALLBACK } : {}) })],
    1
  );
const clean = (fallback: boolean): RunResult =>
  result([depOutcome(fallback ? { pathFallback: FALLBACK } : {})], 0);

const NOTE_LINE =
  '  note conductor/path-fallback: dep-guard 0.11.1 ran from PATH: it is not in node_modules/.bin/dep-guard, ' +
  "where conductor looks first. To run the repository's own copy, add @vaultcompass/dep-guard to its devDependencies.";

describe('the text report', () => {
  it('puts one note line under the gate section header, below the count line', () => {
    const lines = renderText(blocked(true), { version: '9.9.9' }).split('\n');
    const count = lines.findIndex((line) => line.startsWith('conductor run: '));
    const at = lines.indexOf(NOTE_LINE);
    expect(at).toBeGreaterThan(count);
    expect(lines[at - 1]).toMatch(/^dependencies {2}dep-guard 0\.11\.1 {2}exit 1/);
  });

  it('says "version unknown" when the PATH copy did not say', () => {
    const run = result([depOutcome({ productVersion: null, exitCode: 1, findings: [blockingFinding()], pathFallback: FALLBACK })], 1);
    expect(renderText(run, { version: '9.9.9' })).toContain(
      'note conductor/path-fallback: dep-guard (version unknown) ran from PATH: it is not in node_modules/.bin/dep-guard'
    );
  });

  it('never prints the absolute path the PATH copy is at', () => {
    expect(renderText(blocked(true), { version: '9.9.9', verbose: true })).not.toContain(FALLBACK.path);
    expect(renderText(clean(true), { version: '9.9.9' })).not.toContain(FALLBACK.path);
  });

  it('keeps every line down to the count line, and every gate line, byte for byte', () => {
    for (const verbose of [false, true]) {
      const before = renderText(blocked(false), { version: '9.9.9', verbose }).split('\n');
      const after = renderText(blocked(true), { version: '9.9.9', verbose }).split('\n');
      const count = before.findIndex((line) => line.startsWith('conductor run: '));
      expect(after.slice(0, count + 1)).toEqual(before.slice(0, count + 1));
      expect(after.filter((line) => line !== NOTE_LINE)).toEqual(before);
    }
    expect(gateSummaryLines(blocked(true))).toEqual(gateSummaryLines(blocked(false)));
    expect(gateLogLines(blocked(true))).toEqual(gateLogLines(blocked(false)));
  });

  it('adds one sentence to the one-line report of a clean run, which stays one line', () => {
    const text = renderText(clean(true), { version: '9.9.9' });
    expect(text.split('\n')).toHaveLength(2);
    expect(text).toContain(
      'Ran from PATH, not from node_modules/.bin where conductor looks first: dependencies (dep-guard 0.11.1).'
    );
    expect(text.replace(' Ran from PATH, not from node_modules/.bin where conductor looks first: dependencies (dep-guard 0.11.1).', '')).toBe(
      renderText(clean(false), { version: '9.9.9' })
    );
  });
});

describe('the job log and the SARIF log', () => {
  it('names the absolute path in the job log line, and only there', () => {
    expect(pathFallbackLogLines(clean(true))).toEqual([
      'conductor: note: dependencies (dep-guard 0.11.1) ran /opt/global/bin/dep-guard from PATH: it is not in ' +
        'node_modules/.bin/dep-guard, where conductor looks first.',
    ]);
    expect(pathFallbackLogLines(clean(false))).toEqual([]);
  });

  it('raises one conductor/path-fallback note per gate, with no machine path', () => {
    const sarif = JSON.parse(renderSarif(blocked(true), '9.9.9')) as {
      runs: Array<{ invocations?: Array<{ toolExecutionNotifications?: Array<Record<string, unknown>> }> }>;
    };
    const notes = sarif.runs
      .flatMap((run) => run.invocations ?? [])
      .flatMap((invocation) => invocation.toolExecutionNotifications ?? [])
      .filter((entry) => (entry.descriptor as Record<string, unknown>).id === PATH_FALLBACK);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.level).toBe('note');
    expect((notes[0]?.message as { text: string }).text).toBe(
      'The dependencies gate (dep-guard 0.11.1) ran from PATH: it is not in node_modules/.bin/dep-guard, where ' +
        'conductor looks first. Resolution and the verdict are unchanged.'
    );
    expect(JSON.stringify(sarif)).not.toContain(FALLBACK.path);
    const without = renderSarif(blocked(false), '9.9.9');
    expect(without).not.toContain(PATH_FALLBACK);
  });

  it('is a notification-class rule id', () => {
    expect(RULE_IDS).toContainEqual({ id: 'conductor/path-fallback', class: 'notification' });
  });
});

// ---------------------------------------------------------------------------
// A real run: the same exit code and blocking count, with the note or without.

describe('a real run decides exactly what it did before', () => {
  const POLICY = parsePolicy('version: 1\ngates:\n  dependencies:\n    product: dep-guard\n', POLICY_FILE_NAME);

  function gitRepo(): string {
    const dir = tempDir();
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '--quiet', '-b', 'main');
    writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
    git('add', 'README.md');
    git('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '--quiet', '-m', 'init');
    return dir;
  }

  it('reports the fallback and keeps the exit code and the blocking count', () => {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, version: '0.11.1' });
    const without = runAll(POLICY, { repoRoot: gitRepo(), staged: false, pathValue: bin });
    const repo = gitRepo();
    stubGate(path.join(repo, 'node_modules', '.bin'), 'prettier', { stdout: '' });
    const withFallback = runAll(POLICY, { repoRoot: repo, staged: false, pathValue: bin });
    expect(without.gates[0]?.pathFallback).toBeUndefined();
    expect(withFallback.gates[0]?.pathFallback?.lookedFirst).toBe('node_modules/.bin/dep-guard');
    expect(withFallback.exitCode).toBe(without.exitCode);
    expect(withFallback.summary.blocking).toBe(without.summary.blocking);
  });
});

// ---------------------------------------------------------------------------
// The readers an Action has shipped. The note sits in the gate's section,
// below the count line, and in a sentence of the one-line clean report;
// neither the head block nor any gate line changes. Held to the readers of
// an Action of 1.2.3 (tests/fixtures/action-v1.2.3/, unchanged) and of this
// release: the step summary and the comment lead are the same with the note
// as without it.

describe('the readers of an Action of 1.2.3 and of this release', () => {
  const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'action-v1.2.3');
  const oldGatesScript = readFileSync(path.join(FIXTURE, 'gates-step.sh'), 'utf8');
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
    runs: { steps: Array<{ id?: string; run?: string }> };
  };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  function summaryFor(body: string, exitCode: number, script: string): string {
    const dir = tempDir();
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const bodyFile = path.join(dir, 'body.txt');
    writeFileSync(bodyFile, body);
    const shim = path.join(bin, 'conductor');
    writeFileSync(
      shim,
      [
        '#!/bin/sh',
        'if [ "$1" = "run" ] && [ "$2" = "--help" ]; then',
        "  printf '  --text-report <path>  write the text report too\\n'",
        '  exit 0',
        'fi',
        'prev=""',
        'for arg in "$@"; do',
        `  if [ "$prev" = "--text-report" ]; then cat ${JSON.stringify(bodyFile)} > "$arg"; fi`,
        '  prev="$arg"',
        'done',
        `exit ${exitCode}`,
        '',
      ].join('\n')
    );
    chmodSync(shim, 0o755);
    const summary = path.join(dir, 'summary.md');
    writeFileSync(summary, '');
    writeFileSync(path.join(dir, 'github-output.txt'), '');
    const run = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: shim,
        GITHUB_OUTPUT: path.join(dir, 'github-output.txt'),
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_PATH: '',
        GITHUB_EVENT_NAME: 'push',
        GITHUB_BASE_REF: '',
        GITHUB_HEAD_REF: '',
        DEFAULT_BRANCH: 'main',
        BASE_REF: '',
        TRUST_BASE: '',
        TRUST_BASE_SHA: '',
        SPEC: '',
        STAGE: 'ci',
        OUTPUT: 'conductor.sarif',
        WORKDIR: '.',
        ADVISORY: 'false',
        PREVIEW: 'false',
        TEXT_REPORT: path.join(dir, 'conductor-text-report.txt'),
      },
    });
    expect(run.status).toBe(exitCode);
    return readFileSync(summary, 'utf8');
  }

  type Poster = {
    headBlock: (text: string) => unknown;
    buildCommentBody: (text: string) => string;
  };
  const lead = (poster: Poster, text: string): string => {
    const body = poster.buildCommentBody(text);
    return body.slice(0, body.indexOf('<details'));
  };

  it('writes the same step summary and the same comment lead with the note as without it', async () => {
    const oldPoster = (await import(new URL('./fixtures/action-v1.2.3/pr-comment.mjs', import.meta.url).href)) as Poster;
    const newPoster = (await import(new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href)) as Poster;
    for (const verbose of [false, true]) {
      const before = renderText(blocked(false), { version: '9.9.9', verbose });
      const after = renderText(blocked(true), { version: '9.9.9', verbose });
      expect(after).toContain(NOTE_LINE);
      const oldSummary = summaryFor(after, 1, oldGatesScript);
      expect(oldSummary).toBe(summaryFor(before, 1, oldGatesScript));
      expect(oldSummary).toContain(`${gateSummaryLines(blocked(true))[0]}\n`);
      expect(oldSummary).toContain('finding: BLOCKING ');
      expect(summaryFor(after, 1, gatesScript)).toBe(summaryFor(before, 1, gatesScript));
      for (const poster of [oldPoster, newPoster]) {
        expect(poster.headBlock(after)).toEqual(poster.headBlock(before));
        expect(lead(poster, after)).toBe(lead(poster, before));
      }
    }
    const cleanBefore = renderText(clean(false), { version: '9.9.9' });
    const cleanAfter = renderText(clean(true), { version: '9.9.9' });
    expect(summaryFor(cleanAfter, 0, oldGatesScript)).toBe(summaryFor(cleanBefore, 0, oldGatesScript));
    expect(summaryFor(cleanAfter, 0, gatesScript)).toBe(summaryFor(cleanBefore, 0, gatesScript));
    for (const poster of [oldPoster, newPoster]) {
      expect(poster.headBlock(cleanAfter)).toEqual(poster.headBlock(cleanBefore));
    }
  });
});
