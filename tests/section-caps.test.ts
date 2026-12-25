// The one cap of the report's gate sections (src/section-caps.ts): how long a
// printed field is, how many rows a section lists, and what never changes
// whatever the size: the counts, the head block, SARIF, and what
// scripts/lib/summary.mjs reads out of the text.

import { describe, expect, it } from '@jest/globals';

import type { Finding } from '../src/envelope.js';
import type { GateOutcome } from '../src/gate-runner.js';
import { normalizeFailedGate } from '../src/normalize.js';
import { renderSarif } from '../src/output-sarif.js';
import { previewLines, renderText } from '../src/output-text.js';
import type { RunPreview, RunResult } from '../src/run.js';
import { FIELD_CHARS_MAX, SECTION_ROWS_MAX, capField, capList } from '../src/section-caps.js';

interface Summary {
  built: boolean;
  lines: string[];
  reason?: string;
}
const { buildSummary } = (await import(new URL('../scripts/lib/summary.mjs', import.meta.url).href)) as {
  buildSummary: (text: string, context?: object) => Summary;
};

const SARIF = 'read the SARIF report (--format sarif)';
const GATE = 'run the gate on its own to see all of it';
const notice = (total: number, where: string): string =>
  `[truncated by conductor, ${total} characters in total; ${where}]`;
const word = (total: number, where: string): string => notice(total, where).replace(/ /g, '-');

const MESSAGE = 'm'.repeat(2_000_000);
const PATH = 'p'.repeat(100_000);
/** The longest line any test here allows: a few capped fields and their notices. */
const LINE_MAX = 5 * FIELD_CHARS_MAX;

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    product: 'vault-guard',
    ruleId: 'vault-guard/aws-key',
    severity: 'high',
    severityIsDerived: false,
    blocking: true,
    message: 'A key.',
    subject: { kind: 'location', file: 'a.ts', line: 3, column: 7 },
    fingerprint: null,
    details: {},
    ...overrides,
  } as Finding;
}

function outcome(overrides: Partial<GateOutcome> = {}): GateOutcome {
  return {
    role: 'secrets',
    product: 'vault-guard',
    productVersion: '1.15.5',
    argv: [],
    binary: null,
    exitCode: 1,
    durationMs: 10,
    stage: 'commit',
    enforce: true,
    couldNotRun: null,
    findings: [],
    run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
    diagnostics: [],
    stderr: '',
    ...overrides,
  } as GateOutcome;
}

/** A dep-guard that exited 2, with these partial results. */
function stopped(partial: Finding[], stderr = ''): GateOutcome {
  const detail = 'the gate exited 2, which it uses for "could not run".';
  return outcome({
    role: 'dependencies',
    product: 'dep-guard',
    productVersion: '0.23.1',
    exitCode: 2,
    couldNotRun: { reason: 'gate-error', detail },
    findings: [normalizeFailedGate('dependencies', 'dep-guard', detail)],
    stderr,
    ...(partial.length === 0 ? {} : { partialReport: { findings: partial } }),
  } as Partial<GateOutcome>);
}

function result(gates: GateOutcome[]): RunResult {
  const findings = gates.flatMap((gate) => gate.findings);
  const blocking = findings.filter((each) => each.blocking).length;
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-24T00:00:00.000Z',
    gates,
    deferred: [],
    skipped: [],
    excluded: [],
    treeUnchanged: [],
    findings,
    trustBase: null,
    proposals: [],
    summary: { blocking, byProduct: {}, bySeverity: {} },
    exitCode: gates.some((gate) => gate.couldNotRun !== null) ? 2 : blocking > 0 ? 1 : 0,
  } as RunResult;
}

const render = (gate: GateOutcome): string => renderText(result([gate]), { version: '9.9.9', verbose: true });
const longest = (text: string): number => text.split('\n').reduce((max, line) => Math.max(max, line.length), 0);

