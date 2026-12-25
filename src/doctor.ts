// `conductor doctor`: is the installed conductor, or one of the three family
// gates, behind what is published (issue 185).
//
// It reports. It installs nothing, changes nothing and writes no file. This is
// the only command that asks the registry (src/registry.ts), and nothing on
// the run path loads this file: src/cli.ts loads it with import() inside the
// doctor command.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK } from './exit-codes.js';
import { probeVersion, resolutionPlace, resolveTimeLimit } from './gate-runner.js';
import { DEFAULT_STAGE_FOR_ROLE, MissingPolicyError, POLICY_FILE_NAME, PRODUCT_FOR_ROLE, loadPolicy } from './policy.js';
import type { GatePolicy, GateRole, Policy } from './policy.js';
import {
  FAMILY_PACKAGES,
  MINIMUM_RELEASE_AGE_DAYS,
  compareSemver,
  isSemver,
  lookupPublished,
} from './registry.js';
import type { FamilyTool, FetchLike, InsideWindow, Lookup, LookupFailureReason } from './registry.js';
import { ResolveError, resolveGateBinary } from './resolve.js';
import type { ResolutionSource, ResolvedBinary } from './resolve.js';

export type ToolState = 'up-to-date' | 'behind' | 'ahead' | 'not-installed' | 'could-not-look-up';

/** Where the installed copy was found; `running` is the conductor that printed this. */
export type InstalledSource = ResolutionSource | 'running';

/** One tool. Every key is always present; docs/commands.md documents the shape. */
export interface ToolReport {
  tool: FamilyTool;
  package: string;
  state: ToolState;
  installed: string | null;
  source: InstalledSource | null;
  /** The newest published version at least the minimum release age old. */
  published: string | null;
  publishedAt: string | null;
  insideWindow: InsideWindow | null;
  upgradeCommand: string | null;
  failure: { reason: LookupFailureReason | 'installed-version-unreadable'; detail: string } | null;
}

export interface DoctorReport {
  version: 1;
  checkedAt: string;
  minimumReleaseAgeDays: number;
  exitCode: number;
  tools: ToolReport[];
}

export interface DoctorOptions {
  repoRoot: string;
  pathValue: string;
  /** The conductor that is running: its version, and the directory of its package. */
  conductor: { version: string; dir: string };
  fetch?: FetchLike;
  now?: () => number;
  /** The limit on each registry lookup, not on a gate: a gate's limit is `resolveTimeLimit`'s. */
  lookupTimeoutMs?: number;
}

interface Installed {
  tool: FamilyTool;
  source: InstalledSource | null;
  /** False when resolution found nothing to run. */
  found: boolean;
  /** Null when nothing was found, or when it did not print a semantic version. */
  version: string | null;
}

const GATE_ROLE: Record<Exclude<FamilyTool, 'conductor'>, GateRole> = {
  'dep-guard': 'dependencies',
  'vault-guard': 'secrets',
  'intent-guard': 'intent',
};

const TOOLS = Object.keys(FAMILY_PACKAGES) as FamilyTool[];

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

/** The copy `conductor run` would start for this gate here, asked for its version the way a run asks. */
function installedGate(tool: Exclude<FamilyTool, 'conductor'>, policy: Policy | null, options: DoctorOptions): Installed {
  const role = GATE_ROLE[tool];
  const gate: GatePolicy = policy?.gates[role] ?? {
    role,
    product: PRODUCT_FOR_ROLE[role],
    enabled: true,
    stage: DEFAULT_STAGE_FOR_ROLE[role],
    enforce: true,
    excludedByCli: false,
    options: {},
  };
  let binary: ResolvedBinary | null;
  try {
    binary = resolveGateBinary(gate, options.repoRoot, options.pathValue);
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
  const probe = probeVersion(binary, gate.product, options.repoRoot, resolveTimeLimit(gate, undefined));
  return {
    tool,
    source: binary.source,
    found: true,
    version: probe.kind === 'version' && isSemver(probe.value) ? probe.value : null,
  };
}

/**
 * The command that installs one exact version where the installed copy came
 * from. Never a tag such as latest: a tag can move to a release younger than
 * the minimum release age between this report and the install.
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
  } else if (published === null) {
    state = 'could-not-look-up';
  } else if (version === null) {
    state = 'could-not-look-up';
    failure = { reason: 'installed-version-unreadable', detail: 'its --version did not print one' };
  } else {
    const order = compareSemver(version, published.version);
    state = order === 0 ? 'up-to-date' : order > 0 ? 'ahead' : 'behind';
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

/** 2 when anything could not be looked up, then 1 when a tool is behind or not installed, then 0. */
function exitCodeFor(tools: ToolReport[]): number {
  if (tools.some((each) => each.failure !== null)) {
    return EXIT_COULD_NOT_RUN;
  }
  return tools.some((each) => each.state === 'behind' || each.state === 'not-installed') ? EXIT_BLOCKED : EXIT_OK;
}

/** Throws only for a policy file that cannot be used, and then before any request. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const policy = policyHere(options.repoRoot);
  const installed = TOOLS.map((tool): Installed =>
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
  const lookups = await Promise.all(
    TOOLS.map((tool) =>
      lookupPublished(tool, {
        fetch: options.fetch ?? globalThis.fetch,
        now,
        ...(options.lookupTimeoutMs === undefined ? {} : { lookupTimeoutMs: options.lookupTimeoutMs }),
      })
    )
  );
  const tools = installed.map((each, index) => toolReport(each, lookups[index]!, options.repoRoot));
  return {
    version: 1,
    checkedAt: new Date(now).toISOString(),
    minimumReleaseAgeDays: MINIMUM_RELEASE_AGE_DAYS,
    exitCode: exitCodeFor(tools),
    tools,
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
  if (state === 'not-installed') {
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
  if (insideWindow !== null) {
    line +=
      ` ${insideWindow.version} was published less than ${MINIMUM_RELEASE_AGE_DAYS} days ago and ` +
      `clears the minimum release age at ${insideWindow.clearsAt}.`;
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

/** One line per tool. */
export function renderDoctorText(report: DoctorReport): string {
  return `${report.tools.map(toolLine).join('\n')}\n`;
}
