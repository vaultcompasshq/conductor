import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { childEnv } from './helpers/child-env.js';
import { CLEAN_DEP_GUARD, stubGate } from './helpers/stub-gate.js';

/**
 * Issue 203: the hook init wrote is on disk, and git runs its pre-commit
 * hook from somewhere else. Everything here is the built CLI against real
 * repositories, and the claim the notice makes is checked against what a
 * real commit runs (commitRuns).
 */
const TESTS = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(TESTS, '..', 'dist', 'cli.js');
const BLOCKING_DEP_GUARD = readFileSync(path.join(TESTS, 'fixtures', 'dep-guard-0.2.0-blocking.json'), 'utf8');
const GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const POLICY = 'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n';

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-inactive-')));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function gitRepo(): string {
  const repo = tempDir();
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, '.guardrails.yaml'), POLICY);
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'baseline');
  return repo;
}

function executable(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

/** A PATH with a stub dep-guard, the standard utilities, and git, optionally broken for one question. */
function binDir(options: { blocking?: boolean; gitFailsOn?: string } = {}): string {
  const bin = tempDir();
  stubGate(
    bin,
    'dep-guard',
    options.blocking === true ? { stdout: BLOCKING_DEP_GUARD, exit: 1 } : { stdout: CLEAN_DEP_GUARD }
  );
  const broken = options.gitFailsOn === undefined ? '' : `case "$*" in *${options.gitFailsOn}*) exit 1 ;; esac\n`;
  executable(path.join(bin, 'git'), `#!/bin/sh\n${broken}exec ${GIT} "$@"\n`);
  return bin;
}

function cli(cwd: string, args: string[], bin = binDir(), env: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...childEnv([bin, '/bin', '/usr/bin'].join(path.delimiter)), ...env },
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** A repository with the hook installed by init, under `hooksPath` when one is given. */
function installed(hooksPath?: string): string {
  const repo = gitRepo();
  if (hooksPath !== undefined) {
    git(repo, 'config', 'core.hooksPath', hooksPath);
  }
  expect(cli(repo, ['init', '--hook']).status).toBe(0);
  return repo;
}

/** The notice lines in some output, without what comes before the sentence. */
function notices(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.includes('is installed but inactive'))
    .map((line) => line.replace(/^(conductor|Note): /, ''));
}

/** What `conductor run` says about the hook. The report on stdout never says it. */
function runSays(cwd: string, args: string[] = [], env: Record<string, string> = {}): string[] {
  const run = cli(cwd, ['run', ...args], binDir(), env);
  expect(run.status).toBe(0);
  expect(notices(run.stdout)).toEqual([]);
  return notices(run.stderr);
}

/**
 * Which of the files at `hooks` one real commit runs. Replaces each with a
 * marker, so call this last, and name every hook git could run: one init
 * wrote and left in place is conductor's real hook, which blocks the commit
 * on a machine with no conductor on PATH. The commit's PATH has none, so
 * that is the same everywhere.
 */
function hooksRun(hooks: string[], cwd: string, env: Record<string, string> = {}): string[] {
  const markers = hooks.map((hook) => {
    const marker = path.join(tempDir(), 'ran');
    executable(hook, `#!/bin/sh\necho ran > '${marker}'\n`);
    return { hook, marker };
  });
  const bin = tempDir();
  executable(path.join(bin, 'git'), `#!/bin/sh\nexec ${GIT} "$@"\n`);
  const commit = spawnSync(GIT, ['commit', '--quiet', '--allow-empty', '-m', 'probe'], {
    cwd,
    encoding: 'utf8',
    env: { ...childEnv([bin, '/bin', '/usr/bin'].join(path.delimiter)), ...env },
  });
  if (commit.status !== 0) {
    throw new Error(`the probe commit exited ${commit.status}:\n${commit.stdout}${commit.stderr}`);
  }
  return markers.filter(({ marker }) => existsSync(marker)).map(({ hook }) => hook);
}

/** Whether a real commit runs the file at `hook`. */
function commitRuns(hook: string, cwd: string, env: Record<string, string> = {}): boolean {
  return hooksRun([hook], cwd, env).length === 1;
}

const says = (hook: string, where: string, fix: string): string =>
  `the pre-commit hook conductor init wrote, ${hook}, is installed but inactive: git looks for its ` +
  `pre-commit hook in ${where}, so a commit does not run it. ${fix}`;
