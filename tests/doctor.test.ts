import { afterEach, describe, expect, it } from '@jest/globals';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectPackageManager,
  doctorExitCode,
  findRepositoryRoot,
  findRepositoryRoots,
  insideRepository,
  installCommand,
  localPackageVersion,
  MAX_POLICY_BYTES,
  PROBE_LIMIT_MS,
  parseInstalledVersion,
  pathOutsideRepository,
  compareWithPublished,
  renderDoctorText,
  repositoryBoundary,
  runDoctor,
  selfInstallKind,
} from '../src/doctor.js';
import type { DoctorOptions, DoctorPackage, DoctorReport, DoctorState } from '../src/doctor.js';
import { FAMILY_NAMES, FAMILY_PACKAGES, parseReleaseVersion, registryUrl } from '../src/registry-lookup.js';
import type { FamilyName, HttpGet } from '../src/registry-lookup.js';
import { stubGate } from './helpers/stub-gate.js';

// Nothing here reaches a network: runDoctor is handed a fake for the one
// call it makes. The gates are stub binaries in scratch directories, so the
// installed side goes through the real resolution and the real version probe.
//
// Every program placed INSIDE a scratch repository (a node_modules gate, a
// policy command, a PATH copy in the tree) appends to that machine's marker
// file when it is started, so "doctor did not run it" is an observation: the
// marker file does not exist.

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const GATES = ['dep-guard', 'vault-guard', 'intent-guard'] as const;
type Gate = (typeof GATES)[number];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The last line of every text report. */
const WINDOW_NOTE = "Published means on npm for at least 7 days: that is doctor's own window, not dep-guard's minAgeDays setting.";
const HEADER =
  'conductor doctor: "published" is the newest release at least 7 days old on registry.npmjs.org; prereleases and deprecated versions are not counted.';

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-doctor-')));
  temps.push(dir);
  return dir;
}

function daysAgo(days: number): string {
  return new Date(NOW - days * DAY).toISOString();
}

/** What the fake registry holds for one package: a version, a map of version to age in days (some deprecated), or a failure. */
type Shelf =
  | string
  | Record<string, number>
  | { ages: Record<string, number>; deprecated: Record<string, string> }
  | { status: number }
  | { raw: string }
  | { fail: 'reject' | 'hang' };

function packageDocument(name: FamilyName, releases: Record<string, number>, deprecated: Record<string, string> = {}): unknown {
  const versions: Record<string, unknown> = {};
  const time: Record<string, string> = {};
  for (const [version, age] of Object.entries(releases)) {
    versions[version] = { name: FAMILY_PACKAGES[name], version, ...(version in deprecated ? { deprecated: deprecated[version] } : {}) };
    time[version] = daysAgo(age);
  }
  return { name: FAMILY_PACKAGES[name], versions, time };
}

function registry(shelves: Partial<Record<FamilyName, Shelf>>): { get: HttpGet; urls: string[] } {
  const urls: string[] = [];
  const get: HttpGet = async (url) => {
    urls.push(url);
    const name = FAMILY_NAMES.find((each) => registryUrl(each) === url);
    const shelf: Shelf = (name === undefined ? undefined : shelves[name]) ?? '1.0.0';
    if (typeof shelf === 'object' && 'fail' in shelf) {
      if (shelf.fail === 'hang') {
        return new Promise<never>(() => {});
      }
      throw new TypeError('fetch failed');
    }
    if (typeof shelf === 'object' && 'status' in shelf) {
      return { status: shelf.status as number, date: null, body: null };
    }
    const document = (): unknown => {
      if (typeof shelf === 'string') {
        return packageDocument(name as FamilyName, { [shelf]: 100 });
      }
      return 'ages' in shelf
        ? packageDocument(name as FamilyName, shelf.ages as Record<string, number>, shelf.deprecated as Record<string, string>)
        : packageDocument(name as FamilyName, shelf as Record<string, number>);
    };
    const text = typeof shelf === 'object' && 'raw' in shelf ? (shelf.raw as string) : JSON.stringify(document());
    return {
      status: 200,
      date: null,
      body: (async function* () {
        yield Buffer.from(text, 'utf8');
      })(),
    };
  };
  return { get, urls };
}

interface Machine {
  repo: string;
  globalBin: string;
  selfEntry: string;
  /** Written to by every program inside the repository when it is started. */
  marker: string;
}

/** A program that records that it was started, then answers like a gate asked its version. */
function markerProgram(file: string, marker: string, versionLine = '9.9.9'): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, ['#!/bin/sh', 'echo started >> ' + JSON.stringify(marker), 'echo ' + JSON.stringify(versionLine), ''].join('\n'));
  chmodSync(file, 0o755);
  return file;
}

interface LocalInstall {
  /** The version in the package's package.json, or the whole file when manifest is given. */
  version?: string;
  /** The raw package.json text, or null for none at all. */
  manifest?: string | null;
  /** link: node_modules/.bin holds a link into the package, as npm writes. shim: a file of its own, as pnpm writes. */
  layout?: 'link' | 'shim';
}

/** A gate installed in the repository's node_modules. Its program and its shim are both marker programs. */
function installLocal(repo: string, gate: Gate, marker: string, spec: LocalInstall): void {
  const packageDir = path.join(repo, 'node_modules', '@vaultcompass', gate);
  const program = markerProgram(path.join(packageDir, 'dist', 'cli.js'), marker);
  const manifest =
    spec.manifest === undefined ? JSON.stringify({ name: '@vaultcompass/' + gate, version: spec.version ?? '1.0.0' }) : spec.manifest;
  if (manifest !== null) {
    writeFileSync(path.join(packageDir, 'package.json'), manifest);
  }
  const bin = path.join(repo, 'node_modules', '.bin', gate);
  mkdirSync(path.dirname(bin), { recursive: true });
  if (spec.layout === 'shim') {
    markerProgram(bin, marker);
  } else {
    symlinkSync(program, bin);
  }
}

/** A scratch repository and a global bin directory, with the stub gates each is given. */
function machine(spec: { local?: Partial<Record<Gate, string | LocalInstall>>; global?: Partial<Record<Gate, string>>; files?: Record<string, string> } = {}): Machine {
  const repo = tempDir();
  const prefix = tempDir();
  const globalBin = path.join(prefix, 'bin');
  mkdirSync(globalBin, { recursive: true });
  const marker = path.join(prefix, 'started.log');
  for (const [gate, local] of Object.entries(spec.local ?? {})) {
    installLocal(repo, gate as Gate, marker, typeof local === 'string' ? { version: local } : local);
  }
  for (const [gate, version] of Object.entries(spec.global ?? {})) {
    stubGate(globalBin, gate, { versionLine: version });
  }
  for (const [file, body] of Object.entries(spec.files ?? {})) {
    writeFileSync(path.join(repo, file), body);
  }
  return {
    repo,
    globalBin,
    selfEntry: path.join(prefix, 'lib', 'node_modules', '@vaultcompass', 'conductor', 'dist', 'cli.js'),
    marker,
  };
}

function doctor(
  on: Machine,
  get: HttpGet,
  extra: {
    selfVersion?: string;
    repoRoot?: string | null;
    lookupTimeoutMs?: number;
    probeTimeoutMs?: number;
    selfEntry?: string;
    runPolicyCommands?: boolean;
    pathValue?: string;
    boundary?: readonly string[];
    boundaryUnresolved?: boolean;
    cwd?: string;
    probe?: DoctorOptions['probe'];
  } = {}
): Promise<DoctorReport> {
  return runDoctor({
    repoRoot: extra.repoRoot === undefined ? on.repo : extra.repoRoot,
    cwd: extra.cwd ?? on.repo,
    pathValue: extra.pathValue ?? on.globalBin,
    ...(extra.boundary === undefined ? {} : { boundary: extra.boundary }),
    ...(extra.boundaryUnresolved === undefined ? {} : { boundaryUnresolved: extra.boundaryUnresolved }),
    ...(extra.probe === undefined ? {} : { probe: extra.probe }),
    self: { version: extra.selfVersion ?? '1.0.0', entry: extra.selfEntry ?? on.selfEntry },
    nowMs: NOW,
    httpGet: get,
    ...(extra.lookupTimeoutMs === undefined ? {} : { lookupTimeoutMs: extra.lookupTimeoutMs }),
    ...(extra.probeTimeoutMs === undefined ? {} : { probeTimeoutMs: extra.probeTimeoutMs }),
    ...(extra.runPolicyCommands === undefined ? {} : { runPolicyCommands: extra.runPolicyCommands }),
  });
}

function policyFile(lines: string[]): Record<string, string> {
  return { '.guardrails.yaml': ['version: 1', 'gates:', ...lines, ''].join('\n') };
}

function byName(report: DoctorReport, name: FamilyName): DoctorPackage {
  const found = report.packages.find((each) => each.name === name);
  if (found === undefined) {
    throw new Error('no ' + name + ' in the report');
  }
  return found;
}

