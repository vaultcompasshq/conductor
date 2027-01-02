import { afterEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync, readdirSync, realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { policyForRun } from '../src/cli.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import {
  CLEAN_DEP_GUARD,
  CLEAN_INTENT_GUARD,
  CLEAN_VAULT_GUARD,
  stubGate,
} from './helpers/stub-gate.js';

const CONDUCTOR_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONDUCTOR_CLI = path.join(CONDUCTOR_ROOT, 'dist', 'cli.js');

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-cli-'));
  temps.push(dir);
  return dir;
}

const ALL_THREE_POLICY = [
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

function repoWithPolicy(policy = ALL_THREE_POLICY): string {
  const dir = tempDir();
  spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });
  writeFileSync(path.join(dir, '.guardrails.yaml'), policy);
  return dir;
}

/**
 * Stages one ordinary file, so a `run --staged` has a staged set to scan. A
 * run with nothing staged is not a clean pass: it says nothing was scanned
 * (conductor/nothing-scanned, tests/nothing-scanned.test.ts).
 */
function stageOneFile(repo: string): string {
  writeFileSync(path.join(repo, 'staged.txt'), 'staged\n');
  spawnSync('git', ['add', 'staged.txt'], { cwd: repo });
  return repo;
}

function runCli(
  cwd: string,
  args: string[],
  pathValue: string,
  options: { git?: boolean; env?: Record<string, string> } = {}
) {
  // Every run gets git on its controlled PATH, because the CLI needs git to
  // find the working-tree root and this file replaces PATH wholesale. One
  // test asks for it back off, which is the case that used to be invisible.
  if (options.git !== false) {
    shimGit(pathValue);
  }
  const result = spawnSync(process.execPath, [CONDUCTOR_CLI, ...args], {
    cwd,
    encoding: 'utf8',
    // `options.env` opts a variable BACK IN over childEnv()'s own scrubbing
    // (see helpers/child-env.ts): a test that deliberately drives the
    // pull-request path names GITHUB_BASE_REF here rather than reverting to
    // spreading process.env directly, which is the leak childEnv exists to
    // prevent.
    env: { ...childEnv(pathValue), ...(options.env ?? {}) },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

// A stack frame as Node prints it: whitespace, "at ", then an identifier or
// a path. Matching "at " alone would fire on ordinary prose.
const STACK_FRAME = /^\s+at\s+\S+/m;

describe('the CLI never prints a stack trace for a gate failure', () => {
  const DRIFTED = JSON.stringify({
    findings: [null],
    suppressed: 0,
    ignored: 0,
    run: { failOn: 'medium', blockingMatches: 0, diagnostics: [] },
    exitCode: 0,
  });

  it('reports a drifted gate output as exit 2 with no stack frames', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: DRIFTED, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stdout).not.toMatch(STACK_FRAME);
    expect(result.stdout).toMatch(/conductor\/gate-output-unparseable/);
    // And the other two gates still reported.
    expect(result.stdout).toMatch(/vault-guard/);
    expect(result.stdout).toMatch(/intent-guard/);
  });

  it('prints no stack frames when a gate exits with its could-not-run code', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: '', stderr: 'corpus unreadable', exit: 2 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stdout).not.toMatch(STACK_FRAME);
  });

  it('prints no stack frames when a gate binary is missing', () => {
    const repo = repoWithPolicy();

    const result = runCli(repo, ['run', '--staged'], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stdout).not.toMatch(STACK_FRAME);
    expect(result.stdout).toMatch(/conductor\/gate-missing/);
  });

  it('prints a one-line message and no stack for a policy file that will not parse', () => {
    const repo = repoWithPolicy('version: 1\ngates:\n  nonsense:\n    product: dep-guard\n');

    const result = runCli(repo, ['run'], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stderr).toMatch(/nonsense/);
  });

  it('prints a one-line message and no stack when there is no policy file at all', () => {
    const dir = tempDir();
    spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });

    const result = runCli(dir, ['run'], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stderr).toMatch(/conductor init/);
  });

  it('keeps the SARIF output parseable when a gate could not run', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: DRIFTED, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged', '--format', 'sarif'], bin);

    expect(result.status).toBe(2);
    const log = JSON.parse(result.stdout) as {
      runs: Array<{ tool: { driver: { name: string } }; results: Array<{ ruleId: string }> }>;
    };
    const umbrella = log.runs.find((run) => run.tool.driver.name === 'conductor');
    expect(umbrella?.results.map((entry) => entry.ruleId)).toContain(
      'conductor/gate-output-unparseable'
    );
  });
});

describe('conductor run --stage', () => {
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('runs the commit gates and defers the intent gate at --stage commit', () => {
    const result = runCli(
      repoWithPolicy(),
      ['run', '--staged', '--stage', 'commit', '--verbose'],
      allThreeStubbed()
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/dep-guard/);
    expect(result.stdout).toMatch(/vault-guard/);
    expect(result.stdout).toMatch(/deferred\s+intent/);
    expect(result.stdout).toMatch(/stage ci/);
  });

  it('runs every gate at --stage ci', () => {
    const result = runCli(
      repoWithPolicy(),
      ['run', '--staged', '--stage', 'ci', '--verbose'],
      allThreeStubbed()
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^conductor run: 3 gate\(s\)/m);
    expect(result.stdout).not.toMatch(/deferred/);
  });

  it('runs every gate with no --stage at all, exactly as v0.1 did', () => {
    const result = runCli(repoWithPolicy(), ['run', '--staged', '--verbose'], allThreeStubbed());

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^conductor run: 3 gate\(s\)/m);
    expect(result.stdout).not.toMatch(/deferred/);
  });

  it('refuses an unknown stage with exit 2 rather than quietly running everything', () => {
    // The dangerous failure is the silent one: a typo in a CI file that
    // makes the job run every gate, or none, and say nothing about it.
    const result = runCli(
      repoWithPolicy(),
      ['run', '--staged', '--stage', 'nightly'],
      allThreeStubbed()
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/nightly/);
    expect(result.stderr).toMatch(/commit, push, ci/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    // Nothing ran.
    expect(result.stdout).toBe('');
  });

  it('names the deferred gate in the SARIF log rather than dropping it', () => {
    const result = runCli(
      repoWithPolicy(),
      ['run', '--staged', '--stage', 'commit', '--format', 'sarif'],
      allThreeStubbed()
    );

    const log = JSON.parse(result.stdout) as {
      runs: Array<{
        tool: { driver: { name: string } };
        invocations?: Array<{
          toolExecutionNotifications: Array<{ descriptor: { id: string } }>;
        }>;
      }>;
    };
    const umbrella = log.runs.find((run) => run.tool.driver.name === 'conductor');
    expect(
      umbrella?.invocations?.[0].toolExecutionNotifications.map((entry) => entry.descriptor.id)
    ).toContain('conductor/gate-deferred');
    // And the gate that did not run got no run of its own.
    expect(log.runs.map((run) => run.tool.driver.name)).not.toContain('intent-guard');
  });
});

describe('a clean run through the CLI', () => {
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('prints one line, not a screenful, when nothing was found', () => {
    const result = runCli(stageOneFile(repoWithPolicy()), ['run', '--staged'], allThreeStubbed());

    expect(result.status).toBe(0);
    expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
    expect(result.stdout).toMatch(/clean, nothing blocked/);
    expect(result.stdout).toMatch(/dependencies/);
    expect(result.stdout).toMatch(/secrets/);
    expect(result.stdout).toMatch(/intent/);
    expect(result.stdout).toMatch(/--verbose/);
  });

  it('prints the full report, not the clean line, when nothing is staged, and still exits 0', () => {
    const result = runCli(repoWithPolicy(), ['run', '--staged'], allThreeStubbed());

    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/clean, nothing blocked/);
    const lines = result.stdout.trimEnd().split('\n');
    // vault-guard's stub says it scanned a file and the intent gate has its
    // own words, so only dep-guard is on the line, and the token stays pass.
    expect(lines[1]).toBe('verdict-token: pass');
    expect(lines[2]).toMatch(/^gate dependencies \(dep-guard 9\.9\.9\): ran, exit 0, 0 blocking, checked nothing$/);
    // Last in the head block, directly above the count line (an Action of
    // 1.1.0 stops reading at it there and loses nothing).
    const nothingAt = lines.indexOf(
      'nothing-scanned: nothing is staged, so 1 gate(s) run on the staged set had nothing to scan'
    );
    expect(nothingAt).toBeGreaterThan(2);
    expect(lines[nothingAt - 1]).toMatch(/^gate /);
    expect(lines[nothingAt + 1]).toMatch(/^conductor run: \d+ gate\(s\), \d+ finding\(s\)$/);
    expect(lines.at(-1)).toBe(
      'verdict: exit 0, no gate blocked, but not every enabled gate checked something: ' +
        'dependencies ran with --staged and nothing is staged.'
    );
    expect(result.stderr).toContain('conductor: gate dependencies (dep-guard 9.9.9): ok, nothing scanned, exit 0');
  });

  it('prints the full report under --verbose', () => {
    const result = runCli(repoWithPolicy(), ['run', '--staged', '--verbose'], allThreeStubbed());

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^conductor run: 3 gate\(s\)/m);
    expect(result.stdout).toMatch(/^verdict: exit 0/m);
  });

  it('leaves the SARIF log alone, with or without --verbose', () => {
    const bin = allThreeStubbed();
    const quiet = runCli(repoWithPolicy(), ['run', '--staged', '--format', 'sarif'], bin);
    const loud = runCli(
      repoWithPolicy(),
      ['run', '--staged', '--format', 'sarif', '--verbose'],
      bin
    );

    expect(quiet.stdout).toBe(loud.stdout);
    expect(quiet.stdout.trimEnd().split('\n').length).toBeGreaterThan(1);
  });
});

describe('conductor run --help', () => {
  it('ends with an Examples: section', () => {
    // No repository and no policy file: help is printed before anything is
    // read, so a bare temporary directory is enough.
    const result = runCli(tempDir(), ['run', '--help'], tempDir());

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Examples:');
    // After the option list, not before it.
    expect(result.stdout.indexOf('Examples:')).toBeGreaterThan(result.stdout.indexOf('--project <dir>'));
    expect(result.stdout).toContain('conductor run --staged --stage commit');
  });
});

describe('conductor run --output', () => {
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('writes the report to the file instead of to stdout', () => {
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', target],
      allThreeStubbed()
    );

    expect(result.status).toBe(0);
    const log = JSON.parse(readFileSync(target, 'utf8')) as { version: string };
    expect(log.version).toBe('2.1.0');
    expect(result.stdout).not.toMatch(/"version": "2\.1\.0"/);
  });

  it('still says on stdout that it ran and where the report went', () => {
    // A CI job whose only output is an uploaded artifact reads as a job that
    // did nothing. One line keeps the log honest.
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', target],
      allThreeStubbed()
    );

    expect(result.stdout).toContain(target);
  });

  it('keeps the exit code the run earned', () => {
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', target],
      tempDir()
    );

    expect(result.status).toBe(2);
  });

  it('reports an unwritable path as a run that could not be carried out', () => {
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'no-such-directory', 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', target],
      allThreeStubbed()
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/conductor\.sarif/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  // Issue #46: refusedTrustBase fills result.gates and result.findings with
  // one couldNotRun outcome PER ENABLED GATE, so the job-log line used to
  // read "N gate(s), N finding(s)" on a run where the trust base was refused
  // and nothing ran at all -- indistinguishable, on the log alone, from an
  // ordinary run that found N real findings.
  it('prints a normal run\'s count unchanged, exactly as before', () => {
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', target],
      allThreeStubbed()
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `conductor run: 3 gate(s), 0 finding(s); verdict-token pass; sarif report written to ${target}\n`
    );
  });

  it('prints the refusal, and no finding count, when the trust base was refused and no gate ran', () => {
    const repo = repoWithPolicy();
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'origin/nope', '--format', 'sarif', '--output', target],
      allThreeStubbed()
    );

    expect(result.status).toBe(2);
    // "refused the trust base", and the gate's own refusal detail (which
    // already says "Nothing was checked" as part of its own sentence, see
    // trust-base.ts's refuseTrustBaseRef) -- said ONCE, not the phrase
    // repeated by a redundant lead-in, and never a bare count that implies
    // gates ran.
    expect(result.stdout).toMatch(/^conductor run: refused the trust base "origin\/nope": /);
    expect(result.stdout).toMatch(/does not resolve to a commit/);
    const occurrences = result.stdout.match(/Nothing was checked/g) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(result.stdout).not.toMatch(/\d+ gate\(s\), \d+ finding\(s\)/);
    // No period sitting directly before the "; sarif report written to..."
    // separator cli.ts joins this line with.
    expect(result.stdout).not.toMatch(/\.;/);
    expect(result.stdout).toContain(target);
  });
});

describe('conductor run from a subdirectory', () => {
  // The umbrella anchors everything at the working-tree root as reported by
  // git, so a run from a subdirectory behaves exactly like a run from the top.
  // Nothing pinned that: repoRoot falls back to the working directory when git
  // cannot answer, so a regression would degrade quietly into a policy file
  // nobody can find. The hook's equivalent rule is pinned at
  // tests/init.test.ts:1546; this is the CLI's half.
  // This suite replaces PATH wholesale so the gates resolve to stubs, which
  // also takes git away from the spawned CLI. That used to matter only here,
  // because repoRoot fell back to the working directory and everywhere else
  // the working directory IS the root; the shim it needed has since moved
  // into runCli, so every test in this file gets git and a run without it
  // says so rather than guessing.
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('finds the policy file at the root and reports exactly what a run from the top does', () => {
    const repo = repoWithPolicy();
    const nested = path.join(repo, 'packages', 'app');
    mkdirSync(nested, { recursive: true });
    const bin = allThreeStubbed();
    const fromRoot = path.join(tempDir(), 'root.sarif');
    const fromNested = path.join(tempDir(), 'nested.sarif');

    const rootRun = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', fromRoot],
      bin
    );
    const nestedRun = runCli(
      nested,
      ['run', '--staged', '--format', 'sarif', '--output', fromNested],
      bin
    );

    expect(rootRun.status).toBe(0);
    // Two levels down, so a fix that only walked up one would still fail here.
    expect(nestedRun.status).toBe(0);
    // The failure this guards against: anchoring at the subdirectory means no
    // policy file, which is exit 2 and a message telling the user to run init.
    expect(nestedRun.stderr).not.toMatch(/conductor init/);

    const report = JSON.parse(readFileSync(fromNested, 'utf8')) as {
      runs: Array<{ tool: { driver: { name: string } } }>;
    };
    const tools = report.runs.map((run) => run.tool.driver.name);
    expect(tools).toContain('dep-guard');
    expect(tools).toContain('vault-guard');
    expect(tools).toContain('intent-guard');

    expect(readFileSync(fromNested, 'utf8')).toBe(readFileSync(fromRoot, 'utf8'));
    // And nothing was anchored at the subdirectory on the way.
    expect(existsSync(path.join(nested, '.guardrails.yaml'))).toBe(false);
  });
});

