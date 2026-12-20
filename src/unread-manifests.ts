// Which tracked manifest-like files were NOT handed to the external scanner.
//
// This scans nothing and decides nothing, and it claims nothing about what
// any other gate reads: it measures one thing, the files this gate was not
// given. A repository whose only manifests are a pyproject.toml, a Dockerfile
// and a workflow gets a green vulnerabilities gate that looked at none of
// them, and "treated as clean" on its own reads as a statement about the code.
//
// Each file is named under its KIND (issue 263): "dependency files" for the
// whole list read as a scan that missed dependencies, when a workflow is
// listed because it can pin actions and a Dockerfile because it can name a
// base image, and nothing in the run was set to scan either.

import { OSV_LOCKFILE_ECOSYSTEMS, type OsvEcosystemFamily, osvLockfileFamily, osvLockfileKind } from './products.js';

/** Manifests: their dependencies reach the scanner only through a lockfile. */
const MANIFEST_NAMES = new Set([
  'pyproject.toml',
  'Pipfile',
  'setup.py',
  'go.mod',
  'Cargo.toml',
  'Gemfile',
  'composer.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Package.swift',
  'Podfile',
  // Added 2026-10-13 (audit finding F3): the manifests beside two lockfiles
  // osv-scanner does read (mix.lock, pubspec.lock), named when no lockfile
  // was committed.
  'mix.exs',
  'pubspec.yaml',
]);

/**
 * Lockfiles osv-scanner cannot read, so they are never handed over. go.sum:
 * 2.4.0 exits 127 on it and reads go.mod for Go. Podfile.lock and deno.lock:
 * added 2026-10-13 (audit finding F3), rejected with --lockfile (exit 127,
 * measured). Gopkg.lock: added 2026-10-18 (audit finding N8), dep's
 * lockfile, which 2.4.0 has no extractor for ("could not determine extractor
 * suitable to this file", measured).
 */
const UNREADABLE_LOCKFILES = new Set(['go.sum', 'Podfile.lock', 'deno.lock', 'Gopkg.lock']);

const CONTAINER_NAMES = new Set(['compose.yml', 'compose.yaml']);

const MAX_LISTED = 12;
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'testdata']);

/** The kinds, in the order the note names them, each with its own words. */
const KINDS = [
  { id: 'manifest', words: 'manifests, whose dependencies it sees only through a lockfile' },
  { id: 'lockfile', words: 'lockfiles in a format it cannot read' },
  { id: 'requirements', words: 'requirements files that failed the pin check' },
  { id: 'container', words: 'container files, which can name base images' },
  { id: 'workflow', words: 'workflow files, which can pin actions' },
] as const;

type Kind = (typeof KINDS)[number]['id'];

/** The kind of a tracked file this note names, or null for any other file. */
function kindOf(file: string): Kind | null {
  const base = file.slice(file.lastIndexOf('/') + 1);
  if (file.startsWith('.github/workflows/') && /\.ya?ml$/.test(base)) {
    return 'workflow';
  }
  if (CONTAINER_NAMES.has(base) || /^Dockerfile(\..+)?$/.test(base) || /^docker-compose.*\.ya?ml$/.test(base)) {
    return 'container';
  }
  // The same names the vulnerabilities gate hands over as requirements files
  // (src/products.ts#osvLockfileKind, one pattern list): a file it would never
  // read as one (requirements2.txt) is not a requirements file that failed
  // the pin check, and one it does read (dev-requirements.txt) is.
  if (osvLockfileKind(base) === 'requirements') {
    return 'requirements';
  }
  if (UNREADABLE_LOCKFILES.has(base)) {
    return 'lockfile';
  }
  if (MANIFEST_NAMES.has(base)) {
    return 'manifest';
  }
  return null;
}

/**
 * A package.json no JavaScript lockfile the gate was handed could have resolved:
 * none sits in its directory or an ancestor. Under one it is what that lockfile
 * resolved, a workspace member under a root lockfile included, and naming it
 * would put a note on every such run. Any other ecosystem's lockfile says
 * nothing about it.
 */
function isUnresolvedPackageJson(file: string, handed: ReadonlySet<string>): boolean {
  if (file.slice(file.lastIndexOf('/') + 1) !== 'package.json') {
    return false;
  }
  const directory = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  return ![...handed].some((lockfile) => {
    const base = lockfile.slice(lockfile.lastIndexOf('/') + 1);
    if ((OSV_LOCKFILE_ECOSYSTEMS as Record<string, string>)[base] !== 'javascript') {
      return false;
    }
    const lockDirectory = lockfile.includes('/') ? lockfile.slice(0, lockfile.lastIndexOf('/')) : '';
    return lockDirectory === '' || directory === lockDirectory || directory.startsWith(`${lockDirectory}/`);
  });
}

