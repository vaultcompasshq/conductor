// A blocked run says what to do next: one next-step line per gate that
// blocked, in the head block of the text report, copied to the step summary.
// Which gate blocked, the two flags that show its full report, and where the
// documentation says how to fix a finding or record a reviewed one.
//
// Words only. Every test that renders a report also pins the exit code the
// run had before the lines existed.
//
// Real git repositories and real subprocesses: the gates are stubs that print
// the blocking output captured from the real gates (tests/fixtures).

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import {
  NEXT_STEP_DOCS,
  controlChangesPointer,
  gateSummaryLines,
  nextStepLines,
  renderText,
  verdictToken,
} from '../src/output-text.js';
import { POLICY_FILE_NAME, parsePolicy } from '../src/policy.js';
import { type RunResult, runAll } from '../src/run.js';
import { CLEAN_DEP_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
const BLOCKING_DEP_GUARD = readFileSync(path.join(FIXTURES, 'dep-guard-0.2.0-blocking.json'), 'utf8');
const BLOCKING_VAULT_GUARD = readFileSync(path.join(FIXTURES, 'vault-guard-1.4.2-blocking.json'), 'utf8');

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-next-step-'));
  temps.push(dir);
  return dir;
}

/** A repository on `main` with one commit and one changed file in the index. */
function repoWithOneStaged(): string {
  const dir = tempDir();
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(path.join(dir, 'app.js'), 'console.log(1);\n');
  git('add', 'app.js');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '--quiet', '-m', 'init');
  writeFileSync(path.join(dir, 'app.js'), 'console.log(2);\n');
  git('add', 'app.js');
  return dir;
}

type Verdict = 'blocks' | 'clean' | 'missing';

/** A PATH directory with a stub for each gate that is not `missing`. */
function stubs(depGuard: Verdict, vaultGuard: Verdict): string {
  const bin = tempDir();
  if (depGuard !== 'missing') {
    stubGate(bin, 'dep-guard', {
      stdout: depGuard === 'blocks' ? BLOCKING_DEP_GUARD : CLEAN_DEP_GUARD,
      exit: depGuard === 'blocks' ? 1 : 0,
    });
  }
  if (vaultGuard !== 'missing') {
    stubGate(bin, 'vault-guard', {
      stdout: vaultGuard === 'blocks' ? BLOCKING_VAULT_GUARD : CLEAN_VAULT_GUARD,
      exit: vaultGuard === 'blocks' ? 1 : 0,
    });
  }
  return bin;
}

const policy = (...extra: string[]): ReturnType<typeof parsePolicy> =>
  parsePolicy(
    [
      'version: 1',
      'gates:',
      '  dependencies:',
      '    product: dep-guard',
      '  secrets:',
      '    product: vault-guard',
      ...extra,
    ].join('\n'),
    POLICY_FILE_NAME
  );

const TWO_GATES = policy();
const SECRETS_UNENFORCED = policy('    enforce: false');

const runWith = (depGuard: Verdict, vaultGuard: Verdict, rules = TWO_GATES): RunResult =>
  runAll(rules, { repoRoot: repoWithOneStaged(), staged: true, pathValue: stubs(depGuard, vaultGuard) });

const DEPENDENCIES_LINE =
  'next-step: dependencies (dep-guard) blocked. Full report: re-run with --gate dependencies --verbose. ' +
  'To fix a finding or, as a maintainer, allow one: ' +
  'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md' +
  '#6-record-reviewed-findings-in-each-gates-own-file';
const SECRETS_LINE =
  'next-step: secrets (vault-guard) blocked. Full report: re-run with --gate secrets --verbose. ' +
  'To fix a finding or, as a maintainer, allow one: ' +
  'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md' +
  '#6-record-reviewed-findings-in-each-gates-own-file';

