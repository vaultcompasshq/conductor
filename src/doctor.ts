// "conductor doctor" (issue 185): which versions of conductor and the three
// family gates this machine or repository runs, and whether each is behind
// what is published.
//
// It reports. It never installs, writes or changes anything, and nothing in
// "conductor run" or "conductor init" reads it: src/cli.ts loads this module
// with a dynamic import inside the doctor command's action, so the registry
// lookup it reaches (src/registry-lookup.ts) is not loaded by any other
// command.
//
// The installed side is FOUND exactly as a run with no trust base finds it
// (the policy's own gate entry, then resolveGateBinary), but it is not ASKED
// the way a run asks. A run executes the gates because running them is its
// job. doctor is a status command, run in a checkout nobody has vetted yet
// precisely to see what is there, so by default it EXECUTES NOTHING THE
// REPOSITORY HOLDS OR NAMES:
//
//  - a gate in node_modules/.bin is not run: its version is read from the
//    installed package's own package.json (localPackageVersion);
//  - a gate whose policy entry names a "command:" is not run and is reported
//    as policy-command-not-run, unless --run-policy-commands was passed;
//  - a gate the policy does not enable is not looked for at all;
//  - a gate found on PATH is run with --version only when neither the path
//    as written nor the file it resolves to is inside the repository
//    (insideRepository, by file identity), and then from a neutral working
//    directory with a PATH that has no entry inside the repository;
//  - git is never started: the repository root is found with the file
//    system alone (findRepositoryRoots), and "inside the repository" means
//    inside ANY directory above that has a .git entry, so a nested checkout
//    cannot run a program its parent tree holds.
//
// So the only programs doctor starts by default are gate binaries on PATH
// outside the repository, each with --version under a time limit.

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { escapeNonAscii, oneLine } from './escape.js';
import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK } from './exit-codes.js';
import { probeInstalledVersion, resolutionPlace } from './gate-runner.js';
import { absolutePathEntries } from './git.js';
import { DEFAULT_STAGE_FOR_ROLE, MissingPolicyError, POLICY_FILE_NAME, loadPolicy } from './policy.js';
import type { GatePolicy, GateRole, Policy } from './policy.js';
import {
  FAMILY_NAMES,
  FAMILY_PACKAGES,
  MAX_DOCUMENT_BYTES,
  REGISTRY_ORIGIN,
  compareReleaseVersions,
  lookupPublished,
  parseReleaseVersion,
} from './registry-lookup.js';
import type { FamilyName, HttpGet, Lookup, LookupFailure, NewerRelease, ReleaseVersion } from './registry-lookup.js';
import { ResolveError, resolveGateBinary } from './resolve.js';
import type { ResolvedBinary } from './resolve.js';

export { DEFAULT_MIN_AGE_DAYS, fetchGet } from './registry-lookup.js';

export type DoctorState =
  | 'current'
  | 'behind'
  | 'ahead'
  | 'not-installed'
  | 'disabled'
  | 'policy-command-not-run'
  | 'lookup-failed'
  | 'version-unknown';

/** Why an installed copy has no version to report. Fixed words; nothing from the repository. */
export type VersionUnknownReason =
  /** It was run with --version and did not answer with a version, or did not answer in time. */
  | 'probe-failed'
  /** The node_modules/.bin entry resolves to a file outside the repository's node_modules. */
  | 'bin-outside-node-modules'
  /** The node_modules/.bin entry is a link that resolves to nothing. */
  | 'bin-link-broken'
  /** The package is linked into node_modules from outside it: a workspace package, or a store kept elsewhere. */
  | 'package-linked-from-outside'
  /** No PATH entry outside the repository is left to run a gate with. */
  | 'no-path-outside-repository'
  /** No readable package.json was found for the installed package. */
  | 'package-json-missing'
  /** The package.json found is another package's. */
  | 'package-name-mismatch'
  /** The version in the package.json is not a version. */
  | 'version-not-a-version'
  /** The copy found on PATH is inside the repository, so it was not run. */
  | 'inside-repository-not-run'
  /** The working directory has no real path that could be read, so what is inside the repository is not known; nothing on PATH was run. */
  | 'working-directory-unresolved'
  /** The binary found has no safe way to be asked its version. */
  | 'no-safe-probe';

/** Every state, in the order the last line counts them. */
export const DOCTOR_STATES: readonly DoctorState[] = [
  'current',
  'ahead',
  'behind',
  'not-installed',
  'disabled',
  'policy-command-not-run',
  'version-unknown',
  'lookup-failed',
];

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

/** How the installed copy got there, which decides the command suggested. */
export type InstallKind = 'project' | 'global' | 'policy-command' | 'build-directory';