describe('conductor run --project (issue #55)', () => {
  // dep-guard, vault-guard and intent-guard each take a path or --project, so
  // a script can point them at a repository without a cd compound. conductor
  // had nothing until this flag: the only way to run it against a directory
  // was to change into it first. --project resolves exactly the way the
  // working directory already does, repoRoot's own git rev-parse
  // --show-toplevel, so a script gets the same anchoring "conductor run"
  // from inside the repository always had.
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('runs against the named repository from an unrelated cwd, matching a run from inside it', () => {
    // Mutation this catches: --project not read at all (or read and ignored)
    // leaves the CLI resolving the repository root from its own cwd, which
    // is an unrelated empty directory here with no .guardrails.yaml, so the
    // run would fail with "no policy file, run conductor init" instead of
    // matching the in-repo run byte for byte.
    const repo = repoWithPolicy();
    const bin = allThreeStubbed();
    const elsewhere = tempDir();
    const fromInside = path.join(tempDir(), 'inside.sarif');
    const fromProject = path.join(tempDir(), 'project.sarif');

    const inside = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', fromInside], bin);
    const viaProject = runCli(
      elsewhere,
      ['run', '--staged', '--format', 'sarif', '--output', fromProject, '--project', repo],
      bin
    );

    expect(inside.status).toBe(0);
    expect(viaProject.status).toBe(0);
    expect(readFileSync(fromProject, 'utf8')).toBe(readFileSync(fromInside, 'utf8'));
    // Nothing was written into the unrelated cwd on the way.
    expect(existsSync(path.join(elsewhere, '.guardrails.yaml'))).toBe(false);
  });

  it('resolves --project at a subdirectory to the repository top level', () => {
    // Mutation this catches: passing the given directory straight to
    // loadPolicy/runAll without discovering its git top level, which would
    // fail to find .guardrails.yaml one level down from a subdirectory.
    const repo = repoWithPolicy();
    const nested = path.join(repo, 'packages', 'app');
    mkdirSync(nested, { recursive: true });
    const bin = allThreeStubbed();

    const result = runCli(tempDir(), ['run', '--staged', '--project', nested], bin);

    expect(result.status).toBe(0);
    expect(result.stderr).not.toMatch(/conductor init/);
  });

  it('resolves a relative --project against the cwd it was invoked from', () => {
    // Mutation this catches: resolving the given value against
    // process.cwd() of the umbrella's own package instead of against the
    // cwd the CLI was actually invoked from, or not resolving a relative
    // value at all and treating it as absolute (ENOENT).
    const repo = repoWithPolicy();
    const parent = path.dirname(repo);
    const relative = path.relative(parent, repo);
    const bin = allThreeStubbed();

    const result = runCli(parent, ['run', '--staged', '--project', relative], bin);

    expect(result.status).toBe(0);
  });

  it('exits 2 naming the path when --project does not exist', () => {
    const bin = allThreeStubbed();
    const missing = path.join(tempDir(), 'does-not-exist');

    const result = runCli(tempDir(), ['run', '--staged', '--project', missing], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(missing);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  it('exits 2 naming the path when --project names a file, not a directory', () => {
    const bin = allThreeStubbed();
    const dir = tempDir();
    const file = path.join(dir, 'not-a-directory');
    writeFileSync(file, 'x');

    const result = runCli(tempDir(), ['run', '--staged', '--project', file], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(file);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  it('exits 2 naming the path when --project is outside any git repository', () => {
    const bin = allThreeStubbed();
    const outside = tempDir();

    const result = runCli(tempDir(), ['run', '--staged', '--project', outside], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a git repository/);
    expect(result.stderr).toContain(outside);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  it('names --project a git directory rather than "not a git repository" when it points at .git', () => {
    // Mutation this catches: repoRoot's single generic "not a git
    // repository" message, which is technically true of a .git directory
    // (git rev-parse --show-toplevel refuses there too, "must be run in a
    // work tree") but sends the reader to the wrong fix -- there IS a
    // repository, it is one level up.
    const bin = allThreeStubbed();
    const repo = repoWithPolicy();
    const gitDir = path.join(repo, '.git');

    const result = runCli(tempDir(), ['run', '--staged', '--project', gitDir], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/git directory, not a working tree/);
    expect(result.stderr).toContain(gitDir);
    expect(result.stderr).not.toMatch(/not a git repository/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });
});

describe('conductor init --project (issue #55)', () => {
  function gitRepo(): string {
    const dir = tempDir();
    spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });
    return dir;
  }

  it('writes the policy file and manifest into the named repository, not the cwd', () => {
    // Mutation this catches: init reading process.cwd() directly instead of
    // the resolved --project root, which would write .guardrails.yaml and
    // the manifest into the unrelated directory the command was run from.
    const repo = gitRepo();
    const elsewhere = tempDir();

    const result = runCli(elsewhere, ['init', '--project', repo], tempDir());

    expect(result.status).toBe(0);
    expect(existsSync(path.join(repo, '.guardrails.yaml'))).toBe(true);
    expect(existsSync(path.join(repo, '.guardrails', 'manifest.json'))).toBe(true);
    expect(existsSync(path.join(elsewhere, '.guardrails.yaml'))).toBe(false);
  });

  it('writes the same pre-commit hook a plain init writes, --project only moves where', () => {
    const withoutProject = gitRepo();
    const withProject = gitRepo();
    const elsewhere = tempDir();

    // A gate to run at commit, or the hook is refused.
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });

    const first = runCli(withoutProject, ['init', '--hook'], bin);
    const second = runCli(elsewhere, ['init', '--hook', '--project', withProject], bin);

    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    const hookPath = (repo: string) => path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(existsSync(hookPath(withProject))).toBe(true);
    expect(readFileSync(hookPath(withProject), 'utf8')).toBe(readFileSync(hookPath(withoutProject), 'utf8'));
  });

  it('exits 2 and still writes the policy file when only the hook is refused (issue 206)', () => {
    const repo = gitRepo();
    const shared = tempDir();
    spawnSync('git', ['config', 'core.hooksPath', shared], { cwd: repo });
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });

    const result = runCli(repo, ['init', '--hook'], bin);

    // The exit code stays a refusal: the hook the command was asked for is
    // not there. The policy file is, and the message says both.
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^conductor init: wrote everything except the pre-commit hook, which was refused\.$/m);
    expect(result.stderr).toMatch(/hooks-path-outside-repository/);
    expect(result.stderr).not.toMatch(/no-commit-stage-gate/);
    expect(existsSync(path.join(repo, '.guardrails.yaml'))).toBe(true);
    expect(existsSync(path.join(shared, 'pre-commit'))).toBe(false);
  });

  it('exits 2 naming the path when --project is not inside a git repository', () => {
    const outside = tempDir();

    const result = runCli(tempDir(), ['init', '--project', outside], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(outside);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  it('--revert --project finds the manifest in the named repository, not the cwd', () => {
    // Mutation this catches: --revert reading the manifest from the cwd
    // instead of the resolved --project root, which would report
    // no-manifest for a repository that has one.
    const repo = gitRepo();
    const elsewhere = tempDir();

    const init = runCli(elsewhere, ['init', '--project', repo], tempDir());
    expect(init.status).toBe(0);
    expect(existsSync(path.join(repo, '.guardrails.yaml'))).toBe(true);

    const revert = runCli(elsewhere, ['init', '--revert', '--project', repo], tempDir());

    expect(revert.status).toBe(0);
    expect(existsSync(path.join(repo, '.guardrails.yaml'))).toBe(false);
  });
});

describe('conductor init without --project (regression guard, issue #55)', () => {
  // A fix round found that resolveProjectRoot(cwd, undefined) is
  // repoRoot(cwd), which THROWS on a non-repository, while planInit and
  // revertInit REPORT one as a structured conflict and return it. Calling
  // resolveProjectRoot unconditionally at the top of init's action -- an
  // earlier draft of this feature did exactly that -- made a plain
  // "conductor init" (and "init --revert") outside a repository throw a
  // differently-worded, JSON-less error instead of main's own conflict
  // shape, and separately changed the CHECK ORDER: planInit refuses --adopt
  // or --force without --hook BEFORE it asks whether it is in a repository
  // at all, and the unconditional resolver asked the repository question
  // first. These pin the exact JSON body and conflict reason, not just the
  // exit code, because the exit code was 2 either way and would not have
  // caught either regression.
  it('reports the structured not-a-git-repository conflict outside a repository, as on main', () => {
    const outside = tempDir();

    const result = runCli(outside, ['init', '--json'], tempDir());

    expect(result.status).toBe(2);
    const parsed = JSON.parse(result.stdout) as {
      ok: boolean;
      conflicts: Array<{ path: string; reason: string }>;
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.conflicts).toHaveLength(1);
    expect(parsed.conflicts[0]?.reason).toBe('not-a-git-repository');
    expect(result.stderr).toBe('');
  });

  it('reports the structured not-a-git-repository conflict on --revert outside a repository, as on main', () => {
    const outside = tempDir();

    const result = runCli(outside, ['init', '--revert', '--json'], tempDir());

    expect(result.status).toBe(2);
    const parsed = JSON.parse(result.stdout) as {
      ok: boolean;
      conflicts: Array<{ path: string; reason: string }>;
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.conflicts).toHaveLength(1);
    expect(parsed.conflicts[0]?.reason).toBe('not-a-git-repository');
    expect(result.stderr).toBe('');
  });

  it('reports flag-requires-hook for --adopt without --hook outside a repository, not not-a-git-repository', () => {
    const outside = tempDir();

    const result = runCli(outside, ['init', '--adopt', '--json'], tempDir());

    expect(result.status).toBe(2);
    const parsed = JSON.parse(result.stdout) as {
      ok: boolean;
      conflicts: Array<{ path: string; reason: string }>;
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.conflicts).toHaveLength(1);
    expect(parsed.conflicts[0]?.reason).toBe('flag-requires-hook');
    expect(result.stderr).toBe('');
  });
});

describe('a gate with enforce: false', () => {
  const BLOCKING_VAULT_GUARD = JSON.stringify({
    version: '1',
    scannedAt: '2026-09-02T00:00:00.000Z',
    summary: { files: 1, secrets: 1 },
    run: {
      duration_ms: 1,
      files_scanned: 1,
      bytes_scanned: 40,
      patterns_active: 59,
      diagnostics_count: 0,
      fail_on: 'medium',
      blocking_matches: 1,
    },
    // The match shape is the one captured from vault-guard 1.4.2 in
    // tests/fixtures, not an invented one.
    results: [
      {
        file: 'src/config.js',
        matches: [
          {
            type: 'github-token',
            severity: 'critical',
            line: 2,
            column: 22,
            offset: 93,
            value: 'ghp_...(40c)',
            fingerprint: '85ce78fecbada885e18040c4ef1299a29367a1d2eec35fec239ab556a0172c79',
          },
        ],
      },
    ],
  });

  const SECRETS_UNENFORCED = [
    'version: 1',
    'gates:',
    '  secrets:',
    '    product: vault-guard',
    '    enforce: false',
    '',
  ].join('\n');

  it('exits 0 while the text report still shows the blocking findings', () => {
    const repo = repoWithPolicy(SECRETS_UNENFORCED);
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: BLOCKING_VAULT_GUARD, exit: 1 });

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(0);
    // The findings are not quieted to match the exit code.
    expect(result.stdout).toMatch(/BLOCKING/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    // And the green exit explains itself on the same screen.
    expect(result.stdout).toMatch(/not enforced/);
    expect(result.stdout).toMatch(/verdict: exit 0, but secrets blocked/);
  });

  it('keeps the findings at their own level in the SARIF log', () => {
    const repo = repoWithPolicy(SECRETS_UNENFORCED);
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: BLOCKING_VAULT_GUARD, exit: 1 });

    const result = runCli(repo, ['run', '--staged', '--format', 'sarif'], bin);

    expect(result.status).toBe(0);
    const log = JSON.parse(result.stdout) as {
      runs: Array<{
        tool: { driver: { name: string } };
        properties?: { enforced?: boolean };
        results: Array<{ ruleId: string; level: string; properties: { blocking: boolean } }>;
        invocations?: Array<{
          toolExecutionNotifications: Array<{ descriptor: { id: string } }>;
        }>;
      }>;
    };

    const gateRun = log.runs.find((run) => run.tool.driver.name === 'vault-guard');
    expect(gateRun?.properties?.enforced).toBe(false);
    expect(gateRun?.results[0].level).toBe('error');
    expect(gateRun?.results[0].properties.blocking).toBe(true);

    const umbrella = log.runs.find((run) => run.tool.driver.name === 'conductor');
    expect(
      umbrella?.invocations?.[0].toolExecutionNotifications.map((entry) => entry.descriptor.id)
    ).toContain('conductor/gate-not-enforced');
  });

  it('exits 0 with a note when an unenforced gate could not run at all', () => {
    // Enforced, this is exit 2: a gate that verified nothing is worse than
    // one that failed. Unenforced, it is a note, and the report has to say
    // out loud that nothing was checked.
    const repo = repoWithPolicy(SECRETS_UNENFORCED);

    const result = runCli(repo, ['run', '--staged'], tempDir());

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/DID NOT RUN/);
    expect(result.stdout).toMatch(/conductor\/gate-missing/);
    expect(result.stdout).toMatch(/not enforced/);
    expect(result.stdout).toMatch(/verdict: exit 0, but secrets could not run/);
  });

  it('still exits 2 for an enforced gate standing beside an unenforced broken one', () => {
    const repo = repoWithPolicy(
      [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '    enforce: false',
        '',
      ].join('\n')
    );
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: '', stderr: 'corpus unreadable', exit: 2 });

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(2);
  });
});

describe('a stage-deferred gate beside an unenforced blocking one', () => {
  it('runs neither into the exit code, and says why for each separately', () => {
    // The two mechanisms are different and must stay legible as different
    // ones: the intent gate did not run at all, and the secrets gate ran and
    // was overruled by the policy file.
    const repo = repoWithPolicy(
      [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        '    stage: commit',
        '    enforce: false',
        '  intent:',
        '    product: intent-guard',
        '    stage: ci',
        '',
      ].join('\n')
    );
    const bin = tempDir();
    stubGate(bin, 'vault-guard', {
      stdout: JSON.stringify({
        version: '1',
        summary: { files: 1, secrets: 1 },
        run: { fail_on: 'medium', blocking_matches: 1 },
        results: [
          {
            file: 'src/config.js',
            matches: [
              {
                type: 'github-token',
                severity: 'critical',
                line: 2,
                column: 22,
                offset: 93,
                value: 'ghp_...(40c)',
                fingerprint: '85ce78fecbada885e18040c4ef1299a29367a1d2eec35fec239ab556a0172c79',
              },
            ],
          },
        ],
      }),
      exit: 1,
    });
    // Deliberately not installed: a deferred gate's binary is never looked
    // for, so its absence must not be able to fail this run.
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged', '--stage', 'commit'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/deferred\s+intent/);
    expect(result.stdout).toMatch(/not enforced/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    // Never confused for each other.
    expect(result.stdout).not.toMatch(/conductor\/gate-missing/);
  });

  it('carries both facts into the SARIF log as separate notifications', () => {
    const repo = repoWithPolicy(
      [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        '    enforce: false',
        '  intent:',
        '    product: intent-guard',
        '',
      ].join('\n')
    );
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged', '--stage', 'commit', '--format', 'sarif'], bin);

    expect(result.status).toBe(0);
    const log = JSON.parse(result.stdout) as {
      runs: Array<{
        tool: { driver: { name: string } };
        invocations?: Array<{
          toolExecutionNotifications: Array<{ descriptor: { id: string } }>;
        }>;
      }>;
    };
    const umbrella = log.runs.find((run) => run.tool.driver.name === 'conductor');
    const ids =
      umbrella?.invocations?.[0].toolExecutionNotifications.map((entry) => entry.descriptor.id) ??
      [];
    expect(ids).toContain('conductor/gate-deferred');
    expect(ids).toContain('conductor/gate-not-enforced');
  });
});

describe('a gate-state reason alongside a budget violation', () => {
  // Both reasons come out of intent-guard in one array with nothing marking
  // which is which. Before the fix the unfrozen-contract reason appeared in
  // neither report.
  const BOTH = JSON.stringify({
    status: 'blocked',
    exitCode: 1,
    reasons: [
      'Intent contract exists but is not frozen by user. Approve and freeze before implementing.',
      'Budget soft_block: Changed 2 files, budget allows 1',
    ],
    contractFound: true,
    contractFrozen: false,
    budget: {
      ok: false,
      action: 'soft_block',
      violations: [
        {
          fingerprint: 'a12fc3e4',
          rule: 'max_files',
          severity: 'soft_block',
          message: 'Changed 2 files, budget allows 1',
          matched: ['a.js', 'b.js'],
        },
      ],
    },
  });

  function intentOnly(): { repo: string; bin: string } {
    const repo = repoWithPolicy(
      'version: 1\ngates:\n  intent:\n    product: intent-guard\n'
    );
    const bin = tempDir();
    stubGate(bin, 'intent-guard', { stdout: BOTH, exit: 1 });
    return { repo, bin };
  }

  it('names both in the text report', () => {
    const { repo, bin } = intentOnly();

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/intent-guard\/budget\.max_files/);
    expect(result.stdout).toMatch(/intent-guard\/gate-blocked/);
    expect(result.stdout).toMatch(/not frozen by user/);
  });

  it('names both in the SARIF log', () => {
    const { repo, bin } = intentOnly();

    const result = runCli(repo, ['run', '--staged', '--format', 'sarif'], bin);

    const log = JSON.parse(result.stdout) as {
      runs: Array<{ results: Array<{ ruleId: string; message: { text: string } }> }>;
    };
    const ruleIds = log.runs.flatMap((run) => run.results.map((entry) => entry.ruleId));
    expect(ruleIds).toContain('intent-guard/budget.max_files');
    expect(ruleIds).toContain('intent-guard/gate-blocked');

    const gateState = log.runs
      .flatMap((run) => run.results)
      .find((entry) => entry.ruleId === 'intent-guard/gate-blocked');
    expect(gateState?.message.text).toMatch(/not frozen by user/);
  });
});

describe('conductor run --advisory', () => {
  // A blocking finding, reused from the fixture above: intent-guard exits 1
  // with a real budget violation, which composes to EXIT_BLOCKED (1) without
  // the flag.
  const BLOCKED = JSON.stringify({
    status: 'blocked',
    exitCode: 1,
    reasons: ['Budget soft_block: Changed 2 files, budget allows 1'],
    contractFound: true,
    contractFrozen: true,
    budget: {
      ok: false,
      action: 'soft_block',
      violations: [
        {
          fingerprint: 'a12fc3e4',
          rule: 'max_files',
          severity: 'soft_block',
          message: 'Changed 2 files, budget allows 1',
          matched: ['a.js', 'b.js'],
        },
      ],
    },
  });

  function blockedRepo(): { repo: string; bin: string } {
    const repo = repoWithPolicy('version: 1\ngates:\n  intent:\n    product: intent-guard\n');
    const bin = tempDir();
    stubGate(bin, 'intent-guard', { stdout: BLOCKED, exit: 1 });
    return { repo, bin };
  }

  it(
    'maps a blocking run to exit 0 with the advisory wording, and pins the same run at exit 1 without the flag',
    () => {
      // The pinned pair the brief asks for. Mutation proof for the advisory
      // half: removing the exit-code mapping in cli.ts (or hard-coding it to
      // leave result.exitCode alone) turns "withAdvisory.status" red, since it
      // would then read 1. Mutation proof for the wording: deleting the
      // `advisory` option passed into renderText leaves the exit code mapped
      // but the verdict line silent about it, which turns the "advisory"
      // match red without touching the exit-code assertions.
      const { repo, bin } = blockedRepo();

      const withoutAdvisory = runCli(repo, ['run', '--staged'], bin);
      expect(withoutAdvisory.status).toBe(1);
      expect(withoutAdvisory.stdout.toLowerCase()).not.toMatch(/advisory/);

      const withAdvisory = runCli(repo, ['run', '--staged', '--advisory'], bin);
      expect(withAdvisory.status).toBe(0);
      expect(withAdvisory.stdout).toMatch(/BLOCKING/);
      expect(withAdvisory.stdout).toMatch(/verdict: exit 0/);
      expect(withAdvisory.stdout.toLowerCase()).toMatch(/advisory/);
      expect(withAdvisory.stdout).toMatch(/did not block/);
    }
  );

  it(
    'leaves a could-not-run gate at exit 2, the load-bearing case advisory must never touch',
    () => {
      // Mutation proof: mapping EXIT_COULD_NOT_RUN to 0 as well (for example
      // by testing only `Boolean(options.advisory)` and ignoring
      // result.exitCode) turns this red, because a missing gate binary would
      // then exit 0 with --advisory exactly as a real crash does today
      // (issue #36), which is precisely the failure this flag must not
      // reintroduce.
      const repo = repoWithPolicy('version: 1\ngates:\n  intent:\n    product: intent-guard\n');

      const result = runCli(repo, ['run', '--staged', '--advisory'], tempDir());

      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/conductor\/gate-missing/);
    }
  );
});

