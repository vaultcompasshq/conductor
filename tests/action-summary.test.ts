// The summary above the step summary and the comment, wired into action.yml:
// the gates step runs scripts/step-summary.mjs by the node the first step
// resolved, before the text it has always written, and records which commit
// it judged; the post step hands those commit ids to the poster. The steps'
// own scripts are run here, under bash, never read as prose.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
interface Step {
  id?: string;
  run?: string;
  env?: Record<string, string>;
}
const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as { runs: { steps: Step[] } };
const step = (id: string): Step => action.runs.steps.find((candidate) => candidate.id === id) ?? {};
const DEMO_8 = readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'summary', 'demo-pr-8.txt'), 'utf8');

interface SummaryModule {
  SUMMARY_UNBUILT: string;
  buildSummary: (text: string, context?: object) => { built: boolean; lines: string[] };
}
const summaryModule = (await import(new URL('../scripts/lib/summary.mjs', import.meta.url).href)) as SummaryModule;

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-action-summary-'));
  temps.push(dir);
  return dir;
}

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
/** A repository with one commit, or with a merge commit on top when `merge` is set. */
function repo(merge = false): { dir: string; head: string; second: string } {
  const dir = tempDir();
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', env: GIT_ENV }).trim();
  git('init', '--quiet', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), '1\n');
  git('add', 'a.txt');
  git('commit', '--quiet', '-m', 'one');
  let second = '';
  if (merge) {
    git('checkout', '--quiet', '-b', 'topic');
    writeFileSync(path.join(dir, 'b.txt'), '2\n');
    git('add', 'b.txt');
    git('commit', '--quiet', '-m', 'two');
    second = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', 'main');
    writeFileSync(path.join(dir, 'c.txt'), '3\n');
    git('add', 'c.txt');
    git('commit', '--quiet', '-m', 'three');
    git('merge', '--quiet', '--no-ff', '-m', 'merge', 'topic');
  }
  return { dir, head: git('rev-parse', 'HEAD'), second };
}

/** Runs the gates step for real against a conductor shim that writes `body` as its text report and exits as told. */
function gates(body: string, options: { exit: number; cwd?: string; node?: boolean; nodeBin?: string; env?: Record<string, string> }) {
  const dir = tempDir();
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const bodyFile = path.join(dir, 'body.txt');
  writeFileSync(bodyFile, body);
  const envFile = path.join(dir, 'conductor-env.txt');
  writeFileSync(envFile, '');
  const shim = path.join(bin, 'conductor');
  writeFileSync(
    shim,
    [
      '#!/bin/sh',
      'if [ "$1" = "run" ] && [ "$2" = "--help" ]; then',
      "  printf '  --text-report <path>  write the text report too\\n'",
      '  exit 0',
      'fi',
      `env > ${JSON.stringify(envFile)}`,
      'prev=""',
      'for arg in "$@"; do',
      `  if [ "$prev" = "--text-report" ]; then cat ${JSON.stringify(bodyFile)} > "$arg"; fi`,
      '  prev="$arg"',
      'done',
      `exit ${options.exit}`,
      '',
    ].join('\n')
  );
  chmodSync(shim, 0o755);
  const githubOutput = path.join(dir, 'github-output.txt');
  const summary = path.join(dir, 'summary.md');
  writeFileSync(githubOutput, '');
  writeFileSync(summary, '');
  const result = spawnSync('bash', ['-c', step('gates').run ?? ''], {
    cwd: options.cwd ?? dir,
    encoding: 'utf8',
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      CONDUCTOR_BIN: shim,
      GITHUB_OUTPUT: githubOutput,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_EVENT_PATH: '',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_BASE_REF: '',
      GITHUB_HEAD_REF: '',
      DEFAULT_BRANCH: 'main',
      BASE_REF: '',
      TRUST_BASE: '',
      TRUST_BASE_SHA: '',
      SPEC: '',
      STAGE: 'ci',
      OUTPUT: 'conductor.sarif',
      WORKDIR: '.',
      ADVISORY: 'false',
      PREVIEW: 'false',
      TEXT_REPORT: path.join(dir, 'conductor-text-report.txt'),
      ...(options.node === false ? {} : { NODE_BIN: options.nodeBin ?? process.execPath, ACTION_PATH: ROOT }),
      ...options.env,
    },
  });
  return {
    status: result.status ?? -1,
    summary: readFileSync(summary, 'utf8'),
    output: readFileSync(githubOutput, 'utf8'),
    conductorEnv: readFileSync(envFile, 'utf8'),
  };
}

