// Issue 297, the gate runner: lists past the engine's argument limit.
//
// runGate spread lists whose length the repository decides into
// Array.prototype.push. A call can take only so many arguments (about 125,000
// on Node 22), so a longer list threw "Maximum call stack size exceeded",
// runGate's backstop caught it, and the gate was reported as could-not-run
// with that as its reason.
//
// The two selection tests use a real git index and base tree with 150,000
// entries and no files on disk. The nested-config test replaces
// nestedConfigProposals, which asks git once per file, so that many real
// files would take many minutes.

import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { GatePolicy } from '../src/policy.js';

const state: { nested: string[] | null } = { nested: null };

const actualExternal = await import('../src/external-config.js');

jest.unstable_mockModule('../src/external-config.js', () => ({
  ...actualExternal,
  nestedConfigProposals: (...args: Parameters<typeof actualExternal.nestedConfigProposals>) =>
    state.nested ?? actualExternal.nestedConfigProposals(...args),
}));

const { runGate } = await import('../src/gate-runner.js');
const { CLEAN_OSV_SCANNER, stubGate } = await import('./helpers/stub-gate.js');

const LARGE = 150_000;

const temps: string[] = [];

afterEach(() => {
  state.nested = null;
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-spreads-'));
  temps.push(dir);
  return dir;
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...IDENTITY },
    ...(input === undefined ? {} : { input }),
  }).trim();
}

/**
 * The i-th requirements file name, padded so that sorted order is index order.
 * Under vendor/ because the selection still reads it there while the separate
 * manifests-not-handed note skips it, and that note's cost grows with the
 * square of the file count.
 */
function requirementsFile(index: number): string {
  return `vendor/requirements-${String(index).padStart(6, '0')}.txt`;
}

/** A repository whose index holds LARGE requirements files and whose disk holds none of them. */
function indexOnlyRepo(): string {
  const repo = tempDir();
  git(repo, ['init', '--quiet', '-b', 'main']);
  const blob = git(repo, ['hash-object', '-w', '--stdin'], '');
  const entries = Array.from({ length: LARGE }, (_, index) => `100644 ${blob}\t${requirementsFile(index)}\n`);
  git(repo, ['update-index', '--index-info'], entries.join(''));
  return repo;
}

function osv(): GatePolicy {
  return {
    role: 'vulnerabilities',
    product: 'osv-scanner',
    enabled: true,
    options: {},
    stage: 'ci',
  } as unknown as GatePolicy;
}

function osvStub(stderr = ''): string {
  const bin = tempDir();
  stubGate(bin, 'osv-scanner', {
    versionLine: 'osv-scanner version: 2.6.0',
    exit: 0,
    stdout: CLEAN_OSV_SCANNER,
    stderr,
  });
  return bin;
}

describe('gate runner lists past the argument limit (issue 297)', () => {
  it('reports 150,000 requirements files the pin check left out', () => {
    const repo = indexOnlyRepo();
    const out = runGate(osv(), { repoRoot: repo, staged: false, pathValue: osvStub(), tempRoot: tempDir() });
    expect(out.couldNotRun).toBeNull();
    expect(out.diagnostics).toHaveLength(LARGE + 1);
    expect(out.diagnostics[0]?.message).toContain(requirementsFile(0));
    expect(out.diagnostics[LARGE - 1]?.message).toContain(requirementsFile(LARGE - 1));
    expect(out.diagnostics[LARGE]?.code).toBe('conductor/nothing-to-scan');
  }, 60_000);

  it('notes 150,000 base lockfiles the pull request no longer tracks', () => {
    const repo = indexOnlyRepo();
    const base = git(repo, ['commit-tree', git(repo, ['write-tree']), '-m', 'base']);
    git(repo, ['update-ref', 'refs/heads/base', base]);
    git(repo, ['read-tree', '--empty']);
    const head = git(repo, ['commit-tree', git(repo, ['write-tree']), '-p', base, '-m', 'head']);
    git(repo, ['update-ref', 'refs/heads/main', head]);
    const out = runGate(osv(), {
      repoRoot: repo,
      staged: false,
      pathValue: osvStub(),
      tempRoot: tempDir(),
      trustBase: 'base',
    });
    expect(out.couldNotRun).toBeNull();
    expect(out.diagnostics).toHaveLength(LARGE + 1);
    expect(out.diagnostics[0]?.message).toContain(requirementsFile(0));
    expect(out.diagnostics[LARGE - 1]?.message).toContain(requirementsFile(LARGE - 1));
    expect(out.diagnostics[LARGE]?.code).toBe('conductor/nothing-to-scan');
  }, 60_000);

  it('carries 150,000 proposals about nested osv-scanner.toml files', () => {
    const repo = tempDir();
    git(repo, ['init', '--quiet', '-b', 'main']);
    writeFileSync(path.join(repo, 'package-lock.json'), '{}\n');
    git(repo, ['add', 'package-lock.json']);
    const base = git(repo, ['commit-tree', git(repo, ['write-tree']), '-m', 'base']);
    git(repo, ['update-ref', 'refs/heads/base', base]);
    git(repo, ['update-ref', 'refs/heads/main', base]);
    state.nested = Array.from({ length: LARGE }, (_, index) => `proposal ${index}`);
    const out = runGate(osv(), {
      repoRoot: repo,
      staged: false,
      // The count line the trust-base check reads for each handed lockfile.
      pathValue: osvStub(`Scanned ${realpathSync(repo)}/package-lock.json file and found 1 package\n`),
      tempRoot: tempDir(),
      trustBase: 'base',
    });
    expect(out.couldNotRun).toBeNull();
    const proposals = out.trustBase?.proposals ?? [];
    expect(proposals).toHaveLength(LARGE);
    expect(proposals[0]).toBe('proposal 0');
    expect(proposals[LARGE - 1]).toBe(`proposal ${LARGE - 1}`);
  }, 60_000);
});