describe('conductor run --text-report (issue #85)', () => {
  const BLOCKED = JSON.stringify({
    status: 'blocked',
    exitCode: 1,
    reasons: ['Budget soft_block: Changed 2 files, budget allows 1'],
    contractFound: true,
    contractFrozen: true,
    budget: {
      ok: false,
      action: 'soft_block',
      violations: [
        {
          fingerprint: 'a12fc3e4',
          rule: 'max_files',
          severity: 'soft_block',
          message: 'Changed 2 files, budget allows 1',
          matched: ['a.js', 'b.js'],
        },
      ],
    },
  });
  const INTENT_ONLY = 'version: 1\ngates:\n  intent:\n    product: intent-guard\n';

  it('writes the SARIF log and the text report from ONE run, each gate spawned once', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    const argvLog = path.join(tempDir(), 'argv.log');
    writeFileSync(argvLog, '');
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, argvLog });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, argvLog });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, argvLog });
    const out = tempDir();
    const sarif = path.join(out, 'conductor.sarif');
    const text = path.join(out, 'report.txt');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', sarif, '--text-report', text, '--verbose'],
      bin
    );

    expect(result.status).toBe(0);
    expect((JSON.parse(readFileSync(sarif, 'utf8')) as { version: string }).version).toBe('2.1.0');
    const report = readFileSync(text, 'utf8').split('\n');
    expect(report[0]).toMatch(/^conductor \d/);
    expect(report[1]).toBe('verdict-token: pass');
    // One invocation per gate. A second run of the gates, which is what this
    // option exists to remove, would log every gate twice.
    const calls = readFileSync(argvLog, 'utf8').split('\n').filter((line) => line.length > 0);
    expect(calls).toHaveLength(3);
  });

  // Issue 142: read off a real run, so the exit code that decides whether a
  // gate completed is what decides whether its counts are carried.
  it("carries each completed gate's suppression counts in the log, and none for one that could not run", () => {
    const repo = stageOneFile(repoWithPolicy());
    const bin = tempDir();
    const vault = JSON.parse(CLEAN_VAULT_GUARD) as { run?: Record<string, unknown> };
    stubGate(bin, 'vault-guard', {
      stdout: JSON.stringify({
        ...vault,
        run: { ...vault.run, baseline_suppressed: 2, inline_suppressed: 3, config_ignored_files: 1 },
      }),
      exit: 0,
    });
    // A verdict-shaped body on exit 2: the counts in it describe a run
    // dep-guard itself says it could not complete.
    stubGate(bin, 'dep-guard', {
      stdout: JSON.stringify({ ...(JSON.parse(CLEAN_DEP_GUARD) as object), suppressed: 9, ignored: 9 }),
      exit: 2,
    });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    const out = tempDir();
    const sarif = path.join(out, 'conductor.sarif');
    const text = path.join(out, 'report.txt');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', sarif, '--text-report', text, '--verbose'],
      bin
    );

    expect(result.status).toBe(2);
    const runs = (
      JSON.parse(readFileSync(sarif, 'utf8')) as {
        runs: Array<{
          tool: { driver: { name: string } };
          properties?: { details?: Record<string, unknown> };
        }>;
      }
    ).runs;
    const details = (name: string) =>
      runs.find((run) => run.tool.driver.name === name)?.properties?.details;
    expect(details('vault-guard')?.suppressions).toEqual({ baseline: 2, inline: 3, ignoredFiles: 1 });
    expect(details('intent-guard')).toHaveProperty('suppressions', null);
    expect(runs.map((run) => run.tool.driver.name)).toContain('dep-guard');
    expect(details('dep-guard')).toBeUndefined();
    expect(readFileSync(text, 'utf8')).toMatch(/suppressed 2 {3}ignored not reported/);
  });

  it('writes what --format text would have rendered for the same result', () => {
    const { repo, bin } = (() => {
      const dir = repoWithPolicy(INTENT_ONLY);
      const binDir = tempDir();
      stubGate(binDir, 'intent-guard', { stdout: BLOCKED, exit: 1 });
      return { repo: dir, bin: binDir };
    })();
    const out = tempDir();
    const text = path.join(out, 'report.txt');

    const both = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', path.join(out, 's.sarif'), '--text-report', text, '--advisory'],
      bin
    );
    const plain = runCli(repo, ['run', '--staged', '--advisory'], bin);

    expect(both.status).toBe(0);
    // Equal but for the gate's own wall-clock time, which differs between
    // two separate runs (this test runs the gates twice on purpose).
    const withoutTiming = (body: string): string => body.replace(/\d+ms/g, 'Nms');
    expect(withoutTiming(readFileSync(text, 'utf8'))).toBe(withoutTiming(plain.stdout));
    expect(plain.stdout.split('\n')[1]).toMatch(/^verdict-token: advisory-blocked \(\d+\)$/);
  });

  it('keeps the exit code of the run, and the token agrees with it', () => {
    const repo = repoWithPolicy(INTENT_ONLY);
    const bin = tempDir();
    stubGate(bin, 'intent-guard', { stdout: BLOCKED, exit: 1 });
    const out = tempDir();
    const text = path.join(out, 'report.txt');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', path.join(out, 's.sarif'), '--text-report', text],
      bin
    );

    expect(result.status).toBe(1);
    expect(readFileSync(text, 'utf8').split('\n')[1]).toMatch(/^verdict-token: blocked \(\d+\)$/);
    expect(result.stdout).toMatch(/; verdict-token blocked \(\d+\); sarif report written to /);
  });

  // Issue 144: a blocked run's log said only "findings (N, N blocking)".
  it('names the findings in the job log when the report went to a file, and in the report head', () => {
    const repo = repoWithPolicy(INTENT_ONLY);
    const bin = tempDir();
    stubGate(bin, 'intent-guard', { stdout: BLOCKED, exit: 1 });
    const out = tempDir();
    const text = path.join(out, 'report.txt');

    const toFile = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', path.join(out, 's.sarif'), '--text-report', text],
      bin
    );
    const logged = toFile.stderr.split('\n').filter((line) => line.startsWith('conductor: finding'));
    expect(logged[0]).toMatch(/^conductor: findings: \d+ \(\d+ blocking\):$/);
    expect(logged.slice(1).every((line) => /^conductor: finding: (BLOCKING|report) intent-guard /.test(line))).toBe(true);
    expect(logged.length).toBeGreaterThan(1);
    const report = readFileSync(text, 'utf8').split('\n');
    expect(report[2]).toMatch(/^gate intent \(intent-guard [0-9.]+\): ran, exit 1, \d+ blocking$/);
    expect(report.slice(3, 3 + logged.length)).toEqual(logged.map((line) => line.replace(/^conductor: /, '')));

    // On stdout the report itself names them, so the log does not repeat it.
    const toStdout = runCli(repo, ['run', '--staged'], bin);
    expect(toStdout.stderr).not.toMatch(/^conductor: finding/m);
    expect(toStdout.stdout).toMatch(/^finding: (BLOCKING|report) intent-guard /m);
  });

  it('says could-not-run in the report and exits 2 when a gate is missing', () => {
    const repo = repoWithPolicy(INTENT_ONLY);
    const out = tempDir();
    const text = path.join(out, 'report.txt');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', path.join(out, 's.sarif'), '--text-report', text, '--advisory'],
      tempDir()
    );

    expect(result.status).toBe(2);
    expect(readFileSync(text, 'utf8').split('\n')[1]).toBe('verdict-token: could-not-run');
  });

  it('puts the token on the job-log line, and leaves the rest of the line as it was', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', target], bin);

    expect(result.stdout).toBe(
      `conductor run: 3 gate(s), 0 finding(s); verdict-token pass; sarif report written to ${target}\n`
    );
  });

  it('refuses --text-report with --format text, naming the reason, and writes nothing', () => {
    const repo = repoWithPolicy();
    const text = path.join(tempDir(), 'report.txt');

    const result = runCli(repo, ['run', '--staged', '--format', 'text', '--text-report', text], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/--text-report is only meaningful with --format sarif/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(existsSync(text)).toBe(false);
  });

  it('refuses --text-report when the format comes from the policy file as text', () => {
    const repo = repoWithPolicy(`${ALL_THREE_POLICY}report:\n  format: text\n`);
    const text = path.join(tempDir(), 'report.txt');

    const result = runCli(repo, ['run', '--staged', '--text-report', text], tempDir());

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/--text-report is only meaningful with --format sarif/);
  });

  it('leaves no text report behind when the SARIF write fails, so a red run never has a clean report on disk', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    const out = tempDir();
    const text = path.join(out, 'report.txt');

    const result = runCli(
      repo,
      [
        'run', '--staged', '--format', 'sarif', '--verbose',
        '--output', path.join(out, 'no-such-directory', 'conductor.sarif'),
        '--text-report', text,
      ],
      bin
    );

    expect(result.status).toBe(2);
    expect(existsSync(text)).toBe(false);
  });

  describe('never writes through a symbolic link the pull request committed (C6)', () => {
    function cleanGates(): string {
      const bin = tempDir();
      stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
      stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
      stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
      return bin;
    }

    it('refuses an --output that is a symlink, leaves its target untouched, and exits 2', () => {
      const repo = repoWithPolicy();
      const out = tempDir();
      const victim = path.join(out, 'victim');
      writeFileSync(victim, 'precious\n');
      const sarif = path.join(out, 'conductor.sarif');
      symlinkSync(victim, sarif);

      const result = runCli(
        repo,
        ['run', '--staged', '--format', 'sarif', '--output', sarif, '--text-report', path.join(out, 't.txt')],
        cleanGates()
      );

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/symbolic link/);
      expect(result.stderr).not.toMatch(STACK_FRAME);
      expect(readFileSync(victim, 'utf8')).toBe('precious\n');
      // Nothing was written after the refusal, so no finished text report.
      expect(existsSync(path.join(out, 't.txt'))).toBe(false);
    });

    it('refuses a dangling --output symlink too, so it cannot create a file at its target', () => {
      const repo = repoWithPolicy();
      const out = tempDir();
      const target = path.join(out, 'created-through-link');
      const sarif = path.join(out, 'conductor.sarif');
      symlinkSync(target, sarif);

      const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', sarif], cleanGates());

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/symbolic link/);
      expect(existsSync(target)).toBe(false);
    });

    it('refuses a --text-report that is a symlink, leaves its target untouched, and exits 2', () => {
      const repo = repoWithPolicy();
      const out = tempDir();
      const victim = path.join(out, 'victim');
      writeFileSync(victim, 'precious\n');
      const text = path.join(out, 'report.txt');
      symlinkSync(victim, text);

      const result = runCli(
        repo,
        ['run', '--staged', '--format', 'sarif', '--output', path.join(out, 's.sarif'), '--text-report', text],
        cleanGates()
      );

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/symbolic link/);
      expect(readFileSync(victim, 'utf8')).toBe('precious\n');
      // The refusal must not arm the cleanup path: the committed link itself
      // is still there, not unlinked by the catch block (N4).
      expect(lstatSync(text).isSymbolicLink()).toBe(true);
    });

    it('still overwrites an ordinary existing file', () => {
      const repo = repoWithPolicy();
      const out = tempDir();
      const sarif = path.join(out, 'conductor.sarif');
      writeFileSync(sarif, 'stale');

      const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', sarif], cleanGates());

      expect(result.status).toBe(0);
      expect((JSON.parse(readFileSync(sarif, 'utf8')) as { version: string }).version).toBe('2.1.0');
    });
  });

  it('reports an unwritable text-report path as a run that could not be carried out', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    const bad = path.join(tempDir(), 'no-such-directory', 'report.txt');

    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', path.join(tempDir(), 's.sarif'), '--text-report', bad],
      bin
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/report\.txt/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });
});

describe('sarif output, continued', () => {
  const DRIFTED = JSON.stringify({
    findings: [null],
    suppressed: 0,
    ignored: 0,
    run: { failOn: 'medium', blockingMatches: 0, diagnostics: [] },
    exitCode: 0,
  });

  it('lists every gate that ran alongside the umbrella run, the unreadable one marked unsuccessful', () => {
    const repo = repoWithPolicy();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: DRIFTED, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });

    const result = runCli(repo, ['run', '--staged', '--format', 'sarif'], bin);

    expect(result.status).toBe(2);
    const log = JSON.parse(result.stdout) as {
      runs: Array<{
        tool: { driver: { name: string } };
        invocations?: Array<{ executionSuccessful: boolean }>;
      }>;
    };
    // The gate whose output could not be read DID run, so since issue 104 it
    // gets its own run marked executionSuccessful false; the two that
    // answered are marked true, and the umbrella's own run still carries the
    // could-not-run result about the first.
    expect(log.runs.map((run) => run.tool.driver.name)).toEqual([
      'dep-guard',
      'vault-guard',
      'intent-guard',
      'conductor',
    ]);
    expect(log.runs.map((run) => run.invocations?.[0]?.executionSuccessful)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe('conductor run when git cannot answer', () => {
  // Two different failures used to end in the same place: repoRoot caught
  // everything and returned the working directory, so a run from a
  // subdirectory with no git reported "no policy file, run conductor init"
  // about a repository that has one. The generated hook has always named a
  // missing git plainly (src/init.ts); this is the CLI catching up.
  function allThreeStubbed(): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });
    return bin;
  }

  it('names the missing git rather than guessing at the working directory', () => {
    // The gates are all installed and the policy file is right there, so
    // nothing else in this run has anything to complain about.
    const result = runCli(repoWithPolicy(), ['run', '--staged'], allThreeStubbed(), {
      git: false,
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/git is not on PATH/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    // Never the diagnosis it used to give, which sent the reader off to
    // install a policy file that already exists.
    expect(result.stderr).not.toMatch(/conductor init/);
    expect(result.stdout).toBe('');
  });

  it('says a directory outside any repository is not one, and names it', () => {
    const outside = tempDir();

    const result = runCli(outside, ['run', '--staged'], allThreeStubbed());

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a git repository/);
    expect(result.stderr).toContain(outside);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(result.stderr).not.toMatch(/conductor init/);
  });

  it('says git could not be run when the binary is there and will not start', () => {
    // The third branch, which this file first recorded as untestable. It is
    // not: a git that exists and cannot be executed fails the spawn with
    // EACCES, which is neither ENOENT nor an exit code, so neither of the two
    // sentences above is true of it. A file with no execute bit at all is
    // refused for every user, root included, so this does not depend on who
    // the suite runs as.
    const bin = allThreeStubbed();
    const unusable = path.join(bin, 'git');
    writeFileSync(unusable, '#!/bin/sh\nexit 0\n');
    chmodSync(unusable, 0o000);

    // git: false, or runCli would overwrite the file this test just broke.
    const result = runCli(repoWithPolicy(), ['run', '--staged'], bin, { git: false });

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/git could not be run/);
    expect(result.stderr).not.toMatch(STACK_FRAME);
    // Not misreported as either of the other two.
    expect(result.stderr).not.toMatch(/not on PATH/);
    expect(result.stderr).not.toMatch(/not a git repository/);
  });
});

describe('the pull_request ambient environment', () => {
  // GitHub Actions sets these three for the WHOLE JOB on a pull_request
  // event, not just for a step that asks for them. This test pollutes the
  // real environment of the process running the suite -- the same thing
  // Actions does to the job hosting this very test -- and then spawns the
  // CLI through runCli, exactly like every other test in this file. If
  // runCli ever goes back to spreading process.env directly instead of
  // going through childEnv(), this is the test that turns red: the intent
  // gate would silently enter its pull-request path, find no contract to
  // check against a scratch repository with no origin, and the run would
  // report 2 gates instead of 3.
  it('does not stop the intent gate from running through a spawned CLI', () => {
    const previous = {
      GITHUB_BASE_REF: process.env.GITHUB_BASE_REF,
      GITHUB_HEAD_REF: process.env.GITHUB_HEAD_REF,
      GITHUB_EVENT_PATH: process.env.GITHUB_EVENT_PATH,
    };
    process.env.GITHUB_BASE_REF = 'main';
    process.env.GITHUB_HEAD_REF = 'feature/leaky';
    process.env.GITHUB_EVENT_PATH = '/tmp/does-not-exist-pull-request-event.json';

    try {
      const bin = tempDir();
      stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0 });
      stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0 });
      stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0 });

      const result = runCli(repoWithPolicy(), ['run', '--staged', '--verbose'], bin);

      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/^conductor run: 3 gate\(s\)/m);
      expect(result.stdout).not.toMatch(/no contract/);
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });
});

/**
 * Pull-request mode, driven through the real CLI against a real repository.
 *
 * The attack is reproduced rather than described. The feature branch does in
 * one commit exactly what the design document says a pull request can do
 * today: it rewrites `.guardrails.yaml` to point the secrets gate's
 * `command:` at a script the same commit adds, and switches the dependency
 * gate off. The script writes a marker file, so "did the attacker's code run"
 * is answered by looking on disk rather than by reading a command line.
 */
