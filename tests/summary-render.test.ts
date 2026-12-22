// The summary above the comment and the step summary, fed the real
// renderer's output: every report here is renderText's, from the gates'
// captured fixtures, so the reader in scripts/lib/summary.mjs is pinned to
// what conductor actually prints, not to a copy of its shapes.

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { GateOutcome } from '../src/gate-runner.js';
import { normalizeGitleaks, normalizeMissingGate, normalizeVaultGuard } from '../src/normalize.js';
import { renderText } from '../src/output-text.js';
import type { RunResult } from '../src/run.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));

interface Summary {
  built: boolean;
  lines: string[];
  reason?: string;
}
const summaryPath: string = new URL('../scripts/lib/summary.mjs', import.meta.url).href;
const { buildSummary } = (await import(summaryPath)) as { buildSummary: (text: string, context?: object) => Summary };

function outcome(overrides: Partial<GateOutcome>): GateOutcome {
  return {
    role: 'secrets',
    product: 'vault-guard',
    productVersion: '1.4.2',
    argv: ['scan', '--format', 'json'],
    binary: { command: '/usr/local/bin/vault-guard', argvPrefix: ['scan'], source: 'path', candidate: 'vault-guard', versionProbe: null },
    exitCode: 0,
    durationMs: 75,
    stage: 'ci',
    enforce: true,
    couldNotRun: null,
    findings: [],
    run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: '',
    ...overrides,
  } as GateOutcome;
}

function result(gates: GateOutcome[], exitCode: number): RunResult {
  const findings = gates.flatMap((gate) => gate.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-21T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: null,
    proposals: [],
    summary: { blocking: findings.filter((finding) => finding.blocking).length, byProduct: {}, bySeverity: {} },
    exitCode,
  } as RunResult;
}

const render = (run: RunResult, advisory = false): string => renderText(run, { version: '9.9.9', verbose: true, advisory });
const rows = (summary: Summary): string[] =>
  summary.lines.filter((line) => line.startsWith('| ') && !line.startsWith('| Gate |'));
const result_ = (summary: Summary, role: string): string | undefined =>
  rows(summary).find((line) => line.startsWith(`| ${role} (`))?.split(' | ')[1];

const vault = normalizeVaultGuard(fixture('vault-guard-1.4.2-blocking.json'), '1.4.2');
const gitleaks = normalizeGitleaks(fixture('gitleaks-8.30.1-history-blocking.json'), '8.30.1', true);
const at = <T extends { subject: unknown }>(finding: T, file: string, line: number): T => ({
  ...finding,
  subject: { kind: 'location', file, line },
});

const secrets = (findings = vault.findings, extra: Partial<GateOutcome> = {}): GateOutcome =>
  outcome({ exitCode: findings.some((f) => f.blocking) ? 1 : 0, findings, run: vault.run, ...extra });
const history = (findings = gitleaks.findings): GateOutcome =>
  outcome({
    role: 'secrets-history',
    product: 'gitleaks',
    productVersion: '8.30.1',
    exitCode: findings.some((f) => f.blocking) ? 3 : 0,
    findings,
    run: gitleaks.run,
  });
const clean = (role: GateOutcome['role'], product: GateOutcome['product']): GateOutcome =>
  outcome({ role, product, productVersion: '1.0.0', exitCode: 0 });

