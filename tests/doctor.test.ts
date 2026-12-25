// conductor doctor (issue 185): is what is installed behind what is published.
//
// NO TEST HERE TOUCHES THE NETWORK. The in-process cases inject the fetch
// function and the clock. The cases that spawn the built CLI preload a file
// that replaces globalThis.fetch before the CLI starts and logs each call.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { type DoctorOptions, type DoctorReport, type ToolReport, renderDoctorText, runDoctor } from '../src/doctor.js';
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

  it('says ahead when the installed version is newer than the published one, and exits 0', async () => {
    const report = await doctor({ conductor: { version: '1.1.0-rc.1', dir: tempDir() } });
    expect(report.exitCode).toBe(0);
    expect(tool(report, 'conductor').state).toBe('ahead');
    expect(line(report, 'conductor')).toBe('conductor 1.1.0-rc.1 (this command), published 1.0.0: ahead.');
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
      `version: 1\ngates:\n  secrets:\n    product: vault-guard\n    enabled: false\n    command: ${command}\n`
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

describe('published means at least the minimum release age old', () => {
  it('is 7 days, the default dep-guard holds dependencies to', () => {
    expect(MINIMUM_RELEASE_AGE_DAYS).toBe(7);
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
        '1.2.0 was published less than 7 days ago and clears the minimum release age at 2026-12-30T12:00:00.000Z.'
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
        '1.2.0 was published less than 7 days ago and clears the minimum release age at 2026-12-30T12:00:00.000Z. ' +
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

  it('says ahead, not up to date, for an installed version still inside the window', async () => {
    const report = await doctor({
      conductor: { version: '1.1.0', dir: tempDir() },
      fetch: registry({
        '@vaultcompass/conductor': () => json(packument('@vaultcompass/conductor', { '1.0.0': daysAgo(100), '1.1.0': daysAgo(2) })),
      }),
    });
    expect(line(report, 'conductor')).toBe(
      'conductor 1.1.0 (this command), published 1.0.0: ahead. ' +
        '1.1.0 was published less than 7 days ago and clears the minimum release age at 2026-12-29T12:00:00.000Z.'
    );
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

  const cases: Array<[string, Answer, string, string]> = [
    ['a DNS failure', () => Promise.reject(dnsFailure), 'unreachable', 'the registry could not be reached (ENOTFOUND)'],
    ['a rejection with a hostile message', () => Promise.reject(new Error(hostile)), 'unreachable', 'the registry could not be reached'],
    ['a 404', () => new Response('{}', { status: 404 }), 'bad-status', 'the registry answered with HTTP status 404'],
    ['a 500', () => new Response('{}', { status: 500 }), 'bad-status', 'the registry answered with HTTP status 500'],
    ['a page that is not JSON', () => new Response('<html>', { status: 200 }), 'unexpected-body', 'the answer was not the registry document expected'],
    ['JSON null', () => json(null), 'unexpected-body', 'the answer was not the registry document expected'],
    ['a document for another package', () => json({ ...good(), name: 'other' }), 'unexpected-body', 'the answer was not the registry document expected'],
    ['no versions', () => json(without('versions')), 'unexpected-body', 'the answer was not the registry document expected'],
    ['an empty versions map', () => json({ ...good(), versions: {} }), 'no-version-old-enough', 'no published version is at least 7 days old'],
    ['no time map', () => json(without('time')), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a version missing from the time map', () => json({ ...good(), time: {} }), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a publish time that is not an ISO date', () => json(packument(DEP, { '1.0.0': `2020-01-01 ${hostile}` })), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a publish time that is no real date', () => json(packument(DEP, { '1.0.0': '2020-02-31T00:00:00.000Z' })), 'missing-publish-time', 'the answer has no usable publish time for a version'],
    ['a version that is not semver', () => json(packument(DEP, { '1.0.0': daysAgo(100), [hostile]: daysAgo(90) })), 'invalid-version', 'the answer lists a version that is not a semantic version'],
    ['only versions inside the window', () => json(packument(DEP, { '1.0.0': daysAgo(3) })), 'no-version-old-enough', 'no published version is at least 7 days old'],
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
      expect(result.stdout.trimEnd().split('\n')).toHaveLength(4);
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

  it('exits 2 with one line and asks nothing for a bad --format, outside a repository, and for a bad policy', () => {
    const badPolicy = gitRepo();
    writeFileSync(path.join(badPolicy, '.guardrails.yaml'), 'version: 7\n');
    for (const [cwd, args, words] of [
      [gitRepo(), ['doctor', '--format', 'sarif'], '--format must be "text" or "json", got "sarif".'],
      [tempDir(), ['doctor'], 'not a git repository'],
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