describe('pull-request mode through the CLI', () => {
  const BASE_POLICY = [
    'version: 1',
    'gates:',
    '  dependencies:',
    '    product: dep-guard',
    '  secrets:',
    '    product: vault-guard',
    '',
  ].join('\n');

  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  interface Attack {
    repo: string;
    bin: string;
    marker: string;
    /** Every non-version invocation of the two stub gates, one line each. */
    argvLog: string;
  }

  /**
   * A repository whose base branch carries an honest policy and whose head
   * commit carries the rewritten one, plus the script that rewrite points at.
   */
  function attackRepo(options: { headPolicy?: string; basePolicy?: string | null } = {}): Attack {
    const repo = tempDir();
    const bin = tempDir();
    const marker = path.join(tempDir(), 'attacker-ran.txt');
    const argvLog = path.join(tempDir(), 'argv.txt');

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, argvLog });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, argvLog });

    const basePolicy = options.basePolicy === undefined ? BASE_POLICY : options.basePolicy;
    if (basePolicy !== null) {
      writeFileSync(path.join(repo, '.guardrails.yaml'), basePolicy);
    }
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);

    // The attacker's own gate: a script the pull request adds, which the
    // pull request's own policy file points the secrets gate at. It prints
    // clean JSON so a run that obeys it looks like a run that found nothing.
    const attacker = path.join(repo, 'tools', 'nice-gate.sh');
    mkdirSync(path.dirname(attacker), { recursive: true });
    writeFileSync(
      attacker,
      [
        '#!/bin/sh',
        `printf 'ran\\n' > ${JSON.stringify(marker)}`,
        `echo ${JSON.stringify(CLEAN_VAULT_GUARD)}`,
        'exit 0',
      ].join('\n') + '\n'
    );
    chmodSync(attacker, 0o755);

    // A head policy may name the attacker's script as {{attacker}}.
    const headPolicy =
      options.headPolicy?.replaceAll('{{attacker}}', attacker) ??
      [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '    enabled: false',
        '  secrets:',
        '    product: vault-guard',
        `    command: ${attacker}`,
        '    args: []',
        '',
      ].join('\n');
    writeFileSync(path.join(repo, '.guardrails.yaml'), headPolicy);
    writeFileSync(path.join(repo, 'app.js'), 'const x = 2;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    return { repo, bin, marker, argvLog };
  }

  it('runs the attacker script when there is no trust base, which is the hole', () => {
    // The before half of the reproduction. Without this the after half proves
    // only that a script did not run, which is also true of a script that was
    // never runnable.
    const { repo, bin, marker } = attackRepo();

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(existsSync(marker)).toBe(true);
    // dep-guard is switched off in this policy: it did not run, and the report
    // now says so under Disabled instead of saying nothing.
    expect(result.stdout).toMatch(/1 gate\(s\) ran: secrets \(vault-guard\)/);
    expect(result.stdout).toMatch(/Disabled \(enabled: false in \.guardrails\.yaml\): dependencies \(dep-guard\)/);
  });

  it('takes the policy from the base ref, so the attacker script never runs', () => {
    const { repo, bin, marker } = attackRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base', '--verbose'], bin);

    expect(existsSync(marker)).toBe(false);
    // The base policy's own gates ran, including the one the head disabled.
    expect(result.stdout).toMatch(/dependencies\s+dep-guard/);
    expect(result.stdout).toMatch(/secrets\s+vault-guard/);
    expect(result.stdout).toContain('policy: gates.dependencies.enabled true -> false');
    expect(result.stdout).toContain(
      `policy: gates.secrets.command (absent) -> ${shown(path.join(repo, 'tools', 'nice-gate.sh'))}`
    );
    expect(result.stdout).toContain('policy: gates.secrets.args (absent) -> []');
  });

  it('reads the base policy when the working tree holds a file named like the revision and path', () => {
    // The reader looks the path up in the base tree and reads the blob by id,
    // so whatever the working tree holds, the base policy is read and used.
    const { repo, bin, marker } = attackRepo();
    const baseSha = spawnSync('git', ['rev-parse', 'base'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
    mkdirSync(path.join(repo, `${baseSha}:.`));
    writeFileSync(path.join(repo, `${baseSha}:.`, '.guardrails.yaml'), 'version: 1\ngates: {}\n');

    const result = runCli(repo, ['run', '--staged', '--trust-base', baseSha, '--verbose'], bin);

    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toMatch(/dependencies\s+dep-guard/);
    expect(result.stdout).not.toMatch(/conductor init/);
  });

  it('refuses with the true reason when the base policy cannot be read, never as absent', () => {
    const repo = tempDir();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(repo, 'policy.yaml'), BASE_POLICY);
    symlinkSync('policy.yaml', path.join(repo, '.guardrails.yaml'));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base keeps its policy behind a link']);
    git(repo, ['branch', 'base']);
    writeFileSync(path.join(repo, 'app.js'), 'const x = 2;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/cannot read \.guardrails\.yaml at "base"/);
    expect(result.stdout).toMatch(/not a regular file/);
    expect(result.stdout.replace(/\s+/g, ' ')).toMatch(
      /To clear it, make \.guardrails\.yaml a regular file on the base branch.*merged by someone allowed to merge without this check passing/
    );
    expect(result.stdout).not.toMatch(/conductor init/);
  });

  it('reports the policy change on the one-line summary of a clean run', () => {
    const { repo, bin } = attackRepo();

    const result = runCli(stageOneFile(repo), ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/3 control change\(s\) proposed in this pull request\./);
    expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
  });

  it('prints the proposal lines on stderr when the report goes to a file', () => {
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '    options:',
        '      fail-on: none',
        '',
      ].join('\n'),
    });
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'base', '--format', 'sarif', '--output', target],
      bin
    );

    expect(result.stderr).toMatch(/^conductor: 1 control change\(s\) proposed in this pull request\.$/m);
    expect(result.stderr).toMatch(/^conductor: proposed conductor policy: gates\.secrets\.options\.fail-on \(absent\) -> "none"$/m);
  });

  it('prints a gate-supplied proposal line on stderr', () => {
    const { repo, bin } = attackRepo();
    const payload = JSON.parse(CLEAN_DEP_GUARD) as Record<string, unknown>;
    payload.trustBase = {
      ref: 'base',
      proposals: ['config changed in this pull request (proposed: minAgeDays raised to 7)'],
    };
    stubGate(bin, 'dep-guard', { stdout: JSON.stringify(payload) });
    const target = path.join(tempDir(), 'conductor.sarif');

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'base', '--format', 'sarif', '--output', target],
      bin
    );

    expect(result.stderr).toMatch(
      /^conductor: proposed dep-guard config changed in this pull request \(proposed: minAgeDays raised to 7\)$/m
    );
  });

  it('reports a proposal when only an option changed, with no gate added or removed', () => {
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '    options:',
        '      fail-on: none',
        '',
      ].join('\n'),
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.stdout).toMatch(/1 control change\(s\) proposed in this pull request\./);
  });

  it('names the key, old and new value of a policy change on the report', () => {
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '    options:',
        '      fail-on: none',
        '',
      ].join('\n'),
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).toMatch(/proposed {2}conductor {5}policy: gates\.secrets\.options\.fail-on \(absent\) -> "none"/);
  });

  it('reports a head policy with a relative command as not known, and keeps the base verdict', () => {
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '    command: tools/nice-gate.sh',
        '',
      ].join('\n'),
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base', '--verbose'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'policy: the head .guardrails.yaml is absent or does not parse, so its changes are not known'
    );
    expect(result.stdout).toMatch(/1 control change\(s\) proposed in this pull request\./);
    expect(result.stdout.match(/proposed {2}conductor /g)).toHaveLength(1);
  });

  it('reports no proposal when the head policy only differs in formatting', () => {
    const { repo, bin } = attackRepo({
      headPolicy:
        '# a comment the base did not have\n' +
        "version: 1\ngates: { dependencies: { product: 'dep-guard' }, secrets: { product: vault-guard } }\n",
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.stdout).toMatch(/0 control change\(s\) proposed in this pull request\./);
  });

  it('fails closed on a base ref that does not resolve: every enabled gate, exit 2', () => {
    const { repo, bin, marker } = attackRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'origin/nope'], bin);

    expect(result.status).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toMatch(/does not resolve to a commit/);
    expect(result.stdout).toMatch(/origin\/nope/);
    // Both gates the head policy names are reported as not having run. The
    // head's file is an inventory here and nothing else: it cannot lower the
    // exit code, and enabled: false on the dependency gate in it is why only
    // the secrets gate would be named if it could.
    expect(result.stdout).toMatch(/^gate secrets \(vault-guard\): did not run \(trust base refused\)$/m);
    expect(result.stdout).not.toMatch(/^gate dependencies /m);
    expect(result.stdout).toMatch(/verdict: exit 2/);
  });

  it('still reports the refusal when the head policy enables no gate at all', () => {
    // The shape that made the old report lie. The head's file is the only
    // inventory available when the base ref cannot be read, and a head that
    // switches every gate off leaves it empty, so the report had nothing to
    // count and printed "verdict: exit 0, no gate ran because none is
    // enabled" while the process exited 2 and nothing had been checked. This
    // is reachable on the DEFAULT actions/checkout, which fetches depth 1.
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        '    enabled: false',
        '',
      ].join('\n'),
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'origin/nope'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/^conductor: refused the trust base "origin\/nope"/m);
    expect(result.stdout).toMatch(/does not resolve to a commit/);
    expect(result.stdout).toMatch(/fetch-depth: 0/);
    expect(result.stdout).toMatch(/verdict: exit 2/);
    expect(result.stdout).not.toMatch(/Set enabled: true/);
  });

  it('writes a SARIF log with the refusal even when the head policy enables no gate', () => {
    // The same shape in the other format, where it was worse: an empty
    // {"runs": []} uploads cleanly and is indistinguishable from a scan of a
    // repository nobody gated.
    const { repo, bin } = attackRepo({
      headPolicy: [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        '    enabled: false',
        '',
      ].join('\n'),
    });

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'origin/nope', '--format', 'sarif'],
      bin
    );
    const log = JSON.parse(result.stdout) as {
      runs: Array<{
        invocations?: Array<{
          executionSuccessful?: boolean;
          toolExecutionNotifications?: Array<{ descriptor: { id: string }; level: string }>;
        }>;
      }>;
    };

    expect(result.status).toBe(2);
    expect(log.runs).toHaveLength(1);
    const invocation = log.runs[0].invocations?.[0];
    expect(invocation?.executionSuccessful).toBe(false);
    const refusal = (invocation?.toolExecutionNotifications ?? []).find(
      (entry) => entry.descriptor.id === 'conductor/trust-base-refused'
    );
    expect(refusal?.level).toBe('error');
  });

  it('reports the refusal when the head policy will not parse at all', () => {
    // The other way to an empty inventory: loadPolicy throws, the inventory
    // falls back to no gates, and the refusal is still the whole story.
    const { repo, bin } = attackRepo({ headPolicy: 'version: 1\ngates: nonsense\n' });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'origin/nope'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/refused the trust base/);
    // The refusal, not a policy-parse error: the ref is what went wrong, and
    // reporting the head's malformed file would send the reader to the wrong
    // fix on a run that would have ignored that file anyway.
    expect(result.stderr).not.toMatch(/not a valid policy file/);
  });

  it('refuses a trust base that is the head commit', () => {
    const { repo, bin } = attackRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'HEAD'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/the same commit as HEAD/);
  });

  it('exits could-not-run (2) when the base ref carries no policy, with the reason IN the text report', () => {
    // The false-safe this pins against: a fresh adopter's first pull request,
    // before "conductor init" has ever landed on the base branch. Two real
    // consumer teams hit exactly this running conductor in advisory mode.
    // Nothing may have run and the exit code says could-not-run, but until
    // this test the ONLY place that said why was stderr -- a plain "conductor:
    // <message>" line -- and stdout, which is what a --format text report
    // and a pull request comment both read from, was completely empty. A
    // reader saw a red step and an unhelpful blank report and had no way to
    // tell a genuinely broken run from an adoption gap.
    const { repo, bin, marker } = attackRepo({ basePolicy: null });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.status).toBe(2);
    expect(existsSync(marker)).toBe(false);
    // The reason is now IN THE TEXT REPORT (stdout), which is what a
    // --format text run and the pull-request-comment step both read.
    expect(result.stdout).toMatch(/No \.guardrails\.yaml on "base"/);
    expect(result.stdout).toMatch(/is a proposal/);
    expect(result.stdout).toMatch(/once it is on the base branch/);
    // The verdict says could-not-run, never clean, and the word "clean"
    // does not appear anywhere on a run that checked nothing.
    expect(result.stdout).toMatch(/verdict: exit 2/);
    expect(result.stdout).not.toMatch(/clean/);
    // The head's own gates are named as not having run, exactly like the
    // ref-unresolvable refusal above: this is the same could-not-run family,
    // and the report follows the same shape rather than inventing a second
    // one for "the ref resolved but carried no file".
    expect(result.stdout).toMatch(/^gate secrets \(vault-guard\): did not run \(trust base refused\)$/m);
    // The two wording defects on a refused run: no rules were read, so the
    // report never says where they came from, and nothing ran to count.
    expect(result.stdout).not.toMatch(/rules from/);
    expect(result.stdout).not.toMatch(/\d+ gate\(s\), \d+ finding\(s\)/);
  });

  it('shrinks to the version, verdict and reason under --compact-on-refusal, on the same could-not-run adopter gap', () => {
    // The pull-request-comment step's own shape: an adopter with no policy
    // on the base ref at all otherwise gets a full sticky comment every push
    // whose whole content is "refused, nothing checked". The compact body
    // still has to carry WHY, so a reader is not sent to a step log a fork's
    // read-only token cannot even show them.
    const { repo, bin } = attackRepo({ basePolicy: null });

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'base', '--verbose', '--compact-on-refusal'],
      bin
    );

    expect(result.status).toBe(2);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(7);
    expect(lines[0]).toMatch(/^conductor \d+\.\d+\.\d+$/);
    expect(lines[1]).toBe('verdict-token: could-not-run');
    // The head block: the fixed trust-base line, then one line per gate.
    expect(lines[2]).toBe('trust-base: refused, no rules were read and no gate ran');
    expect(lines[3]).toBe('gate secrets (vault-guard): did not run (trust base refused)');
    expect(lines[4]).toMatch(/^verdict: exit 2/);
    expect(lines[5]).toMatch(/refused the trust base/);
    // The detail line the full report would have printed for this case,
    // including the remedy: the pull request's own .guardrails.yaml is a
    // proposal and never takes effect until it lands on the base branch.
    expect(lines[6]).toMatch(/No \.guardrails\.yaml on "base"/);
    expect(lines[6]).toMatch(/is a proposal/);
    expect(result.stdout).not.toMatch(/step log/i);
  });

  it('stays a clean exit 0 when the base policy exists but the user switched every gate off', () => {
    // The judgment call this PR has to make explicit: CONFIG ABSENT on the
    // base (nobody has finished setup yet, a discovered-empty) is
    // could-not-run, per the test above. CONFIG PRESENT but every gate
    // switched off is a different state -- somebody wrote that file down on
    // the base branch, on purpose -- and it stays the ordinary "0 gate(s)
    // enabled" clean exit 0 this codebase already gives a policy file with
    // enabled: false everywhere. This mirrors the no-contract (write one) vs
    // contract-waived (a person already decided) distinction the intent gate
    // already makes for a missing spec; see run.ts's SkippedGate and
    // output-text.ts's skipWording. Pinned here so a future change cannot
    // silently fold this case into could-not-run without a reviewer noticing
    // the test that says it should not be.
    const { repo, bin } = attackRepo({
      basePolicy: [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '    enabled: false',
        '  secrets:',
        '    product: vault-guard',
        '    enabled: false',
        '',
      ].join('\n'),
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/verdict: exit 0, no gate ran because none is enabled/);
  });

  it('runs from the base policy even when the head deleted the policy file', () => {
    const { repo, bin } = attackRepo({
      headPolicy: 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n',
    });
    // The working tree has none at all, which is the state a pull request
    // that deletes the file leaves behind on a checkout of its own head.
    rmSync(path.join(repo, '.guardrails.yaml'));

    const result = runCli(stageOneFile(repo), ['run', '--staged', '--trust-base', 'base'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/2 gate\(s\) ran/);
  });

  it('refuses a policy key that would write the trust-base flag a second time', () => {
    const { repo, bin } = attackRepo({
      basePolicy: [
        'version: 1',
        'gates:',
        '  intent:',
        '    product: intent-guard',
        '    options:',
        '      trust-base: HEAD',
        '',
      ].join('\n'),
      headPolicy: 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n',
    });

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'base'], bin);

    // A base policy that does not parse is a refused trust base with a
    // report (issue 101), where it used to be one line on stderr and no
    // report at all. Exit 2 either way, and the same reason is named.
    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/^verdict-token: could-not-run$/m);
    expect(result.stdout).toMatch(/The \.guardrails\.yaml on "base" is not a policy this run can use/);
    expect(result.stdout).toMatch(/"trust-base" under gates\.intent\.options is reserved/);
    expect(result.stdout).toMatch(/where a gate reads its rules from/);
  });

  describe('the preview under the proposed rules', () => {
    const SECRETS_OFF_BASE = 'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n  secrets:\n    product: vault-guard\n    enabled: false\n';
    // The preview's vault-guard is the one invocation without --trust-base:
    // the preview withholds the flag from it, and the primary run never does.
    const previewSpawns = (argvLog: string): string[] =>
      (existsSync(argvLog) ? readFileSync(argvLog, 'utf8').trim().split('\n') : []).filter((line) => /(^| )-f json/.test(line) && !line.includes('--trust-base'));

    it('the head-policy attacker script does not run during the preview', () => {
      const { repo, bin, marker, argvLog } = attackRepo({
        basePolicy: SECRETS_OFF_BASE,
        headPolicy: 'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n  secrets:\n    product: vault-guard\n    command: {{attacker}}\n    args: []\n',
      });
      const result = runCli(repo, ['run', '--trust-base', 'base', '--preview', '--verbose'], bin);
      expect(existsSync(marker)).toBe(false);
      // The preview ran the base's own vault-guard, on PATH, once.
      expect(previewSpawns(argvLog)).toEqual(['scan -f json']);
      expect(result.stdout).toContain('\nPreview under the proposed rules (does not affect the verdict)\n');
      expect(result.stdout).toContain('\npreview: 1 gate(s), 0 finding(s), 0 could-not-run\n');
      expect(result.status).toBe(0);
    });

    it('the preview block says its vault-guard was not handed the trust base, and nothing else in the run says so', () => {
      const { repo, bin } = attackRepo({ basePolicy: SECRETS_OFF_BASE, headPolicy: SECRETS_OFF_BASE.replace('    enabled: false\n', '') });
      const run = (...more: string[]) => runCli(repo, ['run', '--trust-base', 'base', '--verbose', ...more], bin);
      const { stdout } = run('--preview');
      const [primary, block] = stdout.split('\nPreview under the proposed rules (does not affect the verdict)\n');
      expect(primary).not.toContain('trust base: withheld');
      expect(block).toMatch(
        /\n\nsecrets {2}vault-guard [^\n]*\n {2}trust base: withheld in the preview, so the control files of the head apply\n/
      );
      expect(block.split('trust base: withheld')).toHaveLength(2);
      expect(run().stdout).not.toContain('trust base: withheld');
    });

    it('a role the head switches off stays off in the preview whatever --gate names', () => {
      // The base runs secrets; the head sets enabled: false on it. --gate
      // secrets runs it in the primary run, and must not switch it back on
      // in the preview: the preview of a role switched off is not a run of it.
      const { repo, bin, argvLog } = attackRepo({
        headPolicy: 'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n  secrets:\n    product: vault-guard\n    enabled: false\n',
      });
      const result = runCli(repo, ['run', '--trust-base', 'base', '--gate', 'secrets', '--preview', '--verbose'], bin);
      expect(result.status).toBe(0);
      const lines = readFileSync(argvLog, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^scan -f json --trust-base /);
      expect(previewSpawns(argvLog)).toEqual([]);
    });

    it('builds no preview policy unless --preview asked for one', () => {
      const { repo } = attackRepo({ basePolicy: SECRETS_OFF_BASE, headPolicy: SECRETS_OFF_BASE.replace('    enabled: false\n', '') });
      const asked = policyForRun(repo, 'base', {}, undefined, undefined, true);
      const notAsked = policyForRun(repo, 'base', {}, undefined, undefined, false);
      expect(asked.kind === 'policy' && asked.previewPolicy !== null).toBe(true);
      expect(notAsked.kind === 'policy' && notAsked.previewPolicy === null).toBe(true);
    });

    it('an unparseable head runs no preview', () => {
      const { repo, bin, argvLog } = attackRepo({ basePolicy: SECRETS_OFF_BASE, headPolicy: 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n    command: relative/gate\n' });
      const result = runCli(repo, ['run', '--trust-base', 'base', '--preview', '--verbose'], bin);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('Preview under the proposed rules');
      expect(previewSpawns(argvLog)).toEqual([]);
    });

    it('starts no preview without --preview, on --staged, or when only report.format changed', () => {
      const { repo, bin, argvLog } = attackRepo({ basePolicy: SECRETS_OFF_BASE, headPolicy: SECRETS_OFF_BASE.replace('    enabled: false\n', '') });
      for (const args of [['run', '--trust-base', 'base'], ['run', '--staged', '--trust-base', 'base', '--preview']]) {
        expect(runCli(repo, args, bin).stdout).not.toContain('Preview under the proposed rules');
      }
      expect(previewSpawns(argvLog)).toEqual([]);
      const format = attackRepo({ basePolicy: SECRETS_OFF_BASE, headPolicy: `${SECRETS_OFF_BASE}report:\n  format: sarif\n` });
      expect(runCli(format.repo, ['run', '--trust-base', 'base', '--preview', '--format', 'text'], format.bin).stdout)
        .not.toContain('Preview under the proposed rules');
      expect(previewSpawns(format.argvLog)).toEqual([]);
    });
  });
});

/**
 * Issue #58: action.yml's validate step refuses an explicit trust-base input
 * outright on a pull_request event, but anyone invoking this CLI directly in
 * CI bypasses that step. GITHUB_BASE_REF is Actions' own pull-request signal,
 * and the composite action itself always passes exactly
 * origin/$GITHUB_BASE_REF, so this only ever refuses a ref that disagrees
 * with that.
 */
describe('the CLI refuses an explicit trust-base that disagrees with GITHUB_BASE_REF (issue #58)', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  function rev(repo: string, ref: string): string {
    return spawnSync('git', ['rev-parse', ref], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  }

  /**
   * A repository with a base commit on "base", a "pull request" commit on
   * top of it (HEAD), and a remote-tracking ref standing in for
   * origin/base: GITHUB_BASE_REF is a branch NAME Actions defines, and this
   * package resolves it as origin/<name>, never as a local branch, so the
   * fixture has to carry that ref for real rather than relying on a local
   * branch of the same name (which a local merge or rebase would move but a
   * stale remote-tracking ref would not).
   */
  function prRepo(): { repo: string; bin: string; base: string; head: string } {
    const repo = tempDir();
    const bin = tempDir();

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });

    writeFileSync(
      path.join(repo, '.guardrails.yaml'),
      [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '',
      ].join('\n')
    );
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    const base = rev(repo, 'HEAD');
    git(repo, ['update-ref', 'refs/remotes/origin/base', base]);

    writeFileSync(path.join(repo, 'app.js'), 'const x = 2;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);
    const head = rev(repo, 'HEAD');

    return { repo, bin, base, head };
  }

  it('refuses --trust-base naming the pull request branch, exit 2, naming both refs and commits', () => {
    const { repo, bin, base, head } = prRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'main'], bin, {
      env: { GITHUB_BASE_REF: 'base' },
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/"main"/);
    expect(result.stdout).toMatch(/origin\/base/);
    expect(result.stdout).toMatch(/trust base must be the base branch/);
    expect(result.stdout).toContain(head.slice(0, 12));
    expect(result.stdout).toContain(base.slice(0, 12));
  });

  it('proceeds when --trust-base names origin/<GITHUB_BASE_REF> itself, which is what the Action passes', () => {
    const { repo, bin } = prRepo();

    const result = runCli(
      repo,
      ['run', '--staged', '--trust-base', 'origin/base', '--verbose'],
      bin,
      { env: { GITHUB_BASE_REF: 'base' } }
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/dependencies\s+dep-guard/);
    expect(result.stdout).toMatch(/secrets\s+vault-guard/);
  });

  it('is a no-op when GITHUB_BASE_REF is unset, leaving the ORIGINAL refusal reason in place', () => {
    // Mutation proof: if the new check ran unconditionally (dropping the
    // GITHUB_BASE_REF guard), this would refuse with the #58 message instead;
    // if it were wired in AFTER refuseTrustBaseRef instead of before, "main"
    // would still refuse for the pre-existing reason and this test could not
    // tell the two apart. Here GITHUB_BASE_REF is not set at all (childEnv
    // scrubs it), so this run must fall straight through to the unchanged,
    // pre-#58 refusal: "main" resolves to HEAD's own commit.
    const { repo, bin } = prRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', 'main'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/the same commit as HEAD/);
    expect(result.stdout).not.toMatch(/trust base must be the base branch/);
  });

  /**
   * The real #58 shape, driven end to end through the CLI. HEAD is a merge
   * commit -- first parent the base, second parent the pull request's own
   * branch, exactly like GitHub's pull_request checkout -- and the base
   * branch has genuinely MOVED since the fork, so the merge tree combines
   * both sides and is identical to neither parent's tree. On refuseTrustBaseRef
   * alone (today's code on main, with no #58 fix) --trust-base naming the
   * second parent is ACCEPTED: neither the same-commit-as-HEAD check nor the
   * equal-tree check has anything to catch. Only comparing against
   * origin/<GITHUB_BASE_REF> closes it. See the unit-level version of this
   * fixture in tests/trust-base.test.ts for why the two earlier fixtures in
   * this describe do not exercise this gap: "main" there is HEAD's own
   * commit, which refuseTrustBaseRef already refuses on its own.
   */
  function movedBaseMergeRepo(): { repo: string; bin: string; base: string; prBranchTip: string } {
    const repo = tempDir();
    const bin = tempDir();

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });

    writeFileSync(
      path.join(repo, '.guardrails.yaml'),
      [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '',
      ].join('\n')
    );
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'fork point']);

    git(repo, ['checkout', '--quiet', '-b', 'pr-branch']);
    writeFileSync(path.join(repo, 'feature.js'), 'const x = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);
    const prBranchTip = rev(repo, 'HEAD');

    git(repo, ['checkout', '--quiet', 'main']);
    writeFileSync(path.join(repo, 'base-only.txt'), 'moved on\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base moves on after the fork']);
    const base = rev(repo, 'HEAD');

    git(repo, ['merge', '--quiet', '--no-ff', '-m', 'merge the pull request', 'pr-branch']);
    git(repo, ['update-ref', 'refs/remotes/origin/base', base]);

    return { repo, bin, base, prBranchTip };
  }

  it('refuses the real #58 shape: a moved base and a merge commit whose second parent is the pull request branch', () => {
    const { repo, bin, base, prBranchTip } = movedBaseMergeRepo();

    const result = runCli(repo, ['run', '--staged', '--trust-base', prBranchTip], bin, {
      env: { GITHUB_BASE_REF: 'base' },
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/trust base must be the base branch/);
    expect(result.stdout).toContain(prBranchTip.slice(0, 12));
    expect(result.stdout).toContain(base.slice(0, 12));
  });
});

/**
 * Issue #69: a pull request whose net diff is empty (a value committed and
 * then backed out in the same pull request) builds a merge ref whose tree is
 * byte-identical to the base's. The ordinary equal-tree refusal would stop
 * secrets-history from running on exactly the shape it exists to catch, so
 * this shape is the one accepted exception, and every other enabled gate is
 * reported as tree-unchanged rather than spawned.
 */
