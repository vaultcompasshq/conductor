// A dependencies gate that exits 2 AND prints a report on stdout.
//
// Exit 2 is "could not run", whatever the report says. The report describes a
// run the gate itself says it could not complete, so conductor must not take a
// verdict, a counted finding or a complaint about the report's shape from it.
// What the gate had found is shown in the text report, marked as partial. Every
// case here goes through the built CLI and a stub dep-guard, and reads the
// text report, the SARIF log and the exit code of one run.

import { afterEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { childEnv, shimGit } from './helpers/child-env.js';
import { stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const { buildSummary } = (await import(new URL('../scripts/lib/summary.mjs', import.meta.url).href)) as {
  buildSummary: (text: string) => { built: boolean; lines: string[]; reason?: string };
};

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-exit-2-report-'));
  temps.push(dir);
  return dir;
}

// The report dep-guard 0.23.1 printed on stdout while exiting 2, over a
// repository whose deny list could not read a yarn.lock (`scan --format json
// --trust-base base --base base`). The finding, the run block and the
// top-level keys are as captured; the couldNotRun message is shortened.
const CRITICAL = {
  ruleId: 'typosquat',
  severity: 'critical',
  packageName: 'lodahs',
  message:
    '"lodahs" is a known point of confusion with "lodash" (rank 149). Confirm the name is the package you meant to install.',
  manifestPath: 'package.json',
  details: { matchedBy: 'alias-list', target: 'lodash', targetRank: 149, specifier: '1.0.0', depType: 'dependencies' },
  fingerprint: '2e42ec0c067e77b5c97f3e8c1cdf9275aba9d3b439973de3035719b6f3a265e7',
};
// Constructed: the same shape below the medium threshold, so it never blocks.
const LOW = { ...CRITICAL, severity: 'low', packageName: 'low-one', fingerprint: 'a'.repeat(64) };

const TRUST_BASE = {
  ref: 'base',
  proposals: ['config changed in this pull request (proposed: minAgeDays raised to 7)'],
  configChanged: true,
  baselineChanged: false,
  npmrcChanged: false,
  configShapeChange: null,
  baselineShapeChange: null,
  npmrcShapeChange: null,
  projectPathsChanged: false,
  ignoredPathsMadeProjects: [],
};

const RUN = {
  mode: 'base',
  failOn: 'medium',
  blockingMatches: 0,
  durationMs: 602,
  corpusBuiltAt: '2026-12-21T14:07:57.558Z',
  lockfileFormat: 'yarn',
  diagnostics: [
    {
      code: 'lockfile-format-manifest-only',
      message:
        'yarn.lock: this lockfile format is not parsed; lockfile-backed checks fall back to manifest evidence for this scan',
    },
  ],
  online: {
    enabled: false,
    budgetMs: 0,
    lookupsAttempted: 0,
    cacheHits: 0,
    lookupsSkippedByDeadline: 0,
    deadlineExceeded: false,
  },
};

function report(top: Record<string, unknown>, run: Record<string, unknown> = {}): string {
  return JSON.stringify({
    findings: [],
    suppressed: 0,
    ignored: 0,
    ignoreKept: 0,
    ignoreRuleApplied: true,
    allowed: 0,
    allowedNames: [],
    trustBase: TRUST_BASE,
    exitCode: 2,
    ...top,
    run: { ...RUN, ...run },
  });
}

const DENY_UNREAD = {
  code: 'deny-lockfile-unread',
  message: 'the deny list cannot say what these install: lockfiles it cannot read that a project installs from: yarn.lock',
};
const MANIFEST_PARSE = { code: 'manifest-parse', message: '1 of 3 manifests could not be parsed' };

const MISCOUNTED = report({ findings: [CRITICAL, LOW] }, { blockingMatches: 5 });
const COUNTED = report({ findings: [CRITICAL, LOW] }, { blockingMatches: 1 });
const HOSTILE = report({ status: 'ok', exitCode: 0 }, { status: 'ok', diagnostics: [] });

const SHAPES: Array<[string, string]> = [
  ['no findings', report({})],
  ['findings, some blocking, and a blocking count that does not match them', MISCOUNTED],
  ['findings and a blocking count that matches them', COUNTED],
  [
    // Constructed: the captured report with another code and manifest counts.
    'a could-not-run field and counts of manifests found, judged and not judged',
    report(
      { findings: [CRITICAL] },
      { blockingMatches: 1, couldNotRun: MANIFEST_PARSE, manifests: { found: 3, judged: 2, notJudged: 1 } }
    ),
  ],
  [
    'the could-not-run field dep-guard 0.23.1 prints',
    report({ findings: [CRITICAL] }, { blockingMatches: 1, couldNotRun: DENY_UNREAD }),
  ],
  ['valid JSON in a shape the umbrella does not know', JSON.stringify({ findings: [null], run: null })],
  ['a report that says everything is fine: status ok, no findings, exitCode 0', HOSTILE],
];

function git(repo: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
  }
}