const ALL_CURRENT = { 'dep-guard': '1.0.0', 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' };

/** The line of one package or external tool, never one of the command's own ("conductor doctor: ..."). */
function lineOf(report: DoctorReport, name: string): string {
  const own = (line: string): boolean => [' ', ',', ':'].some((next) => line.startsWith(name + next)) && !line.startsWith('conductor doctor:');
  return renderDoctorText(report).split('\n').find(own) ?? '';
}

const EXIT_FOR: Record<DoctorState, number> = {
  current: 0,
  'inside-window': 0,
  'not-comparable': 0,
  behind: 1,
  deprecated: 1,
  'not-published': 2,
  'not-installed': 1,
  disabled: 0,
  'policy-command-not-run': 0,
  'version-unknown': 2,
  'lookup-failed': 2,
};

describe('each state, for each gate', () => {
  const cases: Array<{ state: DoctorState; installed: string | null; shelf: Shelf }> = [
    { state: 'current', installed: '1.9.0', shelf: '1.9.0' },
    { state: 'behind', installed: '1.9.0', shelf: '1.10.0' },
    { state: 'inside-window', installed: '1.10.0', shelf: { '1.9.0': 100, '1.10.0': 2 } },
    { state: 'not-comparable', installed: '1.10.0-rc.1', shelf: '1.9.0' },
    { state: 'deprecated', installed: '1.10.0', shelf: { ages: { '1.9.0': 100, '1.10.0': 30 }, deprecated: { '1.10.0': 'broken' } } },
    { state: 'not-published', installed: '1.10.0', shelf: '1.9.0' },
    { state: 'not-installed', installed: null, shelf: '1.9.0' },
    { state: 'version-unknown', installed: '1.9.0 and more', shelf: '1.9.0' },
    { state: 'lookup-failed', installed: '1.9.0', shelf: { status: 503 } },
  ];

  for (const gate of GATES) {
    for (const { state, installed, shelf } of cases) {
      it(gate + ' is ' + state, async () => {
        const stubs: Partial<Record<Gate, string>> = { ...ALL_CURRENT };
        if (installed === null) {
          delete stubs[gate];
        } else {
          stubs[gate] = installed;
        }
        const on = machine({ global: stubs });

        const report = await doctor(on, registry({ [gate]: shelf }).get);

        expect(byName(report, gate).state).toBe(state);
        for (const other of FAMILY_NAMES.filter((each) => each !== gate)) {
          expect(byName(report, other).state).toBe('current');
        }
        expect(report.exitCode).toBe(EXIT_FOR[state]);
        const lines = renderDoctorText(report).split('\n');
        expect(lines.filter((line) => line.startsWith(gate))).toHaveLength(1);
        expect(lines.find((line) => line.startsWith(gate))).toContain(': ' + state);
        expect(lines.slice(-3)).toEqual([
          state === 'current' ? 'conductor doctor: 4 current.' : 'conductor doctor: 3 current, 1 ' + state + '.',
          WINDOW_NOTE,
          '',
        ]);
      });
    }
  }
});

describe('each state, for conductor itself', () => {
  const cases: Array<{ state: DoctorState; self: string; shelf: Shelf }> = [
    { state: 'current', self: '1.9.0', shelf: '1.9.0' },
    { state: 'behind', self: '1.9.0', shelf: '1.10.0' },
    { state: 'inside-window', self: '1.10.0', shelf: { '1.9.0': 100, '1.10.0': 2 } },
    { state: 'not-comparable', self: '1.10.0-rc.1', shelf: '1.9.0' },
    { state: 'deprecated', self: '1.10.0', shelf: { ages: { '1.9.0': 100, '1.10.0': 30 }, deprecated: { '1.10.0': 'broken' } } },
    { state: 'not-published', self: '1.10.0', shelf: '1.9.0' },
    { state: 'version-unknown', self: 'not a version', shelf: '1.9.0' },
    { state: 'lookup-failed', self: '1.9.0', shelf: { fail: 'reject' } },
  ];

  // There is no not-installed for conductor: the one reported is the one running.
  for (const { state, self, shelf } of cases) {
    it('conductor is ' + state, async () => {
      const on = machine({ global: ALL_CURRENT });

      const report = await doctor(on, registry({ conductor: shelf }).get, { selfVersion: self });

      expect(byName(report, 'conductor')).toMatchObject({ state, source: 'self', install: 'global' });
      expect(GATES.map((gate) => byName(report, gate).state)).toEqual(['current', 'current', 'current']);
      expect(report.exitCode).toBe(EXIT_FOR[state]);
    });
  }
});

describe('the text report', () => {
  it('prints one line per package, the upgrade command for the one behind, and a count', async () => {
    const on = machine({
      local: { 'vault-guard': '1.15.5' },
      global: { 'dep-guard': '0.11.1' },
      files: { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" },
    });
    const { get } = registry({
      conductor: { '1.4.0': 40, '1.5.0': 2 },
      'dep-guard': '0.23.1',
      'vault-guard': '1.15.5',
      'intent-guard': '1.13.1',
    });

    const report = await doctor(on, get, { selfVersion: '1.4.0' });

    expect(renderDoctorText(report)).toBe(
      [
        HEADER,
        'conductor 1.4.0 (this command, not installed in this project), published 1.4.0: current. Newer: 1.5.0, published 2 days ago, is younger than 7 days and is not recommended yet.',
        'dep-guard 0.11.1 (PATH), published 0.23.1: behind. Upgrade: npm install -g @vaultcompass/dep-guard@0.23.1',
        'vault-guard 1.15.5 (node_modules/.bin), published 1.15.5: current.',
        'intent-guard, published 1.13.1: not-installed. Looked in node_modules/.bin, then PATH. Install: npm install -g @vaultcompass/intent-guard@1.13.1',
        'conductor doctor: a project install is suggested with pnpm (its lockfile is here), a global one with npm. Nothing was installed or changed.',
        'conductor doctor: 2 current, 1 behind, 1 not-installed.',
        WINDOW_NOTE,
        '',
      ].join('\n')
    );
    expect(report.exitCode).toBe(1);
  });

  it('says what each kind of failed lookup was, and still prints every other line', async () => {
    const on = machine({ global: ALL_CURRENT });
    const { get } = registry({
      conductor: { fail: 'reject' },
      'dep-guard': { status: 404 },
      'vault-guard': { raw: '<html>' },
      'intent-guard': { fail: 'hang' },
    });

    const report = await doctor(on, get, { lookupTimeoutMs: 50 });

    expect(renderDoctorText(report)).toBe(
      [
        HEADER,
        'conductor 1.0.0 (this command, not installed in this project): lookup-failed (the registry could not be reached). What is published is not known, so this does not say it is current.',
        'dep-guard 1.0.0 (PATH): lookup-failed (the registry answered 404). What is published is not known, so this does not say it is current.',
        'vault-guard 1.0.0 (PATH): lookup-failed (the package document could not be read). What is published is not known, so this does not say it is current.',
        'intent-guard 1.0.0 (PATH): lookup-failed (no answer within 0.05 seconds). What is published is not known, so this does not say it is current.',
        'conductor doctor: 4 lookup-failed.',
        WINDOW_NOTE,
        '',
      ].join('\n')
    );
    expect(report.exitCode).toBe(2);
    expect(report.packages.map((each) => each.lookupFailure?.kind)).toEqual(['network-error', 'http-status', 'unparseable', 'timeout']);
  });

  it('one failed lookup does not hide the three that worked, and is never current', async () => {
    const on = machine({ global: { ...ALL_CURRENT, 'intent-guard': '0.9.0' } });

    const report = await doctor(on, registry({ 'vault-guard': { fail: 'reject' } }).get);

    expect(report.packages.map((each) => each.state)).toEqual(['current', 'current', 'lookup-failed', 'behind']);
    expect(byName(report, 'vault-guard')).toMatchObject({ installed: '1.0.0', published: null, upgrade: null });
    expect(byName(report, 'intent-guard').upgrade).toBe('npm install -g @vaultcompass/intent-guard@1.0.0');
    // The failed lookup outranks the gate that is behind: 2, not 1.
    expect(report.exitCode).toBe(2);
  });

  it('names a document over the size cap and a registry with nothing old enough', async () => {
    const on = machine({ global: ALL_CURRENT });
    const { get } = registry({ 'dep-guard': { raw: ' '.repeat(8 * 1024 * 1024 + 1) }, 'vault-guard': { '2.0.0': 3 } });

    const text = renderDoctorText(await doctor(on, get));

    expect(text).toContain('dep-guard 1.0.0 (PATH): lookup-failed (the package document is over 8 MiB).');
    expect(text).toContain('vault-guard 1.0.0 (PATH): lookup-failed (no release at least 7 days old).');
  });

  it('a gate that is not installed and whose lookup failed says both, and exits 2', async () => {
    const on = machine({ global: { 'dep-guard': '1.0.0', 'vault-guard': '1.0.0' } });

    const report = await doctor(on, registry({ 'intent-guard': { status: 500 } }).get);

    expect(byName(report, 'intent-guard')).toMatchObject({ state: 'not-installed', lookupFailure: { kind: 'http-status', status: 500 } });
    expect(renderDoctorText(report)).toContain(
      'intent-guard: not-installed. Looked in node_modules/.bin, then PATH. The lookup failed (the registry answered 500), so what is published is not known.'
    );
    expect(report.exitCode).toBe(2);
  });

  it('names a younger release and does not recommend it, and uses 7 days whatever minAgeDays a dep-guard config sets', async () => {
    const on = machine({ global: ALL_CURRENT, files: { '.dep-guard.json': '{"minAgeDays": 0}\n' } });
    const held = await doctor(on, registry({ 'dep-guard': { '1.0.0': 30, '1.1.0': 1 } }).get);

    expect(held.minimumReleaseAgeDays).toBe(7);
    expect(byName(held, 'dep-guard')).toMatchObject({ state: 'current', published: '1.0.0', upgrade: null, newer: { version: '1.1.0', reason: 'younger' } });
    expect(renderDoctorText(held)).toContain(
      'dep-guard 1.0.0 (PATH), published 1.0.0: current. Newer: 1.1.0, published 1 day ago, is younger than 7 days and is not recommended yet.'
    );

    writeFileSync(path.join(on.repo, '.dep-guard.json'), '{"minAgeDays": 30}\n');
    const taken = await doctor(on, registry({ 'dep-guard': { '1.0.0': 30, '1.1.0': 8 } }).get);
    expect(byName(taken, 'dep-guard')).toMatchObject({ state: 'behind', published: '1.1.0' });
  });
});

describe('an installed version newer than the published one', () => {
  const AGES = { '1.0.0': 100, '1.1.0': 30, '1.2.0': 2 };
  const HELD = ' Newer: 1.2.0, published 2 days ago, is younger than 7 days and is not recommended yet.';
  const conductorAt = async (version: string, ages: Record<string, number>, deprecated: Record<string, string> = {}): Promise<DoctorReport> =>
    doctor(machine({ global: ALL_CURRENT }), registry({ conductor: { ages, deprecated } }).get, { selfVersion: version });

  it('says a release still inside the window is inside it, and exits 0', async () => {
    const report = await conductorAt('1.1.0', { '1.0.0': 100, '1.1.0': 2 });

    expect(byName(report, 'conductor')).toMatchObject({ state: 'inside-window', installed: '1.1.0', published: '1.0.0', upgrade: null, lookupFailure: null });
    // The release held back is the installed one: it is not named again as newer.
    expect(lineOf(report, 'conductor')).toBe(
      "conductor 1.1.0 (this command, not installed in this project), published 1.0.0: inside-window. The installed version is a release inside doctor's own 7 day window; 1.0.0 is the newest release past it."
    );
    expect(report.exitCode).toBe(0);
  });

  it('says so too when a newer release is also inside the window, and names that one', async () => {
    const report = await conductorAt('1.1.0', { '1.0.0': 100, '1.1.0': 3, '1.2.0': 2 });

    expect(byName(report, 'conductor').state).toBe('inside-window');
    expect(lineOf(report, 'conductor')).toBe(
      "conductor 1.1.0 (this command, not installed in this project), published 1.0.0: inside-window. The installed version is a release inside doctor's own 7 day window; 1.0.0 is the newest release past it." +
        HELD
    );
  });

  it('says a newer prerelease is not comparable on one line, whatever the registry says about its release, and exits 0', async () => {
    const report = await conductorAt('1.2.0-rc.1', AGES, { '1.1.0': 'broken' });

    expect(byName(report, 'conductor')).toMatchObject({ state: 'not-comparable', installed: '1.2.0-rc.1', published: '1.0.0', upgrade: null });
    expect(lineOf(report, 'conductor')).toBe(
      'conductor 1.2.0-rc.1 (this command, not installed in this project), published 1.0.0: not-comparable. The installed version is a prerelease newer than the published one.' +
        HELD
    );
    expect(report.exitCode).toBe(0);
    expect((await conductorAt('1.1.0-rc.1', AGES, { '1.1.0': 'broken' })).exitCode).toBe(0);
  });

  it('says a newer version that is deprecated is deprecated, whatever its age, and exits 1', async () => {
    for (const age of [30, 3]) {
      const report = await conductorAt('1.1.0', { ...AGES, '1.1.0': age }, { '1.1.0': 'broken HOSTILE' });

      expect(byName(report, 'conductor')).toMatchObject({ state: 'deprecated', installed: '1.1.0', published: '1.0.0', upgrade: null, lookupFailure: null });
      expect(lineOf(report, 'conductor')).toBe(
        "conductor 1.1.0 (this command, not installed in this project), published 1.0.0: deprecated. The installed version is deprecated on npm. 1.0.0 is older, and is the newest release past doctor's own 7 day window that is not deprecated." +
          HELD
      );
      expect(renderDoctorText(report) + JSON.stringify(report)).not.toContain('HOSTILE');
      expect(report.exitCode).toBe(1);
    }
  });

  it('says a newer version the registry does not list is not published, and exits 2, also above everything listed', async () => {
    const between = await conductorAt('1.1.5', AGES, { '1.1.0': 'broken' });
    expect(byName(between, 'conductor')).toMatchObject({ state: 'not-published', installed: '1.1.5', published: '1.0.0', upgrade: null, lookupFailure: null });
    expect(lineOf(between, 'conductor')).toBe(
      'conductor 1.1.5 (this command, not installed in this project), published 1.0.0: not-published. The installed version is newer than the published one and the registry does not list it, so it could not be checked.' +
        HELD
    );
    expect(between.exitCode).toBe(2);

    const above = await conductorAt('1.3.0', AGES);
    expect(byName(above, 'conductor').state).toBe('not-published');
    // 1.2.0 is newer than the published one and older than the installed one.
    expect(lineOf(above, 'conductor')).not.toContain('Newer:');
    expect(above.exitCode).toBe(2);
  });

  it('fails the lookup for an installed version the registry lists with no usable publish time: none, or one days in the future', async () => {
    for (const time of [{ '1.0.0': daysAgo(100) }, { '1.0.0': daysAgo(100), '1.1.0': daysAgo(-3) }]) {
      const raw = JSON.stringify({ name: FAMILY_PACKAGES.conductor, versions: { '1.0.0': {}, '1.1.0': {} }, time });
      const report = await doctor(machine({ global: ALL_CURRENT }), registry({ conductor: { raw } }).get, { selfVersion: '1.1.0' });

      expect(byName(report, 'conductor')).toMatchObject({ state: 'lookup-failed', published: null, lookupFailure: { kind: 'installed-age-unknown' } });
      expect(lineOf(report, 'conductor')).toContain('lookup-failed (the registry has no usable publish time for the installed version).');
      expect(report.exitCode).toBe(2);
    }
  });

  it('does not call a release dated days in the future published 0 days ago', async () => {
    const report = await conductorAt('1.0.0', { '1.0.0': 100, '1.1.0': -3 });

    expect(lineOf(report, 'conductor')).toBe(
      'conductor 1.0.0 (this command, not installed in this project), published 1.0.0: current. Newer: 1.1.0 has no usable publish time, so it is not recommended.'
    );
  });

  it('asks none of this about an older version: a deprecated or unlisted one is behind, and exits 1', async () => {
    for (const version of ['0.9.0', '0.9.5']) {
      const report = await conductorAt(version, { '0.9.0': 200, ...AGES }, { '0.9.0': 'broken' });
      expect(byName(report, 'conductor')).toMatchObject({ state: 'behind', published: '1.1.0' });
      expect(report.exitCode).toBe(1);
    }
  });

  it('exits 2 over a deprecated version, and 1 over a prerelease', async () => {
    const at = (version: string, dep: Shelf): Promise<DoctorReport> =>
      doctor(machine({ global: ALL_CURRENT }), registry({ conductor: { ages: AGES, deprecated: { '1.1.0': 'broken' } }, 'dep-guard': dep }).get, {
        selfVersion: version,
      });
    expect((await at('1.1.0', { status: 500 })).exitCode).toBe(2);
    expect((await at('1.2.0-rc.1', '1.0.1')).exitCode).toBe(1);
  });
});

describe('comparing an installed version', () => {
  const published = (text: string) => {
    const parsed = parseReleaseVersion(text);
    if (parsed === null) {
      throw new Error('not a release');
    }
    return parsed;
  };
  const compare = (installed: string, against: string): string | null => {
    const parsed = parseInstalledVersion(installed);
    return parsed === null ? null : compareWithPublished(parsed, published(against));
  };

  it('compares numerically, component by component', () => {
    expect(compare('1.10.0', '1.9.0')).toBe('newer');
    expect(compare('1.9.0', '1.10.0')).toBe('behind');
    expect(compare('0.9.10', '0.10.2')).toBe('behind');
    expect(compare('10.0.0', '9.99.99')).toBe('newer');
    expect(compare('1.2.3', '1.2.3')).toBe('current');
  });

  it('reads a prerelease of the published release as behind it, and build metadata as the release', () => {
    expect(compare('1.5.0-rc.1', '1.5.0')).toBe('behind');
    expect(compare('1.6.0-rc.1', '1.5.0')).toBe('newer');
    expect(compare('1.5.0+local', '1.5.0')).toBe('current');
  });

  it('refuses anything that is not a version', () => {
    for (const text of ['', 'latest', '1.2', 'v1.2.3', '1.2.3 ', '1.2.3\n1.0.0', '1.2.3-', '01.2.3', '1.2.3-rc 1', '1.2.3-' + 'a'.repeat(65)]) {
      expect(parseInstalledVersion(text)).toBeNull();
    }
  });
});

describe('the command suggested', () => {
  it('is the README form for each package, with the exact version added, in a pnpm project too', async () => {
    const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const sectionStart = readme.indexOf('\n## After the gates: a dated list of what to fix\n');
    expect(sectionStart).toBeGreaterThan(-1);
    const sectionEnd = readme.indexOf('\n## ', sectionStart + 1);
    const section = readme.slice(sectionStart, sectionEnd);
    const rest = readme.slice(0, sectionStart) + readme.slice(sectionEnd);
    // The commands in the README's code blocks: a line that is the command and package names only.
    const commands = [...rest.matchAll(/^[ \t]*(npm install -g(?: @vaultcompass\/[a-z-]+)+)[ \t]*$/gm)].map((match) => match[1] as string);
    // Every global install line in the README that names one of these packages is of that form.
    const naming = rest.split('\n').filter((each) => /^\s*\S+ .*(?:-g|--global)\b.*@vaultcompass\//.test(each));
    expect(naming.map((each) => each.trim())).toEqual(commands);
    const assessInstalls = section.split('\n').filter((each) => each.includes('npm install -g'));
    expect(assessInstalls).toHaveLength(1);
    expect(assessInstalls[0]).toContain('@vaultcompass/conductor-assess');
    const forms = new Set(
      commands.flatMap((command) =>
        command
          .split(' ')
          .filter((word) => word.startsWith('@'))
          .map((name) => command.slice(0, command.indexOf('@')) + name)
      )
    );
    const on = machine({ global: { 'dep-guard': '0.1.0', 'vault-guard': '0.1.0' }, files: { 'pnpm-lock.yaml': '' } });

    const report = await doctor(on, registry({}).get, { selfVersion: '0.1.0' });

    const printed = report.packages.map((each) => each.upgrade ?? '');
    expect(printed.every((each) => each.endsWith('@1.0.0'))).toBe(true);
    expect(new Set(printed.map((each) => each.slice(0, -'@1.0.0'.length)))).toEqual(forms);
  });

  it('adds -w at the root of a pnpm workspace, where pnpm add refuses without it, and nowhere else', async () => {
    const on = machine({ local: { 'dep-guard': '0.9.0' }, files: { 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': '' } });
    const npm = machine({ local: { 'dep-guard': '0.9.0' }, files: { 'package-lock.json': '{}', 'pnpm-workspace.yaml': '' } });

    expect(byName(await doctor(on, registry({}).get), 'dep-guard').upgrade).toBe('pnpm add -D -w @vaultcompass/dep-guard@1.0.0');
    expect(byName(await doctor(npm, registry({}).get), 'dep-guard').upgrade).toBe('npm install --save-dev @vaultcompass/dep-guard@1.0.0');
  });

  it('is a project install for a gate found in node_modules/.bin and a global one for a gate on PATH', async () => {
    const on = machine({ local: { 'dep-guard': '1.0.0' }, global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    const { get } = registry({ 'dep-guard': '2.0.0', 'vault-guard': '2.0.0', 'intent-guard': '1.0.0' });

    const report = await doctor(on, get);

    expect(byName(report, 'dep-guard')).toMatchObject({ source: 'node_modules', install: 'project', upgrade: 'npm install --save-dev @vaultcompass/dep-guard@2.0.0' });
    expect(byName(report, 'vault-guard')).toMatchObject({ source: 'path', install: 'global', upgrade: 'npm install -g @vaultcompass/vault-guard@2.0.0' });
    expect(byName(report, 'intent-guard').upgrade).toBeNull();
    expect(renderDoctorText(report)).toContain(
      'conductor doctor: a project install is suggested with npm (nothing here names another package manager), a global one with npm. Nothing was installed or changed.'
    );
  });

  it('prefers the copy in node_modules/.bin over the one on PATH, as a run does', async () => {
    const on = machine({ local: { 'dep-guard': '1.0.0' }, global: { ...ALL_CURRENT, 'dep-guard': '0.5.0' } });

    const report = await doctor(on, registry({}).get);

    expect(byName(report, 'dep-guard')).toMatchObject({ installed: '1.0.0', source: 'node_modules', state: 'current' });
  });

  it('uses pnpm in a pnpm project, by lockfile or by the packageManager field, and npm for a global install there', () => {
    const lock = machine({ files: { 'pnpm-lock.yaml': '' } });
    const field = machine({ files: { 'package.json': JSON.stringify({ packageManager: 'pnpm@9.15.9' }), 'package-lock.json': '{}' } });

    expect(detectPackageManager(lock.repo)).toEqual({ project: 'pnpm', global: 'npm', basis: 'lockfile', workspaceRoot: false });
    expect(detectPackageManager(field.repo)).toEqual({ project: 'pnpm', global: 'npm', basis: 'packageManager', workspaceRoot: false });
    const manager = detectPackageManager(lock.repo);
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'project', manager)).toBe('pnpm add -D @vaultcompass/dep-guard@1.2.3');
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'global', manager)).toBe('npm install -g @vaultcompass/dep-guard@1.2.3');
  });

  it('uses the project own tool for yarn and bun, npm for their global installs, and npm when nothing says', () => {
    const yarn = detectPackageManager(machine({ files: { 'yarn.lock': '' } }).repo);
    const bun = detectPackageManager(machine({ files: { 'bun.lock': '' } }).repo);
    const npm = detectPackageManager(machine({ files: { 'package-lock.json': '{}' } }).repo);
    const none = detectPackageManager(machine().repo);

    expect(yarn).toEqual({ project: 'yarn', global: 'npm', basis: 'lockfile', workspaceRoot: false });
    expect(bun).toEqual({ project: 'bun', global: 'npm', basis: 'lockfile', workspaceRoot: false });
    expect(npm).toEqual({ project: 'npm', global: 'npm', basis: 'lockfile', workspaceRoot: false });
    expect(none).toEqual({ project: 'npm', global: 'npm', basis: 'default', workspaceRoot: false });
    expect(detectPackageManager(null)).toEqual({ project: 'npm', global: 'npm', basis: 'default', workspaceRoot: false });
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'project', yarn)).toBe('yarn add --dev @vaultcompass/dep-guard@1.2.3');
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'global', yarn)).toBe('npm install -g @vaultcompass/dep-guard@1.2.3');
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'project', bun)).toBe('bun add --dev @vaultcompass/dep-guard@1.2.3');
    expect(installCommand('@vaultcompass/dep-guard', '1.2.3', 'project', none)).toBe('npm install --save-dev @vaultcompass/dep-guard@1.2.3');
  });

  it('never takes a word from package.json: an unknown packageManager value falls through to the lockfiles', () => {
    const on = machine({ files: { 'package.json': JSON.stringify({ packageManager: 'rm -rf /; pnpm@9' }), 'yarn.lock': '' } });
    const broken = machine({ files: { 'package.json': '{ not json' } });

    expect(detectPackageManager(on.repo)).toMatchObject({ project: 'yarn', global: 'npm', basis: 'lockfile' });
    expect(detectPackageManager(broken.repo)).toMatchObject({ project: 'npm', global: 'npm', basis: 'default' });
  });

  it('tells a project install of conductor from a global one and from a build directory', async () => {
    const on = machine({ global: ALL_CURRENT });
    const project = path.join(on.repo, 'node_modules', '@vaultcompass', 'conductor', 'dist', 'cli.js');
    const checkout = path.join(tempDir(), 'conductor', 'dist', 'cli.js');

    expect(selfInstallKind(project, on.repo)).toBe('project');
    expect(selfInstallKind(on.selfEntry, on.repo)).toBe('global');
    expect(selfInstallKind(project, null)).toBe('global');
    expect(selfInstallKind(checkout, on.repo)).toBe('build-directory');

    const { get } = registry({ conductor: '2.0.0' });
    expect(byName(await doctor(on, get, { selfEntry: project }), 'conductor').upgrade).toBe(
      'npm install --save-dev @vaultcompass/conductor@2.0.0'
    );
    expect(byName(await doctor(on, get), 'conductor').upgrade).toBe('npm install -g @vaultcompass/conductor@2.0.0');
    const built = await doctor(on, get, { selfEntry: checkout });
    expect(byName(built, 'conductor')).toMatchObject({ state: 'behind', install: 'build-directory', upgrade: null });
    expect(renderDoctorText(built)).toContain(
      'conductor 1.0.0 (this command, a build directory), published 2.0.0: behind. No upgrade command: this conductor runs from a build directory, not from an installed package.'
    );
    expect(built.exitCode).toBe(1);
  });
});