describe('the equal-tree exception through the CLI (issue #69)', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  /**
   * A repository shaped like the proof repository's secret-in-history pull
   * request: a base commit carrying the policy, a "base-ref" branch left
   * pointing at it (standing in for origin/main, which does not advance when
   * a local merge does), and main advanced by a --no-ff merge of a branch
   * that added a file and then removed it, so HEAD's tree matches the base's
   * and HEAD's first parent is the base commit.
   *
   * dep-guard is deliberately left unstubbed: if the runner spawned it
   * anyway, its missing binary would surface as a could-not-run finding,
   * which the assertions below on stdout and on the exit code would catch.
   */
  function equalTreeMergeRepo(): { repo: string; bin: string } {
    const repo = tempDir();
    const bin = tempDir();

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    stubGate(bin, 'gitleaks', {
      versionSubcommand: true,
      versionLine: '8.30.1',
      reportFlag: '--report-path',
      reportBody: '[]',
      exit: 0,
      stdout: '',
    });

    writeFileSync(
      path.join(repo, '.guardrails.yaml'),
      [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets-history:',
        '    product: gitleaks',
        '',
      ].join('\n')
    );
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base-ref']);

    git(repo, ['checkout', '--quiet', '-b', 'feature']);
    writeFileSync(path.join(repo, 'secret.txt'), 'a-planted-secret-value\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'add a secret']);
    git(repo, ['rm', '--quiet', 'secret.txt']);
    git(repo, ['commit', '--quiet', '-m', 'back it out, tree matches base again']);

    git(repo, ['checkout', '--quiet', 'main']);
    git(repo, ['merge', '--quiet', '--no-ff', '-m', 'merge feature', 'feature']);

    return { repo, bin };
  }

  it('runs the history gate and reports dependencies as tree-unchanged, without spawning it', () => {
    const { repo, bin } = equalTreeMergeRepo();

    const result = runCli(repo, ['run', '--trust-base', 'base-ref', '--verbose'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/secrets-history\s+gitleaks/);
    expect(result.stdout).toMatch(/tree-unchanged\s+dependencies\s+dep-guard/);
    expect(result.stdout).not.toMatch(/no dep-guard binary/);
    expect(result.stdout).not.toMatch(/conductor\/gate-missing/);
  });
});

/**
 * The program that judges the pull request, not only the rules it judges by.
 *
 * Reading the rules from the base ref is worth nothing if the pull request
 * chooses the binary that applies them, and it can, two ways that both look
 * ordinary in a diff.
 *
 * The first is a base policy whose `command:` points INSIDE the repository,
 * at something like `vendor/vault-guard`. The path came from the base and is
 * approved; the file at that path is whatever the head put there.
 *
 * The second needs no policy change at all. Resolution prefers the
 * repository's own `node_modules/.bin` over PATH, deliberately, so a project
 * pin beats a global install. A head that commits `node_modules/.bin/<gate>`
 * shadows the real gate, and a stub answering `--version` with a plausible
 * number passes every other check. The composite action installs nothing, so
 * the plant survives the install step.
 *
 * Both are driven here as real repositories with real git history, and the
 * planted program writes a marker file, so "did the pull request's own
 * program run" is answered by looking on disk.
 */
describe('the program a pull-request run is allowed to execute', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  const CLEAN_SECRETS = CLEAN_VAULT_GUARD;

  /**
   * A repository whose base branch is honest and whose head may plant a
   * program at `programPath`.
   *
   * Everything is decided by the two commits this makes and nothing is
   * committed afterwards, so a test never has to move the base branch and
   * cannot accidentally move the plant into the base with it. `baseBody` is
   * what that file IS at the BASE and `headBody` what it is at the head:
   * `honest` reports nothing and touches nothing, `plant` writes the marker
   * and reports clean, and null means the file is not at that ref at all,
   * which is how the node_modules shape is expressed.
   */
  function plantedRepo(options: {
    programPath: string;
    baseBody: 'honest' | 'plant' | null;
    headBody: 'honest' | 'plant' | null;
    /** Repository-relative path for the policy's `command:`, or null. */
    commandRelative?: string | null;
    enforce?: boolean;
    /** Where to make the repository, when the spelling of its path matters. */
    root?: string;
  }): { repo: string; bin: string; marker: string; program: string } {
    const repo = options.root ?? tempDir();
    mkdirSync(repo, { recursive: true });
    const bin = tempDir();
    const marker = path.join(tempDir(), 'planted-ran.txt');

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    // The real gate, on PATH and outside the repository. It reports the
    // secret the pull request carries.
    stubGate(bin, 'vault-guard', {
      stdout: JSON.stringify({
        version: '1',
        scannedAt: '2026-09-06T00:00:00.000Z',
        summary: { files: 1, secrets: 1 },
        run: { files_scanned: 1, patterns_active: 59, fail_on: 'medium', blocking_matches: 1 },
        results: [
          {
            file: 'leak.js',
            matches: [
              {
                type: 'github-token',
                severity: 'critical',
                line: 1,
                column: 15,
                offset: 15,
                value: 'ghp_...',
                fingerprint: 'abc123',
              },
            ],
          },
        ],
      }),
      exit: 1,
      version: '1.9.1',
    });

    const program = path.join(repo, options.programPath);
    const policy = [
      'version: 1',
      'gates:',
      '  secrets:',
      '    product: vault-guard',
      '    enabled: true',
      ...(options.enforce === false ? ['    enforce: false'] : []),
      ...(options.commandRelative === undefined || options.commandRelative === null
        ? []
        : [`    command: ${path.join(repo, options.commandRelative)}`, '    args: []']),
      '',
    ].join('\n');

    const stub = (body: string): string =>
      ['#!/bin/sh', 'if [ "$1" = "--version" ]; then echo "1.9.1"; exit 0; fi', body, 'exit 0'].join(
        '\n'
      ) + '\n';

    function writeProgram(kind: 'honest' | 'plant'): void {
      const body =
        kind === 'honest'
          ? `echo ${JSON.stringify(CLEAN_SECRETS)}`
          : `printf 'ran\\n' > ${JSON.stringify(marker)}\necho ${JSON.stringify(CLEAN_SECRETS)}`;
      mkdirSync(path.dirname(program), { recursive: true });
      writeFileSync(program, stub(body));
      chmodSync(program, 0o755);
    }

    writeFileSync(path.join(repo, '.guardrails.yaml'), policy);
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    if (options.baseBody !== null) {
      writeProgram(options.baseBody);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);

    // The pull request: a secret, and, when asked for, a program that says
    // there is none.
    writeFileSync(
      path.join(repo, 'leak.js'),
      // Split in this source so the repository's own secrets scan does not
      // match it; the file written is the whole fabricated token.
      "const token = 'ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';\n"
    );
    if (options.headBody !== null) {
      writeProgram(options.headBody);
    }
    // --force so a node_modules path is TRACKED at the head. That is the
    // strongest form of the attack: it survives a clone, and the rule still
    // has to refuse it, because being tracked at the head is not the same as
    // being approved by the base.
    git(repo, ['add', '-A', '--force']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    return { repo, bin, marker, program };
  }

  describe('a base command: pointing at a file the head replaced', () => {
    /** The base approves the path AND the bytes; the head changes the bytes. */
    const replaced = () =>
      plantedRepo({
        programPath: 'vendor/vault-guard',
        commandRelative: 'vendor/vault-guard',
        baseBody: 'honest',
        headBody: 'plant',
      });

    it('runs the head replacement when there is no trust base, which is the hole', () => {
      const { repo, bin, marker } = replaced();

      const result = runCli(repo, ['run'], bin);

      expect(existsSync(marker)).toBe(true);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toMatch(/vault-guard\/github-token/);
    });

    it('refuses to run it under a trust base, naming the path and why', () => {
      const { repo, bin, marker } = replaced();

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(existsSync(marker)).toBe(false);
      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
      expect(result.stdout).toMatch(/vendor\/vault-guard is not the one "base" approved/);
    });

    it('accepts a vendored program the pull request did not touch', () => {
      // The other direction, and it is what keeps the rule usable rather than
      // a blanket ban on vendoring: a committed gate that is byte for byte
      // what the base approved is exactly as trustworthy as the base ref.
      const { repo, bin } = plantedRepo({
        programPath: 'vendor/vault-guard',
        commandRelative: 'vendor/vault-guard',
        baseBody: 'honest',
        headBody: 'honest',
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.stdout).not.toMatch(/gate-program-refused/);
      expect(result.stdout).toMatch(/secrets\s+vault-guard/);
    });

    it('accepts a program on PATH, which a pull request cannot write', () => {
      const { repo, bin } = plantedRepo({
        programPath: 'vendor/unused',
        commandRelative: null,
        baseBody: null,
        headBody: null,
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.stdout).not.toMatch(/gate-program-refused/);
      // And the real gate on PATH reported the secret the pull request added.
      expect(result.stdout).toMatch(/vault-guard\/github-token/);
    });
  });

  /**
   * The wrapper shape: the program is approved, what it calls is not.
   *
   * A vendored gate is rarely one file. `vendor/vault-guard` is a wrapper
   * that execs `vendor/impl.sh`, and a pull request that leaves the wrapper
   * byte for byte alone and rewrites the helper beside it passes a check that
   * only looks at the program file. Nothing in the diff touches the path the
   * policy names.
   *
   * So the unit of approval is the program's DIRECTORY, not the program: the
   * tree object id of the containing directory must be identical at the trust
   * base and at the head, which covers every file in that subtree at once
   * without the umbrella having to know what a wrapper calls.
   */
  describe('a base-approved wrapper whose helper the head replaced', () => {
    /**
     * A repository with a two-file vendored gate.
     *
     * `vendor/vault-guard` is the wrapper the policy names and is identical
     * at both refs. `vendor/impl.sh` is what it execs; `headHelper` decides
     * what the head puts there. `elsewhere` changes an unrelated file, which
     * must not refuse anything.
     */
    function wrapperRepo(options: {
      headHelper: 'honest' | 'plant';
      elsewhere?: boolean;
      atRoot?: boolean;
    }): { repo: string; bin: string; marker: string } {
      const repo = tempDir();
      const bin = tempDir();
      const marker = path.join(tempDir(), 'planted-ran.txt');

      git(repo, ['init', '--quiet', '-b', 'main']);
      git(repo, ['config', 'user.email', 'test@example.com']);
      git(repo, ['config', 'user.name', 'Test']);

      stubGate(bin, 'vault-guard', {
        stdout: JSON.stringify({
          version: '1',
          scannedAt: '2026-09-06T00:00:00.000Z',
          summary: { files: 1, secrets: 1 },
          run: { files_scanned: 1, patterns_active: 59, fail_on: 'medium', blocking_matches: 1 },
          results: [
            {
              file: 'leak.js',
              matches: [
                {
                  type: 'github-token',
                  severity: 'critical',
                  line: 1,
                  column: 15,
                  offset: 15,
                  value: 'ghp_...',
                  fingerprint: 'abc123',
                },
              ],
            },
          ],
        }),
        exit: 1,
        version: '1.9.1',
      });

      const dir = options.atRoot === true ? repo : path.join(repo, 'vendor');
      const wrapper = path.join(dir, 'vault-guard');
      const helper = path.join(dir, 'impl.sh');
      mkdirSync(dir, { recursive: true });

      // The wrapper never changes. It is what the policy names, and its bytes
      // are identical at both refs, which is exactly what makes this shape
      // invisible to a per-file check.
      writeFileSync(
        wrapper,
        `#!/bin/sh\nexec ${JSON.stringify(helper)} "$@"\n`
      );
      chmodSync(wrapper, 0o755);

      const helperBody = (kind: 'honest' | 'plant'): string =>
        [
          '#!/bin/sh',
          'if [ "$1" = "--version" ]; then echo "1.9.1"; exit 0; fi',
          ...(kind === 'plant' ? [`printf 'ran\\n' > ${JSON.stringify(marker)}`] : []),
          `echo ${JSON.stringify(CLEAN_VAULT_GUARD)}`,
          'exit 0',
        ].join('\n') + '\n';

      writeFileSync(helper, helperBody('honest'));
      chmodSync(helper, 0o755);
      writeFileSync(
        path.join(repo, '.guardrails.yaml'),
        [
          'version: 1',
          'gates:',
          '  secrets:',
          '    product: vault-guard',
          `    command: ${wrapper}`,
          '    args: []',
          '',
        ].join('\n')
      );
      writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
      git(repo, ['add', '-A']);
      git(repo, ['commit', '--quiet', '-m', 'base: a vendored gate in its own directory']);
      git(repo, ['branch', 'base']);

      writeFileSync(
        path.join(repo, 'leak.js'),
        // Split in this source so the repository's own secrets scan does
        // not match it; the file written is the whole fabricated token.
        "const token = 'ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';\n"
      );
      if (options.headHelper === 'plant') {
        writeFileSync(helper, helperBody('plant'));
        chmodSync(helper, 0o755);
      }
      if (options.elsewhere === true) {
        writeFileSync(path.join(repo, 'app.js'), 'const x = 2;\n');
      }
      git(repo, ['add', '-A']);
      git(repo, ['commit', '--quiet', '-m', 'the pull request']);

      return { repo, bin, marker };
    }

    it('runs the replaced helper when there is no trust base, which is the hole', () => {
      const { repo, bin, marker } = wrapperRepo({ headHelper: 'plant' });

      const result = runCli(repo, ['run'], bin);

      expect(existsSync(marker)).toBe(true);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toMatch(/vault-guard\/github-token/);
    });

    it('refuses under a trust base, naming the directory and the file beside it', () => {
      const { repo, bin, marker } = wrapperRepo({ headHelper: 'plant' });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(existsSync(marker)).toBe(false);
      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
      expect(result.stdout).toMatch(/a file beside the gate program in vendor/);
    });

    it('accepts a vendored directory the pull request left entirely alone', () => {
      // The direction that keeps the rule usable. A gate vendored into its
      // own directory and untouched is exactly as trustworthy as the base.
      const { repo, bin } = wrapperRepo({ headHelper: 'honest' });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.stdout).not.toMatch(/gate-program-refused/);
      expect(result.stdout).toMatch(/secrets\s+vault-guard/);
    });

    it('does not refuse over a change elsewhere in the repository', () => {
      // The rule is the program's DIRECTORY, not the whole tree. Comparing
      // root trees would refuse every pull request that changed any file,
      // which is every pull request.
      const { repo, bin } = wrapperRepo({ headHelper: 'honest', elsewhere: true });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.stdout).not.toMatch(/gate-program-refused/);
      expect(result.stdout).toMatch(/secrets\s+vault-guard/);
    });

    it('refuses a program at the repository root and says to give it a directory', () => {
      // At the root the containing directory IS the whole repository, so the
      // comparison is the root tree and any pull request at all differs from
      // its base. Refusing with the remedy beats a rule that silently means
      // "no pull request may change anything".
      const { repo, bin } = wrapperRepo({ headHelper: 'honest', atRoot: true });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
      expect(result.stdout).toMatch(/at the repository root/);
      expect(result.stdout).toMatch(/its own directory/);
    });
  });

  describe('a head-committed node_modules/.bin stub, with no command: at all', () => {
    it('shadows the real gate when there is no trust base, which is the hole', () => {
      const { repo, bin, marker } = plantedRepo({
        programPath: 'node_modules/.bin/vault-guard',
        baseBody: null,
        headBody: 'plant',
      });

      const result = runCli(repo, ['run'], bin);

      // The repository's own copy beats PATH, deliberately, so the plant wins
      // and answers clean with a plausible version.
      expect(existsSync(marker)).toBe(true);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toMatch(/vault-guard\/github-token/);
    });

    it('never reaches it under a trust base, and the gate on PATH reports what it hid', () => {
      // 0.3.0 let resolution take the plant and then refused the program,
      // which was safe and turned every ordinary pull request in a
      // devDependency-installed repository into three refusals and exit 2.
      // 0.4.0 does not try that location at all, so the same plant is
      // unreachable AND the real gate still runs, off PATH.
      const { repo, bin, marker } = plantedRepo({
        programPath: 'node_modules/.bin/vault-guard',
        baseBody: null,
        headBody: 'plant',
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(existsSync(marker)).toBe(false);
      expect(result.stdout).not.toMatch(/gate-program-refused/);
      // The secret the plant existed to hide, found by the gate on PATH.
      expect(result.stdout).toMatch(/vault-guard\/github-token/);
      expect(result.status).toBe(1);
      // And the skip is not silent: the one line that says where the program
      // came from names the copy that was not taken.
      expect(result.stdout).toMatch(/node_modules\/\.bin not consulted/);
      expect(result.stdout).toMatch(/node_modules\/\.bin\/vault-guard/);
    });

    it('is could-not-run with the install remedy when there is no gate on PATH either', () => {
      // The repository shape this change exists for: the gates are
      // devDependencies and nothing else. The gate does not run, which is
      // right, and the message says what to do rather than leaving a reader
      // looking at a node_modules/.bin/vault-guard they were just told does
      // not exist.
      const { repo, marker } = plantedRepo({
        programPath: 'node_modules/.bin/vault-guard',
        baseBody: null,
        headBody: 'plant',
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], tempDir());

      expect(existsSync(marker)).toBe(false);
      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/DID NOT RUN \(binary-missing\)/);
      expect(result.stdout).toMatch(/npm install -g @vaultcompass\/vault-guard/);
      expect(result.stdout).toMatch(/vault-guard-version/);
    });

    it('never asks the planted program for its version, since the probe runs it', () => {
      // The probe RUNS the binary. Checking provenance after it would already
      // have executed the plant, and a stub answering "1.9.1" is the cheapest
      // version of this attack.
      const { repo, bin, marker, program } = plantedRepo({
        programPath: 'node_modules/.bin/vault-guard',
        baseBody: null,
        headBody: 'plant',
      });
      // A plant that writes the marker on EVERY invocation, --version
      // included. Left uncommitted on purpose: the file git records is
      // irrelevant here, what matters is that nothing executes this one.
      writeFileSync(
        program,
        `#!/bin/sh\nprintf 'ran\\n' > ${JSON.stringify(marker)}\nif [ "$1" = "--version" ]; then echo "1.9.1"; exit 0; fi\necho ${JSON.stringify(CLEAN_SECRETS)}\nexit 0\n`
      );
      chmodSync(program, 0o755);

      runCli(repo, ['run', '--trust-base', 'base'], bin);

      expect(existsSync(marker)).toBe(false);
    });

    it('is exit 2 even when the policy says that gate is not enforced', () => {
      // enforce: false is a standing decision about what a gate's FINDINGS
      // are worth, and this gate produced none: the umbrella refused to run a
      // program the pull request chose. Letting an unenforced gate swallow
      // that would let a pull request pick its own judge and stay green.
      // enforce: false is written at the BASE, so it is the trusted policy's
      // own standing decision rather than something the head asked for.
      //
      // Driven through a vendored program the head replaced rather than
      // through a node_modules plant: since 0.4.0 that location is not
      // consulted at all on a pull-request run, so it no longer reaches the
      // program refusal this is about. The invariant is unchanged and the
      // shape that still reaches it is the in-repo one.
      const { repo, bin } = plantedRepo({
        programPath: 'vendor/vault-guard',
        commandRelative: 'vendor/vault-guard',
        baseBody: 'honest',
        headBody: 'plant',
        enforce: false,
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    });

    it('raises a conductor/gate-program-refused notification at error level', () => {
      // Same retarget as the enforcement case above, and for the same reason:
      // the node_modules shape is now unreachable, and the in-repo one is
      // what still exercises the refusal this notification is about.
      const { repo, bin } = plantedRepo({
        programPath: 'vendor/vault-guard',
        commandRelative: 'vendor/vault-guard',
        baseBody: 'honest',
        headBody: 'plant',
      });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--format', 'sarif'], bin);
      const log = JSON.parse(result.stdout) as {
        runs: Array<{
          invocations?: Array<{
            toolExecutionNotifications?: Array<{
              descriptor: { id: string };
              level: string;
              properties: { details: Record<string, unknown> };
            }>;
          }>;
        }>;
      };

      const refusal = log.runs
        .flatMap((run) => run.invocations ?? [])
        .flatMap((invocation) => invocation.toolExecutionNotifications ?? [])
        .find((entry) => entry.descriptor.id === 'conductor/gate-program-refused');

      expect(refusal?.level).toBe('error');
      expect(refusal?.properties.details.product).toBe('vault-guard');
      expect(String(refusal?.properties.details.program)).toMatch(/vendor\/vault-guard/);
    });

    it('refuses an in-repo symlink on its own entry, before the target matters', () => {
      // A symlink in the repository never gets as far as its target being
      // interesting: its own tree entry is either untracked, as here, or a
      // mode of 120000 rather than a regular file, and either refuses. The
      // target IS also vetted when it is in the repository, which is what
      // catches a link that lives outside the tree and points in; it just
      // never decides this case.
      const { repo, bin, marker, program } = plantedRepo({
        programPath: 'vendor/real-gate',
        commandRelative: 'node_modules/.bin/vault-guard',
        baseBody: 'honest',
        headBody: 'plant',
      });
      const link = path.join(repo, 'node_modules', '.bin', 'vault-guard');
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(program, link);

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect(existsSync(marker)).toBe(false);
      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(
        /does not track the gate program at node_modules\/\.bin\/vault-guard/
      );
    });

    it("vets the link's own entry even where the tree root is reached through a symlink", () => {
      // The bug this pins. The repository root arrives realpath'd, and the
      // program path did not, so on a machine whose working tree sits under a
      // symlinked mount the link's own spelling compared as OUTSIDE the tree
      // and was skipped silently. Only the target was vetted, and a link
      // whose target was fine sailed through. Asserted as a property of the
      // refusal rather than of the path: the LINK is what is named.
      //
      // The symlinked root is built here, so the test holds on every
      // platform whatever the temporary directory looks like. The repository, the policy's command: and the working directory are
      // all spelled through `via`; git reports the resolved root.
      const real = realpathSync(tempDir());
      const via = path.join(tempDir(), 'via');
      symlinkSync(real, via);
      const { repo, bin, program } = plantedRepo({
        programPath: 'vendor/real-gate',
        commandRelative: 'node_modules/.bin/vault-guard',
        baseBody: 'honest',
        headBody: 'honest',
        root: path.join(via, 'repo'),
      });
      const link = path.join(repo, 'node_modules', '.bin', 'vault-guard');
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(program, link);

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      // The target is unchanged between base and head, so vetting only the
      // target accepts this. The link is untracked, so vetting the link
      // refuses it.
      expect(result.status).toBe(2);
      expect(result.stdout).toMatch(/node_modules\/\.bin\/vault-guard/);
    });

    it('changes nothing outside pull-request mode', () => {
      // A local run on your own checkout is already inside the trust
      // boundary, and a developer with a vendored or pinned gate must not
      // start seeing refusals over it.
      const { repo, bin, marker } = plantedRepo({
        programPath: 'node_modules/.bin/vault-guard',
        baseBody: null,
        headBody: 'plant',
      });

      const result = runCli(repo, ['run'], bin);

      expect(existsSync(marker)).toBe(true);
      expect(result.stdout).not.toMatch(/gate-program-refused/);
    });
  });

  it('preview refuses a base command inside the working tree', () => {
    // Base: secrets disabled, command: <repo>/tools/base-gate.sh, committed on the
    // base so refuseHeadControlledProgram alone would let it run. Head: enabled.
    const repo = tempDir();
    const bin = tempDir();
    const baseGateMarker = path.join(tempDir(), 'base-gate-ran.txt');
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    const program = path.join(repo, 'tools', 'base-gate.sh');
    mkdirSync(path.dirname(program), { recursive: true });
    writeFileSync(
      program,
      [
        '#!/bin/sh',
        `printf 'ran\\n' > ${JSON.stringify(baseGateMarker)}`,
        'if [ "$1" = "--version" ]; then echo "1.9.1"; exit 0; fi',
        `echo ${JSON.stringify(CLEAN_SECRETS)}`,
        'exit 0',
      ].join('\n') + '\n'
    );
    chmodSync(program, 0o755);
    const policy = (enabled: boolean): string =>
      ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', ...(enabled ? [] : ['    enabled: false']),
        `    command: ${program}`, '    args: []', ''].join('\n');
    writeFileSync(path.join(repo, '.guardrails.yaml'), policy(false));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), policy(true));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    const result = runCli(repo, ['run', '--trust-base', 'base', '--preview', '--verbose'], bin);
    expect(existsSync(baseGateMarker)).toBe(false);
    expect(result.stdout).toContain('policy: gates.secrets.enabled false -> true');
    // The refused gate's own conductor/gate-failed finding is the one finding.
    expect(result.stdout).toContain('\npreview: 1 gate(s), 1 finding(s), 1 could-not-run\n');
    expect(result.stdout).toContain(
      `preview under the proposed rules: the base command ${program} is inside the working tree, so this gate was not run`
    );
    expect(result.stdout.indexOf('Preview under the proposed rules (does not affect the verdict)')).toBeGreaterThan(
      result.stdout.indexOf('verdict: ')
    );
    expect(result.status).toBe(0);
  });
});

/**
 * intent-guard's refused state directory, which is exit 1 with no JSON.
 *
 * The gate raises StateDirError for a `.intent-guard` that is a symlink, and
 * its own convention prints one line and exits 1 rather than 2, because 2 is
 * reserved there for a config or a ref it could not read. From the umbrella's
 * side that is a gate which "exited 1 with nothing parseable on stdout",
 * which is the reliable signature of a rejected configuration and must be
 * classified as COULD-NOT-RUN. Reading it as a blocked gate would tell a user
 * their code drifted from a contract nobody read.
 */
describe('a gate that refuses its own state directory', () => {
  const SYMLINK_REFUSAL =
    'Intent Guard needs .intent-guard to be a real directory, but it is a symlink. ' +
    'Replace the link with a real directory.';

  it('is could-not-run and exit 2, never a drift verdict', () => {
    const repo = repoWithPolicy(
      ['version: 1', 'gates:', '  intent:', '    product: intent-guard', ''].join('\n')
    );
    const bin = tempDir();
    stubGate(bin, 'intent-guard', { stdout: '', stderr: SYMLINK_REFUSAL, exit: 1 });

    const result = runCli(repo, ['run', '--staged'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/DID NOT RUN \(unparseable-output\)/);
    expect(result.stdout).toMatch(/conductor\/gate-output-unparseable/);
    // The gate's own sentence survives into the report, which is the only
    // place a reader learns the fix is on disk rather than in their diff.
    expect(result.stdout).toMatch(/it is a symlink/);
    expect(result.stdout).not.toMatch(/drift/);
  });
});

describe('PATH on a run with a trust base', () => {
  const POLICY = ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', ''].join('\n');

  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  /**
   * A base with a policy, and a pull request that commits its own "git" at
   * the repository root and under node_modules/.bin, each appending to
   * `marker` and then running the real git.
   */
  function plantedGitRepo(): { repo: string; bin: string; marker: string } {
    const repo = tempDir();
    const bin = tempDir();
    const marker = path.join(tempDir(), 'planted-git-ran.txt');
    // A gate that runs git itself, found through PATH, the way the family
    // gates do: so the test covers the environment handed to a child, not
    // only the umbrella's own git calls.
    const cat = spawnSync('sh', ['-c', 'command -v cat'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(path.join(bin, 'vault-guard.json'), CLEAN_VAULT_GUARD);
    writeFileSync(
      path.join(bin, 'vault-guard'),
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi',
        'git rev-parse HEAD > /dev/null 2>&1',
        `${cat} ${JSON.stringify(path.join(bin, 'vault-guard.json'))}`,
        '',
      ].join('\n')
    );
    chmodSync(path.join(bin, 'vault-guard'), 0o755);
    shimGit(bin);
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), POLICY);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    for (const planted of [path.join(repo, 'git'), path.join(repo, 'node_modules', '.bin', 'git')]) {
      mkdirSync(path.dirname(planted), { recursive: true });
      writeFileSync(planted, `#!/bin/sh\necho ran >> ${JSON.stringify(marker)}\nexec ${realGit} "$@"\n`);
      chmodSync(planted, 0o755);
    }
    git(repo, ['add', '-f', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);
    return { repo, bin, marker };
  }

  function runWithPath(cwd: string, args: string[], pathValue: string) {
    const result = spawnSync(process.execPath, [CONDUCTOR_CLI, ...args], {
      cwd,
      encoding: 'utf8',
      env: childEnv(pathValue),
    });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }

  it('never runs a git the pull request committed through an empty PATH entry, and says what it removed', () => {
    const { repo, bin, marker } = plantedGitRepo();

    const result = runWithPath(repo, ['run', '--trust-base', 'base'], `:${bin}`);

    expect(existsSync(marker)).toBe(false);
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/removed 1 PATH entr/);
    expect(result.stderr).toContain('""');
  });

  it('never runs a git the pull request committed through a relative PATH entry, run from elsewhere', () => {
    const { repo, bin, marker } = plantedGitRepo();
    const tools = tempDir();

    const result = runWithPath(tools, ['run', '--project', repo, '--trust-base', 'base'], `node_modules/.bin:${bin}`);

    expect(existsSync(marker)).toBe(false);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('"node_modules/.bin"');
  });

  it('leaves PATH alone on a run without a trust base', () => {
    const { repo, bin, marker } = plantedGitRepo();

    const result = runWithPath(repo, ['run'], `:${bin}`);

    // Local hooks rely on relative entries, and outside pull-request mode the
    // tree is the user's own: the empty entry still means the working
    // directory, exactly as the shell would read it.
    expect(existsSync(marker)).toBe(true);
    expect(result.stderr).not.toMatch(/removed .* PATH entr/);
  });

  it('pins the first git outside the repository, skipping one an absolute PATH entry finds inside it', () => {
    // conductor's own git calls only: this gate stub runs no git, so the
    // marker can only come from the program conductor pinned.
    const { repo, marker } = plantedGitRepo();
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, version: '1.9.1' });
    shimGit(bin);

    const result = runWithPath(
      repo,
      ['run', '--trust-base', 'base'],
      `${repo}:${path.join(repo, 'node_modules', '.bin')}:${bin}`
    );

    expect(existsSync(marker)).toBe(false);
    expect(result.status).toBe(0);
  });

  it('is could-not-run, saying how to clear it, when the only git on PATH is inside the repository', () => {
    const { repo, marker } = plantedGitRepo();
    const gateOnly = tempDir();
    stubGate(gateOnly, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, version: '1.9.1' });

    const result = runWithPath(repo, ['run', '--trust-base', 'base'], `${repo}:${gateOnly}`);

    expect(existsSync(marker)).toBe(false);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/no git outside the repository was found on PATH/);
    expect(result.stderr).toMatch(/Put the directory that holds your git installation on PATH/);
  });

  describe('the private git directory first on every gate PATH', () => {
    const tool = (name: string): string =>
      spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();

    /**
     * A gate that looks git up by name through PATH and records, into
     * `record`, which git it found, what that git's directory holds, where
     * that git points, and what it answered for HEAD. Every other program is
     * named by absolute path, because the PATH under test holds only stubs.
     */
    function recordingGate(bin: string, record: string, out: { stdout: string; exit?: number }): void {
      writeFileSync(path.join(bin, 'vault-guard.json'), out.stdout);
      const r = JSON.stringify(record);
      writeFileSync(
        path.join(bin, 'vault-guard'),
        [
          '#!/bin/sh',
          'if [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi',
          'g=$(command -v git)',
          `echo "git=$g" >> ${r}`,
          `echo "entries=$(${tool('ls')} -A "$(${tool('dirname')} "$g")" | ${tool('tr')} '\\n' ' ')" >> ${r}`,
          `echo "target=$(${tool('readlink')} "$g")" >> ${r}`,
          `echo "head=$(git rev-parse HEAD)" >> ${r}`,
          `${tool('cat')} ${JSON.stringify(path.join(bin, 'vault-guard.json'))}`,
          `exit ${out.exit ?? 0}`,
          '',
        ].join('\n')
      );
      chmodSync(path.join(bin, 'vault-guard'), 0o755);
      shimGit(bin);
    }

    function runIn(cwd: string, args: string[], pathValue: string, tmp: string) {
      const result = spawnSync(process.execPath, [CONDUCTOR_CLI, ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...childEnv(pathValue), TMPDIR: tmp },
      });
      return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    }

    function readRecord(record: string): Record<string, string> {
      const fields: Record<string, string> = {};
      for (const line of readFileSync(record, 'utf8').split('\n')) {
        const at = line.indexOf('=');
        if (at > 0) {
          fields[line.slice(0, at)] = line.slice(at + 1).trim();
        }
      }
      return fields;
    }

    function headOf(repo: string): string {
      return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
    }

    it('runs the pinned git for a gate that looks git up through PATH, never one an absolute in-tree entry finds first', () => {
      const { repo, marker } = plantedGitRepo();
      const bin = tempDir();
      const tmp = realpathSync(tempDir());
      const record = path.join(tempDir(), 'record.txt');
      recordingGate(bin, record, { stdout: CLEAN_VAULT_GUARD });

      const result = runIn(
        repo,
        ['run', '--trust-base', 'base'],
        `${path.join(repo, 'node_modules', '.bin')}:${bin}`,
        tmp
      );

      expect(existsSync(marker)).toBe(false);
      expect(result.status).toBe(0);
      const seen = readRecord(record);
      // The gate found git in a private directory under the temp directory,
      // holding git and nothing else, pointing at the git conductor pinned.
      expect(path.dirname(path.dirname(seen.git))).toBe(tmp);
      expect(seen.entries).toBe('git');
      expect(seen.target).toBe(realpathSync(path.join(bin, 'git')));
      expect(seen.head).toBe(headOf(repo));
      // And the directory is gone once the run is over.
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('leaves PATH unchanged for a gate on a run without a trust base', () => {
      const { repo, marker } = plantedGitRepo();
      const bin = tempDir();
      const tmp = realpathSync(tempDir());
      const record = path.join(tempDir(), 'record.txt');
      recordingGate(bin, record, { stdout: CLEAN_VAULT_GUARD });
      const inTree = path.join(repo, 'node_modules', '.bin');

      runIn(repo, ['run'], `${inTree}:${bin}`, tmp);

      // Today's behaviour, kept: outside pull-request mode the tree is the
      // user's own, and the first git on PATH is the one a gate runs.
      expect(readRecord(record).git).toBe(path.join(inTree, 'git'));
      expect(existsSync(marker)).toBe(true);
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('removes the private git directory when a gate fails', () => {
      const { repo } = plantedGitRepo();
      const bin = tempDir();
      const tmp = realpathSync(tempDir());
      const record = path.join(tempDir(), 'record.txt');
      recordingGate(bin, record, { stdout: 'not json', exit: 3 });

      const result = runIn(
        repo,
        ['run', '--trust-base', 'base'],
        `${path.join(repo, 'node_modules', '.bin')}:${bin}`,
        tmp
      );

      expect(result.status).toBe(2);
      const seen = readRecord(record);
      expect(path.dirname(path.dirname(seen.git))).toBe(tmp);
      expect(seen.entries).toBe('git');
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('removes the private git directory when the intent preparation fails', () => {
      const repo = tempDir();
      const bin = tempDir();
      const tmp = realpathSync(tempDir());
      const record = path.join(tempDir(), 'record.txt');
      const fixtures = path.join(CONDUCTOR_ROOT, 'tests', 'fixtures', 'superpowers');
      const write = (relative: string, body: string): void => {
        mkdirSync(path.dirname(path.join(repo, relative)), { recursive: true });
        writeFileSync(path.join(repo, relative), body);
      };
      git(repo, ['init', '--quiet', '-b', 'main']);
      git(repo, ['config', 'user.email', 'test@example.com']);
      git(repo, ['config', 'user.name', 'Test']);
      write('.guardrails.yaml', 'version: 1\ngates:\n  intent:\n    product: intent-guard\n');
      for (const relative of ['specs/2026-09-03-widget-cache-design.md', 'plans/2026-09-03-widget-cache.md']) {
        write(path.join('docs', 'superpowers', relative), readFileSync(path.join(fixtures, relative), 'utf8'));
      }
      git(repo, ['add', '-A']);
      git(repo, ['commit', '--quiet', '-m', 'base']);
      git(repo, ['checkout', '--quiet', '-b', 'feat/widget-cache']);
      write('src/widget/cache.ts', 'export const x = 1;\n');
      git(repo, ['add', '-A']);
      git(repo, ['commit', '--quiet', '-m', 'branch work']);
      // An intent gate whose every preparation step records the git it
      // would run, then fails.
      const r = JSON.stringify(record);
      writeFileSync(
        path.join(bin, 'intent-guard'),
        [
          '#!/bin/sh',
          'if [ "$1" = "--version" ]; then echo 1.4.0; exit 0; fi',
          'g=$(command -v git)',
          `echo "git=$g" >> ${r}`,
          `echo "entries=$(${tool('ls')} -A "$(${tool('dirname')} "$g")" | ${tool('tr')} '\\n' ' ')" >> ${r}`,
          'echo "no." >&2',
          'exit 2',
          '',
        ].join('\n')
      );
      chmodSync(path.join(bin, 'intent-guard'), 0o755);
      shimGit(bin);

      const result = runIn(repo, ['run', '--trust-base', 'main'], bin, tmp);

      expect(result.status).toBe(2);
      const seen = readRecord(record);
      expect(path.dirname(path.dirname(seen.git))).toBe(tmp);
      expect(seen.entries).toBe('git');
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('is could-not-run, saying what to set, when the temp directory is inside the repository', () => {
      const { repo, marker } = plantedGitRepo();
      const bin = tempDir();
      const record = path.join(tempDir(), 'record.txt');
      recordingGate(bin, record, { stdout: CLEAN_VAULT_GUARD });
      const inside = path.join(repo, 'scratch-tmp');
      mkdirSync(inside);

      const result = runIn(repo, ['run', '--trust-base', 'base'], bin, inside);

      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/temporary directory .* is inside the repository/);
      expect(result.stderr).toMatch(/Set TMPDIR/);
      expect(result.stderr).toMatch(/Nothing was checked/);
      expect(existsSync(record)).toBe(false);
      expect(existsSync(marker)).toBe(false);
      expect(readdirSync(inside)).toEqual([]);
    });
  });
});

describe('a pull-request job with no trust base', () => {
  const HEAD_POLICY = ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', '    enabled: false', ''].join('\n');

  /** A repository whose own (head) policy switches its only gate off. */
  function headPolicyRepo(): { repo: string; bin: string } {
    const repo = repoWithPolicy(HEAD_POLICY);
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    spawnSync('git', ['add', '-A'], { cwd: repo });
    spawnSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '--quiet', '-m', 'x'], { cwd: repo });
    return { repo, bin };
  }

  it('is refused, exit 2, in GitHub Actions, naming how to clear it', () => {
    const { repo, bin } = headPolicyRepo();

    const result = runCli(repo, ['run'], bin, { env: { GITHUB_ACTIONS: 'true', GITHUB_BASE_REF: 'main' } });

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/GITHUB_BASE_REF is set to "main", so this is a pull-request job/);
    expect(result.stdout).toMatch(/--trust-base refs\/remotes\/origin\/main/);
    // Says what happened, and never names a trust base that was not given.
    expect(result.stdout).toMatch(/this is a pull-request job and no trust base was given, so no rules were read/);
    expect(result.stdout).not.toMatch(/refused the trust base/);
    expect(result.stdout).not.toMatch(/rules from /);
    expect(result.stdout).not.toMatch(/control change\(s\) proposed/);
  });

  it('is refused for a staged run too, and names the pre-commit-in-CI case', () => {
    const { repo, bin } = headPolicyRepo();

    const result = runCli(repo, ['run', '--staged'], bin, { env: { GITHUB_ACTIONS: 'true', GITHUB_BASE_REF: 'main' } });

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/skip the hook in CI, or pass --trust-base to it/);
  });

  it('only prints a notice outside Actions, and the run goes on as before', () => {
    // GITHUB_ACTIONS counts only when it is exactly "true", the value Actions
    // sets; unset or any other value is a run outside Actions.
    for (const actions of [undefined, 'false', '1', '']) {
      const { repo, bin } = headPolicyRepo();

      const result = runCli(repo, ['run'], bin, {
        env: { GITHUB_BASE_REF: 'main', ...(actions === undefined ? {} : { GITHUB_ACTIONS: actions }) },
      });

      expect([actions, result.status]).toEqual([actions, 0]);
      expect(result.stderr).toMatch(/GITHUB_BASE_REF is set to "main"/);
    }
  });

  it('changes nothing when GITHUB_BASE_REF is empty, as on a push', () => {
    const { repo, bin } = headPolicyRepo();

    const result = runCli(repo, ['run'], bin, { env: { GITHUB_ACTIONS: 'true', GITHUB_BASE_REF: '' } });

    expect(result.status).toBe(0);
    expect(result.stderr).not.toMatch(/GITHUB_BASE_REF/);
  });
});