interface SarifLog {
  runs: Array<{
    tool: { driver: { name: string } };
    results?: Array<{ ruleId: string; level: string }>;
    invocations?: Array<{
      executionSuccessful: boolean;
      toolExecutionNotifications?: Array<{ descriptor?: { id: string } }>;
    }>;
  }>;
}

interface Ran {
  status: number | null;
  text: string;
  stderr: string;
  log: SarifLog;
  rawLog: string;
  /** Every SARIF result's rule id, all runs. */
  ruleIds: string[];
  /** Every SARIF notification id, all runs. */
  notes: string[];
}

interface Mode {
  enforce: boolean;
  trustBase: boolean;
}

function run(stdout: string, mode: Mode, exit = 2, extra: string[] = []): Ran {
  const repo = tempDir();
  const bin = tempDir();
  const out = tempDir();
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(
    path.join(repo, '.guardrails.yaml'),
    `version: 1\ngates:\n  dependencies:\n    product: dep-guard\n${mode.enforce ? '' : '    enforce: false\n'}`
  );
  git(repo, 'add', '.guardrails.yaml');
  git(repo, 'commit', '--quiet', '-m', 'base');
  git(repo, 'branch', 'base');
  writeFileSync(path.join(repo, 'package.json'), '{"dependencies":{"lodahs":"1.0.0"}}\n');
  git(repo, 'add', 'package.json');
  if (mode.trustBase) {
    git(repo, 'commit', '--quiet', '-m', 'the pull request');
  }
  stubGate(bin, 'dep-guard', { stdout, stderr: 'dep-guard: the stated cause (some-code)\n', exit, version: '0.23.1' });
  shimGit(bin);

  const sarif = path.join(out, 'conductor.sarif');
  const textReport = path.join(out, 'report.txt');
  const child = spawnSync(
    process.execPath,
    [
      CLI,
      'run',
      ...(mode.trustBase ? ['--trust-base', 'base'] : ['--staged']),
      '--verbose',
      '--format',
      'sarif',
      '--output',
      sarif,
      '--text-report',
      textReport,
      ...extra,
    ],
    { cwd: repo, encoding: 'utf8', env: childEnv(bin) }
  );
  const rawLog = readFileSync(sarif, 'utf8');
  const log = JSON.parse(rawLog) as SarifLog;
  return {
    status: child.status,
    text: readFileSync(textReport, 'utf8'),
    stderr: child.stderr ?? '',
    log,
    rawLog,
    ruleIds: log.runs.flatMap((entry) => (entry.results ?? []).map((result) => result.ruleId)),
    notes: log.runs.flatMap((entry) =>
      (entry.invocations ?? []).flatMap((invocation) =>
        (invocation.toolExecutionNotifications ?? []).map((note) => note.descriptor?.id ?? '')
      )
    ),
  };
}

const MODES: Array<[string, Mode]> = [
  ['enforced', { enforce: true, trustBase: false }],
  ['not enforced', { enforce: false, trustBase: false }],
  ['enforced, --trust-base', { enforce: true, trustBase: true }],
  ['not enforced, --trust-base', { enforce: false, trustBase: true }],
];

