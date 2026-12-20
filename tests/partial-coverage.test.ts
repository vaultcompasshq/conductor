// The vulnerabilities gate says when its coverage was partial.
//
// When osv-scanner is handed lockfiles but part of the repository's
// dependencies is not covered (a pyproject.toml with no lockfile, a
// requirements file that failed the pin check, an Android build.gradle),
// the gate's line reads like a full run ("ran, exit 0, 0 blocking") and only
// the conductor/manifests-not-handed note lower down said otherwise. Now
// the report says it on its own line, "not-covered: vulnerabilities
// (osv-scanner): Python (no lockfile), Gradle (no lockfile)", directly under
// the count line, and under the gate's section header; the job log line, the
// one-line summary of a clean run and the gate's SARIF run say it too, and
// the step summary and the pull request comment show it under the gate rows.
// The gate's own line is left byte for byte as it was, because an Action of
// 1.2.3 or earlier matches it whole (the compatibility check below).
// Workflow and container files stay in the note only.
//
// Reporting only: the exit code, the blocking count and every rule id are
// what they were.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import type { Finding } from '../src/envelope.js';
import type { GateOutcome } from '../src/gate-runner.js';
import { renderSarif } from '../src/output-sarif.js';
import { gateLogLines, gateSummaryLine, gateSummaryLines, notCoveredLines, renderText } from '../src/output-text.js';
import { POLICY_FILE_NAME, parsePolicy } from '../src/policy.js';
import { type RunResult, runAll } from '../src/run.js';
import { lockBody, stubOsv } from './helpers/osv-stub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-partial-coverage-'));
  temps.push(dir);
  return dir;
}

const PARTIAL = [
  { ecosystem: 'Python', reasons: ['no lockfile'] },
  { ecosystem: 'Gradle', reasons: ['no lockfile'] },
] as const;

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    schemaVersion: 1,
    product: 'osv-scanner',
    productVersion: '2.4.0',
    ruleId: 'osv-scanner/GHSA-aaaa-bbbb-cccc',
    severity: 'high',
    severityIsDerived: false,
    blocking: true,
    message: 'GHSA-aaaa-bbbb-cccc in lodash',
    subject: { kind: 'package', name: 'lodash', manifest: 'package-lock.json' },
    fingerprint: null,
    details: { version: '4.17.20' },
    ...overrides,
  };
}

