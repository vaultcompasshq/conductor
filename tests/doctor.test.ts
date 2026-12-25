// conductor doctor (issue 185): is what is installed behind what is published.
//
// NO TEST HERE TOUCHES THE NETWORK. The in-process cases inject the fetch
// function and the clock. The cases that spawn the built CLI preload a file
// that replaces globalThis.fetch before the CLI starts and logs each call.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { type DoctorOptions, type DoctorReport, PROBE_LIMIT_MS, type ToolReport, renderDoctorText, runDoctor } from '../src/doctor.js';
import { type FetchLike, MAX_RESPONSE_BYTES, MINIMUM_RELEASE_AGE_DAYS } from '../src/registry.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import { CLEAN_DEP_GUARD, CLEAN_INTENT_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number): string => new Date(NOW - days * DAY).toISOString();

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-doctor-'));
  temps.push(dir);
  return dir;
}

/** A registry document: version to publish time. */
function packument(name: string, times: Record<string, string>): Record<string, unknown> {
  return {
    name,
    'dist-tags': { latest: 'never-read' },
    versions: Object.fromEntries(Object.keys(times).map((version) => [version, { name, version }])),
    time: { created: daysAgo(400), modified: daysAgo(0), ...times },
  };
}

/** The same, with a `deprecated` field on the versions named. */
function deprecating(name: string, times: Record<string, string>, deprecated: Record<string, unknown>): Record<string, unknown> {
  const document = packument(name, times);
  for (const [version, value] of Object.entries(deprecated)) {
    (document.versions as Record<string, Record<string, unknown>>)[version]!.deprecated = value;
  }
  return document;
}

const PACKAGES = [
  '@vaultcompass/conductor',
  '@vaultcompass/dep-guard',
  '@vaultcompass/vault-guard',
  '@vaultcompass/intent-guard',
] as const;

const URLS = [
  'https://registry.npmjs.org/@vaultcompass%2fconductor',
  'https://registry.npmjs.org/@vaultcompass%2fdep-guard',
  'https://registry.npmjs.org/@vaultcompass%2fvault-guard',
  'https://registry.npmjs.org/@vaultcompass%2fintent-guard',
];

type Answer = () => Response | Promise<Response>;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

/** Every package at 1.0.0, a hundred days old, unless a package has its own answer. */
function registry(answers: Partial<Record<(typeof PACKAGES)[number], Answer>> = {}): FetchLike {
  return async (url) => {
    const name = PACKAGES[URLS.indexOf(url)];
    if (name === undefined) throw new Error(`unexpected url ${url}`);
    return (answers[name] ?? (() => json(packument(name, { '1.0.0': daysAgo(100) }))))();
  };
}

function binWith(versions: Record<string, string>): string {
  const bin = tempDir();
  for (const [name, version] of Object.entries(versions)) {
    stubGate(bin, name, { version });
  }
  return bin;
}

const ALL_AT_1 = { 'dep-guard': '1.0.0', 'vault-guard': '1.0.0', 'intent-guard': '1.0.0' };

async function doctor(overrides: Partial<DoctorOptions> = {}): Promise<DoctorReport> {
  return runDoctor({
    repoRoot: tempDir(),
    pathValue: binWith(ALL_AT_1),
    conductor: { version: '1.0.0', dir: tempDir() },
    fetch: registry(),
    now: () => NOW,
    ...overrides,
  });
}

function tool(report: DoctorReport, name: string): ToolReport {
  const found = report.tools.find((each) => each.tool === name);
  if (found === undefined) throw new Error(`no ${name} in the report`);
  return found;
}

function line(report: DoctorReport, name: string): string {
  return renderDoctorText(report).split('\n').find((each) => each.startsWith(name)) ?? '';
}

const DEP = '@vaultcompass/dep-guard';

/** The last line of every text report. */
const WINDOW_NOTE =
  "Published means on npm for at least 7 days: that is doctor's own window, not dep-guard's minAgeDays setting.";

describe('the states', () => {
  it('says up to date for all four, one line each, and exits 0', async () => {
    const report = await doctor();
    expect(report.exitCode).toBe(0);
    expect(renderDoctorText(report)).toBe(
      [
        'conductor 1.0.0 (this command), published 1.0.0: up to date.',
        'dep-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        'vault-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        'intent-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        WINDOW_NOTE,
        '',
      ].join('\n')
    );
  });

  it('says behind, with an upgrade command that names the exact version, and exits 1', async () => {
    const report = await doctor({
      fetch: registry({ [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(100), '1.10.0': daysAgo(8), '1.9.0': daysAgo(9) })) }),
    });
    expect(report.exitCode).toBe(1);
    expect(tool(report, 'dep-guard')).toEqual({
      tool: 'dep-guard',
      package: DEP,
      state: 'behind',
      installed: '1.0.0',
      source: 'path',
      published: '1.10.0',
      publishedAt: daysAgo(8),
      insideWindow: null,
      upgradeCommand: 'npm install -g @vaultcompass/dep-guard@1.10.0',
      failure: null,
    });
    expect(line(report, 'dep-guard')).toBe(
      'dep-guard 1.0.0 (PATH), published 1.10.0: behind. Upgrade: npm install -g @vaultcompass/dep-guard@1.10.0'
    );
    expect(JSON.stringify(report)).not.toContain('latest');
  });

  it('says a prerelease newer than everything published is not comparable, and exits 0', async () => {
    const report = await doctor({ conductor: { version: '1.1.0-rc.1', dir: tempDir() } });
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'conductor').state).toBe('not-comparable');
    expect(line(report, 'conductor')).toBe(
      'conductor 1.1.0-rc.1 (this command), published 1.0.0: not comparable, the installed version is a prerelease.'
    );
  });

  it('says a stable version newer than everything published is not published, and exits 2', async () => {
    const report = await doctor({ conductor: { version: '1.1.0', dir: tempDir() } });
    expect(report.exitCode).toBe(2);
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'could-not-look-up',
      failure: { reason: 'installed-version-not-published' },
    });
    expect(line(report, 'conductor')).toBe(
      'conductor 1.1.0 (this command): could not compare it with the published 1.0.0: it is newer, but it is not published.'
    );
  });

  it('says a prerelease of the published version is behind it', async () => {
    const report = await doctor({ conductor: { version: '1.0.0-rc.1', dir: tempDir() } });
    expect(tool(report, 'conductor').state).toBe('behind');
  });

  it('says not installed as its own state, with an install command, and exits 1', async () => {
    const report = await doctor({ pathValue: binWith({ 'dep-guard': '1.0.0', 'vault-guard': '1.0.0' }) });
    expect(report.exitCode).toBe(1);
    expect(tool(report, 'intent-guard')).toMatchObject({
      state: 'not-installed',
      installed: null,
      source: null,
      published: '1.0.0',
      upgradeCommand: 'npm install -g @vaultcompass/intent-guard@1.0.0',
      failure: null,
    });
    expect(line(report, 'intent-guard')).toBe(
      'intent-guard: not installed, published 1.0.0. Install: npm install -g @vaultcompass/intent-guard@1.0.0'
    );
  });

  it('says could not look up when the installed version cannot be read, never up to date', async () => {
    const bin = binWith(ALL_AT_1);
    stubGate(bin, 'dep-guard', { versionLine: 'usage: dep-guard' });
    stubGate(bin, 'vault-guard', { versionLine: '1.0.0 [31mred' });
    const report = await doctor({ pathValue: bin });
    expect(report.exitCode).toBe(2);
    for (const name of ['dep-guard', 'vault-guard']) {
      expect(tool(report, name)).toMatchObject({
        state: 'could-not-look-up',
        installed: null,
        published: '1.0.0',
        failure: { reason: 'installed-version-unreadable' },
      });
    }
    expect(line(report, 'dep-guard')).toBe(
      'dep-guard (PATH): could not look up the installed version: its --version did not print one. Published 1.0.0.'
    );
  });
});