/**
 * The tracked files that were not handed to `product`, each under its kind
 * and why it was not handed over, as one sentence, or null when there are
 * none. Kinds come in a fixed order and files are sorted within a kind; at
 * most MAX_LISTED files are named across all kinds, and the rest counted.
 *
 * `handed` are the repository-relative paths the gate was actually handed,
 * so a file it does read is never listed. By path rather than by base name,
 * because the vulnerabilities gate hands a requirements file only when it
 * passes the pin check (src/osv-coverage.ts): an unpinned requirements.txt
 * is not read even when another requirements.txt is, and is listed. go.mod
 * and a pinned requirements file are handed, so they leave this list.
 * Vendored and testdata directories are skipped like node_modules: they are
 * not this repository's own manifests.
 *
 * A diagnostic only: conductor/manifests-not-handed, or the tail of
 * conductor/nothing-to-scan. Neither counts toward the exit code.
 */
export function unreadManifestsNote(
  tracked: readonly string[],
  handed: ReadonlySet<string>,
  product: string
): string | null {
  const byKind = new Map<Kind, string[]>();
  for (const file of tracked) {
    if (file.split('/').some((segment) => SKIPPED_DIRS.has(segment)) || handed.has(file)) {
      continue;
    }
    const kind = kindOf(file) ?? (isUnresolvedPackageJson(file, handed) ? 'manifest' : null);
    if (kind !== null) {
      byKind.set(kind, [...(byKind.get(kind) ?? []), file]);
    }
  }
  const total = [...byKind.values()].reduce((sum, files) => sum + files.length, 0);
  if (total === 0) {
    return null;
  }
  let room = MAX_LISTED;
  const groups: string[] = [];
  for (const { id, words } of KINDS) {
    const files = (byKind.get(id) ?? []).sort().slice(0, room);
    if (files.length > 0) {
      groups.push(`${words} (${files.join(', ')})`);
      room -= files.length;
    }
  }
  const more = total > MAX_LISTED ? `; and ${total - MAX_LISTED} more` : '';
  return (
    `Tracked files not handed to ${product}, which is handed lockfiles only, so its verdict does not cover them: ` +
    `${groups.join('; ')}${more}.`
  );
}

/**
 * The ecosystems the report's not-covered line names, in the order it
 * names them. A CLOSED SET: that line is a closed shape
 * (src/output-text.ts#notCoveredLines), and action.yml and
 * scripts/lib/pr-comment.mjs spell these same words.
 */
export const UNCOVERED_ECOSYSTEMS = [
  'JavaScript',
  'Python',
  'Go',
  'Rust',
  'Ruby',
  'PHP',
  'Maven',
  'Gradle',
  'Swift',
  'CocoaPods',
  'Elixir',
  'Dart',
  'Deno',
] as const;

export type UncoveredEcosystemName = (typeof UNCOVERED_ECOSYSTEMS)[number];

/** Why an ecosystem is not covered, in the order the line names them. A closed set too. */
export const UNCOVERED_REASONS = ['no lockfile', 'unreadable lockfile', 'requirements not pinned'] as const;

export type UncoveredReason = (typeof UNCOVERED_REASONS)[number];

/** One ecosystem the gate's verdict does not cover, with every reason seen. */
export interface UncoveredEcosystem {
  ecosystem: UncoveredEcosystemName;
  reasons: UncoveredReason[];
}

/** The ecosystem of a manifest or unreadable lockfile, by base name. */
const ECOSYSTEM_OF: Readonly<Record<string, UncoveredEcosystemName>> = {
  'package.json': 'JavaScript',
  'pyproject.toml': 'Python',
  Pipfile: 'Python',
  'setup.py': 'Python',
  'go.mod': 'Go',
  'go.sum': 'Go',
  'Gopkg.lock': 'Go',
  'Cargo.toml': 'Rust',
  Gemfile: 'Ruby',
  'composer.json': 'PHP',
  'pom.xml': 'Maven',
  'build.gradle': 'Gradle',
  'build.gradle.kts': 'Gradle',
  'Package.swift': 'Swift',
  Podfile: 'CocoaPods',
  'Podfile.lock': 'CocoaPods',
  'mix.exs': 'Elixir',
  'pubspec.yaml': 'Dart',
  'deno.lock': 'Deno',
};

/**
 * The lockfile family whose handed lockfile covers a manifest of this
 * ecosystem, or null where osv-scanner reads no lockfile of it (pom.xml,
 * CocoaPods, Deno).
 */
