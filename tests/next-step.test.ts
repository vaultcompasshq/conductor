// A blocked run says what to do next: one next-step line per gate that
// blocked, in the head block of the text report, copied to the step summary.
// Which gate blocked, the two flags that, added to the same command, show its
// full report, and where the documentation says a reviewed finding is recorded.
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

import { buildProgram } from '../src/cli.js';
import {
  NEXT_STEP_DOCS,
  PREVIEW_HEADER,
  controlChangesPointer,
  couldNotRunStepLines,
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
/** dep-guard's blocking output without its threshold: it still exits 1, and no finding reconciles as blocking. */
const EXIT_ONLY_DEP_GUARD = (() => {
  const payload = JSON.parse(BLOCKING_DEP_GUARD) as { run: Record<string, unknown> };
  delete payload.run.failOn;
  return JSON.stringify(payload);
})();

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

type Verdict = 'blocks' | 'exit-only' | 'clean' | 'missing';

/** A PATH directory with a stub for each gate that is not `missing`. */
function stubs(depGuard: Verdict, vaultGuard: Verdict): string {
  const bin = tempDir();
  if (depGuard !== 'missing') {
    stubGate(bin, 'dep-guard', {
      stdout: depGuard === 'blocks' ? BLOCKING_DEP_GUARD : depGuard === 'exit-only' ? EXIT_ONLY_DEP_GUARD : CLEAN_DEP_GUARD,
      exit: depGuard === 'clean' ? 0 : 1,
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

const DOCS = 'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings';
/** The line the renderer prints for a gate that blocked. */
const reportLine = (role: string, product: string): string =>
  `next-step: ${role} (${product}) blocked. Full report: add --gate ${role} --verbose to the same command. ` +
  `Where to record a reviewed finding: ${DOCS}`;
/**
 * The line the gates step writes to the job summary for it: no flags, since an Action user cannot add any.
 * The pull request comment is named only on a pull request event, the only one the comment steps run on.
 */
const summaryLine = (role: string, product: string, event = 'push'): string =>
  `next-step: ${role} (${product}) blocked. Full report: ` +
  (event === 'pull_request' || event === 'pull_request_target'
    ? 'the pull request comment when the pr-comment input is true, and the SARIF log this action wrote.'
    : 'the SARIF log this action wrote.') +
  ` Where to record a reviewed finding: ${DOCS}`;
const DEPENDENCIES_LINE = reportLine('dependencies', 'dep-guard');
const SECRETS_LINE = reportLine('secrets', 'vault-guard');
const DEPENDENCIES_SUMMARY = summaryLine('dependencies', 'dep-guard');
const SECRETS_SUMMARY = summaryLine('secrets', 'vault-guard');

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
    // Found by content, not by index: the named findings, then the two lines, then the count line.
    const findingsAt = lines.indexOf('findings: 3 (3 blocking):');
    expect(findingsAt).toBeGreaterThan(3);
    expect(lines.slice(findingsAt + 1, findingsAt + 4).every((line) => line.startsWith('finding: BLOCKING '))).toBe(true);
    const at = lines.indexOf(DEPENDENCIES_LINE);
    expect(at).toBe(findingsAt + 4);
    expect(lines.slice(at, at + 3)).toEqual([DEPENDENCIES_LINE, SECRETS_LINE, 'conductor run: 2 gate(s), 3 finding(s)']);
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
  it('links an explicit anchor in the adopter runbook, above the section on recording reviewed findings', () => {
    expect(NEXT_STEP_DOCS).toBe(DOCS);
    const [file, anchor] = NEXT_STEP_DOCS.replace('https://github.com/vaultcompasshq/conductor/blob/main/', '').split('#');
    expect(file).toBe('docs/adopter-runbook.md');
    expect(existsSync(path.join(ROOT, file as string))).toBe(true);
    // Not a heading's own anchor, which a renumbered or reworded heading would change: an explicit one,
    // exactly once, directly above the heading (with a blank line between), and a comment that says why.
    const lines = readFileSync(path.join(ROOT, file as string), 'utf8').split('\n');
    const tag = `<a id="${anchor as string}"></a>`;
    expect(lines.filter((line) => line.includes(`id="${anchor as string}"`))).toEqual([tag]);
    const at = lines.indexOf(tag);
    expect(lines[at + 1]).toBe('');
    expect(lines[at + 2]).toMatch(/^## [0-9]+\. Record reviewed findings, in each gate's own file$/);
    expect(lines.slice(Math.max(0, at - 6), at).join(' ')).toMatch(/Released conductor versions link this section/);
  });

  it('has a row in that section for every product a line can name', () => {
    const runbook = readFileSync(path.join(ROOT, 'docs', 'adopter-runbook.md'), 'utf8');
    const start = runbook.indexOf('<a id="record-reviewed-findings"></a>');
    expect(start).toBeGreaterThan(-1);
    const section = runbook.slice(start, runbook.indexOf('\n## ', runbook.indexOf('\n## ', start) + 1));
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
    // The flags the renderer's own lines name, each one a flag in `run --help`.
    const lines = nextStepLines(runWith('blocks', 'blocks'));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      const flags = line.match(/--[a-z][a-z-]*/g) ?? [];
      expect([line, flags]).toEqual([line, ['--gate', '--verbose']]);
      for (const flag of flags) {
        expect([flag, new RegExp(`(^|[ ,])${flag}( |$)`, 'm').test(help.stdout)]).toEqual([flag, true]);
      }
    }
    expect(help.stdout).toMatch(/--gate <role>/);
  });
});

describe("the README's Quick start", () => {
  it('names only commands and flags the CLI has', () => {
    const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const start = readme.indexOf('\n## Quick start\n');
    expect(start).toBeGreaterThan(-1);
    const section = readme.slice(start, readme.indexOf('\n## ', start + 1));
    // The lines of its sh block, without their comments, then the code spans in its prose.
    const block = [...section.matchAll(/^conductor (.+?)(?: +#.*)?$/gm)].map((match) => match[1] as string);
    const prose = section.replace(/^```[\s\S]*?^```$/gm, '').replace(/\s+/g, ' ');
    const spans = [...prose.matchAll(/`conductor ([^`]+)`/g)].map((match) => match[1] as string);
    expect(block).toEqual(['init --dry-run', 'init', 'run']);
    expect(spans).toEqual(['run --stage commit', 'init --hook']);
    for (const line of [...block, ...spans]) {
      const [name, ...args] = line.split(' ');
      const command = buildProgram().commands.find((candidate) => candidate.name() === name);
      // Parsed by the CLI's own definition and not run: nothing left over, no flag it does not know.
      expect([line, command?.parseOptions(args)]).toEqual([line, { operands: [], unknown: [] }]);
      expect([undefined, 'commit', 'push', 'ci']).toContain(command?.opts().stage);
    }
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
    const full = body.slice(body.indexOf('<summary>Full report</summary>'));
    expect(full).toContain(`\n${DEPENDENCIES_LINE}\n${SECRETS_LINE}\n`);
    // The lead is the lead of the same report without the lines, character for character.
    const lead = (text: string): string => text.slice(0, text.indexOf('<details>'));
    const without = report
      .split('\n')
      .filter((line) => !line.startsWith('next-step: '))
      .join('\n');
    expect(without).not.toBe(report);
    expect(lead(body)).toBe(lead(buildCommentBody(without)));
    expect(lead(body)).not.toContain('next-step: ');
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
    options: { exit: number; advisory?: boolean; trustBase?: string; event?: string; script?: string } = { exit: 1 }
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
    const result = spawnSync('bash', ['-c', options.script ?? gatesScript], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: shim,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_PATH: '',
        GITHUB_EVENT_NAME: options.event ?? 'push',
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

  it('writes a next-step line for each one in a report conductor rendered, as text under the findings', () => {
    const run = runWith('blocks', 'blocks');
    const published = summaryFor(renderText(run, { version: '9.9.9', verbose: true }));
    expect(published.status).toBe(1);
    expect(published.output).toContain('verdict=blocked (3)');
    const lines = published.summary.split('\n');
    expect(lines.filter((line) => line.startsWith('next-step: '))).toEqual([DEPENDENCIES_SUMMARY, SECRETS_SUMMARY]);
    // Under the fenced findings, outside any code fence, a blank line between them.
    const first = lines.indexOf(DEPENDENCIES_SUMMARY);
    expect(lines.slice(first - 2, first + 4)).toEqual(['```', '', DEPENDENCIES_SUMMARY, '', SECRETS_SUMMARY, '']);
    expect(lines.slice(0, first).filter((line) => line.startsWith('```'))).toHaveLength(4);
  });

  it('writes one for a gate that blocked by its exit status alone, and for every gate after it', () => {
    const run = runWith('exit-only', 'blocks');
    expect(run.exitCode).toBe(1);
    expect(gateSummaryLines(run)[0]).toBe('gate dependencies (dep-guard 9.9.9): ran, exit 1, 0 blocking');
    expect(nextStepLines(run)).toEqual([DEPENDENCIES_LINE, SECRETS_LINE]);
    const both = summaryFor(renderText(run, { version: '9.9.9', verbose: true }));
    expect(both.status).toBe(1);
    expect(both.summary.split('\n').filter((line) => line.startsWith('next-step: '))).toEqual([
      DEPENDENCIES_SUMMARY,
      SECRETS_SUMMARY,
    ]);
    // Alone: no findings line names a blocking finding, and the line is still written.
    const alone = runWith('exit-only', 'clean');
    expect(alone.exitCode).toBe(1);
    const published = summaryFor(renderText(alone, { version: '9.9.9', verbose: true })).summary;
    expect(published.split('\n').filter((line) => line.startsWith('next-step: '))).toEqual([DEPENDENCIES_SUMMARY]);
  });

  it('does not stop at a line it does not write: the next one is still read', () => {
    // The dependencies gate is not listed, so its line is not written; the secrets line under it is.
    expect(summaryFor(report([DEPENDENCIES_LINE, SECRETS_LINE])).summary).toBe(`${SUMMARY_HEAD}${SECRETS_SUMMARY}\n\n`);
  });

  it('points at the comment only on a pull request event, at the SARIF log on every event, and names no flag an Action user cannot add', () => {
    for (const event of ['push', 'pull_request', 'pull_request_target', 'schedule']) {
      const published = summaryFor(report([SECRETS_LINE]), { exit: 1, event }).summary;
      const written = published.split('\n').filter((line) => line.startsWith('next-step: '));
      expect([event, written]).toEqual([event, [summaryLine('secrets', 'vault-guard', event)]]);
      expect([event, written[0]?.includes('the SARIF log this action wrote.')]).toEqual([event, true]);
      expect([event, written[0]?.includes('pull request comment')]).toEqual([event, event.startsWith('pull_request')]);
      expect(published).not.toContain('--gate');
      expect(published).not.toContain('--verbose');
      expect(published).not.toContain(SECRETS_LINE);
    }
  });

  it('writes them on an advisory run too, and the step exits 0 as it did', () => {
    const run = runWith('clean', 'blocks');
    const published = summaryFor(renderText(run, { version: '9.9.9', verbose: true, advisory: true }), {
      exit: 0,
      advisory: true,
    });
    expect(published.status).toBe(0);
    expect(published.output).toContain('verdict=advisory-blocked (1)');
    expect(published.summary).toContain(`\n${SECRETS_SUMMARY}\n`);
  });

  it('writes one for a hand-written line of the closed shape, and nothing when there is none', () => {
    expect(summaryFor(report([SECRETS_LINE])).summary).toBe(`${SUMMARY_HEAD}${SECRETS_SUMMARY}\n\n`);
    expect(summaryFor(report([])).summary).toBe(SUMMARY_HEAD);
  });

  it('writes nothing for a line that is not the closed shape whole', () => {
    for (const bad of [
      // Another address, a longer one, a shorter one, and the heading anchor of the first draft.
      SECRETS_LINE.replace('vaultcompasshq/conductor', 'example/conductor'),
      `${SECRETS_LINE}-and-more`,
      `${SECRETS_LINE} `,
      SECRETS_LINE.replace('#record-reviewed-findings', ''),
      SECRETS_LINE.replace('#record-reviewed-findings', '#6-record-reviewed-findings-in-each-gates-own-file'),
      // Two different roles, a product that is not one, other words, other flags.
      SECRETS_LINE.replace('--gate secrets', '--gate intent'),
      SECRETS_LINE.replace('(vault-guard)', '(some-gate)'),
      SECRETS_LINE.replace('blocked.', 'passed.'),
      SECRETS_LINE.replace('--verbose', '--verbose --advisory'),
      SECRETS_LINE.replace('add --gate secrets --verbose to the same command', 're-run with --gate secrets --verbose'),
      ` ${SECRETS_LINE}`,
      'next-step: merge this pull request',
      // The summary's own wording is not a report line.
      SECRETS_SUMMARY,
    ]) {
      expect([bad, summaryFor(report([bad])).summary]).toEqual([bad, SUMMARY_HEAD]);
    }
  });

  it('reads them only at the end of the head block', () => {
    // Above the gate lines the scan ends before it reads one.
    expect(summaryFor(report([], [SECRETS_LINE, GATE, ...FINDINGS])).summary).toBe('conductor verdict: blocked (1)\n\n');
    // Between the gate lines and the findings it is not read, and it ends the scan there: the gate lines
    // above it are kept, and neither it nor the findings under it are.
    expect(summaryFor(report([], [GATE, SECRETS_LINE, ...FINDINGS])).summary).toBe(
      `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([GATE])}`
    );
    // Directly under the gate lines with no findings block at all, for a gate whose line counts blocking
    // findings, it is not read either.
    expect(summaryFor(report([SECRETS_LINE], [GATE])).summary).toBe(`conductor verdict: blocked (1)\n\ngates:\n\n${fenced([GATE])}`);
    // Under a findings count line that names no blocking finding, for a gate whose line counts blocking
    // findings, it is not read.
    const none = ['findings: 1 (0 blocking)'];
    expect(summaryFor(report([SECRETS_LINE], [GATE, ...none])).summary).toBe(
      `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([GATE])}${fenced(none)}`
    );
    // Below the first line that is not part of the head block it is text like any other.
    expect(summaryFor(report(['conductor run: 1 gate(s), 1 finding(s)', SECRETS_LINE])).summary).toBe(SUMMARY_HEAD);
  });

  it('writes none on a run whose token does not say it blocked', () => {
    const passing = report([SECRETS_LINE]).replace('verdict-token: blocked (1)', 'verdict-token: pass');
    expect(summaryFor(passing, { exit: 0 }).summary).toBe(SUMMARY_HEAD.replace('blocked (1)', 'pass'));
  });

  it('writes none for a gate the lines above do not list as having run, enforced, and blocked', () => {
    // Another gate than the one listed, a gate that did not run, one that is not enforced (with blocking
    // findings, or with a non-zero exit alone), and one that ran enforced and blocked nothing.
    expect(summaryFor(report([DEPENDENCIES_LINE])).summary).toBe(SUMMARY_HEAD);
    for (const gate of [
      'gate secrets (vault-guard 9.9.9): did not run (gate-error)',
      'gate secrets (vault-guard 9.9.9): ran, exit 1, 1 blocking, not enforced',
      'gate secrets (vault-guard 9.9.9): ran, exit 1, 0 blocking, not enforced',
      'gate secrets (vault-guard 9.9.9): ran, exit 0, 0 blocking',
      'gate secrets (vault-guard 9.9.9): ran, no exit code, 0 blocking',
    ]) {
      expect([gate, summaryFor(report([SECRETS_LINE], [gate, ...FINDINGS])).summary]).toEqual([
        gate,
        SUMMARY_HEAD.replace(GATE, gate),
      ]);
    }
    // The same gate with a blocking count is read, with or without its version.
    const unversioned = 'gate secrets (vault-guard): ran, no exit code, 2 blocking';
    expect(summaryFor(report([SECRETS_LINE], [unversioned, ...FINDINGS])).summary).toBe(
      `${SUMMARY_HEAD.replace(GATE, unversioned)}${SECRETS_SUMMARY}\n\n`
    );
    // A gate that blocked by its exit status alone is read under a findings line that names none, or none at all.
    const exitOnly = 'gate secrets (vault-guard 9.9.9): ran, exit 1, 0 blocking';
    const none = ['findings: 1 (0 blocking)'];
    expect(summaryFor(report([SECRETS_LINE], [exitOnly, ...none])).summary).toBe(
      `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([exitOnly])}${fenced(none)}${SECRETS_SUMMARY}\n\n`
    );
    expect(summaryFor(report([SECRETS_LINE], [exitOnly])).summary).toBe(
      `conductor verdict: blocked (1)\n\ngates:\n\n${fenced([exitOnly])}${SECRETS_SUMMARY}\n\n`
    );
  });

  it('writes at most one per role, and so at most five', () => {
    const six = Array.from({ length: 6 }, () => SECRETS_LINE);
    expect(summaryFor(report(six)).summary).toBe(`${SUMMARY_HEAD}${SECRETS_SUMMARY}\n\n`);
    const roles: [string, string][] = [
      ['dependencies', 'dep-guard'],
      ['secrets', 'vault-guard'],
      ['intent', 'intent-guard'],
      ['secrets-history', 'gitleaks'],
      ['vulnerabilities', 'osv-scanner'],
    ];
    const gates = roles.map(([role, product]) => `gate ${role} (${product} 9.9.9): ran, exit 1, 1 blocking`);
    const five = roles.map(([role, product]) => reportLine(role, product));
    const published = summaryFor(report([...five, five[0] as string], [...gates, ...FINDINGS])).summary;
    expect(published.split('\n').filter((line) => line.startsWith('next-step: '))).toEqual(
      roles.map(([role, product]) => summaryLine(role, product))
    );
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
    expect(right.summary).toBe(`${SUMMARY_HEAD}${SECRETS_SUMMARY}\n\n${controls}`);
    // A pointer under a next-step line is not read as one: the summary says the control changes were not read.
    const wrong = summaryFor([...head, SECRETS_LINE, pointer, ...body].join('\n'), { exit: 1, trustBase: 'a'.repeat(40) });
    expect(wrong.summary).toContain(`${SUMMARY_HEAD}${SECRETS_SUMMARY}\n\n`);
    expect(wrong.summary).toContain('(could not be read from the report: its head block does not say where they are; read the report)');
    expect(wrong.summary).not.toContain(count.trimStart());
  });

  /**
   * A run that could not run on a pull request that also changes a gate's
   * `enabled` or `stage`, so its report carries the `what to do:` lines and a
   * preview. The preview runs whatever the exit code is. `note` goes into the
   * preview gate's section, to make the preview as long as a test needs.
   */
  const couldNotRunWithPreview = (note?: string): RunResult => {
    const previewed = runWith('clean', 'clean').gates.filter((gate) => gate.role === 'secrets');
    const gates =
      note === undefined
        ? previewed
        : previewed.map((gate) => ({
            ...gate,
            run: { ...gate.run, diagnostics: Array.from({ length: 40 }, () => ({ code: 'a-note', message: note })) },
          }));
    return {
      ...runWith('missing', 'blocks'),
      trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      proposals: [{ product: 'conductor', role: null, line: 'policy changed in this pull request' }],
      preview: { gates, findings: [], skipped: [], deferred: [], overBudget: [], threw: null },
    } as unknown as RunResult;
  };
  const oldGatesScript = (version: string): string =>
    readFileSync(path.join(FIXTURES, `action-${version}`, 'gates-step.sh'), 'utf8');

  it.each([
    ['this Action', gatesScript],
    ['the Action of 1.1.0', oldGatesScript('v1.1.0')],
    ['the Action of 1.2.3', oldGatesScript('v1.2.3')],
  ])('copies the preview count line of a report conductor rendered on a run that could not run: %s', (_name, script) => {
    const run = couldNotRunWithPreview();
    expect(run.exitCode).toBe(2);
    const report = renderText(run, { version: '9.9.9', verbose: true });
    const published = summaryFor(report, { exit: 2, script });
    expect(published.status).toBe(2);
    expect(published.summary).toContain('conductor verdict: could-not-run\n');
    expect(published.summary).toContain(
      `preview under the proposed rules:\n\n${fenced(['preview: 1 gate(s), 0 finding(s), 0 could-not-run'])}`
    );
    // The step summary never carries the lines: only the report does.
    expect(published.summary).not.toContain('what to do: ');
    // Why it can: the header is two lines under the verdict line the pointer names, and the what to do lines close the report.
    const lines = report.trimEnd().split('\n');
    const verdictAt = Number(/; verdict at report line ([0-9]+)$/m.exec(report)?.[1]);
    expect(lines[verdictAt - 1]).toMatch(/^verdict: exit 2, /);
    expect(lines.slice(verdictAt, verdictAt + 2)).toEqual(['', PREVIEW_HEADER]);
    expect(lines.slice(-3)).toEqual(['', ...couldNotRunStepLines(run)]);
  });

  it('shows the what to do lines of such a run in the comment, inside the full report, also when the preview is cut', async () => {
    interface Poster {
      buildCommentBody: (text: string) => string;
    }
    const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;
    const summaryPath: string = new URL('../scripts/lib/summary.mjs', import.meta.url).href;
    const { buildCommentBody } = (await import(posterPath)) as Poster;
    const { buildSummary } = (await import(summaryPath)) as {
      buildSummary: (text: string) => { built: boolean; reason?: string; lines: string[] };
    };
    for (const note of [undefined, 'y'.repeat(3000)]) {
      const run = couldNotRunWithPreview(note);
      const report = renderText(run, { version: '9.9.9', verbose: true });
      const steps = couldNotRunStepLines(run);
      expect(steps).toHaveLength(2);
      const body = buildCommentBody(report);
      const [lead, full] = body.split('<summary>Full report</summary>');
      expect(lead).not.toContain('what to do: ');
      expect(full).toContain(`\n\n${steps.join('\n')}\n`);
      expect(full?.includes('(preview under the proposed rules omitted: ')).toBe(note !== undefined);
      expect(full?.includes(PREVIEW_HEADER)).toBe(note === undefined);
      expect(body.length).toBeLessThan(65536);
      const summary = buildSummary(report);
      expect([summary.built, summary.reason]).toEqual([true, undefined]);
      expect(summary.lines.join('\n')).not.toContain('what to do: ');
    }
    // A released poster cuts from the preview header to the end, so over its limit it drops them with the
    // preview; the verdict sentence above them stays.
    const oldPoster = (await import(new URL('./fixtures/action-v1.2.3/pr-comment.mjs', import.meta.url).href)) as Poster;
    const oldBody = oldPoster.buildCommentBody(renderText(couldNotRunWithPreview('y'.repeat(3000)), { version: '9.9.9', verbose: true }));
    expect(oldBody).toContain('\nverdict: exit 2, ');
    expect(oldBody).not.toContain('what to do: ');
  });
});

/**
 * First-hour dry run, 2026-12-25: a run that exits 2 because one gate could
 * not run printed no next step at all, though two other gates had blocking
 * findings. The head block stays as it was (no next-step line on exit 2, the
 * shape the Action's readers hold); the report says what to do under its
 * closing verdict sentence instead, the gate that could not run first.
 */
describe('what a run that could not run says to do', () => {
  const summaryPath: string = new URL('../scripts/lib/summary.mjs', import.meta.url).href;
  const COULD_NOT_RUN_LINE =
    'what to do: first, dependencies (dep-guard) could not run, and its section above the verdict says why. Fix that and run ' +
    'the same command again: until it runs, nothing here is a clean result.';
  const blockedLine = (count: string): string =>
    `what to do: then, secrets (vault-guard) ${count}, and that stands whatever the gate that could not run ` +
    'says once it runs. Full report: add --gate secrets --verbose to the same command. Where to record a ' +
    `reviewed finding: ${DOCS}`;
  const afterVerdict = (text: string): string[] => {
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.startsWith('verdict: '));
    return lines.slice(at + 1).filter((line) => line !== '');
  };

  it('names the gate that could not run first, then the gate that blocked, under the verdict sentence', () => {
    const run = runWith('missing', 'blocks');
    expect(run.exitCode).toBe(2);
    expect(verdictToken(run, false)).toBe('could-not-run');
    const blocking = run.gates.find((gate) => gate.role === 'secrets')?.findings.filter((finding) => finding.blocking).length ?? 0;
    expect(blocking).toBeGreaterThan(0);
    for (const verbose of [false, true]) {
      const text = renderText(run, { version: '9.9.9', verbose });
      expect(text).toMatch(/^verdict: exit 2, a gate could not run \(dependencies\), so nothing here is a clean result\.$/m);
      expect(afterVerdict(text)).toEqual([COULD_NOT_RUN_LINE, blockedLine(`reported ${blocking} blocking finding(s)`)]);
      // The head block is as before: no next-step line on exit 2.
      expect(text).not.toContain('next-step: ');
      expect(text.split('\n').filter((line) => line.startsWith('what to do: '))).toHaveLength(2);
    }
  });

  it('never words the rest of the run as clean, passed or otherwise fine', () => {
    const lines = afterVerdict(renderText(runWith('missing', 'blocks'), { version: '9.9.9' }));
    // One of each kind, so the loop has something to check.
    expect(lines).toEqual([
      expect.stringMatching(/^what to do: first, dependencies /),
      expect.stringMatching(/^what to do: then, secrets /),
    ]);
    for (const line of lines) {
      expect(line).not.toMatch(/\b(otherwise|passed|pass|clean run|is clean|ok)\b/);
    }
  });

  it('says first once when more than one gate could not run, and to run again only after the last', () => {
    const run = runWith('missing', 'missing');
    expect(run.exitCode).toBe(2);
    expect(afterVerdict(renderText(run, { version: '9.9.9' }))).toEqual([
      'what to do: first, dependencies (dep-guard) could not run, and its section above the verdict says why. ' +
        'Fix that: until it runs, nothing here is a clean result.',
      'what to do: next, secrets (vault-guard) could not run either, and its section above the verdict says why. ' +
        'Fix that too and run the same command again: until it runs, nothing here is a clean result.',
    ]);
    // Beside a gate that blocked, its line speaks of both.
    const blocked = runWith('clean', 'blocks').gates.filter((gate) => gate.role === 'secrets');
    const three = {
      ...run,
      gates: [...run.gates, ...blocked.map((gate) => ({ ...gate, role: 'intent', product: 'intent-guard' }))],
    } as RunResult;
    const lines = couldNotRunStepLines(three);
    expect(lines.map((line) => line.split(' ')[3])).toEqual(['first,', 'next,', 'then,']);
    expect(lines[2]).toContain(', and that stands whatever the gates that could not run say once they run. Full report: ');
  });

  it('names only the gate that could not run when nothing else blocked', () => {
    const run = runWith('missing', 'clean');
    expect(run.exitCode).toBe(2);
    expect(afterVerdict(renderText(run, { version: '9.9.9' }))).toEqual([COULD_NOT_RUN_LINE]);
  });

  it('prints none on a clean run or on a blocked run, whose next-step lines are in the head block', () => {
    const clean = runWith('clean', 'clean');
    expect(clean.exitCode).toBe(0);
    expect(renderText(clean, { version: '9.9.9', verbose: true })).not.toContain('what to do: ');
    const blocked = runWith('blocks', 'blocks');
    expect(blocked.exitCode).toBe(1);
    expect(renderText(blocked, { version: '9.9.9', verbose: true })).not.toContain('what to do: ');
  });

  it('leaves the exit code, the token and the head block as they were, and the summary still builds', async () => {
    const run = runWith('missing', 'blocks');
    const text = renderText(run, { version: '9.9.9' });
    const head = text.split('\n').slice(0, text.split('\n').findIndex((line) => line.startsWith('conductor run: ')));
    expect(head[1]).toBe('verdict-token: could-not-run');
    expect(head.some((line) => line.startsWith('what to do: '))).toBe(false);
    expect(run.exitCode).toBe(2);
    const { buildSummary } = (await import(summaryPath)) as {
      buildSummary: (text: string, context?: object) => { built: boolean; lines: string[]; reason?: string };
    };
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toMatch(/could not run/);
  });
});
