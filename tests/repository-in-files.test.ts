// The repository is the one a .git entry names, never one made of files.
//
// git accepts a directory of ordinary files as a repository when the names
// are right, and reads its configuration. Real repositories, and a marker
// that a configured program writes if anything reads that configuration.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { insideDotGit, PINNED_GIT_CONFIG, gateChildEnv, repositoryInFiles, runGit } from '../src/git.js';
import { childEnv } from './helpers/child-env.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-files-repo-')));
  temps.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

type Layout = 'whole' | 'commondir';

/** A checkout whose sub/ holds, as tracked files, what git reads as a repository. */
function fixture(layout: Layout | null): { root: string; sub: string; base: string; marker: string } {
  const top = tempDir();
  const root = path.join(top, 'checkout');
  const sub = path.join(root, 'sub');
  const marker = path.join(top, 'configured-program-ran');
  mkdirSync(sub, { recursive: true });
  git(root, ['init', '--quiet', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  writeFileSync(path.join(root, '.guardrails.yaml'), 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n');
  writeFileSync(path.join(sub, 'a.txt'), 'one\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '--quiet', '-m', 'base']);
  const base = git(root, ['rev-parse', 'HEAD']).trim();
  git(root, ['checkout', '--quiet', '-b', 'feature']);
  if (layout !== null) {
    const bare = path.join(top, 'bare');
    git(top, ['clone', '--quiet', '--bare', root, bare]);
    git(bare, ['pack-refs', '--all']);
    git(bare, ['config', 'core.bare', 'false']);
    git(bare, ['config', 'core.worktree', layout === 'whole' ? '.' : '..']);
    git(bare, ['config', 'core.fsmonitor', `touch '${marker}'; false`]);
    const rest = layout === 'whole' ? sub : path.join(sub, 'common');
    for (const name of ['HEAD', 'config', 'objects', 'refs', 'packed-refs']) {
      cpSync(path.join(bare, name), path.join(rest, name), { recursive: true });
    }
    mkdirSync(path.join(rest, 'refs'), { recursive: true });
    writeFileSync(path.join(rest, 'refs', 'keep'), '');
    if (layout === 'commondir') {
      cpSync(path.join(bare, 'HEAD'), path.join(sub, 'HEAD'));
      writeFileSync(path.join(sub, 'commondir'), 'common\n');
    }
  }
  writeFileSync(path.join(sub, 'b.txt'), 'two\n');
  git(root, ['add', '-A', '-f']);
  git(root, ['commit', '--quiet', '-m', 'head']);
  return { root, sub, base, marker };
}

function conductor(cwd: string, args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: childEnv(process.env.PATH ?? ''),
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('a repository made of ordinary files', () => {
  it.each(['whole', 'commondir'] as const)('is what git would use on its own (%s), so the refusals below are not vacuous', (layout) => {
    const made = fixture(layout);
    expect(path.resolve(made.sub, git(made.sub, ['rev-parse', '--git-dir']).trim())).toBe(made.sub);
  });

  it.each(['whole', 'commondir'] as const)('stops every command (%s), names the directory, and runs nothing it configures', (layout) => {
    const made = fixture(layout);
    const commands: [string, string[]][] = [
      [made.sub, ['run']],
      [made.sub, ['run', '--trust-base', made.base]],
      [made.root, ['run', '--project', 'sub', '--trust-base', made.base]],
      [made.sub, ['init', '--dry-run']],
      [made.sub, ['init', '--revert', '--dry-run']],
      [made.root, ['init', '--project', 'sub', '--dry-run']],
    ];
    for (const [cwd, args] of commands) {
      const result = conductor(cwd, args);
      expect([args, result.status, result.output]).toEqual([
        args,
        2,
        expect.stringContaining(`${made.sub} holds HEAD and refs (or commondir)`),
      ]);
    }
    expect(existsSync(made.marker)).toBe(false);
  });

  it('is not read by a git call conductor or a gate makes, by the setting git has for it', () => {
    const version = git(tempDir(), ['--version']).match(/(\d+)\.(\d+)/);
    if (Number(version?.[1]) * 1000 + Number(version?.[2]) < 2038) {
      return;
    }
    const made = fixture('whole');
    expect(PINNED_GIT_CONFIG).toContain('safe.bareRepository=explicit');
    expect(runGit(made.sub, ['rev-parse', '--show-toplevel']).status).not.toBe(0);
    const gate = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: made.sub, encoding: 'utf8', env: gateChildEnv() });
    expect(gate.status).not.toBe(0);
    expect(runGit(made.root, ['rev-parse', '--show-toplevel']).stdout.trim()).toBe(made.root);
  });
});

describe('looking for a repository in files', () => {
  it('finds none in an ordinary subdirectory, a linked worktree or a submodule', () => {
    const made = fixture(null);
    expect(repositoryInFiles(made.sub, {})).toBeNull();
    const linked = path.join(tempDir(), 'linked');
    git(made.root, ['worktree', 'add', '--quiet', '--detach', linked]);
    expect(repositoryInFiles(path.join(linked, 'sub'), {})).toBeNull();
    git(made.root, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', made.root, 'module']);
    expect(repositoryInFiles(path.join(made.root, 'module', 'sub'), {})).toBeNull();
  });

  it('counts dangling links, and HEAD alone when GIT_COMMON_DIR is set', () => {
    const dir = tempDir();
    symlinkSync('nowhere', path.join(dir, 'HEAD'));
    expect(repositoryInFiles(dir, {})).toBeNull();
    expect(repositoryInFiles(dir, { GIT_COMMON_DIR: '/x' })).toBe(dir);
    symlinkSync('nowhere', path.join(dir, 'refs'));
    expect(repositoryInFiles(dir, {})).toBe(dir);
    mkdirSync(path.join(dir, 'deeper'));
    expect(repositoryInFiles(path.join(dir, 'deeper'), {})).toBe(dir);
  });

  it('leaves an environment with GIT_DIR alone, and tells a real git directory apart', () => {
    const made = fixture(null);
    const gitDir = path.join(made.root, '.git');
    expect(repositoryInFiles(gitDir, { GIT_DIR: gitDir })).toBeNull();
    expect(repositoryInFiles(gitDir, {})).toBe(gitDir);
    expect(insideDotGit(gitDir)).toBe(true);
    expect(insideDotGit(made.sub)).toBe(false);
  });
});