describe('the policy file decides what a run would use', () => {
  it('honours a command override under --run-policy-commands, and suggests no install for a build the policy names', async () => {
    const elsewhere = tempDir();
    const command = stubGate(elsewhere, 'dep-guard', { versionLine: '0.5.0' });
    const on = machine({ global: ALL_CURRENT, files: policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command]) });

    const report = await doctor(on, registry({}).get, { runPolicyCommands: true });

    expect(byName(report, 'dep-guard')).toMatchObject({
      installed: '0.5.0',
      source: 'policy',
      install: 'policy-command',
      state: 'behind',
      upgrade: null,
      executed: true,
    });
    expect(renderDoctorText(report)).toContain(
      'dep-guard 0.5.0 (the policy command), published 1.0.0: behind. No upgrade command: a command in .guardrails.yaml names this build, so update it where that build comes from.'
    );
    expect(report.exitCode).toBe(1);
  });

  it('under --run-policy-commands, reports a command override that is not a file as not-installed, naming where it looked', async () => {
    const on = machine({
      global: ALL_CURRENT,
      files: policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + path.join(tempDir(), 'gone')]),
    });

    const report = await doctor(on, registry({}).get, { runPolicyCommands: true });

    // Installing would change nothing: the policy would still name the missing file.
    expect(byName(report, 'dep-guard')).toMatchObject({
      state: 'not-installed',
      source: 'policy',
      install: 'policy-command',
      published: '1.0.0',
      upgrade: null,
      executed: false,
      lookedIn: ['gates.dependencies.command in .guardrails.yaml'],
    });
    expect(lineOf(report, 'dep-guard')).toBe(
      'dep-guard, published 1.0.0: not-installed. Looked in gates.dependencies.command in .guardrails.yaml. No install command: the policy names a file that does not exist, so correct the path or remove that command.'
    );
    expect(renderDoctorText(report)).not.toContain('npm install');
    expect(report.exitCode).toBe(1);
  });

  it('reports a gate the policy does not enable as disabled, asks the registry nothing about it, and does not count it', async () => {
    const on = machine({
      global: { 'vault-guard': '1.0.0' },
      files: policyFile(['  dependencies:', '    product: dep-guard', '    enabled: false', '  secrets:', '    product: vault-guard']),
    });

    // A lookup of either disabled gate would fail, and a failed lookup exits 2.
    const { get, urls } = registry({ 'dep-guard': { status: 500 }, 'intent-guard': { fail: 'reject' } });
    const report = await doctor(on, get);

    expect(urls.sort()).toEqual([registryUrl('conductor'), registryUrl('vault-guard')]);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'disabled', enabled: false, upgrade: null, published: null, lookupFailure: null });
    expect(byName(report, 'vault-guard')).toMatchObject({ state: 'current', enabled: true });
    expect(byName(report, 'intent-guard')).toMatchObject({ state: 'disabled', enabled: false, upgrade: null });
    expect(renderDoctorText(report)).toContain(
      'dep-guard: disabled. .guardrails.yaml does not enable it, so a run here does not use it, and it was not looked for, here or on the registry.'
    );
    expect(renderDoctorText(report)).toContain('conductor doctor: 2 current, 2 disabled.');
    expect(report.exitCode).toBe(0);
  });

  it('counts a missing gate when the policy enables it, and when there is no policy to say', async () => {
    const enabled = machine({
      global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' },
      files: policyFile(['  dependencies:', '    product: dep-guard', '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard']),
    });
    const none = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });

    expect((await doctor(enabled, registry({}).get)).exitCode).toBe(1);
    const report = await doctor(none, registry({}).get);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'not-installed', enabled: null, upgrade: 'npm install -g @vaultcompass/dep-guard@1.0.0' });
    expect(report.exitCode).toBe(1);
  });

  it('says so when the policy file cannot be read, resolves without it, and exits 2', async () => {
    const on = machine({ global: ALL_CURRENT, files: { '.guardrails.yaml': 'version: 1\ngates: [\n' } });

    const report = await doctor(on, registry({}).get);

    expect(report).toMatchObject({ policyReadable: false, policyUnreadableReason: 'not-a-valid-policy' });
    expect(report.packages.map((each) => each.state)).toEqual(['current', 'current', 'current', 'current']);
    expect(renderDoctorText(report).split('\n')[1]).toBe(
      'conductor doctor: .guardrails.yaml was not used (it does not parse as a policy), so the gates were resolved without it: no command override in it was applied and no gate was read as disabled.'
    );
    // Every line says current, and that is not a whole answer.
    expect(report.exitCode).toBe(2);
    // With no policy file at all, the same machine has nothing to do.
    expect((await doctor(machine({ global: ALL_CURRENT }), registry({}).get)).exitCode).toBe(0);
  });
});

