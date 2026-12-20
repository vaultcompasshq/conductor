// The vulnerabilities gate's own line says when its coverage was partial.
//
// When osv-scanner is handed lockfiles but part of the repository's
// dependencies is not covered (a pyproject.toml with no lockfile, a
// requirements file that failed the pin check, an Android build.gradle),
// the gate's line used to read like a full run ("ran, exit 0, 0 blocking")
// and only the conductor/manifests-not-handed note lower down said
// otherwise. Now the line itself ends "; not covered: Python (no lockfile),
// Gradle (no lockfile)", in every place it is rendered: the text report's
// head block, the job log, the one-line summary of a clean run, the step
// summary the Action writes, the pull request comment, and a property on the
// gate's SARIF run. Workflow and container files stay in the note only.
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
import { gateLogLines, gateSummaryLine, gateSummaryLines, renderText } from '../src/output-text.js';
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

describe('the per-gate line names what the vulnerabilities gate did not cover', () => {
  it('ends with the uncovered ecosystems, by name and why', () => {
    expect(gateSummaryLine(blockedPartial())).toBe(
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking; not covered: Python (no lockfile), Gradle (no lockfile)'
    );
  });

  it('puts the clause after not enforced and checked nothing, so the list is the last thing on the line', () => {
    expect(gateSummaryLine({ ...blockedPartial(), enforce: false })).toBe(
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking, not enforced; not covered: Python (no lockfile), Gradle (no lockfile)'
    );
  });

  it('leaves the line of a fully covered gate exactly as it was', () => {
    expect(gateSummaryLine(osvOutcome())).toBe('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 0, 0 blocking');
    expect(gateSummaryLine(osvOutcome({ notCovered: [] }))).toBe(
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 0, 0 blocking'
    );
  });

  it('says nothing about coverage on a gate that did not run', () => {
    expect(
      gateSummaryLine(
        osvOutcome({
          exitCode: null,
          couldNotRun: { reason: 'timed-out', detail: 'x' },
          notCovered: [{ ecosystem: 'Python', reasons: ['no lockfile'] }],
        })
      )
    ).toBe('gate vulnerabilities (osv-scanner 2.4.0): did not run (timed-out)');
  });

  it('says it in the job log line too', () => {
    const [line] = gateLogLines(result([blockedPartial()], 1));
    expect(line).toBe(
      'conductor: gate vulnerabilities (osv-scanner 2.4.0): findings (1, 1 blocking), exit 1; not covered: Python (no lockfile), Gradle (no lockfile)'
    );
    const [covered] = gateLogLines(result([osvOutcome()], 0));
    expect(covered).toBe('conductor: gate vulnerabilities (osv-scanner 2.4.0): ok, exit 0');
  });
});

describe('the text report', () => {
  it('carries the line in the head block, directly under the verdict token', () => {
    const lines = renderText(result([blockedPartial()], 1), { version: '9.9.9', verbose: true }).split('\n');
    expect(lines.slice(0, 3)).toEqual([
      'conductor 9.9.9',
      'verdict-token: blocked (1)',
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking; not covered: Python (no lockfile), Gradle (no lockfile)',
    ]);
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

  it('lifts the partial line into the comment lead, exactly as the renderer wrote it', async () => {
    const poster = (await import(posterPath)) as {
      headBlock: (text: string) => { gates: string[]; findings: string[] } | null;
      buildCommentBody: (text: string) => string;
    };
    for (const gate of [blockedPartial(), { ...blockedPartial(), enforce: false }, osvOutcome()]) {
      const run = result([gate], gate.enforce && gate.exitCode === 1 ? 1 : 0);
      const text = renderText(run, { version: '9.9.9', verbose: true });
      const head = poster.headBlock(text);
      expect(head?.gates).toEqual(gateSummaryLines(run));
      const body = poster.buildCommentBody(text);
      const lead = body.slice(0, body.indexOf('<details'));
      expect(lead).toContain(`${gateSummaryLine(gate)}\n`);
    }
    // Every ecosystem at once, each with every reason it can have, under the
    // longest version the shape allows, still fits the closed shape and the
    // 600-character line limit both readers apply.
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
    expect(gateSummaryLine(all).length).toBeLessThan(600);
    const text = renderText(result([all], 0), { version: '9.9.9', verbose: true });
    expect(poster.headBlock(text)?.gates).toEqual([gateSummaryLine(all)]);
  });
});

describe('the step summary the Action writes', () => {
  const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as {
    runs: { steps: Array<{ id?: string; run?: string }> };
  };
  const gatesScript = action.runs.steps.find((candidate) => candidate.id === 'gates')?.run ?? '';

  function summaryFor(body: string, exitCode: number): string {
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
    const run = spawnSync('bash', ['-c', gatesScript], {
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

  it('copies the partial line, the findings and the next-step line of a blocked partial gate', () => {
    const run = result([blockedPartial()], 1);
    const summary = summaryFor(renderText(run, { version: '9.9.9', verbose: true }), 1);
    expect(summary).toContain(
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking; not covered: Python (no lockfile), Gradle (no lockfile)\n'
    );
    expect(summary).toContain('findings: 1 (1 blocking):\n');
    // The gate's line still says it blocked, so its next-step line is written.
    expect(summary).toMatch(/next-step: vulnerabilities \(osv-scanner\) blocked\. /);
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

  function run(files: Record<string, string>): RunResult {
    const bin = tempDir();
    stubOsv(bin, { record: path.join(tempDir(), 'record') });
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
    expect(gateSummaryLines(partial)).toEqual([
      'gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking; not covered: Python (no lockfile), Gradle (no lockfile)',
    ]);
    expect(gateSummaryLines(covered)).toEqual(['gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking']);
  });

  it('names a requirements file that failed the pin check as Python (requirements not pinned)', () => {
    const partial = run({ ...LOCK, 'requirements.txt': 'flask>=2\n' });
    expect(partial.gates[0]?.notCovered).toEqual([{ ecosystem: 'Python', reasons: ['requirements not pinned'] }]);
    expect(partial.gates[0]?.diagnostics.map((entry) => entry.code)).toContain('conductor/requirements-not-scanned');
    expect(partial.exitCode).toBe(1);
  });

  it('names nothing for workflows and Dockerfiles alone', () => {
    const only = run({ ...LOCK, Dockerfile: 'FROM node:22\n', '.github/workflows/ci.yml': 'on: push\n' });
    expect(only.gates[0]?.notCovered).toBeUndefined();
    expect(gateSummaryLines(only)).toEqual(['gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 1 blocking']);
  });
});
