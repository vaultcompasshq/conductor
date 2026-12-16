// The unread-manifests note (conductor/manifests-not-handed, and the same
// list inside conductor/nothing-to-scan). It is a diagnostic about what the
// vulnerabilities gate was NOT handed, never a finding and never counted
// toward the exit code (the run-level cases are in tests/gate-runner.test.ts
// and tests/osv-coverage.test.ts). These cases pin its wording (issue
// 263): each file is named under what kind of file it is and
// why it was not handed over, so a workflow file does not read as a
// dependency file the scan missed.

import { describe, expect, it } from '@jest/globals';

import { unreadManifestsNote } from '../src/unread-manifests.js';

const LEAD = 'Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: ';

describe('unreadManifestsNote', () => {
  it('names workflow files as workflow files, which can pin actions (the public demo, issue 263)', () => {
    const note = unreadManifestsNote(
      ['.github/workflows/gates.yml', '.github/workflows/security.yml', 'pnpm-lock.yaml', 'package.json', 'README.md'],
      new Set(['pnpm-lock.yaml']),
      'osv-scanner'
    );
    expect(note).toBe(
      `${LEAD}workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`
    );
    expect(note).not.toMatch(/dependency files/);
  });

  it('groups each kind under its own words, in a fixed order, sorted within a kind', () => {
    const note = unreadManifestsNote(
      [
        'svc/Dockerfile.prod',
        'requirements.txt',
        'go.sum',
        '.github/workflows/ci.yml',
        'pyproject.toml',
        'Dockerfile',
        'docker-compose.yml',
        'ios/Podfile.lock',
        'web/package.json',
      ],
      new Set(),
      'osv-scanner'
    );
    expect(note).toBe(
      `${LEAD}` +
        'manifests, whose dependencies it sees only through a lockfile (pyproject.toml, web/package.json); ' +
        'lockfiles in a format it cannot read (go.sum, ios/Podfile.lock); ' +
        'requirements files that failed the pin check (requirements.txt); ' +
        'container files, which can name base images (Dockerfile, docker-compose.yml, svc/Dockerfile.prod); ' +
        'workflow files, which can pin actions (.github/workflows/ci.yml).'
    );
  });

  it('lists at most 12 files across the kinds and counts the rest', () => {
    const tracked = [
      ...Array.from({ length: 10 }, (_, i) => `m${String(i).padStart(2, '0')}/pyproject.toml`),
      ...Array.from({ length: 5 }, (_, i) => `.github/workflows/w${i}.yml`),
    ];
    const note = unreadManifestsNote(tracked, new Set(), 'osv-scanner') ?? '';
    expect(note).toContain('m09/pyproject.toml); workflow files, which can pin actions (.github/workflows/w0.yml, .github/workflows/w1.yml); and 3 more.');
    expect(note.match(/[A-Za-z0-9/._-]+\.(?:toml|yml)/g)).toHaveLength(12);
  });

  it('names nothing handed, nothing vendored, and is null when nothing is left', () => {
    expect(unreadManifestsNote(['go.mod', 'node_modules/x/package.json', 'vendor/go.sum'], new Set(['go.mod']), 'osv-scanner')).toBeNull();
    expect(unreadManifestsNote(['README.md'], new Set(), 'osv-scanner')).toBeNull();
  });

  it('names the product it was given', () => {
    expect(unreadManifestsNote(['go.sum'], new Set(), 'some-scanner')).toBe(
      'Tracked files not handed to some-scanner, which is handed lockfiles only, so its verdict does not cover them: ' +
        'lockfiles in a format it cannot read (go.sum).'
    );
  });
});
