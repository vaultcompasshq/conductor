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

function gitRepo(repo = tempDir()): string {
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
function installed(hooksPath?: string, at?: string): string {
  const repo = gitRepo(at);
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
 * that is the same everywhere. `asIs` keeps the mode each file has, where the
 * execute bit is what is being asked about.
 */
function hooksRun(hooks: string[], cwd: string, env: Record<string, string> = {}, asIs = false): string[] {
  const markers = hooks.map((hook) => {
    const marker = path.join(tempDir(), 'ran');
    const mode = asIs ? statSync(hook).mode & 0o777 : 0o755;
    executable(hook, `#!/bin/sh\necho ran > '${marker}'\n`);
    chmodSync(hook, mode);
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

/** The commands a notice prints, in order. */
function commandsIn(notice: string | undefined): string[] {
  return [...(notice ?? '').matchAll(/"((?:git config|chmod|conductor init) [^"]*)"/g)].map((match) => match[1] as string);
}

/** Runs one printed command as a person would, in a shell, exactly as printed. */
function follow(command: string | undefined, cwd: string, env: Record<string, string> = {}): void {
  if (command === 'conductor init --hook') {
    expect(cli(cwd, ['init', '--hook'], binDir(), env).status).toBe(0);
    return;
  }
  execFileSync('/bin/sh', ['-c', command as string], { cwd, stdio: 'ignore', env: { ...process.env, ...env } });
}

/** What a commit can bring: a manifest that names `file`, and a file there with conductor's marker. */
function bringHook(repo: string, file: string): void {
  executable(path.join(repo, file), '#!/bin/sh\n# guardrails-managed-hook: v1\n');
  mkdirSync(path.join(repo, '.guardrails'), { recursive: true });
  writeFileSync(
    path.join(repo, '.guardrails', 'manifest.json'),
    JSON.stringify({ version: 1, files: [{ path: file, sha256: '', kind: 'hook' }], adopted: null })
  );
}

const says = (hook: string, where: string, fix: string): string =>
  `the pre-commit hook conductor init wrote, ${hook}, is installed but inactive: git looks for its ` +
  `pre-commit hook in ${where}, so a commit does not run it. ${fix}`;
const LOCAL = 'Run "git config core.hooksPath .git/hooks" to make git run it in this repository';
const REINSTALL = '"conductor init --hook" to write the hook where git looks now.';
const MOVE = 'Run "git config core.hooksPath .git/hooks", then "conductor init --hook" to write the hook there.';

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
        MOVE
      ),
    ];

    expect(notices(cli(repo, ['init', '--hook']).stdout)).toEqual(expected);
    expect(runSays(repo)).toEqual(expected);

    const [config, reinstall] = commandsIn(expected[0]);
    follow(config, repo);
    follow(reinstall, repo);
    expect(runSays(repo)).toEqual([]);
    const former = path.join(repo, 'dir', 'pre-commit');
    const current = path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(hooksRun([former, current], repo)).toEqual([current]);
  });

  it('never advises pointing git at a working-tree directory a commit brought, with core.hooksPath nope/../tools', () => {
    const repo = gitRepo();
    bringHook(repo, 'tools/pre-commit');
    git(repo, 'config', 'core.hooksPath', 'nope/../tools');

    const said = runSays(repo);

    expect(said).toEqual([
      says('tools/pre-commit', 'nope/../tools (core.hooksPath), a path that does not lead there', MOVE),
    ]);
    expect(commandsIn(said[0]).filter((command) => command.includes('tools'))).toEqual([]);
    expect(commitRuns(path.join(repo, 'tools', 'pre-commit'), repo)).toBe(false);
  });

  it('in a linked worktree, for a core.hooksPath git cannot follow, says to unset it and names no directory', () => {
    const main = gitRepo();
    const linked = path.join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    bringHook(linked, 'tools/pre-commit');
    git(main, 'config', 'core.hooksPath', 'nope/../tools');

    expect(runSays(linked)).toEqual([
      says(
        'tools/pre-commit',
        'nope/../tools (core.hooksPath), a path that does not lead there',
        'Unset core.hooksPath where it is set ("git config --show-origin --get-all core.hooksPath" says where), ' +
          'then run "conductor init --hook".'
      ),
    ]);
  });

  it.each([
    ['points outside the repository', (): string => tempDir()],
    ['is a path git cannot follow', (): string => 'missing/../other'],
  ])('does not offer a re-run of init alone when core.hooksPath %s, since that would not work', (_what, value) => {
    const repo = installed('hooks-a');
    const now = value();
    git(repo, 'config', 'core.hooksPath', now);

    const said = runSays(repo);
    expect(said).toEqual([says('hooks-a/pre-commit', `${now} (core.hooksPath)`, MOVE)]);

    for (const command of commandsIn(said[0])) {
      follow(command, repo);
    }
    expect(runSays(repo)).toEqual([]);
    const current = path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(hooksRun([path.join(repo, 'hooks-a', 'pre-commit'), current], repo)).toEqual([current]);
  });

  it('prints the --worktree form for a core.hooksPath set per worktree, and it works where the plain one does not', () => {
    const repo = installed();
    git(repo, 'config', 'extensions.worktreeConfig', 'true');
    git(repo, 'config', '--worktree', 'core.hooksPath', 'h2');
    const expected = [
      says(
        '.git/hooks/pre-commit',
        'h2 (core.hooksPath)',
        `Run "git config --worktree core.hooksPath .git/hooks" to make git run it in this worktree, or ${REINSTALL}`
      ),
    ];

    expect(runSays(repo)).toEqual(expected);
    git(repo, 'config', 'core.hooksPath', '.git/hooks');
    expect(runSays(repo)).toEqual(expected);

    follow(commandsIn(expected[0])[0], repo);
    expect(runSays(repo)).toEqual([]);
    expect(commitRuns(path.join(repo, '.git', 'hooks', 'pre-commit'), repo)).toBe(true);
  });

  it('prints the --worktree form in a linked worktree with a core.hooksPath of its own', () => {
    const main = installed();
    const linked = path.join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    git(main, 'config', 'extensions.worktreeConfig', 'true');
    git(linked, 'config', '--worktree', 'core.hooksPath', 'h2');
    const hooks = path.join(main, '.git', 'hooks');

    expect(runSays(main)).toEqual([]);
    const said = runSays(linked);
    expect(said).toEqual([
      says(
        path.join(hooks, 'pre-commit'),
        'h2 (core.hooksPath)',
        `Run "git config --worktree core.hooksPath ${hooks}" to make git run it in this worktree.`
      ),
    ]);

    follow(commandsIn(said[0])[0], linked);
    expect(runSays(linked)).toEqual([]);
    expect(commitRuns(path.join(hooks, 'pre-commit'), linked)).toBe(true);
  });

  it.each([['GIT_CONFIG_GLOBAL'], ['GIT_CONFIG_SYSTEM']])(
    'prints the plain form for a core.hooksPath from the %s file or a file it includes, and it works',
    (variable) => {
      const repo = installed();
      const outside = tempDir();
      const files = tempDir();
      writeFileSync(path.join(files, 'included'), `[core]\n\thooksPath = ${outside}\n`);
      writeFileSync(path.join(files, 'config'), '[include]\n\tpath = included\n');
      const env = { [variable]: path.join(files, 'config') };

      const said = runSays(repo, [], env);
      expect(said).toEqual([says('.git/hooks/pre-commit', `${outside} (core.hooksPath)`, `${LOCAL}.`)]);

      follow(commandsIn(said[0])[0], repo, env);
      expect(runSays(repo, [], env)).toEqual([]);
      expect(commitRuns(path.join(repo, '.git', 'hooks', 'pre-commit'), repo, env)).toBe(true);
    }
  );

  it('names the file and prints no git config command when the repository config includes the value from another file', () => {
    const repo = installed();
    const included = path.join(tempDir(), 'included');
    writeFileSync(included, '[core]\n\thooksPath = elsewhere\n');
    git(repo, 'config', 'include.path', included);
    const expected = [
      says(
        '.git/hooks/pre-commit',
        'elsewhere (core.hooksPath)',
        `core.hooksPath is set in ${included}, where "git config" run here does not change it: set it to .git/hooks ` +
          `there to make git run it, or run ${REINSTALL}`
      ),
    ];

    expect(runSays(repo)).toEqual(expected);
    git(repo, 'config', 'core.hooksPath', '.git/hooks');
    expect(runSays(repo)).toEqual(expected);

    writeFileSync(included, '[core]\n\thooksPath = .git/hooks\n');
    expect(runSays(repo)).toEqual([]);
    expect(commitRuns(path.join(repo, '.git', 'hooks', 'pre-commit'), repo)).toBe(true);
  });

  it('names the file and prints no git config command when the repository config sets the value twice, which git config refuses to change', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'one');
    git(repo, 'config', '--add', 'core.hooksPath', 'two');

    expect(() => git(repo, 'config', 'core.hooksPath', '.git/hooks')).toThrow();
    expect(runSays(repo)).toEqual([
      says(
        '.git/hooks/pre-commit',
        'two (core.hooksPath)',
        `core.hooksPath is set in ${path.join(repo, '.git', 'config')}, where "git config" run here does not change it: ` +
          `set it to .git/hooks there to make git run it, or run ${REINSTALL}`
      ),
    ]);
  });

  it.each([
    ['GIT_CONFIG_COUNT', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: 'elsewhere' }],
    ['GIT_CONFIG_PARAMETERS, as git -c sets it', { GIT_CONFIG_PARAMETERS: "'core.hooksPath=elsewhere'" }],
  ])('says the value comes from the environment and prints no git config command, with %s', (_how, env) => {
    const repo = installed();
    const expected = [
      says(
        '.git/hooks/pre-commit',
        'elsewhere (core.hooksPath)',
        'core.hooksPath is set in the environment (GIT_CONFIG_COUNT or "git -c"), which outranks every git config ' +
          `file: remove it there to make git run it, or run ${REINSTALL}`
      ),
    ];

    expect(runSays(repo, [], env as Record<string, string>)).toEqual(expected);
    git(repo, 'config', 'core.hooksPath', '.git/hooks');
    expect(runSays(repo, [], env as Record<string, string>)).toEqual(expected);
    expect(runSays(repo)).toEqual([]);
  });

  it('prints no git config command when git does not say where the value is set', () => {
    const repo = installed();
    git(repo, 'config', 'core.hooksPath', 'elsewhere');

    const run = cli(repo, ['run'], binDir({ gitFailsOn: '--show-scope' }));

    expect(notices(run.stderr)).toEqual([
      says(
        '.git/hooks/pre-commit',
        'elsewhere (core.hooksPath)',
        'Set core.hooksPath to .git/hooks for this repository ("git config --show-origin --get-all core.hooksPath" ' +
          `says where it is set now) to make git run it, or run ${REINSTALL}`
      ),
    ]);
  });

  it('escapes and quotes a path a commit chose, so its name cannot reorder the line or read as part of it', () => {
    const repo = gitRepo();
    bringHook(repo, 'a \u001b[31m\u202eb. Run it/pre-commit');
    git(repo, 'config', 'core.hooksPath', 'c\u202ed');

    expect(runSays(repo)).toEqual([
      says("'a  [31m\\u202eb. Run it/pre-commit'", "'c\\u202ed' (core.hooksPath)", `Run ${REINSTALL}`),
    ]);
  });

  it('prints no command holding a path it had to escape, since that command would name another directory', () => {
    const main = path.join(tempDir(), 'm\u00e4in');
    mkdirSync(main);
    installed(undefined, main);
    const linked = path.join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    git(main, 'config', 'core.hooksPath', 'elsewhere');

    const said = runSays(linked);

    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^[ -~]+$/);
    expect(said[0]).toMatch(
      / Set core\.hooksPath for this repository to the directory that hook is in \(its name is not printed as a command here\) to make git run it\.$/
    );
    expect(commandsIn(said[0])).toEqual([]);

    git(main, 'config', '--unset', 'core.hooksPath');
    chmodSync(path.join(main, '.git', 'hooks', 'pre-commit'), 0o644);
    const skipped = runSays(linked);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatch(/^[ -~]+ a commit does not run it\. Make that file executable to make git run it\.$/);
  });

  it('breaks the workflow marker form in a path a commit chose, so a job log reads it as text', () => {
    const repo = gitRepo();
    bringHook(repo, 'a##[group]b/pre-commit');
    git(repo, 'config', 'core.hooksPath', 'c###[d');

    expect(runSays(repo)).toEqual([
      says("'a# #[group]b/pre-commit'", "'c## #[d' (core.hooksPath)", `Run ${REINSTALL}`),
    ]);
  });

  it('prints no command holding a path with the workflow marker form in it', () => {
    const main = path.join(tempDir(), 'm##[in');
    mkdirSync(main);
    installed(undefined, main);
    const linked = path.join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    git(main, 'config', 'core.hooksPath', 'elsewhere');

    const said = runSays(linked);

    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain('##[');
    expect(said[0]).toContain('m# #[in');
    expect(said[0]).toMatch(
      / Set core\.hooksPath for this repository to the directory that hook is in \(its name is not printed as a command here\) to make git run it\.$/
    );
    expect(commandsIn(said[0])).toEqual([]);

    git(main, 'config', '--unset', 'core.hooksPath');
    chmodSync(path.join(main, '.git', 'hooks', 'pre-commit'), 0o644);
    const skipped = runSays(linked);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).not.toContain('##[');
    expect(skipped[0]).toMatch(/ a commit does not run it\. Make that file executable to make git run it\.$/);
  });

  it('for a hooks directory named exactly ##[error]x, prints the form broken and no command that holds the path', () => {
    const repo = installed('##[error]x');
    git(repo, 'config', 'core.hooksPath', 'elsewhere');

    const moved = runSays(repo);

    expect(moved).toEqual([says("'# #[error]x/pre-commit'", 'elsewhere (core.hooksPath)', `Run ${REINSTALL}`)]);
    expect(commandsIn(moved[0])).toEqual(['conductor init --hook']);

    // Git looks in that directory again, and the chmod command would hold the path.
    git(repo, 'config', 'core.hooksPath', '##[error]x');
    chmodSync(path.join(repo, '##[error]x', 'pre-commit'), 0o644);
    const skipped = runSays(repo);

    expect(skipped).toEqual([
      "the pre-commit hook conductor init wrote, '# #[error]x/pre-commit', is installed but inactive: it is not " +
        'executable, so git skips it and a commit does not run it. A commit may have brought that file, so read it ' +
        'first, then make that file executable to make git run it.',
    ]);
    expect(commandsIn(skipped[0])).toEqual([]);
  });

  it('quotes a path with two colons in it, on a stderr line that starts with "conductor: "', () => {
    const repo = installed('a::b');
    git(repo, 'config', 'core.hooksPath', 'c::d');

    const run = cli(repo, ['run']);

    expect(run.status).toBe(0);
    expect(run.stderr.split('\n').filter((line) => line.includes('is installed but inactive'))).toEqual([
      `conductor: ${says("'a::b/pre-commit'", "'c::d' (core.hooksPath)", `Run ${REINSTALL}`)}`,
    ]);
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

describe('the hook is where git looks and git skips it, because it is not executable (issue 203)', () => {
  const IN_TREE = 'A commit may have brought that file, so read it first, then run ';

  it('conductor run and init say so for the hook init wrote, a commit does not run it, and the fix printed works', () => {
    const repo = installed();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    chmodSync(hook, 0o644);
    const expected = [
      'the pre-commit hook conductor init wrote, .git/hooks/pre-commit, is installed but inactive: it is not ' +
        `executable, so git skips it and a commit does not run it. Run "chmod +x ${hook}" to make git run it.`,
    ];

    expect(runSays(repo)).toEqual(expected);
    expect(notices(cli(repo, ['init', '--hook']).stdout)).toEqual(expected);
    expect(statSync(hook).mode & 0o111).toBe(0);
    expect(hooksRun([hook], repo, {}, true)).toEqual([]);

    follow(commandsIn(expected[0])[0], repo);
    expect(hooksRun([hook], repo, {}, true)).toEqual([hook]);
  });

  it('conductor run says so for a copy of the hook in the directory core.hooksPath names, and to read it first', () => {
    const repo = installed();
    const copy = path.join(repo, 'hooks-b', 'pre-commit');
    mkdirSync(path.dirname(copy));
    copyFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), copy);
    chmodSync(copy, 0o644);
    git(repo, 'config', 'core.hooksPath', 'hooks-b');

    expect(runSays(repo)).toEqual([
      'the pre-commit hook conductor init wrote, hooks-b/pre-commit, is installed but inactive: it is not ' +
        `executable, so git skips it and a commit does not run it. ${IN_TREE}"chmod +x ${copy}" to make git run it.`,
    ]);
    expect(hooksRun([copy], repo, {}, true)).toEqual([]);
    chmodSync(copy, 0o755);
    expect(hooksRun([copy], repo, {}, true)).toEqual([copy]);
  });

  it("under husky 9 it is the dispatcher git needs executable, and the tracked hook's own mode does not matter", () => {
    const repo = gitRepo();
    installHusky9(repo);
    expect(cli(repo, ['init', '--hook']).status).toBe(0);
    const hook = path.join(repo, '.husky', 'pre-commit');
    const dispatcher = path.join(repo, '.husky', '_', 'pre-commit');

    chmodSync(hook, 0o644);
    expect(runSays(repo)).toEqual([]);

    chmodSync(dispatcher, 0o644);
    expect(runSays(repo)).toEqual([
      'the pre-commit hook conductor init wrote, .husky/pre-commit, is installed but inactive: husky runs it from ' +
        '.husky/_/pre-commit, which is not executable, so git skips that file and a commit does not run the hook. ' +
        `${IN_TREE}"chmod +x ${dispatcher}" to make git run it.`,
    ]);
    expect(hooksRun([hook], repo, {}, true)).toEqual([]);
    chmodSync(dispatcher, 0o755);
    expect(hooksRun([hook], repo, {}, true)).toEqual([hook]);
  });

  it('a hook merged by hand that runs conductor and is not executable does not count as running it', () => {
    const repo = installed();
    const merged = path.join(repo, 'hooks-b', 'pre-commit');
    executable(merged, '#!/bin/sh\nconductor run --staged\n');
    git(repo, 'config', 'core.hooksPath', 'hooks-b');

    expect(runSays(repo)).toEqual([]);
    chmodSync(merged, 0o644);
    expect(runSays(repo)).toEqual([says('.git/hooks/pre-commit', 'hooks-b (core.hooksPath)', `${LOCAL}, or ${REINSTALL}`)]);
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

  // On a clone where husky has set nothing up. husky 4 never runs the file, so
  // its install is not the fix, and neither run nor a second init may say so.
  it.each([
    [
      '^4.3.8',
      'package.json declares husky ^4.3.8, and husky before version 5 never runs that file: it takes its hooks from ' +
        'its own configuration (husky 1 to 4: "husky.hooks" in package.json). So commits are NOT checked by it. ' +
        'Upgrade to husky 5 or later, or add "conductor run --staged --stage commit" to the pre-commit entry husky ' +
        'reads, joined with && after anything already there.',
    ],
    [
      'latest',
      "Run your install (husky's prepare script), and husky 5 or later will run it; the husky version could not be " +
        'told from package.json, and a husky before version 5 never runs it, so check yours.',
    ],
    ['^9.1.7', "Run your install (husky's prepare script), which makes husky run it."],
  ])('but a husky declared as %s that has set nothing up is not working, and the fix is true of that version', (range, fix) => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ devDependencies: { husky: range } }));
    expect(cli(repo, ['init', '--hook']).status).toBe(0);

    const expected = [says('.husky/pre-commit', '.git/hooks', fix)];
    expect(runSays(repo)).toEqual(expected);
    const second = cli(repo, ['init', '--hook']).stdout;
    expect(second).toContain('already installed by conductor init');
    expect(notices(second)).toEqual(expected);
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
