// What a compared vulnerabilities run looks like in the text report and in
// SARIF (osv design, section 4.4; test 19), and that none of it appears on a
// run with no base comparison.

import { describe, expect, it } from '@jest/globals';

import type { Finding } from '../src/envelope.js';
import { composeExitCode, gateExitBlocks } from '../src/exit-codes.js';
import type { GateOutcome } from '../src/gate-runner.js';
import { normalizeOsvScanner } from '../src/normalize.js';
import { renderSarif } from '../src/output-sarif.js';
import { renderText, verdictToken } from '../src/output-text.js';
import type { RunResult } from '../src/run.js';

function finding(id: string, name: string, label: 'introduced' | 'present-on-base' | undefined, blocking: boolean): Finding {
  return {
    schemaVersion: 1,
    product: 'osv-scanner',
    productVersion: '2.4.0',
    ruleId: `osv-scanner/${id}`,
    severity: 'high',
    severityIsDerived: true,
    blocking,
    message: `${id} in ${name}`,
    subject: { kind: 'package', name, manifest: 'package-lock.json' },
    fingerprint: { value: `${id}|${name}|1.0.0|package-lock.json`, scope: 'osv-scanner', stability: 'stable' },
    details: { version: '1.0.0', ecosystem: 'npm', ...(label === undefined ? {} : { baseline: label }) },
  };
}

function gate(findings: Finding[], comparison?: GateOutcome['baseComparison'], exitCode = 1): GateOutcome {
  return {
    role: 'vulnerabilities',
    product: 'osv-scanner',
    stage: 'ci',
    enforce: true,
    productVersion: '2.4.0',
    argv: [],
    binary: null,
    exitCode,
    durationMs: 1,
    couldNotRun: null,
    findings,
    run: { failOn: 'any', suppressed: 0, ignored: 0, diagnostics: [], details: { lockfiles: '1 (package-lock.json)' } },
    diagnostics: [],
    stderr: '',
    ...(comparison === undefined ? {} : { baseComparison: comparison }),
  };
}

function result(gates: GateOutcome[], trustBase = true): RunResult {
  const findings = gates.flatMap((g) => g.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-10-11T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: trustBase ? { ref: 'main', policyChanged: false, refusal: null } : null,
    proposals: [],
    summary: { blocking: findings.filter((f) => f.blocking).length, byProduct: {}, bySeverity: {} },
    exitCode: composeExitCode(
      gates.map((g) => ({
        couldNotRun: g.couldNotRun,
        exitBlocks: gateExitBlocks(g),
        hasBlockingFinding: g.findings.some((f) => f.blocking),
        enforce: g.enforce,
      }))
    ),
  };
}

const comparison = (policy: 'block' | 'report', introduced: number, present: number, unavailable: Array<{ path: string; reason: string }> = []) => ({
  ref: 'main',
  policy,
  introduced,
  presentOnBase: present,
  unavailable,
  otherVerdicts: [],
});

type Sarif = {
  runs: Array<{
    tool: { driver: { name: string } };
    results?: Array<Record<string, unknown>>;
    properties?: { details?: Record<string, unknown> };
  }>;
};

function osvRun(text: string): Sarif['runs'][number] {
  return (JSON.parse(text) as Sarif).runs.find((r) => r.tool.driver.name === 'osv-scanner')!;
}

describe('a compared run under report, one advisory of each kind', () => {
  const mixed = result([
    gate([finding('GHSA-A', 'lodash', 'present-on-base', false), finding('GHSA-B', 'minimist', 'introduced', true)], comparison('report', 1, 1)),
  ]);

  it('labels each finding line and prints the base comparison line under the threshold', () => {
    const lines = renderText(mixed, { version: '9.9.9' }).split('\n');
    expect(lines).toContain('  BLOCKING  high*     osv-scanner/GHSA-B  minimist@1.0.0 (package-lock.json)  no fix listed  introduced');
    expect(lines).toContain('    report  high*     osv-scanner/GHSA-A  lodash@1.0.0 (package-lock.json)  no fix listed  present-on-base');
    const threshold = lines.findIndex((l) => l.startsWith('  threshold any'));
    expect(lines[threshold + 1]).toBe(
      '  base comparison  main  introduced 1  present-on-base 1  present-on-base: report (not blocking)'
    );
  });

  it('puts the present-on-base line third, under the version and the token', () => {
    const lines = renderText(mixed, { version: '9.9.9' }).split('\n');
    expect(lines.slice(0, 3)).toEqual([
      'conductor 9.9.9',
      'verdict-token: blocked (1)',
      'present-on-base: 1 reported, not blocking',
    ]);
  });

  it('marks SARIF results new and unchanged, and carries the comparison on the run', () => {
    const run = osvRun(renderSarif(mixed, '0.0.0'));
    const states = Object.fromEntries((run.results ?? []).map((r) => [r.ruleId, r.baselineState]));
    expect(states).toEqual({ 'osv-scanner/GHSA-A': 'unchanged', 'osv-scanner/GHSA-B': 'new' });
    expect(run.properties?.details).toMatchObject({
      'baseline-ref': 'main',
      introduced: 1,
      'present-on-base': 1,
      'present-on-base-policy': 'report',
    });
  });
});