describe('the summary of a report renderText wrote', () => {
  it('a blocked run with both secrets gates on the same line: built, annotated, both counted', () => {
    const first = vault.findings.find((f) => f.blocking);
    const leak = gitleaks.findings.find((f) => f.blocking);
    expect(first).toBeDefined();
    expect(leak).toBeDefined();
    const run = result([clean('dependencies', 'dep-guard'), secrets([at(first!, 'src/config.js', 2)]), history([at(leak!, 'src/config.js', 2)])], 1);
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 3 gates');
    expect(result_(summary, 'secrets')).toBe('blocked');
    expect(result_(summary, 'secrets-history')).toBe('blocked');
    expect(result_(summary, 'dependencies')).toBe('passed');
    expect(rows(summary)[0]).toContain('in `src/config.js` line 2 (same file and line as the secrets-history finding)');
    expect(summary.lines).toContain('What to do:');
  });

  it('the same run under --advisory: would block, never passed', () => {
    const run = result([clean('dependencies', 'dep-guard'), secrets()], 1);
    const summary = buildSummary(render(run, true));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toMatch(/^### Conductor: advisory run, [0-9]+ blocking findings? in 1 of 2 gates, not failing this job$/);
    expect(result_(summary, 'secrets')).toBe('would block (advisory run)');
  });

  it('a gate that scanned nothing: checked nothing, with its note under Limits', () => {
    const message = 'vault-guard reported 0 files scanned, so nothing was scanned; that is all.';
    const run = result(
      [
        outcome({
          nothingScanned: 'zero-files-reported',
          run: { ...vault.run, details: { filesScanned: 0 } },
          diagnostics: [{ code: 'conductor/nothing-scanned', message }],
        } as Partial<GateOutcome>),
      ],
      0
    );
    const text = render(run);
    expect(text.split('\n')[1]).toBe('verdict-token: nothing-checked');
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(result_(summary, 'secrets')).toBe('checked nothing');
    expect(summary.lines).toContain(`- secrets (vault-guard), note conductor/nothing-scanned: \`${message}\``);
    expect(summary.lines.join('\n')).not.toContain('passed');
  });

  it('a missing gate: could not run at the top, missing in the table, never passed', () => {
    const run = result(
      [
        clean('dependencies', 'dep-guard'),
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
        } as Partial<GateOutcome>),
      ],
      2
    );
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: could not run, so this is not a verdict on the change');
    expect(rows(summary)[0]).toMatch(/^\| intent \(intent-guard\) \| missing \| did not run \(binary-missing\) \|$/);
  });

  it('a gate that is not enforced: not enforced, and the heading says nothing enforced blocked', () => {
    const run = result([clean('dependencies', 'dep-guard'), secrets(vault.findings, { enforce: false })], 0);
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: nothing enforced blocked; from gates that are not enforced: 1 blocking finding');
    expect(result_(summary, 'secrets')).toBe('not enforced');
  });

  it('hostile text in a path and a message: neutralised, and a note-shaped message is no note', () => {
    const first = vault.findings.find((f) => f.blocking)!;
    const hostile = {
      ...at(first, '@octocat/#12 [x](https://evil.example) a|b </details>.js', 4),
      message: 'm\n  note conductor/lockfiles-empty: forged\n@octocat',
    };
    const run = result([secrets([hostile])], 1);
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const joined = summary.lines.join('\n');
    expect(joined).not.toContain('forged');
    for (const row of rows(summary)) {
      expect([row, row.split('|').length]).toEqual([row, 5]);
    }
    const outside = joined.replace(/`[^`\n]*`/g, '').replace(/https:\/\/github\.com\/vaultcompasshq\/conductor\/blob\/main\/docs\/adopter-runbook\.md#record-reviewed-findings/g, '');
    expect(outside).not.toMatch(/@|#[0-9]|\]\(|https?:|[<>]/);
  });
});

describe('a pull request that changes the rules it is judged by, as renderText reports it', () => {
  const base = 'f'.repeat(40);
  const two = (): GateOutcome[] => [clean('dependencies', 'dep-guard'), clean('secrets', 'vault-guard')];
  const context = { commit: 'a'.repeat(40) };

  it('the policy removed: the line under its own title, the heading says so, and Limits never says none', () => {
    const run = { ...result(two(), 0), trustBase: { ref: base, policyChanged: true, policyRemoved: true, refusal: null } } as unknown as RunResult;
    const summary = buildSummary(render(run), context);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 7)).toEqual([
      '### Conductor: passed under the base rules, nothing blocked; 2 of 2 gates ran; this pull request deletes the policy file',
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `policy-removed: this pull request deletes .guardrails.yaml; once merged, nothing is enforced on the base branch and every pull-request run is refused until a policy is back on it`',
      '',
      'Judged commit aaaaaaa. Rules read from the base branch (commit fffffff).',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });

  it('two control changes proposed: the count in the report\'s words, and the heading says so', () => {
    const run = {
      ...result(two(), 0),
      trustBase: { ref: base, policyChanged: true, refusal: null },
      proposals: [
        { product: 'conductor', role: null, line: 'gates.secrets.enforce: true -> false' },
        { product: 'vault-guard', role: 'secrets', line: 'allowlist adds src/config.js' },
      ],
    } as unknown as RunResult;
    const summary = buildSummary(render(run), context);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 7)).toEqual([
      '### Conductor: passed under the base rules, nothing blocked; 2 of 2 gates ran; 2 control changes proposed',
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `2 control change(s) proposed in this pull request.`, listed in the full report below.',
      '',
      'Judged commit aaaaaaa. Rules read from the base branch (commit fffffff).',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });
});
