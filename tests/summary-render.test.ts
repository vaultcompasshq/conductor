// The summary above the comment and the step summary, fed the real
// renderer's output: every report here is renderText's, from the gates'
// captured fixtures, so the reader in scripts/lib/summary.mjs is pinned to
// what conductor actually prints, not to a copy of its shapes.

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { GateOutcome } from '../src/gate-runner.js';
import { normalizeGitleaks, normalizeMissingGate, normalizeOsvScanner, normalizeVaultGuard } from '../src/normalize.js';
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
  it('a blocked run with both secrets gates on the same line: built, never paired, both counted', () => {
    const first = vault.findings.find((f) => f.blocking);
    const leak = gitleaks.findings.find((f) => f.blocking);
    expect(first).toBeDefined();
    expect(leak).toBeDefined();
    const run = result([clean('dependencies', 'dep-guard'), secrets([at(first!, 'src/config.js', 2)]), history([at(leak!, 'src/config.js', 2)])], 1);
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 3 enforced gates');
    expect(result_(summary, 'secrets')).toBe('blocked');
    expect(result_(summary, 'secrets-history')).toBe('blocked');
    expect(result_(summary, 'dependencies')).toBe('passed');
    expect(rows(summary)[0]).toMatch(/in `src\/config\.js` line 2 \|$/);
    expect(summary.lines.join('\n')).not.toMatch(/same file|same secret/);
    expect(summary.lines).toContain('What to do:');
  });

  it('the same run under --advisory: would block, never passed', () => {
    const run = result([clean('dependencies', 'dep-guard'), secrets()], 1);
    const summary = buildSummary(render(run, true));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toMatch(/^### Conductor: advisory run, [0-9]+ blocking findings? in 1 of 2 enforced gates, not failing this job$/);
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
    expect(summary.lines[0]).toBe('### Conductor: could not run (intent), so nothing here is a clean result');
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
    expect(summary.lines.slice(0, 9)).toEqual([
      '### Conductor: passed under the base rules; see the lines about this run below; 2 of 2 gates ran; this pull request deletes the policy file',
      '',
      "The report's verdict: `verdict: exit 0, every enabled gate ran and none blocked.`",
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `policy-removed: this pull request deletes .guardrails.yaml; once merged, nothing is enforced on the base branch and every pull-request run is refused until a policy is back on it`',
      '',
      'Judged commit aaaaaaa. Rules read from the base branch (commit fffffff).',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/lists none|no gate notes/);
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
    expect(summary.lines.slice(0, 9)).toEqual([
      '### Conductor: passed under the base rules; see the lines about this run below; 2 of 2 gates ran; 2 control changes proposed',
      '',
      "The report's verdict: `verdict: exit 0, every enabled gate ran and none blocked.`",
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `2 control change(s) proposed in this pull request.`, listed in the full report below.',
      '',
      'Judged commit aaaaaaa. Rules read from the base branch (commit fffffff).',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/lists none|no gate notes/);
  });
});

/**
 * What the summary of a report never does: say more than the report. Each
 * case is a run renderText reports with a qualification, a note or a line
 * the summary has to carry in the report's own words, or else show nothing.
 */
describe('the summary never says more than the report, as renderText reports it', () => {
  const SHA = 'f'.repeat(40);
  const context = { commit: 'a'.repeat(40) };
  const CLOSING = 'This is a short reading of the report below; the report is the record.';
  const ok = (gates: GateOutcome[], exitCode: number, extra: object = {}): Summary => {
    const summary = buildSummary(render({ ...result(gates, exitCode), ...extra } as unknown as RunResult), context);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    return summary;
  };
  const withRun = (gate: GateOutcome, run: object): GateOutcome => ({ ...gate, run: { ...gate.run, ...run } }) as GateOutcome;
  const trustBase = { ref: SHA, policyChanged: false, refusal: null };
  const gateTrust = { ref: SHA, withheld: null, refused: null, proposals: [] };

  it('a clean run: no Limits block, nothing that says there are none, and the closing sentence', () => {
    const summary = ok([clean('dependencies', 'dep-guard'), clean('secrets', 'vault-guard')], 0);
    expect(summary.lines[0]).toBe('### Conductor: passed, nothing blocked; 2 of 2 gates ran');
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run|lists none|no gate notes/);
    expect(summary.lines.slice(-2)).toEqual([CLOSING, '']);
  });

  it('dependency lookups cut off by the deadline: the note and the skipped count, under Limits', () => {
    const dep = withRun(clean('dependencies', 'dep-guard'), {
      diagnostics: [{ code: 'online-deadline-exceeded', message: 'online lookups stopped at the deadline; 40 packages not looked up' }],
      details: { 'skipped-by-deadline': 40 },
    });
    const summary = ok([dep, clean('secrets', 'vault-guard')], 0);
    // A plain verdict, every row passed, but something lifted: the heading points at it.
    expect(summary.lines[0]).toBe('### Conductor: passed; see the limits below; 2 of 2 gates ran');
    expect(summary.lines).toContain('- dependencies (dep-guard): `skipped-by-deadline 40`');
    expect(summary.lines).toContain('- dependencies (dep-guard), note online-deadline-exceeded: `online lookups stopped at the deadline; 40 packages not looked up`');
  });

  it('placeholder skips and a suppressed count: under Limits and in the row', () => {
    const vg = withRun(clean('secrets', 'vault-guard'), { suppressed: 7, details: { filesScanned: 3, placeholderSkips: 9 } });
    const summary = ok([clean('dependencies', 'dep-guard'), vg], 0);
    expect(summary.lines).toContain('- secrets (vault-guard): `placeholderSkips 9`');
    expect(rows(summary)).toContain('| secrets (vault-guard) | passed | suppressed 7 |');
  });

  it('a gate not in pull-request mode: its line above the table, and the rules sentence names it', () => {
    const intent = { ...clean('intent', 'intent-guard'), trustBase: { ...gateTrust, withheld: 'the contract came from a spec in the head tree.' } } as GateOutcome;
    const dep = { ...clean('dependencies', 'dep-guard'), trustBase: gateTrust } as GateOutcome;
    const summary = ok([dep, intent], 0, { trustBase });
    expect(summary.lines).toContain('- `NOT in pull-request mode intent intent-guard the contract came from a spec in the head tree.`');
    expect(summary.lines).toContain(
      'Judged commit aaaaaaa. Rules read from the base branch (commit fffffff), except for intent (intent-guard), which was not in pull-request mode.'
    );
  });

  it('a gate skipped by the pull request body: passed what ran, with the verdict sentence under the heading', () => {
    const summary = ok([clean('secrets', 'vault-guard')], 0, {
      skipped: [{ role: 'intent', product: 'intent-guard', reason: 'contract-waived', detail: 'waived in the pull request body' }],
    });
    expect(summary.lines.slice(0, 3)).toEqual([
      '### Conductor: passed what ran, nothing blocked; 1 of 2 gates ran',
      '',
      "The report's verdict: `verdict: exit 0, no gate blocked, but not every enabled gate checked something: intent had its spec waived by the pull request body.`",
    ]);
  });

  it('every gate deferred: nothing checked, and nothing anywhere says passed', () => {
    const summary = ok([], 0, {
      deferred: [
        { role: 'dependencies', product: 'dep-guard', stage: 'ci' },
        { role: 'secrets', product: 'vault-guard', stage: 'ci' },
      ],
    });
    expect(summary.lines[0]).toBe('### Conductor: nothing checked, so exit 0 here is not a clean result');
    expect(summary.lines.join('\n')).not.toMatch(/passed|ran and none blocked/);
  });

  it('a version skew, a base that moved and node_modules not consulted: each shown in the report\'s words', () => {
    const skew = { ...clean('secrets', 'vault-guard'), versionSkew: { expected: '1.15.4', found: '1.0.0', source: 'path', path: '/opt/bin/vault-guard' } } as GateOutcome;
    expect(ok([clean('dependencies', 'dep-guard'), skew], 0).lines.join('\n')).toContain('- secrets (vault-guard), note conductor/version-skew: `vault-guard 1.0.0');
    const nm = { ...clean('secrets', 'vault-guard'), nodeModulesSkipped: 'node_modules/.bin/vault-guard', trustBase: gateTrust } as GateOutcome;
    const moved = ok([nm], 0, { trustBase: { ...trustBase, baseTip: 'b'.repeat(40) } }).lines.join('\n');
    expect(moved).toContain('- `The base branch moved past the merge ref this run is on,');
    expect(moved).toContain('- `node_modules/.bin not consulted: secrets (vault-guard)');
  });

  it.each([
    ['a conductor/ note this does not know', 'conductor/sampled'],
    ['a newer conductor note', 'conductor/scanned-first-1000-files-only'],
  ])('%s: no summary', (_name, code) => {
    const gate = { ...clean('secrets', 'vault-guard'), diagnostics: [{ code, message: 'only the first 1000 files were scanned' }] } as GateOutcome;
    const summary = buildSummary(render(result([clean('dependencies', 'dep-guard'), gate], 0)), context);
    expect([summary.built, summary.reason]).toEqual([false, 'a note this does not know']);
  });

  it('a gate note of vault-guard\'s own, with a dot in its id: lifted, never skipped', () => {
    const vg = withRun(clean('secrets', 'vault-guard'), { diagnostics: [{ code: 'file.too_large', message: 'big.bin skipped: over 1 MiB' }] });
    expect(ok([clean('dependencies', 'dep-guard'), vg], 0).lines).toContain('- secrets (vault-guard), note file.too_large: `big.bin skipped: over 1 MiB`');
  });

  it('the blocked heading takes its gate count from the verdict sentence, enforced gates only', () => {
    const unenforcedHit = { ...history([at(gitleaks.findings.find((f) => f.blocking)!, 'c.js', 3)]), enforce: false } as GateOutcome;
    const summary = ok([secrets(), unenforcedHit, clean('dependencies', 'dep-guard')], 1);
    const verdict = summary.lines[2];
    const said = /verdict: exit 1, ([0-9]+) blocking finding\(s\) in ([0-9]+) of ([0-9]+) enforced gate\(s\)/.exec(verdict);
    expect(said).not.toBeNull();
    expect(summary.lines[0]).toMatch(new RegExp(`^### Conductor: blocked, ${said![1]} blocking findings? in ${said![2]} of ${said![3]} enforced gates?$`));
  });

  it('an unenforced finding beside a skipped gate: nothing enforced blocked, and the skipped row stays skipped', () => {
    const summary = ok([secrets(vault.findings, { enforce: false })], 0, {
      skipped: [{ role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: 'no spec' }],
    });
    expect(summary.lines[0]).toMatch(/^### Conductor: nothing enforced blocked; from gates that are not enforced: [0-9]+ blocking findings?$/);
    expect(result_(summary, 'intent')).toBe('skipped');
  });
});

describe('findings that do not block, as renderText reports them', () => {
  const blocking = vault.findings.find((f) => f.blocking)!;
  const low = { ...blocking, subject: { kind: 'location', file: 'src/config.js', line: 2, column: 23 }, blocking: false, severity: 'low' } as typeof blocking;

  it('one low finding under a medium threshold, five gates otherwise clean: counted in the heading, named in its row', () => {
    const run = result([clean('dependencies', 'dep-guard'), secrets([low]), clean('intent', 'intent-guard')], 0);
    const text = render(run);
    expect(text).toContain('findings: 1 (0 blocking)');
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: passed; 1 finding reported, not blocking; 3 of 3 gates ran');
    expect(rows(summary)).toContain(`| secrets (vault-guard) | passed | 1 reported, not blocking: \`${low.ruleId.replace('vault-guard/', '')}\` in \`src/config.js\` line 2 |`);
  });

  it('a blocked gate with one more that does not block: N blocking, M more reported', () => {
    const run = result([secrets([at(blocking, 'src/a.js', 1), low]), clean('dependencies', 'dep-guard')], 1);
    const summary = buildSummary(render(run));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: blocked, 1 blocking finding in 1 of 2 enforced gates; 1 more finding reported, not blocking');
    expect(rows(summary)[0]).toMatch(/^\| secrets \(vault-guard\) \| blocked \| 1 blocking, 1 more reported; blocking: `[^`]+` in `src\/a\.js` line 1 \|$/);
  });

  it('past the cap without --verbose: the hidden ones counted, and the rows add up to the count line', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ ...at(blocking, `f${i}.txt`, i + 1), blocking: false, severity: 'low' }) as typeof blocking);
    const run = result([secrets([at(blocking, 'src/a.js', 1), ...many]), clean('dependencies', 'dep-guard')], 1);
    const text = renderText(run, { version: '9.9.9', verbose: false, advisory: false });
    expect(text).toContain('more finding(s) in this gate, not shown here');
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(rows(summary)[0]).toMatch(/^\| secrets \(vault-guard\) \| blocked \| 1 blocking, 25 more reported; blocking: /);
  });
});

describe('a lockfile path a pull request chose, as renderText prints it', () => {
  const osv = (lockfiles: string[]): GateOutcome => {
    const normalized = normalizeOsvScanner(fixture('osv-scanner-2.6.0-clean.json'), '2.6.0', false, [], lockfiles);
    return outcome({ role: 'vulnerabilities', product: 'osv-scanner', productVersion: '2.6.0', findings: normalized.findings, run: normalized.run });
  };

  it.each([
    ['three spaces in a directory name', 'x   zzz y/package-lock.json'],
    ['a closing parenthesis and a fact in a directory name', 'x)   placeholderSkips 7/package-lock.json'],
  ])('%s: built, and nothing in the path is read as a fact', (_name, lockfile) => {
    const text = render(result([osv([lockfile])], 0));
    expect(text).toContain(`lockfiles 1 (${lockfile})`);
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.join('\n')).not.toContain('placeholderSkips');
  });
});

describe('advisories osv-scanner.toml ignored, as renderText prints them', () => {
  const stderr = readFileSync(path.join(FIXTURES, 'osv-scanner-2.4.0-filtered.stderr.txt'), 'utf8');
  const osv = (text: string): GateOutcome => {
    const normalized = normalizeOsvScanner(fixture('osv-scanner-2.6.0-clean.json'), '2.6.0', false, [], ['a/package-lock.json', 'b/package-lock.json'], text);
    return outcome({ role: 'vulnerabilities', product: 'osv-scanner', productVersion: '2.6.0', findings: normalized.findings, run: normalized.run });
  };

  it('two ignored advisories: built, the row counts them and Limits names them and why', () => {
    const text = render(result([osv(stderr)], 0));
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(rows(summary)).toContain('| vulnerabilities (osv-scanner) | passed | 4 suppressed by osv-scanner.toml |');
    expect(summary.lines).toContain(
      '- vulnerabilities (osv-scanner): 2 advisories ignored by osv-scanner.toml: `GHSA-29mw-wpgm-hmr9`, `GHSA-35jh-r3h4-6jhm`. ' +
        'Reasons, as written in that file: `GHSA-29mw-wpgm-hmr9 (no expiry), GHSA-35jh-r3h4-6jhm (synthetic fixture)`. ' +
        'Counted by osv-scanner once per advisory per lockfile; expiry not reported by osv-scanner.'
    );
    expect(summary.lines[0]).toContain('see the limits below');
  });

  it('long reasons before the id that matters: every id is listed ahead of the cut', () => {
    const entries: Array<[string, string]> = [
      ['GHSA-aaaa-innocuous', 'false positive, dev only, test fixture, reviewed by security team ok'],
      ['GHSA-bbbb', 'y'.repeat(80)],
      ['GHSA-cccc', 'z'.repeat(80)],
      ['GHSA-dddd', 'w'.repeat(80)],
      ['GHSA-CRITICAL-RCE', 'whatever'],
    ];
    const text = entries.map(([id, why]) => id + ' and 1 alias has been filtered out because: ' + why).join('\n') + '\nFiltered 5 vulnerabilities from output\n';
    const summary = buildSummary(render(result([osv(text)], 0)));
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const line = summary.lines.find((entry) => entry.includes('ignored by osv-scanner.toml')) ?? '';
    expect(line.split('. Reasons')[0]).toBe(
      '- vulnerabilities (osv-scanner): 5 advisories ignored by osv-scanner.toml: ' + entries.map(([id]) => '`' + id + '`').join(', ')
    );
    expect(line).toContain('...`. Counted by osv-scanner');
  });

  it('a reason that holds a key of its own gate: no summary', () => {
    const forged = stderr.replace('because: synthetic fixture', () => 'because: x)   sources-with-findings 0');
    const summary = buildSummary(render(result([osv(forged)], 0)));
    expect(summary.built).toBe(false);
  });
});
