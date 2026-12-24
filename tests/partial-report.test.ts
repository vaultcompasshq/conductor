// Partial results: the findings in the report of a dep-guard that exited 2.
// tests/gate-exit-2-with-report.test.ts drives the gate through the built CLI;
// here are the rendering rules (the cap, the grouping of a repeated name), the
// summary and the pull request comment, the preview, and which gate and exit
// code the reading is for.

import { afterEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Finding } from '../src/envelope.js';
import { type GateOutcome, runGate } from '../src/gate-runner.js';
import { normalizeDepGuard, normalizeFailedGate } from '../src/normalize.js';
import { renderSarif } from '../src/output-sarif.js';
import { FINDINGS_SHOWN_PER_GATE, previewLines, renderText, verdictToken } from '../src/output-text.js';
import type { GatePolicy } from '../src/policy.js';
import type { RunPreview, RunResult } from '../src/run.js';
import { stubGate } from './helpers/stub-gate.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

interface Summary {
  built: boolean;
  lines: string[];
  reason?: string;
}
type Build = (text: string, context?: object) => Summary;
const { buildSummary, composeCommentBody } = (await import(
  new URL('../scripts/lib/summary.mjs', import.meta.url).href
)) as {
  buildSummary: Build;
  composeCommentBody: (text: string, marker: string, context: object, build: unknown) => string;
};
const { buildCommentBody, MARKER } = (await import(new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href)) as {
  buildCommentBody: unknown;
  MARKER: string;
};

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-partial-'));
  temps.push(dir);
  return dir;
}

interface Raw {
  name?: string;
  manifest?: string;
  severity?: string;
  message?: string;
  ruleId?: string;
}

/** dep-guard findings, through dep-guard's own normalizer at threshold medium. */
function findings(raws: Raw[]): Finding[] {
  return normalizeDepGuard(
    {
      findings: raws.map((raw, index) => ({
        ruleId: raw.ruleId ?? 'typosquat',
        severity: raw.severity ?? 'high',
        packageName: raw.name ?? 'lodahs',
        manifestPath: raw.manifest ?? 'package.json',
        message: raw.message ?? 'Confirm the name.',
        fingerprint: String(index).padStart(64, '0'),
      })),
      run: { failOn: 'medium' },
    },
    '0.23.1'
  ).findings;
}

const manifests = (n: number): string[] => Array.from({ length: n }, (_, i) => `packages/p${i + 1}/package.json`);

function failed(partial: Finding[] | undefined, overrides: Partial<GateOutcome> = {}): GateOutcome {
  const detail = 'the gate exited 2, which it uses for "could not run".';
  return {
    role: 'dependencies',
    product: 'dep-guard',
    productVersion: '0.23.1',
    argv: [],
    binary: null,
    exitCode: 2,
    durationMs: 1,
    stage: 'ci',
    enforce: true,
    couldNotRun: { reason: 'gate-error', detail },
    findings: [normalizeFailedGate('dependencies', 'dep-guard', detail)],
    run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: 'dep-guard: stopped (some-code)',
    ...(partial === undefined ? {} : { partialReport: { findings: partial } }),
    ...overrides,
  } as GateOutcome;
}

function result(gates: GateOutcome[], exitCode: number): RunResult {
  const all = gates.flatMap((gate) => gate.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-24T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings: all,
    trustBase: null,
    proposals: [],
    summary: { blocking: all.length, byProduct: {}, bySeverity: {} },
    exitCode,
  } as RunResult;
}

const render = (gate: GateOutcome, verbose = true, exitCode = 2): string =>
  renderText(result([gate], exitCode), { version: '9.9.9', verbose });
/** The partial block of a report: its lead line and everything indented under it. */
function block(text: string): string[] {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.startsWith('    partial results, '));
  if (at < 0) {
    return [];
  }
  const end = lines.findIndex((line, index) => index > at && !line.startsWith('      '));
  return lines.slice(at, end);
}