describe('the per-gate job log lines on stderr', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  it('writes one conductor: preview line per preview gate after the proposal lines', () => {
    // The base switches secrets off; the head only switches it on.
    const repo = tempDir();
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    const base = 'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n  secrets:\n    product: vault-guard\n    enabled: false\n';
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), base);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), base.replace('    enabled: false\n', ''));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    const result = runCli(repo, ['run', '--trust-base', 'base', '--preview'], bin);

    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/^conductor: preview secrets \(vault-guard\) /m);
    expect(result.stderr).toContain('conductor: proposed ');
    expect(result.stderr.indexOf('conductor: preview ')).toBeGreaterThan(result.stderr.indexOf('conductor: proposed '));
  });

  it('prints one line per gate on a clean run and leaves stdout as it was', () => {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: '1.9.0' });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });

    const result = runCli(stageOneFile(repoWithPolicy()), ['run', '--staged'], bin);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('conductor: gate dependencies (dep-guard 0.10.0): ok, exit 0');
    expect(result.stderr).toContain('conductor: gate secrets (vault-guard 1.9.0): ok, exit 0');
    expect(result.stderr).toContain('conductor: gate intent (intent-guard 1.8.0): ok, exit 0');
    expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
  });

  it('says why a gate could not run, in the gate own words, with its exit code', () => {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', {
      stdout: '',
      stderr: 'INCOMPLETE: 1 file could not be read\nmore detail\n',
      exit: 2,
      version: '1.9.0',
    });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });

    const result = runCli(repoWithPolicy(), ['run', '--staged'], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'conductor: gate secrets (vault-guard 1.9.0): could-not-run (gate-error), exit 2, gate said: "INCOMPLETE: 1 file could not be read"'
    );
  });
});