const LOCAL = 'Run "git config core.hooksPath .git/hooks" to make git run it in this repository';
const REINSTALL = '"conductor init --hook" to write the hook where git looks now.';

const HUSKY_9_DISPATCHER = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"';
const HUSKY_9_SHIM =
  '#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n[ ! -f "$s" ] && exit 0\nsh -e "$s" "$@"\n';

/** What husky 9's install leaves: its generated directory, and git pointed at it. */
function installHusky9(repo: string): void {
  executable(path.join(repo, '.husky', '_', 'pre-commit'), HUSKY_9_DISPATCHER);
  executable(path.join(repo, '.husky', '_', 'h'), HUSKY_9_SHIM);
  git(repo, 'config', 'core.hooksPath', '.husky/_');
}

describe('the hook init wrote is installed but git runs another directory (issue 203)', () => {
  it('conductor run says so when core.hooksPath is set in the repository after init, and a commit does not run the hook', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');

    const run = cli(repo, ['run']);

    expect(run.stderr.split('\n')).toContain(
      `conductor: ${says('.git/hooks/pre-commit', 'elsewhere (core.hooksPath)', `${LOCAL}, or ${REINSTALL}`)}`
    );
    expect(notices(run.stdout)).toEqual([]);
    expect(commitRuns(path.join(repo, '.git', 'hooks', 'pre-commit'), repo)).toBe(false);
  });

  it('conductor run says so when core.hooksPath is set globally after init, and the fix it prints works', () => {
    const repo = installed();
    const outside = tempDir();
    const config = path.join(tempDir(), 'gitconfig');
    writeFileSync(config, `[core]\n\thooksPath = ${outside}\n`);
    const env = { GIT_CONFIG_GLOBAL: config };

    expect(runSays(repo, [], env)).toEqual([says('.git/hooks/pre-commit', `${outside} (core.hooksPath)`, `${LOCAL}.`)]);

    git(repo, 'config', 'core.hooksPath', '.git/hooks');
    expect(runSays(repo, [], env)).toEqual([]);
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(commitRuns(hook, repo, env)).toBe(true);
    git(repo, 'config', '--unset', 'core.hooksPath');
    expect(commitRuns(hook, repo, env)).toBe(false);
  });

  it.each([
    ['unset', null, '.git/hooks'],
    ['changed', 'hooks-b', 'hooks-b (core.hooksPath)'],
  ])('conductor run says so when the core.hooksPath the hook was written under is %s, and re-running init fixes it', (_how, value, where) => {
    const repo = installed('hooks-a');
    git(repo, 'config', ...(value === null ? ['--unset', 'core.hooksPath'] : ['core.hooksPath', value]));

    expect(runSays(repo)).toEqual([says('hooks-a/pre-commit', where, `Run ${REINSTALL}`)]);

    const again = cli(repo, ['init', '--hook']);
    expect(again.status).toBe(0);
    expect(notices(again.stdout)).toEqual([]);
    expect(runSays(repo)).toEqual([]);
    // init wrote the hook in the new directory, and of the two git runs that one alone.
    const former = path.join(repo, 'hooks-a', 'pre-commit');
    const current = path.join(repo, value ?? '.git/hooks', 'pre-commit');
    expect(readFileSync(current, 'utf8')).toContain('guardrails-managed-hook: v1');
    expect(statSync(current).mode & 0o111).toBe(0o111);
    expect(hooksRun([former, current], repo)).toEqual([current]);
  });

  it('init and conductor run say so for a core.hooksPath git cannot follow, missing/../dir', () => {
    const repo = gitRepo();
    git(repo, 'config', 'core.hooksPath', 'missing/../dir');
    const expected = [
      says(
        'dir/pre-commit',
        'missing/../dir (core.hooksPath), a path that does not lead there',
        'Run "git config core.hooksPath dir" to make git run it in this repository.'
      ),
    ];

    expect(notices(cli(repo, ['init', '--hook']).stdout)).toEqual(expected);
    expect(runSays(repo)).toEqual(expected);

    expect(commitRuns(path.join(repo, 'dir', 'pre-commit'), repo)).toBe(false);
    git(repo, 'config', 'core.hooksPath', 'dir');
    expect(commitRuns(path.join(repo, 'dir', 'pre-commit'), repo)).toBe(true);
  });

  it("conductor run in a linked worktree says so about the main checkout's hook, and only when it is inactive", () => {
    const main = installed();
    const linked = path.join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    const hooks = path.join(main, '.git', 'hooks');

    expect(runSays(linked)).toEqual([]);

    git(main, 'config', 'core.hooksPath', 'elsewhere');
    expect(runSays(linked)).toEqual([
      says(
        path.join(hooks, 'pre-commit'),
        'elsewhere (core.hooksPath)',
        `Run "git config core.hooksPath ${hooks}" to make git run it in this repository.`
      ),
    ]);
    expect(commitRuns(path.join(hooks, 'pre-commit'), linked)).toBe(false);
    git(main, 'config', 'core.hooksPath', hooks);
    expect(commitRuns(path.join(hooks, 'pre-commit'), linked)).toBe(true);
  });

  it('conductor init says so on a re-run, with and without --hook, on a dry run and in the JSON notes', () => {
    const repo = installed();
    const outside = tempDir();
    git(repo, 'config', 'core.hooksPath', outside);
    const expected = [says('.git/hooks/pre-commit', `${outside} (core.hooksPath)`, `${LOCAL}.`)];

    const plain = cli(repo, ['init']);
    expect(plain.status).toBe(0);
    expect(notices(plain.stdout)).toEqual(expected);
    expect(plain.stdout).toMatch(/^Note: the pre-commit hook conductor init wrote, /m);
    expect(notices(cli(repo, ['init', '--dry-run']).stdout)).toEqual(expected);
    expect(JSON.parse(cli(repo, ['init', '--json']).stdout).notes).toContain(`Note: ${expected[0]}`);

    const refused = cli(repo, ['init', '--hook']);
    expect(refused.status).toBe(2);
    expect(notices(refused.stderr)).toEqual(expected);
  });

  it('changes no git config and moves no file', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    const before = [readFileSync(path.join(repo, '.git', 'config'), 'utf8'), readFileSync(hook, 'utf8')];

    expect(runSays(repo)).toHaveLength(1);
    expect(notices(cli(repo, ['init']).stdout)).toHaveLength(1);

    expect([readFileSync(path.join(repo, '.git', 'config'), 'utf8'), readFileSync(hook, 'utf8')]).toEqual(before);
    expect(existsSync(path.join(repo, 'elsewhere'))).toBe(false);
  });
});