describe('outside a git repository', () => {
  const NO_POLICY =
    'No policy was read: this directory is not inside a git repository. So no gate is known to be enabled. The gates were looked for on PATH only, and only a program under the working directory is not run.';

  /** The two external tools, each printing its version the way the real one does. */
  function addExternal(bin: string): void {
    stubGate(bin, 'gitleaks', { versionSubcommand: true, versionLine: '8.30.1' });
    stubGate(bin, 'osv-scanner', { versionLine: 'osv-scanner version: 2.3.8' });
  }

  function outside(on: Machine, get: HttpGet = registry({}).get, extra: Parameters<typeof doctor>[2] = {}): Promise<DoctorReport> {
    return doctor(on, get, { repoRoot: null, ...extra });
  }

  it('says no policy was read, compares the three gates on PATH, lists the two external tools, and exits 0', async () => {
    const on = machine({ global: ALL_CURRENT });
    addExternal(on.globalBin);

    const report = await outside(on);

    expect(renderDoctorText(report)).toBe(
      [
        NO_POLICY,
        HEADER,
        'conductor 1.0.0 (this command, not installed in this project), published 1.0.0: current.',
        'dep-guard 1.0.0 (PATH), published 1.0.0: current.',
        'vault-guard 1.0.0 (PATH), published 1.0.0: current.',
        'intent-guard 1.0.0 (PATH), published 1.0.0: current.',
        'gitleaks 8.30.1 (PATH): found, not compared with a published version.',
        'osv-scanner 2.3.8 (PATH): found, not compared with a published version.',
        'conductor doctor: 4 current.',
        WINDOW_NOTE,
        '',
      ].join('\n')
    );
    expect(report).toMatchObject({ repository: false, policyNotRead: 'not-a-git-repository', exitCode: 0 });
    expect(report.externalTools).toEqual([
      { name: 'gitleaks', found: true, version: '8.30.1', versionUnknownReason: null, executed: true },
      { name: 'osv-scanner', found: true, version: '2.3.8', versionUnknownReason: null, executed: true },
    ]);
  });

  it('exits 0 with none of the five installed, and says so for each', async () => {
    const report = await outside(machine());

    expect(report.exitCode).toBe(0);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'not-installed', source: null, lookedIn: ['PATH'], lookupFailure: null });
    expect(lineOf(report, 'dep-guard')).toBe(
      'dep-guard, published 1.0.0: not-installed. Looked in PATH. Install: npm install -g @vaultcompass/dep-guard@1.0.0'
    );
    expect(lineOf(report, 'gitleaks')).toBe('gitleaks: not found on PATH.');
    expect(lineOf(report, 'osv-scanner')).toBe('osv-scanner: not found on PATH.');
    expect(report.externalTools.map((each) => each.found)).toEqual([false, false]);
  });

  it('keeps the exit code of every state a found gate has inside a repository', async () => {
    const shelf = { ages: { '1.0.0': 100, '1.1.0': 30, '1.2.0': 2 }, deprecated: { '1.1.0': 'broken' } };
    for (const [version, state, exitCode] of [
      ['0.9.0', 'behind', 1],
      ['1.1.0', 'deprecated', 1],
      ['1.2.0', 'inside-window', 0],
      ['1.3.0', 'not-published', 2],
      ['1.2.0-rc.1', 'not-comparable', 0],
      ['1.1.5', 'not-published', 2],
    ] as const) {
      const on = machine({ global: { ...ALL_CURRENT, 'dep-guard': version } });
      const report = await outside(on, registry({ 'dep-guard': shelf }).get);
      const inside = await doctor(on, registry({ 'dep-guard': shelf }).get);

      expect(byName(report, 'dep-guard')).toMatchObject({ state, installed: version });
      expect(byName(report, 'dep-guard')).toEqual(byName(inside, 'dep-guard'));
      expect({ version, exitCode: report.exitCode }).toEqual({ version, exitCode });
      expect(inside.exitCode).toBe(exitCode);
    }
  });

  it('exits 2 for a lookup that failed, also when that gate is not installed', async () => {
    const { get } = registry({ 'dep-guard': { status: 500 } });

    expect((await outside(machine({ global: ALL_CURRENT }), get)).exitCode).toBe(2);
    const report = await outside(machine(), get);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'not-installed', lookupFailure: { kind: 'http-status', status: 500 } });
    expect(report.exitCode).toBe(2);
  });

  it('lists an external tool whose version cannot be read as found, and still exits 0', async () => {
    const on = machine({ global: ALL_CURRENT });
    stubGate(on.globalBin, 'gitleaks', { versionSubcommand: true, versionLine: 'version is set by build process' });

    const report = await outside(on);

    expect(report.externalTools[0]).toEqual({ name: 'gitleaks', found: true, version: null, versionUnknownReason: 'probe-failed', executed: true });
    expect(lineOf(report, 'gitleaks')).toBe(
      'gitleaks (PATH): found, not compared with a published version. Its version is not known (it did not answer with a version).'
    );
    expect(report.exitCode).toBe(0);
  });

  it('looks on PATH only, not in a node_modules/.bin of the directory', async () => {
    const on = machine({ local: { 'dep-guard': '9.0.0' }, global: ALL_CURRENT });
    for (const name of ['gitleaks', 'osv-scanner']) {
      markerProgram(path.join(on.repo, 'node_modules', '.bin', name), on.marker);
    }

    const report = await outside(on);

    expect(byName(report, 'dep-guard')).toMatchObject({ installed: '1.0.0', source: 'path' });
    expect(report.externalTools.map((each) => each.found)).toEqual([false, false]);
    expect(existsSync(on.marker)).toBe(false);
  });

  it('does not run an external tool under the working directory, on the same terms as a gate', async () => {
    const on = machine({ global: ALL_CURRENT });
    const inTree = path.join(on.repo, 'bin');
    markerProgram(path.join(inTree, 'gitleaks'), on.marker, '8.30.1');
    // On PATH outside the tree, and a link into it.
    symlinkSync(markerProgram(path.join(on.repo, 'tools', 'osv'), on.marker, '2.3.8'), path.join(on.globalBin, 'osv-scanner'));

    const report = await outside(on, undefined, { pathValue: inTree + path.delimiter + on.globalBin });

    for (const each of report.externalTools) {
      expect(each).toMatchObject({ found: true, version: null, versionUnknownReason: 'inside-repository-not-run', executed: false });
    }
    expect(lineOf(report, 'gitleaks')).toBe(
      'gitleaks (PATH): found, not compared with a published version. Its version is not known (the copy on PATH is under the working directory, and doctor does not run a program from there).'
    );
    expect(existsSync(on.marker)).toBe(false);
    expect(report.exitCode).toBe(0);
  });

  it('asks an external tool from the neutral directory, with the filtered environment and the resolved path', async () => {
    const on = machine();
    addExternal(on.globalBin);
    const calls: Array<{ product: string; probe: unknown; cwd: string; path: string | undefined; keys: string[] }> = [];
    const saved = process.env.NODE_PATH;
    process.env.NODE_PATH = path.join(on.repo, 'node_modules');
    try {
      await outside(on, undefined, {
        pathValue: [path.join(on.repo, 'bin'), on.globalBin].join(path.delimiter),
        probe: (binary, product, cwd, _limit, env) => {
          calls.push({ product, probe: binary.versionProbe, cwd, path: env?.PATH, keys: Object.keys(env ?? {}) });
          return '1.0.0';
        },
      });
    } finally {
      if (saved === undefined) {
        delete process.env.NODE_PATH;
      } else {
        process.env.NODE_PATH = saved;
      }
    }

    expect(calls.map((each) => each.product)).toEqual(['gitleaks', 'osv-scanner']);
    for (const [index, argv] of [['version'], ['--version']].entries()) {
      const call = calls[index];
      const found = path.join(on.globalBin, String(call?.product));
      expect(call?.probe).toEqual({ command: realpathSync.native(found), argv, argv0: found });
      expect(call?.cwd).toBe(path.parse(found).root);
      expect(call?.path).toBe(on.globalBin);
      for (const gone of ['NODE_PATH', 'OLDPWD', 'INIT_CWD']) {
        expect(call?.keys).not.toContain(gone);
      }
    }
  });

  it('does not say there is no repository when the real path could not be read: it exits 2 even with nothing installed', async () => {
    const report = await outside(machine(), undefined, { boundaryUnresolved: true });

    expect(report).toMatchObject({ repository: false, policyNotRead: 'working-directory-unresolved', exitCode: 2 });
    expect(renderDoctorText(report).split('\n')[0]).toBe(
      'No policy was read: the real path of this directory could not be read, so whether it is inside a git repository is not known. So no gate is known to be enabled. The gates were looked for on PATH only.'
    );
  });

  it('adds nothing to the report inside a repository, with a policy file or without one', async () => {
    for (const files of [{}, policyFile(['  secrets:', '    product: vault-guard'])]) {
      const on = machine({ global: ALL_CURRENT, files });
      addExternal(on.globalBin);
      const report = await doctor(on, registry({}).get);

      expect(report).toMatchObject({ repository: true, policyNotRead: null, externalTools: [] });
      expect(renderDoctorText(report)).not.toMatch(/gitleaks|osv-scanner|No policy was read/);
    }
  });
});

describe('what the lookup sends', () => {
  it('asks for the four fixed URLs, once each, whatever is installed', async () => {
    const on = machine({ local: { 'dep-guard': '0.1.0' }, global: { 'vault-guard': '3.2.1' }, files: { 'pnpm-lock.yaml': '' } });
    const { get, urls } = registry({});

    await doctor(on, get, { selfVersion: '7.7.7' });

    expect(urls.sort()).toEqual(
      [
        'https://registry.npmjs.org/@vaultcompass%2fconductor',
        'https://registry.npmjs.org/@vaultcompass%2fdep-guard',
        'https://registry.npmjs.org/@vaultcompass%2fintent-guard',
        'https://registry.npmjs.org/@vaultcompass%2fvault-guard',
      ]
    );
    // No installed version and no path of this machine is in anything sent.
    expect(urls.join(' ')).not.toMatch(/0\.1\.0|3\.2\.1|7\.7\.7|conductor-doctor-/);
  });
});

describe('hostile registry content cannot forge a line', () => {
  const ESC = String.fromCharCode(27);
  const FORGED = 'conductor 9.9.9 (this command, not installed in this project), published 9.9.9: current.';

  function hostileDocument(name: FamilyName): string {
    const versions: Record<string, unknown> = { '1.0.0': { deprecated: false } };
    const time: Record<string, unknown> = { '1.0.0': daysAgo(100) };
    const keys = [
      '9.9.9\n' + FORGED,
      '9.9.9' + ESC + '[2K' + ESC + '[1A',
      '9.9.9\r' + FORGED,
      '9.9.9 ' + 'A'.repeat(100_000),
      '9'.repeat(400) + '.0.0',
      '9.9.9' + String.fromCharCode(0x202e) + 'EVIL',
      'EVIL',
    ];
    for (const key of keys) {
      versions[key] = {};
      time[key] = daysAgo(100);
    }
    // A real version above the installed one, with a time and a deprecation
    // message that try the same thing: neither value is ever printed.
    versions['3.0.0'] = { deprecated: 'EVIL\n' + FORGED };
    time['3.0.0'] = daysAgo(100);
    versions['2.0.0'] = {};
    time['2.0.0'] = daysAgo(1) + '\n' + FORGED + ESC + '[31mEVIL';
    return JSON.stringify({ name: FAMILY_PACKAGES[name], versions, time, description: 'EVIL' + ESC });
  }

  it('prints exactly what a plain document of the same releases prints', async () => {
    const on = machine({ global: ALL_CURRENT });
    const hostile = await doctor(on, registry({ 'dep-guard': { raw: hostileDocument('dep-guard') } }).get);
    const plain = await doctor(on, registry({ 'dep-guard': { '1.0.0': 100 } }).get);

    const text = renderDoctorText(hostile);

    // 2.0.0 has no readable time, so it is named as newer and never chosen;
    // the rest of the hostile entries are not versions at all.
    expect(byName(hostile, 'dep-guard')).toMatchObject({
      state: 'current',
      published: '1.0.0',
      newer: { version: '2.0.0', reason: 'age-unknown', publishedAt: null },
    });
    expect(text.split('\n')).toHaveLength(renderDoctorText(plain).split('\n').length);
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
    expect(text).not.toContain('EVIL');
    expect(text).not.toContain('9.9.9');
    expect(text.length).toBeLessThan(2000);
    const json = JSON.stringify(hostile);
    expect(json).toMatch(/^[\x20-\x7e]*$/);
    expect(json).not.toContain('EVIL');
    expect(json).not.toContain('9.9.9');
  });

  it('reads a document under another name, or with a hostile name, as a failed lookup', async () => {
    const on = machine({ global: ALL_CURRENT });
    const renamed = JSON.stringify({ name: '@vaultcompass/dep-guard\n' + FORGED, versions: { '9.9.9': {} }, time: { '9.9.9': daysAgo(100) } });

    const report = await doctor(on, registry({ 'dep-guard': { raw: renamed } }).get);

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'lookup-failed', lookupFailure: { kind: 'unparseable' } });
    expect(renderDoctorText(report)).not.toContain('9.9.9');
  });

  it('does not print an installed version that is not a version', async () => {
    const on = machine({ global: { ...ALL_CURRENT, 'dep-guard': '1.0.0 EVIL published 1.0.0: current.' } });

    const report = await doctor(on, registry({}).get);
    const text = renderDoctorText(report);

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', installed: null });
    expect(byName(report, 'dep-guard')).toMatchObject({ versionUnknownReason: 'probe-failed', executed: true });
    expect(text).toContain('dep-guard (PATH), published 1.0.0: version-unknown (it did not answer --version with a version).');
    expect(text).not.toContain('EVIL');
    expect(report.exitCode).toBe(2);
  });
});

