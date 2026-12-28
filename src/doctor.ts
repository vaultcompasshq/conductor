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
//    as written nor the file it resolves to is inside the repository.
//
// So the only programs doctor starts by default are gate binaries on PATH
// outside the repository, each with --version under a time limit.

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { escapeNonAscii, oneLine } from './escape.js';
import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK } from './exit-codes.js';
import { probeInstalledVersion, resolutionPlace } from './gate-runner.js';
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
  /** No readable package.json was found for the installed package. */
  | 'package-json-missing'
  /** The package.json found is another package's. */
  | 'package-name-mismatch'
  /** The version in the package.json is not a version. */
  | 'version-not-a-version'
  /** The copy found on PATH is inside the repository, so it was not run. */
  | 'inside-repository-not-run'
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

export interface DoctorReport {
  schema: 'conductor-doctor/1';
  /** ISO 8601, UTC: the time the ages were measured against. */
  checkedAt: string;
  minAgeDays: number;
  registry: string;
  /** False when the command ran outside a git repository and looked on PATH only. */
  repository: boolean;
  /** False only when a policy file is there and could not be read. */
  policyReadable: boolean;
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
  try {
    const manifest: unknown = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const field = (manifest as { packageManager?: unknown } | null)?.packageManager;
    const named = typeof field === 'string' ? MANAGERS.find((each) => field.startsWith(each + '@')) : undefined;
    if (named !== undefined) {
      return withGlobal(named, 'packageManager');
    }
  } catch {
    // No package.json, or not JSON: the lockfiles decide.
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

function readPolicy(repoRoot: string | null): { policy: Policy | null; readable: boolean } {
  if (repoRoot === null) {
    return { policy: null, readable: true };
  }
  try {
    return { policy: loadPolicy(repoRoot), readable: true };
  } catch (error) {
    return { policy: null, readable: error instanceof MissingPolicyError };
  }
}

/** Whether target is dir itself or under it. Both as given: the caller decides which are resolved. */
function isInside(target: string, dir: string): boolean {
  return target === dir || target.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

/**
 * Whether a file belongs to the repository for the purpose of "do not run
 * it": the path as written is under the root, or the file it resolves to is.
 * Either is enough, so a link out of the tree and a link into it are both
 * inside. A path that cannot be resolved is inside: not running is the safe
 * reading.
 */
export function insideRepository(file: string, root: string): boolean {
  const written = path.resolve(file);
  if (isInside(written, path.resolve(root))) {
    return true;
  }
  try {
    const real = realpathSync(written);
    const realRoot = realpathSync(root);
    return isInside(real, path.resolve(root)) || isInside(real, realRoot) || isInside(written, realRoot);
  } catch {
    return true;
  }
}

/**
 * PATH for a probe: the entries that are absolute and not inside the
 * repository. A gate binary is usually a script whose first line finds its
 * interpreter on PATH, and a package manager's "exec" puts the repository's
 * node_modules/.bin at the front of it, so without this a program outside
 * the tree could still start one inside it.
 */
export function pathOutsideRepository(pathValue: string, root: string): string {
  return pathValue
    .split(path.delimiter)
    .filter((entry) => entry !== '' && path.isAbsolute(entry) && !insideRepository(entry, root))
    .join(path.delimiter);
}

/** The largest package.json read from node_modules. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** A package.json as a record, or null: not a regular file, too large, not JSON, not an object. Never throws. */
function readManifest(dir: string): Record<string, unknown> | null {
  try {
    const file = path.join(dir, 'package.json');
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) {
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
 */
export function localPackageVersion(
  binEntry: string,
  repoRoot: string,
  expectedName: string
): { version: InstalledVersion } | { reason: VersionUnknownReason } {
  let modulesReal: string;
  let binReal: string;
  try {
    modulesReal = realpathSync(path.join(repoRoot, 'node_modules'));
    binReal = realpathSync(binEntry);
  } catch {
    return { reason: 'bin-outside-node-modules' };
  }
  if (!isInside(binReal, modulesReal) || binReal === modulesReal) {
    return { reason: 'bin-outside-node-modules' };
  }
  let manifest: Record<string, unknown> | null = null;
  if (path.dirname(binReal) === path.join(modulesReal, '.bin')) {
    // A shim file, not a link: the package is where the package manager put it.
    let packageReal: string;
    try {
      packageReal = realpathSync(path.join(modulesReal, ...expectedName.split('/')));
    } catch {
      return { reason: 'package-json-missing' };
    }
    if (!isInside(packageReal, modulesReal)) {
      return { reason: 'bin-outside-node-modules' };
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
  let binary: ResolvedBinary | null;
  try {
    // The same call a run with no trust base makes. Outside a repository
    // there is no node_modules/.bin to prefer, so only PATH is searched.
    binary = resolveGateBinary(gate, root, options.pathValue, { skipNodeModules: options.repoRoot === null });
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
  // Every file the probe would start. A policy command reaches here only
  // under --run-policy-commands, which is the one case a program the
  // repository names is run; a PATH copy is run only from outside the tree.
  if (binary.source === 'path' && [binary.command, binary.program, binary.versionProbe.command].some((each) => insideRepository(each, root))) {
    return { ...found, install, reason: 'inside-repository-not-run' };
  }
  const probed = probeInstalledVersion(binary, name, root, options.probeTimeoutMs ?? 10_000, {
    ...process.env,
    PATH: pathOutsideRepository(options.pathValue, root),
  });
  const version = probed === null ? null : parseInstalledVersion(probed);
  return { ...found, install, version, reason: version === null ? 'probe-failed' : null, executed: true };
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
  const { policy, readable } = readPolicy(options.repoRoot);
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
    policyReadable: readable,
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

function unknownWords(each: DoctorPackage): string {
  switch (each.versionUnknownReason) {
    case 'bin-outside-node-modules':
      return 'its node_modules/.bin entry leads outside node_modules, and doctor does not run it';
    case 'package-json-missing':
      return 'no readable package.json was found for it in node_modules, and doctor does not run it';
    case 'package-name-mismatch':
      return 'the package.json found for it in node_modules is not that of ' + each.package + ', and doctor does not run it';
    case 'version-not-a-version':
      return 'the version in its package.json is not a version, and doctor does not run it';
    case 'inside-repository-not-run':
      return 'the copy on PATH is inside the repository, and doctor does not run a program from the repository';
    case 'no-safe-probe':
      return 'the binary found cannot be asked its version safely';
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
      return subject + published + ': version-unknown (' + unknownWords(each) + ').' + failed + newer;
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
    lines.push('conductor doctor: not in a git repository, so the gates were looked for on PATH only.');
  }
  if (!report.policyReadable) {
    lines.push('conductor doctor: ' + POLICY_FILE_NAME + ' could not be read, so a command override in it was not applied.');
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
