// A run that scanned nothing says so: a dep-guard or vault-guard gate that
// exited clean on an empty staged set, or vault-guard reporting 0 files
// scanned, carries the conductor/nothing-scanned note, and the text report,
// the step summary and the SARIF log all say it. The exit code never moves.
//
// Real git repositories and real subprocesses: the gates are stubs that print
// each gate's own JSON shape, and the staged set is whatever git says it is.
//
// WHERE THE LINE SITS. The nothing-scanned lines close the head block: after
// the gate lines, after the named findings, and after the pointer line on a
// trust-base run. A workflow can pin the Action at 1.1.0 and still install a
// newer conductor, and that Action's two head-block readers (the gates step
// and scripts/lib/pr-comment.mjs, copied unchanged from the v1.1.0 tag into
// tests/fixtures/action-v1.1.0/) stop at the first line they do not know.
// Anywhere higher costs them the gate rows, the findings or the control
// changes; last, it costs them nothing. The tests below feed real reports
// through those copies.

import { afterAll, afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import { type GateOutcome, nothingScanned, runGate, stagedSetEmpty } from '../src/gate-runner.js';
import { renderSarif } from '../src/output-sarif.js';
import {
  gateLogLines,
  gateSummaryLines,
  nextStepLines,
  nothingScannedLines,
  renderText,
  runLevelLines,
  verdictToken,
} from '../src/output-text.js';
import { POLICY_FILE_NAME, type GatePolicy, parsePolicy } from '../src/policy.js';
import { RULE_IDS } from '../src/rule-ids.js';
import { type RunResult, runAll } from '../src/run.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import { privateNode, removePrivateNode } from './helpers/private-node.js';
import { CLEAN_DEP_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-nothing-scanned-'));
  temps.push(dir);
  return dir;
}

/** A repository on `main` with one commit and a clean index. */
function repoWithNothingStaged(): string {
  const dir = tempDir();
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(path.join(dir, 'app.js'), 'console.log(1);\n');
  git('add', 'app.js');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '--quiet', '-m', 'init');
  return dir;
}

/** The same repository with one changed file in the index. */
function repoWithOneStaged(): string {
  const dir = repoWithNothingStaged();
  writeFileSync(path.join(dir, 'app.js'), 'console.log(2);\n');
  execFileSync('git', ['add', 'app.js'], { cwd: dir });
  return dir;
}

/** vault-guard's clean stdout, saying it scanned this many files (null: it gives no count). */
function vaultGuardScanned(files: number | null): string {
  const payload = JSON.parse(CLEAN_VAULT_GUARD) as { summary: { files: number }; run: Record<string, unknown> };
  if (files === null) {
    delete payload.run.files_scanned;
  } else {
    payload.run.files_scanned = files;
    payload.summary.files = files;
  }
  return JSON.stringify(payload);
}

const SECRETS = { role: 'secrets', product: 'vault-guard', enabled: true, options: {} } as unknown as GatePolicy;
const DEPENDENCIES = { role: 'dependencies', product: 'dep-guard', enabled: true, options: {} } as unknown as GatePolicy;

function stubs(vaultGuardFiles: number | null = 0): string {
  const bin = tempDir();
  stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
  stubGate(bin, 'vault-guard', { stdout: vaultGuardScanned(vaultGuardFiles), exit: 0 });
  return bin;
}

const TWO_GATES = parsePolicy(
  ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', '  secrets:', '    product: vault-guard'].join('\n'),
  POLICY_FILE_NAME
);

const noteOf = (outcome: GateOutcome): string | undefined =>
  outcome.diagnostics.find((diagnostic) => diagnostic.code === 'conductor/nothing-scanned')?.message;