function osvOutcome(overrides: Partial<GateOutcome> = {}): GateOutcome {
  return {
    role: 'vulnerabilities',
    product: 'osv-scanner',
    stage: 'ci',
    enforce: true,
    productVersion: '2.4.0',
    argv: [],
    binary: null,
    exitCode: 0,
    durationMs: 1,
    couldNotRun: null,
    findings: [],
    run: { failOn: 'any', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: '',
    ...overrides,
  } as GateOutcome;
}

function result(gates: GateOutcome[], exitCode: number): RunResult {
  const findings = gates.flatMap((gate) => gate.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-20T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: null,
    proposals: [],
    summary: { blocking: findings.filter((each) => each.blocking).length, byProduct: {}, bySeverity: {} },
    exitCode,
  };
}

const blockedPartial = (): GateOutcome =>
  osvOutcome({ exitCode: 1, findings: [finding()], notCovered: PARTIAL.map((entry) => ({ ...entry, reasons: [...entry.reasons] })) });

const NOT_COVERED_LINE = 'not-covered: vulnerabilities (osv-scanner): Python (no lockfile), Gradle (no lockfile)';

describe('the per-gate line stays byte for byte what an Action of 1.2.3 reads', () => {
  it('never carries the list, partial or not, enforced or not', () => {
    expect(gateSummaryLine(blockedPartial())).toBe('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking');
    expect(gateSummaryLine({ ...blockedPartial(), enforce: false })).toBe(
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking, not enforced'
    );
    expect(gateSummaryLine(osvOutcome())).toBe('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 0, 0 blocking');
  });
});

describe('the not-covered line and the job log', () => {
  it('names the uncovered ecosystems, by name and why, on its own line', () => {
    expect(notCoveredLines(result([blockedPartial()], 1))).toEqual([NOT_COVERED_LINE]);
    expect(notCoveredLines(result([osvOutcome()], 0))).toEqual([]);
    expect(notCoveredLines(result([osvOutcome({ notCovered: [] })], 0))).toEqual([]);
  });

  it('says it at the end of the job log line too', () => {
    const [line] = gateLogLines(result([blockedPartial()], 1));
    expect(line).toBe(
      'conductor: gate vulnerabilities (osv-scanner 2.4.0): findings (1, 1 blocking), exit 1; not covered: Python (no lockfile), Gradle (no lockfile)'
    );
    const [covered] = gateLogLines(result([osvOutcome()], 0));
    expect(covered).toBe('conductor: gate vulnerabilities (osv-scanner 2.4.0): ok, exit 0');
  });

  it('says nothing about coverage for a gate that did not run, anywhere', () => {
    const notRun = osvOutcome({
      exitCode: null,
      couldNotRun: { reason: 'timed-out', detail: 'x' },
      notCovered: [{ ecosystem: 'Python', reasons: ['no lockfile'] }],
    });
    const run = result([notRun], 2);
    expect(gateSummaryLine(notRun)).toBe('gate vulnerabilities (osv-scanner 2.4.0): did not run (timed-out)');
    expect(notCoveredLines(run)).toEqual([]);
    const [line] = gateLogLines(run);
    expect(line).not.toContain('not covered');
    const text = renderText(run, { version: '9.9.9', verbose: true });
    expect(text).not.toContain('not covered');
    expect(text).not.toContain('not-covered');
  });
});

describe('the text report', () => {
  it('leaves the head block alone and prints the line directly under the count line', () => {
    const run = result([blockedPartial()], 1);
    const lines = renderText(run, { version: '9.9.9', verbose: true }).split('\n');
    expect(lines.slice(0, 3)).toEqual([
      'conductor 9.9.9',
      'verdict-token: blocked (1)',
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking',
    ]);
    const count = lines.indexOf('conductor run: 1 gate(s), 1 finding(s)');
    expect(count).toBeGreaterThan(2);
    expect(lines[count + 1]).toBe(NOT_COVERED_LINE);
    expect(lines.filter((line) => line.startsWith('not-covered: '))).toHaveLength(1);
  });

  it('says it under the gate section header too', () => {
    const lines = renderText(result([blockedPartial()], 1), { version: '9.9.9', verbose: true }).split('\n');
    const at = lines.indexOf('  not covered: Python (no lockfile), Gradle (no lockfile)');
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]).toMatch(/osv-scanner/);
    expect(lines[at - 2]).toBe('');
  });

  it('prints neither line for a fully covered gate', () => {
    const text = renderText(result([osvOutcome({ exitCode: 1, findings: [finding()] })], 1), { version: '9.9.9', verbose: true });
    expect(text).not.toContain('not-covered');
    expect(text).not.toContain('not covered');
  });

  it('says it in the one-line summary of a clean run, which has no gate line', () => {
    const partial = renderText(result([osvOutcome({ notCovered: [{ ecosystem: 'Python', reasons: ['no lockfile'] }] })], 0));
    expect(partial.trimEnd().split('\n')).toHaveLength(1);
    expect(partial).toContain(' Not covered by vulnerabilities (osv-scanner): Python (no lockfile).');
    const covered = renderText(result([osvOutcome()], 0));
    expect(covered).not.toContain('Not covered');
  });
});

describe('the SARIF log', () => {
  it('puts the list on the gate run as properties.notCovered, and nothing when fully covered', () => {
    const log = JSON.parse(renderSarif(result([blockedPartial()], 1), '9.9.9')) as {
      runs: Array<{ tool: { driver: { name: string } }; properties?: Record<string, unknown> }>;
    };
    const osv = log.runs.find((run) => run.tool.driver.name === 'osv-scanner');
    expect(osv?.properties?.notCovered).toEqual([
      { ecosystem: 'Python', reasons: ['no lockfile'] },
      { ecosystem: 'Gradle', reasons: ['no lockfile'] },
    ]);
    const clean = JSON.parse(renderSarif(result([osvOutcome()], 0), '9.9.9')) as typeof log;
    expect(clean.runs.find((run) => run.tool.driver.name === 'osv-scanner')?.properties).not.toHaveProperty('notCovered');
  });
});