describe('the upgrade command is the README install command', () => {
  it('is the README form for each package, with the exact version added', async () => {
    const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    // The commands in the README's code blocks: a line that is the command and package names only.
    const commands = [...readme.matchAll(/^[ \t]*(npm install -g(?: @vaultcompass\/[a-z-]+)+)[ \t]*$/gm)].map((match) => match[1]!);
    // Every global install line in the README that names one of these packages is of that form.
    const naming = readme.split('\n').filter((each) => /^\s*\S+ .*(?:-g|--global)\b.*@vaultcompass\//.test(each));
    expect(naming.map((each) => each.trim())).toEqual(commands);
    const forms = new Set(
      commands.flatMap((command) =>
        command
          .split(' ')
          .filter((word) => word.startsWith('@'))
          .map((name) => `${command.slice(0, command.indexOf('@'))}${name}`)
      )
    );
    const report = await doctor({
      conductor: { version: '0.1.0', dir: tempDir() },
      pathValue: binWith({ 'dep-guard': '0.1.0', 'vault-guard': '0.1.0' }),
    });
    const printed = report.tools.map((each) => each.upgradeCommand ?? '');
    expect(printed.every((each) => each.endsWith('@1.0.0'))).toBe(true);
    expect(new Set(printed.map((each) => each.slice(0, -'@1.0.0'.length)))).toEqual(forms);
  });
});

describe('the installed version is the one conductor run would resolve', () => {
  it('takes node_modules/.bin over PATH, and prints a devDependency command for the lockfile in use', async () => {
    for (const [lockfile, command] of [
      ['pnpm-lock.yaml', 'pnpm add -D'],
      ['yarn.lock', 'yarn add -D'],
      ['bun.lock', 'bun add -d'],
      ['package-lock.json', 'npm install --save-dev'],
      [null, 'npm install --save-dev'],
    ] as const) {
      const repoRoot = tempDir();
      stubGate(path.join(repoRoot, 'node_modules', '.bin'), 'dep-guard', { version: '0.9.0' });
      if (lockfile !== null) writeFileSync(path.join(repoRoot, lockfile), '');
      const report = await doctor({ repoRoot });
      expect(tool(report, 'dep-guard')).toMatchObject({
        state: 'behind',
        installed: '0.9.0',
        source: 'node_modules',
        upgradeCommand: `${command} @vaultcompass/dep-guard@1.0.0`,
      });
      expect(line(report, 'dep-guard')).toContain('dep-guard 0.9.0 (node_modules/.bin), published 1.0.0: behind.');
    }
  });

  it('adds -w at the root of a pnpm workspace, where pnpm add refuses without it', async () => {
    const repoRoot = tempDir();
    stubGate(path.join(repoRoot, 'node_modules', '.bin'), 'dep-guard', { version: '0.9.0' });
    writeFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), '');
    writeFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), '');
    expect(tool(await doctor({ repoRoot }), 'dep-guard').upgradeCommand).toBe('pnpm add -D -w @vaultcompass/dep-guard@1.0.0');
  });

  it('knows a conductor running from the repository own node_modules', async () => {
    const repoRoot = tempDir();
    const dir = path.join(repoRoot, 'node_modules', '@vaultcompass', 'conductor');
    mkdirSync(dir, { recursive: true });
    const report = await doctor({ repoRoot, conductor: { version: '0.8.1', dir } });
    expect(tool(report, 'conductor')).toMatchObject({
      source: 'node_modules',
      upgradeCommand: 'npm install --save-dev @vaultcompass/conductor@1.0.0',
    });
  });

  it('asks the policy command when the policy names one, and says to point it at the new build', async () => {
    const repoRoot = tempDir();
    const command = stubGate(tempDir(), 'vault-guard', { version: '0.5.0' });
    writeFileSync(
      path.join(repoRoot, '.guardrails.yaml'),
      `version: 1\ngates:\n  secrets:\n    product: vault-guard\n    command: ${command}\n`
    );
    const report = await doctor({ repoRoot });
    expect(tool(report, 'vault-guard')).toMatchObject({ state: 'behind', installed: '0.5.0', source: 'policy' });
    expect(line(report, 'vault-guard')).toBe(
      'vault-guard 0.5.0 (the policy command), published 1.0.0: behind. ' +
        'The new build has to be the file gates.secrets.command in .guardrails.yaml names. ' +
        'Upgrade: npm install -g @vaultcompass/vault-guard@1.0.0'
    );
  });

  it('says not installed when the policy command names no file, and does not take the PATH copy instead', async () => {
    const repoRoot = tempDir();
    writeFileSync(
      path.join(repoRoot, '.guardrails.yaml'),
      `version: 1\ngates:\n  secrets:\n    product: vault-guard\n    command: ${path.join(repoRoot, 'gone')}\n`
    );
    const report = await doctor({ repoRoot });
    expect(tool(report, 'vault-guard')).toMatchObject({ state: 'not-installed', installed: null, source: 'policy' });
    expect(line(report, 'vault-guard')).toContain(
      'vault-guard: not installed (gates.secrets.command in .guardrails.yaml names no file), published 1.0.0.'
    );
  });

  it('refuses a policy file that does not parse before any request is made', async () => {
    const repoRoot = tempDir();
    writeFileSync(path.join(repoRoot, '.guardrails.yaml'), 'version: 7\n');
    let calls = 0;
    const counting: FetchLike = async () => {
      calls += 1;
      return json({});
    };
    await expect(doctor({ repoRoot, fetch: counting })).rejects.toThrow('.guardrails.yaml');
    expect(calls).toBe(0);
  });
});

/** An executable script that records that it was started, then runs `body`. */
function recordingScript(dir: string, name: string, body: string): { file: string; started: () => boolean } {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const log = path.join(tempDir(), 'started');
  writeFileSync(file, `#!/bin/sh\necho started >> ${log}\n${body}\n`);
  chmodSync(file, 0o755);
  return { file, started: () => existsSync(log) };
}

function policyRepo(gates: string): string {
  const repoRoot = tempDir();
  writeFileSync(path.join(repoRoot, '.guardrails.yaml'), `version: 1\ngates:\n${gates}`);
  return repoRoot;
}