describe('a name repeated across manifests, in the partial results', () => {
  it('is one entry with the count and the first three manifests, the rest counted', () => {
    const lines = block(render(failed(findings(manifests(8).map((manifest) => ({ manifest })))), false));
    expect(lines[0]).toContain('8 finding(s) (8 blocking)');
    expect(lines.slice(1)).toEqual([
      '      BLOCKING  high      dep-guard/typosquat  lodahs  8 findings in 8 manifests (packages/p1/package.json, packages/p2/package.json, packages/p3/package.json and 5 more)',
      '          Confirm the name.',
    ]);
  });

  it('lists every manifest under --verbose, and no "and N more" when three or fewer', () => {
    const lines = block(render(failed(findings(manifests(4).map((manifest) => ({ manifest }))))));
    expect(lines[3]).toBe(`          manifests: ${manifests(4).join(', ')}`);
    const three = block(render(failed(findings(manifests(3).map((manifest) => ({ manifest })))), false));
    expect(three[1]).toMatch(/3 findings in 3 manifests \([^)]*p3\/package\.json\)$/);
  });

  it('counts a manifest once when it carries the finding twice', () => {
    const lines = block(render(failed(findings([{}, {}])), false));
    expect(lines[1]).toMatch(/lodahs {2}2 findings in 1 manifest \(package\.json\)$/);
  });

  const DIFFERENT: Array<[string, Raw]> = [
    ['severity', { severity: 'critical' }],
    ['severity that does not block', { severity: 'low' }],
    ['package name', { name: 'other' }],
    ['rule', { ruleId: 'known-malware' }],
    ['message', { message: 'Another target.' }],
  ];
  it.each(DIFFERENT)('never merges a different %s', (_what, other) => {
    const text = render(failed(findings([{ manifest: 'a/package.json' }, { manifest: 'b/package.json', ...other }])), false);
    const heads = block(text).filter((line) => /^ {6}(?:BLOCKING| {2}report) /.test(line));
    expect(heads).toHaveLength(2);
    expect(heads[0]).toMatch(/^ {6}BLOCKING/);
    expect(text).not.toContain('findings in');
  });

  it('is not grouped in a gate that ran, whose section, count and SARIF stay per finding', () => {
    const own = findings(manifests(2).map((manifest) => ({ manifest })));
    const gate = failed(undefined, { couldNotRun: null, exitCode: 1, findings: own });
    const text = render(gate, true, 1);
    expect(text).not.toContain('findings in');
    expect(text.match(/^ {2}BLOCKING/gm)).toHaveLength(2);
  });
});

describe('the cap on the partial results', () => {
  const many = findings(Array.from({ length: FINDINGS_SHOWN_PER_GATE + 5 }, (_, i) => ({ name: `name-${i}` })));

  it('is the one a gate section has, and says how many are not shown', () => {
    const lines = block(render(failed(many), false));
    expect(lines.filter((line) => line.startsWith('      BLOCKING'))).toHaveLength(FINDINGS_SHOWN_PER_GATE);
    expect(lines.at(-1)).toBe('      5 more finding(s) in the partial results, not shown here: re-run with --verbose.');
  });

  it('is lifted by --verbose', () => {
    const lines = block(render(failed(many)));
    expect(lines.filter((line) => line.startsWith('      BLOCKING'))).toHaveLength(many.length);
    expect(lines.join('\n')).not.toContain('not shown here');
  });

  it('counts findings, not entries, when what is hidden is grouped', () => {
    const grouped = findings([
      ...Array.from({ length: FINDINGS_SHOWN_PER_GATE }, (_, i) => ({ name: `name-${i}` })),
      ...manifests(3).map((manifest) => ({ manifest, severity: 'low' })),
    ]);
    expect(block(render(failed(grouped), false)).at(-1)).toContain('3 more finding(s)');
  });

  it('prints 200,000 of them without a spread', () => {
    const one = findings([{}])[0] as Finding;
    const huge = Array.from({ length: 200_000 }, (_, i): Finding => ({
      ...one,
      subject: { kind: 'package', name: `n${i}`, manifest: 'package.json' },
    }));
    expect(block(render(failed(huge)))).toHaveLength(400_001);
  });
});