describe('the pull request comment', () => {
  const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;

  type Poster = {
    headBlock: (text: string) => { gates: string[]; findings: string[]; notCovered: string[] } | null;
    buildCommentBody: (text: string) => string;
  };

  it('reads the not-covered line under the count line and shows it under the gate rows', async () => {
    const poster = (await import(posterPath)) as Poster;
    for (const gate of [blockedPartial(), { ...blockedPartial(), enforce: false }, osvOutcome()]) {
      const run = result([gate], gate.enforce && gate.exitCode === 1 ? 1 : 0);
      const text = renderText(run, { version: '9.9.9', verbose: true });
      const head = poster.headBlock(text);
      expect(head?.gates).toEqual(gateSummaryLines(run));
      expect(head?.notCovered).toEqual(notCoveredLines(run));
      const body = poster.buildCommentBody(text);
      const lead = body.slice(0, body.indexOf('<details'));
      const under = notCoveredLines(run).map((line) => `${line}\n`).join('');
      expect(lead).toContain(`${gateSummaryLine(gate)}\n${under}\`\`\``);
    }
    // Every ecosystem at once, each with every reason it can have, still
    // fits the closed shape and the 600-character line limit both readers
    // apply.
    const reasons: Record<string, string[]> = {
      Python: ['no lockfile', 'requirements not pinned'],
      Go: ['no lockfile', 'unreadable lockfile'],
      CocoaPods: ['no lockfile', 'unreadable lockfile'],
      Deno: ['unreadable lockfile'],
    };
    const all = osvOutcome({
      productVersion: '9'.repeat(64),
      exitCode: 1,
      enforce: false,
      findings: [finding()],
      notCovered: [
        'JavaScript', 'Python', 'Go', 'Rust', 'Ruby', 'PHP', 'Maven', 'Gradle', 'Swift', 'CocoaPods', 'Elixir', 'Dart', 'Deno',
      ].map((ecosystem) => ({ ecosystem, reasons: reasons[ecosystem] ?? ['no lockfile'] })) as GateOutcome['notCovered'],
    });
    const allLines = notCoveredLines(result([all], 0));
    expect(allLines).toHaveLength(1);
    expect((allLines[0] ?? '').length).toBeLessThan(600);
    const text = renderText(result([all], 0), { version: '9.9.9', verbose: true });
    expect(poster.headBlock(text)?.gates).toEqual([gateSummaryLine(all)]);
    expect(poster.headBlock(text)?.notCovered).toEqual(allLines);
  });

  it('never reads a line of that shape anywhere but directly under the count line', async () => {
    const poster = (await import(posterPath)) as Poster;
    const lines = renderText(result([osvOutcome({ exitCode: 1, findings: [finding()] })], 1), {
      version: '9.9.9',
      verbose: true,
    }).split('\n');
    const count = lines.findIndex((line) => line.startsWith('conductor run: '));
    const moved = [...lines.slice(0, count + 2), NOT_COVERED_LINE, ...lines.slice(count + 2)].join('\n');
    expect(poster.headBlock(moved)?.notCovered).toEqual([]);
    expect(poster.buildCommentBody(moved).slice(0, poster.buildCommentBody(moved).indexOf('<details'))).not.toContain(
      'not-covered'
    );
  });
});