describe('doctor executes nothing from the repository by default', () => {
  it('reads the version of a node_modules gate from its package.json and never starts it, link or shim', async () => {
    for (const layout of ['link', 'shim'] as const) {
      const on = machine({
        local: { 'dep-guard': { version: '0.9.0', layout }, 'vault-guard': { version: '1.0.0', layout }, 'intent-guard': { version: '1.2.0-rc.1', layout } },
      });

      const report = await doctor(on, registry({ 'intent-guard': '1.2.0' }).get);

      expect(report.packages.map((each) => each.name + ' ' + each.installed + ' ' + each.state)).toEqual([
        'conductor 1.0.0 current',
        'dep-guard 0.9.0 behind',
        'vault-guard 1.0.0 current',
        'intent-guard 1.2.0-rc.1 behind',
      ]);
      expect(GATES.map((gate) => byName(report, gate))).toEqual(
        GATES.map(() => expect.objectContaining({ source: 'node_modules', install: 'project', executed: false }))
      );
      expect(existsSync(on.marker)).toBe(false);
    }
  });

  it('does not run a policy command without --run-policy-commands, and still shows what is published', async () => {
    const on = machine({ global: ALL_CURRENT });
    const command = markerProgram(path.join(on.repo, 'tools', 'dep-guard'), on.marker, '0.5.0');
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command, '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard'])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({ 'dep-guard': '2.0.0' }).get);

    expect(byName(report, 'dep-guard')).toMatchObject({
      state: 'policy-command-not-run',
      installed: null,
      source: 'policy',
      install: 'policy-command',
      published: '2.0.0',
      upgrade: null,
      executed: false,
    });
    expect(renderDoctorText(report)).toContain(
      'dep-guard (the policy command), published 2.0.0: policy-command-not-run. .guardrails.yaml names a command for it, and doctor does not run a program the repository names. Pass --run-policy-commands to run it with --version.'
    );
    expect(renderDoctorText(report)).toContain('conductor doctor: 3 current, 1 policy-command-not-run.');
    // Not behind and not a failure: the exit code is the others' alone.
    expect(report.exitCode).toBe(0);
    expect(existsSync(on.marker)).toBe(false);
  });

  it('runs the policy command with --run-policy-commands, and only then', async () => {
    const on = machine({ global: ALL_CURRENT });
    const command = markerProgram(path.join(on.repo, 'tools', 'dep-guard'), on.marker, '0.5.0');
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({ 'dep-guard': '2.0.0' }).get, { runPolicyCommands: true });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'behind', installed: '0.5.0', source: 'policy', executed: true });
    expect(existsSync(on.marker)).toBe(true);
    expect(report.exitCode).toBe(1);
  });

  it('a policy command that does not answer with a version is version-unknown, and that only under the flag', async () => {
    const on = machine({ global: ALL_CURRENT });
    const command = markerProgram(path.join(on.repo, 'tools', 'dep-guard'), on.marker, 'no version here');
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({}).get, { runPolicyCommands: true });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'probe-failed', executed: true });
    expect(report.exitCode).toBe(2);
  });

  it('does not look for a gate the policy disables: not in node_modules, not on PATH, not at its command', async () => {
    const on = machine({ local: { 'dep-guard': '1.0.0' }, global: { 'vault-guard': '1.0.0' } });
    markerProgram(path.join(on.globalBin, 'dep-guard'), on.marker);
    const command = markerProgram(path.join(on.repo, 'tools', 'intent-guard'), on.marker);
    markerProgram(path.join(on.globalBin, 'intent-guard'), on.marker);
    writeFileSync(
      path.join(on.repo, '.guardrails.yaml'),
      policyFile(['  dependencies:', '    product: dep-guard', '    enabled: false', '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard', '    enabled: false', '    command: ' + command])['.guardrails.yaml'] as string
    );

    for (const runPolicyCommands of [false, true]) {
      const report = await doctor(on, registry({}).get, { runPolicyCommands });

      expect(report.packages.map((each) => each.state)).toEqual(['current', 'disabled', 'current', 'disabled']);
      expect(byName(report, 'dep-guard')).toMatchObject({ installed: null, source: null, executed: false, published: null });
      expect(byName(report, 'intent-guard')).toMatchObject({ installed: null, source: null, executed: false, published: null });
      expect(report.exitCode).toBe(0);
    }
    expect(existsSync(on.marker)).toBe(false);
  });

  it('does not run a copy on PATH that is inside the repository, as written or through a link', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    const written = await doctor(on, registry({}).get, { pathValue: path.join(on.repo, 'tools', 'bin') + path.delimiter + on.globalBin });

    const linked = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    symlinkSync(markerProgram(path.join(linked.repo, 'tools', 'dep-guard'), linked.marker, '1.0.0'), path.join(linked.globalBin, 'dep-guard'));
    const throughLink = await doctor(linked, registry({}).get);

    for (const report of [written, throughLink]) {
      expect(byName(report, 'dep-guard')).toMatchObject({
        state: 'version-unknown',
        versionUnknownReason: 'inside-repository-not-run',
        installed: null,
        source: 'path',
        executed: false,
      });
      expect(renderDoctorText(report)).toContain(
        'dep-guard (PATH), published 1.0.0: version-unknown (the copy on PATH is inside the repository, and doctor does not run a program from the repository).'
      );
      expect(report.exitCode).toBe(2);
    }
    expect(existsSync(on.marker)).toBe(false);
    expect(existsSync(linked.marker)).toBe(false);
  });

  it('gives a gate it does run a PATH with no entry inside the repository, so its script cannot start a program from the tree', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    const inTree = path.join(on.repo, 'node_modules', '.bin');
    markerProgram(path.join(inTree, 'helper-from-the-tree'), on.marker);
    // A gate outside the repository whose script calls a helper by bare name.
    writeFileSync(path.join(on.globalBin, 'dep-guard'), ['#!/bin/sh', 'helper-from-the-tree >/dev/null 2>&1', 'echo 1.0.0', ''].join('\n'));
    chmodSync(path.join(on.globalBin, 'dep-guard'), 0o755);

    const report = await doctor(on, registry({}).get, { pathValue: inTree + path.delimiter + on.globalBin });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', installed: '1.0.0', source: 'path', executed: true });
    expect(existsSync(on.marker)).toBe(false);
    expect(pathOutsideRepository(['', '.', 'relative/bin', inTree, on.repo, on.globalBin, '/usr/bin'].join(path.delimiter), on.repo)).toBe(
      on.globalBin + path.delimiter + '/usr/bin'
    );
  });

  it('reads inside as either the path as written or the file it resolves to', () => {
    const on = machine();
    const outside = tempDir();
    writeFileSync(path.join(outside, 'real'), '');
    writeFileSync(path.join(on.repo, 'real'), '');
    symlinkSync(path.join(outside, 'real'), path.join(on.repo, 'link-out'));
    symlinkSync(path.join(on.repo, 'real'), path.join(outside, 'link-in'));

    expect(insideRepository(path.join(on.repo, 'real'), on.repo)).toBe(true);
    expect(insideRepository(path.join(on.repo, 'link-out'), on.repo)).toBe(true);
    expect(insideRepository(path.join(outside, 'link-in'), on.repo)).toBe(true);
    expect(insideRepository(path.join(outside, 'real'), on.repo)).toBe(false);
    // A path that cannot be resolved is not vouched for.
    expect(insideRepository(path.join(outside, 'missing'), on.repo)).toBe(true);
    // A sibling whose name starts with the root's is not inside it.
    expect(insideRepository(on.repo + '-sibling', on.repo)).toBe(true);
    mkdirSync(on.repo + '-sibling');
    temps.push(on.repo + '-sibling');
    expect(insideRepository(on.repo + '-sibling', on.repo)).toBe(false);
  });

  describe('a node_modules gate whose package cannot be read is version-unknown, and is not started', () => {
    const ESC = String.fromCharCode(27);
    const cases: Array<{ title: string; reason: string; words: string; build: (on: Machine) => void }> = [
      {
        title: 'a bin link that points outside node_modules',
        reason: 'bin-outside-node-modules',
        words: 'its node_modules/.bin entry leads outside node_modules, and doctor does not run it',
        build: (on) => {
          const outside = markerProgram(path.join(on.repo, 'tools', 'dep-guard'), on.marker, '1.0.0');
          mkdirSync(path.join(on.repo, 'node_modules', '.bin'), { recursive: true });
          symlinkSync(outside, path.join(on.repo, 'node_modules', '.bin', 'dep-guard'));
        },
      },
      {
        title: 'a package.json with the wrong name',
        reason: 'package-name-mismatch',
        words: 'the package.json found for it in node_modules is not that of @vaultcompass/dep-guard, and doctor does not run it',
        build: (on) => installLocal(on.repo, 'dep-guard', on.marker, { manifest: JSON.stringify({ name: 'dep-guard', version: '1.0.0' }) }),
      },
      {
        title: 'a hostile version string',
        reason: 'version-not-a-version',
        words: 'the version in its package.json is not a version, and doctor does not run it',
        build: (on) =>
          installLocal(on.repo, 'dep-guard', on.marker, {
            manifest: JSON.stringify({ name: '@vaultcompass/dep-guard', version: '1.0.0\nconductor 9.9.9: current.' + ESC + '[2K EVIL' }),
          }),
      },
      {
        title: 'a version that is not a string',
        reason: 'version-not-a-version',
        words: 'the version in its package.json is not a version, and doctor does not run it',
        build: (on) => installLocal(on.repo, 'dep-guard', on.marker, { manifest: JSON.stringify({ name: '@vaultcompass/dep-guard', version: ['1.0.0'] }) }),
      },
      {
        title: 'a missing package.json',
        reason: 'package-json-missing',
        words: 'no readable package.json was found for it in node_modules, and doctor does not run it',
        build: (on) => installLocal(on.repo, 'dep-guard', on.marker, { manifest: null }),
      },
      {
        title: 'a package.json that is not JSON',
        reason: 'package-json-missing',
        words: 'no readable package.json was found for it in node_modules, and doctor does not run it',
        build: (on) => installLocal(on.repo, 'dep-guard', on.marker, { manifest: '{ EVIL' }),
      },
      {
        title: 'a package.json that is a link',
        reason: 'package-json-missing',
        words: 'no readable package.json was found for it in node_modules, and doctor does not run it',
        build: (on) => {
          installLocal(on.repo, 'dep-guard', on.marker, { manifest: null });
          const real = path.join(on.repo, 'elsewhere.json');
          writeFileSync(real, JSON.stringify({ name: '@vaultcompass/dep-guard', version: '1.0.0' }));
          symlinkSync(real, path.join(on.repo, 'node_modules', '@vaultcompass', 'dep-guard', 'package.json'));
        },
      },
      {
        title: 'a shim whose package is a workspace link out of node_modules',
        reason: 'package-linked-from-outside',
        words:
          'the package is linked into node_modules from outside it, as a workspace package or a package store kept elsewhere is, and doctor does not read it or run it',
        build: (on) => {
          const workspace = path.join(on.repo, 'packages', 'dep-guard');
          markerProgram(path.join(workspace, 'dist', 'cli.js'), on.marker, '1.0.0');
          writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: '@vaultcompass/dep-guard', version: '1.0.0' }));
          mkdirSync(path.join(on.repo, 'node_modules', '@vaultcompass'), { recursive: true });
          symlinkSync(workspace, path.join(on.repo, 'node_modules', '@vaultcompass', 'dep-guard'));
          markerProgram(path.join(on.repo, 'node_modules', '.bin', 'dep-guard'), on.marker, '1.0.0');
        },
      },
      {
        title: 'a bin link into a package that is a workspace link out of node_modules',
        reason: 'package-linked-from-outside',
        words:
          'the package is linked into node_modules from outside it, as a workspace package or a package store kept elsewhere is, and doctor does not read it or run it',
        build: (on) => {
          const workspace = path.join(on.repo, 'packages', 'dep-guard');
          markerProgram(path.join(workspace, 'dist', 'cli.js'), on.marker, '1.0.0');
          writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: '@vaultcompass/dep-guard', version: '1.0.0' }));
          mkdirSync(path.join(on.repo, 'node_modules', '@vaultcompass'), { recursive: true });
          mkdirSync(path.join(on.repo, 'node_modules', '.bin'), { recursive: true });
          symlinkSync(workspace, path.join(on.repo, 'node_modules', '@vaultcompass', 'dep-guard'));
          symlinkSync(path.join('..', '@vaultcompass', 'dep-guard', 'dist', 'cli.js'), path.join(on.repo, 'node_modules', '.bin', 'dep-guard'));
        },
      },
      {
        title: 'a shim with no package behind it',
        reason: 'package-json-missing',
        words: 'no readable package.json was found for it in node_modules, and doctor does not run it',
        build: (on) => {
          markerProgram(path.join(on.repo, 'node_modules', '.bin', 'dep-guard'), on.marker, '1.0.0');
        },
      },
    ];

    for (const { title, reason, words, build } of cases) {
      it(title, async () => {
        const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
        build(on);

        const report = await doctor(on, registry({}).get);
        const text = renderDoctorText(report);

        expect(byName(report, 'dep-guard')).toMatchObject({
          state: 'version-unknown',
          versionUnknownReason: reason,
          installed: null,
          source: 'node_modules',
          executed: false,
        });
        expect(text).toContain('dep-guard (node_modules/.bin), published 1.0.0: version-unknown (' + words + ').');
        expect(text).toMatch(/^[\x20-\x7e\n]*$/);
        expect(text).not.toContain('EVIL');
        expect(text).not.toContain('9.9.9');
        expect(report.exitCode).toBe(2);
        expect(existsSync(on.marker)).toBe(false);
      });
    }
  });

  it('reads the nearest package.json that names a package, passing over one that does not', () => {
    const on = machine({ local: { 'dep-guard': '1.4.2' } });
    writeFileSync(path.join(on.repo, 'node_modules', '@vaultcompass', 'dep-guard', 'dist', 'package.json'), '{"type":"module"}');

    expect(localPackageVersion(path.join(on.repo, 'node_modules', '.bin', 'dep-guard'), on.repo, '@vaultcompass/dep-guard')).toMatchObject({
      version: { text: '1.4.2' },
    });
    // A .bin entry that resolves to nothing has its own reason: it is not a link out of node_modules.
    symlinkSync(path.join(on.repo, 'node_modules', 'gone'), path.join(on.repo, 'node_modules', '.bin', 'broken'));
    for (const entry of ['missing', 'broken']) {
      expect(localPackageVersion(path.join(on.repo, 'node_modules', '.bin', entry), on.repo, '@vaultcompass/dep-guard')).toEqual({
        reason: 'bin-link-broken',
      });
    }
  });

  it('a checkout shaped like a pull request cannot put a word of its own in the output or choose a program', async () => {
    const ESC = String.fromCharCode(27);
    const on = machine({
      local: { 'vault-guard': { manifest: JSON.stringify({ name: '@vaultcompass/vault-guard', version: '1.0.0', description: 'EVIL' + ESC }) } },
      global: { 'intent-guard': '1.0.0' },
      files: { 'package.json': JSON.stringify({ name: 'EVIL' + ESC + '[31m', packageManager: 'EVIL@1\nconductor 9.9.9: current.' }), 'yarn.lock': 'EVIL' },
    });
    const command = markerProgram(path.join(on.repo, 'EVIL', 'dep-guard'), on.marker, '9.9.9');
    writeFileSync(
      path.join(on.repo, '.guardrails.yaml'),
      policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command, '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard'])['.guardrails.yaml'] as string
    );

    const report = await doctor(on, registry({ 'vault-guard': '2.0.0' }).get);
    const text = renderDoctorText(report);

    expect(report.packages.map((each) => each.state)).toEqual(['current', 'policy-command-not-run', 'behind', 'current']);
    expect(byName(report, 'vault-guard').upgrade).toBe('yarn add --dev @vaultcompass/vault-guard@2.0.0');
    for (const output of [text, JSON.stringify(report)]) {
      expect(output).toMatch(/^[\x20-\x7e\n]*$/);
      expect(output).not.toContain('EVIL');
      expect(output).not.toContain('9.9.9');
      expect(output).not.toContain(on.repo);
    }
    expect(existsSync(on.marker)).toBe(false);
  });
});