describe('a policy command that is a wrapper', () => {
  const WRAPPER = 'the policy command is a wrapper, whose own version is not the version of the gate';

  function expectRefused(report: DoctorReport, name: string): void {
    expect(report.exitCode).toBe(2);
    expect(tool(report, name)).toMatchObject({
      state: 'could-not-look-up',
      installed: null,
      source: 'policy',
      published: '1.0.0',
      upgradeCommand: null,
      failure: { reason: 'installed-version-unreadable', detail: WRAPPER },
    });
    expect(line(report, name)).toBe(
      `${name} (the policy command): could not look up the installed version: ${WRAPPER}. Published 1.0.0.`
    );
  }

  it('does not take the version of pnpm for the version of dep-guard, and does not start it', async () => {
    const pnpm = recordingScript(tempDir(), 'pnpm', 'echo 10.28.0');
    const repoRoot = policyRepo(
      `  dependencies:\n    product: dep-guard\n    command: ${pnpm.file}\n    args: [exec, dep-guard, scan]\n`
    );
    expectRefused(await doctor({ repoRoot }), 'dep-guard');
    // Nor when the repository holds something named like the subcommand.
    mkdirSync(path.join(repoRoot, 'exec'));
    expectRefused(await doctor({ repoRoot }), 'dep-guard');
    expect(pnpm.started()).toBe(false);
  });

  it('does not take the version of node for the version of vault-guard, with the preloaded file there or not', async () => {
    const repoRoot = policyRepo(
      `  secrets:\n    product: vault-guard\n    command: ${process.execPath}\n    args: [-r, ./setup.js, ./gone/vault-guard.js, scan]\n`
    );
    expectRefused(await doctor({ repoRoot }), 'vault-guard');
    writeFileSync(path.join(repoRoot, 'setup.js'), '');
    expectRefused(await doctor({ repoRoot }), 'vault-guard');
  });

  it('does not take the version of a script that is run through node and is not named like the gate', async () => {
    const script = path.join(tempDir(), 'dispatch.js');
    writeFileSync(script, 'console.log("7.0.0");\n');
    const repoRoot = policyRepo(`  secrets:\n    product: vault-guard\n    command: ${script}\n    args: [vault-guard, scan]\n`);
    expectRefused(await doctor({ repoRoot }), 'vault-guard');
  });

  it('still asks the script an interpreter is handed, and a gate run through node', async () => {
    const scripts = tempDir();
    writeFileSync(path.join(scripts, 'run.cjs'), 'console.log("0.9.0");\n');
    writeFileSync(path.join(scripts, 'vault-guard.js'), 'console.log("0.8.0");\n');
    const repoRoot = policyRepo(
      `  dependencies:\n    product: dep-guard\n    command: ${process.execPath}\n    args: [${path.join(scripts, 'run.cjs')}, scan]\n` +
        `  secrets:\n    product: vault-guard\n    command: ${path.join(scripts, 'vault-guard.js')}\n`
    );
    const report = await doctor({ repoRoot });
    expect(tool(report, 'dep-guard')).toMatchObject({ state: 'behind', installed: '0.9.0' });
    expect(tool(report, 'vault-guard')).toMatchObject({ state: 'behind', installed: '0.8.0' });
  });
});

describe('a gate the policy does not enable', () => {
  it('is listed, not started, not looked up, and does not count toward the exit code', async () => {
    const bin = tempDir();
    const dep = recordingScript(bin, 'dep-guard', 'echo 0.1.0');
    const intent = recordingScript(bin, 'intent-guard', 'echo 0.1.0');
    stubGate(bin, 'vault-guard', { version: '1.0.0' });
    // One switched off, one enabled, one with no entry at all.
    const repoRoot = policyRepo('  dependencies:\n    product: dep-guard\n    enabled: false\n  secrets:\n    product: vault-guard\n');
    const asked: string[] = [];
    const inner = registry({ [DEP]: () => new Response('', { status: 500 }) });
    const report = await doctor({
      repoRoot,
      pathValue: bin,
      fetch: (url, init) => {
        asked.push(url);
        return inner(url, init);
      },
    });
    expect(asked).toEqual([URLS[0], URLS[2]]);
    expect(dep.started()).toBe(false);
    expect(intent.started()).toBe(false);
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'dep-guard')).toEqual({
      tool: 'dep-guard',
      package: DEP,
      state: 'not-enabled',
      installed: null,
      source: null,
      published: null,
      publishedAt: null,
      insideWindow: null,
      upgradeCommand: null,
      failure: null,
    });
    expect(line(report, 'dep-guard')).toBe('dep-guard (not enabled in the policy): installed version not checked.');
    expect(line(report, 'intent-guard')).toBe('intent-guard (not enabled in the policy): installed version not checked.');
    expect(tool(report, 'vault-guard').state).toBe('up-to-date');
  });
});

describe('a --version that never ends', () => {
  it('is killed at the limit even when it ignores SIGTERM, and is said to have timed out', async () => {
    // The only gate enabled: a stub that should answer can miss a short limit on a loaded machine.
    const repoRoot = policyRepo('  dependencies:\n    product: dep-guard\n');
    const bin = tempDir();
    // Ends by itself after 30 seconds, so a limit that does not hold fails here and does not hang the suite.
    recordingScript(bin, 'dep-guard', "trap '' TERM\necho 1.0.0\ni=0\nwhile [ $i -lt 30 ]; do sleep 1; i=$((i+1)); done");
    const started = Date.now();
    const report = await doctor({ repoRoot, pathValue: bin, probeLimitMs: 2_000 });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(report.exitCode).toBe(2);
    expect(tool(report, 'dep-guard')).toMatchObject({
      state: 'could-not-look-up',
      installed: null,
      failure: { reason: 'installed-version-unreadable', detail: 'its --version did not finish in time' },
    });
  }, 60_000);

  it('has a limit of 10 seconds of its own', () => {
    expect(PROBE_LIMIT_MS).toBe(10_000);
  });
});

