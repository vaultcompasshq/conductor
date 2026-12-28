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
// The installed side is resolved exactly as a run with no trust base
// resolves it: the policy's own gate entry when there is one (so a
// "command:" override is honoured), resolveGateBinary for where the binary
// is, and the gate runner's own version probe for what it says it is.

import { readFileSync, realpathSync, statSync } from 'node:fs';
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

export { DEFAULT_MIN_AGE_DAYS, fetchGet } from './registry-lookup.js';

export type DoctorState = 'current' | 'behind' | 'ahead' | 'not-installed' | 'lookup-failed' | 'version-unknown';

/** Every state, in the order the last line counts them. */
export const DOCTOR_STATES: readonly DoctorState[] = [
  'current',
  'ahead',
  'behind',
  'not-installed',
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
  /** The installed version, or null when nothing is installed or it could not be read. */
  installed: string | null;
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

function gateInstalled(name: Exclude<FamilyName, 'conductor'>, policy: Policy | null, options: DoctorOptions): Installed {
  const role = ROLE_FOR_GATE[name];
  const written = policy?.gates[role];
  const gate: GatePolicy =
    written !== undefined && written.product === name
      ? written
      : { role, product: name, enabled: true, stage: DEFAULT_STAGE_FOR_ROLE[role], enforce: true, excludedByCli: false, options: {} };
  const enabled = policy === null ? null : written !== undefined && written.product === name && written.enabled;
  const root = options.repoRoot ?? options.cwd;
  const missing = (lookedIn: string[]): Installed => ({
    version: null,
    found: false,
    source: null,
    install: null,
    enabled,
    lookedIn,
  });
  let binary;
  try {
    // The same call a run with no trust base makes. Outside a repository
    // there is no node_modules/.bin to prefer, so only PATH is searched.
    binary = resolveGateBinary(gate, root, options.pathValue, { skipNodeModules: options.repoRoot === null });
  } catch (error) {
    if (error instanceof ResolveError) {
      return missing(['gates.' + role + '.command in ' + POLICY_FILE_NAME]);
    }
    throw error;
  }
  if (binary === null) {
    return missing(options.repoRoot === null ? ['PATH'] : ['node_modules/.bin', 'PATH']);
  }
  const probed = probeInstalledVersion(binary, name, root, options.probeTimeoutMs ?? 10_000);
  return {
    version: probed === null ? null : parseInstalledVersion(probed),
    found: true,
    source: binary.source,
    install: binary.source === 'node_modules' ? 'project' : binary.source === 'path' ? 'global' : 'policy-command',
    enabled,
    lookedIn: [],
  };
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
  if (!installed.found) {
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
    } else if (state === 'not-installed' && installed.enabled !== false) {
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
 * 1 when something is behind, or a gate the repository uses is not
 * installed; 0 when every package is current or ahead. A gate that is not
 * installed and that .guardrails.yaml does not enable is not counted: a run
 * here does not use it.
 */
export function doctorExitCode(packages: readonly DoctorPackage[]): number {
  if (packages.some((each) => each.lookupFailure !== null || each.state === 'version-unknown')) {
    return EXIT_COULD_NOT_RUN;
  }
  if (packages.some((each) => each.state === 'behind' || (each.state === 'not-installed' && each.enabled !== false))) {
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
      const next =
        each.enabled === false
          ? ' ' + POLICY_FILE_NAME + ' does not enable it, so a run here does not use it.'
          : each.upgrade === null
            ? ''
            : ' Install: ' + each.upgrade;
      return each.name + published + ': not-installed.' + looked + next + failed + newer;
    }
    case 'version-unknown':
      return subject + published + ': version-unknown. It did not answer --version with a version.' + failed + newer;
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
