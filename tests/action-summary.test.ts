// The summary above the step summary and the comment, wired into action.yml:
// the gates step runs scripts/step-summary.mjs by the node the first step
// resolved, before the text it has always written, and records which commit
// it judged; the post step hands those commit ids to the poster. The steps'
// own scripts are run here, under bash, never read as prose.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
function gates(body: string, options: { exit: number; cwd?: string; node?: boolean; prHead?: string }) {
  const dir = tempDir();
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const bodyFile = path.join(dir, 'body.txt');
  writeFileSync(bodyFile, body);
  const shim = path.join(bin, 'conductor');
  writeFileSync(
    shim,
    [
      '#!/bin/sh',
      'if [ "$1" = "run" ] && [ "$2" = "--help" ]; then',
      "  printf '  --text-report <path>  write the text report too\\n'",
      '  exit 0',
      'fi',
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
      ...(options.node === false ? {} : { NODE_BIN: process.execPath, ACTION_PATH: ROOT }),
      PR_HEAD_SHA: options.prHead ?? '',
    },
  });
  return { status: result.status ?? -1, summary: readFileSync(summary, 'utf8'), output: readFileSync(githubOutput, 'utf8') };
}

describe('action.yml: the summary at the top of the step summary', () => {
  it('writes the summary above the verdict line, rendered by scripts/step-summary.mjs', () => {
    const checkout = repo();
    const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir });
    expect(published.status).toBe(1);
    // The lines end with a blank one; the step writes one blank line under them.
    const expected = summaryModule.buildSummary(DEMO_8, { commit: checkout.head }).lines.join('\n').trimEnd();
    const lead = `${expected}\n\nconductor verdict: blocked (2)\n`;
    expect(published.summary.slice(0, lead.length)).toBe(lead);
    expect(published.output).toContain(`judged-commit=${checkout.head}\n`);
  });

  it('names the merge of the pull request head when the judged commit is one', () => {
    const checkout = repo(true);
    const published = gates(DEMO_8, { exit: 1, cwd: checkout.dir, prHead: checkout.second });
    expect(published.output).toContain(`judged-merge-of=${checkout.second}\n`);
    expect(published.summary).toContain(
      `Judged commit ${checkout.head.slice(0, 7)}, the merge of this pull request's head ${checkout.second.slice(0, 7)} into its base.`
    );
  });

  it('a report whose token does not match the exit status: the one unbuilt line, then the text as before', () => {
    const published = gates(DEMO_8, { exit: 0 });
    expect(published.status).toBe(0);
    expect(published.summary.startsWith(`${summaryModule.SUMMARY_UNBUILT}\n\nconductor verdict: unknown\n`)).toBe(true);
  });

  it('with no node resolved, writes exactly what it wrote before', () => {
    const published = gates(DEMO_8, { exit: 1, node: false });
    expect(published.status).toBe(1);
    expect(published.summary.startsWith('conductor verdict: blocked (2)\n')).toBe(true);
  });

  it('outside a repository records no commit, and says so in the summary', () => {
    const published = gates(DEMO_8, { exit: 1 });
    expect(published.output).not.toMatch(/judged-commit=[0-9a-f]/);
    expect(published.summary).toContain('The judged commit was not recorded.');
  });

  it('reads node, the action path and the pull request head from the step env', () => {
    expect(step('gates').env?.NODE_BIN).toBe('${{ steps.tools.outputs.node }}');
    expect(step('gates').env?.ACTION_PATH).toBe('${{ github.action_path }}');
    expect(step('gates').env?.PR_HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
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
        PR_HEAD_SHA: '',
        ...env,
      },
    });
    expect(result.status).toBe(0);
    return readFileSync(record, 'utf8').split('\n').filter((line) => line !== '');
  }

  it('passes --commit, --merge-of and --pr-head when the steps published them', () => {
    const argv = post({ JUDGED_COMMIT: 'a'.repeat(40), JUDGED_MERGE_OF: 'b'.repeat(40), PR_HEAD_SHA: 'b'.repeat(40) });
    expect(argv.slice(argv.indexOf('--commit'), argv.indexOf('--commit') + 2)).toEqual(['--commit', 'a'.repeat(40)]);
    expect(argv.slice(argv.indexOf('--merge-of'), argv.indexOf('--merge-of') + 2)).toEqual(['--merge-of', 'b'.repeat(40)]);
    expect(argv.slice(argv.indexOf('--pr-head'), argv.indexOf('--pr-head') + 2)).toEqual(['--pr-head', 'b'.repeat(40)]);
  });

  it('passes none of them when they are empty', () => {
    const argv = post({});
    expect(argv).not.toContain('--commit');
    expect(argv).not.toContain('--merge-of');
    expect(argv).not.toContain('--pr-head');
  });

  it('reads them from the gates step and the event', () => {
    expect(step('pr-post').env?.JUDGED_COMMIT).toBe('${{ steps.gates.outputs.judged-commit }}');
    expect(step('pr-post').env?.JUDGED_MERGE_OF).toBe('${{ steps.gates.outputs.judged-merge-of }}');
    expect(step('pr-post').env?.PR_HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
  });
});