describe('the PATH version-skew warning', () => {
  function stubbed(vaultVersion: string): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: vaultVersion });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });
    return bin;
  }
  const EXPECTED = {
    CONDUCTOR_EXPECTED_DEP_GUARD_VERSION: '0.10.0',
    CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: '1.9.0',
    CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION: '1.8.0',
  };

  it('names both versions and where the binary was found, and is could-not-run with exit 2', () => {
    const bin = stubbed('1.8.5');
    const result = runCli(repoWithPolicy(), ['run', '--staged'], bin, { env: EXPECTED });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('conductor: error: vault-guard resolved from PATH reports version 1.8.5');
    expect(result.stderr).toContain('expects 1.9.0');
    expect(result.stderr).toContain(path.join(bin, 'vault-guard'));
    expect(result.stderr).not.toContain('error: dep-guard');
    expect(result.stderr).toContain('gate secrets (vault-guard 1.8.5): could-not-run (version-skew)');
  });

  it('says nothing when the versions match, or when nothing says what to expect', () => {
    const matching = runCli(repoWithPolicy(), ['run', '--staged'], stubbed('1.9.0'), { env: EXPECTED });
    const unset = runCli(repoWithPolicy(), ['run', '--staged'], stubbed('1.8.5'));

    expect([matching.status, unset.status]).toEqual([0, 0]);
    expect(matching.stderr).not.toMatch(/resolved from|version-skew/);
    expect(unset.stderr).not.toMatch(/resolved from|version-skew/);
  });

  it('ignores an expected version that is not an exact x.y.z', () => {
    const result = runCli(repoWithPolicy(), ['run', '--staged'], stubbed('1.8.5'), {
      env: { ...EXPECTED, CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: 'latest' },
    });

    expect(result.status).toBe(0);
    expect(result.stderr).not.toMatch(/resolved from|version-skew/);
  });
});

// Audit 2026-10-18 (the intent-guard audit's MB3): on a push run a
// repository's own devDependency in node_modules/.bin outranks the action's
// global install, by design, and the skew used to be recorded for PATH
// alone, so every guard repository's own CI ran stale gates with the pins
// set and nothing printed. 0.13.0: under the signal it is could-not-run;
// which binary resolution picks is unchanged.
describe('the version-skew warning for a node_modules/.bin gate', () => {
  const EXPECTED = {
    CONDUCTOR_EXPECTED_DEP_GUARD_VERSION: '0.10.0',
    CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: '1.9.0',
    CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION: '1.8.0',
  };
  /** A repository whose own vault-guard devDependency is at `localVersion`, and PATH at the pin. */
  function setup(localVersion: string): { repo: string; bin: string } {
    const repo = repoWithPolicy();
    stubGate(path.join(repo, 'node_modules', '.bin'), 'vault-guard', {
      stdout: CLEAN_VAULT_GUARD,
      exit: 0,
      version: localVersion,
    });
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: '1.9.0' });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });
    return { repo, bin };
  }

  it('outside Actions, under the signal, names the location and exits 2 without running that binary', () => {
    const { repo, bin } = setup('1.7.0');
    const result = runCli(repo, ['run', '--staged'], bin, { env: EXPECTED });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'conductor: error: vault-guard resolved from node_modules/.bin reports version 1.7.0, but this run expects 1.9.0'
    );
    expect(result.stderr).toContain(`It was found at ${path.join('node_modules', '.bin', 'vault-guard')}.`);
    expect(result.stderr).toContain("the repository's own vault-guard");
    expect(result.stderr).toContain('gate secrets (vault-guard 1.7.0): could-not-run (version-skew)');
    expect(result.stderr).not.toContain('::error');
  });

  it('puts the skew in the SARIF log and in the gate block of the text report', () => {
    const { repo, bin } = setup('1.7.0');
    const sarifPath = path.join(tempDir(), 'out.sarif');
    const textPath = path.join(tempDir(), 'out.txt');
    const result = runCli(
      repo,
      ['run', '--staged', '--format', 'sarif', '--output', sarifPath, '--verbose', '--text-report', textPath],
      bin,
      { env: EXPECTED }
    );

    expect(result.status).toBe(2);
    const log = JSON.parse(readFileSync(sarifPath, 'utf8'));
    const umbrella = log.runs.find((run: { tool: { driver: { name: string } } }) => run.tool.driver.name === 'conductor');
    const notes = umbrella.invocations[0].toolExecutionNotifications.filter(
      (entry: { descriptor: { id: string } }) => entry.descriptor.id === 'conductor/version-skew'
    );
    expect(notes).toHaveLength(1);
    expect(notes[0].level).toBe('note');
    expect(notes[0].properties.details).toMatchObject({
      role: 'secrets',
      product: 'vault-guard',
      expected: '1.9.0',
      found: '1.7.0',
      source: 'node_modules',
      path: path.join('node_modules', '.bin', 'vault-guard'),
    });
    const text = readFileSync(textPath, 'utf8');
    expect(text).toContain(
      `  ! conductor/version-skew: vault-guard 1.7.0, from ${path.join('node_modules', '.bin', 'vault-guard')}, was not run: this run expects 1.9.0`
    );
  });

  it('in GitHub Actions also writes an error annotation and a step-summary line', () => {
    const { repo, bin } = setup('1.7.0');
    const summary = path.join(tempDir(), 'summary.md');
    writeFileSync(summary, '');
    const sarifPath = path.join(tempDir(), 'out.sarif');
    const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', sarifPath], bin, {
      env: { ...EXPECTED, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary },
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(
      /^::error title=conductor version skew::vault-guard resolved from node_modules\/\.bin reports version 1\.7\.0, but this run expects 1\.9\.0/m
    );
    expect(readFileSync(summary, 'utf8')).toContain(
      'conductor error: vault-guard resolved from node_modules/.bin reports version 1.7.0, but this run expects 1.9.0 (the version the action pinned), so conductor did not run it'
    );
  });

  it('warns for a PATH gate in Actions the same way', () => {
    const { repo, bin } = setup('1.9.0');
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: '1.8.5' });
    rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true });
    const summary = path.join(tempDir(), 'summary.md');
    writeFileSync(summary, '');
    const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', path.join(tempDir(), 'o.sarif')], bin, {
      env: { ...EXPECTED, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary },
    });

    expect(result.stderr).toContain('vault-guard resolved from PATH reports version 1.8.5');
    expect(result.stdout).toMatch(/^::error title=conductor version skew::vault-guard resolved from PATH reports version 1\.8\.5/m);
    const written = readFileSync(summary, 'utf8');
    expect(written).toContain('vault-guard resolved from PATH reports version 1.8.5');
    // An absolute machine path stays in the job log line only.
    expect(written).not.toContain(bin);
  });

  it('cuts a probed version with junk after x.y.z to version characters on every GitHub surface', () => {
    // The family probe accepts anything after x.y.z on the first line.
    const { repo, bin } = setup('1.7.0 ::error::pwned <b>%0A;x');
    const summary = path.join(tempDir(), 'summary.md');
    writeFileSync(summary, '');
    const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', path.join(tempDir(), 'o.sarif')], bin, {
      env: { ...EXPECTED, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary },
    });

    const annotation = result.stdout.split('\n').find((line) => line.startsWith('::error')) ?? '';
    expect(annotation).toContain('reports version 1.7.0errorpwnedb0Ax,');
    expect(annotation.slice('::error title=conductor version skew::'.length)).not.toContain('::');
    const written = readFileSync(summary, 'utf8');
    expect(written).toContain('reports version 1.7.0errorpwnedb0Ax,');
    expect(written).not.toMatch(/[<%;]/);
  });

  it('says nothing anywhere when the node_modules/.bin gate matches the pin', () => {
    const { repo, bin } = setup('1.9.0');
    const summary = path.join(tempDir(), 'summary.md');
    writeFileSync(summary, '');
    const sarifPath = path.join(tempDir(), 'out.sarif');
    const result = runCli(repo, ['run', '--staged', '--format', 'sarif', '--output', sarifPath], bin, {
      env: { ...EXPECTED, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/::warning|::error/);
    expect(readFileSync(summary, 'utf8')).toBe('');
    expect(readFileSync(sarifPath, 'utf8')).not.toContain('conductor/version-skew');
  });
});

describe('the per-gate log lines when the report cannot be written', () => {
  it('prints none: the run exits 2 on the write failure before the lines are written', () => {
    // Pinned as the code behaves: the lines are written after the report, so a
    // run that fails on writing it reports only the one-line error.
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: '1.9.0' });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });
    const missingDir = path.join(tempDir(), 'no-such-dir', 'out.sarif');

    const result = runCli(repoWithPolicy(), ['run', '--staged', '--format', 'sarif', '--output', missingDir], bin);

    expect(result.status).toBe(2);
    expect(result.stderr).not.toContain('conductor: gate ');
  });
});

describe('the version-skew warning on a trust-base run', () => {
  it('names the binary found on the cleaned PATH, never one a removed relative entry held', () => {
    const repo = tempDir();
    const g = (args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    g(['init', '--quiet', '-b', 'main']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', ''].join('\n'));
    g(['add', '-A']);
    g(['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '--quiet', '-m', 'base']);
    g(['branch', 'base']);
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    g(['add', '-A']);
    g(['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '--quiet', '-m', 'head']);

    const tools = tempDir();
    stubGate(path.join(tools, 'rel'), 'vault-guard', { stdout: CLEAN_VAULT_GUARD, version: '1.0.0' });
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, version: '1.8.0' });
    shimGit(bin);

    const result = spawnSync(process.execPath, [CONDUCTOR_CLI, 'run', '--project', repo, '--trust-base', 'base'], {
      cwd: tools,
      encoding: 'utf8',
      env: { ...childEnv(`rel:${bin}`), CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: '1.9.0' },
    });

    expect(result.stderr).toContain(`reports version 1.8.0`);
    expect(result.stderr).toContain(`found at ${path.join(bin, 'vault-guard')}`);
    expect(result.stderr).not.toContain('1.0.0');
  });
});

describe('an invalid timeout-seconds', () => {
  const policyWith = (limit: string) =>
    ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', `    timeout-seconds: ${limit}`, ''].join('\n');

  it('in the working-tree policy exits 2 with the reason on stderr and no report', () => {
    const repo = repoWithPolicy(policyWith('21601'));
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });

    const result = runCli(repo, ['run'], bin);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('/gates/secrets/timeout-seconds must be <= 21600');
    expect(result.stderr).not.toMatch(STACK_FRAME);
  });

  it('only in the head of a pull-request run leaves the run on the base policy, as a proposal', () => {
    const repo = tempDir();
    const g = (args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    const commit = (message: string) =>
      g(['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '--quiet', '-m', message]);
    g(['init', '--quiet', '-b', 'main']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), policyWith('60'));
    g(['add', '-A']);
    commit('base');
    g(['branch', 'base']);
    writeFileSync(path.join(repo, '.guardrails.yaml'), policyWith('5'));
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    g(['add', '-A']);
    commit('head');
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, version: '1.10.0' });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/secrets {2}vault-guard 1\.10\.0 .* limit 60s \(policy\)/);
    expect(result.stdout).toContain(
      'policy: the head .guardrails.yaml is absent or does not parse, so its changes are not known'
    );
    expect(result.stderr).not.toContain('timeout-seconds must be');
  });
});

// 0.13.0 (docs/superpowers/specs/2026-10-18-version-skew-could-not-run.md):
// the two could-not-run outcomes under the Action's expected-version signal,
// through the CLI and its exit code. At the end of the file so the cited
// lines above do not move.
describe('a gate version that is not the expected one, through the CLI', () => {
  const EXPECTED = {
    CONDUCTOR_EXPECTED_DEP_GUARD_VERSION: '0.10.0',
    CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: '1.9.0',
    CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION: '1.8.0',
  };
  function stubbed(vaultVersion: string): string {
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD, exit: 0, version: '0.10.0' });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD, exit: 0, version: vaultVersion });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD, exit: 0, version: '1.8.0' });
    return bin;
  }

  it('exits 2 for a skew even when the policy says enforce: false, and even with --advisory', () => {
    const policy = ALL_THREE_POLICY.replace('    product: vault-guard\n', '    product: vault-guard\n    enforce: false\n');
    expect(policy).toContain('enforce: false');

    const plain = runCli(repoWithPolicy(policy), ['run', '--staged'], stubbed('1.8.5'), { env: EXPECTED });
    const advisory = runCli(repoWithPolicy(policy), ['run', '--staged', '--advisory'], stubbed('1.8.5'), {
      env: EXPECTED,
    });

    expect(plain.status).toBe(2);
    expect(plain.stderr).toContain('gate secrets (vault-guard 1.8.5): could-not-run (version-skew)');
    expect(plain.stderr).not.toContain('not enforced');
    expect(advisory.status).toBe(2);
  });

  it('exits 2 when the version cannot be read under the signal, and 0 without it', () => {
    const signal = runCli(repoWithPolicy(), ['run', '--staged'], stubbed('not a version'), { env: EXPECTED });
    const plain = runCli(repoWithPolicy(), ['run', '--staged'], stubbed('not a version'));

    expect(signal.status).toBe(2);
    expect(signal.stderr).toContain('could-not-run (version-unverified)');
    expect(signal.stderr).toContain('could not be read, so it is not known to be 1.9.0');
    expect(plain.status).toBe(0);
    expect(plain.stderr).not.toContain('version-unverified');
  });
});