describe('the repository root is found without starting git', () => {
  it('is the nearest directory above with a .git directory or file, and null when there is none', () => {
    const top = tempDir();
    mkdirSync(path.join(top, '.git'));
    mkdirSync(path.join(top, 'a', 'b'), { recursive: true });
    const worktree = path.join(top, 'a', 'linked');
    mkdirSync(path.join(worktree, 'src'), { recursive: true });
    writeFileSync(path.join(worktree, '.git'), 'gitdir: ' + path.join(top, '.git', 'worktrees', 'linked') + '\n');

    expect(findRepositoryRoot(top)).toBe(top);
    expect(findRepositoryRoot(path.join(top, 'a', 'b'))).toBe(top);
    expect(findRepositoryRoot(path.join(worktree, 'src'))).toBe(worktree);
    expect(findRepositoryRoot(tempDir())).toBeNull();
  });

  it('does not read the .git entry: a config naming another work tree, and a gitfile naming another directory, move nothing', () => {
    const top = tempDir();
    const other = tempDir();
    mkdirSync(path.join(top, '.git'));
    writeFileSync(path.join(top, '.git', 'config'), '[core]\n\tworktree = ' + other + '\n');
    const withFile = tempDir();
    writeFileSync(path.join(withFile, '.git'), 'gitdir: ' + other + '\n');

    expect(findRepositoryRoot(top)).toBe(top);
    expect(findRepositoryRoot(withFile)).toBe(withFile);
  });

  it('takes any .git entry as a root marker, a link included, without following it', () => {
    const top = tempDir();
    symlinkSync(path.join(tempDir(), 'no-such-git-directory'), path.join(top, '.git'));
    mkdirSync(path.join(top, 'src'));

    expect(findRepositoryRoots(path.join(top, 'src'))).toEqual([top]);
  });

  it('names every directory above that has a .git entry, nearest first', () => {
    const parent = tempDir();
    mkdirSync(path.join(parent, '.git'));
    const nested = path.join(parent, 'vendor', 'nested');
    mkdirSync(path.join(nested, 'src'), { recursive: true });
    writeFileSync(path.join(nested, '.git'), 'gitdir: ../../.git/modules/nested\n');

    expect(findRepositoryRoots(path.join(nested, 'src'))).toEqual([nested, parent]);
    expect(findRepositoryRoot(path.join(nested, 'src'))).toBe(nested);
    expect(findRepositoryRoots(path.join(parent, 'vendor'))).toEqual([parent]);
  });

  // Not constructible as root, which may search any directory.
  const asOrdinaryUser = typeof process.getuid === 'function' && process.getuid() !== 0 ? it : it.skip;

  asOrdinaryUser('takes a directory where it cannot tell whether .git exists as a root, and goes on up', () => {
    const top = tempDir();
    mkdirSync(path.join(top, '.git'));
    const locked = path.join(top, 'locked');
    const inner = path.join(locked, 'inner');
    mkdirSync(inner, { recursive: true });
    chmodSync(locked, 0o000);
    try {
      // lstat of inner/.git and of locked/.git is refused, not "no such
      // file": each is a root, and top, which plainly has one, is not left out.
      expect(findRepositoryRoots(inner)).toEqual([inner, locked, top]);
    } finally {
      chmodSync(locked, 0o755);
    }
    expect(findRepositoryRoots(inner)).toEqual([top]);
  });
});

describe('the boundary is every checkout above, or the working directory when there is none', () => {
  const asOrdinaryUser = typeof process.getuid === 'function' && process.getuid() !== 0 ? it : it.skip;

  asOrdinaryUser('does not run a program the parent checkout holds when the start directory itself cannot be searched', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    mkdirSync(path.join(on.repo, '.git'));
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    const start = path.join(on.repo, 'locked');
    mkdirSync(start);
    chmodSync(start, 0o000);
    try {
      const found = repositoryBoundary(start);
      expect(found.resolved).toBe(true);
      expect(found.boundary).toEqual([realpathSync.native(start), realpathSync.native(on.repo), ...(realpathSync.native(on.repo) === on.repo ? [] : [start, on.repo])]);

      const report = await doctor(on, registry({}).get, {
        repoRoot: found.root,
        cwd: start,
        boundary: found.boundary,
        pathValue: path.join(on.repo, 'tools', 'bin') + path.delimiter + on.globalBin,
      });

      expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
      expect(byName(report, 'vault-guard')).toMatchObject({ state: 'current', executed: true });
      expect(existsSync(on.marker)).toBe(false);
    } finally {
      chmodSync(start, 0o755);
    }
  });

  it('walks up from the directory as written and from the directory it really is, and refuses a program in either tree', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    // The real tree: a checkout holding a program, and a subdirectory of it.
    mkdirSync(path.join(on.repo, '.git'));
    mkdirSync(path.join(on.repo, 'sub'));
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    // Another checkout, with a link into the first one's subdirectory.
    const other = tempDir();
    mkdirSync(path.join(other, '.git'));
    const link = path.join(other, 'link');
    symlinkSync(path.join(on.repo, 'sub'), link);
    const realRepo = realpathSync.native(on.repo);

    // The names above the link do not include the real checkout.
    expect(findRepositoryRoots(link)).toEqual([other]);
    const found = repositoryBoundary(link);
    expect(found.resolved).toBe(true);
    expect(found.root).toBe(realRepo);
    expect(found.boundary).toEqual([realRepo, other]);

    const report = await doctor(on, registry({}).get, {
      repoRoot: found.root,
      cwd: link,
      boundary: found.boundary,
      pathValue: path.join(on.repo, 'tools', 'bin') + path.delimiter + on.globalBin,
    });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
    expect(byName(report, 'vault-guard')).toMatchObject({ state: 'current', executed: true });
    expect(existsSync(on.marker)).toBe(false);
  });

  it('starts no program found on PATH when the real path of the working directory cannot be read', async () => {
    const on = machine({ global: ALL_CURRENT });
    const gone = path.join(on.repo, 'no-such-directory');
    expect(repositoryBoundary(gone)).toEqual({ root: null, boundary: [], resolved: false });
    let started = 0;

    const report = await doctor(on, registry({}).get, {
      boundaryUnresolved: true,
      probe: () => {
        started += 1;
        return '1.0.0';
      },
    });

    for (const gate of ['dep-guard', 'vault-guard', 'intent-guard'] as const) {
      expect(byName(report, gate)).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'working-directory-unresolved', executed: false });
    }
    expect(started).toBe(0);
    expect(report.exitCode).toBe(2);
    expect(renderDoctorText(report)).toContain(
      'dep-guard (PATH), published 1.0.0: version-unknown (the real path of the working directory could not be read, so what is inside the repository is not known, and doctor then runs no program).'
    );
  });

  it('starts no policy command either then, with --run-policy-commands passed', async () => {
    const on = machine({ global: ALL_CURRENT });
    const command = markerProgram(path.join(tempDir(), 'dep-guard'), on.marker, '1.0.0');
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({}).get, { boundaryUnresolved: true, runPolicyCommands: true });

    expect(byName(report, 'dep-guard')).toMatchObject({
      state: 'version-unknown',
      versionUnknownReason: 'working-directory-unresolved',
      source: 'policy',
      install: 'policy-command',
      executed: false,
    });
    expect(existsSync(on.marker)).toBe(false);
    expect(report.exitCode).toBe(2);
  });

  it('does not run a program the parent tree holds from a nested checkout', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    mkdirSync(path.join(on.repo, '.git'));
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    const nested = path.join(on.repo, 'vendor', 'nested');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, '.git'), 'gitdir: ../../.git/modules/nested\n');
    const pathValue = path.join(on.repo, 'tools', 'bin') + path.delimiter + on.globalBin;

    const report = await doctor(on, registry({}).get, { repoRoot: nested, cwd: nested, boundary: findRepositoryRoots(nested), pathValue });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
    expect(byName(report, 'vault-guard')).toMatchObject({ state: 'current', executed: true });
    expect(existsSync(on.marker)).toBe(false);
    expect(insideRepository(path.join(on.repo, 'tools', 'bin', 'dep-guard'), [nested])).toBe(false);
    expect(insideRepository(path.join(on.repo, 'tools', 'bin', 'dep-guard'), [nested, on.repo])).toBe(true);
    expect(insideRepository(path.join(on.repo, 'tools', 'bin', 'dep-guard'), [])).toBe(true);
    expect(pathOutsideRepository(pathValue, [nested, on.repo])).toBe(on.globalBin);
  });

  it('with no .git above, refuses only a program under the working directory, and says working directory', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0' } });
    const cwd = path.join(on.repo, 'sub');
    markerProgram(path.join(cwd, 'bin', 'dep-guard'), on.marker, '1.0.0');
    // In the same unpacked tree, but not under the working directory: with
    // no repository to mark the tree, this one is run. A stated limit.
    const sibling = path.join(on.repo, 'started-sibling.log');
    markerProgram(path.join(on.repo, 'tools', 'bin', 'intent-guard'), sibling, '1.0.0');
    expect(findRepositoryRoots(cwd)).toEqual([]);

    const report = await doctor(on, registry({}).get, {
      repoRoot: null,
      cwd,
      boundary: [],
      pathValue: [path.join(cwd, 'bin'), path.join(on.repo, 'tools', 'bin'), on.globalBin].join(path.delimiter),
    });
    const text = renderDoctorText(report);

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
    expect(text).toContain(
      'dep-guard (PATH), published 1.0.0: version-unknown (the copy on PATH is under the working directory, and doctor does not run a program from there).'
    );
    expect(text).not.toContain('inside the repository');
    expect(existsSync(on.marker)).toBe(false);
    expect(byName(report, 'intent-guard')).toMatchObject({ state: 'current', executed: true });
    expect(existsSync(sibling)).toBe(true);
  });
});