describe('published means at least 7 days old', () => {
  it('is a constant of 7 days, whatever minAgeDays a dep-guard config in the repository sets', async () => {
    expect(MINIMUM_RELEASE_AGE_DAYS).toBe(7);
    const repoRoot = tempDir();
    writeFileSync(path.join(repoRoot, '.dep-guard.json'), '{"minAgeDays": 30}\n');
    const report = await doctor({
      repoRoot,
      fetch: registry({ [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(100), '1.1.0': daysAgo(8) })) }),
    });
    expect(tool(report, 'dep-guard').published).toBe('1.1.0');
  });

  it("says in the text report that the window is doctor's own and not dep-guard's minAgeDays", async () => {
    const lines = renderDoctorText(await doctor()).trimEnd().split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe(WINDOW_NOTE);
  });

  it('compares with the newest version old enough, and names the newer one inside the window with the date it clears', async () => {
    const report = await doctor({
      fetch: registry({
        [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(100), '1.1.0': daysAgo(6), '1.2.0': daysAgo(1), '2.0.0-rc.1': daysAgo(30) })),
      }),
    });
    expect(tool(report, 'dep-guard')).toMatchObject({
      state: 'up-to-date',
      published: '1.0.0',
      upgradeCommand: null,
      insideWindow: { version: '1.2.0', publishedAt: daysAgo(1), clearsAt: '2026-12-30T12:00:00.000Z' },
    });
    expect(line(report, 'dep-guard')).toBe(
      'dep-guard 1.0.0 (PATH), published 1.0.0: up to date. ' +
        "1.2.0 was published less than 7 days ago and clears doctor's own window at 2026-12-30T12:00:00.000Z."
    );
  });

  it('never names a version inside the window in an upgrade command', async () => {
    const report = await doctor({
      fetch: registry({
        [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(100), '1.1.0': daysAgo(20), '1.2.0': daysAgo(1) })),
      }),
    });
    expect(tool(report, 'dep-guard').upgradeCommand).toBe('npm install -g @vaultcompass/dep-guard@1.1.0');
    expect(line(report, 'dep-guard')).toBe(
      'dep-guard 1.0.0 (PATH), published 1.1.0: behind. ' +
        "1.2.0 was published less than 7 days ago and clears doctor's own window at 2026-12-30T12:00:00.000Z. " +
        'Upgrade: npm install -g @vaultcompass/dep-guard@1.1.0'
    );
  });

  it('takes a version exactly 7 days old, and not one a millisecond younger', async () => {
    const at = (time: number) =>
      doctor({
        fetch: registry({ [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(100), '1.1.0': new Date(time).toISOString() })) }),
      });
    expect(tool(await at(NOW - 7 * DAY), 'dep-guard').published).toBe('1.1.0');
    expect(tool(await at(NOW - 7 * DAY + 1), 'dep-guard').published).toBe('1.0.0');
  });

  const conductorAt = (version: string, times: Record<string, string>, deprecated: Record<string, unknown> = {}) =>
    doctor({
      conductor: { version, dir: tempDir() },
      fetch: registry({ '@vaultcompass/conductor': () => json(deprecating('@vaultcompass/conductor', times, deprecated)) }),
    });

  it('says an installed release still inside the window is inside it, never ahead, and exits 0', async () => {
    const report = await conductorAt('1.1.0', { '1.0.0': daysAgo(100), '1.1.0': daysAgo(2) });
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'inside-window',
      installed: '1.1.0',
      published: '1.0.0',
      insideWindow: { version: '1.1.0', clearsAt: '2026-12-29T12:00:00.000Z' },
      upgradeCommand: null,
      failure: null,
    });
    expect(line(report, 'conductor')).toBe(
      "conductor 1.1.0 (this command): up to date with 1.1.0, a release inside doctor's own 7-day window; " +
        'the newest release past it is 1.0.0.'
    );
  });

  it('says so too when a newer release is also inside the window, and names that one', async () => {
    const report = await conductorAt('1.1.0', { '1.0.0': daysAgo(100), '1.1.0': daysAgo(2), '1.2.0': daysAgo(1) });
    expect(tool(report, 'conductor').state).toBe('inside-window');
    expect(line(report, 'conductor')).toBe(
      "conductor 1.1.0 (this command): up to date with 1.1.0, a release inside doctor's own 7-day window; " +
        'the newest release past it is 1.0.0. ' +
        "1.2.0 was published less than 7 days ago and clears doctor's own window at 2026-12-30T12:00:00.000Z."
    );
  });

  it('never passes a version newer than every published one as up to date', async () => {
    const times = { '1.0.0': daysAgo(100), '1.1.0': daysAgo(30), '1.2.0': daysAgo(2) };
    const gone = { '1.1.0': 'broken' };
    const above = await conductorAt('1.3.0', times, gone);
    expect(above.exitCode).toBe(2);
    expect(tool(above, 'conductor')).toMatchObject({
      state: 'could-not-look-up',
      failure: { reason: 'installed-version-not-published' },
    });
    expect((await conductorAt('1.3.0-rc.1', times, gone)).exitCode).toBe(0);
    expect(tool(await conductorAt('1.3.0-rc.1', times, gone), 'conductor').state).toBe('not-comparable');
  });

  // Newer than the release compared with, and not a release inside the window.
  const TIMES = { '1.0.0': daysAgo(100), '1.1.0': daysAgo(30), '1.2.0': daysAgo(2) };
  const LEAVES = " 1.2.0 was published less than 7 days ago and clears doctor's own window at 2026-12-29T12:00:00.000Z.";

  it('says a newer prerelease is not comparable, and exits 0', async () => {
    const report = await conductorAt('1.2.0-rc.1', TIMES, { '1.1.0': 'broken' });
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'not-comparable',
      installed: '1.2.0-rc.1',
      published: '1.0.0',
      upgradeCommand: null,
      failure: null,
    });
    expect(line(report, 'conductor')).toBe(
      'conductor 1.2.0-rc.1 (this command), published 1.0.0: not comparable, the installed version is a prerelease.' + LEAVES
    );
  });

  it('says a newer version that is deprecated is deprecated, whatever its age, and exits 1', async () => {
    for (const age of [30, 3]) {
      const times = { ...TIMES, '1.1.0': daysAgo(age) };
      const report = await conductorAt('1.1.0', times, { '1.1.0': 'broken HOSTILE' });
      expect(report.exitCode).toBe(1);
      expect(tool(report, 'conductor')).toMatchObject({
        state: 'deprecated',
        installed: '1.1.0',
        published: '1.0.0',
        upgradeCommand: null,
        failure: null,
      });
      expect(line(report, 'conductor')).toBe(
        'conductor 1.1.0 (this command), published 1.0.0: the installed version is deprecated on npm. ' +
          "1.0.0 is older, and is the newest release past doctor's own 7-day window that is not deprecated." +
          LEAVES
      );
      expect(renderDoctorText(report) + JSON.stringify(report)).not.toContain('HOSTILE');
    }
  });

  it('says the newest published version is deprecated, not ahead, when it is the installed one', async () => {
    const report = await conductorAt('1.3.0', { '1.0.0': daysAgo(100), '1.3.0': daysAgo(30) }, { '1.3.0': 'broken' });
    expect(report.exitCode).toBe(1);
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'deprecated',
      installed: '1.3.0',
      published: '1.0.0',
      upgradeCommand: null,
      failure: null,
    });
  });

  it('says a newer version that is not published could not be compared, and exits 2', async () => {
    const report = await conductorAt('1.1.5', TIMES, { '1.1.0': 'broken' });
    expect(report.exitCode).toBe(2);
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'could-not-look-up',
      installed: '1.1.5',
      published: '1.0.0',
      failure: { reason: 'installed-version-not-published' },
    });
    expect(line(report, 'conductor')).toBe(
      'conductor 1.1.5 (this command): could not compare it with the published 1.0.0: it is newer, but it is not published.' + LEAVES
    );
  });

  it('exits 2 over a deprecated version, and 1 over a prerelease', async () => {
    const CONDUCTOR = '@vaultcompass/conductor';
    const at = (version: string, dep: Answer) =>
      doctor({
        conductor: { version, dir: tempDir() },
        fetch: registry({ [CONDUCTOR]: () => json(deprecating(CONDUCTOR, TIMES, { '1.1.0': 'broken' })), [DEP]: dep }),
      });
    expect((await at('1.1.0', () => new Response('', { status: 500 }))).exitCode).toBe(2);
    expect((await at('1.2.0-rc.1', () => json(packument(DEP, { '1.0.1': daysAgo(90) })))).exitCode).toBe(1);
  });

  it('skips a deprecated version, both as the published one and as the one inside the window', async () => {
    const report = await conductorAt(
      '1.0.0',
      { '1.0.0': daysAgo(100), '1.1.0': daysAgo(30), '1.2.0': daysAgo(3), '1.3.0': daysAgo(1) },
      { '1.1.0': 'use 1.2.0 HOSTILE', '1.3.0': 'x', '1.0.0': '' }
    );
    expect(tool(report, 'conductor')).toMatchObject({
      state: 'up-to-date',
      published: '1.0.0',
      insideWindow: { version: '1.2.0' },
    });
    expect(renderDoctorText(report) + JSON.stringify(report)).not.toContain('HOSTILE');
  });

  it.each([[true], [1], [null], [{ text: 'x' }]])('fails the lookup on a deprecated field that is not a string: %j', async (value) => {
    const report = await conductorAt('1.0.0', { '1.0.0': daysAgo(100) }, { '1.0.0': value });
    expect(tool(report, 'conductor')).toMatchObject({ state: 'could-not-look-up', failure: { reason: 'unexpected-body' } });
  });

  it('ignores a version the time map still lists after it was unpublished', async () => {
    const document = packument(DEP, { '1.0.0': daysAgo(100) });
    (document.time as Record<string, string>)['9.0.0'] = daysAgo(50);
    const report = await doctor({ fetch: registry({ [DEP]: () => json(document) }) });
    expect(tool(report, 'dep-guard').published).toBe('1.0.0');
  });
});