const packageFinding = (name: string, overrides: Partial<Finding> = {}): Finding =>
  finding({
    product: 'dep-guard',
    ruleId: 'dep-guard/typosquat',
    subject: { kind: 'package', name, manifest: 'package.json' },
    ...overrides,
  });
const many = (count: number, make: (index: number) => Finding): Finding[] =>
  Array.from({ length: count }, (_, index) => make(index));

describe('one field', () => {
  it('is unchanged up to the cap, and one character over it is cut and says so', () => {
    const whole = 'x'.repeat(FIELD_CHARS_MAX);
    expect(capField(whole, 'sarif')).toBe(whole);
    expect(capField(`${whole}y`, 'sarif')).toBe(`${whole} ${notice(FIELD_CHARS_MAX + 1, SARIF)}`);
    expect(capField(`${whole}y`, 'gate', { word: true })).toBe(whole + word(FIELD_CHARS_MAX + 1, GATE));
  });

  it.each([
    ['as printed', notice(9999, SARIF)],
    ['in one word', word(9999, SARIF)],
    ['in capitals', notice(9999, SARIF).toUpperCase()],
    ['with a line feed for a space', notice(9999, SARIF).replace(' by', '\nby')],
    ['with a character that prints as nothing', notice(9999, SARIF).replace(' by', ' \u200bby')],
    ['cut off where the next field could finish it', 'end [truncated by'],
  ])('that quotes the notice does not read as cut, and a cut one is still marked: %s', (_how, quoted) => {
    const short = capField(`text ${quoted}`, 'sarif');
    expect(short).toBe(`text ${quoted}`.replace('[', '[ '));
    const cut = capField(`${quoted.padEnd(FIELD_CHARS_MAX - quoted.length, 'x')}${quoted}${'z'.repeat(500)}`, 'sarif');
    expect(cut.match(/\[truncated by conductor, /g)).toHaveLength(1);
    expect(cut.endsWith(notice(FIELD_CHARS_MAX + 500, SARIF))).toBe(true);
  });

  it('leaves other brackets and the word truncated alone', () => {
    const text = 'a [truncated, 5000 characters in total] b [truncated] c truncated by conductor [x]';
    expect(capField(text, 'sarif')).toBe(text);
  });

  it('is never cut through a surrogate pair', () => {
    const cut = capField(`${'x'.repeat(FIELD_CHARS_MAX - 1)}\u{1f600}tail`, 'sarif');
    expect(cut).toBe(`${'x'.repeat(FIELD_CHARS_MAX - 1)} ${notice(FIELD_CHARS_MAX + 5, SARIF)}`);
    const kept = capField(`${'x'.repeat(FIELD_CHARS_MAX - 2)}\u{1f600}tail`, 'sarif');
    expect(kept.startsWith(`${'x'.repeat(FIELD_CHARS_MAX - 2)}\u{1f600} [`)).toBe(true);
  });

  it.each([
    ['a terminal escape', '\u001b[31m'],
    ['a backslash-u escape', '\\u202e'],
  ])('is never cut through %s', (_what, escape) => {
    for (let inside = 1; inside < escape.length; inside += 1) {
      const lead = 'x'.repeat(FIELD_CHARS_MAX - inside);
      expect(capField(`${lead}${escape}tail`, 'sarif').startsWith(`${lead} [truncated`)).toBe(true);
    }
  });
});

describe('a list on one line', () => {
  it('caps each item and the count of items', () => {
    expect(capList(['a', 'b'], 'sarif')).toEqual(['a', 'b']);
    const capped = capList([PATH, ...Array.from({ length: SECTION_ROWS_MAX + 2 }, () => 'x')], 'sarif');
    expect(capped).toHaveLength(SECTION_ROWS_MAX + 1);
    expect(capped[0]).toHaveLength(FIELD_CHARS_MAX + 1 + notice(PATH.length, SARIF).length);
    expect(capped.at(-1)).toBe(`3 more item(s), not shown here: ${SARIF}`);
  });
});

describe('the section of a gate that ran', () => {
  it('cuts a 2 MB message, and SARIF still has it whole', () => {
    const run = result([outcome({ findings: [finding({ message: MESSAGE })] })]);
    const text = renderText(run, { version: '9.9.9', verbose: true });
    expect(longest(text)).toBeLessThan(LINE_MAX);
    expect(text).toContain(`\n      ${'m'.repeat(FIELD_CHARS_MAX)} ${notice(MESSAGE.length, SARIF)}\n`);
    expect(renderSarif(run, '9.9.9')).toContain(MESSAGE);
  });

  it('prints a message of exactly the cap whole', () => {
    const message = 'm'.repeat(FIELD_CHARS_MAX);
    expect(render(outcome({ findings: [finding({ message })] }))).toContain(`\n      ${message}\n`);
  });

  it.each<[string, Partial<Finding>, string]>([
    ['file', { subject: { kind: 'location', file: PATH, line: 3, column: 7 } }, `${notice(PATH.length, SARIF)}:3:7`],
    ['list of paths', { subject: { kind: 'paths', paths: [PATH, 'b'] } }, `${notice(PATH.length, SARIF)}, b`],
    ['package name', { subject: { kind: 'package', name: PATH, manifest: 'package.json' } }, `${notice(PATH.length, SARIF)} (package.json)`],
    ['manifest', { subject: { kind: 'package', name: 'a', manifest: PATH } }, `${notice(PATH.length, SARIF)})`],
    ['rule id', { ruleId: PATH }, `${word(PATH.length, SARIF)}  a.ts:3:7`],
  ])('cuts a 100,000-character %s', (_what, overrides, ending) => {
    const text = render(outcome({ findings: [finding(overrides)] }));
    expect(longest(text)).toBeLessThan(LINE_MAX);
    const head = text.split('\n').find((line) => line.startsWith('  BLOCKING  ')) as string;
    expect(head.endsWith(ending)).toBe(true);
  });

  it('counts every one of 5,000 findings whose fields are all too long', () => {
    const long = 'm'.repeat(100_000);
    const findings = many(5_000, (index) =>
      finding({ message: long, subject: { kind: 'location', file: PATH, line: index + 1, column: 1 } })
    );
    const text = render(outcome({ findings }));
    expect(longest(text)).toBeLessThan(LINE_MAX);
    expect(text).toContain('\nfindings: 5000 (5000 blocking), the first 10:\n');
    expect(text).toContain('\nconductor run: 1 gate(s), 5000 finding(s)\n');
    expect(text).toContain('verdict: exit 1, 5000 blocking finding(s) in 1 of 1 enforced gate(s).');
    expect(text.match(/^ {2}BLOCKING {2}/gm)).toHaveLength(5_000);
    expect(buildSummary(text).built).toBe(true);
  }, 30_000);

  it('lists at most the row cap under --verbose, and counts the rest in the line the summary reads', () => {
    const findings = [
      ...many(SECTION_ROWS_MAX, (index) => finding({ blocking: index < 5, message: `n ${index}` })),
      ...many(3, () => finding({ blocking: false, severity: 'low' })),
    ];
    const text = render(outcome({ findings }));
    expect(text.match(/^(?: {2}BLOCKING| {4}report) {2}/gm)).toHaveLength(SECTION_ROWS_MAX);
    expect(text).toContain(
      `\n      --verbose lists at most ${SECTION_ROWS_MAX} rows in a section; for the rest, ${SARIF}.\n` +
        '  3 more finding(s) in this gate, not shown here: re-run with --verbose, or read the SARIF report ' +
        '(--format sarif). They count toward everything on this report.\n'
    );
    expect(text).toContain(`conductor run: 1 gate(s), ${SECTION_ROWS_MAX + 3} finding(s)`);
    const summary = buildSummary(text);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.join('\n')).toContain(`5 blocking, ${SECTION_ROWS_MAX - 2} more reported`);
  }, 30_000);

  it('cuts a 2 MB note, from the gate and from conductor', () => {
    const text = render(
      outcome({
        run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [{ code: 'file.too_large', message: MESSAGE }], details: {} },
        diagnostics: [{ code: 'conductor/blocking-count-mismatch', message: MESSAGE }],
      } as unknown as Partial<GateOutcome>)
    );
    expect(longest(text)).toBeLessThan(LINE_MAX);
    expect(text.split(notice(MESSAGE.length, SARIF))).toHaveLength(3);
  });

  it('lists the lockfiles of one advisory whole, however long the list is', () => {
    const lockfiles = Array.from({ length: 300 }, (_, index) => `packages/some-package-${index}/package-lock.json`);
    const findings = lockfiles.map((manifest) =>
      finding({
        product: 'osv-scanner',
        ruleId: 'osv-scanner/GHSA-1',
        subject: { kind: 'package', name: 'lodash', manifest },
        details: { version: '4.17.20' },
      })
    );
    const text = render(outcome({ role: 'vulnerabilities', product: 'osv-scanner', findings }));
    expect(text).toContain(`\n      lockfiles: ${lockfiles.join(', ')}\n`);
  });
});