export interface DoctorPackage {
  name: FamilyName;
  package: string;
  state: DoctorState;
  /** The installed version, or null when nothing is installed, it was not asked, or it could not be read. */
  installed: string | null;
  /** Set when the state is version-unknown, null otherwise. */
  versionUnknownReason: VersionUnknownReason | null;
  /** Whether doctor started this package's binary (with --version). Never true for a copy inside the repository, and true for a policy command only under --run-policy-commands. */
  executed: boolean;
  /** self: the conductor running this command. The rest are where a run resolves a gate. */
  source: 'self' | 'node_modules' | 'path' | 'policy' | null;
  install: InstallKind | null;
  /** Whether .guardrails.yaml enables this gate; null for conductor itself and when no policy was read. */
  enabled: boolean | null;
  /** The newest release at least minAgeDays old, or null when the lookup failed. */
  published: string | null;
  publishedAt: string | null;
  /** A newer release that is not recommended yet, or null. */
  newer: NewerRelease | null;
  /** Why the lookup failed, or null when it did not. Set whatever the state is. */
  lookupFailure: LookupFailure | null;
  /** The command to run, or null when there is none to suggest. Never run by conductor. */
  upgrade: string | null;
  /** Where the gate was looked for, in order; empty unless the state is not-installed. */
  lookedIn: string[];
}

/** Why a policy file that is there was not used. Fixed words; nothing from the file. */
export type PolicyUnreadableReason =
  /** A link, a directory, a device: doctor reads a regular file only and follows nothing. */
  | 'not-a-regular-file'
  /** Over MAX_POLICY_BYTES. */
  | 'too-large'
  /** It could not be examined at all (a permission, say). */
  | 'unreadable'
  /** It does not parse, does not pass the schema, or could not be opened. */
  | 'not-a-valid-policy';

export interface DoctorReport {
  schema: 'conductor-doctor/1';
  /** ISO 8601, UTC: the time the ages were measured against. */
  checkedAt: string;
  minAgeDays: number;
  registry: string;
  /** False when the command ran outside a git repository and looked on PATH only. */
  repository: boolean;
  /** False when a policy file is there and was not used; policyUnreadableReason says why. */
  policyReadable: boolean;
  /** Null when the policy was read or there is none. */
  policyUnreadableReason: PolicyUnreadableReason | null;
  packageManager: { project: PackageManager; global: 'pnpm' | 'npm'; basis: 'packageManager' | 'lockfile' | 'default' };
  packages: DoctorPackage[];
  exitCode: number;
}

export interface DoctorOptions {
  /** The repository root, or null outside a repository: then only PATH is searched. */
  repoRoot: string | null;
  cwd: string;
  pathValue: string;
  /** The conductor running this command: its version and the path of its CLI module. */
  self: { version: string; entry: string };
  minAgeDays: number;
  nowMs: number;
  /** The network call. The CLI passes fetchGet; a test passes a fake. */
  httpGet: HttpGet;
  timeoutMs?: number;
  /** The limit for one "--version" probe of a gate. */
  probeTimeoutMs?: number;
  /**
   * --run-policy-commands: run a program a policy "command:" names, with
   * --version. Off by default, since that program is the repository's choice.
   */
  runPolicyCommands?: boolean;
  /**
   * Every directory a program must be outside of to be run: each directory,
   * from the working directory upward, that has a .git entry
   * (findRepositoryRoots). Absent or empty means the root alone, or the
   * working directory when there is no root.
   */
  boundary?: readonly string[];
  /**
   * The boundary is known to be incomplete: the working directory could not
   * be resolved to its real path (repositoryBoundary). No program found on
   * PATH is started then.
   */
  boundaryUnresolved?: boolean;
  /** A test hook: the probe, in place of the gate runner's. No CLI path sets it. */
  probe?: typeof probeInstalledVersion;
}

const ROLE_FOR_GATE: Record<Exclude<FamilyName, 'conductor'>, GateRole> = {
  'dep-guard': 'dependencies',
  'vault-guard': 'secrets',
  'intent-guard': 'intent',
};

/**
 * An installed version: a release, or a prerelease of one. The probe accepts
 * anything after x.y.z on the line; only this shape is compared or printed.
 */
const INSTALLED_SHAPE = /^((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))(-[0-9A-Za-z.-]{1,64})?(\+[0-9A-Za-z.-]{1,64})?$/;

interface InstalledVersion {
  text: string;
  release: ReleaseVersion;
  prerelease: boolean;
}

export function parseInstalledVersion(raw: string): InstalledVersion | null {
  const match = INSTALLED_SHAPE.exec(raw);
  const release = match === null ? null : parseReleaseVersion(match[1] as string);
  return match === null || release === null ? null : { text: match[0], release, prerelease: match[2] !== undefined };
}

/**
 * Numeric, never textual. A prerelease of the published release itself
 * (1.5.0-rc.1 against 1.5.0) comes before it, so it is behind.
 */