describe('a failed lookup is never up to date', () => {
  const good = (): Record<string, unknown> => packument(DEP, { '1.0.0': daysAgo(100) });
  const without = (key: string): Record<string, unknown> => {
    const document = good();
    delete document[key];
    return document;
  };
  const dnsFailure = Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'), { code: 'ENOTFOUND' }),
  });
  const hostile = '1.0.1\u001b[31m';
  const CLOCK = 'the clock of this machine and the times from the registry do not agree';
  const withDate = (date: string): Response => new Response(JSON.stringify(good()), { status: 200, headers: { date } });
  const dated = (time: number): Response => withDate(new Date(time).toUTCString());

  it('goes on when the Date header is within a day of this clock, missing, or no date', async () => {
    for (const answer of [() => dated(NOW - DAY), () => dated(NOW + DAY), () => json(good()), () => withDate('HOSTILE')]) {
      const report = await doctor({ fetch: registry({ [DEP]: answer }) });
      expect(tool(report, 'dep-guard').state).toBe('up-to-date');
      expect(renderDoctorText(report)).not.toContain('HOSTILE');
    }
  });

  const cases: Array<[string, Answer, string, string]> = [
    ['a DNS failure', () => Promise.reject(dnsFailure), 'unreachable', 'the registry could not be reached (ENOTFOUND)'],
    ['a rejection with a hostile message', () => Promise.reject(new Error(hostile)), 'unreachable', 'the registry could not be reached'],
    ['a 404', () => new Response('{}', { status: 404 }), 'bad-status', 'the registry answered with HTTP status 404'],
    ['a 500', () => new Response('{}', { status: 500 }), 'bad-status', 'the registry answered with HTTP status 500'],
    ['a page that is not JSON', () => new Response('<html>', { status: 200 }), 'unexpected-body', 'the answer was not the registry document expected'],
    ['JSON null', () => json(null), 'unexpected-body', 'the answer was not the registry document expected'],
    ['a document for another package', () => json({ ...good(), name: 'other' }), 'unexpected-body', 'the answer was not the registry document expected'],
    ['no versions', () => json(without('versions')), 'unexpected-body', 'the answer was not the registry document expected'],
    ['an empty versions map', () => json({ ...good(), versions: {} }), 'no-version-old-enough', 'no published version is both at least 7 days old and not deprecated'],
    ['no time map', () => json(without('time')), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a version missing from the time map', () => json({ ...good(), time: {} }), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a publish time that is not an ISO date', () => json(packument(DEP, { '1.0.0': `2020-01-01 ${hostile}` })), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a publish time that is no real date', () => json(packument(DEP, { '1.0.0': '2020-02-31T00:00:00.000Z' })), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a version that is not semver', () => json(packument(DEP, { '1.0.0': daysAgo(100), [hostile]: daysAgo(90) })), 'invalid-version', 'the answer lists a version that is not a semantic version'],
    ['only versions inside the window', () => json(packument(DEP, { '1.0.0': daysAgo(3) })), 'no-version-old-enough', 'no published version is both at least 7 days old and not deprecated'],
    ['only deprecated versions', () => json(deprecating(DEP, { '1.0.0': daysAgo(90) }, { '1.0.0': 'x' })), 'no-version-old-enough', 'no published version is both at least 7 days old and not deprecated'],
    ['a version entry that is not an object', () => json({ ...good(), versions: { '1.0.0': 'x' } }), 'unexpected-body', 'the answer was not the registry document expected'],
    ['a publish time later than now', () => json(packument(DEP, { '1.0.0': daysAgo(100), '0.9.0': new Date(NOW + 1).toISOString() })), 'clock-or-registry-time-wrong', CLOCK],
    ['a Date header more than a day behind this clock', () => dated(NOW - DAY - 1000), 'clock-or-registry-time-wrong', CLOCK],
    ['a Date header more than a day ahead of this clock', () => dated(NOW + DAY + 1000), 'clock-or-registry-time-wrong', CLOCK],
    ['a body over the size cap', () => new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1), { status: 200 }), 'too-large', 'the answer was larger than conductor reads'],
  ];

  it.each(cases)('%s', async (_name, answer, reason, detail) => {
    const report = await doctor({ fetch: registry({ [DEP]: answer }) });
    expect(report.exitCode).toBe(2);
    expect(tool(report, 'dep-guard')).toMatchObject({
      state: 'could-not-look-up',
      installed: '1.0.0',
      published: null,
      publishedAt: null,
      upgradeCommand: null,
      failure: { reason, detail },
    });
    // Each tool fails alone.
    for (const name of ['conductor', 'vault-guard', 'intent-guard']) {
      expect(tool(report, name).state).toBe('up-to-date');
    }
    const text = renderDoctorText(report);
    expect(text).toContain(`dep-guard 1.0.0 (PATH): could not look up the published version: ${detail}.`);
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
    expect(JSON.stringify(report)).not.toContain('[31m');
  });

  it('names the version inside the window when no version is old enough', async () => {
    const report = await doctor({ fetch: registry({ [DEP]: () => json(packument(DEP, { '1.0.0': daysAgo(3) })) }) });
    expect(tool(report, 'dep-guard').insideWindow).toEqual({
      version: '1.0.0',
      publishedAt: daysAgo(3),
      clearsAt: '2026-12-28T12:00:00.000Z',
    });
  });

  it('gives up on a registry that never answers, and on a body that never ends', async () => {
    const stalled = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new Uint8Array([123])) });
    const report = await doctor({
      lookupTimeoutMs: 50,
      fetch: registry({
        [DEP]: () => new Promise<Response>(() => undefined),
        '@vaultcompass/vault-guard': () => new Response(stalled, { status: 200 }),
      }),
    });
    for (const name of ['dep-guard', 'vault-guard']) {
      expect(tool(report, name)).toMatchObject({ state: 'could-not-look-up', failure: { reason: 'timed-out' } });
    }
    expect(tool(report, 'conductor').state).toBe('up-to-date');
    expect(report.exitCode).toBe(2);
  });

  it('aborts every request it is done with: answered, refused, or timed out', async () => {
    const signals: AbortSignal[] = [];
    const inner = registry({
      [DEP]: () => new Response('', { status: 500 }),
      '@vaultcompass/vault-guard': () => new Promise<Response>(() => undefined),
    });
    await doctor({
      lookupTimeoutMs: 50,
      fetch: (url, init) => {
        expect(init.signal.aborted).toBe(false);
        signals.push(init.signal);
        return inner(url, init);
      },
    });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true, true]);
  });

  it('stops reading at the size cap, long before the end of the body', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        sent += 1;
        if (sent > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const report = await doctor({ fetch: registry({ [DEP]: () => new Response(endless, { status: 200 }) }) });
    expect(tool(report, 'dep-guard').failure?.reason).toBe('too-large');
    // The cap, the chunk that crossed it, and what the stream queues ahead.
    expect(sent).toBeLessThanOrEqual(MAX_RESPONSE_BYTES / chunk.byteLength + 3);
  });

  it('exits 2 over 1, and a tool that is not installed keeps that state when its lookup failed', async () => {
    const report = await doctor({
      pathValue: binWith({ 'dep-guard': '0.1.0', 'vault-guard': '1.0.0' }),
      fetch: registry({ '@vaultcompass/intent-guard': () => new Response('', { status: 503 }) }),
    });
    expect(tool(report, 'dep-guard').state).toBe('behind');
    expect(tool(report, 'intent-guard')).toMatchObject({ state: 'not-installed', failure: { reason: 'bad-status' } });
    expect(line(report, 'intent-guard')).toBe(
      'intent-guard: not installed. Could not look up the published version: the registry answered with HTTP status 503.'
    );
    expect(report.exitCode).toBe(2);
  });
});