describe('whether anything is staged', () => {
  it('is true for a clean index, false for a staged change, and null outside a repository', () => {
    expect(stagedSetEmpty(repoWithNothingStaged())).toBe(true);
    expect(stagedSetEmpty(repoWithOneStaged())).toBe(false);
    expect(stagedSetEmpty(tempDir())).toBeNull();
  });

  it('counts a staged deletion as a staged change', () => {
    const repo = repoWithNothingStaged();
    execFileSync('git', ['rm', '--quiet', '--cached', 'app.js'], { cwd: repo });
    expect(stagedSetEmpty(repo)).toBe(false);
  });

  it('counts a staged submodule bump, even when a committed .gitmodules says ignore = all', () => {
    const repo = repoWithNothingStaged();
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', ...args], {
        cwd: repo,
        encoding: 'utf8',
      }).trim();
    const first = git('rev-parse', 'HEAD');
    writeFileSync(path.join(repo, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n');
    git('add', '.gitmodules');
    git('update-index', '--add', '--cacheinfo', `160000,${first},sub`);
    git('commit', '--quiet', '-m', 'add a submodule its .gitmodules ignores');
    expect(stagedSetEmpty(repo)).toBe(true);
    // The bump: the gitlink now names another commit. A plain
    // "git diff --cached --quiet" honours ignore = all and calls this nothing.
    git('update-index', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},sub`);
    expect(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repo, encoding: 'utf8' })).toBe('');
    expect(stagedSetEmpty(repo)).toBe(false);
  });

  it('reads the index the commit is made from, a temporary one included, as git commit -a hands a hook', () => {
    const repo = repoWithNothingStaged();
    // What "git commit -a" does: a copy of the index with the tracked changes
    // added, named by GIT_INDEX_FILE for the hook. The real index is untouched.
    writeFileSync(path.join(repo, 'app.js'), 'console.log(3);\n');
    const temporary = path.join(tempDir(), 'index');
    copyFileSync(path.join(repo, '.git', 'index'), temporary);
    execFileSync('git', ['add', '-u'], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: temporary } });
    expect(stagedSetEmpty(repo)).toBe(true);
    const saved = process.env.GIT_INDEX_FILE;
    process.env.GIT_INDEX_FILE = temporary;
    try {
      expect(stagedSetEmpty(repo)).toBe(false);
      const outcome = runGate(DEPENDENCIES, { repoRoot: repo, staged: true, pathValue: stubs(0) });
      expect(outcome.nothingScanned).toBeUndefined();
    } finally {
      if (saved === undefined) {
        delete process.env.GIT_INDEX_FILE;
      } else {
        process.env.GIT_INDEX_FILE = saved;
      }
    }
  });
});

describe('a gate that ran clean and scanned nothing', () => {
  it('marks both gates on a --staged run with nothing staged, and leaves the exit code at 0', () => {
    const repo = repoWithNothingStaged();
    const bin = stubs(0);
    const secrets = runGate(SECRETS, { repoRoot: repo, staged: true, pathValue: bin });
    const dependencies = runGate(DEPENDENCIES, { repoRoot: repo, staged: true, pathValue: bin });

    for (const outcome of [secrets, dependencies]) {
      expect(outcome.couldNotRun).toBeNull();
      expect(outcome.exitCode).toBe(0);
      expect(outcome.findings).toEqual([]);
      expect(outcome.nothingScanned).toBe('staged-set-empty');
    }
    expect(noteOf(secrets)).toBe(
      'nothing is staged, so vault-guard --staged had nothing to scan (it reported 0 files scanned); ' +
        'the verdict is clean because there was nothing to read, not because a scan found nothing.'
    );
    expect(noteOf(dependencies)).toBe(
      'nothing is staged, so dep-guard --staged had nothing to scan; ' +
        'the verdict is clean because there was nothing to read, not because a scan found nothing.'
    );
  });

  it('marks neither gate when something is staged and vault-guard scanned it', () => {
    const repo = repoWithOneStaged();
    const bin = stubs(1);
    for (const gate of [SECRETS, DEPENDENCIES]) {
      const outcome = runGate(gate, { repoRoot: repo, staged: true, pathValue: bin });
      expect(outcome.nothingScanned).toBeUndefined();
      expect(noteOf(outcome)).toBeUndefined();
    }
  });

  it('believes vault-guard when it says 0 files, staged or not, and says that is the gate speaking', () => {
    const bin = stubs(0);
    // Something is staged (a file vault-guard skipped, say), and it still scanned nothing.
    const staged = runGate(SECRETS, { repoRoot: repoWithOneStaged(), staged: true, pathValue: bin });
    const whole = runGate(SECRETS, { repoRoot: repoWithNothingStaged(), staged: false, pathValue: bin });
    for (const outcome of [staged, whole]) {
      expect(outcome.nothingScanned).toBe('zero-files-reported');
      expect(noteOf(outcome)).toBe(
        'vault-guard reported 0 files scanned, so nothing was scanned; ' +
          'the verdict is clean because there was nothing to read, not because a scan found nothing.'
      );
      expect(outcome.exitCode).toBe(0);
    }
  });

  it("never calls a run nothing when vault-guard's own count is above 0, even with nothing staged", () => {
    const outcome = runGate(SECRETS, { repoRoot: repoWithNothingStaged(), staged: true, pathValue: stubs(3) });
    expect(outcome.nothingScanned).toBeUndefined();
  });

  it('falls back on the staged set for a vault-guard that gives no count', () => {
    const bin = stubs(null);
    expect(runGate(SECRETS, { repoRoot: repoWithNothingStaged(), staged: true, pathValue: bin }).nothingScanned).toBe(
      'staged-set-empty'
    );
    expect(runGate(SECRETS, { repoRoot: repoWithNothingStaged(), staged: false, pathValue: bin }).nothingScanned).toBeUndefined();
  });

  it('says nothing about dep-guard on a run that is not --staged: it gives no count of its own', () => {
    const outcome = runGate(DEPENDENCIES, { repoRoot: repoWithNothingStaged(), staged: false, pathValue: stubs(0) });
    expect(outcome.nothingScanned).toBeUndefined();
  });

  it('never calls dep-guard nothing when its deny list applied, even with nothing staged', () => {
    // dep-guard judges its deny list against every declared dependency on a
    // --staged run too, and says a list applied with run.deny.
    const withDeny = JSON.parse(CLEAN_DEP_GUARD) as { run: Record<string, unknown> };
    withDeny.run.deny = { entries: 1 };
    const bin = stubs(0);
    stubGate(bin, 'dep-guard', { stdout: JSON.stringify(withDeny), exit: 0 });
    const repoRoot = repoWithNothingStaged();
    const outcome = runGate(DEPENDENCIES, { repoRoot, staged: true, pathValue: bin });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.nothingScanned).toBeUndefined();
    expect(noteOf(outcome)).toBeUndefined();
    // The run is then not nothing-checked, and not the one nothing-staged line.
    const run = runAll(TWO_GATES, { repoRoot, staged: true, pathValue: bin });
    expect(run.exitCode).toBe(0);
    expect(run.gates.map((gate) => gate.nothingScanned)).toEqual([undefined, 'staged-set-empty']);
    expect(verdictToken(run, false)).toBe('pass');
    expect(renderText(run, { version: '9.9.9' })).not.toMatch(/nothing staged, so nothing was scanned/);
  });

  it('says nothing when git cannot say what is staged', () => {
    // Not a repository: the gate still ran with --staged, and conductor has no fact to state.
    const outcome = runGate(DEPENDENCIES, { repoRoot: tempDir(), staged: true, pathValue: stubs(0) });
    expect(outcome.nothingScanned).toBeUndefined();
  });

  it('never marks a gate that blocked or found something, whatever is staged', () => {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', {
      stdout: readFileSync(path.join(FIXTURES, 'dep-guard-0.2.0-blocking.json'), 'utf8'),
      exit: 1,
    });
    const outcome = runGate(DEPENDENCIES, { repoRoot: repoWithNothingStaged(), staged: true, pathValue: bin });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.findings.length).toBeGreaterThan(0);
    expect(outcome.nothingScanned).toBeUndefined();

    const repoRoot = repoWithNothingStaged();
    expect(nothingScanned({ product: 'vault-guard' }, { staged: true, repoRoot, blocked: true, findings: 0, filesScanned: 0 })).toBeNull();
    expect(nothingScanned({ product: 'vault-guard' }, { staged: true, repoRoot, blocked: false, findings: 1, filesScanned: 0 })).toBeNull();
  });

  it('is only ever about dep-guard and vault-guard', () => {
    const repoRoot = repoWithNothingStaged();
    for (const product of ['intent-guard', 'gitleaks', 'osv-scanner'] as const) {
      expect(nothingScanned({ product }, { staged: true, repoRoot, blocked: false, findings: 0, filesScanned: 0 })).toBeNull();
    }
  });

  it('registers the note as a diagnostic, and the run exits as if it were not there', () => {
    expect(RULE_IDS).toContainEqual({ id: 'conductor/nothing-scanned', class: 'diagnostic' });
    const repoRoot = repoWithNothingStaged();
    // Both gates marked: exit 0, not 1 or 2.
    const quiet = runAll(TWO_GATES, { repoRoot, staged: true, pathValue: stubs(0) });
    expect(quiet.gates.map((gate) => gate.nothingScanned)).toEqual(['staged-set-empty', 'staged-set-empty']);
    expect(quiet.exitCode).toBe(0);
    // A sibling that blocks still gives exit 1, the note beside it changes nothing.
    const bin = stubs(0);
    stubGate(bin, 'dep-guard', {
      stdout: readFileSync(path.join(FIXTURES, 'dep-guard-0.2.0-blocking.json'), 'utf8'),
      exit: 1,
    });
    const blocked = runAll(TWO_GATES, { repoRoot, staged: true, pathValue: bin });
    expect(blocked.gates.map((gate) => gate.nothingScanned)).toEqual([undefined, 'staged-set-empty']);
    expect(blocked.exitCode).toBe(1);
  });
});

describe('the report of a run that scanned nothing', () => {
  const emptyStagedRun = (): RunResult =>
    runAll(TWO_GATES, { repoRoot: repoWithNothingStaged(), staged: true, pathValue: stubs(0) });
  const oneStagedRun = (): RunResult =>
    runAll(TWO_GATES, { repoRoot: repoWithOneStaged(), staged: true, pathValue: stubs(1) });

  it('exits 0 either way: the note is words only', () => {
    expect(emptyStagedRun().exitCode).toBe(0);
    expect(oneStagedRun().exitCode).toBe(0);
  });

  it('prints the full report under --verbose, and says why on the last line of the head block', () => {
    const run = emptyStagedRun();
    const lines = renderText(run, { version: '9.9.9', verbose: true }).trimEnd().split('\n');
    // The exact order, which an Action of 1.1.0 depends on: see the top of this file.
    expect(lines.slice(0, 6)).toEqual([
      'conductor 9.9.9',
      'verdict-token: nothing-checked',
      'gate dependencies (dep-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing',
      'gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing',
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan',
      'conductor run: 2 gate(s), 0 finding(s)',
    ]);
    expect(lines).toContain(
      '  ! conductor/nothing-scanned: nothing is staged, so dep-guard --staged had nothing to scan; ' +
        'the verdict is clean because there was nothing to read, not because a scan found nothing.'
    );
    expect(lines.at(-1)).toBe(
      'verdict: exit 0, nothing was checked: dependencies ran with --staged and nothing is staged; ' +
        'secrets ran with --staged and nothing is staged.'
    );
    expect(lines.join('\n')).not.toMatch(/clean, nothing blocked|every enabled gate ran and none blocked/);
  });

  it('prints one line without --verbose when nothing is staged and there is nothing else to say', () => {
    const run = emptyStagedRun();
    expect(renderText(run, { version: '9.9.9' })).toBe(
      'conductor: nothing staged, so nothing was scanned. 2 gate(s) ran: dependencies (dep-guard), ' +
        'secrets (vault-guard). Exit 0. Re-run with --verbose for the full report.\n'
    );
    // The token is unchanged, and the --text-report copy is the full report.
    expect(verdictToken(run, false)).toBe('nothing-checked');
    expect(renderText(run, { version: '9.9.9', fullWhenNothingStaged: true }).split('\n')[1]).toBe(
      'verdict-token: nothing-checked'
    );
  });

  it('keeps the full report when anything else is to be said, such as a gate that scanned 0 files on a run that staged something', () => {
    const run = runAll(TWO_GATES, { repoRoot: repoWithOneStaged(), staged: true, pathValue: stubs(0) });
    expect(renderText(run, { version: '9.9.9' }).split('\n')[1]).toBe('verdict-token: pass');
  });

  it('still prints the one clean line when something was staged and scanned', () => {
    const run = oneStagedRun();
    expect(verdictToken(run, false)).toBe('pass');
    expect(runLevelLines(run)).toEqual([]);
    expect(renderText(run, { version: '9.9.9' })).toMatch(/^conductor: clean, nothing blocked\. 2 gate\(s\) ran/);
  });

  it('keeps the token pass when another gate did scan something, and names the one that did not', () => {
    // Something staged, vault-guard skipped all of it, dep-guard ran on the staged change.
    const run = runAll(TWO_GATES, { repoRoot: repoWithOneStaged(), staged: true, pathValue: stubs(0) });
    expect(run.exitCode).toBe(0);
    expect(verdictToken(run, false)).toBe('pass');
    expect(nothingScannedLines(run)).toEqual(['nothing-scanned: 1 gate(s) reported 0 files scanned']);
    expect(gateSummaryLines(run)).toEqual([
      'gate dependencies (dep-guard 9.9.9): ran, exit 0, 0 blocking',
      'gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing',
    ]);
    expect(renderText(run, { version: '9.9.9' }).trimEnd().split('\n').at(-1)).toBe(
      'verdict: exit 0, no gate blocked, but not every enabled gate checked something: secrets reported 0 files scanned.'
    );
  });

  it('says nothing scanned on the job log line of each such gate', () => {
    expect(gateLogLines(emptyStagedRun())).toEqual([
      'conductor: gate dependencies (dep-guard 9.9.9): ok, nothing scanned, exit 0',
      'conductor: gate secrets (vault-guard 9.9.9): ok, nothing scanned, exit 0',
    ]);
    expect(gateLogLines(oneStagedRun())).toEqual([
      'conductor: gate dependencies (dep-guard 9.9.9): ok, exit 0',
      'conductor: gate secrets (vault-guard 9.9.9): ok, exit 0',
    ]);
  });

  it('carries the note in the SARIF log as a notification with its reason, never as a result', () => {
    const run = emptyStagedRun();
    const log = JSON.parse(renderSarif(run, '9.9.9')) as {
      runs: Array<{
        results?: Array<{ ruleId?: string }>;
        invocations?: Array<{
          toolExecutionNotifications?: Array<{
            descriptor?: { id: string };
            level?: string;
            message?: { text: string };
            properties?: { details?: Record<string, unknown> };
          }>;
        }>;
      }>;
    };
    const results = log.runs.flatMap((each) => each.results ?? []);
    expect(results.map((each) => each.ruleId)).not.toContain('conductor/nothing-scanned');
    const notes = log.runs
      .flatMap((each) => each.invocations ?? [])
      .flatMap((each) => each.toolExecutionNotifications ?? [])
      .filter((note) => note.descriptor?.id === 'conductor/nothing-scanned');
    expect(notes.map((note) => note.properties?.details)).toEqual([
      { role: 'dependencies', product: 'dep-guard', reason: 'staged-set-empty' },
      { role: 'secrets', product: 'vault-guard', reason: 'staged-set-empty' },
    ]);
    expect(notes.every((note) => note.level === 'note')).toBe(true);
    expect(notes[0]?.message?.text).toBe(run.gates[0]?.diagnostics[0]?.message);
  });

  it('writes the same head block the comment poster reads back', async () => {
    const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;
    const { headBlock } = (await import(posterPath)) as {
      headBlock: (text: string) => { token: string; runLevel: string[]; gates: string[] } | null;
    };
    const run = emptyStagedRun();
    const head = headBlock(renderText(run, { version: '9.9.9', verbose: true }));
    expect(runLevelLines(run)).toEqual([]);
    expect(head?.runLevel).toEqual(nothingScannedLines(run));
    expect(head?.runLevel).toEqual([
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan',
    ]);
    expect(head?.gates).toEqual(gateSummaryLines(run));
  });
});

describe('action.yml: the step summary of a run that scanned nothing', () => {
  interface Step {
    id?: string;
    run?: string;
  }
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as { runs: { steps: Step[] } };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  /** Runs the gates step for real against a conductor shim that writes this text report. */
  function summaryFor(body: string, script = gatesScript): { status: number; summary: string; output: string } {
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
        'exit 0',
        '',
      ].join('\n')
    );
    chmodSync(shim, 0o755);
    const githubOutput = path.join(dir, 'github-output.txt');
    const summary = path.join(dir, 'summary.md');
    writeFileSync(githubOutput, '');
    writeFileSync(summary, '');
    const result = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: shim,
        GITHUB_OUTPUT: githubOutput,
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
    return { status: result.status ?? -1, summary: readFileSync(summary, 'utf8'), output: readFileSync(githubOutput, 'utf8') };
  }

  it('copies the nothing-scanned line and the gate lines of a report conductor rendered', () => {
    const run = runAll(TWO_GATES, { repoRoot: repoWithNothingStaged(), staged: false, pathValue: stubs(0) });
    expect(nothingScannedLines(run)).toEqual(['nothing-scanned: 1 gate(s) reported 0 files scanned']);
    const published = summaryFor(`${renderText(run, { version: '9.9.9', verbose: true })}\n`);
    expect(published.status).toBe(0);
    expect(published.output).toContain('verdict=pass');
    expect(published.summary).toContain('nothing-scanned: 1 gate(s) reported 0 files scanned\n');
    expect(published.summary).toContain('gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing\n');
    expect(published.summary).toContain('gate dependencies (dep-guard 9.9.9): ran, exit 0, 0 blocking\n');
  });

  it('copies the staged line too, with the nothing-checked sentence above it', () => {
    const run = runAll(TWO_GATES, { repoRoot: repoWithNothingStaged(), staged: true, pathValue: stubs(0) });
    const published = summaryFor(`${renderText(run, { version: '9.9.9', verbose: true })}\n`);
    expect(published.output).toContain('verdict=nothing-checked');
    expect(published.summary).toContain('conductor verdict: nothing-checked\n');
    expect(published.summary).toContain('Nothing was checked.\n');
    expect(published.summary).toContain(
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan\n'
    );
  });

  it('copies no line that only looks like one', () => {
    const forged = [
      'conductor 9.9.9',
      'verdict-token: pass',
      'nothing-scanned: nothing to see here',
      'gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking',
      '',
    ].join('\n');
    const published = summaryFor(forged);
    expect(published.summary).toBe('conductor verdict: pass\n\n');
  });

  const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;
  type Poster = { buildCommentBody: (text: string) => string };
  /** The part of a comment body above the collapsed full report. */
  const commentHead = (body: string): string => body.split('<details')[0] ?? '';
  const EXACT = 'nothing-scanned: 2 gate(s) reported 0 files scanned';

  it('copies an exact nothing-scanned sentence nowhere when it is not where conductor puts it', async () => {
    const poster = (await import(posterPath)) as Poster;
    // A pass run of two gates that both scanned something: no such line of its own.
    const run = runAll(TWO_GATES, { repoRoot: repoWithOneStaged(), staged: true, pathValue: stubs(1) });
    const real = renderText(run, { version: '9.9.9', verbose: true }).trimEnd().split('\n');
    expect(nothingScannedLines(run)).toEqual([]);
    const placed = {
      // Between two gate rows: the second row is not read either.
      betweenGateRows: [...real.slice(0, 3), EXACT, ...real.slice(3)],
      // Below the head block, where a gate's own output is printed.
      inGateOutput: [...real.slice(0, 5), `  ${EXACT}`, EXACT, ...real.slice(5)],
      // At the end of the report.
      atTheEnd: [...real, EXACT],
    };
    for (const [where, lines] of Object.entries(placed)) {
      const text = `${lines.join('\n')}\n`;
      const published = summaryFor(text);
      expect([where, published.summary.includes('nothing-scanned')]).toEqual([where, false]);
      expect([where, commentHead(poster.buildCommentBody(text)).includes('nothing-scanned')]).toEqual([where, false]);
    }
  });
});

describe('an Action of 1.1.0 handed a report from this conductor', () => {
  // The two head-block readers exactly as the v1.1.0 tag shipped them: the
  // gates step's script out of that action.yml, and scripts/lib/pr-comment.mjs.
  const oldGatesScript = readFileSync(path.join(FIXTURES, 'action-v1.1.0', 'gates-step.sh'), 'utf8');
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
    runs: { steps: Array<{ id?: string; run?: string }> };
  };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  function summaryWith(script: string, body: string, exitCode: number): string {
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
    const result = spawnSync('bash', ['-c', script], {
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
    expect(result.status).toBe(exitCode);
    return readFileSync(summary, 'utf8');
  }

  /**
   * A run where dep-guard blocks on a finding and vault-guard reported 0 files:
   * gate rows, a findings block and a nothing-scanned line in one head block.
   * With `trustBase`, the same run as one that read its rules from a trust
   * base and in which dep-guard said a control change was proposed, so the
   * head block carries the pointer line and the report a proposed line.
   */
  function blockedRun(trustBase: boolean): RunResult {
    const bin = stubs(0);
    stubGate(bin, 'dep-guard', {
      stdout: readFileSync(path.join(FIXTURES, 'dep-guard-0.2.0-blocking.json'), 'utf8'),
      exit: 1,
    });
    const run = runAll(TWO_GATES, { repoRoot: repoWithNothingStaged(), staged: false, pathValue: bin });
    return trustBase
      ? {
          ...run,
          trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
          proposals: [{ product: 'dep-guard', role: 'dependencies', line: PROPOSED }],
        }
      : run;
  }
  const PROPOSED = 'deny list: removes the entry for left-pad';

  const report = (run: RunResult): string => renderText(run, { version: '9.9.9', verbose: true });

  it.each([
    ['with no pointer line', false],
    ['with the pointer line', true],
  ])('keeps every gate row, finding and control change in both readers, %s', async (_label, trustBase) => {
    const oldPoster = (await import(new URL('./fixtures/action-v1.1.0/pr-comment.mjs', import.meta.url).href)) as {
      headBlock: (text: string) => { gates: string[]; findings: string[] } | null;
      buildCommentBody: (text: string) => string;
    };
    const run = blockedRun(trustBase);
    const text = report(run);
    const lines = text.split('\n');
    const nothingAt = lines.indexOf('nothing-scanned: 1 gate(s) reported 0 files scanned');
    // Last in the head block: after the findings, the pointer when there is
    // one, and the next-step line of this blocked run.
    expect(lines[nothingAt - 1]).toMatch(/^next-step: dependencies \(dep-guard\) blocked\. /);
    expect(lines[nothingAt - 2]).toMatch(trustBase ? /^control-changes: / : /^finding: BLOCKING /);
    expect(lines[nothingAt + 1]).toBe('conductor run: 2 gate(s), 2 finding(s)');

    const gates = gateSummaryLines(run);
    const findings = lines.filter((line) => /^(findings: |finding: BLOCKING )/.test(line));
    expect(findings.length).toBeGreaterThan(1);

    const oldSummary = summaryWith(oldGatesScript, text, run.exitCode);
    const newSummary = summaryWith(gatesScript, text, run.exitCode);
    for (const summary of [oldSummary, newSummary]) {
      for (const line of [...gates, ...findings]) {
        expect(summary).toContain(`${line}\n`);
      }
      expect(summary).not.toContain('could not be read');
      if (trustBase) {
        // The count line and the proposed line under it, both read.
        expect(summary).toMatch(
          /control changes:\n\n```text\npull-request mode: rules from origin\/main\. 1 control change\(s\) proposed[^\n]*\nproposed  dep-guard +deny list: removes the entry for left-pad\n```/
        );
        expect(summary).not.toContain('missing from the report');
      }
    }
    // The old reader never copies the new line; the new one does.
    expect(oldSummary).not.toContain('nothing-scanned');
    expect(newSummary).toContain('nothing-scanned: 1 gate(s) reported 0 files scanned\n');

    const oldHead = oldPoster.headBlock(text);
    expect(oldHead?.gates).toEqual(gates);
    expect(oldHead?.findings).toEqual(findings);
    // Not posted whole: the head leads, the report is collapsed under it.
    expect(oldPoster.buildCommentBody(text)).toContain('<summary>Full report</summary>');
  });

  it('prints the nothing-scanned line under the next-step line, and both readers take both', async () => {
    const poster = (await import(new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href)) as {
      headBlock: (text: string) => { token: string; runLevel: string[]; gates: string[]; findings: string[] } | null;
      buildCommentBody: (text: string) => string;
    };
    const oldPoster = (await import(new URL('./fixtures/action-v1.1.0/pr-comment.mjs', import.meta.url).href)) as {
      headBlock: (text: string) => { gates: string[]; findings: string[] } | null;
    };
    const docs = 'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings';
    const nextStep =
      'next-step: dependencies (dep-guard) blocked. Full report: add --gate dependencies --verbose to the same command. ' +
      `Where to record a reviewed finding: ${docs}`;
    // What the gates step writes for it on a push event: its own words, no flags.
    const nextStepSummary =
      `next-step: dependencies (dep-guard) blocked. Full report: the SARIF log this action wrote. Where to record a reviewed finding: ${docs}`;
    const nothing = 'nothing-scanned: 1 gate(s) reported 0 files scanned';
    for (const trustBase of [false, true]) {
      // dep-guard blocked, vault-guard ran clean on 0 files: both kinds of line in one report.
      const run = blockedRun(trustBase);
      expect(run.exitCode).toBe(1);
      expect(verdictToken(run, false)).toBe('blocked (2)');
      expect(nextStepLines(run)).toEqual([nextStep]);
      expect(nothingScannedLines(run)).toEqual([nothing]);
      const text = report(run);
      const lines = text.split('\n');

      // The report: the pointer (or the last finding), the next-step line,
      // the nothing-scanned line, then the count line.
      const at = lines.indexOf(nextStep);
      expect(lines[at - 1]).toMatch(trustBase ? /^control-changes: / : /^finding: BLOCKING /);
      expect(lines.slice(at, at + 3)).toEqual([nextStep, nothing, 'conductor run: 2 gate(s), 2 finding(s)']);
      expect(lines.filter((line) => line.startsWith('next-step: ') || line.startsWith('nothing-scanned: '))).toHaveLength(2);

      const gates = gateSummaryLines(run);
      const findings = lines.filter((line) => /^(findings: |finding: BLOCKING )/.test(line));

      // The step summary: both lines handled, the nothing-scanned line copied
      // above the gate rows, the next-step line written in the step's own
      // words under the findings, and the control changes still read.
      const summary = summaryWith(gatesScript, text, run.exitCode);
      for (const line of [...gates, ...findings]) {
        expect(summary).toContain(`${line}\n`);
      }
      expect(summary).toContain(`${nothing}\n`);
      expect(summary).toContain(`${nextStepSummary}\n`);
      expect(summary).not.toContain('add --gate');
      expect(summary.indexOf(nothing)).toBeLessThan(summary.indexOf('gates:'));
      expect(summary.indexOf(nextStepSummary)).toBeGreaterThan(summary.lastIndexOf('finding: BLOCKING '));
      expect(summary).not.toContain('could not be read');
      if (trustBase) {
        expect(summary).toMatch(/control changes:\n\n```text\npull-request mode: rules from origin\/main\. 1 control change\(s\) proposed/);
        expect(summary).not.toContain('missing from the report');
      }

      // The comment: the lead carries the nothing-scanned line, not the
      // next-step line, which stays in the full report under it.
      const head = poster.headBlock(text);
      expect(head?.token).toBe('blocked (2)');
      expect(head?.runLevel).toEqual([nothing]);
      expect(head?.gates).toEqual(gates);
      expect(head?.findings).toEqual(findings);
      const body = poster.buildCommentBody(text);
      const lead = body.slice(0, body.indexOf('<details'));
      expect(lead).toContain(`\n${nothing}\n`);
      expect(lead).not.toContain('next-step: ');
      expect(body.slice(body.indexOf('<summary>Full report</summary>'))).toContain(`\n${nextStep}\n${nothing}\n`);

      // The v1.1.0 readers stop at the next-step line, every gate row and finding read.
      const oldSummary = summaryWith(oldGatesScript, text, run.exitCode);
      for (const line of [...gates, ...findings]) {
        expect(oldSummary).toContain(`${line}\n`);
      }
      expect(oldSummary).not.toContain('next-step');
      expect(oldSummary).not.toContain('nothing-scanned');
      expect(oldPoster.headBlock(text)?.gates).toEqual(gates);
      expect(oldPoster.headBlock(text)?.findings).toEqual(findings);

      // In the other order neither line is where its reader looks: the
      // nothing-scanned line is not directly above the count line, and a
      // next-step line under a nothing-scanned line ends the scan.
      const swapped = [...lines.slice(0, at), nothing, nextStep, ...lines.slice(at + 2)].join('\n');
      const swappedSummary = summaryWith(gatesScript, swapped, run.exitCode);
      expect(swappedSummary).not.toContain('nothing-scanned');
      expect(swappedSummary).not.toContain('next-step');
      expect(poster.headBlock(swapped)?.runLevel).toEqual([]);
    }
  });

  it('would have lost the gate rows and findings with the line where this pull request first put it', async () => {
    const oldPoster = (await import(new URL('./fixtures/action-v1.1.0/pr-comment.mjs', import.meta.url).href)) as {
      headBlock: (text: string) => { gates: string[] } | null;
      buildCommentBody: (text: string) => string;
    };
    const run = blockedRun(false);
    const lines = report(run).split('\n');
    const nothing = 'nothing-scanned: 1 gate(s) reported 0 files scanned';
    const third = [...lines.slice(0, 2), nothing, ...lines.slice(2).filter((line) => line !== nothing)].join('\n');
    const summary = summaryWith(oldGatesScript, third, run.exitCode);
    expect(summary).not.toContain('gate dependencies');
    expect(oldPoster.headBlock(third)?.gates).toEqual([]);
    expect(oldPoster.buildCommentBody(third)).not.toContain('<details');
  });
});

