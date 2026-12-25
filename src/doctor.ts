// `conductor doctor`: is the installed conductor, or one of the three family
// gates, behind what is published (issue 185).
//
// It reports. It installs nothing, changes nothing and writes no file. This is
// the only command that asks the registry (src/registry.ts), and nothing on
// the run path loads this file: src/cli.ts loads it with import() inside the
// doctor command.

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK } from './exit-codes.js';
import { resolutionPlace } from './gate-runner.js';
import { gateChildEnv } from './git.js';
import { DEFAULT_STAGE_FOR_ROLE, MissingPolicyError, POLICY_FILE_NAME, PRODUCT_FOR_ROLE, loadPolicy } from './policy.js';
import type { GatePolicy, GateRole, Policy, Product } from './policy.js';
import { profileFor } from './products.js';
import {
  FAMILY_PACKAGES,
  MINIMUM_RELEASE_AGE_DAYS,
  compareSemver,
  isPrerelease,
  isSemver,
  lookupPublished,
} from './registry.js';
import type { FamilyTool, FetchLike, InsideWindow, Lookup, LookupFailureReason } from './registry.js';
import { ResolveError, commandIsGateProgram, resolveGateBinary } from './resolve.js';
import type { ResolutionSource, ResolvedBinary } from './resolve.js';

export type ToolState =
  | 'up-to-date'
  /** Installed is a published release still inside doctor's own window. */
  | 'inside-window'
  | 'behind'
  /** Newer than every published stable version. */
  | 'ahead'
  /** Installed is a prerelease newer than the published version, and not `ahead`. */
  | 'not-comparable'
  /** Installed is newer than the published version, and deprecated in the registry. */
  | 'deprecated'
  | 'not-installed'
  /** The policy does not enable this gate: nothing was started or looked up for it. */
  | 'not-enabled'
  | 'could-not-look-up';

/** Where the installed copy was found; `running` is the conductor that printed this. */
export type InstalledSource = ResolutionSource | 'running';

/** One tool. Every key is always present; docs/commands.md documents the shape. */
export interface ToolReport {
  tool: FamilyTool;
  package: string;
  state: ToolState;
  installed: string | null;
  source: InstalledSource | null;
  /** The newest published version that is out of doctor's own window. */
  published: string | null;
  publishedAt: string | null;
  insideWindow: InsideWindow | null;
  upgradeCommand: string | null;
  failure: {
    reason: LookupFailureReason | 'installed-version-unreadable' | 'installed-version-not-published';
    detail: string;
  } | null;
}

/**
 * Why there is no repository root to read a policy file from. Only the first
 * is git saying there is no repository; with the others the directory may
 * well be in one.
 */
export type PolicyNotReadReason = 'not-a-git-repository' | 'git-directory' | 'git-not-found' | 'git-could-not-tell';

const POLICY_NOT_READ: Record<PolicyNotReadReason, string> = {
  'not-a-git-repository': 'this directory is not inside a git repository',
  'git-directory': 'this is a git directory, not a working tree',
  'git-not-found': 'git is not on PATH, so whether this directory is inside a repository is not known',
  'git-could-not-tell': 'git could not say whether this directory is inside a repository',
};

/** gitleaks or osv-scanner: no package of this family, so nothing to compare and no state. */
export interface ExternalToolReport {
  tool: Product;
  found: boolean;
  /** Null when it was not found, or when it printed no version. */
  version: string | null;
}

export interface DoctorReport {
  version: 1;
  checkedAt: string;
  minimumReleaseAgeDays: number;
  exitCode: number;
  tools: ToolReport[];
  /** This key and the next are there only when no policy was read for want of a repository root. */
  policyNotRead?: { reason: PolicyNotReadReason; detail: string };
  externalTools?: ExternalToolReport[];
}

export interface DoctorOptions {
  /** The repository root, or with `policyNotRead` the directory the command was run in. */
  repoRoot: string;
  /** Set when there is no repository root: no policy file is read, and gates are looked up on PATH only. */
  policyNotRead?: PolicyNotReadReason;
  pathValue: string;
  /** The conductor that is running: its version, and the directory of its package. */
  conductor: { version: string; dir: string };
  fetch?: FetchLike;
  now?: () => number;
  /** The limit on each registry lookup, not on a gate: a gate's limit is `resolveTimeLimit`'s. */
  lookupTimeoutMs?: number;
  /** The limit on each gate's --version here, `PROBE_LIMIT_MS` when not given. */
  probeLimitMs?: number;
}