describe('the section of a gate that could not run', () => {
  it('cuts a 2 MB stderr line and keeps the lines around it', () => {
    const text = render(stopped([], `first\n${MESSAGE}\nlast`));
    expect(text).toContain(
      `\n    | first\n    | ${'m'.repeat(FIELD_CHARS_MAX)} ${notice(MESSAGE.length, GATE)}\n    | last\n`
    );
    expect(buildSummary(text).built).toBe(true);
  });

  it('prints at most the row cap of stderr lines and counts the rest', () => {
    const text = render(stopped([], Array.from({ length: SECTION_ROWS_MAX + 7 }, () => 'x').join('\n')));
    expect(text.match(/^ {4}\| x$/gm)).toHaveLength(SECTION_ROWS_MAX);
    expect(text).toContain(`\n    | x\n    7 more line(s) of what this gate printed, not shown here: ${GATE}.\n`);
    expect(buildSummary(text).built).toBe(true);
  }, 30_000);
});

describe('the partial results', () => {
  it('cuts a 2 MB message, a 100,000-character name and rule id, on 5,000 findings at once', () => {
    const long = 'm'.repeat(100_000);
    const findings = [
      packageFinding(PATH, { message: MESSAGE, ruleId: `dep-guard/${PATH}` }),
      ...many(4_999, (index) => packageFinding(`${index}-${PATH}`, { message: long })),
    ];
    const text = render(stopped(findings));
    expect(longest(text)).toBeLessThan(LINE_MAX);
    expect(text).toContain('partial results, because this gate could not finish: 5000 finding(s) (5000 blocking) ');
    expect(text.match(/^ {6}BLOCKING {2}/gm)).toHaveLength(5_000);
    expect(text).toContain(`${'m'.repeat(FIELD_CHARS_MAX)} ${notice(MESSAGE.length, GATE)}\n`);
    const summary = buildSummary(text);
    expect(summary.built).toBe(true);
    expect(summary.lines.join('\n')).toContain('5000 findings (5000 blocking): high `');
  }, 30_000);

  it('lists at most the row cap under --verbose, and does not send the reader to SARIF, which has none of them', () => {
    const text = render(stopped(many(SECTION_ROWS_MAX + 4, (index) => packageFinding(`n${index}`))));
    expect(text.match(/^ {6}BLOCKING {2}/gm)).toHaveLength(SECTION_ROWS_MAX);
    expect(text).toContain(`\n      4 more finding(s) in the partial results, not shown here: ${GATE}.\n`);
    expect(buildSummary(text).built).toBe(true);
  }, 30_000);

  it('escapes what is left of a cut message whole', () => {
    const text = render(stopped([packageFinding('a', { message: '\u202e'.repeat(FIELD_CHARS_MAX + 1) })]));
    expect(text).toContain(`${'\\u202e'.repeat(FIELD_CHARS_MAX)} ${notice(FIELD_CHARS_MAX + 1, GATE)}\n`);
  });
});