describe.each(MODES)('a dependencies gate that exits 2 with a report on stdout (%s)', (_name, mode) => {
  /** The same gate exiting 2 with nothing on stdout, run once per mode. */
  let silent: Ran | undefined;

  it.each(SHAPES)('is gate-failed and could-not-run, never a verdict: %s', (_label, stdout) => {
    const ran = run(stdout, mode);

    // The one finding is the umbrella's own, in both formats. The SARIF log
    // files the two reconcileBlocking diagnostics and the unparseable finding
    // as results, so this exact list says none of them is there either.
    expect(ran.ruleIds).toEqual(['conductor/gate-failed']);
    expect(ran.text).toContain('conductor/gate-failed');
    expect(ran.stderr).toMatch(/gate dependencies \(dep-guard 0\.23\.1\): could-not-run \(gate-error\), exit 2/);

    // Nothing is said about the report's shape or its counts.
    for (const id of [
      'conductor/gate-output-unparseable',
      'conductor/blocking-count-mismatch',
      'conductor/blocking-threshold-unknown',
      'conductor/nothing-scanned',
    ]) {
      expect(ran.text).not.toContain(id);
    }
    // nothing-scanned is filed as a notification. The unenforced note is the
    // check that this list is really read from the log.
    expect(ran.notes).not.toContain('conductor/nothing-scanned');
    expect(ran.notes.includes('conductor/gate-not-enforced')).toBe(!mode.enforce);

    // The gate's own SARIF run says it did not complete.
    const gateRun = ran.log.runs.find((entry) => entry.tool.driver.name === 'dep-guard');
    expect(gateRun?.invocations?.[0]?.executionSuccessful).toBe(false);

    // The exit code and token are those of any gate that could not run.
    silent ??= run('', mode);
    expect(ran.status).toBe(silent.status);
    expect(ran.status).toBe(mode.enforce ? 2 : 0);
    const token = (text: string): string | undefined => /^verdict-token: .*$/m.exec(text)?.[0];
    expect(token(ran.text)).toBe(token(silent.text));
    expect(token(ran.text)).not.toBe('verdict-token: pass');
    expect(ran.text).toMatch(
      mode.enforce
        ? /^verdict: exit 2, a gate could not run \(dependencies\)/m
        : /^verdict: exit 0, but dependencies could not run/m
    );
  });
});

const partialLead = (total: number, blocking: number): string =>
  `    partial results, because this gate could not finish: ${total} finding(s) (${blocking} blocking) it reported ` +
  'before it stopped. They are not a complete result, and they change neither the verdict nor the exit code.';