/**
 * How long a gate has to answer --version here. Doctor's own, and shorter
 * than a gate's limit on a run, which is for a scan.
 */
export const PROBE_LIMIT_MS = 10_000;

interface Installed {
  tool: FamilyTool;
  source: InstalledSource | null;
  /** False when resolution found nothing to run. */
  found: boolean;
  /** Null when nothing was found, or when its version could not be read. */
  version: string | null;
  /** Why the version of a copy that was found could not be read. */
  unreadable?: string;
}

const GATE_ROLE: Record<Exclude<FamilyTool, 'conductor'>, GateRole> = {
  'dep-guard': 'dependencies',
  'vault-guard': 'secrets',
  'intent-guard': 'intent',
};

const TOOLS = Object.keys(FAMILY_PACKAGES) as FamilyTool[];

/** The roles gitleaks and osv-scanner fill. */
const EXTERNAL_ROLES: readonly GateRole[] = ['secrets-history', 'vulnerabilities'];

/** The policy here, or null when there is none. One that does not parse throws, as it does for a run. */
function policyHere(repoRoot: string): Policy | null {
  try {
    return loadPolicy(repoRoot);
  } catch (error) {
    if (error instanceof MissingPolicyError) {
      return null;
    }
    throw error;
  }
}

function realPath(target: string): string | null {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

function conductorSource(repoRoot: string, dir: string): InstalledSource {
  const modules = realPath(path.join(repoRoot, 'node_modules'));
  const own = realPath(dir);
  return modules !== null && own !== null && own.startsWith(`${modules}${path.sep}`) ? 'node_modules' : 'running';
}

/**
 * Whether the version probe of a policy `command:` asks the gate, and not a
 * wrapper that starts it. Resolution falls back to asking the command itself,
 * which for `pnpm exec dep-guard` is the version of pnpm; a run compares that
 * with the pin and refuses it, and here it would read as the gate's own.
 *
 * True when the command is named as the gate, or when the probe goes through
 * a script the args hand to an interpreter (scriptVersionProbe,
 * src/resolve.ts). That script must be written as a path or with an
 * extension, since a bare word is as likely a subcommand (`exec`), and any
 * option before it must carry its value after an `=`: in `node -r ./setup.js`
 * the file belongs to the option, and node answers for itself. What a script
 * prints is taken as the gate's version; one that is itself a wrapper is not
 * recognised.
 */
function probeAsksTheGate(gate: GatePolicy, binary: ResolvedBinary): boolean {
  if (binary.source !== 'policy' || commandIsGateProgram(gate)) {
    return true;
  }
  const spec = profileFor(gate.product).versionProbe;
  if (spec === null || binary.versionProbe === null || binary.command !== gate.command) {
    return false;
  }
  const before = binary.versionProbe.argv.slice(0, -spec.argv.length);
  const script = before.pop();
  return script !== undefined && /[\\/.]/.test(script) && before.every((arg) => arg.includes('='));
}

/**
 * Asks a gate for its version as a run does (the same program, arguments,
 * directory, environment and pattern), under doctor's own limit and with
 * SIGKILL at the end of it, so a gate that ignores SIGTERM cannot hold it.
 */
function askVersion(
  gate: GatePolicy,
  binary: ResolvedBinary,
  repoRoot: string,
  limitMs: number
): { version: string } | { version: null; unreadable: string } {
  if (!probeAsksTheGate(gate, binary)) {
    return {
      version: null,
      unreadable: 'the policy command is a wrapper, whose own version is not the version of the gate',
    };
  }
  const nothing = { version: null, unreadable: 'its --version did not print one' };
  const spec = profileFor(gate.product).versionProbe;
  if (spec === null || binary.versionProbe === null) {
    return nothing;
  }
  const probe = spawnSync(binary.versionProbe.command, binary.versionProbe.argv, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: gateChildEnv(process.env),
    timeout: limitMs,
    killSignal: 'SIGKILL',
  });
  if ((probe.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    return { version: null, unreadable: 'its --version did not finish in time' };
  }
  if (probe.status !== 0 || typeof probe.stdout !== 'string') {
    return nothing;
  }
  const match = spec.pattern.exec(probe.stdout.trim().split('\n')[0]?.trim() ?? '');
  const version = match === null ? '' : (match[1] ?? match[0]).replace(/^v/, '');
  return isSemver(version) ? { version } : nothing;
}

/** A gate no policy entry describes. */
function unconfiguredGate(role: GateRole, enabled: boolean): GatePolicy {
  return {
    role,
    product: PRODUCT_FOR_ROLE[role],
    enabled,
    stage: DEFAULT_STAGE_FOR_ROLE[role],
    enforce: true,
    excludedByCli: false,
    options: {},
  };
}

/** Whether an external tool is on PATH, and the version it prints. Never a judgement on that version. */
function externalTool(role: GateRole, options: DoctorOptions): ExternalToolReport {
  const gate = unconfiguredGate(role, true);
  const binary = resolveGateBinary(gate, options.repoRoot, options.pathValue, { skipNodeModules: true });
  return {
    tool: gate.product,
    found: binary !== null,
    version:
      binary === null
        ? null
        : askVersion(gate, binary, options.repoRoot, options.probeLimitMs ?? PROBE_LIMIT_MS).version,
  };
}

/**
 * The copy `conductor run` would start for this gate here; null when the
 * policy does not enable it. With no repository root, the copy on PATH.
 */
function installedGate(
  tool: Exclude<FamilyTool, 'conductor'>,
  policy: Policy | null,
  options: DoctorOptions
): Installed | null {
  const role = GATE_ROLE[tool];
  // With no policy file at all, all three are asked about: nothing has been
  // switched off, and the question is about the machine.
  const gate = policy?.gates[role] ?? unconfiguredGate(role, policy === null);
  if (!gate.enabled) {
    return null;
  }
  let binary: ResolvedBinary | null;
  try {
    binary = resolveGateBinary(gate, options.repoRoot, options.pathValue, {
      skipNodeModules: options.policyNotRead !== undefined,
    });
  } catch (error) {
    if (!(error instanceof ResolveError)) {
      throw error;
    }
    // The policy's command names no file. A run does not fall back, so neither does this.
    return { tool, source: 'policy', found: false, version: null };
  }
  if (binary === null) {
    return { tool, source: null, found: false, version: null };
  }
  const { probeLimitMs = PROBE_LIMIT_MS } = options;
  return { tool, source: binary.source, found: true, ...askVersion(gate, binary, options.repoRoot, probeLimitMs) };
}

/**
 * The command that installs one exact version where the installed copy came
 * from. Never a tag such as latest: a tag can move to a release still inside
 * the window between this report and the install.
 *
 * The global form is the README's install command with the version added;
 * tests/doctor.test.ts reads the README and holds the two together.
 */
function installCommand(tool: FamilyTool, version: string, source: InstalledSource | null, repoRoot: string): string {
  const spec = `${FAMILY_PACKAGES[tool]}@${version}`;
  if (source !== 'node_modules') {
    return `npm install -g ${spec}`;
  }
  const has = (name: string): boolean => existsSync(path.join(repoRoot, name));
  if (has('pnpm-lock.yaml')) {
    return `pnpm add -D ${has('pnpm-workspace.yaml') ? '-w ' : ''}${spec}`;
  }
  if (has('yarn.lock')) {
    return `yarn add -D ${spec}`;
  }
  if (has('bun.lock') || has('bun.lockb')) {
    return `bun add -d ${spec}`;
  }
  return `npm install --save-dev ${spec}`;
}

function toolReport(installed: Installed, lookup: Lookup, repoRoot: string): ToolReport {
  const { tool, source, version } = installed;
  const published = lookup.ok ? lookup.published : null;
  let failure: ToolReport['failure'] = lookup.ok ? null : { reason: lookup.reason, detail: lookup.detail };
  let state: ToolState;
  if (!installed.found) {
    state = 'not-installed';
  } else if (!lookup.ok) {
    state = 'could-not-look-up';
  } else if (version === null) {
    state = 'could-not-look-up';
    failure = {
      reason: 'installed-version-unreadable',
      detail: installed.unreadable ?? 'its --version did not print one',
    };
  } else {
    const order = compareSemver(version, lookup.published.version);
    if (order <= 0) {
      state = order === 0 ? 'up-to-date' : 'behind';
    } else if (compareSemver(version, lookup.newestOfAll) > 0) {
      state = 'ahead';
    } else if (lookup.younger.some((each) => compareSemver(version, each) === 0)) {
      state = 'inside-window';
    } else if (isPrerelease(version)) {
      // Judged by the version's own text: the lookup keeps nothing about prereleases.
      state = 'not-comparable';
    } else if (lookup.deprecated.some((each) => compareSemver(version, each) === 0)) {
      state = 'deprecated';
    } else {
      // The registry does not list it, so it cannot be checked.
      state = 'could-not-look-up';
      failure = { reason: 'installed-version-not-published', detail: 'it is newer, but it is not published' };
    }
  }
  return {
    tool,
    package: FAMILY_PACKAGES[tool],
    state,
    installed: version,
    source,
    published: published?.version ?? null,
    publishedAt: published?.publishedAt ?? null,
    insideWindow: lookup.insideWindow,
    upgradeCommand:
      published !== null && (state === 'behind' || state === 'not-installed')
        ? installCommand(tool, published.version, source, repoRoot)
        : null,
    failure,
  };
}

/** A gate the policy does not enable: `conductor run` never starts it, and neither does this. */
function notEnabled(tool: FamilyTool): ToolReport {
  return {
    tool,
    package: FAMILY_PACKAGES[tool],
    state: 'not-enabled',
    installed: null,
    source: null,
    published: null,
    publishedAt: null,
    insideWindow: null,
    upgradeCommand: null,
    failure: null,
  };
}

/** The states that leave something to do, and so exit 1. */
const TO_DO: readonly ToolState[] = ['behind', 'deprecated', 'not-installed'];

/**
 * 2 when anything could not be looked up, then 1 when a tool leaves something
 * to do, then 0. Outside a repository no gate is known to be enabled, so one
 * that is not installed leaves nothing to do. When git did not say there is
 * no repository, there may be a policy here that was not read, and that is 2.
 */
function exitCodeFor(tools: ToolReport[], policyNotRead: PolicyNotReadReason | undefined): number {
  const gitDidNotSay = policyNotRead !== undefined && policyNotRead !== 'not-a-git-repository';
  if (gitDidNotSay || tools.some((each) => each.failure !== null)) {
    return EXIT_COULD_NOT_RUN;
  }
  const toDo = (state: ToolState): boolean =>
    TO_DO.includes(state) && !(state === 'not-installed' && policyNotRead !== undefined);
  return tools.some((each) => toDo(each.state)) ? EXIT_BLOCKED : EXIT_OK;
}

/** Throws only for a policy file that cannot be used, and then before any request. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const { policyNotRead } = options;
  const policy = policyNotRead === undefined ? policyHere(options.repoRoot) : null;
  const installed = TOOLS.map((tool): Installed | null =>
    tool === 'conductor'
      ? {
          tool,
          source: conductorSource(options.repoRoot, options.conductor.dir),
          found: true,
          version: isSemver(options.conductor.version) ? options.conductor.version : null,
        }
      : installedGate(tool, policy, options)
  );
  const now = (options.now ?? Date.now)();
  const tools = await Promise.all(
    TOOLS.map(async (tool, index) => {
      const each = installed[index] ?? null;
      if (each === null) {
        return notEnabled(tool);
      }
      const lookup = await lookupPublished(tool, {
        fetch: options.fetch ?? globalThis.fetch,
        now,
        ...(options.lookupTimeoutMs === undefined ? {} : { lookupTimeoutMs: options.lookupTimeoutMs }),
      });
      return toolReport(each, lookup, options.repoRoot);
    })
  );
  return {
    version: 1,
    checkedAt: new Date(now).toISOString(),
    minimumReleaseAgeDays: MINIMUM_RELEASE_AGE_DAYS,
    exitCode: exitCodeFor(tools, policyNotRead),
    tools,
    ...(policyNotRead === undefined
      ? {}
      : {
          policyNotRead: { reason: policyNotRead, detail: POLICY_NOT_READ[policyNotRead] },
          externalTools: EXTERNAL_ROLES.map((role) => externalTool(role, options)),
        }),
  };
}

function placeOf(source: InstalledSource): string {
  return source === 'running' ? 'this command' : resolutionPlace(source);
}

function toolLine(report: ToolReport): string {
  const { tool, state, installed, source, published, failure, insideWindow, upgradeCommand } = report;
  const command =
    tool === 'conductor' ? '' : `gates.${GATE_ROLE[tool]}.command in ${POLICY_FILE_NAME}`;
  const where = source === null ? '' : ` (${placeOf(source)})`;
  let line: string;
  if (state === 'not-enabled') {
    line = `${tool} (not enabled in the policy): installed version not checked.`;
  } else if (state === 'inside-window') {
    line =
      `${tool} ${installed}${where}: up to date with ${installed}, a release inside doctor's own ` +
      `${MINIMUM_RELEASE_AGE_DAYS}-day window; the newest release past it is ${published}.`;
  } else if (state === 'not-comparable') {
    line = `${tool} ${installed}${where}, published ${published}: not comparable, the installed version is a prerelease.`;
  } else if (state === 'deprecated') {
    line =
      `${tool} ${installed}${where}, published ${published}: the installed version is deprecated on npm. ` +
      `${published} is older, and is the newest release past doctor's own ${MINIMUM_RELEASE_AGE_DAYS}-day window ` +
      'that is not deprecated.';
  } else if (failure?.reason === 'installed-version-not-published') {
    line = `${tool} ${installed}${where}: could not compare it with the published ${published}: ${failure.detail}.`;
  } else if (state === 'not-installed') {
    const why = source === 'policy' ? ` (${command} names no file)` : '';
    line =
      failure === null
        ? `${tool}: not installed${why}, published ${published}.`
        : `${tool}: not installed${why}. Could not look up the published version: ${failure.detail}.`;
  } else if (failure?.reason === 'installed-version-unreadable') {
    line = `${tool}${where}: could not look up the installed version: ${failure.detail}. Published ${published}.`;
  } else if (failure !== null) {
    const version = installed === null ? '' : ` ${installed}`;
    line = `${tool}${version}${where}: could not look up the published version: ${failure.detail}.`;
  } else {
    const words = state === 'behind' ? 'behind' : state === 'ahead' ? 'ahead' : 'up to date';
    line = `${tool} ${installed}${where}, published ${published}: ${words}.`;
  }
  if (insideWindow !== null && !(state === 'inside-window' && insideWindow.version === installed)) {
    line +=
      ` ${insideWindow.version} was published less than ${MINIMUM_RELEASE_AGE_DAYS} days ago and ` +
      `clears doctor's own window at ${insideWindow.clearsAt}.`;
  }
  // Last on the line, so it can be copied to the end of it.
  if (upgradeCommand !== null) {
    if (source === 'policy') {
      line += ` The new build has to be the file ${command} names.`;
    }
    line += ` ${state === 'behind' ? 'Upgrade' : 'Install'}: ${upgradeCommand}`;
  }
  return line;
}

const WINDOW_NOTE =
  `Published means on npm for at least ${MINIMUM_RELEASE_AGE_DAYS} days: that is doctor's own window, ` +
  "not dep-guard's minAgeDays setting.";

function externalLine({ tool, found, version }: ExternalToolReport): string {
  return found
    ? `${tool}${version === null ? '' : ` ${version}`} (PATH): found, not compared with a published version.`
    : `${tool}: not found on PATH.`;
}

/** That no policy was read, when none was for want of a repository; one line per tool; then what the window is. */
export function renderDoctorText(report: DoctorReport): string {
  const { policyNotRead, externalTools = [] } = report;
  const first =
    policyNotRead === undefined
      ? []
      : [`No policy was read: ${policyNotRead.detail}. So no gate is known to be enabled.`];
  return `${[...first, ...report.tools.map(toolLine), ...externalTools.map(externalLine), WINDOW_NOTE].join('\n')}\n`;
}