describe('when nothing is said about an inactive hook (issue 203)', () => {
  it('the hook is active, from the root and from a subdirectory', () => {
    const repo = installed();
    mkdirSync(path.join(repo, 'sub'));

    expect(runSays(repo)).toEqual([]);
    expect(runSays(path.join(repo, 'sub'))).toEqual([]);
    expect(notices(cli(repo, ['init', '--hook']).stdout)).toEqual([]);
    expect(commitRuns(path.join(repo, '.git', 'hooks', 'pre-commit'), repo)).toBe(true);
  });

  it('no manifest says init wrote a hook', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');
    expect(runSays(repo)).toHaveLength(1);

    rmSync(path.join(repo, '.guardrails'), { recursive: true });

    expect(runSays(repo)).toEqual([]);
  });

  it('the manifest names a file that is not a hook init wrote, or one outside the repository', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');
    const outside = path.join(tempDir(), 'pre-commit');
    copyFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), outside);
    executable(path.join(repo, 'tools', 'pre-commit'), '#!/bin/sh\nexit 0\n');
    const manifest = path.join(repo, '.guardrails', 'manifest.json');
    const forge = (file: string): void =>
      writeFileSync(manifest, JSON.stringify({ version: 1, files: [{ path: file, sha256: '', kind: 'hook' }], adopted: null }));

    forge(path.join(repo, 'tools', 'pre-commit'));
    expect(runSays(repo)).toEqual([]);
    forge(outside);
    expect(runSays(repo)).toEqual([]);
    writeFileSync(manifest, '{"files": 7}');
    expect(runSays(repo)).toEqual([]);
  });

  it('the run is at the ci stage, or reads its rules from a trust base', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');

    expect(runSays(repo, ['--stage', 'commit'])).toHaveLength(1);
    expect(runSays(repo, ['--stage', 'ci'])).toEqual([]);
    const pullRequest = cli(repo, ['run', '--trust-base', 'HEAD']);
    expect(pullRequest.stderr).toMatch(/^conductor: gate dependencies /m);
    expect(notices(pullRequest.stderr)).toEqual([]);
  });

  it('husky 9 runs the tracked hook init wrote', () => {
    const repo = gitRepo();
    installHusky9(repo);
    expect(cli(repo, ['init', '--hook']).status).toBe(0);
    const hook = path.join(repo, '.husky', 'pre-commit');
    expect(existsSync(hook)).toBe(true);

    expect(runSays(repo)).toEqual([]);
    expect(notices(cli(repo, ['init', '--hook']).stdout)).toEqual([]);
    expect(commitRuns(hook, repo)).toBe(true);
  });

  it('husky 8 runs the tracked hook init wrote', () => {
    const repo = gitRepo();
    executable(path.join(repo, '.husky', '_', 'husky.sh'), '#!/usr/bin/env sh\n');
    git(repo, 'config', 'core.hooksPath', '.husky');
    expect(cli(repo, ['init', '--hook']).status).toBe(0);

    expect(runSays(repo)).toEqual([]);
    expect(commitRuns(path.join(repo, '.husky', 'pre-commit'), repo)).toBe(true);
  });

  it('husky took over since init and its own hook runs conductor, but a comment naming conductor is not that', () => {
    const repo = installed();
    installHusky9(repo);
    const tracked = path.join(repo, '.husky', 'pre-commit');

    executable(tracked, '# conductor run goes here\nnpm test\n');
    expect(runSays(repo)).toEqual([
      says('.git/hooks/pre-commit', '.husky/_ (core.hooksPath)', `Run ${REINSTALL}`),
    ]);
    executable(tracked, 'npx conductor run --staged --stage commit\n');
    expect(runSays(repo)).toEqual([]);
  });

  it('but a husky whose generated directory is gone is not working, and the fix is its install', () => {
    const repo = gitRepo();
    installHusky9(repo);
    expect(cli(repo, ['init', '--hook']).status).toBe(0);
    rmSync(path.join(repo, '.husky', '_'), { recursive: true });

    expect(runSays(repo)).toEqual([
      says(
        '.husky/pre-commit',
        '.husky/_ (core.hooksPath)',
        "Run your install (husky's prepare script), which makes husky run it."
      ),
    ]);
    expect(commitRuns(path.join(repo, '.husky', 'pre-commit'), repo)).toBe(false);
  });

  it('git does not answer, and the run is what it was', () => {
    const repo = installed();
    const active = cli(repo, ['run']);
    git(repo, 'config', 'core.hooksPath', 'elsewhere');

    expect(cli(repo, ['run'], binDir({ gitFailsOn: '--git-path' }))).toEqual(active);
  });
});