export function compareWithPublished(installed: InstalledVersion, published: ReleaseVersion): 'current' | 'behind' | 'ahead' {
  const order = compareReleaseVersions(installed.release, published);
  if (order < 0 || (order === 0 && installed.prerelease)) {
    return 'behind';
  }
  return order > 0 ? 'ahead' : 'current';
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

const MANAGERS: readonly PackageManager[] = ['pnpm', 'npm', 'yarn', 'bun'];

const LOCKFILES: ReadonlyArray<[string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/**
 * Which package manager the repository uses: the packageManager field of its
 * package.json when that names one of the four, else the first lockfile
 * found, else npm. Only one of four fixed words ever comes back, never text
 * from the file.
 */
export function detectPackageManager(repoRoot: string | null): DoctorReport['packageManager'] {
  const withGlobal = (project: PackageManager, basis: DoctorReport['packageManager']['basis']) => ({
    project,
    // A global install is suggested with pnpm for a pnpm project and with npm
    // for every other: yarn and bun projects have no one global command.
    global: project === 'pnpm' ? ('pnpm' as const) : ('npm' as const),
    basis,
  });
  if (repoRoot === null) {
    return withGlobal('npm', 'default');
  }
  // The guarded read: a regular file under the size cap, never through a
  // link. No package.json, or one that is not that: the lockfiles decide.
  const field = readManifest(repoRoot)?.packageManager;
  const named = typeof field === 'string' ? MANAGERS.find((each) => field.startsWith(each + '@')) : undefined;
  if (named !== undefined) {
    return withGlobal(named, 'packageManager');
  }
  for (const [file, manager] of LOCKFILES) {
    if (isFile(path.join(repoRoot, file))) {
      return withGlobal(manager, 'lockfile');
    }
  }
  return withGlobal('npm', 'default');
}

/** The command for one package at one exact version. The version is always one this module validated. */
export function installCommand(
  pkg: string,
  version: string,
  kind: 'project' | 'global',
  manager: DoctorReport['packageManager']
): string {
  const target = pkg + '@' + version;
  if (kind === 'global') {
    return manager.global === 'pnpm' ? 'pnpm add -g ' + target : 'npm install -g ' + target;
  }
  switch (manager.project) {
    case 'pnpm':
      return 'pnpm add -D ' + target;
    case 'yarn':
      return 'yarn add --dev ' + target;
    case 'bun':
      return 'bun add --dev ' + target;
    default:
      return 'npm install --save-dev ' + target;
  }
}

function realOrSame(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/**
 * How the conductor running this command was installed, from where its own
 * CLI module is: under the repository's node_modules is a project install,
 * under any other node_modules a global one, and anywhere else a build
 * directory (a checkout), for which there is no command to suggest.
 */
export function selfInstallKind(entry: string, repoRoot: string | null): InstallKind {
  const real = realOrSame(entry);
  if (repoRoot !== null && real.startsWith(path.join(realOrSame(repoRoot), 'node_modules') + path.sep)) {
    return 'project';
  }
  return real.split(path.sep).includes('node_modules') ? 'global' : 'build-directory';
}

interface Installed {
  version: InstalledVersion | null;
  found: boolean;
  source: DoctorPackage['source'];
  install: InstallKind | null;
  enabled: boolean | null;
  lookedIn: string[];
  /** disabled: not looked for. policy-command: named by the policy and not run. */
  skipped?: 'disabled' | 'policy-command';
  reason: VersionUnknownReason | null;
  executed: boolean;
}

/** The largest package.json doctor reads. */
const MAX_READ_BYTES = 1024 * 1024;

/**
 * The largest policy file doctor reads. Far smaller than the package.json
 * cap, on purpose: the policy goes through a YAML parser and a schema, and a
 * file of a few hundred kilobytes shaped for it (tens of thousands of keys,
 * or of anchored scalars) holds that parser for minutes. A real policy is a
 * few kilobytes.
 */
export const MAX_POLICY_BYTES = 64 * 1024;

/**
 * The policy, read only when the file is a regular file under its size cap:
 * a link is not followed, so one pointing at a device or a pipe cannot hold
 * the command, and an oversized file is never handed to the parser. No file
 * is no policy; a file that is there and was not used comes back with the
 * reason, and resolution goes on without it.
 */
function readPolicy(repoRoot: string | null): { policy: Policy | null; problem: PolicyUnreadableReason | null } {
  if (repoRoot === null) {
    return { policy: null, problem: null };
  }
  try {
    const info = lstatSync(path.join(repoRoot, POLICY_FILE_NAME));
    if (!info.isFile()) {
      return { policy: null, problem: 'not-a-regular-file' };
    }
    if (info.size > MAX_POLICY_BYTES) {
      return { policy: null, problem: 'too-large' };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return { policy: null, problem: code === 'ENOENT' || code === 'ENOTDIR' ? null : 'unreadable' };
  }
  try {
    return { policy: loadPolicy(repoRoot), problem: null };
  } catch (error) {
    return { policy: null, problem: error instanceof MissingPolicyError ? null : 'not-a-valid-policy' };
  }
}

/**
 * Every directory, from start upward, that has a .git entry, nearest first,
 * FOUND WITH THE FILE SYSTEM ALONE. Empty when there is none.
 *
 * Not "git rev-parse": that starts git, found on PATH and run in the
 * checkout, and a checkout can carry a program of that name; and git reads
 * the checkout's own configuration, where core.worktree can name another
 * directory as the root.
 *
 * ANY .git entry marks a root: a directory, a file (a linked worktree, a
 * submodule) or a link. It is asked only whether it exists, with lstat; it
 * is never opened and a link is never followed. Where it cannot be told
 * whether .git exists (a directory that may not be searched, say), that
 * directory is taken as a root, since saying it is none would be a guess,
 * AND THE WALK GOES ON UP: an answer that could not be had must not leave
 * out a directory above that plainly has one.
 *
 * The walk is over the path AS GIVEN, one name at a time. A directory
 * reached through a link has other directories above it on disk;
 * repositoryBoundary walks both chains.
 *
 * The first entry is THE repository root, where the policy file and
 * node_modules are looked for. All of them together are the boundary a
 * program must be outside of to be run (insideRepository): a nested
 * checkout or a submodule sits inside its parent's tree, and a nearer .git
 * (which an unpacked archive can hold, though a clone cannot) must not make
 * the rest of that tree read as outside.
 */
export function findRepositoryRoots(start: string): string[] {
  const roots: string[] = [];
  let dir = path.resolve(start);
  for (;;) {
    try {
      lstatSync(path.join(dir, '.git'));
      roots.push(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        roots.push(dir);
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return roots;
    }
    dir = parent;
  }
}

/**
 * The root and the do-not-run boundary for a directory, from BOTH chains of
 * directories above it: the path as given, and the path it really is
 * (realpath). They differ when the directory is reached through a link, and
 * a .git entry on either chain marks a tree the directory is in.
 *
 * boundary is the union, the real chain first. root is the nearest on the
 * real chain, which is the directory git names as the top level and so the
 * one a run uses; only when that chain has none is it the nearest on the
 * chain as given.
 *
 * resolved is false when the real path could not be had. The boundary is
 * then known to be incomplete, and the caller must start no program found
 * on PATH (DoctorOptions.boundaryUnresolved).
 */
export function repositoryBoundary(start: string): { root: string | null; boundary: string[]; resolved: boolean } {
  const written = findRepositoryRoots(start);
  let real: string[];
  try {
    real = findRepositoryRoots(realpathSync.native(path.resolve(start)));
  } catch {
    return { root: written[0] ?? null, boundary: written, resolved: false };
  }
  return { root: real[0] ?? written[0] ?? null, boundary: [...new Set([...real, ...written])], resolved: true };
}

/** The repository root above a directory (the nearest of findRepositoryRoots), or null. */
export function findRepositoryRoot(start: string): string | null {
  return findRepositoryRoots(start)[0] ?? null;
}

/** Whether target is dir itself or under it, as strings. Only for two paths resolved the same way. */
function isInside(target: string, dir: string): boolean {
  return target === dir || target.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

/** A file's identity on its file system, or null when it cannot be had. */
function identityOf(target: string): string | null {
  try {
    const info = statSync(target, { bigint: true });
    return info.ino === 0n ? null : info.dev + ':' + info.ino;
  } catch {
    return null;
  }
}

/**
 * Whether a file belongs to the repository for the purpose of "do not run
 * it". Decided BY FILE IDENTITY, never by comparing path strings: the root
 * is one directory on one device, and a path is inside when any directory
 * above it IS that directory, whatever the path is spelled like. So a path
 * written in another letter case or Unicode form on a file system that
 * folds them is inside, where a string comparison called it outside.
 *
 * Both the path as written and the file it resolves to are walked, so a
 * link out of the tree and a link into it are both inside. Anything that
 * cannot be resolved or identified is inside: not running is the safe
 * reading.
 */
export function insideRepository(file: string, root: string | readonly string[]): boolean {
  const roots = typeof root === 'string' ? [root] : root;
  const rootIdentities = roots.map(identityOf);
  // A root that cannot be identified vouches for nothing, and so does no root at all.
  if (rootIdentities.length === 0 || rootIdentities.includes(null)) {
    return true;
  }
  const written = path.resolve(file);
  let real: string;
  try {
    real = realpathSync.native(written);
  } catch {
    return true;
  }
  for (const start of [written, real]) {
    let dir = start;
    for (;;) {
      const identity = identityOf(dir);
      if (identity === null || rootIdentities.includes(identity)) {
        return true;
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return false;
}

/**
 * PATH for a probe: the entries that are absolute and not inside the
 * repository. A gate binary is usually a script whose first line finds its
 * interpreter on PATH, and a package manager's "exec" puts the repository's
 * node_modules/.bin at the front of it, so without this a program outside
 * the tree could still start one inside it.
 */
export function pathOutsideRepository(pathValue: string, root: string | readonly string[]): string {
  return pathValue
    .split(path.delimiter)
    .filter((entry) => entry !== '' && path.isAbsolute(entry) && !insideRepository(entry, root))
    .join(path.delimiter);
}

/** A package.json as a record, or null: not a regular file, too large, not JSON, not an object. Never throws. */
function readManifest(dir: string): Record<string, unknown> | null {
  try {
    const file = path.join(dir, 'package.json');
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_READ_BYTES) {
      return null;
    }
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The version of a gate installed in the repository's node_modules, READ
 * and never run: nothing here starts a process.
 *
 * The package directory comes from the node_modules/.bin entry. Where that
 * entry is a link (npm, yarn), it is followed, the file it resolves to must
 * be inside the repository's node_modules, and the package is the nearest
 * directory above it whose package.json has a name. Where it is a file of
 * its own (the shell shim pnpm writes), the package is
 * node_modules/<package name>, resolved, which must be inside node_modules
 * too. Then the name must be the expected one and the version must be a
 * version (parseInstalledVersion). Nothing from the file is returned but that
 * validated version; every other outcome is one of the fixed reasons.
 *
 * A package that node_modules only links to (a workspace package, or a
 * store the package manager keeps outside node_modules) is not read: it is
 * package-linked-from-outside, which says what the layout is rather than
 * calling the link a stray one.
 *
 * The version is the package.json's word. It is NOT checked against the
 * program beside it, and a repository can write any version there.
 */
export function localPackageVersion(
  binEntry: string,
  repoRoot: string,
  expectedName: string
): { version: InstalledVersion } | { reason: VersionUnknownReason } {
  let modulesReal: string;
  try {
    modulesReal = realpathSync.native(path.join(repoRoot, 'node_modules'));
  } catch {
    return { reason: 'package-json-missing' };
  }
  let binReal: string;
  try {
    binReal = realpathSync.native(binEntry);
  } catch {
    return { reason: 'bin-link-broken' };
  }
  let packageReal: string | null;
  try {
    packageReal = realpathSync.native(path.join(modulesReal, ...expectedName.split('/')));
  } catch {
    packageReal = null;
  }
  const linkedFromOutside = packageReal !== null && !isInside(packageReal, modulesReal);
  if (!isInside(binReal, modulesReal) || binReal === modulesReal) {
    return {
      reason: linkedFromOutside && packageReal !== null && isInside(binReal, packageReal) ? 'package-linked-from-outside' : 'bin-outside-node-modules',
    };
  }
  let manifest: Record<string, unknown> | null = null;
  if (path.dirname(binReal) === path.join(modulesReal, '.bin')) {
    // A shim file, not a link: the package is where the package manager put it.
    if (packageReal === null) {
      return { reason: 'package-json-missing' };
    }
    if (linkedFromOutside) {
      return { reason: 'package-linked-from-outside' };
    }
    manifest = readManifest(packageReal);
  } else {
    // Up from the program to the nearest package.json that names a package.
    // A build directory can carry a package.json with no name (a module
    // type marker); that one is passed over.
    let dir = path.dirname(binReal);
    for (let steps = 0; steps < 16 && isInside(dir, modulesReal) && dir !== modulesReal; steps += 1) {
      const candidate = readManifest(dir);
      if (candidate !== null && typeof candidate.name === 'string') {
        manifest = candidate;
        break;
      }
      dir = path.dirname(dir);
    }
  }
  if (manifest === null) {
    return { reason: 'package-json-missing' };
  }
  if (manifest.name !== expectedName) {
    return { reason: 'package-name-mismatch' };
  }
  const version = typeof manifest.version === 'string' ? parseInstalledVersion(manifest.version) : null;
  return version === null ? { reason: 'version-not-a-version' } : { version };
}

function gateInstalled(name: Exclude<FamilyName, 'conductor'>, policy: Policy | null, options: DoctorOptions): Installed {
  const role = ROLE_FOR_GATE[name];
  const written = policy?.gates[role];
  const own = written !== undefined && written.product === name ? written : undefined;
  const enabled = policy === null ? null : own !== undefined && own.enabled;
  const root = options.repoRoot ?? options.cwd;
  const nothing = { version: null, found: false, source: null, install: null, enabled, lookedIn: [], reason: null, executed: false };
  if (enabled === false) {
    // Not looked for, by any route: a run here does not use it.
    return { ...nothing, skipped: 'disabled' };
  }
  const runCommand = options.runPolicyCommands === true;
  if (own?.command !== undefined && !runCommand) {
    // The program is the repository's choice. Not resolved, not run.
    return { ...nothing, found: true, source: 'policy', install: 'policy-command', skipped: 'policy-command' };
  }
  const gate: GatePolicy =
    own ?? { role, product: name, enabled: true, stage: DEFAULT_STAGE_FOR_ROLE[role], enforce: true, excludedByCli: false, options: {} };
  // Only the absolute entries of PATH are searched. An empty or relative one
  // means "the working directory", which here is the checkout.
  const searchPath = absolutePathEntries(options.pathValue).value;
  let binary: ResolvedBinary | null;
  try {
    // The same call a run with no trust base makes. Outside a repository
    // there is no node_modules/.bin to prefer, so only PATH is searched.
    binary = resolveGateBinary(gate, root, searchPath, { skipNodeModules: options.repoRoot === null });
  } catch (error) {
    if (error instanceof ResolveError) {
      return { ...nothing, lookedIn: ['gates.' + role + '.command in ' + POLICY_FILE_NAME] };
    }
    throw error;
  }
  if (binary === null) {
    return { ...nothing, lookedIn: options.repoRoot === null ? ['PATH'] : ['node_modules/.bin', 'PATH'] };
  }
  const found = { ...nothing, found: true, source: binary.source };
  if (binary.source === 'node_modules') {
    const read = localPackageVersion(binary.program, root, FAMILY_PACKAGES[name]);
    return 'version' in read ? { ...found, install: 'project', version: read.version } : { ...found, install: 'project', reason: read.reason };
  }
  const install: InstallKind = binary.source === 'path' ? 'global' : 'policy-command';
  if (binary.versionProbe === null) {
    return { ...found, install, reason: 'no-safe-probe' };
  }
  const timeoutMs = options.probeTimeoutMs ?? 10_000;
  const probe = options.probe ?? probeInstalledVersion;
  // The boundary: the root and every directory above it that has a .git
  // entry. With no repository at all it is the working directory alone.
  const bounds = [root, ...(options.boundary ?? [])];
  const outsidePath = pathOutsideRepository(searchPath, bounds);
  const finish = (probed: string | null): Installed => {
    const version = probed === null ? null : parseInstalledVersion(probed);
    return { ...found, install, version, reason: version === null ? 'probe-failed' : null, executed: true };
  };
  if (binary.source !== 'path') {
    // A policy command, reached only under --run-policy-commands: the one
    // case a program the repository names is run, and it is run as a run
    // would run its probe, from the repository root.
    //
    // ONLY THE PROGRAM THE POLICY NAMES. For a command that cannot be asked
    // its version safely, resolution offers a sibling to ask instead, found
    // in node_modules/.bin or on PATH; the flag is consent to run the named
    // program and nothing else, so that sibling is not run.
    if (binary.versionProbe.command !== binary.command) {
      return { ...found, install, reason: 'no-safe-probe' };
    }
    return finish(probe(binary, name, root, timeoutMs, { ...process.env, PATH: outsidePath }));
  }
  // A PATH copy. WHAT IS VETTED IS WHAT IS SPAWNED: the probe's command is
  // resolved to one absolute path first, the containment check reads that
  // path (and every path resolution named on the way to it), and the spawn
  // is handed that same resolved path, so a link changed in between cannot
  // make the two disagree.
  if (options.boundaryUnresolved === true) {
    return { ...found, install, reason: 'working-directory-unresolved' };
  }
  let command: string;
  try {
    command = realpathSync.native(path.resolve(binary.versionProbe.command));
  } catch {
    return { ...found, install, reason: 'inside-repository-not-run' };
  }
  if ([binary.command, binary.program, binary.versionProbe.command, command].some((each) => insideRepository(each, bounds))) {
    return { ...found, install, reason: 'inside-repository-not-run' };
  }
  if (outsidePath === '') {
    return { ...found, install, reason: 'no-path-outside-repository' };
  }
  // A NEUTRAL WORKING DIRECTORY, never the checkout: the root of the file
  // system the program is on. A script that starts something relative to
  // where it is run, and a version manager that reads a file from there or
  // above, then find nothing the repository wrote. PWD says the same; the
  // two variables that name the directory conductor was started from are
  // dropped, and so is NODE_PATH, which names directories Node loads
  // modules from. The rest of the user's environment is passed through.
  const neutral = path.parse(command).root;
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: outsidePath, PWD: neutral };
  delete env.OLDPWD;
  delete env.INIT_CWD;
  delete env.NODE_PATH;
  // The resolved path is what runs. The name it was found under goes along
  // as argv[0] only, for a launcher that decides what to be from the name
  // it was called by; a script's interpreter line replaces it anyway.
  return finish(
    probe(
      { ...binary, versionProbe: { command, argv: binary.versionProbe.argv, argv0: binary.versionProbe.command } },
      name,
      neutral,
      timeoutMs,
      env
    )
  );
}

function judge(
  name: FamilyName,
  installed: Installed,
  lookup: Lookup,
  manager: DoctorReport['packageManager']
): DoctorPackage {
  const pkg = FAMILY_PACKAGES[name];
  const published = lookup.ok ? parseReleaseVersion(lookup.version) : null;
  let state: DoctorState;
  if (installed.skipped === 'disabled') {
    state = 'disabled';
  } else if (installed.skipped === 'policy-command') {
    state = 'policy-command-not-run';
  } else if (!installed.found) {
    state = 'not-installed';
  } else if (installed.version === null) {
    state = 'version-unknown';
  } else if (!lookup.ok || published === null) {
    state = 'lookup-failed';
  } else {
    state = compareWithPublished(installed.version, published);
  }
  let upgrade: string | null = null;
  if (lookup.ok && published !== null) {
    if (state === 'behind' && (installed.install === 'project' || installed.install === 'global')) {
      upgrade = installCommand(pkg, lookup.version, installed.install, manager);
    } else if (state === 'not-installed') {
      // Nothing was resolved, so nothing says which kind of install this
      // would be. Global is suggested: it is what the Action does, and the
      // one location a pull-request run also reads.
      upgrade = installCommand(pkg, lookup.version, 'global', manager);
    }
  }
  return {
    name,
    package: pkg,
    state,
    installed: installed.version?.text ?? null,
    versionUnknownReason: state === 'version-unknown' ? (installed.reason ?? 'probe-failed') : null,
    executed: installed.executed,
    source: installed.source,
    install: installed.install,
    enabled: installed.enabled,
    published: lookup.ok && published !== null ? lookup.version : null,
    publishedAt: lookup.ok && published !== null ? lookup.publishedAt : null,
    newer: lookup.ok && published !== null ? lookup.newer : null,
    lookupFailure: lookup.ok ? (published === null ? { kind: 'unparseable' } : null) : lookup.failure,
    upgrade,
    lookedIn: installed.lookedIn,
  };
}

/**
 * 2 when the command could not do its whole job (a lookup failed, or an
 * installed version could not be read), since nothing then says "current";
 * 1 when something is behind or a gate is not installed; 0 otherwise.
 * Neither disabled nor policy-command-not-run moves the code: the first is
 * a gate a run here does not use, the second a version doctor chose not to
 * ask, which is neither behind nor a failure.
 */
export function doctorExitCode(packages: readonly DoctorPackage[]): number {
  if (packages.some((each) => each.lookupFailure !== null || each.state === 'version-unknown')) {
    return EXIT_COULD_NOT_RUN;
  }
  if (packages.some((each) => each.state === 'behind' || each.state === 'not-installed')) {
    return EXIT_BLOCKED;
  }
  return EXIT_OK;
}

/** The whole command, less argument parsing and printing. Never throws for a lookup. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const { policy, problem } = readPolicy(options.repoRoot);
  const manager = detectPackageManager(options.repoRoot);
  // Probes first, lookups after: a probe is a synchronous spawn, and a
  // lookup's clock must not run while one holds the process.
  const installed: Record<FamilyName, Installed> = {
    conductor: {
      version: parseInstalledVersion(options.self.version),
      found: true,
      source: 'self',
      install: selfInstallKind(options.self.entry, options.repoRoot),
      enabled: null,
      lookedIn: [],
      reason: null,
      executed: false,
    },
    'dep-guard': gateInstalled('dep-guard', policy, options),
    'vault-guard': gateInstalled('vault-guard', policy, options),
    'intent-guard': gateInstalled('intent-guard', policy, options),
  };
  // Each lookup is total (lookupPublished), so one failure is one line.
  const lookups = await Promise.all(
    FAMILY_NAMES.map((name) =>
      lookupPublished(name, {
        httpGet: options.httpGet,
        nowMs: options.nowMs,
        minAgeDays: options.minAgeDays,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      })
    )
  );
  const packages = FAMILY_NAMES.map((name, index) => judge(name, installed[name], lookups[index] as Lookup, manager));
  return {
    schema: 'conductor-doctor/1',
    checkedAt: new Date(options.nowMs).toISOString(),
    minAgeDays: options.minAgeDays,
    registry: REGISTRY_ORIGIN,
    repository: options.repoRoot !== null,
    policyReadable: problem === null,
    policyUnreadableReason: problem,
    packageManager: manager,
    packages,
    exitCode: doctorExitCode(packages),
  };
}

function days(count: number): string {
  return count + (count === 1 ? ' day' : ' days');
}

function failureWords(failure: LookupFailure, minAgeDays: number): string {
  switch (failure.kind) {
    case 'network-error':
      return 'the registry could not be reached';
    case 'timeout':
      return 'no answer within ' + failure.seconds + (failure.seconds === 1 ? ' second' : ' seconds');
    case 'http-status':
      return 'the registry answered ' + failure.status;
    case 'too-large':
      return 'the package document is over ' + MAX_DOCUMENT_BYTES / (1024 * 1024) + ' MiB';
    case 'unparseable':
      return 'the package document could not be read';
    case 'no-eligible-version':
      return 'no release at least ' + days(minAgeDays) + ' old';
  }
}

function placeWords(each: DoctorPackage): string {
  if (each.source === 'self') {
    return (
      'this command, ' +
      (each.install === 'project' ? 'a project install' : each.install === 'global' ? 'a global install' : 'a build directory')
    );
  }
  return each.source === null ? '' : resolutionPlace(each.source);
}

function unknownWords(each: DoctorPackage, repository: boolean): string {
  switch (each.versionUnknownReason) {
    case 'bin-outside-node-modules':
      return 'its node_modules/.bin entry leads outside node_modules, and doctor does not run it';
    case 'bin-link-broken':
      return 'its node_modules/.bin entry is a link that leads nowhere';
    case 'package-linked-from-outside':
      return (
        'the package is linked into node_modules from outside it, as a workspace package or a package store kept elsewhere is, ' +
        'and doctor does not read it or run it'
      );
    case 'no-path-outside-repository':
      return 'PATH has no entry outside the repository to run it with';
    case 'package-json-missing':
      return 'no readable package.json was found for it in node_modules, and doctor does not run it';
    case 'package-name-mismatch':
      return 'the package.json found for it in node_modules is not that of ' + each.package + ', and doctor does not run it';
    case 'version-not-a-version':
      return 'the version in its package.json is not a version, and doctor does not run it';
    case 'inside-repository-not-run':
      return repository
        ? 'the copy on PATH is inside the repository, and doctor does not run a program from the repository'
        : 'the copy on PATH is under the working directory, and doctor does not run a program from there';
    case 'working-directory-unresolved':
      return 'the real path of the working directory could not be read, so what is inside the repository is not known, and doctor runs no program found on PATH';
    case 'no-safe-probe':
      return 'the program found cannot itself be asked its version safely, and doctor runs no other in its place';
    default:
      return each.source === 'self' ? 'its own version is not a version' : 'it did not answer --version with a version';
  }
}

function newerWords(newer: NewerRelease | null, report: DoctorReport): string {
  if (newer === null) {
    return '';
  }
  if (newer.reason === 'age-unknown' || newer.publishedAt === null) {
    return ' Newer: ' + newer.version + ' has no readable publish time, so it is not recommended.';
  }
  const age = Math.max(0, Math.floor((Date.parse(report.checkedAt) - Date.parse(newer.publishedAt)) / 86_400_000));
  return (
    ' Newer: ' + newer.version + ', published ' + days(age) + ' ago, is younger than ' + days(report.minAgeDays) +
    ' and is not recommended yet.'
  );
}

function packageLine(each: DoctorPackage, report: DoctorReport): string {
  const place = placeWords(each);
  const subject = each.name + (each.installed === null ? '' : ' ' + each.installed) + (place === '' ? '' : ' (' + place + ')');
  const failed =
    each.lookupFailure === null
      ? ''
      : ' The lookup failed (' + failureWords(each.lookupFailure, report.minAgeDays) + '), so what is published is not known.';
  const newer = newerWords(each.newer, report);
  const published = each.published === null ? '' : ', published ' + each.published;
  switch (each.state) {
    case 'current':
      return subject + published + ': current.' + newer;
    case 'ahead':
      return subject + published + ': ahead. The installed version is newer than any release counted as published.' + newer;
    case 'behind': {
      const how =
        each.upgrade !== null
          ? 'Upgrade: ' + each.upgrade
          : each.install === 'policy-command'
            ? 'No upgrade command: a command in ' + POLICY_FILE_NAME + ' names this build, so update it where that build comes from.'
            : 'No upgrade command: this conductor runs from a build directory, not from an installed package.';
      return subject + published + ': behind. ' + how + newer;
    }
    case 'not-installed': {
      const looked = ' Looked in ' + each.lookedIn.join(', then ') + '.';
      const next = each.upgrade === null ? '' : ' Install: ' + each.upgrade;
      return each.name + published + ': not-installed.' + looked + next + failed + newer;
    }
    case 'disabled':
      return (
        each.name + published + ': disabled. ' + POLICY_FILE_NAME + ' does not enable it, so a run here does not use it and it was not looked for.' +
        failed + newer
      );
    case 'policy-command-not-run':
      return (
        subject + published + ': policy-command-not-run. ' + POLICY_FILE_NAME + ' names a command for it, and doctor does not run a ' +
        'program the repository names. Pass --run-policy-commands to run it with --version.' + failed + newer
      );
    case 'version-unknown':
      return subject + published + ': version-unknown (' + unknownWords(each, report.repository) + ').' + failed + newer;
    case 'lookup-failed':
      return (
        subject + ': lookup-failed (' +
        failureWords(each.lookupFailure ?? { kind: 'unparseable' }, report.minAgeDays) +
        '). What is published is not known, so this does not say it is current.'
      );
  }
}

/**
 * The text form, one line per package between a first line that says what
 * "published" means and a last line that counts the states. Every line is
 * put through oneLine and escapeNonAscii: each is composed here from fixed
 * words and validated versions, and this makes that true of the output
 * whatever a later change puts into a line.
 */
export function renderDoctorText(report: DoctorReport): string {
  const lines = [
    'conductor doctor: "published" is the newest release at least ' + days(report.minAgeDays) + ' old on ' +
      report.registry.replace('https://', '') + '; prereleases and deprecated versions are not counted.',
  ];
  if (!report.repository) {
    lines.push(
      'conductor doctor: not in a git repository, so the gates were looked for on PATH only, and only a program under the ' +
        'working directory is not run.'
    );
  }
  if (!report.policyReadable) {
    const why =
      report.policyUnreadableReason === 'not-a-regular-file'
        ? 'it is a link or not a regular file, and doctor follows nothing'
        : report.policyUnreadableReason === 'too-large'
          ? 'it is over ' + MAX_POLICY_BYTES / 1024 + ' KiB, the most doctor reads'
          : report.policyUnreadableReason === 'unreadable'
            ? 'it could not be examined'
            : 'it does not parse as a policy';
    lines.push(
      'conductor doctor: ' + POLICY_FILE_NAME + ' was not used (' + why + '), so the gates were resolved without it: no command ' +
        'override in it was applied and no gate was read as disabled.'
    );
  }
  for (const each of report.packages) {
    lines.push(packageLine(each, report));
  }
  if (report.packages.some((each) => each.upgrade !== null)) {
    const manager = report.packageManager;
    const basis =
      manager.basis === 'packageManager'
        ? 'package.json names it in packageManager'
        : manager.basis === 'lockfile'
          ? 'its lockfile is here'
          : 'nothing here names another package manager';
    lines.push(
      'conductor doctor: a project install is suggested with ' + manager.project + ' (' + basis + '), a global one with ' +
        manager.global + '. Nothing was installed or changed.'
    );
  }
  const counts = DOCTOR_STATES.map((state) => ({
    state,
    count: report.packages.filter((each) => each.state === state).length,
  })).filter((each) => each.count > 0);
  lines.push('conductor doctor: ' + counts.map((each) => each.count + ' ' + each.state).join(', ') + '.');
  return lines.map((line) => escapeNonAscii(oneLine(line))).join('\n') + '\n';
}