describe('the preview', () => {
  it('cuts a 2 MB message and does not send the reader to SARIF, which has no preview finding', () => {
    const gate = outcome({ findings: [finding({ message: MESSAGE })] });
    const preview = { gates: [gate], findings: gate.findings, skipped: [], deferred: [], overBudget: [], threw: null };
    const lines = previewLines({ ...result([]), preview: preview as unknown as RunPreview }, true);
    expect(lines).toContain(`      ${'m'.repeat(FIELD_CHARS_MAX)} ${notice(MESSAGE.length, GATE)}`);
  });
});

describe('what the summary reads', () => {
  /** The same report with the long field at exactly the cap, which nothing cuts. */
  const same = (make: (text: string) => GateOutcome): void => {
    const cut = buildSummary(render(make('q'.repeat(100_000))));
    const whole = buildSummary(render(make('q'.repeat(FIELD_CHARS_MAX))));
    expect([whole.built, whole.reason]).toEqual([true, undefined]);
    expect(cut).toEqual(whole);
  };
  const reported = (overrides: Partial<Finding>): Partial<GateOutcome> => ({
    exitCode: 0,
    findings: [finding({ blocking: false, severity: 'low', ...overrides })],
  });

  it('is the same for a cut message, path or rule id of a reported finding', () => {
    same((text) => outcome(reported({ message: text })));
    same((text) => outcome(reported({ subject: { kind: 'location', file: text, line: 1, column: 1 } })));
    same((text) => outcome(reported({ ruleId: `vault-guard/${text}` })));
  });

  it('is the same for a cut package name or version of an osv-scanner advisory', () => {
    const osv = (name: string, version: string): GateOutcome =>
      outcome({
        role: 'vulnerabilities',
        product: 'osv-scanner',
        ...reported({
          product: 'osv-scanner',
          ruleId: 'osv-scanner/GHSA-1',
          subject: { kind: 'package', name, manifest: 'package-lock.json' },
          details: { version },
        }),
      } as Partial<GateOutcome>);
    same((text) => osv(text, '1.0.0'));
    same((text) => osv('lodash', text));
  });

  it('is the same for a cut threshold', () => {
    same((text) =>
      outcome({
        role: 'dependencies',
        product: 'dep-guard',
        exitCode: 0,
        run: { failOn: text, suppressed: 0, ignored: 0, diagnostics: [], details: {} },
      } as unknown as Partial<GateOutcome>)
    );
  });

  it('is the same for a cut note, stderr line and partial finding', () => {
    same((text) =>
      outcome({
        exitCode: 0,
        run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [{ code: 'file.too_large', message: text }], details: {} },
      } as unknown as Partial<GateOutcome>)
    );
    same((text) => stopped([packageFinding(text, { message: text, ruleId: `dep-guard/${text}` })], text));
  });

  it('takes nothing from a cut field that holds the lines it looks for', () => {
    const forged =
      '\n  9 more finding(s) in this gate, not shown here: re-run with --verbose, or read the SARIF report ' +
      '(--format sarif). They count toward everything on this report.\n    report  low  forged/rule\nverdict: exit 0, ';
    const plain = buildSummary(render(outcome(reported({ message: 'x' }))));
    for (const message of [forged, forged + MESSAGE, 'x'.repeat(FIELD_CHARS_MAX - forged.length) + forged + 'tail']) {
      expect(buildSummary(render(outcome(reported({ message }))))).toEqual(plain);
    }
  });
});