describe('a compared run under report where everything was on the base', () => {
  const allPresent = result([
    gate([finding('GHSA-A', 'lodash', 'present-on-base', false), finding('GHSA-C', 'qs', 'present-on-base', false)], comparison('report', 0, 2)),
  ]);

  it('exits 0 with token pass, says why in the verdict, and still prints the line', () => {
    expect(allPresent.exitCode).toBe(0);
    expect(verdictToken(allPresent, false)).toBe('pass');
    const text = renderText(allPresent, { version: '9.9.9' });
    expect(text.split('\n')[2]).toBe('present-on-base: 2 reported, not blocking');
    expect(text.trimEnd().split('\n').at(-1)).toBe(
      'verdict: exit 0, every enabled gate ran and none blocked; 2 known vulnerabilities already on the ' +
        'base were reported, not blocking (vulnerabilities: present-on-base: report).'
    );
  });

  it('never folds that run into the one-line clean summary', () => {
    expect(renderText(allPresent)).not.toMatch(/^conductor: clean/);
  });
});

describe('block mode, and a comparison unavailable for a lockfile', () => {
  it('prints block on the comparison line, an unavailable line, and no present-on-base line at the top', () => {
    const run = result([
      gate(
        [finding('GHSA-A', 'lodash', 'present-on-base', true), finding('GHSA-B', 'minimist', 'introduced', true)],
        comparison('block', 1, 1, [{ path: 'web/package-lock.json', reason: 'osv-scanner exited 127 on the base copies' }])
      ),
    ]);
    const lines = renderText(run, { version: '9.9.9' }).split('\n');
    expect(lines).toContain('  base comparison  main  introduced 1  present-on-base 1  present-on-base: block (blocking)');
    expect(lines).toContain(
      '  base comparison unavailable for web/package-lock.json: osv-scanner exited 127 on the base copies; counted as introduced'
    );
    // The head block, then the count line: the split the comparison made,
    // the gate, and the two findings by name.
    expect(lines[2]).toBe('new in this pull request: 1 (vulnerabilities gate; 1 already on the base)');
    expect(lines[3]).toBe('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 2 blocking');
    expect(lines[4]).toBe('findings: 2 (2 blocking):');
    // Under the named findings on a run with rules from a trust base: where
    // the control-change lines and the verdict are in this report. Then, on
    // a blocked run, the gate's next-step line, the head block's last.
    expect(lines[7]).toMatch(/^control-changes: count at report line [0-9]+; 0 proposed; verdict at report line [0-9]+$/);
    expect(lines[8]).toMatch(/^next-step: vulnerabilities \(osv-scanner\) blocked\. /);
    expect(lines[9]).toBe('conductor run: 1 gate(s), 2 finding(s)');
    expect(lines.some((l) => l.startsWith('present-on-base:'))).toBe(false);
  });
});

describe('a run with no base comparison', () => {
  const local = result([gate([finding('GHSA-A', 'lodash', undefined, true)])], false);

  it('prints no label, no comparison line and no present-on-base line', () => {
    const text = renderText(local, { version: '9.9.9' });
    expect(text).toContain('  BLOCKING  high*     osv-scanner/GHSA-A  lodash@1.0.0 (package-lock.json)  no fix listed\n');
    expect(text).not.toMatch(/introduced|present-on-base|base comparison/);
  });

  it('sets no baselineState and no comparison details in SARIF', () => {
    const run = osvRun(renderSarif(local, '0.0.0'));
    expect(run.results?.every((r) => !('baselineState' in r))).toBe(true);
    expect(Object.keys(run.properties?.details ?? {})).not.toContain('baseline-ref');
  });
});

/**
 * First-hour dry run, 2026-12-25: osv-scanner lists one advisory under ids
 * that name each other as aliases (GHSA and GO, GHSA and RUSTSEC), and each
 * id is a finding: 52 findings came to 40 on a Go project. The findings
 * stay one per id, with the rule id and fingerprint each had; the run says
 * how many are left with aliases merged, per package, version and lockfile.
 */