describe('the step summary the Action writes', () => {
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
    runs: { steps: Array<{ id?: string; run?: string }> };
  };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  function summaryFor(body: string, exitCode: number, script = gatesScript): string {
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
        `exit ${exitCode}`,
        '',
      ].join('\n')
    );
    chmodSync(shim, 0o755);
    const summary = path.join(dir, 'summary.md');
    writeFileSync(summary, '');
    writeFileSync(path.join(dir, 'github-output.txt'), '');
    const run = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: shim,
        GITHUB_OUTPUT: path.join(dir, 'github-output.txt'),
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
      },
    });
    expect(run.status).toBe(exitCode);
    return readFileSync(summary, 'utf8');
  }

  it('copies the gate row, the not-covered line under it, the findings and the next-step line of a blocked partial gate', () => {
    const run = result([blockedPartial()], 1);
    const summary = summaryFor(renderText(run, { version: '9.9.9', verbose: true }), 1);
    expect(summary).toContain(
      `gates:\n\n\`\`\`text\ngate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking\n${NOT_COVERED_LINE}\n\`\`\`\n`
    );
    expect(summary).toContain('findings: 1 (1 blocking):\n');
    expect(summary).toMatch(/next-step: vulnerabilities \(osv-scanner\) blocked\. /);
  });

  it('writes the next-step line of a partial gate that blocked by its exit code alone', () => {
    const run = result([osvOutcome({ exitCode: 1, notCovered: [...PARTIAL].map((entry) => ({ ...entry, reasons: [...entry.reasons] })) })], 1);
    const text = renderText(run, { version: '9.9.9', verbose: true });
    expect(text).toContain('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 0 blocking\n');
    expect(text).toMatch(/^next-step: vulnerabilities \(osv-scanner\) blocked\. /m);
    const summary = summaryFor(text, 1);
    expect(summary).toContain(`ran, exit 1, 0 blocking\n${NOT_COVERED_LINE}\n`);
    expect(summary).toMatch(/next-step: vulnerabilities \(osv-scanner\) blocked\. /);
  });

  it('never copies a line of that shape anywhere but directly under the count line', () => {
    const lines = renderText(result([osvOutcome({ exitCode: 1, findings: [finding()] })], 1), {
      version: '9.9.9',
      verbose: true,
    }).split('\n');
    const count = lines.findIndex((line) => line.startsWith('conductor run: '));
    const moved = [...lines.slice(0, count + 2), NOT_COVERED_LINE, ...lines.slice(count + 2)].join('\n');
    expect(summaryFor(moved, 1)).not.toContain('not-covered');
  });

  // THE COMPATIBILITY CHECK. A workflow can pin the Action at v1.2.3 and
  // install this conductor through conductor-version. Both readers that
  // release shipped (tests/fixtures/action-v1.2.3/, its gates step and its
  // comment poster, unchanged) stop at the first head-block line they do not
  // know, so a partial run's report must carry nothing they do not know
  // above the count line: every gate row, every named finding and every
  // next-step line has to survive, a row after the vulnerabilities gate's
  // included. The not-covered line sits after the count line, where those
  // readers never look; the readers of this release read it there.
  describe('an Action of 1.2.3 handed the report of a partial run from this conductor', () => {
    const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'action-v1.2.3');
    const oldGatesScript = readFileSync(path.join(FIXTURE, 'gates-step.sh'), 'utf8');
    const depFinding = finding({
      product: 'dep-guard',
      productVersion: '0.23.0',
      ruleId: 'dep-guard/typosquat',
      message: 'left-pad looks like a typosquat',
      subject: { kind: 'package', name: 'lef-tpad', manifest: 'package.json' },
    });
    const partialRun = (): RunResult =>
      result(
        [
          blockedPartial(),
          osvOutcome({
            role: 'dependencies',
            product: 'dep-guard',
            productVersion: '0.23.0',
            exitCode: 1,
            findings: [depFinding],
          }),
        ],
        1
      );

    it('keeps every gate row, finding and next-step line in the step summary and the comment lead', async () => {
      const run = partialRun();
      const text = renderText(run, { version: '9.9.9', verbose: true });
      const gates = gateSummaryLines(run);
      const reportLines = text.split('\n');
      const findings = reportLines.filter((line) => line.startsWith('finding: BLOCKING '));
      expect(gates).toHaveLength(2);
      expect(findings).toHaveLength(2);

      const oldSummary = summaryFor(text, 1, oldGatesScript);
      for (const line of [...gates, 'findings: 2 (2 blocking):', ...findings]) {
        expect([line, oldSummary.includes(`${line}\n`)]).toEqual([line, true]);
      }
      for (const role of ['vulnerabilities (osv-scanner)', 'dependencies (dep-guard)']) {
        expect([role, oldSummary.includes(`next-step: ${role} blocked. `)]).toEqual([role, true]);
      }
      expect(oldSummary).not.toContain('could not be read');

      const oldPoster = (await import(new URL('./fixtures/action-v1.2.3/pr-comment.mjs', import.meta.url).href)) as {
        headBlock: (text: string) => { gates: string[]; findings: string[] } | null;
        buildCommentBody: (text: string) => string;
      };
      const oldHead = oldPoster.headBlock(text);
      expect(oldHead?.gates).toEqual(gates);
      expect(oldHead?.findings).toEqual(['findings: 2 (2 blocking):', ...findings]);
      const body = oldPoster.buildCommentBody(text);
      const lead = body.slice(0, body.indexOf('<details'));
      for (const line of [...gates, ...findings]) {
        expect([line, lead.includes(`${line}\n`)]).toEqual([line, true]);
      }
      // Neither old reader shows the not-covered line; this release's do.
      expect(oldSummary).not.toContain('not-covered');
      expect(lead).not.toContain('not-covered');
      expect(summaryFor(text, 1)).toContain(`${gates[1]}\n${NOT_COVERED_LINE}\n`);
    });
  });

  it('copies a fully covered line unchanged', () => {
    const summary = summaryFor(renderText(result([osvOutcome()], 0), { version: '9.9.9', verbose: true }), 0);
    expect(summary).toContain('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 0, 0 blocking\n');
    expect(summary).not.toContain('not covered');
  });
});