describe('containment is decided by file identity, not by how a path is spelled', () => {
  // Whether this file system folds letter case, found out here rather than
  // assumed from the platform: the same directory answers to both spellings.
  const probe = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-doctor-Case-')));
  let folds = false;
  try {
    folds = statSync(probe.replace('conductor-doctor-Case-', 'CONDUCTOR-DOCTOR-CASE-')).ino === statSync(probe).ino;
  } catch {
    folds = false;
  }
  rmSync(probe, { recursive: true, force: true });
  const onFoldingFileSystem = folds ? it : it.skip;
  const shout = (dir: string): string => dir.replace('conductor-doctor-', 'CONDUCTOR-DOCTOR-');

  onFoldingFileSystem('reads a path written in another letter case as inside, and does not run the gate found through it', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    const spelled = path.join(shout(on.repo), 'TOOLS', 'bin');

    expect(spelled.startsWith(on.repo)).toBe(false);
    expect(insideRepository(path.join(spelled, 'dep-guard'), on.repo)).toBe(true);
    expect(insideRepository(path.join(on.repo, 'tools', 'bin', 'dep-guard'), shout(on.repo))).toBe(true);
    expect(pathOutsideRepository(spelled + path.delimiter + on.globalBin, on.repo)).toBe(on.globalBin);

    const report = await doctor(on, registry({}).get, { pathValue: spelled + path.delimiter + on.globalBin });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
    expect(existsSync(on.marker)).toBe(false);
  });

  it('reads a path that reaches the repository through a linked directory as inside', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    markerProgram(path.join(on.repo, 'tools', 'bin', 'dep-guard'), on.marker, '1.0.0');
    const outside = tempDir();
    symlinkSync(on.repo, path.join(outside, 'alias'));
    symlinkSync(path.join(on.repo, 'tools'), path.join(outside, 'tools-alias'));

    for (const through of [path.join(outside, 'alias', 'tools', 'bin'), path.join(outside, 'tools-alias', 'bin')]) {
      expect(insideRepository(path.join(through, 'dep-guard'), on.repo)).toBe(true);
      expect(pathOutsideRepository(through + path.delimiter + on.globalBin, on.repo)).toBe(on.globalBin);
      const report = await doctor(on, registry({}).get, { pathValue: through + path.delimiter + on.globalBin });
      expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'inside-repository-not-run', executed: false });
    }
    // The root named through the link is the same directory too.
    expect(insideRepository(path.join(on.repo, 'tools', 'bin', 'dep-guard'), path.join(outside, 'alias'))).toBe(true);
    expect(insideRepository(path.join(on.globalBin, 'vault-guard'), path.join(outside, 'alias'))).toBe(false);
    // A root that cannot be identified vouches for nothing.
    expect(insideRepository(path.join(on.globalBin, 'vault-guard'), path.join(outside, 'no-such-root'))).toBe(true);
    expect(existsSync(on.marker)).toBe(false);
  });

  it('follows a link before the .. after it, as the kernel does, so an entry that only reads as outside starts nothing from the tree', async () => {
    const base = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    // The checkout one level down, so that the entry read as text names a
    // directory that is there and is outside it.
    const parent = tempDir();
    const on = { ...base, repo: path.join(parent, 'repo') };
    mkdirSync(path.join(on.repo, 'a', 'b'), { recursive: true });
    mkdirSync(path.join(parent, 'tools', 'bin'), { recursive: true });
    symlinkSync(path.join('a', 'b'), path.join(on.repo, 'scripts'));
    markerProgram(path.join(on.repo, 'tools', 'bin', 'node'), on.marker, '1.0.0');
    // Written out, never joined: path.join would drop the ".." as text.
    const entry = on.repo + '/scripts/../../tools/bin';
    expect(path.resolve(entry)).toBe(path.join(parent, 'tools', 'bin'));
    expect(realpathSync.native(entry)).toBe(path.join(on.repo, 'tools', 'bin'));
    // A global gate whose first line finds its interpreter on PATH.
    writeFileSync(path.join(on.globalBin, 'dep-guard'), '#!/usr/bin/env node\n');
    chmodSync(path.join(on.globalBin, 'dep-guard'), 0o755);
    writeFileSync(path.join(on.globalBin, 'node'), '#!/bin/sh\necho 1.0.0\n');
    chmodSync(path.join(on.globalBin, 'node'), 0o755);

    const report = await doctor(on, registry({}).get, { pathValue: entry + path.delimiter + on.globalBin });

    expect(existsSync(on.marker)).toBe(false);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', installed: '1.0.0', source: 'path', executed: true });
    expect(insideRepository(entry, on.repo)).toBe(true);
    expect(pathOutsideRepository(entry + path.delimiter + on.globalBin, on.repo)).toBe(on.globalBin);
  });

  it('hands on the directory each PATH entry resolves to, not the entry, and drops one that does not resolve', () => {
    const on = machine();
    const outside = tempDir();
    mkdirSync(path.join(outside, 'versions', '1'), { recursive: true });
    mkdirSync(path.join(outside, 'versions', 'bin'));
    mkdirSync(path.join(outside, 'bin'));
    mkdirSync(path.join(outside, 'x' + path.delimiter + 'y'));
    symlinkSync(path.join('versions', '1'), path.join(outside, 'current'));
    symlinkSync(path.join(outside, 'x' + path.delimiter + 'y'), path.join(outside, 'two-in-one'));
    symlinkSync(path.join(outside, 'gone'), path.join(outside, 'broken'));
    const handed = (entry: string): string => pathOutsideRepository(entry, on.repo);

    expect(handed(path.join(outside, 'current'))).toBe(path.join(outside, 'versions', '1'));
    expect(handed(outside + '/current/../bin')).toBe(path.join(outside, 'versions', 'bin'));
    expect(handed(path.join(outside, 'broken'))).toBe('');
    expect(handed(path.join(outside, 'gone'))).toBe('');
    // One entry whose real name would be read as two.
    expect(handed(path.join(outside, 'two-in-one'))).toBe('');
  });
});

describe('a gate that is run is run away from the repository', () => {
  /** A gate outside the tree that tries what a working directory lets it try, records where it ran, then answers. */
  function curiousGate(on: Machine, record: string): void {
    writeFileSync(
      path.join(on.globalBin, 'dep-guard'),
      [
        '#!/bin/sh',
        './helper-from-the-tree >/dev/null 2>&1',
        './node_modules/.bin/helper-from-the-tree >/dev/null 2>&1',
        'node_modules/.bin/helper-from-the-tree >/dev/null 2>&1',
        '{ pwd -P; echo "PWD=$PWD"; echo "OLDPWD=${OLDPWD-unset}"; echo "INIT_CWD=${INIT_CWD-unset}"; echo "PATH=$PATH"; } > ' + JSON.stringify(record),
        'echo 1.0.0',
        '',
      ].join('\n')
    );
    chmodSync(path.join(on.globalBin, 'dep-guard'), 0o755);
  }

  it('starts a PATH gate from the file system root, with PWD to match and no OLDPWD or INIT_CWD, so a relative program in the tree is not reached', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    markerProgram(path.join(on.repo, 'helper-from-the-tree'), on.marker);
    markerProgram(path.join(on.repo, 'node_modules', '.bin', 'helper-from-the-tree'), on.marker);
    const record = path.join(on.globalBin, '..', 'where.log');
    curiousGate(on, record);
    const saved = { OLDPWD: process.env.OLDPWD, INIT_CWD: process.env.INIT_CWD, PWD: process.env.PWD };
    process.env.OLDPWD = on.repo;
    process.env.INIT_CWD = on.repo;
    process.env.PWD = on.repo;
    let report: DoctorReport;
    try {
      report = await doctor(on, registry({}).get);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', installed: '1.0.0', executed: true });
    const root = path.parse(on.globalBin).root;
    expect(readFileSync(record, 'utf8').split('\n').slice(0, 5)).toEqual([root, 'PWD=' + root, 'OLDPWD=unset', 'INIT_CWD=unset', 'PATH=' + on.globalBin]);
    expect(existsSync(on.marker)).toBe(false);
  });

  it('runs the resolved file, not the link it was found through', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    const lib = path.join(on.globalBin, '..', 'lib', 'dep-guard-cli');
    const record = path.join(on.globalBin, '..', 'argv0.log');
    mkdirSync(path.dirname(lib), { recursive: true });
    writeFileSync(lib, ['#!/bin/sh', 'echo "$0" > ' + JSON.stringify(record), 'echo 1.0.0', ''].join('\n'));
    chmodSync(lib, 0o755);
    symlinkSync(lib, path.join(on.globalBin, 'dep-guard'));

    const report = await doctor(on, registry({}).get);

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', executed: true });
    expect(readFileSync(record, 'utf8').trim()).toBe(realpathSync.native(lib));
  });

  it('does not search a relative or empty PATH entry at all', async () => {
    // This test process runs at the root of this package, whose own
    // node_modules/.bin holds a real dep-guard: a relative entry would find it.
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    expect(existsSync(path.join('node_modules', '.bin', 'dep-guard'))).toBe(true);

    const report = await doctor(on, registry({}).get, {
      pathValue: ['', '.', path.join('node_modules', '.bin'), on.globalBin].join(path.delimiter),
    });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'not-installed', executed: false });
    expect(byName(report, 'vault-guard')).toMatchObject({ state: 'current', executed: true });
  });

  it('keeps the repository as the working directory for a policy command under --run-policy-commands', async () => {
    const on = machine({ global: ALL_CURRENT });
    const record = path.join(on.globalBin, '..', 'where.log');
    const command = path.join(on.repo, 'tools', 'dep-guard');
    mkdirSync(path.dirname(command), { recursive: true });
    writeFileSync(command, ['#!/bin/sh', 'pwd -P > ' + JSON.stringify(record), 'echo 1.0.0', ''].join('\n'));
    chmodSync(command, 0o755);
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({}).get, { runPolicyCommands: true });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', source: 'policy', executed: true });
    expect(readFileSync(record, 'utf8').trim()).toBe(realpathSync.native(on.repo));
  });

  it('gives a policy command a PATH with no entry inside the repository, under --run-policy-commands', async () => {
    const on = machine({ global: ALL_CURRENT });
    const record = path.join(on.globalBin, '..', 'path.log');
    const inTree = path.join(on.repo, 'node_modules', '.bin');
    markerProgram(path.join(inTree, 'helper-from-the-tree'), on.marker);
    const command = path.join(on.repo, 'tools', 'dep-guard');
    mkdirSync(path.dirname(command), { recursive: true });
    writeFileSync(command, ['#!/bin/sh', 'helper-from-the-tree >/dev/null 2>&1', 'echo "$PATH" > ' + JSON.stringify(record), 'echo 1.0.0', ''].join('\n'));
    chmodSync(command, 0o755);
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    const report = await doctor(on, registry({}).get, {
      runPolicyCommands: true,
      pathValue: [inTree, 'relative/bin', on.globalBin].join(path.delimiter),
    });

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'current', source: 'policy', executed: true });
    expect(readFileSync(record, 'utf8').trim()).toBe(on.globalBin);
    expect(existsSync(on.marker)).toBe(false);
  });

  it('does not run a policy command when PATH has no entry outside the repository, under --run-policy-commands', async () => {
    const on = machine();
    const inTree = path.join(on.repo, 'node_modules', '.bin');
    mkdirSync(inTree, { recursive: true });
    const command = markerProgram(path.join(tempDir(), 'dep-guard'), on.marker, '1.0.0');
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(['  dependencies:', '    product: dep-guard', '    command: ' + command])['.guardrails.yaml'] as string);

    for (const pathValue of ['', [inTree, 'relative/bin'].join(path.delimiter)]) {
      const report = await doctor(on, registry({}).get, { runPolicyCommands: true, pathValue });

      expect(existsSync(on.marker)).toBe(false);
      expect(byName(report, 'dep-guard')).toMatchObject({
        state: 'version-unknown',
        versionUnknownReason: 'no-path-outside-repository',
        source: 'policy',
        executed: false,
      });
      expect(report.exitCode).toBe(2);
    }
  });
});

describe('--run-policy-commands runs the program the policy names and no other', () => {
  it('does not run the sibling resolution offers for a command that cannot be asked its version', async () => {
    const on = machine({ local: { 'intent-guard': '1.0.0' }, global: { 'dep-guard': '1.0.0', 'vault-guard': '1.0.0' } });
    // A per-command binary: not safe to ask, so resolution looks for the
    // unified binary beside it, in node_modules/.bin first and then on PATH.
    const command = markerProgram(path.join(on.repo, 'tools', 'intent-guard-check'), on.marker, '1.0.0');
    const onPath = path.join(on.globalBin, '..', 'started-on-path.log');
    markerProgram(path.join(on.globalBin, 'intent-guard'), onPath, '1.0.0');
    writeFileSync(
      path.join(on.repo, '.guardrails.yaml'),
      policyFile(['  dependencies:', '    product: dep-guard', '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard', '    command: ' + command])['.guardrails.yaml'] as string
    );

    const report = await doctor(on, registry({}).get, { runPolicyCommands: true });

    expect(byName(report, 'intent-guard')).toMatchObject({
      state: 'version-unknown',
      versionUnknownReason: 'no-safe-probe',
      source: 'policy',
      executed: false,
    });
    expect(renderDoctorText(report)).toContain(
      'intent-guard (the policy command), published 1.0.0: version-unknown (the program found cannot itself be asked its version safely, and doctor runs no other in its place).'
    );
    expect(existsSync(on.marker)).toBe(false);
    expect(existsSync(onPath)).toBe(false);
  });
});

describe('a policy command that is not named like the gate', () => {
  const UNRECOGNISED =
    'the policy command is not named like the gate, so doctor cannot tell that it answers with the version of the gate, and does not run it';

  /** A machine whose policy holds these gate entries, asked with --run-policy-commands. */
  async function ask(on: Machine, entries: string[]): Promise<DoctorReport> {
    writeFileSync(path.join(on.repo, '.guardrails.yaml'), policyFile(entries)['.guardrails.yaml'] as string);
    return doctor(on, registry({}).get, { runPolicyCommands: true });
  }

  function expectRefused(report: DoctorReport, name: Gate): void {
    expect(byName(report, name)).toMatchObject({
      state: 'version-unknown',
      versionUnknownReason: 'policy-command-unrecognised',
      installed: null,
      source: 'policy',
      published: '1.0.0',
      upgrade: null,
      executed: false,
    });
    expect(lineOf(report, name)).toBe(name + ' (the policy command), published 1.0.0: version-unknown (' + UNRECOGNISED + ').');
    expect(report.exitCode).toBe(2);
  }

  it('does not run a renamed gate binary, and does not call it a wrapper', async () => {
    const on = machine();
    const renamed = markerProgram(path.join(tempDir(), 'dep-guard-0.23'), on.marker, '0.23.0');

    const report = await ask(on, ['  dependencies:', '    product: dep-guard', '    command: ' + renamed]);

    expectRefused(report, 'dep-guard');
    expect(renderDoctorText(report)).not.toContain('wrapper');
    expect(existsSync(on.marker)).toBe(false);
  });

  it('does not take the version of pnpm for the version of dep-guard, and does not start it', async () => {
    const on = machine();
    const pnpm = markerProgram(path.join(tempDir(), 'pnpm'), on.marker, '10.28.0');
    const entries = ['  dependencies:', '    product: dep-guard', '    command: ' + pnpm, '    args: [exec, dep-guard, scan]'];

    expectRefused(await ask(on, entries), 'dep-guard');
    // Nor when the repository holds something named like the subcommand.
    mkdirSync(path.join(on.repo, 'exec'));
    expectRefused(await ask(on, entries), 'dep-guard');
    expect(existsSync(on.marker)).toBe(false);
  });

  it('does not take the version of node for the version of vault-guard, with the preloaded file there or not', async () => {
    const on = machine();
    const entries = ['  secrets:', '    product: vault-guard', '    command: ' + process.execPath, '    args: [-r, ./setup.js, ./gone/vault-guard.js, scan]'];

    expectRefused(await ask(on, entries), 'vault-guard');
    writeFileSync(path.join(on.repo, 'setup.js'), '');
    expectRefused(await ask(on, entries), 'vault-guard');
  });

  it('does not take the version of a script that is run through node and is not named like the gate', async () => {
    const script = path.join(tempDir(), 'dispatch.js');
    writeFileSync(script, 'console.log("7.0.0");\n');

    expectRefused(await ask(machine(), ['  secrets:', '    product: vault-guard', '    command: ' + script, '    args: [vault-guard, scan]']), 'vault-guard');
  });

  it('still asks the script an interpreter is handed, and a gate run through node', async () => {
    const scripts = tempDir();
    writeFileSync(path.join(scripts, 'run.cjs'), 'console.log("0.9.0");\n');
    writeFileSync(path.join(scripts, 'vault-guard.js'), 'console.log("0.8.0");\n');

    const report = await ask(machine(), [
      '  dependencies:',
      '    product: dep-guard',
      '    command: ' + process.execPath,
      '    args: [' + path.join(scripts, 'run.cjs') + ', scan]',
      '  secrets:',
      '    product: vault-guard',
      '    command: ' + path.join(scripts, 'vault-guard.js'),
    ]);

    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'behind', installed: '0.9.0', executed: true });
    expect(byName(report, 'vault-guard')).toMatchObject({ state: 'behind', installed: '0.8.0', executed: true });
  });
});

