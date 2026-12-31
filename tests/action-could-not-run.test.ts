// Every way the validate and install steps can stop a run before the gates
// step, run for real: each one has to leave verdict=could-not-run and one
// step-summary line behind, and still fail. The fetch step's own cases are in
// tests/action.test.ts, beside the git fixtures they need.
//
// Each script is run the way the runner runs a `shell: bash` step (a file,
// with -eo pipefail), under the bash on PATH and under the system bash. On
// macOS the second is bash 3.2, whose EXIT trap can see status 0 after an
// unbound variable, so a trap that trusted $? would turn that failure green.

import { afterAll, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Step {
  id?: string;
  name?: string;
  run?: string;
  env?: Record<string, string>;
}
const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
  inputs: Record<string, { default?: string }>;
  outputs: Record<string, { value: string; description: string }>;
  runs: { steps: Step[] };
};
const stepOf = (id: string): Step => {
  const found = action.runs.steps.find((step) => step.id === id);
  if (found === undefined) {
    throw new Error(`no step ${id}`);
  }
  return found;
};

const SHELLS = ['bash', '/bin/bash'].filter((shell) => shell === 'bash' || existsSync(shell));

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-could-not-run-'));
  temps.push(dir);
  return dir;
}

const VERSIONS = {
  CONDUCTOR_VERSION: String(action.inputs['conductor-version'].default),
  DEP_GUARD_VERSION: String(action.inputs['dep-guard-version'].default),
  VAULT_GUARD_VERSION: String(action.inputs['vault-guard-version'].default),
  INTENT_GUARD_VERSION: String(action.inputs['intent-guard-version'].default),
};

/** How the runner's two files are handed to the step. */
type Files = 'given' | 'unset' | 'unwritable';

interface Run {
  status: number | null;
  log: string;
  output: string;
  summary: string;
}

function runStep(id: string, shell: string, env: Record<string, string | undefined>, files: Files = 'given'): Run {
  const dir = tempDir();
  const script = path.join(dir, 'step.sh');
  writeFileSync(script, stepOf(id).run ?? '');
  const output = path.join(dir, 'output.txt');
  const summary = path.join(dir, 'summary.md');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  // A directory: every append to it fails, whoever the tests run as.
  const given =
    files === 'given'
      ? { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }
      : files === 'unwritable'
        ? { GITHUB_OUTPUT: dir, GITHUB_STEP_SUMMARY: dir }
        : {};
  const merged: Record<string, string | undefined> = { PATH: process.env.PATH ?? '', ...given, ...env };
  const result = spawnSync(shell, ['--noprofile', '--norc', '-eo', 'pipefail', script], {
    cwd: dir,
    encoding: 'utf8',
    env: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as NodeJS.ProcessEnv,
  });
  return {
    status: result.status,
    log: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    output: readFileSync(output, 'utf8'),
    summary: readFileSync(summary, 'utf8'),
  };
}

const verdicts = (run: Run): string[] => run.output.split('\n').filter((line) => line.startsWith('verdict='));

/** The one line, whole, the one verdict, and a failed step. */
function expectCouldNotRun(run: Run, id: string, reason: string): void {
  expect(run.status).not.toBe(0);
  expect(run.status).not.toBeNull();
  expect(verdicts(run)).toEqual(['verdict=could-not-run']);
  expect(run.summary).toBe(`conductor verdict: could-not-run (the "${stepOf(id).name}" step failed: ${reason})\n\n`);
}

const UNFINISHED = 'it stopped before it finished, and the job log has the reason';