describe('a real run: the gate names what it was not handed, and decides exactly what it did before', () => {
  const POLICY = parsePolicy('version: 1\ngates:\n  vulnerabilities:\n    product: osv-scanner\n', POLICY_FILE_NAME);

  function repoWith(files: Record<string, string>): string {
    const dir = tempDir();
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '--quiet', '-b', 'main');
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), body);
      git('add', '-f', name);
    }
    git('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '--quiet', '-m', 'init');
    return dir;
  }

  function run(files: Record<string, string>, head?: { stdout: string; exit: number }): RunResult {
    const bin = tempDir();
    stubOsv(bin, { record: path.join(tempDir(), 'record'), ...(head === undefined ? {} : { head }) });
    return runAll(POLICY, { repoRoot: repoWith(files), staged: false, pathValue: bin });
  }

  const LOCK = { 'package-lock.json': lockBody([['lodash', '4.17.20', 'GHSA-aaaa-bbbb-cccc']]) };

  it('names Python and Gradle, keeps the workflow and the Dockerfile in the note only, and blocks as before', () => {
    const partial = run({
      ...LOCK,
      'pyproject.toml': '[project]\nname = "x"\n',
      'android/app/build.gradle': 'dependencies {}\n',
      Dockerfile: 'FROM node:22\n',
      '.github/workflows/ci.yml': 'on: push\n',
    });
    const covered = run(LOCK);
    const [gate] = partial.gates;
    expect(gate?.notCovered).toEqual(PARTIAL);
    expect(covered.gates[0]?.notCovered).toBeUndefined();
    // Reporting only: the same exit code, findings and blocking count.
    expect(partial.exitCode).toBe(covered.exitCode);
    expect(partial.exitCode).toBe(1);
    expect(partial.summary.blocking).toBe(covered.summary.blocking);
    expect(partial.findings.map((each) => [each.ruleId, each.blocking])).toEqual(
      covered.findings.map((each) => [each.ruleId, each.blocking])
    );
    // The note is unchanged and still names the workflow and the Dockerfile.
    const note = gate?.run.diagnostics.find((entry) => entry.code === 'conductor/manifests-not-handed')?.message ?? '';
    expect(note).toContain('container files, which can name base images (Dockerfile)');
    expect(note).toContain('workflow files, which can pin actions (.github/workflows/ci.yml)');
    // The gate's own line is the same on both; the list is on its own line.
    expect(gateSummaryLines(partial)).toEqual(gateSummaryLines(covered));
    expect(gateSummaryLines(partial)).toEqual(['gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking']);
    expect(notCoveredLines(partial)).toEqual([NOT_COVERED_LINE]);
    expect(notCoveredLines(covered)).toEqual([]);
  });

  it('names a requirements file that failed the pin check as Python (requirements not pinned)', () => {
    const partial = run({ ...LOCK, 'requirements.txt': 'flask>=2\n' });
    expect(partial.gates[0]?.notCovered).toEqual([{ ecosystem: 'Python', reasons: ['requirements not pinned'] }]);
    expect(partial.gates[0]?.diagnostics.map((entry) => entry.code)).toContain('conductor/requirements-not-scanned');
    expect(partial.exitCode).toBe(1);
  });

  it('names it on a run whose handed lockfiles parsed to no packages (osv-scanner exit 128)', () => {
    const empty = run({ ...LOCK, 'pyproject.toml': '[project]\nname = "x"\n' }, { stdout: '', exit: 128 });
    const [gate] = empty.gates;
    expect(gate?.diagnostics.map((entry) => entry.code)).toContain('conductor/lockfiles-empty');
    expect(gate?.notCovered).toEqual([{ ecosystem: 'Python', reasons: ['no lockfile'] }]);
    expect(empty.exitCode).toBe(0);
    expect(notCoveredLines(empty)).toEqual(['not-covered: vulnerabilities (osv-scanner): Python (no lockfile)']);
  });

  it('reads requirements file names exactly as the gate does', () => {
    // dev-requirements.txt is a requirements file to the gate: unpinned, it
    // is named. requirements2.txt is not one: it is never handed, never a
    // pin-check failure, and not named.
    const partial = run({ ...LOCK, 'dev-requirements.txt': 'flask>=2\n', 'requirements2.txt': 'flask>=2\n' });
    expect(partial.gates[0]?.notCovered).toEqual([{ ecosystem: 'Python', reasons: ['requirements not pinned'] }]);
    const note =
      partial.gates[0]?.run.diagnostics.find((entry) => entry.code === 'conductor/manifests-not-handed')?.message ?? '';
    expect(note).toContain('requirements files that failed the pin check (dev-requirements.txt)');
    expect(note).not.toContain('requirements2.txt');
    expect(run({ ...LOCK, 'requirements2.txt': 'flask>=2\n' }).gates[0]?.notCovered).toBeUndefined();
  });

  it('names nothing for workflows and Dockerfiles alone', () => {
    const only = run({ ...LOCK, Dockerfile: 'FROM node:22\n', '.github/workflows/ci.yml': 'on: push\n' });
    expect(only.gates[0]?.notCovered).toBeUndefined();
    expect(gateSummaryLines(only)).toEqual(['gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking']);
  });
});