describe('one advisory under two ids that name each other as aliases', () => {
  const vuln = (id: string, aliases: string[], severity: string): Record<string, unknown> => ({
    id,
    aliases,
    summary: `${id} summary`,
    database_specific: { severity },
  });
  const pkg = (vulnerabilities: Record<string, unknown>[], version = '0.137.0'): Record<string, unknown> => ({
    package: { name: 'github.com/getkin/kin-openapi', version, ecosystem: 'Go' },
    vulnerabilities,
    groups: [],
  });
  const source = (file: string, packages: Record<string, unknown>[]): Record<string, unknown> => ({
    source: { path: `/repo/${file}`, type: 'lockfile' },
    packages,
  });
  // The pair names each other, with a CVE they share; the third advisory is alone.
  const PAIR = [
    vuln('GHSA-r277-6w6q-xmqw', ['CVE-2026-0001', 'GO-2026-6095'], 'CRITICAL'),
    vuln('GO-2026-6095', ['CVE-2026-0001', 'GHSA-r277-6w6q-xmqw'], 'LOW'),
  ];
  const ALONE = vuln('GHSA-259r-337f-4rfw', [], 'HIGH');
  const raw = {
    results: [source('go.mod', [pkg([...PAIR, ALONE])]), source('tools/go.mod', [pkg(PAIR)])],
  };
  const normalized = normalizeOsvScanner(raw, '2.4.0', true, ['/repo'], ['go.mod', 'tools/go.mod']);

  it('keeps one finding per id, each with the rule id, fingerprint, severity and blocking mark it had', () => {
    expect(normalized.findings.map((f) => [f.ruleId, f.fingerprint?.value, f.severity, f.blocking])).toEqual([
      ['osv-scanner/GHSA-r277-6w6q-xmqw', 'GHSA-r277-6w6q-xmqw|github.com/getkin/kin-openapi|0.137.0|go.mod', 'critical', true],
      ['osv-scanner/GO-2026-6095', 'GO-2026-6095|github.com/getkin/kin-openapi|0.137.0|go.mod', 'low', true],
      ['osv-scanner/GHSA-259r-337f-4rfw', 'GHSA-259r-337f-4rfw|github.com/getkin/kin-openapi|0.137.0|go.mod', 'high', true],
      ['osv-scanner/GHSA-r277-6w6q-xmqw', 'GHSA-r277-6w6q-xmqw|github.com/getkin/kin-openapi|0.137.0|tools/go.mod', 'critical', true],
      ['osv-scanner/GO-2026-6095', 'GO-2026-6095|github.com/getkin/kin-openapi|0.137.0|tools/go.mod', 'low', true],
    ]);
  });

  it('says how many findings are left with aliases merged, counted per package, version and lockfile', () => {
    // Five findings: the pair counts one in each lockfile, and one stands alone.
    expect(normalized.run.details['findings-alias-merged']).toBe(3);
  });

  it('counts one id at two versions as two, and two aliased ids at one version as one', () => {
    const run = (packages: Record<string, unknown>[]) =>
      normalizeOsvScanner({ results: [source('go.mod', packages)] }, '2.4.0', true, ['/repo'], ['go.mod']);
    // Two findings that count two: nothing was merged, so the fact is absent.
    const twoVersions = run([pkg([ALONE]), pkg([ALONE], '0.138.0')]);
    expect(twoVersions.findings).toHaveLength(2);
    expect(Object.keys(twoVersions.run.details)).not.toContain('findings-alias-merged');
    expect(run([pkg(PAIR)]).run.details['findings-alias-merged']).toBe(1);
    // Both at once: six findings, three ids, two advisories, and the count is four.
    const both = run([pkg([...PAIR, ALONE]), pkg([...PAIR, ALONE], '0.138.0')]);
    expect(both.findings).toHaveLength(6);
    expect(both.run.details['findings-alias-merged']).toBe(4);
  });

  it('merges ids that only share an alias, and never across versions or packages', () => {
    const shared = normalizeOsvScanner(
      {
        results: [
          source('go.mod', [
            pkg([vuln('GHSA-aaaa', ['CVE-2026-0002'], 'HIGH'), vuln('GO-2026-0002', ['CVE-2026-0002'], 'HIGH')]),
            pkg([vuln('GHSA-aaaa', ['CVE-2026-0002'], 'HIGH')], '0.138.0'),
          ]),
        ],
      },
      '2.4.0',
      true,
      ['/repo'],
      ['go.mod']
    );
    expect(shared.findings).toHaveLength(3);
    expect(shared.run.details['findings-alias-merged']).toBe(2);
  });

  it('prints no such fact when no two findings are one advisory', () => {
    const plain = normalizeOsvScanner({ results: [source('go.mod', [pkg([PAIR[0] as Record<string, unknown>, ALONE])])] }, '2.4.0', true, ['/repo'], ['go.mod']);
    expect(plain.findings).toHaveLength(2);
    expect(Object.keys(plain.run.details)).not.toContain('findings-alias-merged');
  });

  it('prints the fact in the gate section, carries it in SARIF, and the summary still builds', async () => {
    const outcome = {
      ...gate(normalized.findings),
      run: { ...normalized.run, details: { ...normalized.run.details } },
    } as GateOutcome;
    const run = result([outcome], false);
    const text = renderText(run, { version: '9.9.9' });
    expect(text).toMatch(/^ {2}lockfiles 2 \(go\.mod, tools\/go\.mod\) {3}findings-alias-merged 3 {3}sources-with-findings 2$/m);
    expect(text).toContain('gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 5 blocking');
    expect(osvRun(renderSarif(run, '0.0.0')).properties?.details?.['findings-alias-merged']).toBe(3);
    expect(osvRun(renderSarif(run, '0.0.0')).results).toHaveLength(5);
    const summaryPath: string = new URL('../scripts/lib/summary.mjs', import.meta.url).href;
    const { buildSummary } = (await import(summaryPath)) as {
      buildSummary: (text: string, context?: object) => { built: boolean; reason?: string };
    };
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
  });
});