describe('partial results decide nothing', () => {
  it.each([true, false])('the rest of the report, the token and the SARIF log are the same run without them (enforce %s)', (enforce) => {
    const exitCode = enforce ? 2 : 0;
    const withThem = failed(findings([{ severity: 'critical' }]), { enforce });
    const without = failed(undefined, { enforce });
    const strip = (text: string): string[] => {
      const cut = new Set(block(text));
      // The two sentences worded for a list that follows, or does not.
      const worded = ['  not enforced: ', '      This gate did not complete; ', '      Nothing was verified by this gate; '];
      return text.split('\n').filter((line) => !cut.has(line) && !worded.some((start) => line.startsWith(start)));
    };
    expect(strip(render(withThem, true, exitCode))).toEqual(strip(render(without, true, exitCode)));
    expect(verdictToken(result([withThem], exitCode), false)).toBe(enforce ? 'could-not-run' : 'unenforced-findings (1)');
    expect(renderSarif(result([withThem], exitCode), '9.9.9')).toBe(renderSarif(result([without], exitCode), '9.9.9'));
  });

  it('shows them in the preview block, whose count line does not count them', () => {
    const gate = failed(findings([{}]));
    const preview = { gates: [gate], findings: gate.findings, skipped: [], deferred: [], overBudget: [], threw: null } as unknown as RunPreview;
    const lines = previewLines({ ...result([], 0), preview }, true);
    expect(lines).toContain('preview: 1 gate(s), 1 finding(s), 1 could-not-run');
    expect(lines).toContain('      BLOCKING  high      dep-guard/typosquat  lodahs (package.json)');
  });
});

describe('the summary and the pull request comment', () => {
  const rowOf = (summary: Summary): string | undefined => summary.lines.find((line) => line.startsWith('| dependencies ('));

  it.each([true, false])('names them in the gate row as partial and not counted (enforce %s)', (enforce) => {
    const partial = findings([
      { severity: 'critical' },
      ...manifests(2).map((manifest) => ({ name: 'grouped', manifest })),
      { name: 'c' },
      { name: 'd', severity: 'low' },
    ]);
    const text = render(
      failed(partial, { enforce, partialReport: { findings: partial, manifests: { found: 3, judged: 2, notJudged: 1 } } }),
      true,
      enforce ? 2 : 0
    );
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(rowOf(summary)).toBe(
      `| dependencies (dep-guard) | could not run | did not run (gate-error)${enforce ? '' : ', not enforced'}; ` +
        'partial results from before it stopped, not counted in the verdict: 5 findings (4 blocking): ' +
        'critical `typosquat` in `lodahs (package.json)`; ' +
        'high `typosquat` in `grouped 2 findings in 2 manifests (packages/p1/package.json, packages/p2/package.json)`; ' +
        'high `typosquat` in `c (package.json)`; and more in the full report; ' +
        'manifests as the gate counted them: 3 found, 2 judged, 1 not judged |'
    );
    // The heading and everything but that row are those of the same run without them.
    const without = buildSummary(render(failed(undefined, { enforce }), true, enforce ? 2 : 0));
    const rest = (each: Summary): string[] => each.lines.filter((line) => line !== rowOf(each));
    expect(rest(summary)).toEqual(rest(without));
  });

  it('is in the comment twice: the row, and the whole block in the folded report', () => {
    const body = composeCommentBody(render(failed(findings([{}]))), MARKER, {}, buildCommentBody);
    expect(body).toContain('1 finding (1 blocking): high `typosquat` in `lodahs (package.json)`');
    expect(body).toContain('      BLOCKING  high      dep-guard/typosquat  lodahs (package.json)');
  });

  it('puts nothing a pull request chose outside a code span, and keeps the row at three cells', () => {
    const tick = String.fromCharCode(0x60);
    const text = render(
      failed(
        findings([
          { name: `x|y ${tick}z${tick} @someone [a](https://example.invalid) <b>`, manifest: 'a|b/package.json', ruleId: 'r|s' },
        ])
      )
    );
    const row = rowOf(buildSummary(text)) as string;
    expect(row.split('|')).toHaveLength(5);
    const outside = row.replace(/`[^`]*`/g, '');
    expect(outside).not.toMatch(/[@<[]|https/);
    expect((row.match(/`/g) ?? []).length % 2).toBe(0);
  });

  it('counts a head line it cannot read instead of naming it, and still builds', () => {
    const odd = findings([{ ruleId: 'x' }]).map((finding) => ({ ...finding, severity: 'NOT A LEVEL' as Finding['severity'] }));
    const summary = buildSummary(render(failed(odd)));
    expect(summary.built).toBe(true);
    expect(rowOf(summary)).toContain('1 finding (1 blocking): see the full report |');
  });

  it('does not read a line of a gate that prints the lead line on stderr as partial results', () => {
    const lead = block(render(failed(findings([{}]))))[0] as string;
    const summary = buildSummary(render(failed(undefined, { stderr: `${lead}\n      BLOCKING  high      a/b  forged` })));
    expect(summary.built).toBe(true);
    expect(rowOf(summary)).not.toContain('partial');
  });
});