describe('action.yml: the summary at the top of the step summary', () => {
  it('writes the summary above the verdict line, rendered by scripts/step-summary.mjs', () => {
    const checkout = repo();
    const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir });
    expect(published.status).toBe(1);
    // The lines end with a blank one; the step writes one blank line under them.
    const expected = summaryModule.buildSummary(DEMO_8, { commit: checkout.head, surface: 'step-summary' }).lines.join('\n').trimEnd();
    const lead = `${expected}\n\nconductor verdict: blocked (2)\n`;
    expect(published.summary.slice(0, lead.length)).toBe(lead);
    expect(published.output).toContain(`judged-commit=${checkout.head}\n`);
  });

  it('names the second parent when the judged commit is a merge commit', () => {
    const checkout = repo(true);
    const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir });
    expect(published.output).toContain(`judged-merge-of=${checkout.second}\n`);
    expect(published.summary).toContain(
      `Judged commit ${checkout.head.slice(0, 7)}, a merge commit whose second parent is ${checkout.second.slice(0, 7)}.`
    );
  });

  it('a shallow checkout of the pull request merge ref: says it is that merge, from git alone', () => {
    const checkout = repo();
    execFileSync('git', ['update-ref', 'refs/remotes/pull/5/merge', checkout.head], { cwd: checkout.dir, env: GIT_ENV });
    const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir, env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/5/merge' } });
    expect(published.output).toContain('judged-shallow-merge=true\n');
    expect(published.summary).toContain(
      `Judged commit ${checkout.head.slice(0, 7)}, the merge GitHub made for this pull request (shallow checkout: the pushed head it merges is not shown).`
    );
  });

  it('the same checkout on a push event, or with the ref elsewhere: the bare sentence', () => {
    const checkout = repo();
    execFileSync('git', ['update-ref', 'refs/remotes/pull/5/merge', checkout.head], { cwd: checkout.dir, env: GIT_ENV });
    for (const env of [{ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/pull/5/merge' }, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/6/merge' }]) {
      const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir, env });
      expect(published.output).not.toContain('judged-shallow-merge');
      expect(published.summary).toContain(`Judged commit ${checkout.head.slice(0, 7)}. Rules read from`);
    }
  });

  it('conductor and the gates do not inherit NODE_BIN or ACTION_PATH', () => {
    const published = gates(DEMO_8, { exit: 1 });
    expect(published.conductorEnv).toMatch(/^CONDUCTOR_BIN=/m);
    expect(published.conductorEnv).not.toMatch(/^(?:NODE_BIN|ACTION_PATH)=/m);
  });

  it('a summary script that hangs: stopped at its time limit, the one line written, the exit status conductor\'s', () => {
    const dir = tempDir();
    const hang = path.join(dir, 'node');
    writeFileSync(hang, '#!/bin/sh\nexec sleep 120\n');
    chmodSync(hang, 0o755);
    const runnerTemp = tempDir();
    const started = Date.now();
    const published = gates(DEMO_8, { exit: 1, nodeBin: hang, env: { RUNNER_TEMP: runnerTemp } });
    expect(Date.now() - started).toBeLessThan(60000);
    expect(published.status).toBe(1);
    // Stopped at its limit, its output file is removed too.
    expect(readdirSync(runnerTemp).filter((entry) => entry.startsWith('conductor-summary.'))).toEqual([]);
    expect(published.summary.startsWith('Summary not shown: the summary script did not run.\n\nconductor verdict: blocked (2)\n')).toBe(true);
  }, 90000);

  describe('the time limit leaves nothing behind', () => {
    /** Programs named timeout and gtimeout that are not GNU coreutils, as on Windows: the step must not use them. */
    function notCoreutils(): string {
      const dir = tempDir();
      for (const name of ['timeout', 'gtimeout']) {
        writeFileSync(path.join(dir, name), '#!/bin/sh\necho "ERROR: Invalid syntax. Default option is not allowed more than 1 time(s)."\nexit 1\n');
        chmodSync(path.join(dir, name), 0o755);
      }
      return dir;
    }
    /** Processes running `sleep <seconds>` whose parent is init: what a watcher leaks once the step is gone. */
    const orphans = (seconds: number): number =>
      spawnSync('ps', ['-A', '-o', 'ppid=,command='], { encoding: 'utf8' })
        .stdout.split('\n')
        .filter((line) => new RegExp(`^\\s*1\\s+sleep ${seconds}$`).test(line)).length;
    const shim = (body: string): string => {
      const file = path.join(tempDir(), 'node');
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return file;
    };

    it('the fallback, with a timeout that is not coreutils on PATH: no sleep it started is alive once the step returns', () => {
      const before = orphans(30);
      const fake = notCoreutils();
      const published = gates(DEMO_8, { exit: 1, nodeBin: shim("printf 'fast summary\\n'"), env: { PATH: `${fake}${path.delimiter}${process.env.PATH ?? ''}` } });
      expect(published.status).toBe(1);
      expect(published.summary.startsWith('fast summary\n\nconductor verdict: blocked (2)\n')).toBe(true);
      expect(orphans(30)).toBeLessThanOrEqual(before);
    });

    it.each([
      ['the fallback, a script that succeeds', true, 'ls "$RUNNER_TEMP"\nexit 0'],
      ['timeout, a script that succeeds', false, 'ls "$RUNNER_TEMP"\nexit 0'],
      ['the fallback, a script that fails', true, 'ls "$RUNNER_TEMP"\nexit 1'],
      ['timeout, a script that fails', false, 'ls "$RUNNER_TEMP"\nexit 1'],
    ])('%s: the output file is made by mktemp under RUNNER_TEMP and removed', (_name, fallback, body) => {
      const runnerTemp = tempDir();
      const env: Record<string, string> = {
        RUNNER_TEMP: runnerTemp,
        ...(fallback ? { PATH: `${notCoreutils()}${path.delimiter}${process.env.PATH ?? ''}` } : {}),
      };
      const first = gates(DEMO_8, { exit: 1, nodeBin: shim(body), env });
      expect(first.status).toBe(1);
      if (body.endsWith('exit 0')) {
        // What the script printed is the listing of RUNNER_TEMP while it ran:
        // its own output file, at a name mktemp chose.
        const name = first.summary.split('\n')[0] ?? '';
        expect(name).toMatch(/^conductor-summary\.[A-Za-z0-9]{6}$/);
        expect(name).not.toBe('conductor-summary.XXXXXX');
        const second = gates(DEMO_8, { exit: 1, nodeBin: shim(body), env });
        expect(second.summary.split('\n')[0]).not.toBe(name);
      } else {
        expect(first.summary.startsWith('Summary not shown: the summary script did not run.\n\nconductor verdict: blocked (2)\n')).toBe(true);
      }
      expect(readdirSync(runnerTemp).filter((entry) => entry.startsWith('conductor-summary.'))).toEqual([]);
    });

    it.each([
      ['the fallback', true],
      ['timeout where the runner has it', false],
    ])('%s: a child the script leaves holding its output open does not hold the step', (_name, fallback) => {
      const env: Record<string, string> = fallback ? { PATH: `${notCoreutils()}${path.delimiter}${process.env.PATH ?? ''}` } : {};
      const started = Date.now();
      try {
        const published = gates(DEMO_8, { exit: 1, nodeBin: shim("sleep 113 &\nprintf 'left a child\\n'\nexit 0"), env });
        expect(Date.now() - started).toBeLessThan(25000);
        expect(published.status).toBe(1);
        expect(published.summary.startsWith('left a child\n\nconductor verdict: blocked (2)\n')).toBe(true);
      } finally {
        spawnSync('pkill', ['-f', '^sleep 113$']);
      }
    }, 60000);
  });

  it('a report with no head block: nothing above the text the step always wrote', () => {
    const published = gates('Conductor did not produce a report on this run.\n', { exit: 2 });
    expect(published.summary.startsWith('conductor verdict: could-not-run\n')).toBe(true);
  });

  it('the commit is read above the comment on the conductor call, which stays next to its command', () => {
    const run = step('gates').run ?? '';
    const offPath = run.indexOf('# Off PATH, which the install step');
    expect(run.indexOf('judged_commit_raw=')).toBeLessThan(offPath);
    const between = run.slice(offPath, run.indexOf('\nstatus=0\n', offPath)).split('\n');
    expect(between.every((line) => line.trim().startsWith('#'))).toBe(true);
  });

  it('a report whose token does not match the exit status (the step deletes it): nothing above the text as before', () => {
    const published = gates(DEMO_8, { exit: 0 });
    expect(published.status).toBe(0);
    expect(published.summary.startsWith('conductor verdict: unknown\n')).toBe(true);
  });

  it('with no node resolved, writes exactly what it wrote before', () => {
    const published = gates(DEMO_8, { exit: 1, node: false });
    expect(published.status).toBe(1);
    expect(published.summary.startsWith('conductor verdict: blocked (2)\n')).toBe(true);
  });

  it('outside a repository records no commit, and says so in the summary', () => {
    const published = gates(DEMO_8, { exit: 1 });
    expect(published.output).not.toMatch(/judged-/);
    expect(published.summary).toContain('The judged commit was not recorded.');
  });

  it('reads node and the action path from the step env, and no commit id from the event', () => {
    expect(step('gates').env?.NODE_BIN).toBe('${{ steps.tools.outputs.node }}');
    expect(step('gates').env?.ACTION_PATH).toBe('${{ github.action_path }}');
    // The judged commit comes from git in the checkout, never from github.sha or
    // the event's head.sha (the trust-base rule in tests/action.test.ts).
    for (const id of ['gates', 'pr-post']) {
      expect(Object.values(step(id).env ?? {}).join('\n')).not.toMatch(/github\.sha|head\.sha/);
    }
    expect(step('gates').run).toMatch(/"\$NODE_BIN" "\$ACTION_PATH\/scripts\/step-summary\.mjs"/);
  });
});