describe.each(SHELLS)('the validate step that stops a run says could-not-run, under %s', (shell) => {
  const validate = (env: Record<string, string | undefined> = {}, files: Files = 'given'): Run =>
    runStep('validate', shell, { ...VERSIONS, ...env }, files);

  it('an input that is not an exact version: names every such input and never its value', () => {
    const run = validate({ CONDUCTOR_VERSION: 'latest', VAULT_GUARD_VERSION: '`x`\n::error::forged' });
    expect(run.status).toBe(1);
    expectCouldNotRun(run, 'validate', 'an input is not an exact version (conductor-version, vault-guard-version)');
  });

  it('a backward pin on a pull request: names every such input', () => {
    const run = validate({ GITHUB_BASE_REF: 'main', DEP_GUARD_VERSION: '0.0.1', INTENT_GUARD_VERSION: '0.0.1' });
    expect(run.status).toBe(1);
    expectCouldNotRun(
      run,
      'validate',
      'on a pull request an input may not name a version older than the one this action tag ships (dep-guard-version, intent-guard-version)'
    );
  });

  it('an input below its floor off a pull request: names every such input and never its value', () => {
    const run = validate({ CONDUCTOR_VERSION: '0.0.1', DEP_GUARD_VERSION: '0.0.2' });
    expect(run.status).toBe(1);
    expect(run.log).toContain('0.0.1');
    expectCouldNotRun(
      run,
      'validate',
      'an input names a version older than the oldest one this action tag installs (conductor-version, dep-guard-version)'
    );
  });

  it('a trust-base input on a pull request: names the input and never its value', () => {
    const run = validate({ GITHUB_BASE_REF: 'main', TRUST_BASE: 'refs/heads/`x`' });
    expect(run.status).toBe(1);
    expectCouldNotRun(run, 'validate', 'the trust-base input may not be set on a pull request');
  });

  it('a stop no message covers (an unbound variable): still could-not-run, and still a failure', () => {
    expectCouldNotRun(validate({ CONDUCTOR_VERSION: undefined }), 'validate', UNFINISHED);
  });

  it('a step that finishes writes no verdict and no summary line', () => {
    for (const env of [{}, { GITHUB_BASE_REF: 'main' }]) {
      const run = validate(env);
      expect([run.status, run.output, run.summary]).toEqual([0, '', '']);
    }
  });

  it.each<Files>(['unset', 'unwritable'])('with the runner files %s: the same exit status, and the reason still in the log', (files) => {
    const run = validate({ CONDUCTOR_VERSION: 'latest' }, files);
    expect(run.status).toBe(1);
    expect(run.log).toContain('the conductor-version input must be an exact version');
    expect(validate({}, files).status).toBe(0);
  });
});

interface Npm {
  version?: string;
  /** Exit status of `npm install`. */
  install?: number;
  /** Whether `npm install` makes the lib directory a real one makes. */
  lib?: boolean;
  /** Exit status of every `npm audit signatures`. */
  audit?: number;
}

const HOSTILE = '`</details>` @someone [x](https://example.com)';