describe('the inactive-hook line changes nothing else a run reports (issue 203)', () => {
  it.each([
    ['clean, text', false, []],
    ['clean, text, --verbose', false, ['--verbose']],
    ['blocking, text', true, []],
    ['blocking, text, --advisory', true, ['--advisory']],
    ['clean, SARIF on stdout', false, ['--format', 'sarif']],
    ['blocking, SARIF and text report in files', true, ['--format', 'sarif', '--output', 'OUT/log.sarif', '--text-report', 'OUT/report.txt']],
  ])('%s: exit code, stdout, files and every other stderr line are byte for byte the same', (_name, blocking, args) => {
    const repo = installed();
    const bin = binDir({ blocking });
    const observe = () => {
      const out = tempDir();
      const run = cli(repo, ['run', ...args.map((arg) => arg.replace('OUT', out))], bin);
      // How long the gate took differs between any two runs, and nothing else does.
      const timeless = (text: string): string => text.replace(/ {2}\d+ms {2}/g, '  Nms  ');
      const file = (name: string): string | null =>
        existsSync(path.join(out, name)) ? timeless(readFileSync(path.join(out, name), 'utf8')) : null;
      return {
        status: run.status,
        stdout: timeless(run.stdout.replaceAll(out, 'OUT')),
        sarif: file('log.sarif'),
        text: file('report.txt'),
        stderr: run.stderr.split('\n').filter((line) => notices(line).length === 0),
        said: notices(run.stderr).length,
      };
    };

    const active = observe();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');
    const inactive = observe();

    expect(active.status).toBe(blocking && !args.includes('--advisory') ? 1 : 0);
    expect(active.said).toBe(0);
    expect(inactive).toEqual({ ...active, said: 1 });
  });
});