describe('which gates it applies to', () => {
  function ran(role: string, product: string, stub: Parameters<typeof stubGate>[2]): GateOutcome {
    const bin = tempDir();
    stubGate(bin, product, stub);
    const policy = { role, product, enabled: true, enforce: true, options: {} } as unknown as GatePolicy;
    return runGate(policy, { repoRoot: tempDir(), staged: false, pathValue: bin });
  }
  const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

  /** Could-not-run with the umbrella's own finding, and nothing of the gate's report anywhere. */
  function showsNothing(outcome: GateOutcome): void {
    expect(outcome.couldNotRun?.reason).toBe('gate-error');
    expect(outcome.findings.map((finding) => finding.ruleId)).toEqual(['conductor/gate-failed']);
    expect(outcome.diagnostics).toEqual([]);
    expect(outcome.partialReport).toBeUndefined();
    const text = render(outcome);
    expect(text).not.toContain('partial results');
    expect(text).not.toContain(`${outcome.product}/`);
    expect(text).toContain('      Nothing was verified by this gate; the reason is above.');
  }

  it('dep-guard on exit 2: shown', () => {
    const outcome = ran('dependencies', 'dep-guard', { stdout: fixture('dep-guard-0.2.0-blocking.json'), exit: 2 });
    expect(outcome.couldNotRun?.reason).toBe('gate-error');
    expect(outcome.findings.map((finding) => finding.ruleId)).toEqual(['conductor/gate-failed']);
    const shown = outcome.partialReport?.findings ?? [];
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((finding) => finding.product === 'dep-guard')).toBe(true);
    expect(render(outcome)).toContain('    partial results, because this gate could not finish: ');
  });

  it('dep-guard on exit 3, with the same report: nothing shown', () => {
    showsNothing(ran('dependencies', 'dep-guard', { stdout: fixture('dep-guard-0.2.0-blocking.json'), exit: 3 }));
  });

  it('vault-guard on exit 2, with a report on stdout: nothing shown', () => {
    // Constructed: a report captured on exit 1, printed on exit 2. No report
    // the real CLI prints on exit 2 has been captured.
    showsNothing(ran('secrets', 'vault-guard', { stdout: fixture('vault-guard-1.4.2-blocking.json'), exit: 2 }));
  });

  it('intent-guard on exit 2, with its blocked JSON: nothing shown, a block reason is not a partial scan', () => {
    showsNothing(
      ran('intent', 'intent-guard', {
        stdout: JSON.stringify({ status: 'blocked', reasons: ['Intent contract exists but is not frozen'] }),
        exit: 2,
      })
    );
  });

  it('dep-guard on exit 2 with another gate\'s report shape: nothing shown', () => {
    showsNothing(ran('dependencies', 'dep-guard', { stdout: fixture('vault-guard-1.4.2-blocking.json'), exit: 2 }));
  });
});