describe.each(SHELLS)('the install step that stops a run says could-not-run, under %s', (shell) => {
  function install(
    { version = '10.9.2', install: installExit = 0, lib = true, audit = 0 }: Npm = {},
    { env = {}, files = 'given', broken = [] }: { env?: Record<string, string | undefined>; files?: Files; broken?: string[] } = {}
  ): Run {
    const dir = tempDir();
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const shim = (name: string, lines: string[]): void => {
      writeFileSync(path.join(bin, name), ['#!/bin/sh', ...lines, ''].join('\n'));
      chmodSync(path.join(bin, name), 0o755);
    };
    shim('npm', [
      'case "$1" in',
      `  --version) printf '%s\\n' '${version}' ;;`,
      `  install) ${lib ? 'mkdir -p "$npm_config_prefix/lib"; ' : ''}printf '%s\\n' '${HOSTILE}' >&2; exit ${installExit} ;;`,
      `  audit) printf '%s\\n' 'one bad signature'; exit ${audit} ;;`,
      'esac',
    ]);
    for (const name of broken) {
      shim(name, ['exit 9']);
    }
    const githubPath = path.join(dir, 'path.txt');
    writeFileSync(githubPath, '');
    return runStep(
      'install',
      shell,
      {
        ...VERSIONS,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        npm_config_prefix: path.join(dir, 'prefix'),
        GITHUB_PATH: githubPath,
        AUDIT_RETRY_DELAY_SECONDS: '0',
        ...env,
      },
      files
    );
  }

  it('an install directory that cannot be made', () => {
    const file = path.join(tempDir(), 'a-file');
    writeFileSync(file, '');
    expectCouldNotRun(install({}, { env: { npm_config_prefix: path.join(file, 'prefix') } }), 'install', 'the install directory could not be made');
  });

  it('an npm whose version cannot be read', () => {
    const run = install({ version: 'no version here' });
    expect(run.status).toBe(1);
    expectCouldNotRun(run, 'install', 'the version of npm could not be read');
  });

  it('an npm too old to verify signatures', () => {
    const run = install({ version: '10.5.1' });
    expect(run.status).toBe(1);
    expectCouldNotRun(run, 'install', 'npm is older than 10.5.2, the first version that can verify the gate packages');
  });

  it('a failed npm install: its exit status is kept and its output never reaches the summary or the outputs', () => {
    const run = install({ install: 7 });
    expect(run.status).toBe(7);
    expect(run.log).toContain(HOSTILE);
    expectCouldNotRun(run, 'install', 'npm install of the gate packages failed, and the npm output is in the job log');
    expect(run.output).toBe('verdict=could-not-run\n');
  });

  it('a manifest that cannot be written', () => {
    expectCouldNotRun(install({ lib: false }), 'install', 'the manifest the signature audit reads could not be written');
  });

  it.each([
    ['tr', 0],
    ['sleep', 1],
  ])('a signature audit that does not complete (%s fails)', (tool, audit) => {
    expectCouldNotRun(install({ audit }, { broken: [tool] }), 'install', 'the signature audit of the gate packages did not complete');
  });

  it('a failed signature audit: the line it always wrote, once, and one verdict', () => {
    const run = install({ audit: 12 });
    expect(run.status).toBe(12);
    expect(verdicts(run)).toEqual(['verdict=could-not-run']);
    expect(run.output).toBe(
      'verification-failed=true\nverification-reason=attempted twice, 0 seconds apart. one bad signature\nverdict=could-not-run\n'
    );
    expect(run.summary).toBe('conductor verdict: could-not-run (attempted twice, 0 seconds apart. one bad signature)\n\n');
  });

  it('a verified install that cannot be recorded', () => {
    const run = install({}, { env: { GITHUB_PATH: tempDir() } });
    expectCouldNotRun(run, 'install', 'the verified install could not be recorded for the later steps');
    expect(run.output).not.toContain('verification-ok');
  });

  it('a stop no message covers (an unbound variable)', () => {
    expectCouldNotRun(install({}, { env: { npm_config_prefix: undefined } }), 'install', UNFINISHED);
  });

  it('a step that finishes writes no verdict and no summary line', () => {
    const run = install();
    expect([run.status, run.output, run.summary]).toEqual([0, 'verification-ok=true\n', '']);
  });

  it.each<Files>(['unset', 'unwritable'])('with the runner files %s: every failure keeps its status and its reason in the log', (files) => {
    const audit = install({ audit: 12 }, { files });
    expect(audit.status).toBe(12);
    expect(audit.log).toContain('::error::conductor: could not verify the gate packages');
    const old = install({ version: '10.5.1' }, { files });
    expect(old.status).toBe(1);
    expect(old.log).toContain('10.5.2 or newer');
    expect(install({ install: 7 }, { files }).status).toBe(7);
    // The verified install cannot be recorded, so the step cannot pass.
    expect(install({}, { files }).status).not.toBe(0);
  });
});

describe('the could-not-run handler of the three steps', () => {
  const STEPS = ['validate', 'install', 'fetch-base'];
  const handler = (id: string): string => {
    const run = stepOf(id).run ?? '';
    const from = run.indexOf('conductor_finished=0\n');
    const end = 'trap conductor_on_exit EXIT\n';
    const to = run.indexOf(end);
    expect([id, from > 0, to > from]).toEqual([id, true, true]);
    return run.slice(from, to + end.length);
  };

  it('is one text in all three but for the step name, which is the name the step has', () => {
    const texts = STEPS.map((id) => {
      const text = handler(id);
      expect(text).toContain(`the "${stepOf(id).name}" step failed: `);
      return text.replace(String(stepOf(id).name), 'STEP');
    });
    expect(new Set(texts).size).toBe(1);
  });

  it('is set before the first command that can fail, and disarmed only by the last line', () => {
    for (const id of STEPS) {
      const lines = (stepOf(id).run ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'));
      expect([id, lines[0]]).toEqual([id, id === 'fetch-base' ? 'set -euo pipefail' : 'set -eu']);
      expect([id, lines[1]]).toEqual([id, 'conductor_finished=0']);
      expect([id, lines[lines.length - 1]]).toEqual([id, 'conductor_finished=1']);
      expect([id, lines.filter((line) => line.includes('conductor_finished=1'))]).toEqual([id, ['conductor_finished=1']]);
    }
  });

  it('feeds the verdict output, after the gates step', () => {
    expect(action.outputs.verdict.value).toBe(
      '${{ steps.gates.outputs.verdict || steps.fetch-base.outputs.verdict || steps.install.outputs.verdict || steps.validate.outputs.verdict }}'
    );
  });
});