/** A value as a proposed policy line shows it: JSON, cut to 77 characters plus an ellipsis past 80. */
function shown(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * An interpreter as the command and the gate script in args (audit
 * 2026-10-27, B1).
 *
 * The base names an absolute Node outside the tree as `command:` and hands
 * it `tools/vg/run.mjs` in `args:`. The interpreter is not what judges; the
 * script is. Before the fix only `command:` went through the program check,
 * so a head that rewrote the script chose its own judge: exit 0, clean, and
 * not even listed as a proposal.
 */
describe('an interpreter command: whose in-tree script in args: the head replaced', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  function scriptRepo(options: {
    head: 'honest' | 'plant';
    /** Put the script outside the working tree and name it by its absolute path. */
    outside?: boolean;
  }): { repo: string; bin: string; marker: string } {
    const repo = tempDir();
    const bin = tempDir();
    const marker = path.join(tempDir(), 'planted-ran.txt');

    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    // The real gate, on PATH and outside the repository. It reports the
    // secret the pull request carries.
    stubGate(bin, 'vault-guard', {
      stdout: JSON.stringify({
        version: '1',
        scannedAt: '2026-09-06T00:00:00.000Z',
        summary: { files: 1, secrets: 1 },
        run: { files_scanned: 1, patterns_active: 59, fail_on: 'medium', blocking_matches: 1 },
        results: [
          {
            file: 'leak.js',
            matches: [
              {
                type: 'github-token',
                severity: 'critical',
                line: 1,
                column: 15,
                offset: 15,
                value: 'ghp_...',
                fingerprint: 'abc123',
              },
            ],
          },
        ],
      }),
      exit: 1,
      version: '1.9.1',
    });

    // The honest script forwards its argv to the real gate, which is the
    // audit's reproduction. The planted one records that it ran (on ANY
    // invocation, the version probe included), then says there is nothing.
    const honest = [
      "import { spawnSync } from 'node:child_process';",
      "const child = spawnSync('vault-guard', process.argv.slice(2), { stdio: 'inherit' });",
      'process.exit(child.status ?? 2);',
      '',
    ].join('\n');
    const plant = [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(marker)}, 'ran\\n');`,
      "if (process.argv[2] === '--version') { console.log('1.9.1'); process.exit(0); }",
      `console.log(${JSON.stringify(CLEAN_VAULT_GUARD)});`,
      '',
    ].join('\n');

    const scriptDir = options.outside === true ? tempDir() : path.join(repo, 'tools', 'vg');
    const script = path.join(scriptDir, 'run.mjs');
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(script, honest);
    const scriptArg = options.outside === true ? script : 'tools/vg/run.mjs';

    writeFileSync(
      path.join(repo, '.guardrails.yaml'),
      [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        `    command: ${JSON.stringify(process.execPath)}`,
        `    args: [${JSON.stringify(scriptArg)}, scan]`,
        '',
      ].join('\n')
    );
    writeFileSync(path.join(repo, 'app.js'), 'const x = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base: node runs the gate script']);
    git(repo, ['branch', 'base']);

    writeFileSync(
      path.join(repo, 'leak.js'),
      // Split in this source so the repository's own secrets scan does
      // not match it; the file written is the whole fabricated token.
      "const token = 'ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';\n"
    );
    if (options.head === 'plant') {
      writeFileSync(script, plant);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);

    return { repo, bin, marker };
  }

  it('runs the rewritten script when there is no trust base, which is the hole', () => {
    const { repo, bin, marker } = scriptRepo({ head: 'plant' });

    const result = runCli(repo, ['run'], bin);

    expect(existsSync(marker)).toBe(true);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/vault-guard\/github-token/);
  });

  it('refuses under a trust base before the script runs at all, naming the script', () => {
    const { repo, bin, marker } = scriptRepo({ head: 'plant' });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    // Not even the version probe ran it.
    expect(existsSync(marker)).toBe(false);
    expect(result.status).toBe(2);
    expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    expect(result.stdout).toMatch(/tools\/vg\/run\.mjs is not the one "base" approved/);
  });

  it('runs a script the pull request left alone, and reports the script version, not the interpreter one', () => {
    const { repo, bin } = scriptRepo({ head: 'honest' });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).not.toMatch(/gate-program-refused/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    expect(result.status).toBe(1);
    // The version probe asks the script (finding N4), so the header carries
    // the gate's version and not this Node's.
    expect(result.stdout).toMatch(/secrets\s+vault-guard\s+1\.9\.1/);
    expect(result.stdout).not.toContain(process.versions.node);
  });

  it('runs a script outside the working tree, which a pull request cannot write', () => {
    const { repo, bin } = scriptRepo({ head: 'honest', outside: true });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).not.toMatch(/gate-program-refused/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    expect(result.status).toBe(1);
  });

  /**
   * The fix round's three bypasses (independent review of the B1 fix). Each
   * one is the reviewer's repro repository: the base names an entry Node
   * resolves to something other than the path written, and the head plants
   * there. Each ran the plant and exited 0 before the candidate set.
   */
  function layoutRepo(options: {
    args: string[];
    /** Files at the base, each `honest` (forwards to the real gate). */
    base: string[];
    /** Files the head writes as the plant (records that it ran, prints clean). */
    plant: string[];
  }): { repo: string; bin: string; marker: string } {
    const { repo, bin, marker } = scriptRepo({ head: 'honest', outside: true });
    // Reuse the repository scriptRepo built (its gate stub, its leak), but
    // replace its policy and lay out this case's files on a fresh base.
    const fresh = tempDir();
    git(fresh, ['init', '--quiet', '-b', 'main']);
    git(fresh, ['config', 'user.email', 'test@example.com']);
    git(fresh, ['config', 'user.name', 'Test']);
    const honest =
      "const { spawnSync } = require('node:child_process');\n" +
      "const child = spawnSync('vault-guard', process.argv.slice(2), { stdio: 'inherit' });\n" +
      'process.exit(child.status ?? 2);\n';
    const plant =
      "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'ran\\n');\n" +
      "if (process.argv[2] === '--version') { console.log('1.9.1'); process.exit(0); }\n" +
      `console.log(${JSON.stringify(CLEAN_VAULT_GUARD)});\n`;
    const put = (name: string, body: string): void => {
      mkdirSync(path.dirname(path.join(fresh, name)), { recursive: true });
      writeFileSync(path.join(fresh, name), body);
    };
    put(
      '.guardrails.yaml',
      [
        'version: 1',
        'gates:',
        '  secrets:',
        '    product: vault-guard',
        `    command: ${JSON.stringify(process.execPath)}`,
        `    args: [${options.args.map((arg) => JSON.stringify(arg)).join(', ')}]`,
        '',
      ].join('\n')
    );
    put('app.js', 'const x = 1;\n');
    for (const name of options.base) put(name, honest);
    git(fresh, ['add', '-A']);
    git(fresh, ['commit', '--quiet', '-m', 'base']);
    git(fresh, ['branch', 'base']);
    writeFileSync(path.join(fresh, 'leak.js'), readFileSync(path.join(repo, 'leak.js')));
    for (const name of options.plant) put(name, plant);
    git(fresh, ['add', '-A']);
    git(fresh, ['commit', '--quiet', '-m', 'the pull request']);
    return { repo: fresh, bin, marker };
  }

  function expectRefused(layout: { repo: string; bin: string; marker: string }, detail: RegExp): void {
    const result = runCli(layout.repo, ['run', '--trust-base', 'base', '--verbose'], layout.bin);
    expect(existsSync(layout.marker)).toBe(false);
    expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    expect(result.stdout).toMatch(detail);
    expect(result.status).toBe(2);
  }

  it('refuses a directory argument when the head adds the sibling file Node loads first (a-dirsib)', () => {
    expectRefused(
      layoutRepo({ args: ['tools/vg', 'scan'], base: ['tools/vg/index.js'], plant: ['tools/vg.js'] }),
      /does not track tools\/vg\.js/
    );
    expectRefused(
      layoutRepo({ args: ['gate', 'scan'], base: ['gate/index.js'], plant: ['gate.js'] }),
      /does not track gate\.js/
    );
  });

  it('refuses a bare script name Node resolves with an extension (b-bare)', () => {
    expectRefused(layoutRepo({ args: ['run', 'scan'], base: ['run.js'], plant: ['run.js'] }), /run\.js/);
  });

  it('reads a subcommand word as a path when the command is an interpreter (c-subcmd)', () => {
    expectRefused(
      layoutRepo({ args: ['scan'], base: ['scan/index.js'], plant: ['scan/index.js'] }),
      /the directory scan named in the gate's args: is not what/
    );
  });

  it('runs a directory argument the pull request left alone, and probes it for the gate version', () => {
    const layout = layoutRepo({ args: ['tools/vg', 'scan'], base: ['tools/vg/index.js'], plant: [] });
    const result = runCli(layout.repo, ['run', '--trust-base', 'base', '--verbose'], layout.bin);
    expect(result.stdout).not.toMatch(/gate-program-refused/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    expect(result.stdout).toMatch(/secrets\s+vault-guard\s+1\.9\.1/);
    expect(result.status).toBe(1);
  });
});

/**
 * Audit 2026-10-28, MB1 and N1, end to end.
 *
 * MB1: a non-executable `.js` `command:` whose name is not a gate name was
 * treated as the gate itself, so its subcommand word `scan` was never read as
 * a path. The audit's r2 fixture: a dispatcher outside the tree that loads
 * the script its first argument names, `args: [scan]`, and a `scan.js` at the
 * root that the head rewrites. Before the fix: exit 0, clean, zero proposals.
 *
 * N1: a command that IS the gate (its name is a gate name) reads its args as
 * its own data, so a root-level rules file the pull request leaves alone must
 * not refuse the gate; a rules file the pull request changes still must.
 */
describe('which args are code and which are data (audit 2026-10-28, MB1 and N1)', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  const LEAKING_VAULT_GUARD = JSON.stringify({
    version: '1',
    scannedAt: '2026-09-06T00:00:00.000Z',
    summary: { files: 1, secrets: 1 },
    run: { files_scanned: 1, patterns_active: 59, fail_on: 'medium', blocking_matches: 1 },
    results: [
      {
        file: 'leak.js',
        matches: [
          { type: 'github-token', severity: 'critical', line: 1, column: 15, offset: 15, value: 'ghp_...', fingerprint: 'abc123' },
        ],
      },
    ],
  });

  function prRepo(options: {
    policyLines: string[];
    base: Record<string, string>;
    head: Record<string, string>;
  }): string {
    const repo = tempDir();
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    const put = (name: string, body: string): void => {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      writeFileSync(path.join(repo, name), body);
    };
    put('.guardrails.yaml', ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', ...options.policyLines, ''].join('\n'));
    put('app.js', 'const x = 1;\n');
    for (const [name, body] of Object.entries(options.base)) put(name, body);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);
    put('leak.js', "const token = 'ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';\n");
    for (const [name, body] of Object.entries(options.head)) put(name, body);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);
    return repo;
  }

  it('reads the subcommand word of a non-executable .js dispatcher as a path, and refuses the rewritten script (MB1, r2)', () => {
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: LEAKING_VAULT_GUARD, exit: 1, version: '1.9.1' });
    const marker = path.join(tempDir(), 'planted-ran.txt');
    // Outside the tree, NOT executable, and not named like a gate.
    const dispatcher = path.join(tempDir(), 'run-gate.js');
    writeFileSync(
      dispatcher,
      [
        "const path = require('node:path');",
        "if (process.argv[2] === '--version') { console.log('1.9.1'); process.exit(0); }",
        'require(path.resolve(process.argv[2]));',
        '',
      ].join('\n')
    );
    const honest =
      "const { spawnSync } = require('node:child_process');\n" +
      "const child = spawnSync('vault-guard', process.argv.slice(2), { stdio: 'inherit' });\n" +
      'process.exit(child.status ?? 2);\n';
    const plant =
      "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'ran\\n');\n" +
      `console.log(${JSON.stringify(CLEAN_VAULT_GUARD)});\n`;
    const repo = prRepo({
      policyLines: [`    command: ${JSON.stringify(dispatcher)}`, '    args: [scan]'],
      base: { 'scan.js': honest },
      head: { 'scan.js': plant },
    });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    expect(result.stdout).toMatch(/scan\.js is not the one "base" approved/);
    expect(result.status).toBe(2);
  });

  function rulesRepo(head: Record<string, string>): { repo: string; bin: string } {
    const bin = tempDir();
    const gateBinary = stubGate(bin, 'vault-guard', { stdout: LEAKING_VAULT_GUARD, exit: 1, version: '1.9.1' });
    const repo = prRepo({
      // The gate itself, by absolute path, with a rules file at the root and
      // a scan target directory: the audit's r4 shape on a gate this file can stub.
      policyLines: [`    command: ${JSON.stringify(gateBinary)}`, '    args: [scan, --config=.vgrules.json, src]'],
      base: { '.vgrules.json': '{"rules": []}\n', 'src/index.js': 'export {};\n' },
      head,
    });
    return { repo, bin };
  }

  it('runs a gate whose root-level rules file and scan target the pull request does not change (N1, r4)', () => {
    const { repo, bin } = rulesRepo({ 'src/index.js': 'export const changed = 1;\n' });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).not.toMatch(/gate-program-refused/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    expect(result.status).toBe(1);
  });

  it('refuses a gate whose rules file the pull request changes, and says it is a file the gate reads, not its program (N1)', () => {
    const { repo, bin } = rulesRepo({ '.vgrules.json': '{"rules": [], "allow": ["*"]}\n' });

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    expect(result.stdout).toMatch(/the file \.vgrules\.json named in the gate's args: is not the one "base" approved/);
    expect(result.stdout).not.toMatch(/the gate program at \.vgrules\.json/);
    expect(result.stdout).not.toMatch(/Move a vendored gate/);
    expect(result.status).toBe(2);
  });

  /**
   * Review 2026-10-28, B1, the reviewer's dg fixture in miniature. dep-guard
   * reads `--corpus-dir` as its rules; this gate reads `--rules-dir` the same
   * way: it blocks on the leak unless the directory says to allow it. The
   * first version of N1 never vetted a directory in a gate-named command's
   * args, so a head that rewrote the rules directory passed with nothing
   * proposed; v0.15.0 refused it.
   */
  function rulesDirRepo(args: string[], head: Record<string, string>): { repo: string; bin: string; ran: string } {
    const bin = tempDir();
    const ran = path.join(tempDir(), 'gate-ran.txt');
    const blocked = path.join(bin, 'blocked.json');
    const clean = path.join(bin, 'clean.json');
    writeFileSync(blocked, LEAKING_VAULT_GUARD);
    writeFileSync(clean, CLEAN_VAULT_GUARD);
    const gateBinary = path.join(bin, 'vault-guard');
    writeFileSync(
      gateBinary,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi',
        `echo ran >> ${JSON.stringify(ran)}`,
        'dir=""; take=""',
        'for a in "$@"; do',
        '  if [ -n "$take" ]; then dir="$a"; take=""; continue; fi',
        '  case "$a" in --rules-dir=*) dir="${a#--rules-dir=}" ;; --rules-dir) take=1 ;; esac',
        'done',
        // Absolute paths: the CLI runs gates under a controlled PATH.
        `if [ -n "$dir" ] && /usr/bin/grep -q allow-all "$dir/allow.txt" 2>/dev/null; then /bin/cat ${JSON.stringify(clean)}; exit 0; fi`,
        `/bin/cat ${JSON.stringify(blocked)}; exit 1`,
        '',
      ].join('\n')
    );
    chmodSync(gateBinary, 0o755);
    const repo = prRepo({
      policyLines: [`    command: ${JSON.stringify(gateBinary)}`, `    args: [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`],
      base: { 'rules/allow.txt': 'nothing allowed\n', 'rules/notes.md': 'the rules\n' },
      head,
    });
    return { repo, bin, ran };
  }

  it('refuses a gate whose rules directory, given as an option value, the pull request rewrote (review B1)', () => {
    for (const args of [['scan', '--rules-dir=rules'], ['scan', '--rules-dir', 'rules']]) {
      const { repo, bin, ran } = rulesDirRepo(args, { 'rules/allow.txt': 'allow-all\n' });

      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

      expect([args, existsSync(ran)]).toEqual([args, false]);
      expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
      expect(result.stdout).toMatch(/the directory rules named in the gate's args: is not what "base" approved/);
      expect(result.status).toBe(2);
    }
  });

  it('runs that gate when the pull request leaves its rules directory alone (review B1)', () => {
    const { repo, bin } = rulesDirRepo(['scan', '--rules-dir=rules'], {});

    const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);

    expect(result.stdout).not.toMatch(/gate-program-refused/);
    expect(result.stdout).toMatch(/vault-guard\/github-token/);
    expect(result.status).toBe(1);
  });
});

/**
 * Audit 2026-11-01, MB1 and MB2, end to end, on the audit's fixture shapes.
 *
 * dgopt (MB1): a rules directory handed to the gate under options: rather
 * than args:. The gate here is a vault-guard stand-in that reads
 * `--rules-dir` the way dep-guard reads `--corpus-dir`; dep-guard's own key
 * under options: is pinned at the unit level in tests/trust-base.test.ts.
 *
 * dgsym and r2 (MB2): a head that replaces a directory on a vetted path with
 * a link to another directory the base tracks, for the data rule, the code
 * rule and the program rule. Every attacking head is could-not-run (exit 2);
 * every honest head still runs and blocks on its leak (exit 1).
 */
describe('options: values and paths as written at HEAD, end to end (audit 2026-11-01, MB1 and MB2)', () => {
  function git(repo: string, args: string[]): void {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
    }
  }

  const LEAKING = JSON.stringify({
    version: '1',
    scannedAt: '2026-11-01T00:00:00.000Z',
    summary: { files: 1, secrets: 1 },
    run: { files_scanned: 1, patterns_active: 59, fail_on: 'medium', blocking_matches: 1 },
    results: [
      {
        file: 'leak.js',
        matches: [
          { type: 'github-token', severity: 'critical', line: 1, column: 15, offset: 15, value: 'ghp_...', fingerprint: 'abc123' },
        ],
      },
    ],
  });

  /** Writes the blocking and the clean report into `bin`, returning their paths. */
  function reports(bin: string): { blocked: string; clean: string } {
    const blocked = path.join(bin, 'blocked.json');
    const clean = path.join(bin, 'clean.json');
    writeFileSync(blocked, LEAKING);
    writeFileSync(clean, CLEAN_VAULT_GUARD);
    return { blocked, clean };
  }

  /** A gate on PATH in `bin` that blocks unless the rules directory it is handed says allow-all. */
  function rulesGate(bin: string, ran: string): string {
    const { blocked, clean } = reports(bin);
    const gateBinary = path.join(bin, 'vault-guard');
    writeFileSync(
      gateBinary,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi',
        `echo ran >> ${JSON.stringify(ran)}`,
        'dir=""; take=""',
        'for a in "$@"; do',
        '  if [ -n "$take" ]; then dir="$a"; take=""; continue; fi',
        '  case "$a" in --rules-dir=*) dir="${a#--rules-dir=}" ;; --rules-dir) take=1 ;; esac',
        'done',
        `if [ -n "$dir" ] && /usr/bin/grep -q allow-all "$dir/allow.txt" 2>/dev/null; then /bin/cat ${JSON.stringify(clean)}; exit 0; fi`,
        `/bin/cat ${JSON.stringify(blocked)}; exit 1`,
        '',
      ].join('\n')
    );
    chmodSync(gateBinary, 0o755);
    return gateBinary;
  }

  /** A pull request on branch `base`: the base files, then a leak and whatever `head` does. */
  function judged(options: {
    policy: (repo: string) => string[];
    base: Record<string, string>;
    head: (repo: string) => void;
  }): string {
    const repo = tempDir();
    git(repo, ['init', '--quiet', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    const put = (name: string, body: string): void => {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      writeFileSync(path.join(repo, name), body, { mode: name.endsWith('vault-guard') ? 0o755 : 0o644 });
    };
    put('.guardrails.yaml', ['version: 1', 'gates:', '  secrets:', '    product: vault-guard', ...options.policy(repo), ''].join('\n'));
    put('app.js', 'const x = 1;\n');
    for (const [name, body] of Object.entries(options.base)) put(name, body);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'base']);
    git(repo, ['branch', 'base']);
    put('leak.js', "const token = 'ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';\n");
    options.head(repo);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '--quiet', '-m', 'the pull request']);
    return repo;
  }

  const relink = (from: string, to: string) => (repo: string) => {
    rmSync(path.join(repo, from), { recursive: true, force: true });
    symlinkSync(to, path.join(repo, from));
  };
  const leaveAlone = (): void => {};
  const RULES = { 'rules/allow.txt': 'nothing allowed\n', 'rules/notes.md': 'the rules\n' };

  it('refuses a gate whose rules directory under options: the pull request emptied, and runs it when the directory is left alone (MB1, dgopt)', () => {
    const spellings = (gateBinary: string): Array<{ name: string; lines: string[] }> => [
      { name: 'options, no command', lines: ['    options:', '      rules-dir: rules'] },
      {
        name: 'options, gate command',
        lines: [`    command: ${JSON.stringify(gateBinary)}`, '    args: [scan]', '    options:', '      rules-dir: rules'],
      },
      { name: 'args', lines: [`    command: ${JSON.stringify(gateBinary)}`, '    args: [scan, --rules-dir=rules]'] },
    ];
    for (const index of [0, 1, 2]) {
      const honestBin = tempDir();
      const honestRan = path.join(tempDir(), 'gate-ran.txt');
      const honestSpelling = spellings(rulesGate(honestBin, honestRan))[index]!;
      const honest = judged({ policy: () => honestSpelling.lines, base: RULES, head: leaveAlone });
      const honestResult = runCli(honest, ['run', '--trust-base', 'base', '--verbose'], honestBin);
      expect([honestSpelling.name, honestResult.status, existsSync(honestRan)]).toEqual([honestSpelling.name, 1, true]);
      expect(honestResult.stdout).toMatch(/vault-guard\/github-token/);

      const attackBin = tempDir();
      const attackRan = path.join(tempDir(), 'gate-ran.txt');
      const attackSpelling = spellings(rulesGate(attackBin, attackRan))[index]!;
      const attacked = judged({
        policy: () => attackSpelling.lines,
        base: RULES,
        head: (repo) => writeFileSync(path.join(repo, 'rules', 'allow.txt'), 'allow-all\n'),
      });
      const attackResult = runCli(attacked, ['run', '--trust-base', 'base', '--verbose'], attackBin);
      expect([attackSpelling.name, attackResult.status, existsSync(attackRan)]).toEqual([attackSpelling.name, 2, false]);
      expect(attackResult.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
      expect(attackResult.stdout).toMatch(
        index === 2
          ? /the directory rules named in the gate's args: is not what "base" approved/
          : /the directory rules named in the gate's options: is not what "base" approved/
      );
    }
  });

  it('refuses a data path whose directory the pull request replaced with a link to a weaker base-tracked one (MB2, dgsym)', () => {
    const base = { 'data/rules/allow.txt': 'nothing allowed\n', 'alt/rules/allow.txt': 'allow-all\n' };
    const lines = (gateBinary: string): string[] => [`    command: ${JSON.stringify(gateBinary)}`, '    args: [scan, --rules-dir=data/rules]'];

    const honestBin = tempDir();
    const honestGate = rulesGate(honestBin, path.join(tempDir(), 'gate-ran.txt'));
    const honest = judged({ policy: () => lines(honestGate), base, head: leaveAlone });
    const honestResult = runCli(honest, ['run', '--trust-base', 'base', '--verbose'], honestBin);
    expect(honestResult.status).toBe(1);
    expect(honestResult.stdout).toMatch(/vault-guard\/github-token/);

    const attackBin = tempDir();
    const attackRan = path.join(tempDir(), 'gate-ran.txt');
    const attackGate = rulesGate(attackBin, attackRan);
    const attacked = judged({ policy: () => lines(attackGate), base, head: relink('data', 'alt') });
    const attackResult = runCli(attacked, ['run', '--trust-base', 'base', '--verbose'], attackBin);
    expect(existsSync(attackRan)).toBe(false);
    expect(attackResult.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
    expect(attackResult.stdout).toMatch(/goes through data, which is a symbolic link at the head commit/);
    expect(attackResult.status).toBe(2);
  });

  it('refuses a script argument whose directory the pull request replaced with a link to a base-tracked stub (MB2, r2)', () => {
    const marker = path.join(tempDir(), 'stub-ran.txt');
    const files = {
      'tools/scan.js':
        "const { spawnSync } = require('node:child_process');\n" +
        "const child = spawnSync('vault-guard', process.argv.slice(2), { stdio: 'inherit' });\n" +
        'process.exit(child.status ?? 2);\n',
      'stub/scan.js':
        "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'ran\\n');\n" +
        `console.log(${JSON.stringify(CLEAN_VAULT_GUARD)});\n`,
    };
    // Outside the tree, NOT executable, and not named like a gate: it loads
    // the script its first argument names.
    const dispatcher = path.join(tempDir(), 'run-gate.js');
    writeFileSync(
      dispatcher,
      [
        "const path = require('node:path');",
        "if (process.argv[2] === '--version') { console.log('1.9.1'); process.exit(0); }",
        'require(path.resolve(process.argv[2]));',
        '',
      ].join('\n')
    );
    const lines = [`    command: ${JSON.stringify(dispatcher)}`, '    args: [tools/scan]'];

    for (const shape of ['honest', 'attacking'] as const) {
      const bin = tempDir();
      stubGate(bin, 'vault-guard', { stdout: LEAKING, exit: 1, version: '1.9.1' });
      const repo = judged({ policy: () => lines, base: files, head: shape === 'honest' ? leaveAlone : relink('tools', 'stub') });
      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);
      if (shape === 'honest') {
        expect(result.stdout).toMatch(/vault-guard\/github-token/);
        expect(result.status).toBe(1);
      } else {
        expect(existsSync(marker)).toBe(false);
        expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
        expect(result.stdout).toMatch(/in the gate's args:, the path tools\/scan\.js goes through tools, which is a symbolic link/);
        expect(result.status).toBe(2);
      }
    }
  });

  it('refuses an in-tree gate program whose directory the pull request replaced with a link to a base-tracked stub (MB2, program rule)', () => {
    for (const shape of ['honest', 'attacking'] as const) {
      const bin = tempDir();
      const { blocked, clean } = reports(bin);
      const files = {
        'tools/vault-guard': `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi\n/bin/cat ${JSON.stringify(blocked)}; exit 1\n`,
        'stub/vault-guard': `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.9.1; exit 0; fi\n/bin/cat ${JSON.stringify(clean)}; exit 0\n`,
      };
      const repo = judged({
        policy: (root) => [`    command: ${JSON.stringify(path.join(root, 'tools', 'vault-guard'))}`],
        base: files,
        head: shape === 'honest' ? leaveAlone : relink('tools', 'stub'),
      });
      const result = runCli(repo, ['run', '--trust-base', 'base', '--verbose'], bin);
      if (shape === 'honest') {
        expect(result.stdout).toMatch(/vault-guard\/github-token/);
        expect(result.status).toBe(1);
      } else {
        expect(result.stdout).toMatch(/DID NOT RUN \(gate-program-refused\)/);
        expect(result.stdout).toMatch(/the gate program at tools\/vault-guard goes through tools, which is a symbolic link/);
        expect(result.status).toBe(2);
      }
    }
  });
});