describe('what the lookup sends', () => {
  it('is one GET per package name, with two fixed headers and nothing else', async () => {
    const seen: Array<{ url: string; init: Record<string, unknown> }> = [];
    const inner = registry();
    const recording: FetchLike = (url, init) => {
      seen.push({ url, init: { ...init } });
      return inner(url, init);
    };
    await doctor({ fetch: recording });
    expect(seen.map((each) => each.url)).toEqual(URLS);
    for (const { init } of seen) {
      const { signal, ...rest } = init;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(rest).toEqual({
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'conductor' },
        redirect: 'error',
        credentials: 'omit',
      });
    }
  });
});

/** A preload that replaces fetch: logs each call to `log`, and answers from `documents` by URL. */
function preload(dir: string, log: string, documents: Record<string, unknown>): string {
  const file = path.join(dir, 'preload.mjs');
  writeFileSync(
    file,
    [
      "import { appendFileSync } from 'node:fs';",
      `const documents = ${JSON.stringify(documents)};`,
      'globalThis.fetch = async (url, init) => {',
      `  appendFileSync(${JSON.stringify(log)}, JSON.stringify([url, init.headers]) + '\\n');`,
      '  return url in documents',
      '    ? new Response(JSON.stringify(documents[url]))',
      "    : new Response('', { status: 404 });",
      '};',
      '',
    ].join('\n')
  );
  return pathToFileURL(file).href;
}

function gitRepo(): string {
  const repo = tempDir();
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo });
  return repo;
}

function runCli(cwd: string, args: string[], pathValue: string, nodeArgs: string[] = [], cli = CLI) {
  shimGit(pathValue);
  return spawnCli(cwd, args, pathValue, nodeArgs, cli);
}

/** runCli with whatever git `pathValue` holds, none included. */
function spawnCli(cwd: string, args: string[], pathValue: string, nodeArgs: string[] = [], cli = CLI) {
  const result = spawnSync(process.execPath, [...nodeArgs, cli, ...args], { cwd, encoding: 'utf8', env: childEnv(pathValue) });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Every path under a directory with its size, for a before and after comparison. */
function tree(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).sort().map((each) => `${each} ${statSync(path.join(dir, each)).size}`);
}