describe('the next-step lines of a blocked run', () => {
  it('prints one line per gate that blocked, and the run still exits 1', () => {
    const run = runWith('blocks', 'blocks');
    expect(run.exitCode).toBe(1);
    expect(nextStepLines(run)).toEqual([DEPENDENCIES_LINE, SECRETS_LINE]);
  });

  it('names only the gate that blocked when the other was clean', () => {
    const run = runWith('clean', 'blocks');
    expect(run.exitCode).toBe(1);
    expect(nextStepLines(run)).toEqual([SECRETS_LINE]);
  });

  it('puts them in the head block, under the named findings and above the count line', () => {
    const run = runWith('blocks', 'blocks');
    const lines = renderText(run, { version: '9.9.9' }).trimEnd().split('\n');
    expect(lines.slice(0, 4)).toEqual([
      'conductor 9.9.9',
      'verdict-token: blocked (3)',
      'gate dependencies (dep-guard 9.9.9): ran, exit 1, 2 blocking',
      'gate secrets (vault-guard 9.9.9): ran, exit 1, 1 blocking',
    ]);
    expect(lines[4]).toBe('findings: 3 (3 blocking):');
    expect(lines.slice(5, 8).every((line) => line.startsWith('finding: BLOCKING '))).toBe(true);
    expect(lines.slice(8, 11)).toEqual([DEPENDENCIES_LINE, SECRETS_LINE, 'conductor run: 2 gate(s), 3 finding(s)']);
    // Once each, and the closing sentence is the one it always was.
    expect(lines.filter((line) => line.startsWith('next-step: '))).toHaveLength(2);
    expect(lines[lines.length - 1]).toBe('verdict: exit 1, 3 blocking finding(s) in 2 of 2 enforced gate(s).');
  });

  it('prints them on an advisory run that would have blocked, whose composed exit code is still 1', () => {
    const run = runWith('blocks', 'blocks');
    const lines = renderText(run, { version: '9.9.9', advisory: true }).trimEnd().split('\n');
    expect(run.exitCode).toBe(1);
    expect(lines[1]).toBe('verdict-token: advisory-blocked (3)');
    expect(lines.filter((line) => line.startsWith('next-step: '))).toEqual([DEPENDENCIES_LINE, SECRETS_LINE]);
  });

  it('prints none on a clean run', () => {
    const run = runWith('clean', 'clean');
    expect(run.exitCode).toBe(0);
    expect(nextStepLines(run)).toEqual([]);
    expect(renderText(run, { version: '9.9.9', verbose: true })).not.toContain('next-step: ');
  });

  it('prints none on a run that could not run, even when another gate blocked', () => {
    const run = runWith('missing', 'blocks');
    expect(run.exitCode).toBe(2);
    expect(verdictToken(run, false)).toBe('could-not-run');
    expect(nextStepLines(run)).toEqual([]);
    expect(renderText(run, { version: '9.9.9', verbose: true })).not.toContain('next-step: ');
  });

  it('prints none for a gate that is not enforced, which blocked nothing', () => {
    const alone = runWith('clean', 'blocks', SECRETS_UNENFORCED);
    expect(alone.exitCode).toBe(0);
    expect(verdictToken(alone, false)).toBe('unenforced-findings (1)');
    expect(nextStepLines(alone)).toEqual([]);
    const both = runWith('blocks', 'blocks', SECRETS_UNENFORCED);
    expect(both.exitCode).toBe(1);
    expect(nextStepLines(both)).toEqual([DEPENDENCIES_LINE]);
  });

  it('keeps the pointer line directly under the named findings, still pointing at the right lines', () => {
    const blocked = runWith('blocks', 'blocks');
    const run = {
      ...blocked,
      trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      proposals: [{ product: 'conductor', role: null, line: 'policy changed in this pull request' }],
    } as RunResult;
    const lines = renderText(run, { version: '9.9.9', verbose: true }).trimEnd().split('\n');
    const at = lines.findIndex((line) => line.startsWith('control-changes: '));
    expect(lines[at - 1]).toMatch(/^finding: BLOCKING /);
    expect(lines.slice(at + 1, at + 4)).toEqual([DEPENDENCIES_LINE, SECRETS_LINE, 'conductor run: 2 gate(s), 3 finding(s)']);
    const numbers = /^control-changes: count at report line ([1-9][0-9]*); 1 proposed, at report lines ([1-9][0-9]*) to ([1-9][0-9]*); verdict at report line ([1-9][0-9]*)$/.exec(
      lines[at] ?? ''
    );
    expect(numbers).not.toBeNull();
    const [count, first, last, verdictAt] = (numbers ?? []).slice(1).map(Number) as [number, number, number, number];
    expect(lines[count - 1]).toMatch(/^ {2}pull-request mode: rules from origin\/main\. 1 control change\(s\) /);
    expect(first).toBe(last);
    expect(lines[first - 1]).toMatch(/^ {2}proposed {2}conductor /);
    expect(lines[verdictAt - 1]).toMatch(/^verdict: exit 1, /);
  });
});