describe('action.yml: the commit ids the poster is handed', () => {
  function post(env: Record<string, string>): string[] {
    const dir = tempDir();
    const record = path.join(dir, 'argv.txt');
    const node = path.join(dir, 'node');
    writeFileSync(node, `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg" >> ${JSON.stringify(record)}; done\nexit 0\n`);
    chmodSync(node, 0o755);
    writeFileSync(record, '');
    const result = spawnSync('bash', ['-c', step('pr-post').run ?? ''], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        REPORT_FILE: path.join(dir, 'report.txt'),
        GH_TOKEN: 'x',
        GITHUB_REPOSITORY: 'acme/widgets',
        PR_NUMBER: '42',
        ACTION_PATH: '/action',
        PR_COMMENT_MARKER: '',
        NODE_BIN: node,
        GH_BIN: '/resolved/gh',
        JUDGED_COMMIT: '',
        JUDGED_MERGE_OF: '',
        ...env,
      },
    });
    expect(result.status).toBe(0);
    return readFileSync(record, 'utf8').split('\n').filter((line) => line !== '');
  }

  it('passes --commit and --merge-of when the gates step published them', () => {
    const argv = post({ JUDGED_COMMIT: 'a'.repeat(40), JUDGED_MERGE_OF: 'b'.repeat(40) });
    expect(argv.slice(argv.indexOf('--commit'), argv.indexOf('--commit') + 2)).toEqual(['--commit', 'a'.repeat(40)]);
    expect(argv.slice(argv.indexOf('--merge-of'), argv.indexOf('--merge-of') + 2)).toEqual(['--merge-of', 'b'.repeat(40)]);
  });

  it('passes --shallow-merge only for exactly true', () => {
    expect(post({ JUDGED_COMMIT: 'a'.repeat(40), JUDGED_SHALLOW_MERGE: 'true' })).toContain('--shallow-merge');
    expect(post({ JUDGED_COMMIT: 'a'.repeat(40), JUDGED_SHALLOW_MERGE: '' })).not.toContain('--shallow-merge');
  });

  it('passes none of them when they are empty', () => {
    const argv = post({});
    expect(argv).not.toContain('--commit');
    expect(argv).not.toContain('--merge-of');
  });

  it('reads them from the gates step', () => {
    expect(step('pr-post').env?.JUDGED_COMMIT).toBe('${{ steps.gates.outputs.judged-commit }}');
    expect(step('pr-post').env?.JUDGED_MERGE_OF).toBe('${{ steps.gates.outputs.judged-merge-of }}');
    expect(step('pr-post').env?.JUDGED_SHALLOW_MERGE).toBe('${{ steps.gates.outputs.judged-shallow-merge }}');
  });
});