const CLI_VERSION = (JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;

function documentsAt(gateVersion: string, count = 4): Record<string, unknown> {
  const versions = [CLI_VERSION, gateVersion, gateVersion, gateVersion];
  return Object.fromEntries(
    URLS.slice(0, count).map((url, index) => [
      url,
      packument(PACKAGES[index]!, { [versions[index]!]: '2020-01-01T00:00:00.000Z' }),
    ])
  );
}

describe('outside a git repository', () => {
  const NO_POLICY =
    'No policy was read: this directory is not inside a git repository. So no gate is known to be enabled.';
  const EXTERNAL = { gitleaks: '8.30.1', 'osv-scanner': 'osv-scanner version: 2.3.8' };

  /** The three family gates at 1.0.0 (or as given) and the two external tools, as each prints its version. */
  function allFive(family: Record<string, string> = ALL_AT_1): string {
    const bin = binWith(family);
    stubGate(bin, 'gitleaks', { versionSubcommand: true, versionLine: EXTERNAL.gitleaks });
    stubGate(bin, 'osv-scanner', { versionLine: EXTERNAL['osv-scanner'] });
    return bin;
  }

  const outside = (overrides: Partial<DoctorOptions> = {}): Promise<DoctorReport> =>
    doctor({ policyNotRead: 'not-a-git-repository', pathValue: allFive(), ...overrides });

  it('says no policy was read, compares the three gates on PATH, lists the two external tools, and exits 0', async () => {
    const report = await outside();
    expect(report.exitCode).toBe(0);
    expect(renderDoctorText(report)).toBe(
      [
        NO_POLICY,
        'conductor 1.0.0 (this command), published 1.0.0: up to date.',
        'dep-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        'vault-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        'intent-guard 1.0.0 (PATH), published 1.0.0: up to date.',
        'gitleaks 8.30.1 (PATH): found, not compared with a published version.',
        'osv-scanner 2.3.8 (PATH): found, not compared with a published version.',
        WINDOW_NOTE,
        '',
      ].join('\n')
    );
    expect(report.policyNotRead?.reason).toBe('not-a-git-repository');
    expect(report.externalTools).toEqual([
      { tool: 'gitleaks', found: true, version: '8.30.1' },
      { tool: 'osv-scanner', found: true, version: '2.3.8' },
    ]);
  });

  it('exits 0 with none of the five installed, and says so for each', async () => {
    const report = await outside({ pathValue: tempDir() });
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'dep-guard')).toMatchObject({ state: 'not-installed', source: null, failure: null });
    expect(line(report, 'dep-guard')).toBe(
      'dep-guard: not installed, published 1.0.0. Install: npm install -g @vaultcompass/dep-guard@1.0.0'
    );
    expect(line(report, 'gitleaks')).toBe('gitleaks: not found on PATH.');
    expect(line(report, 'osv-scanner')).toBe('osv-scanner: not found on PATH.');
    expect(report.externalTools?.map((each) => each.found)).toEqual([false, false]);
  });

  it('keeps the exit code of every state a found gate has inside a repository', async () => {
    const times = { '1.0.0': daysAgo(100), '1.1.0': daysAgo(30), '1.2.0': daysAgo(2) };
    const fetch = registry({ [DEP]: () => json(deprecating(DEP, times, { '1.1.0': 'broken' })) });
    for (const [version, state, exitCode] of [
      ['0.9.0', 'behind', 1],
      ['1.1.0', 'deprecated', 1],
      ['1.2.0', 'inside-window', 0],
      ['1.3.0', 'could-not-look-up', 2],
      ['1.2.0-rc.1', 'not-comparable', 0],
      ['1.1.5', 'could-not-look-up', 2],
    ] as const) {
      // The other two gates are there, so a repository differs in nothing else.
      const pathValue = allFive({ ...ALL_AT_1, 'dep-guard': version });
      const report = await outside({ pathValue, fetch });
      const inside = await doctor({ pathValue, fetch });
      expect(tool(report, 'dep-guard')).toMatchObject({ state, installed: version });
      expect(tool(report, 'dep-guard')).toEqual(tool(inside, 'dep-guard'));
      expect(line(report, 'dep-guard')).toBe(line(inside, 'dep-guard'));
      expect({ version, exitCode: report.exitCode }).toEqual({ version, exitCode });
      expect(inside.exitCode).toBe(exitCode);
    }
  });

  it('exits 2 for a lookup that failed, also when that gate is not installed', async () => {
    const fetch = registry({ [DEP]: () => new Response('', { status: 500 }) });
    expect((await outside({ fetch })).exitCode).toBe(2);
    const report = await outside({ fetch, pathValue: tempDir() });
    expect(tool(report, 'dep-guard')).toMatchObject({ state: 'not-installed', failure: { reason: 'bad-status' } });
    expect(report.exitCode).toBe(2);
  });

  it('lists an external tool whose version cannot be read as found, and still exits 0', async () => {
    const bin = binWith(ALL_AT_1);
    stubGate(bin, 'gitleaks', { versionSubcommand: true, versionLine: 'version is set by build process' });
    const report = await outside({ pathValue: bin });
    expect(report.externalTools?.[0]).toEqual({ tool: 'gitleaks', found: true, version: null });
    expect(line(report, 'gitleaks')).toBe('gitleaks (PATH): found, not compared with a published version.');
    expect(report.exitCode).toBe(0);
  });

  it('looks on PATH only, not in a node_modules/.bin of the directory', async () => {
    const dir = tempDir();
    const binDir = path.join(dir, 'node_modules', '.bin');
    const locals = ['dep-guard', 'gitleaks', 'osv-scanner'].map((name) =>
      recordingScript(binDir, name, 'echo 0.1.0')
    );
    // PATH holds the three family gates and neither external tool.
    const report = await outside({ repoRoot: dir, pathValue: binWith(ALL_AT_1) });
    expect(tool(report, 'dep-guard')).toMatchObject({ installed: '1.0.0', source: 'path' });
    expect(report.externalTools).toEqual([
      { tool: 'gitleaks', found: false, version: null },
      { tool: 'osv-scanner', found: false, version: null },
    ]);
    expect(locals.map((local) => local.started())).toEqual([false, false, false]);
  });

  it('adds nothing to the report inside a repository, with a policy file or without one', async () => {
    for (const repoRoot of [tempDir(), policyRepo('  secrets:\n    product: vault-guard\n')]) {
      const report = await doctor({ repoRoot, pathValue: allFive() });
      expect(Object.keys(report)).toEqual(['version', 'checkedAt', 'minimumReleaseAgeDays', 'exitCode', 'tools']);
      expect(renderDoctorText(report)).not.toMatch(/gitleaks|osv-scanner|No policy was read/);
    }
  });

  function builtDoctor(cwd: string, bin: string, args: string[] = []) {
    const dir = tempDir();
    return spawnCli(cwd, ['doctor', ...args], bin, [
      '--import',
      preload(dir, path.join(dir, 'requests'), documentsAt('1.0.0')),
    ]);
  }

  it('the built command reads no policy file from a plain directory or its parent', () => {
    const parent = tempDir();
    const plain = path.join(parent, 'plain');
    mkdirSync(plain);
    // Either file, if it were read, would end the command with exit 2.
    writeFileSync(path.join(parent, '.guardrails.yaml'), 'version: 7\n');
    writeFileSync(path.join(plain, '.guardrails.yaml'), 'version: 7\n');
    const bin = allFive();
    shimGit(bin);
    const text = builtDoctor(plain, bin);
    expect(text).toMatchObject({ status: 0, stderr: '' });
    expect(text.stdout.split('\n')[0]).toBe(NO_POLICY);
    const report = JSON.parse(builtDoctor(plain, bin, ['--format', 'json']).stdout) as DoctorReport;
    expect(Object.keys(report)).toEqual([
      'version',
      'checkedAt',
      'minimumReleaseAgeDays',
      'exitCode',
      'tools',
      'policyNotRead',
      'externalTools',
    ]);
    expect(report.policyNotRead).toEqual({
      reason: 'not-a-git-repository',
      detail: 'this directory is not inside a git repository',
    });
  });

  it('the built command still reads the policy from a directory inside a repository', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.guardrails.yaml'), 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n');
    const sub = path.join(repo, 'sub');
    mkdirSync(sub);
    const bin = allFive();
    shimGit(bin);
    const result = builtDoctor(sub, bin);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('dep-guard (not enabled in the policy): installed version not checked.');
    expect(result.stdout).not.toMatch(/gitleaks|No policy was read/);
  });

  it('the built command never says not a repository when git did not say so: it reads no policy and exits 2', () => {
    const withGit = (): string => {
      const bin = allFive();
      shimGit(bin);
      return bin;
    };
    const failing = allFive();
    recordingScript(failing, 'git', 'echo "fatal: detected dubious ownership in repository" >&2\nexit 128');
    const bare = tempDir();
    execFileSync('git', ['init', '--quiet', '--bare'], { cwd: bare });
    const broken = tempDir();
    writeFileSync(path.join(broken, '.git'), 'gitdir: gone\n');
    const COULD_NOT_TELL = 'git could not say whether this directory is inside a repository';
    for (const [cwd, bin, reason, detail] of [
      [tempDir(), failing, 'git-could-not-tell', COULD_NOT_TELL],
      [broken, withGit(), 'git-could-not-tell', COULD_NOT_TELL],
      [bare, withGit(), 'git-directory', 'this is a git directory, not a working tree'],
      [tempDir(), allFive(), 'git-not-found', 'git is not on PATH, so whether this directory is inside a repository is not known'],
    ] as const) {
      writeFileSync(path.join(cwd, '.guardrails.yaml'), 'version: 7\n');
      const text = builtDoctor(cwd, bin);
      expect(text.stdout.split('\n')[0]).toBe(`No policy was read: ${detail}. So no gate is known to be enabled.`);
      expect(text.stdout).toContain('dep-guard 1.0.0 (PATH), published 1.0.0: up to date.');
      expect(text).toMatchObject({ status: 2, stderr: '' });
      const report = JSON.parse(builtDoctor(cwd, bin, ['--format', 'json']).stdout) as DoctorReport;
      expect(report).toMatchObject({ exitCode: 2, policyNotRead: { reason, detail } });
    }
  });

  it('the built command says git could not tell for a .git entry git does not take for a repository', () => {
    // A .git directory with no HEAD, here and in a parent: git says "not a git repository" for both.
    const here = tempDir();
    mkdirSync(path.join(here, '.git'));
    const parent = tempDir();
    mkdirSync(path.join(parent, '.git'));
    const below = path.join(parent, 'sub', 'deeper');
    mkdirSync(below, { recursive: true });
    const bin = allFive();
    shimGit(bin);
    const detail = 'git could not say whether this directory is inside a repository';
    for (const [cwd, root] of [
      [here, here],
      [below, parent],
    ] as const) {
      // Either file, if it were read, would replace the report with a parse error.
      writeFileSync(path.join(cwd, '.guardrails.yaml'), 'version: 7\n');
      writeFileSync(path.join(root, '.guardrails.yaml'), 'version: 7\n');
      const text = builtDoctor(cwd, bin);
      expect(text).toMatchObject({ status: 2, stderr: '' });
      expect(text.stdout.split('\n')[0]).toBe(`No policy was read: ${detail}. So no gate is known to be enabled.`);
      const report = JSON.parse(builtDoctor(cwd, bin, ['--format', 'json']).stdout) as DoctorReport;
      expect(report).toMatchObject({ exitCode: 2, policyNotRead: { reason: 'git-could-not-tell', detail } });
    }
  });
});