const COVERED_BY: Readonly<Record<UncoveredEcosystemName, OsvEcosystemFamily | null>> = {
  JavaScript: 'javascript',
  Python: 'python',
  Go: 'go',
  Rust: 'rust',
  Ruby: 'ruby',
  PHP: 'php',
  Maven: null,
  Gradle: 'jvm',
  Swift: 'swift',
  CocoaPods: null,
  Elixir: 'hex',
  Dart: 'dart',
  Deno: null,
};

const directoryOf = (file: string): string => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');

/**
 * A handed file's lockfile family (src/products.ts#osvLockfileFamily) and
 * the directory it covers, or null. gradle's verification-metadata.xml,
 * handed only under a `gradle` directory, covers the project above it.
 */
function handedCoverage(file: string): { family: OsvEcosystemFamily; directory: string } | null {
  const family = osvLockfileFamily(file);
  if (family === null) {
    return null;
  }
  const directory = directoryOf(file);
  return { family, directory: file.endsWith('/verification-metadata.xml') ? directoryOf(directory) : directory };
}

/**
 * The ecosystems part of whose dependencies the vulnerabilities gate was
 * not handed, each with why, for the report's not-covered line: "Python
 * (no lockfile), Gradle (no lockfile)". Empty when the repository is fully
 * covered.
 *
 * The same files the note above names (`unreadManifestsNote`), skipping the
 * same vendored directories, with two differences, both so the line claims
 * no more than it knows. Workflow and container files are a separate, lower
 * class and stay in the note only: nothing in the run was set to scan them,
 * and they are not a dependency ecosystem the gate's verdict could be read
 * as covering. And a manifest or an unreadable lockfile is covered when a
 * handed lockfile of its own ecosystem sits in its directory or an ancestor
 * (a pyproject.toml beside a poetry.lock, a go.sum beside a go.mod, a member
 * crate under a root Cargo.lock), the rule the note already applies to a
 * package.json. A requirements file that failed the pin check is never
 * covered: it is a list of its own that was not read.
 *
 * Only an ancestor's lockfile covers a manifest, never a descendant's: a
 * root pyproject.toml or build.gradle whose only lockfiles sit in
 * subdirectories (a Gradle multi-project build that locks each subproject,
 * say) is named "no lockfile", since nothing here can tell whether the root
 * declares dependencies of its own that no lockfile resolves.
 *
 * Reporting only. Nothing that decides a verdict or an exit code reads it.
 */
export function uncoveredEcosystems(
  tracked: readonly string[],
  handed: ReadonlySet<string>
): UncoveredEcosystem[] {
  const coverage = [...handed].map(handedCoverage).filter((entry) => entry !== null);
  const covers = (file: string, ecosystem: UncoveredEcosystemName): boolean => {
    const family = COVERED_BY[ecosystem];
    const directory = directoryOf(file);
    return coverage.some(
      (entry) =>
        entry.family === family &&
        (entry.directory === '' || directory === entry.directory || directory.startsWith(`${entry.directory}/`))
    );
  };
  const seen = new Map<UncoveredEcosystemName, Set<UncoveredReason>>();
  for (const file of tracked) {
    if (file.split('/').some((segment) => SKIPPED_DIRS.has(segment)) || handed.has(file)) {
      continue;
    }
    const kind = kindOf(file) ?? (isUnresolvedPackageJson(file, handed) ? 'manifest' : null);
    let ecosystem: UncoveredEcosystemName | undefined;
    let reason: UncoveredReason;
    if (kind === 'requirements') {
      ecosystem = 'Python';
      reason = 'requirements not pinned';
    } else if (kind === 'manifest' || kind === 'lockfile') {
      ecosystem = ECOSYSTEM_OF[file.slice(file.lastIndexOf('/') + 1)];
      reason = kind === 'manifest' ? 'no lockfile' : 'unreadable lockfile';
      if (ecosystem === undefined || covers(file, ecosystem)) {
        continue;
      }
    } else {
      continue;
    }
    seen.set(ecosystem, (seen.get(ecosystem) ?? new Set<UncoveredReason>()).add(reason));
  }
  return UNCOVERED_ECOSYSTEMS.filter((ecosystem) => seen.has(ecosystem)).map((ecosystem) => ({
    ecosystem,
    reasons: UNCOVERED_REASONS.filter((reason) => seen.get(ecosystem)?.has(reason) === true),
  }));
}

/** The list as the gate's line prints it: "Python (no lockfile), Gradle (no lockfile)". */
export function notCoveredClause(list: readonly UncoveredEcosystem[]): string {
  return list.map((entry) => `${entry.ecosystem} (${entry.reasons.join(', ')})`).join(', ');
}