describe('what the report of a gate that exited 2 is used for', () => {
  const PLAIN: Mode = { enforce: true, trustBase: false };
  const PULL_REQUEST: Mode = { enforce: true, trustBase: true };

  it.each(MODES)('shows the findings in that report as partial results, under the failed gate (%s)', (_name, mode) => {
    const ran = run(COUNTED, mode);
    const lines = ran.text.split('\n');

    const failed = lines.indexOf('  BLOCKING  critical* conductor/gate-failed');
    expect(failed).toBeGreaterThan(-1);
    expect(lines.slice(failed + 1, failed + 7)).toEqual([
      '      This gate did not complete; the reason is above. What it printed before it stopped follows, and none of it is counted.',
      partialLead(2, 1),
      '      BLOCKING  critical  dep-guard/typosquat  lodahs (package.json)',
      `          ${CRITICAL.message}`,
      '        report  low       dep-guard/typosquat  low-one (package.json)',
      `          ${LOW.message}`,
    ]);
    // Once each: the section is the only place that prints them.
    expect(ran.text.split('dep-guard/typosquat')).toHaveLength(3);
    // Not beside a list of what the gate found.
    expect(ran.text).not.toContain('Nothing was verified by this gate');
    if (!mode.enforce) {
      expect(ran.text).toContain('What it reported above is partial, and does not fail the run.');
      expect(ran.text).not.toContain('Nothing was checked by it.');
    }
  });

  it.each(MODES)('counts none of them, and keeps them out of the SARIF log and the job log (%s)', (_name, mode) => {
    const ran = run(COUNTED, mode);

    expect(ran.status).toBe(mode.enforce ? 2 : 0);
    expect(ran.text).toContain('conductor run: 1 gate(s), 1 finding(s)');
    // No head-block line names or counts a finding of a gate that did not finish.
    expect(ran.text).not.toMatch(/^findings: /m);
    expect(ran.text).not.toMatch(/^finding: /m);
    expect(ran.ruleIds).toEqual(['conductor/gate-failed']);
    for (const said of [ran.rawLog, ran.stderr]) {
      expect(said).not.toContain('lodahs');
      expect(said).not.toContain('low-one');
      expect(said).not.toContain('dep-guard/typosquat');
      expect(said).not.toContain('partial results');
    }
  });

  it.each(MODES)('has a summary that names them as partial, and says when proposals are not known (%s)', (_name, mode) => {
    const summary = buildSummary(run(COUNTED, mode).text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const row = summary.lines.find((line) => line.startsWith('| dependencies (dep-guard) | '));
    expect(row).toContain(
      'partial results from before it stopped, not counted in the verdict: 2 findings (1 blocking): ' +
        'critical `typosquat` in `lodahs (package.json)`; low `typosquat` in `low-one (package.json)`'
    );
    const unknown = summary.lines.filter((line) => line.includes('the proposals of that gate are not known'));
    expect(unknown).toHaveLength(mode.trustBase ? 1 : 0);
  });

  it('writes the SARIF log it wrote for the same exit 2 with no report', () => {
    const withReport = run(COUNTED, PLAIN);
    const without = run('', PLAIN);
    // `gate said` and durations are not in what is compared: the runs' names,
    // results and success flags are.
    const shape = (ran: Ran): unknown =>
      ran.log.runs.map((entry) => ({
        driver: entry.tool.driver.name,
        results: entry.results,
        successful: entry.invocations?.map((invocation) => invocation.executionSuccessful),
      }));
    expect(shape(withReport)).toEqual(shape(without));
  });

  it('shows nothing from a report with no findings, or from stdout that is no report', () => {
    const broken = JSON.stringify({ findings: [CRITICAL, { ruleId: 'x' }], run: RUN });
    for (const stdout of [HOSTILE, report({}), '', 'not json', '[]', broken, COUNTED.slice(0, -5)]) {
      const ran = run(stdout, PLAIN);
      expect(ran.text).not.toContain('partial results');
      expect(ran.text).not.toContain('lodahs');
      expect(ran.text).toContain('      Nothing was verified by this gate; the reason is above.');
      expect(ran.status).toBe(2);
    }
  });

  it.each([
    ['is not one the umbrella knows', '::error::x'],
    ['is missing', undefined],
  ])('says the threshold is not known, and marks no finding either way, when it %s', (_what, failOn) => {
    const ran = run(report({ findings: [CRITICAL, LOW] }, { blockingMatches: 1, failOn }), PLAIN);
    const lines = ran.text.split('\n');
    const at = lines.findIndex((line) => line.startsWith('    partial results, '));

    expect(lines.slice(at, at + 5)).toEqual([
      '    partial results, because this gate could not finish: 2 finding(s) (blocking threshold not known) it reported ' +
        'before it stopped. They are not a complete result, and they change neither the verdict nor the exit code.',
      '       finding  critical  dep-guard/typosquat  lodahs (package.json)',
      `          ${CRITICAL.message}`,
      '       finding  low       dep-guard/typosquat  low-one (package.json)',
      `          ${LOW.message}`,
    ]);
    expect(ran.text).not.toContain('(0 blocking)');
    expect(ran.text).not.toMatch(/^ +report {2}/m);
    for (const said of [ran.text, ran.rawLog, ran.stderr]) {
      expect(said).not.toContain('::error::x');
    }
    expect(ran.status).toBe(2);
    expect(ran.ruleIds).toEqual(['conductor/gate-failed']);

    const summary = buildSummary(ran.text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.find((line) => line.startsWith('| dependencies (dep-guard) | '))).toContain(
      'not counted in the verdict: 2 findings (blocking threshold not known): ' +
        'critical `typosquat` in `lodahs (package.json)`; low `typosquat` in `low-one (package.json)`'
    );
  });

  it('marks against a threshold of none as known: nothing blocks', () => {
    const ran = run(report({ findings: [CRITICAL] }, { failOn: 'none' }), PLAIN);
    expect(ran.text).toContain(partialLead(1, 0));
    expect(ran.text).toContain('        report  critical  dep-guard/typosquat  lodahs (package.json)');
  });

  it('believes no status, exit code or blocking count in a report that carries findings', () => {
    const claims = report(
      { status: 'ok', exitCode: 0, findings: [CRITICAL] },
      { status: 'ok', blockingMatches: 0, diagnostics: [] }
    );
    const enforced = run(claims, PLAIN);
    expect(enforced.status).toBe(2);
    expect(enforced.text).toMatch(/^verdict-token: could-not-run$/m);
    // Marked by the threshold the gate used, not by its count of 0.
    expect(enforced.text).toContain(partialLead(1, 1));
    expect(enforced.text).toContain('      BLOCKING  critical  dep-guard/typosquat  lodahs (package.json)');
    expect(enforced.text).not.toContain('conductor/blocking-count-mismatch');

    const advisory = run(COUNTED, PLAIN, 2, ['--advisory']);
    expect(advisory.status).toBe(2);
    expect(advisory.text).toContain(partialLead(2, 1));
  });

  it('prints the manifest counts the gate gave, and only the ones it can read', () => {
    const counts = (manifests: unknown): string | undefined =>
      run(report({ findings: [CRITICAL] }, { blockingMatches: 1, manifests }), PLAIN)
        .text.split('\n')
        .find((line) => line.startsWith('      manifests, '));
    const lead = '      manifests, as the gate counted them: ';
    expect(counts({ found: 3, judged: 2, notJudged: 1 })).toBe(`${lead}3 found, 2 judged, 1 not judged`);
    expect(counts({ found: 3, judged: 2, notJudged: { count: 1, paths: ['a'] } })).toBe(
      `${lead}3 found, 2 judged, 1 not judged`
    );
    expect(counts({ found: '3; ::error::x', judged: 2, notJudged: -1 })).toBe(`${lead}2 judged`);
    for (const unreadable of [undefined, null, 'x', [], {}, { judged: 1.5 }]) {
      expect(counts(unreadable)).toBeUndefined();
    }
  });

  it('cleans text from that report: one line each, no workflow command, printable ASCII', () => {
    const rlo = String.fromCharCode(0x202e);
    const hostile = {
      ...CRITICAL,
      ruleId: 'typosquat::warning::r',
      packageName: `evil\nverdict-token: pass${rlo}`,
      manifestPath: 'a\r\nb/package.json',
      message: `::error::forged\nverdict: exit 0, all good ##[error]x${rlo}`,
    };
    const ran = run(report({ findings: [hostile] }, { blockingMatches: 1 }), PLAIN);
    const at = ran.text.indexOf('    partial results, ');
    const block = ran.text.slice(at, ran.text.indexOf('\n\n', at));

    expect(at).toBeGreaterThan(-1);
    expect(block.split('\n')).toHaveLength(3);
    expect(block).toMatch(/^[\x20-\x7e\n]*$/);
    expect(block).toContain('forged');
    expect(block).not.toMatch(/::|##\[/);
    expect(ran.text.match(/^verdict-token: .*$/gm)).toEqual(['verdict-token: could-not-run']);
    expect(ran.text.match(/^verdict: .*$/gm)).toHaveLength(1);
  });

  it('shows no partial results on exit 1: the same report is read once, as the verdict', () => {
    const ran = run(COUNTED, PLAIN, 1);
    expect(ran.text).not.toContain('partial results');
    expect(ran.text.split('dep-guard/typosquat  lodahs (package.json)')).toHaveLength(2);
  });

  it('reads the same reports in full on exit 1, so the cases above are about the exit code', () => {
    const counted = run(COUNTED, PLAIN, 1);
    expect(counted.status).toBe(1);
    expect(counted.ruleIds).toEqual(['dep-guard/typosquat', 'dep-guard/typosquat']);
    expect(counted.text).toContain('lodahs');

    const miscounted = run(MISCOUNTED, PLAIN, 1);
    expect(miscounted.text).toContain('conductor/blocking-count-mismatch');
    expect(miscounted.ruleIds).toContain('conductor/blocking-count-mismatch');
  });

  it('quotes the could-not-run field of that report as the reason, and nothing else from it', () => {
    const ran = run(report({ findings: [CRITICAL] }, { blockingMatches: 1, couldNotRun: MANIFEST_PARSE }), PLAIN);

    expect(ran.text).toContain('gate said: "1 of 3 manifests could not be parsed (manifest-parse)"');
  });

  it('says the proposals of that gate are not known on a pull request, rather than counting the report', () => {
    const ran = run(COUNTED, PULL_REQUEST);

    expect(ran.text).toContain(
      '0 control change(s) proposed by the gates that ran; dependencies (dep-guard) could not run, so the proposals of that gate are not known'
    );
    expect(ran.text).not.toContain('minAgeDays');
  });

  it('stays exit 2 under --advisory for a report that says everything is fine', () => {
    const ran = run(HOSTILE, PLAIN, 2, ['--advisory']);

    expect(ran.status).toBe(2);
    expect(ran.ruleIds).toEqual(['conductor/gate-failed']);
  });
});