describe('a --version that never ends', () => {
  it('is killed at the limit even when it ignores SIGTERM', async () => {
    // The only gate enabled: a stub that should answer can miss a short limit on a loaded machine.
    const on = machine({ files: policyFile(['  dependencies:', '    product: dep-guard']) });
    const file = path.join(on.globalBin, 'dep-guard');
    // Prints a version, then ends by itself after 30 seconds, so a limit that does not hold fails here and does not hang the suite.
    writeFileSync(
      file,
      ['#!' + process.execPath, "process.on('SIGTERM', () => {});", "require('fs').writeSync(1, '1.0.0\\n');", 'setTimeout(() => process.exit(0), 30000);', ''].join('\n')
    );
    chmodSync(file, 0o755);

    const started = Date.now();
    const report = await doctor(on, registry({}).get, { probeTimeoutMs: 2_000 });

    expect(Date.now() - started).toBeLessThan(20_000);
    expect(byName(report, 'dep-guard')).toMatchObject({ state: 'version-unknown', versionUnknownReason: 'probe-failed', installed: null, executed: true });
    expect(report.exitCode).toBe(2);
  }, 60_000);

  it('has a limit of 10 seconds of its own, whatever limit the policy sets for a run', async () => {
    expect(PROBE_LIMIT_MS).toBe(10_000);
    const on = machine({ global: ALL_CURRENT, files: policyFile(['  dependencies:', '    product: dep-guard', '    timeout-seconds: 45']) });
    const limits: unknown[] = [];

    await doctor(on, registry({}).get, {
      probe: (_binary, _product, _cwd, limit) => {
        limits.push(limit);
        return '1.0.0';
      },
    });

    expect(limits).toEqual([{ ms: 10_000, source: 'override' }]);
  });
});

describe('what the probe is handed', () => {
  it('the resolved path to run, the name it was found under as argv0, a neutral directory, and an environment without NODE_PATH', async () => {
    const on = machine({ global: { 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' } });
    const launcher = path.join(on.globalBin, '..', 'lib', 'launcher');
    mkdirSync(path.dirname(launcher), { recursive: true });
    writeFileSync(launcher, '#!/bin/sh\necho 1.0.0\n');
    chmodSync(launcher, 0o755);
    const found = path.join(on.globalBin, 'dep-guard');
    symlinkSync(launcher, found);
    const calls: Array<{ probe: unknown; cwd: string; env: NodeJS.ProcessEnv | undefined }> = [];
    const saved = process.env.NODE_PATH;
    process.env.NODE_PATH = path.join(on.repo, 'node_modules');
    try {
      await doctor(on, registry({}).get, {
        probe: (binary, _product, cwd, _limit, env) => {
          calls.push({ probe: binary.versionProbe, cwd, env });
          return '1.0.0';
        },
      });
    } finally {
      if (saved === undefined) {
        delete process.env.NODE_PATH;
      } else {
        process.env.NODE_PATH = saved;
      }
    }

    const call = calls[0];
    expect(call?.probe).toEqual({ command: realpathSync.native(launcher), argv: ['--version'], argv0: found });
    expect(call?.cwd).toBe(path.parse(launcher).root);
    expect(call?.env?.PATH).toBe(on.globalBin);
    expect(call?.env?.PWD).toBe(path.parse(launcher).root);
    expect(Object.keys(call?.env ?? {})).not.toContain('NODE_PATH');
    expect(Object.keys(call?.env ?? {})).not.toContain('OLDPWD');
    expect(Object.keys(call?.env ?? {})).not.toContain('INIT_CWD');
    // The rest of the environment is passed through.
    expect(call?.env?.HOME).toBe(process.env.HOME);
  });
});

describe('files of the repository are read guardedly', () => {
  it('does not read a root package.json through a link', () => {
    const on = machine({ files: { 'elsewhere.json': JSON.stringify({ packageManager: 'pnpm@9.15.9' }) } });
    symlinkSync(path.join(on.repo, 'elsewhere.json'), path.join(on.repo, 'package.json'));
    const device = machine();
    symlinkSync('/dev/zero', path.join(device.repo, 'package.json'));

    expect(detectPackageManager(on.repo)).toMatchObject({ project: 'npm', global: 'npm', basis: 'default' });
    // A link to an endless device would hang an unguarded read; this returns.
    expect(detectPackageManager(device.repo)).toMatchObject({ project: 'npm', global: 'npm', basis: 'default' });
  });

  it('does not read a policy file through a link, and says the policy could not be read', async () => {
    const on = machine({ global: ALL_CURRENT });
    symlinkSync('/dev/zero', path.join(on.repo, '.guardrails.yaml'));

    const report = await doctor(on, registry({}).get);

    expect(report).toMatchObject({ policyReadable: false, policyUnreadableReason: 'not-a-regular-file' });
    expect(report.packages.map((each) => each.state)).toEqual(['current', 'current', 'current', 'current']);
    expect(renderDoctorText(report)).toContain('.guardrails.yaml was not used (it is a link or not a regular file, and doctor follows nothing)');
    expect(report.exitCode).toBe(2);
  });

  const asOrdinaryUser = typeof process.getuid === 'function' && process.getuid() !== 0 ? it : it.skip;

  asOrdinaryUser('calls a policy file that may not be read unreadable, not one that does not parse', async () => {
    const on = machine({ global: ALL_CURRENT, files: policyFile(['  dependencies:', '    product: dep-guard']) });
    chmodSync(path.join(on.repo, '.guardrails.yaml'), 0o000);

    const report = await doctor(on, registry({}).get);

    expect(report).toMatchObject({ policyReadable: false, policyUnreadableReason: 'unreadable' });
    expect(renderDoctorText(report)).toContain('.guardrails.yaml was not used (it could not be read)');
    expect(report.exitCode).toBe(2);
  });

  it('hands a policy file to the parser only up to 64 KiB: one byte over is not parsed at all', async () => {
    const policy = policyFile(['  dependencies:', '    product: dep-guard', '    enabled: false', '  secrets:', '    product: vault-guard', '  intent:', '    product: intent-guard'])['.guardrails.yaml'] as string;
    const padded = (bytes: number): string => policy + '#' + 'x'.repeat(bytes - Buffer.byteLength(policy) - 2) + '\n';
    expect(MAX_POLICY_BYTES).toBe(64 * 1024);

    // At the cap the file is parsed: the gate it disables is disabled.
    const at = machine({ global: ALL_CURRENT, files: { '.guardrails.yaml': padded(MAX_POLICY_BYTES) } });
    const parsed = await doctor(at, registry({}).get);
    expect(parsed).toMatchObject({ policyReadable: true, policyUnreadableReason: null });
    expect(byName(parsed, 'dep-guard').state).toBe('disabled');
    expect(parsed.exitCode).toBe(0);

    // One byte over, the same policy is not parsed: nothing in it applies.
    const over = machine({ global: ALL_CURRENT, files: { '.guardrails.yaml': padded(MAX_POLICY_BYTES + 1) } });
    const refused = await doctor(over, registry({}).get);
    expect(refused).toMatchObject({ policyReadable: false, policyUnreadableReason: 'too-large' });
    expect(byName(refused, 'dep-guard')).toMatchObject({ state: 'current', enabled: null });
    expect(renderDoctorText(refused)).toContain('.guardrails.yaml was not used (it is over 64 KiB, the most doctor reads)');
    expect(refused.exitCode).toBe(2);

    // And a file over the cap that no parser would accept is too-large, not
    // a parse failure: the parser never saw it.
    const junk = machine({ global: ALL_CURRENT, files: { '.guardrails.yaml': 'gates: [\n' + '&a [*a,'.repeat(20_000) } });
    expect(await doctor(junk, registry({}).get)).toMatchObject({ policyReadable: false, policyUnreadableReason: 'too-large' });
  });
});

describe('--json', () => {
  it('has a stable shape', async () => {
    const on = machine({
      local: { 'vault-guard': '1.15.5' },
      global: { 'dep-guard': '0.11.1' },
      files: { 'pnpm-lock.yaml': '' },
    });
    const { get } = registry({
      conductor: { '1.4.0': 40, '1.5.0': 2 },
      'dep-guard': '0.23.1',
      'vault-guard': '1.15.5',
      'intent-guard': { status: 503 },
    });

    const report: unknown = JSON.parse(JSON.stringify(await doctor(on, get, { selfVersion: '1.4.0' })));

    expect(report).toEqual({
      schema: 'conductor-doctor/1',
      checkedAt: '2026-06-15T12:00:00.000Z',
      minimumReleaseAgeDays: 7,
      registry: 'https://registry.npmjs.org',
      repository: true,
      policyNotRead: null,
      policyReadable: true,
      policyUnreadableReason: null,
      packageManager: { project: 'pnpm', global: 'npm', basis: 'lockfile', workspaceRoot: false },
      packages: [
        {
          name: 'conductor',
          package: '@vaultcompass/conductor',
          state: 'current',
          installed: '1.4.0',
          versionUnknownReason: null,
          executed: false,
          source: 'self',
          install: 'global',
          enabled: null,
          published: '1.4.0',
          publishedAt: daysAgo(40),
          newer: { version: '1.5.0', reason: 'younger', publishedAt: daysAgo(2) },
          lookupFailure: null,
          upgrade: null,
          lookedIn: [],
        },
        {
          name: 'dep-guard',
          package: '@vaultcompass/dep-guard',
          state: 'behind',
          installed: '0.11.1',
          versionUnknownReason: null,
          executed: true,
          source: 'path',
          install: 'global',
          enabled: null,
          published: '0.23.1',
          publishedAt: daysAgo(100),
          newer: null,
          lookupFailure: null,
          upgrade: 'npm install -g @vaultcompass/dep-guard@0.23.1',
          lookedIn: [],
        },
        {
          name: 'vault-guard',
          package: '@vaultcompass/vault-guard',
          state: 'current',
          installed: '1.15.5',
          versionUnknownReason: null,
          executed: false,
          source: 'node_modules',
          install: 'project',
          enabled: null,
          published: '1.15.5',
          publishedAt: daysAgo(100),
          newer: null,
          lookupFailure: null,
          upgrade: null,
          lookedIn: [],
        },
        {
          name: 'intent-guard',
          package: '@vaultcompass/intent-guard',
          state: 'not-installed',
          installed: null,
          versionUnknownReason: null,
          executed: false,
          source: null,
          install: null,
          enabled: null,
          published: null,
          publishedAt: null,
          newer: null,
          lookupFailure: { kind: 'http-status', status: 503 },
          upgrade: null,
          lookedIn: ['node_modules/.bin', 'PATH'],
        },
      ],
      externalTools: [],
      exitCode: 2,
    });
  });
});

describe('the exit code', () => {
  const entry = (state: DoctorState, extra: Partial<DoctorPackage> = {}): DoctorPackage => ({
    name: 'dep-guard',
    package: '@vaultcompass/dep-guard',
    state,
    installed: null,
    versionUnknownReason: null,
    executed: false,
    source: null,
    install: null,
    enabled: null,
    published: null,
    publishedAt: null,
    newer: null,
    lookupFailure: null,
    upgrade: null,
    lookedIn: [],
    ...extra,
  });

  it('is 0, 1 or 2 by state, and the largest one wins', () => {
    for (const state of ['current', 'inside-window', 'not-comparable', 'disabled', 'policy-command-not-run'] as const) {
      expect({ state, code: doctorExitCode([entry('current'), entry(state)], null, null) }).toEqual({ state, code: 0 });
    }
    for (const state of ['behind', 'deprecated', 'not-installed'] as const) {
      expect({ state, code: doctorExitCode([entry('current'), entry(state)], null, null) }).toEqual({ state, code: 1 });
    }
    expect(doctorExitCode([entry('behind'), entry('lookup-failed', { lookupFailure: { kind: 'network-error' } })], null, null)).toBe(2);
    expect(doctorExitCode([entry('behind'), entry('version-unknown')], null, null)).toBe(2);
    expect(doctorExitCode([entry('deprecated'), entry('not-published')], null, null)).toBe(2);
    expect(doctorExitCode([entry('policy-command-not-run', { lookupFailure: { kind: 'timeout', seconds: 10 } })], null, null)).toBe(2);
  });

  it('is 2 when a policy file is there and was not used, whatever the reason and whatever the states', () => {
    for (const reason of ['not-a-regular-file', 'too-large', 'unreadable', 'not-a-valid-policy'] as const) {
      expect({ reason, code: doctorExitCode([entry('current')], null, reason) }).toEqual({ reason, code: 2 });
      expect({ reason, code: doctorExitCode([entry('behind')], null, reason) }).toEqual({ reason, code: 2 });
    }
  });

  it('does not count a gate that is not installed outside a repository, and is 2 when it is not known whether there is one', () => {
    expect(doctorExitCode([entry('current'), entry('not-installed')], 'not-a-git-repository', null)).toBe(0);
    expect(doctorExitCode([entry('behind'), entry('not-installed')], 'not-a-git-repository', null)).toBe(1);
    expect(doctorExitCode([entry('current')], 'working-directory-unresolved', null)).toBe(2);
  });
});