describe('the built command', () => {
  it('prints the text report, exits 0, 1 and 2, asks for four names and writes nothing', () => {
    for (const [documents, status, words] of [
      [documentsAt('1.0.0'), 0, 'dep-guard 1.0.0 (PATH), published 1.0.0: up to date.'],
      [documentsAt('1.0.1'), 1, 'dep-guard 1.0.0 (PATH), published 1.0.1: behind.'],
      [documentsAt('1.0.1', 3), 2, 'intent-guard 1.0.0 (PATH): could not look up the published version'],
    ] as const) {
      const repo = gitRepo();
      const outside = tempDir();
      const log = path.join(outside, 'requests');
      const bin = binWith(ALL_AT_1);
      const before = tree(repo);
      const result = runCli(repo, ['doctor'], bin, ['--import', preload(outside, log, documents)]);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(status);
      expect(result.stdout).toContain(words);
      // One line per tool, and the line about the window.
      expect(result.stdout.trimEnd().split('\n')).toHaveLength(5);
      expect(readFileSync(log, 'utf8').trimEnd().split('\n').map((each) => JSON.parse(each) as unknown)).toEqual(
        URLS.map((url) => [url, { accept: 'application/json', 'user-agent': 'conductor' }])
      );
      expect(tree(repo)).toEqual(before);
    }
  });

  it('prints one JSON object with --format json, carrying the exit code', () => {
    const outside = tempDir();
    const result = runCli(gitRepo(), ['doctor', '--format', 'json'], binWith(ALL_AT_1), [
      '--import',
      preload(outside, path.join(outside, 'requests'), documentsAt('1.0.1')),
    ]);
    const report = JSON.parse(result.stdout) as DoctorReport;
    expect(Object.keys(report)).toEqual(['version', 'checkedAt', 'minimumReleaseAgeDays', 'exitCode', 'tools']);
    expect(report).toMatchObject({ version: 1, minimumReleaseAgeDays: 7, exitCode: 1 });
    expect(report.tools.map((each) => each.tool)).toEqual(['conductor', 'dep-guard', 'vault-guard', 'intent-guard']);
    expect(result.status).toBe(1);
  });

  it('exits 2 with one line and asks nothing for a bad --format and for a bad policy', () => {
    const badPolicy = gitRepo();
    writeFileSync(path.join(badPolicy, '.guardrails.yaml'), 'version: 7\n');
    for (const [cwd, args, words] of [
      [gitRepo(), ['doctor', '--format', 'sarif'], '--format must be "text" or "json", got "sarif".'],
      [badPolicy, ['doctor'], '.guardrails.yaml'],
    ] as const) {
      const outside = tempDir();
      const log = path.join(outside, 'requests');
      const result = runCli(cwd, [...args], binWith(ALL_AT_1), ['--import', preload(outside, log, {})]);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(words);
      expect(result.stderr).not.toMatch(/^\s+at\s/m);
      expect(existsSync(log)).toBe(false);
    }
  });

  it('leaves run and init as they are with the lookup modules removed, and neither ever calls fetch', () => {
    // A copy of the build without doctor.js and registry.js: a run that could
    // reach either would fail to load it.
    const copy = tempDir();
    cpSync(path.join(ROOT, 'dist'), path.join(copy, 'dist'), { recursive: true });
    cpSync(path.join(ROOT, 'schema'), path.join(copy, 'schema'), { recursive: true });
    cpSync(path.join(ROOT, 'package.json'), path.join(copy, 'package.json'));
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
    rmSync(path.join(copy, 'dist', 'doctor.js'));
    rmSync(path.join(copy, 'dist', 'registry.js'));

    const repo = gitRepo();
    writeFileSync(
      path.join(repo, '.guardrails.yaml'),
      'version: 1\ngates:\n  dependencies:\n    product: dep-guard\n  secrets:\n    product: vault-guard\n  intent:\n    product: intent-guard\n'
    );
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD });
    const outside = tempDir();
    const log = path.join(outside, 'requests');
    const nodeArgs = ['--import', preload(outside, log, {})];
    const steady = (result: ReturnType<typeof runCli>) =>
      JSON.stringify(result).replace(/\b\d+(?:\.\d+)? ?m?s\b/g, 'TIME');
    for (const args of [
      ['run'],
      ['run', '--verbose'],
      ['run', '--format', 'sarif'],
      ['run', '--staged', '--stage', 'commit'],
      ['run', '--help'],
      ['init', '--dry-run'],
    ]) {
      const whole = runCli(repo, args, bin, nodeArgs);
      const stripped = runCli(repo, args, bin, nodeArgs, path.join(copy, 'dist', 'cli.js'));
      expect(steady(stripped)).toBe(steady(whole));
      expect(whole.status).toBe(0);
    }
    expect(existsSync(log)).toBe(false);
    // And the copy really is missing them.
    expect(runCli(repo, ['doctor'], bin, nodeArgs, path.join(copy, 'dist', 'cli.js')).status).toBe(2);
  });
});