describe('what a next-step line points at', () => {
  it('links a heading that is in the adopter runbook', () => {
    const [file, anchor] = NEXT_STEP_DOCS.replace('https://github.com/vaultcompasshq/conductor/blob/main/', '').split('#');
    expect(file).toBe('docs/adopter-runbook.md');
    expect(existsSync(path.join(ROOT, file as string))).toBe(true);
    // The anchor GitHub gives a heading: lower case, punctuation dropped, spaces to hyphens.
    const slug = (heading: string): string =>
      heading
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, '')
        .replace(/ /g, '-');
    const headings = readFileSync(path.join(ROOT, file as string), 'utf8')
      .split('\n')
      .filter((line) => /^#{1,6} /.test(line))
      .map((line) => line.replace(/^#{1,6} /, ''));
    expect(headings).toContain("6. Record reviewed findings, in each gate's own file");
    expect(headings.map(slug)).toContain(anchor);
  });

  it('has a row in that section for every product a line can name', () => {
    const runbook = readFileSync(path.join(ROOT, 'docs', 'adopter-runbook.md'), 'utf8');
    const section = runbook.slice(runbook.indexOf('## 6. Record reviewed findings'), runbook.indexOf('## 7. '));
    for (const row of [
      '| dependencies (dep-guard) |',
      '| secrets (vault-guard) |',
      '| intent (intent-guard) |',
      '| secrets-history (gitleaks) |',
      '| vulnerabilities (osv-scanner) |',
    ]) {
      expect([row, section.includes(row)]).toEqual([row, true]);
    }
  });

  it('names only flags that run has', () => {
    const help = spawnSync('node', [path.join(ROOT, 'dist', 'cli.js'), 'run', '--help'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/--gate <role>/);
    expect(help.stdout).toMatch(/--verbose/);
  });
});

describe('the pull request comment of a blocked run', () => {
  it('leads with the same lines as before and carries the next-step lines in the full report', async () => {
    const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;
    const { headBlock, buildCommentBody } = (await import(posterPath)) as {
      headBlock: (text: string) => { token: string; gates: string[]; findings: string[] } | null;
      buildCommentBody: (text: string) => string;
    };
    const run = runWith('blocks', 'blocks');
    const report = renderText(run, { version: '9.9.9', verbose: true });
    const head = headBlock(report);
    expect(head?.token).toBe('blocked (3)');
    expect(head?.gates).toEqual(gateSummaryLines(run));
    expect(head?.findings).toHaveLength(4);
    const body = buildCommentBody(report);
    expect(body.slice(body.indexOf('<summary>Full report</summary>'))).toContain(SECRETS_LINE);
    expect(body.slice(0, body.indexOf('<details>'))).not.toContain('next-step: ');
  });
});

describe('action.yml: the step summary of a blocked run', () => {
  interface Step {
    id?: string;
    run?: string;
  }
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as { runs: { steps: Step[] } };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  /** Runs the gates step for real against a conductor shim that writes this text report and exits as told. */
  function summaryFor(
    body: string,
    options: { exit: number; advisory?: boolean; trustBase?: string } = { exit: 1 }
  ): { status: number; summary: string; output: string } {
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
    const result = spawnSync('bash', ['-c', gatesScript], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: shim,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_PATH: '',
        GITHUB_EVENT_NAME: 'push',
        GITHUB_BASE_REF: '',
        GITHUB_HEAD_REF: '',
        DEFAULT_BRANCH: 'main',
        BASE_REF: '',
        TRUST_BASE: options.trustBase ?? '',
        TRUST_BASE_SHA: '',
        SPEC: '',
        STAGE: 'ci',
        OUTPUT: 'conductor.sarif',
        WORKDIR: '.',
        ADVISORY: options.advisory === true ? 'true' : 'false',
        PREVIEW: 'false',
        TEXT_REPORT: path.join(dir, 'conductor-text-report.txt'),
      },
    });
    return { status: result.status ?? -1, summary: readFileSync(summary, 'utf8'), output: readFileSync(githubOutput, 'utf8') };
  }

  const GATE = 'gate secrets (vault-guard 9.9.9): ran, exit 1, 1 blocking';
  const FINDINGS = ['findings: 1 (1 blocking):', "finding: BLOCKING vault-guard vault-guard/github-token src/config.js:2: Possible secret of type 'github-token'"];
  const fenced = (lines: string[]): string => `\`\`\`text\n${lines.join('\n')}\n\`\`\`\n\n`;
  const SUMMARY_HEAD = `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([GATE])}${fenced(FINDINGS)}`;
  /** A blocked report with these lines directly under the named findings. */
  const report = (under: string[], head: string[] = [GATE, ...FINDINGS]): string =>
    [
      'conductor 9.9.9',
      'verdict-token: blocked (1)',
      ...head,
      ...under,
      'conductor run: 1 gate(s), 1 finding(s)',
      '',
      'verdict: exit 1, 1 blocking finding(s) in 1 of 1 enforced gate(s).',
      '',
    ].join('\n');

  it('copies the next-step lines of a report conductor rendered, as text under the findings', () => {
    const run = runWith('blocks', 'blocks');
    const published = summaryFor(renderText(run, { version: '9.9.9', verbose: true }));
    expect(published.status).toBe(1);
    expect(published.output).toContain('verdict=blocked (3)');
    const lines = published.summary.split('\n');
    expect(lines.filter((line) => line.startsWith('next-step: '))).toEqual(nextStepLines(run));
    // Under the fenced findings, outside any code fence, a blank line between them.
    const first = lines.indexOf(DEPENDENCIES_LINE);
    expect(lines.slice(first - 2, first + 4)).toEqual(['```', '', DEPENDENCIES_LINE, '', SECRETS_LINE, '']);
    expect(lines.slice(0, first).filter((line) => line.startsWith('```'))).toHaveLength(4);
  });

  it('copies them on an advisory run too, and the step exits 0 as it did', () => {
    const run = runWith('clean', 'blocks');
    const published = summaryFor(renderText(run, { version: '9.9.9', verbose: true, advisory: true }), {
      exit: 0,
      advisory: true,
    });
    expect(published.status).toBe(0);
    expect(published.output).toContain('verdict=advisory-blocked (1)');
    expect(published.summary).toContain(`\n${SECRETS_LINE}\n`);
  });

  it('copies a hand-written line of the closed shape, and nothing when there is none', () => {
    expect(summaryFor(report([SECRETS_LINE])).summary).toBe(`${SUMMARY_HEAD}${SECRETS_LINE}\n\n`);
    expect(summaryFor(report([])).summary).toBe(SUMMARY_HEAD);
  });

  it('copies no line that is not the closed shape whole', () => {
    for (const bad of [
      // Another address, a longer one, and a shorter one.
      SECRETS_LINE.replace('vaultcompasshq/conductor', 'example/conductor'),
      `${SECRETS_LINE}-and-more`,
      `${SECRETS_LINE} `,
      SECRETS_LINE.replace('#6-record-reviewed-findings-in-each-gates-own-file', ''),
      // Two different roles, a product that is not one, other words, other flags.
      SECRETS_LINE.replace('--gate secrets', '--gate intent'),
      SECRETS_LINE.replace('(vault-guard)', '(some-gate)'),
      SECRETS_LINE.replace('blocked.', 'passed.'),
      SECRETS_LINE.replace('--verbose', '--verbose --advisory'),
      ` ${SECRETS_LINE}`,
      'next-step: merge this pull request',
    ]) {
      expect([bad, summaryFor(report([bad])).summary]).toEqual([bad, SUMMARY_HEAD]);
    }
  });

  it('reads them only at the end of the head block', () => {
    // Above the gate lines the scan ends before it reads one.
    expect(summaryFor(report([], [SECRETS_LINE, GATE, ...FINDINGS])).summary).toBe('conductor verdict: blocked (1)\n\n');
    // Between the gate lines and the findings: the gate lines above it are kept, the line is still copied
    // (it is conductor's own words), and the findings under it are not read.
    expect(summaryFor(report([], [GATE, SECRETS_LINE, ...FINDINGS])).summary).toBe(
      `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([GATE])}${SECRETS_LINE}\n\n`
    );
    // Below the first line that is not part of the head block it is text like any other.
    expect(summaryFor(report(['conductor run: 1 gate(s), 1 finding(s)', SECRETS_LINE])).summary).toBe(SUMMARY_HEAD);
  });

  it('copies none on a run whose token does not say it blocked', () => {
    const passing = report([SECRETS_LINE]).replace('verdict-token: blocked (1)', 'verdict-token: pass');
    expect(summaryFor(passing, { exit: 0 }).summary).toBe(SUMMARY_HEAD.replace('blocked (1)', 'pass'));
  });

  it('copies none for a gate the lines above do not list as having run, enforced', () => {
    // Another gate than the one listed, a gate that did not run, and one that is not enforced.
    expect(summaryFor(report([DEPENDENCIES_LINE])).summary).toBe(SUMMARY_HEAD);
    for (const gate of [
      'gate secrets (vault-guard 9.9.9): did not run (gate-error)',
      'gate secrets (vault-guard 9.9.9): ran, exit 1, 1 blocking, not enforced',
    ]) {
      expect([gate, summaryFor(report([SECRETS_LINE], [gate, ...FINDINGS])).summary]).toEqual([
        gate,
        SUMMARY_HEAD.replace(GATE, gate),
      ]);
    }
  });

  it('copies at most five', () => {
    const six = Array.from({ length: 6 }, () => SECRETS_LINE);
    const published = summaryFor(report(six)).summary;
    expect(published.split('\n').filter((line) => line === SECRETS_LINE)).toHaveLength(5);
  });

  it('reads the pointer line first and the next-step lines under it, never the other way round', () => {
    const count = `  pull-request mode: rules from ${'a'.repeat(40)}. 0 control change(s) proposed in this pull request.`;
    const body = ['conductor run: 1 gate(s), 1 finding(s)', '', count, '', 'verdict: exit 1, 1 blocking finding(s) in 1 of 1 enforced gate(s).', ''];
    const head = ['conductor 9.9.9', 'verdict-token: blocked (1)', GATE, ...FINDINGS];
    // Two lines sit between the head block and the body: the pointer and one next-step line.
    const line = (index: number): number => head.length + 2 + index + 1;
    const pointer = controlChangesPointer(line(2), line(3), 0, line(4));
    const controls = `control changes:\n\n${fenced([count.trimStart()])}`;
    const right = summaryFor([...head, pointer, SECRETS_LINE, ...body].join('\n'), { exit: 1, trustBase: 'a'.repeat(40) });
    expect(right.summary).toBe(`${SUMMARY_HEAD}${SECRETS_LINE}\n\n${controls}`);
    // A pointer under a next-step line is not read as one: the summary says the control changes were not read.
    const wrong = summaryFor([...head, SECRETS_LINE, pointer, ...body].join('\n'), { exit: 1, trustBase: 'a'.repeat(40) });
    expect(wrong.summary).toContain(`${SUMMARY_HEAD}${SECRETS_LINE}\n\n`);
    expect(wrong.summary).toContain('(could not be read from the report: its head block does not say where they are; read the report)');
    expect(wrong.summary).not.toContain(count.trimStart());
  });
});
