import { afterEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DOCTOR_STATES } from '../src/doctor.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import { CLEAN_DEP_GUARD, CLEAN_INTENT_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

// The doctor command through the built CLI, and the boundary that keeps the
// registry lookup out of every other command. Which source file may import
// what is in tests/doctor-import-graph.test.ts.
//
// NO TEST HERE REACHES A NETWORK. The spawned CLI is started with a preload
// module that replaces the global fetch with one that answers from a file
// and logs what it was asked, so the real command line, the real fetch
// wrapper and the real printing are exercised against a registry that is a
// JSON file in a scratch directory.

const CONDUCTOR_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONDUCTOR_CLI = path.join(CONDUCTOR_ROOT, 'dist', 'cli.js');
const SRC = path.join(CONDUCTOR_ROOT, 'src');
const OWN_VERSION = (JSON.parse(readFileSync(path.join(CONDUCTOR_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-doctor-cli-')));
  temps.push(dir);
  return dir;
}

const PRELOAD = [
  "import { appendFileSync, readFileSync } from 'node:fs';",
  'const answers = JSON.parse(readFileSync(process.env.DOCTOR_FAKE_REGISTRY, "utf8"));',
  'globalThis.fetch = async (...args) => {',
  '  const [url, init] = args;',
  '  appendFileSync(process.env.DOCTOR_FAKE_LOG, JSON.stringify({',
  '    url: String(url), argCount: args.length, initKeys: Object.keys(init ?? {}).sort(), redirect: init?.redirect ?? null,',
  '  }) + "\\n");',
  '  const answer = answers[String(url)];',
  '  if (answer === undefined) { throw new TypeError("fetch failed"); }',
  '  return new Response(answer.body, { status: answer.status });',
  '};',
  '',
].join('\n');

const DAY = 24 * 60 * 60 * 1000;

function packageDocument(name: string, releases: Record<string, number>): string {
  const versions: Record<string, unknown> = {};
  const time: Record<string, string> = {};
  for (const [version, ageDays] of Object.entries(releases)) {
    versions[version] = { name, version };
    time[version] = new Date(Date.now() - ageDays * DAY).toISOString();
  }
  return JSON.stringify({ name, versions, time });
}

interface FakeRegistry {
  env: Record<string, string>;
  requests: () => Array<{ url: string; argCount: number; initKeys: string[]; redirect: string | null }>;
}

/** A registry that is a file: short package name to its releases (version to age in days), or a status. */
function fakeRegistry(shelves: Record<string, Record<string, number> | { status: number }>): FakeRegistry {
  const dir = tempDir();
  const answers: Record<string, { status: number; body: string }> = {};
  for (const [short, shelf] of Object.entries(shelves)) {
    const name = '@vaultcompass/' + short;
    answers['https://registry.npmjs.org/@vaultcompass%2f' + short] =
      typeof shelf.status === 'number'
        ? { status: shelf.status, body: 'unavailable' }
        : { status: 200, body: packageDocument(name, shelf as Record<string, number>) };
  }
  const preload = path.join(dir, 'fake-fetch.mjs');
  const registryFile = path.join(dir, 'registry.json');
  const log = path.join(dir, 'requests.log');
  writeFileSync(preload, PRELOAD);
  writeFileSync(registryFile, JSON.stringify(answers));
  writeFileSync(log, '');
  return {
    env: {
      NODE_OPTIONS: '--import=' + pathToFileURL(preload).href,
      DOCTOR_FAKE_REGISTRY: registryFile,
      DOCTOR_FAKE_LOG: log,
    },
    requests: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as { url: string; argCount: number; initKeys: string[]; redirect: string | null }),
  };
}

function runCli(cwd: string, args: string[], pathValue: string, env: Record<string, string> = {}, git = true, cli = CONDUCTOR_CLI) {
  // run and init need git to find the repository root. doctor must not
  // start it, and the tests that hold that pass git = false, so the only
  // git on PATH is the marker program the test placed.
  if (git) {
    shimGit(pathValue);
  }
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    // NODE_OPTIONS is replaced, never inherited: the jest run's own value
    // has nothing to say to the CLI, and a run with no fake registry must
    // not carry one.
    env: { ...childEnv(pathValue), NODE_OPTIONS: '', ...env },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function repo(files: Record<string, string> = {}): string {
  const dir = tempDir();
  spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
}

const EVERYTHING_CURRENT = {
  conductor: { [OWN_VERSION]: 30 },
  'dep-guard': { '2.0.0': 30 },
  'vault-guard': { '2.0.0': 30 },
  'intent-guard': { '2.0.0': 30 },
};

function allGates(binDir: string, version = '2.0.0'): string {
  for (const gate of ['dep-guard', 'vault-guard', 'intent-guard']) {
    stubGate(binDir, gate, { version });
  }
  return binDir;
}

/** A program that records that it was started, then answers like a gate asked its version. */
function markerProgram(file: string, marker: string, version: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, ['#!/bin/sh', 'echo started >> ' + JSON.stringify(marker), 'echo ' + JSON.stringify(version), ''].join('\n'));
  chmodSync(file, 0o755);
  return file;
}

/**
 * A gate installed in a repository's node_modules the way npm lays it out:
 * a package with a package.json, and a link to its program in .bin. The
 * program writes to the marker when started, which doctor must never cause.
 */
function installLocal(dir: string, gate: string, version: string, marker: string): void {
  const packageDir = path.join(dir, 'node_modules', '@vaultcompass', gate);
  const program = markerProgram(path.join(packageDir, 'dist', 'cli.js'), marker, '9.9.9');
  writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@vaultcompass/' + gate, version }));
  mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  symlinkSync(program, path.join(dir, 'node_modules', '.bin', gate));
}

const STACK_FRAME = /^\s+at\s+\S+/m;

describe('the registry lookup is reachable from the doctor command only', () => {
  const sources = readdirSync(SRC)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({ file, text: readFileSync(path.join(SRC, file), 'utf8') }));

  it('no source file loads a module any other way: no require call and no createRequire', () => {
    const loading = sources.filter(({ text }) => /\brequire\s*\(|\bcreateRequire\b|\bprocess\.binding\b|\bimport\.meta\.resolve\b/.test(text)).map(({ file }) => file);

    expect(loading).toEqual([]);
  });

  it('a run and an init make no request, through the built CLI', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    const dir = repo({ '.guardrails.yaml': ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', ''].join('\n') });

    const run = runCli(dir, ['run'], bin, fake.env);
    const init = runCli(repo(), ['init', '--dry-run'], bin, fake.env);
    const help = runCli(dir, ['--help'], bin, fake.env);

    expect(run.status).toBe(0);
    expect(init.status).toBe(0);
    expect(help.status).toBe(0);
    expect(fake.requests()).toEqual([]);
    // The preload was live for those three: the same environment, on the
    // doctor command, is asked for conductor and the one enabled gate.
    runCli(dir, ['doctor'], bin, fake.env);
    expect(fake.requests()).toHaveLength(2);
  });

  it('leaves run and init as they are with the lookup modules removed, and neither ever calls fetch', () => {
    // A copy of the build without doctor.js and registry-lookup.js: a run
    // that could reach either would fail to load it.
    const copy = tempDir();
    cpSync(path.join(CONDUCTOR_ROOT, 'dist'), path.join(copy, 'dist'), { recursive: true });
    cpSync(path.join(CONDUCTOR_ROOT, 'schema'), path.join(copy, 'schema'), { recursive: true });
    cpSync(path.join(CONDUCTOR_ROOT, 'package.json'), path.join(copy, 'package.json'));
    symlinkSync(path.join(CONDUCTOR_ROOT, 'node_modules'), path.join(copy, 'node_modules'));
    rmSync(path.join(copy, 'dist', 'doctor.js'));
    rmSync(path.join(copy, 'dist', 'registry-lookup.js'));
    const stripped = path.join(copy, 'dist', 'cli.js');

    const dir = repo({
      '.guardrails.yaml': [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '  intent:',
        '    product: intent-guard',
        '',
      ].join('\n'),
    });
    const bin = tempDir();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    stubGate(bin, 'intent-guard', { stdout: CLEAN_INTENT_GUARD });
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const steady = (result: ReturnType<typeof runCli>): string => JSON.stringify(result).replace(/\b\d+(?:\.\d+)? ?m?s\b/g, 'TIME');
    for (const args of [
      ['run'],
      ['run', '--verbose'],
      ['run', '--format', 'sarif'],
      ['run', '--staged', '--stage', 'commit'],
      ['run', '--help'],
      ['init', '--dry-run'],
    ]) {
      const whole = runCli(dir, args, bin, fake.env);
      expect(steady(runCli(dir, args, bin, fake.env, true, stripped))).toBe(steady(whole));
      expect(whole.status).toBe(0);
    }
    expect(fake.requests()).toEqual([]);
    // And the copy really is missing them.
    expect(runCli(dir, ['doctor'], bin, fake.env, true, stripped).status).toBe(2);
  });
});

describe('conductor doctor through the CLI', () => {
  it('is listed by --help, and its own --help names its options, what it sends and the exit codes', () => {
    const top = runCli(tempDir(), ['--help'], tempDir());
    const own = runCli(tempDir(), ['doctor', '--help'], tempDir());

    expect(top.status).toBe(0);
    expect(top.stdout).toMatch(/^\s+doctor \[options\]/m);
    expect(own.status).toBe(0);
    expect(own.stderr).toBe('');
    for (const expected of [
      "not dep-guard's minAgeDays setting",
      '--json',
      '--run-policy-commands',
      '--project <dir>',
      'registry.npmjs.org',
      'What it runs: a gate binary found on PATH outside the repository, with',
      'not run unless --run-policy-commands is passed',
      'policy-command-not-run',
      'Exit codes:',
      'Examples:',
      'conductor doctor --json',
    ]) {
      expect(own.stdout).toContain(expected);
    }
    expect(own.stdout).not.toContain('--min-age-days');
    // Every state the report can print is in the help.
    for (const state of DOCTOR_STATES) {
      expect(own.stdout).toContain(state);
    }
  });

  it('prints one line per package and exits 0 when everything is current', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = allGates(tempDir());

    const result = runCli(repo(), ['doctor'], bin, fake.env);

    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(
      [
        'conductor doctor: "published" is the newest release at least 7 days old on registry.npmjs.org; prereleases and deprecated versions are not counted.',
        'conductor ' + OWN_VERSION + ' (this command, a build directory), published ' + OWN_VERSION + ': current.',
        'dep-guard 2.0.0 (PATH), published 2.0.0: current.',
        'vault-guard 2.0.0 (PATH), published 2.0.0: current.',
        'intent-guard 2.0.0 (PATH), published 2.0.0: current.',
        'conductor doctor: 4 current.',
        "Published means on npm for at least 7 days: that is doctor's own window, not dep-guard's minAgeDays setting.",
        '',
      ].join('\n')
    );
    expect(result.status).toBe(0);
  });

  it('sends four requests: each fixed URL once, with the signal and redirect: error and nothing else', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const dir = repo({ 'pnpm-lock.yaml': '' });
    installLocal(dir, 'dep-guard', '1.2.3', path.join(tempDir(), 'started.log'));

    runCli(dir, ['doctor'], allGates(tempDir()), fake.env);

    const requests = fake.requests();
    expect(requests.map((each) => each.url).sort()).toEqual([
      'https://registry.npmjs.org/@vaultcompass%2fconductor',
      'https://registry.npmjs.org/@vaultcompass%2fdep-guard',
      'https://registry.npmjs.org/@vaultcompass%2fintent-guard',
      'https://registry.npmjs.org/@vaultcompass%2fvault-guard',
    ]);
    for (const request of requests) {
      expect(request).toMatchObject({ argCount: 2, initKeys: ['redirect', 'signal'], redirect: 'error' });
    }
  });

  it('exits 1 with the upgrade command when a gate is behind, and writes nothing into the repository', () => {
    const fake = fakeRegistry({ ...EVERYTHING_CURRENT, 'dep-guard': { '2.0.0': 30, '2.10.0': 20, '2.11.0': 1 } });
    const dir = repo({ 'pnpm-lock.yaml': '' });
    const marker = path.join(tempDir(), 'started.log');
    installLocal(dir, 'dep-guard', '2.9.0', marker);
    const before = readdirSync(dir).sort();

    const result = runCli(dir, ['doctor'], allGates(tempDir()), fake.env);

    // The version is the one in the package's package.json; the program in
    // node_modules, which would have answered 9.9.9, was never started.
    expect(existsSync(marker)).toBe(false);
    expect(result.stdout).toContain(
      'dep-guard 2.9.0 (node_modules/.bin), published 2.10.0: behind. Upgrade: pnpm add -D @vaultcompass/dep-guard@2.10.0 Newer: 2.11.0, published 1 day ago, is younger than 7 days and is not recommended yet.'
    );
    expect(result.status).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(existsSync(path.join(dir, '.guardrails'))).toBe(false);
  });

  it('exits 2 when a lookup fails, with the other lines intact and no stack', () => {
    const fake = fakeRegistry({ conductor: { [OWN_VERSION]: 30 }, 'dep-guard': { status: 503 }, 'vault-guard': { '2.0.0': 30 } });

    const result = runCli(repo(), ['doctor'], allGates(tempDir()), fake.env);

    expect(result.stdout).toContain('dep-guard 2.0.0 (PATH): lookup-failed (the registry answered 503).');
    expect(result.stdout).toContain('vault-guard 2.0.0 (PATH), published 2.0.0: current.');
    expect(result.stdout).toContain('intent-guard 2.0.0 (PATH): lookup-failed (the registry could not be reached).');
    expect(result.stdout).toContain('conductor doctor: 2 current, 2 lookup-failed.');
    expect(result.stdout + result.stderr).not.toMatch(STACK_FRAME);
    expect(result.status).toBe(2);
  });

  it('does not run a program the policy names, and runs it under --run-policy-commands', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = allGates(tempDir());
    const marker = path.join(tempDir(), 'started.log');
    const dir = repo();
    const command = markerProgram(path.join(dir, 'tools', 'dep-guard'), marker, '1.5.0');
    writeFileSync(
      path.join(dir, '.guardrails.yaml'),
      ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', '    command: ' + command, '  secrets:', '    product: vault-guard', ''].join('\n')
    );

    const byDefault = runCli(dir, ['doctor'], bin, fake.env);

    expect(byDefault.stdout).toContain(
      'dep-guard (the policy command), published 2.0.0: policy-command-not-run. .guardrails.yaml names a command for it, and doctor does not run a program the repository names. Pass --run-policy-commands to run it with --version.'
    );
    expect(byDefault.stdout).toContain('intent-guard: disabled.');
    expect(byDefault.stdout).toContain('conductor doctor: 2 current, 1 disabled, 1 policy-command-not-run.');
    expect(byDefault.status).toBe(0);
    expect(existsSync(marker)).toBe(false);

    const asked = runCli(dir, ['doctor', '--run-policy-commands'], bin, fake.env);

    expect(asked.stdout).toContain('dep-guard 1.5.0 (the policy command), published 2.0.0: behind. No upgrade command:');
    expect(asked.status).toBe(1);
    expect(existsSync(marker)).toBe(true);
  });

  it('starts no git: a git program the checkout placed on PATH is never run, and the root is still found', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = allGates(tempDir());
    const marker = path.join(tempDir(), 'started.log');
    const dir = repo({ 'pnpm-lock.yaml': '' });
    installLocal(dir, 'dep-guard', '2.0.0', marker);
    // A git in every place a PATH lookup from inside the checkout could
    // reach: its node_modules/.bin, its top level, and a subdirectory.
    markerProgram(path.join(dir, 'node_modules', '.bin', 'git'), marker, 'git version 9.9.9');
    markerProgram(path.join(dir, 'git'), marker, 'git version 9.9.9');
    markerProgram(path.join(dir, 'sub', 'git'), marker, 'git version 9.9.9');
    const pathValue = ['', '.', 'node_modules/.bin', path.join(dir, 'node_modules', '.bin'), dir, bin].join(path.delimiter);

    for (const cwd of [dir, path.join(dir, 'sub')]) {
      const result = runCli(cwd, ['doctor'], pathValue, fake.env, false);

      // The root was found (the gate in the checkout's node_modules is the
      // one reported) with no git on PATH but the marker ones.
      expect(result.stdout).toContain('dep-guard 2.0.0 (node_modules/.bin), published 2.0.0: current.');
      expect(result.stdout).toContain('conductor doctor: 4 current.');
      expect(result.stdout).not.toContain('No policy was read');
      expect(result.status).toBe(0);
    }
    const viaProject = runCli(tempDir(), ['doctor', '--project', path.join(dir, 'sub')], pathValue, fake.env, false);
    expect(viaProject.stdout).toContain('dep-guard 2.0.0 (node_modules/.bin), published 2.0.0: current.');
    expect(existsSync(marker)).toBe(false);
  });

  it('is not moved by a .git/config that names another work tree', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = allGates(tempDir());
    const marker = path.join(tempDir(), 'started.log');
    const dir = repo();
    installLocal(dir, 'dep-guard', '2.0.0', marker);
    const other = tempDir();
    installLocal(other, 'dep-guard', '1.0.0', marker);
    // Written by the test's own git, before doctor runs.
    spawnSync('git', ['config', 'core.worktree', other], { cwd: dir });
    expect(readFileSync(path.join(dir, '.git', 'config'), 'utf8')).toContain('worktree');

    const result = runCli(dir, ['doctor'], bin, fake.env, false);

    expect(result.stdout).toContain('dep-guard 2.0.0 (node_modules/.bin), published 2.0.0: current.');
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('from a nested checkout, does not run a program the parent checkout holds', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { version: '2.0.0' });
    stubGate(bin, 'intent-guard', { version: '2.0.0' });
    const marker = path.join(tempDir(), 'started.log');
    const parent = repo();
    markerProgram(path.join(parent, 'tools', 'bin', 'dep-guard'), marker, '2.0.0');
    const nested = path.join(parent, 'vendor', 'nested');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, '.git'), 'gitdir: ../../.git/modules/nested\n');

    const result = runCli(nested, ['doctor'], path.join(parent, 'tools', 'bin') + path.delimiter + bin, fake.env, false);

    expect(result.stdout).toContain(
      'dep-guard (PATH), published 2.0.0: version-unknown (the copy on PATH is inside the repository, and doctor does not run a program from the repository).'
    );
    expect(result.stdout).toContain('vault-guard 2.0.0 (PATH), published 2.0.0: current.');
    expect(result.status).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it('prints a refused --project as one line of printable ASCII', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const hostile = 'no' + String.fromCharCode(27) + '[2Kwhere\nconductor doctor: 4 current.';

    const result = runCli(repo(), ['doctor', '--project', hostile], allGates(tempDir()), fake.env);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^[\x20-\x7e]*\n$/);
    // Neither the escape character nor the line break is printed: each is a space.
    expect(result.stderr).toContain('conductor: --project no [2Kwhere conductor doctor: 4 current.: not a directory (resolved to ');
    expect(result.stderr.split('\n')).toHaveLength(2);
    expect(fake.requests()).toEqual([]);
  });

  it('prints one line of JSON under --json, with the exit code in it', () => {
    const fake = fakeRegistry({ ...EVERYTHING_CURRENT, 'vault-guard': { '2.1.0': 30 } });

    const result = runCli(repo(), ['doctor', '--json'], allGates(tempDir()), fake.env);

    expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
    const report = JSON.parse(result.stdout) as { schema: string; minimumReleaseAgeDays: number; exitCode: number; packages: Array<{ name: string; state: string }> };
    expect(report.schema).toBe('conductor-doctor/1');
    expect(report.minimumReleaseAgeDays).toBe(7);
    expect(report.packages.map((each) => each.name + ' ' + each.state)).toEqual([
      'conductor current',
      'dep-guard current',
      'vault-guard behind',
      'intent-guard current',
    ]);
    expect(report.exitCode).toBe(1);
    expect(result.status).toBe(1);
  });

  it('outside a repository, reads no policy file from the directory or its parent, starts no git, and works from PATH alone', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const parent = tempDir();
    const outside = path.join(parent, 'plain');
    mkdirSync(path.join(outside, 'node_modules', '.bin'), { recursive: true });
    // Either file, if it were read, would disable every gate.
    for (const dir of [parent, outside]) {
      writeFileSync(path.join(dir, '.guardrails.yaml'), ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', '    enabled: false', ''].join('\n'));
    }
    const bin = allGates(tempDir());
    const marker = path.join(tempDir(), 'started.log');
    markerProgram(path.join(bin, 'git'), marker, 'git version 9.9.9');

    const result = runCli(outside, ['doctor'], bin, fake.env, false);

    expect(result.stdout.split('\n')[0]).toBe(
      'No policy was read: this directory is not inside a git repository. So no gate is known to be enabled. The gates were looked for on PATH only, and only a program under the working directory is not run.'
    );
    expect(result.stdout).toContain('conductor doctor: 4 current.');
    expect(result.stdout).toContain('gitleaks: not found on PATH.\nosv-scanner: not found on PATH.\n');
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);

    // A gate that is not installed does not raise the exit code here, and does in a repository.
    expect(runCli(outside, ['doctor'], tempDir(), fake.env, false).status).toBe(0);
    expect(runCli(repo(), ['doctor'], tempDir(), fake.env, false).status).toBe(1);
  });

  it('refuses --min-age-days, which is no option, and a --project that is not a repository, with exit 2 and no request', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const bin = allGates(tempDir());

    const window = runCli(repo(), ['doctor', '--min-age-days', '0'], bin, fake.env);
    expect(window.stderr).toContain("unknown option '--min-age-days'");
    expect(window.stdout).toBe('');
    expect(window.status).toBe(2);
    const missing = runCli(repo(), ['doctor', '--project', path.join(tempDir(), 'nowhere')], bin, fake.env);
    expect(missing.stderr).toContain('--project');
    expect(missing.status).toBe(2);
    const unknown = runCli(repo(), ['doctor', '--install'], bin, fake.env);
    expect(unknown.status).toBe(2);
    expect(fake.requests()).toEqual([]);
  });

  it('reads --project as the repository whose gates are resolved', () => {
    const fake = fakeRegistry(EVERYTHING_CURRENT);
    const dir = repo();
    installLocal(dir, 'dep-guard', '1.0.0', path.join(tempDir(), 'started.log'));

    const result = runCli(tempDir(), ['doctor', '--project', dir], allGates(tempDir()), fake.env);

    expect(result.stdout).toContain('dep-guard 1.0.0 (node_modules/.bin), published 2.0.0: behind. Upgrade: npm install --save-dev @vaultcompass/dep-guard@2.0.0');
    expect(result.status).toBe(1);
  });
});
