// The unread-manifests note (conductor/manifests-not-handed, and the same
// list inside conductor/nothing-to-scan). It is a diagnostic about what the
// vulnerabilities gate was NOT handed, never a finding and never counted
// toward the exit code (the run-level cases are in tests/gate-runner.test.ts
// and tests/osv-coverage.test.ts). These cases pin its wording (issue
// 263): each file is named under what kind of file it is and
// why it was not handed over, so a workflow file does not read as a
// dependency file the scan missed.

import { describe, expect, it } from '@jest/globals';

import { notCoveredClause, uncoveredEcosystems, unreadManifestsNote } from '../src/unread-manifests.js';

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

// The ecosystems the vulnerabilities gate's own line names as not covered:
// the same files the note lists, minus the container and workflow files
// (a separate, lower class that stays in the note only), grouped by
// ecosystem with why, and minus a manifest a handed lockfile of its own
// ecosystem in its directory or an ancestor already covers.
describe('uncoveredEcosystems', () => {
  // One case per ecosystem the line can name, each in a repository where
  // some other lockfile WAS handed, which is the run the line is about.
  it.each([
    ['JavaScript', 'web/package.json', 'no lockfile'],
    ['Python', 'pyproject.toml', 'no lockfile'],
    ['Python', 'Pipfile', 'no lockfile'],
    ['Python', 'setup.py', 'no lockfile'],
    ['Python', 'requirements.txt', 'requirements not pinned'],
    ['Go', 'go.sum', 'unreadable lockfile'],
    ['Go', 'Gopkg.lock', 'unreadable lockfile'],
    ['Rust', 'Cargo.toml', 'no lockfile'],
    ['Ruby', 'Gemfile', 'no lockfile'],
    ['PHP', 'composer.json', 'no lockfile'],
    ['Maven', 'pom.xml', 'no lockfile'],
    ['Gradle', 'android/app/build.gradle', 'no lockfile'],
    ['Gradle', 'build.gradle.kts', 'no lockfile'],
    ['Swift', 'Package.swift', 'no lockfile'],
    ['CocoaPods', 'ios/Podfile', 'no lockfile'],
    ['CocoaPods', 'ios/Podfile.lock', 'unreadable lockfile'],
    ['Elixir', 'mix.exs', 'no lockfile'],
    ['Dart', 'app/pubspec.yaml', 'no lockfile'],
    ['Deno', 'deno.lock', 'unreadable lockfile'],
  ])('names %s for an unhanded %s (%s)', (ecosystem, file, reason) => {
    const handed = new Set(['tools/package-lock.json']);
    expect(uncoveredEcosystems(['tools/package-lock.json', 'tools/package.json', file], handed)).toEqual([
      { ecosystem, reasons: [reason] },
    ]);
  });

  it('is empty for a fully covered repository, and never names a workflow or a container file', () => {
    expect(
      uncoveredEcosystems(
        [
          'package.json',
          'pnpm-lock.yaml',
          'packages/x/package.json',
          'pyproject.toml',
          'poetry.lock',
          'go.mod',
          'go.sum',
          'Dockerfile',
          'docker-compose.yml',
          '.github/workflows/ci.yml',
          'README.md',
        ],
        new Set(['pnpm-lock.yaml', 'poetry.lock', 'go.mod'])
      )
    ).toEqual([]);
  });

  it('counts a handed lockfile of the same ecosystem in the directory or an ancestor as covering a manifest', () => {
    const covered = uncoveredEcosystems(
      [
        'Cargo.lock',
        'crates/a/Cargo.toml',
        'services/api/pyproject.toml',
        'services/api/requirements.txt',
        'android/build.gradle',
        'android/gradle/verification-metadata.xml',
        'android/app/build.gradle.kts',
        'mobile/pubspec.yaml',
        'mobile/pubspec.lock',
      ],
      new Set([
        'Cargo.lock',
        'services/api/requirements.txt',
        'android/gradle/verification-metadata.xml',
        'mobile/pubspec.lock',
      ])
    );
    expect(covered).toEqual([]);
    // Another ecosystem's lockfile, or one in a sibling directory, covers nothing.
    expect(
      uncoveredEcosystems(
        ['poetry.lock', 'build.gradle', 'app/Gemfile', 'app-two/Gemfile.lock'],
        new Set(['poetry.lock', 'app-two/Gemfile.lock'])
      )
    ).toEqual([
      { ecosystem: 'Ruby', reasons: ['no lockfile'] },
      { ecosystem: 'Gradle', reasons: ['no lockfile'] },
    ]);
  });

  it('never counts an unpinned requirements file as covered, whatever else is handed', () => {
    expect(
      uncoveredEcosystems(['poetry.lock', 'requirements-dev.txt'], new Set(['poetry.lock']))
    ).toEqual([{ ecosystem: 'Python', reasons: ['requirements not pinned'] }]);
  });

  it('takes a requirements file by the names the gate hands as one, and no other', () => {
    const lock = new Set(['package-lock.json']);
    for (const name of ['dev-requirements.txt', 'test_requirements.txt', 'requirements.dev.txt', 'api/requirements-prod.txt']) {
      expect([name, uncoveredEcosystems(['package-lock.json', name], lock)]).toEqual([
        name,
        [{ ecosystem: 'Python', reasons: ['requirements not pinned'] }],
      ]);
    }
    for (const name of ['requirements2.txt', 'requirementsfoo.txt', 'requirements.in', 'constraints.txt']) {
      expect([name, uncoveredEcosystems(['package-lock.json', name], lock)]).toEqual([name, []]);
      expect([name, unreadManifestsNote(['package-lock.json', name], lock, 'osv-scanner')]).toEqual([name, null]);
    }
  });

  it('leaves a root manifest whose only lockfile sits in a subdirectory named (documented)', () => {
    expect(
      uncoveredEcosystems(['build.gradle', 'settings.gradle', 'app/build.gradle', 'app/gradle.lockfile'], new Set(['app/gradle.lockfile']))
    ).toEqual([{ ecosystem: 'Gradle', reasons: ['no lockfile'] }]);
  });

  it('gives each ecosystem once, in a fixed order, with every reason in a fixed order', () => {
    const list = uncoveredEcosystems(
      [
        'package-lock.json',
        'build.gradle',
        'requirements.txt',
        'svc/pyproject.toml',
        'deno.lock',
        'go.sum',
        'vendor/x/pyproject.toml',
        'node_modules/x/Cargo.toml',
      ],
      new Set(['package-lock.json'])
    );
    expect(list).toEqual([
      { ecosystem: 'Python', reasons: ['no lockfile', 'requirements not pinned'] },
      { ecosystem: 'Go', reasons: ['unreadable lockfile'] },
      { ecosystem: 'Gradle', reasons: ['no lockfile'] },
      { ecosystem: 'Deno', reasons: ['unreadable lockfile'] },
    ]);
    expect(notCoveredClause(list)).toBe(
      'Python (no lockfile, requirements not pinned), Go (unreadable lockfile), Gradle (no lockfile), Deno (unreadable lockfile)'
    );
  });
});