describe('the pre-commit hook on a commit with nothing staged', () => {
  const CLI = path.join(ROOT, 'dist', 'cli.js');

  /** A repository with the two-gate policy committed, the stub gates, and the hook installed by the real CLI. */
  function hookedRepo(): { repo: string; env: NodeJS.ProcessEnv } {
    const repo = repoWithNothingStaged();
    const bin = stubs(0);
    shimGit(bin);
    const env = childEnv([bin, '/bin', '/usr/bin'].join(path.delimiter));
    writeFileSync(
      path.join(repo, POLICY_FILE_NAME),
      ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', '  secrets:', '    product: vault-guard', ''].join('\n')
    );
    execFileSync('git', ['add', POLICY_FILE_NAME], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '--quiet', '-m', 'policy'], {
      cwd: repo,
    });
    // Recorded from a copy of this node the test user owns: the hook does
    // not use a node under a world-writable directory without the sticky
    // bit (issue 242), which is where a hosted runner's tool cache keeps it.
    const installed = spawnSync(privateNode(), [CLI, 'init', '--hook'], { cwd: repo, encoding: 'utf8', env });
    expect(installed.status).toBe(0);
    return { repo, env };
  }

  it.each([
    // A new message on --amend: amending with --no-edit in the same second
    // as the original commit rebuilds the identical commit id, so the id
    // alone cannot show that the commit landed.
    ['--allow-empty', ['commit', '--allow-empty', '-m', 'empty']],
    ['--amend', ['commit', '--amend', '-m', 'amended']],
  ])('prints the one nothing-staged line and the gate log lines on git commit %s, and the commit lands', (_label, args) => {
    const { repo, env } = hookedRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
    const commit = spawnSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
    expect(commit.status).toBe(0);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' })).not.toBe(before);
    expect(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: repo, encoding: 'utf8' }).trim()).toBe(args[args.length - 1]);
    // Everything the hook printed: the one report line and the two job log
    // lines, in whatever order the two streams arrive. Three lines, not 17.
    const said = `${commit.stdout}${commit.stderr}`.split('\n').filter((line) => line.startsWith('conductor'));
    expect(said.sort()).toEqual([
      'conductor: gate dependencies (dep-guard 9.9.9): ok, nothing scanned, exit 0',
      'conductor: gate secrets (vault-guard 9.9.9): ok, nothing scanned, exit 0',
      'conductor: nothing staged, so nothing was scanned. 2 gate(s) ran: dependencies (dep-guard), ' +
        'secrets (vault-guard). Exit 0. Re-run with --verbose for the full report.',
    ]);
    expect(`${commit.stdout}${commit.stderr}`).not.toMatch(/verdict-token|^gate /m);
    expect(`${commit.stdout}${commit.stderr}`).not.toMatch(/clean, nothing blocked/);
  });

  it('gives the full report with the nothing-checked token under --verbose and in --text-report', () => {
    const { repo, env } = hookedRepo();
    const verbose = spawnSync(process.execPath, [CLI, 'run', '--staged', '--verbose'], { cwd: repo, encoding: 'utf8', env });
    expect(verbose.status).toBe(0);
    expect(verbose.stdout.split('\n')[1]).toBe('verdict-token: nothing-checked');
    expect(verbose.stdout).toContain(
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan\n'
    );

    const file = path.join(tempDir(), 'report.txt');
    const sarif = spawnSync(process.execPath, [CLI, 'run', '--staged', '--format', 'sarif', '--text-report', file], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
    expect(sarif.status).toBe(0);
    // The whole report, not the one nothing-staged line: version and token,
    // both gate rows, the nothing-scanned line, the count line, each gate's
    // note, and the closing verdict sentence last.
    const copied = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(copied[0]).toMatch(/^conductor \d+\.\d+\.\d+/);
    expect(copied.slice(1, 6)).toEqual([
      'verdict-token: nothing-checked',
      'gate dependencies (dep-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing',
      'gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking, checked nothing',
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan',
      'conductor run: 2 gate(s), 0 finding(s)',
    ]);
    expect(copied.filter((line) => line.startsWith('  ! conductor/nothing-scanned: nothing is staged, so '))).toHaveLength(2);
    expect(copied.at(-1)).toBe(
      'verdict: exit 0, nothing was checked: dependencies ran with --staged and nothing is staged; ' +
        'secrets ran with --staged and nothing is staged.'
    );
    expect(copied.join('\n')).not.toContain('Re-run with --verbose for the full report');
  });
});

afterAll(() => {
  removePrivateNode();
});
