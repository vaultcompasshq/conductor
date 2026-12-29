import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RunSummary } from '../src/envelope.js';
import { type GateOutcome, PREVIEW_WITHHELD } from '../src/gate-runner.js';
import {
  normalizeDepGuard,
  normalizeGitleaks,
  normalizeIntentGuard,
  normalizeMissingGate,
  normalizeOsvScanner,
  normalizeVaultGuard,
} from '../src/normalize.js';
import {
  PREVIEW_HEADER,
  gateLogLines,
  previewLogLines,
  proposalLogLines,
  renderText,
  verdictToken,
} from '../src/output-text.js';
import type { RunPreview, RunResult } from '../src/run.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));
}

function outcome(overrides: Partial<GateOutcome>): GateOutcome {
  return {
    role: 'dependencies',
    product: 'dep-guard',
    productVersion: '0.2.0',
    argv: ['scan', '--staged', '--format', 'json'],
    binary: {
      command: '/usr/local/bin/dep-guard',
      argvPrefix: ['scan'],
      source: 'path',
      candidate: 'dep-guard',
      versionProbe: null,
    },
    exitCode: 1,
    durationMs: 75,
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

function result(
  gates: GateOutcome[],
  exitCode: number,
  deferred: RunResult['deferred'] = [],
  skipped: RunResult['skipped'] = [],
  excluded: RunResult['excluded'] = [],
  treeUnchanged: RunResult['treeUnchanged'] = []
): RunResult {
  const findings = gates.flatMap((gate) => gate.findings);
  return {
    schemaVersion: 1,
    generatedAt: '2026-09-02T00:00:00.000Z',
    gates,
    deferred,
    skipped,
    excluded,
    treeUnchanged,
    findings,
    trustBase: null,
    proposals: [],
    summary: {
      blocking: findings.filter((finding) => finding.blocking).length,
      byProduct: {},
      bySeverity: {},
    },
    exitCode,
  };
}

const depGuard = normalizeDepGuard(fixture('dep-guard-0.2.0-blocking.json'), '0.2.0');
const vaultGuard = normalizeVaultGuard(fixture('vault-guard-1.4.2-blocking.json'), '1.4.2');

describe('the text report with the two external gates', () => {
  const gitleaks = normalizeGitleaks(fixture('gitleaks-8.30.1-history-blocking.json'), '8.30.1', true);
  const osv = normalizeOsvScanner(
    fixture('osv-scanner-2.6.0-blocking.json'),
    '2.6.0',
    true,
    ['/tmp/conductor-osv-fixture'],
    ['package-lock.json']
  );
  const text = renderText(
    result(
      [
        outcome({ findings: depGuard.findings, run: depGuard.run }),
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          productVersion: '1.4.2',
          findings: vaultGuard.findings,
          run: vaultGuard.run,
        }),
        outcome({ role: 'intent', product: 'intent-guard', productVersion: '1.2.0', exitCode: 0 }),
        outcome({
          role: 'secrets-history',
          product: 'gitleaks',
          productVersion: '8.30.1',
          stage: 'ci',
          exitCode: 3,
          findings: gitleaks.findings,
          run: gitleaks.run,
        }),
        outcome({
          role: 'vulnerabilities',
          product: 'osv-scanner',
          productVersion: '2.6.0',
          stage: 'ci',
          findings: osv.findings,
          run: osv.run,
        }),
      ],
      1
    )
  );

  it('has a header line per gate naming each external tool and its version', () => {
    expect(text).toMatch(/secrets-history\s+gitleaks 8\.30\.1/);
    expect(text).toMatch(/vulnerabilities\s+osv-scanner 2\.6\.0/);
  });

  it('names the leak by file:line and never prints the secret', () => {
    expect(text).toMatch(/gitleaks\/doppler-api-token\s+config\.json:3/);
    expect(text).not.toContain('dp.pt.q7ZkR2');
    expect(text).not.toContain('REDACTED');
  });

  it('names the package and the OSV id on each vulnerability line', () => {
    expect(text).toMatch(/osv-scanner\/GHSA-35jh-r3h4-6jhm\s+lodash@4\.17\.20 \(package-lock\.json\) {2}fix 4\.17\.21/);
  });

  it('names the lockfile the umbrella passed and how many sources had findings, on the vulnerabilities line (issue #72)', () => {
    expect(text).toMatch(/lockfiles 1 \(package-lock\.json\)/);
    expect(text).toMatch(/sources-with-findings 1/);
  });
});

describe('the vulnerabilities line tells a clean scan from nothing to scan (issue #72)', () => {
  it('names the lockfile and says zero sources had findings, on a clean scan', () => {
    const clean = normalizeOsvScanner(
      fixture('osv-scanner-2.6.0-clean.json'),
      '2.6.0',
      false,
      [],
      ['pnpm-lock.yaml']
    );
    const text = renderText(
      result(
        [
          outcome({
            role: 'vulnerabilities',
            product: 'osv-scanner',
            productVersion: '2.6.0',
            exitCode: 0,
            findings: clean.findings,
            run: clean.run,
          }),
        ],
        0
      ),
      // Otherwise this run counts as fully clean and renderText prints the
      // one-line compact summary instead of the per-gate report.
      { verbose: true }
    );
    expect(text).toMatch(/lockfiles 1 \(pnpm-lock\.yaml\)/);
    expect(text).toMatch(/sources-with-findings 0/);
  });

  it('says nothing to scan, unchanged, rather than printing a lockfile count of zero', () => {
    // This hand-builds the exact GateOutcome shape runGate's nothing-to-scan
    // path produces (EMPTY_RUN plus a conductor/nothing-to-scan diagnostic,
    // gate-runner.ts:1063-1120): it never calls runGate itself, so it pins
    // only the text renderer's behaviour given that shape. That the real
    // code path actually produces this shape, without spawning osv-scanner,
    // is covered separately by "reports nothing-to-scan without spawning
    // osv-scanner when no lockfile is tracked" in tests/gate-runner.test.ts.
    const text = renderText(
      result(
        [
          outcome({
            role: 'vulnerabilities',
            product: 'osv-scanner',
            productVersion: '2.6.0',
            exitCode: 0,
            findings: [],
            run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: {} },
            diagnostics: [
              {
                code: 'conductor/nothing-to-scan',
                message: 'osv-scanner read no lockfile, so nothing was scanned. Tracked dependency files not handed to osv-scanner: pyproject.toml.',
              },
            ],
          }),
        ],
        0
      )
    );
    expect(text).not.toMatch(/lockfiles /);
    expect(text).not.toMatch(/sources-with-findings/);
    expect(text).toMatch(/conductor\/nothing-to-scan: .*Tracked dependency files not handed to osv-scanner: pyproject\.toml/);
  });
});

describe('the dependencies line reports whether dep-guard ran online (issue #72, fix round)', () => {
  function dependenciesLine(run: RunSummary): string {
    const text = renderText(
      result(
        [outcome({ role: 'dependencies', product: 'dep-guard', productVersion: '0.2.0', run, findings: [] })],
        0
      )
    );
    return text.slice(text.indexOf('dependencies'));
  }

  it('shows the online-flag as not passed when the umbrella did not pass --online and dep-guard says nothing', () => {
    const clean = normalizeDepGuard(fixture('dep-guard-0.2.0-clean.json'), '0.2.0', false);
    const line = dependenciesLine(clean.run);
    expect(line).toMatch(/online-flag not passed/);
    expect(line).not.toMatch(/\bonline false\b/);
  });

  it('shows the online-flag as passed when the umbrella did pass --online and dep-guard says nothing', () => {
    const clean = normalizeDepGuard(fixture('dep-guard-0.2.0-clean.json'), '0.2.0', true);
    expect(dependenciesLine(clean.run)).toMatch(/online-flag passed/);
  });

  it('prints dep-guard\'s own enabled claim, true, even when the umbrella never passed --online', () => {
    // dep-guard also turns online checks on from its own config's "online"
    // key, with no flag involved, so the flag alone would say "not passed"
    // while dep-guard's JSON says it ran online: a contradiction the line
    // must not state.
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: Record<string, unknown>;
    };
    raw.run.online = { enabled: true };
    const normalized = normalizeDepGuard(raw, '0.2.0', false);
    const line = dependenciesLine(normalized.run);
    expect(line).toMatch(/\bonline true\b/);
    expect(line).not.toMatch(/online-flag/);
  });

  it('shows the lookup and skipped-by-deadline counts dep-guard reports', () => {
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: Record<string, unknown>;
    };
    raw.run.online = { enabled: true, lookupsAttempted: 5, lookupsSkippedByDeadline: 2 };
    const normalized = normalizeDepGuard(raw, '0.2.0', true);
    const line = dependenciesLine(normalized.run);
    expect(line).toMatch(/\bonline true\b/);
    expect(line).toMatch(/lookups 5/);
    expect(line).toMatch(/skipped-by-deadline 2/);
  });

  it('surfaces an older dep-guard\'s own online-deadline-exceeded diagnostic when it has no online object', () => {
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: { diagnostics: Array<{ code: string; message: string }> };
    };
    raw.run.diagnostics = [
      {
        code: 'online-deadline-exceeded',
        message:
          'publish-age: the per-run online budget (20000ms) was spent before 3 lookup(s) could run; ' +
          'those findings kept their offline result',
      },
    ];
    const normalized = normalizeDepGuard(raw, '0.2.0', true);
    const line = dependenciesLine(normalized.run);
    expect(line).toMatch(/online-flag passed/);
    expect(line).toMatch(/online-deadline-exceeded/);
    expect(line).toMatch(/budget/);
  });

  it('prints dep-guard\'s own diagnostic exactly once, never a second umbrella-minted note about the same event', () => {
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: Record<string, unknown>;
    };
    raw.run.online = { enabled: true, lookupsAttempted: 5, lookupsSkippedByDeadline: 2 };
    (raw.run as { diagnostics: Array<{ code: string; message: string }> }).diagnostics = [
      {
        code: 'online-deadline-exceeded',
        message:
          'publish-age: the per-run online budget (20000ms) was spent before 2 lookup(s) could run; ' +
          'those findings kept their offline result',
      },
    ];
    const normalized = normalizeDepGuard(raw, '0.2.0', true);
    const line = dependenciesLine(normalized.run);
    const noteLines = line.split('\n').filter((l) => l.includes('online-deadline-exceeded'));
    expect(noteLines).toHaveLength(1);
  });

  it('prints the flag-derived part only when the online object is malformed, without failing the gate', () => {
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: Record<string, unknown>;
    };
    raw.run.online = { enabled: true, lookupsAttempted: 'five', lookupsSkippedByDeadline: 2 };
    const normalized = normalizeDepGuard(raw, '0.2.0', true);
    const line = dependenciesLine(normalized.run);
    expect(line).toMatch(/online-flag passed/);
    expect(line).not.toMatch(/\bonline true\b/);
    expect(line).not.toMatch(/lookups/);
  });
});

describe("the intent line prints intent-guard's own 1.7.0 advance-notice warnings", () => {
  // exitCode: 0 on the outcome, matching the real fixture (status "ok"), and
  // verbose: true so the full report is reached ON PURPOSE, by the same rule
  // a --verbose run or the pull-request comment (which always renders with
  // --verbose) reaches it, rather than by accident. Leaving the outcome's
  // exitCode at the outcome() helper's own default (1) used to force the
  // full report a different way: isFullyClean requires every gate's exitCode
  // to be 0, so the accidental 1 failed that check and fell through to the
  // full report regardless of options.verbose. That made this test pass
  // without ever exercising the clean-summary collapse rule at all.
  function intentLine(run: RunSummary): string {
    const text = renderText(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.7.0',
            run,
            findings: [],
            exitCode: 0,
          }),
        ],
        0
      ),
      { verbose: true }
    );
    return text.slice(text.indexOf('intent'));
  }

  it('prints each warning as a note under the gate in the full report, never as a finding', () => {
    const normalized = normalizeIntentGuard(fixture('intent-guard-1.7.0-check-warnings.json'), '1.7.0');
    const line = intentLine(normalized.run);
    expect(line).toMatch(
      /note intent-guard\/warning: Budget protected_paths entry '\/etc\/widget\.conf'/
    );
    expect(line).toMatch(
      /note intent-guard\/warning: Budget allowed_paths entry 'src\/widget\/\/export\.ts'/
    );
    expect(normalized.findings).toEqual([]);
  });

  it('says nothing extra when an installed intent-guard never sent a warnings field', () => {
    const normalized = normalizeIntentGuard(fixture('intent-guard-1.2.1-check-passing.json'), '1.2.1');
    const line = intentLine(normalized.run);
    expect(line).not.toMatch(/note intent-guard\/warning/);
  });

  it('counts the warnings in the clean one-line summary instead of printing their text, without --verbose or a non-clean run to force the full report', () => {
    const normalized = normalizeIntentGuard(fixture('intent-guard-1.7.0-check-warnings.json'), '1.7.0');
    const text = renderText(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.7.0',
            run: normalized.run,
            findings: [],
            exitCode: 0,
          }),
        ],
        0
      )
    );
    expect(text.startsWith('conductor: clean, nothing blocked.')).toBe(true);
    expect(text).toMatch(/\b2 note\(s\)\./);
    expect(text).not.toMatch(/Budget protected_paths entry/);
    expect(text).not.toMatch(/Budget allowed_paths entry/);
    expect(text.endsWith('Re-run with --verbose for the full report.\n')).toBe(true);
  });
});

describe('the combined text report', () => {
  const text = renderText(
    result(
      [
        outcome({ findings: depGuard.findings, run: depGuard.run }),
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          productVersion: '1.4.2',
          findings: vaultGuard.findings,
          run: vaultGuard.run,
        }),
      ],
      1
    )
  );

  it('has one section per gate, in gate order', () => {
    const dependencies = text.indexOf('dependencies');
    const secrets = text.indexOf('secrets');
    expect(dependencies).toBeGreaterThan(-1);
    expect(secrets).toBeGreaterThan(dependencies);
  });

  it('names the product and its version in the section header', () => {
    expect(text).toMatch(/dep-guard 0\.2\.0/);
    expect(text).toMatch(/vault-guard 1\.4\.2/);
  });

  it('shows the exit code and duration each gate reported', () => {
    expect(text).toMatch(/exit 1/);
    expect(text).toMatch(/75ms/);
  });

  it('puts blocking findings before the rest', () => {
    const lines = text.split('\n').filter((line) => line.includes('dep-guard/'));
    // Both fixture findings block, and the critical one leads: first in the
    // head block's named findings, and first again in the gate's section.
    expect(lines[0]).toMatch(/^finding: BLOCKING dep-guard dep-guard\/typosquat /);
    expect(lines[2]).toMatch(/critical/);
    expect(lines[2]).toMatch(/typosquat/);
  });

  it('shows the threshold each gate gated on, rather than one shared number', () => {
    expect(text).toMatch(/threshold medium/);
  });

  it('reports the suppressed and ignored counts, so a quiet report is not mistaken for a clean one', () => {
    expect(text).toMatch(/suppressed 0/);
    expect(text).toMatch(/ignored 0/);
  });

  it('says "ignored not reported" for a gate that reports no ignore count', () => {
    // vault-guard drops ignored files before they reach its output, so it
    // has no count to give. Printing "ignored 0" states a fact the gate
    // never stated, and reads as "nothing was ignored".
    // The section header, not the per-gate summary line above the sections.
    const secretsSection = text.slice(text.indexOf('\nsecrets  '));
    expect(secretsSection).toMatch(/ignored not reported/);
    expect(secretsSection).not.toMatch(/ignored 0/);
  });

  it('renders the per-gate run facts rather than collecting them and dropping them', () => {
    expect(text).toMatch(/mode staged/);
    expect(text).toMatch(/lockfileFormat none/);
    expect(text).toMatch(/patternsActive 59/);
  });

  it('leaves out a run fact the gate did not report', () => {
    // A null is an absence, not a value: "corpusBuiltAt null" is noise.
    expect(text).not.toMatch(/\bnull\b/);
  });

  it('leaves out a structured run fact rather than rendering it as [object Object]', () => {
    // Caught in a real dogfood run: the intent gate's category breakdown
    // printed as "[object Object]" and its empty reasons list printed as a
    // key with no value. Both belong in the SARIF details bag, not in a
    // one-line terminal summary.
    const structured = renderText(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            run: {
              failOn: null,
              suppressed: 0,
              ignored: 0,
              diagnostics: [],
              details: {
                contractFound: true,
                driftCategories: { scope_creep: 0 },
                reasons: [],
                driftAction: 'proceed',
              },
            },
          }),
        ],
        0
      )
    );

    expect(structured).not.toMatch(/\[object Object\]/);
    expect(structured).not.toMatch(/driftCategories/);
    expect(structured).not.toMatch(/reasons/);
    // The scalars beside them still render.
    expect(structured).toMatch(/contractFound true/);
    expect(structured).toMatch(/driftAction proceed/);
  });

  it('shows a gate diagnostic without turning it into a finding', () => {
    expect(text).toMatch(/lockfile-missing/);
    // Two findings, each named once in the head block and once in the
    // section; the diagnostic adds no third.
    expect(text.match(/dep-guard\//g)).toHaveLength(4);
    expect(text.match(/^finding: .*dep-guard\//gm)).toHaveLength(2);
  });

  it('ends with a one-line verdict carrying the composed exit code', () => {
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/^verdict:/);
    expect(last).toMatch(/exit 1/);
  });
});

describe('the version line in the full report', () => {
  it('prints "conductor <version>" as the first line when a version is given', () => {
    const text = renderText(
      result([outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run })], 1),
      { version: '9.9.9' }
    );
    const lines = text.split('\n');
    expect(lines[0]).toBe('conductor 9.9.9');
  });

  it('prints no version line at all when none is given', () => {
    const text = renderText(
      result([outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run })], 1)
    );
    expect(text).not.toMatch(/^conductor \d/m);
  });

  it('does not add a line to the one-line clean summary', () => {
    // The summary line is kept to exactly one line by design; the version is
    // not the fact a clean run needs to lead with, so it stays off this path.
    const text = renderText(result([outcome({ exitCode: 0 })], 0), { version: '9.9.9' });
    expect(text.trimEnd().split('\n')).toHaveLength(1);
  });
});

describe('a gate that could not run', () => {
  const text = renderText(
    result(
      [
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          binary: null,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
        }),
      ],
      2
    )
  );

  it('says so loudly instead of printing an empty clean section', () => {
    expect(text).toMatch(/DID NOT RUN/);
    expect(text).toMatch(/binary-missing/);
  });

  it('prints the umbrella own blocking finding in that gate section', () => {
    expect(text).toMatch(/conductor\/gate-missing/);
  });

  it('says the version is unknown rather than printing a blank', () => {
    expect(text).toMatch(/version unknown/);
  });

  it('makes the verdict say a gate could not run, not that the code is clean', () => {
    // The verdict sentence, then what to do about the gate that could not
    // run: the last line of an exit 2 report is that, not the verdict.
    const lines = text.trimEnd().split('\n');
    const verdictLine = lines.find((line) => line.startsWith('verdict: ')) as string;
    expect(verdictLine).toMatch(/could not run/);
    expect(verdictLine).toMatch(/exit 2/);
    expect(lines.slice(lines.indexOf(verdictLine) + 1)).toEqual([
      'what to do: first, intent (intent-guard) could not run, and its section above the verdict says why. Fix that and run ' +
        'the same command again: until it runs, nothing here is a clean result.',
    ]);
  });
});

describe('a clean run', () => {
  it('says every gate ran and none blocked, under --verbose', () => {
    const text = renderText(result([outcome({ exitCode: 0 })], 0), { verbose: true });
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/exit 0/);
    expect(last).toMatch(/none blocked/);
  });
});

describe('a fully clean run, which is most runs', () => {
  // The whole v0.2 design constraint is that the gates must not slow
  // development down, and the cost it names is CEREMONY rather than runtime.
  // Twelve lines of per-gate detail on a commit that found nothing is that
  // cost being paid on every commit, so a clean run says one line.
  const clean = result(
    [
      outcome({ exitCode: 0 }),
      outcome({ role: 'secrets', product: 'vault-guard', productVersion: '1.4.2', exitCode: 0 }),
    ],
    0
  );

  it('prints exactly one line', () => {
    const text = renderText(clean);
    expect(text.trimEnd().split('\n')).toHaveLength(1);
  });

  it('names the gates that ran', () => {
    const text = renderText(clean);
    expect(text).toMatch(/dependencies/);
    expect(text).toMatch(/secrets/);
  });

  it('prints none of the per-gate detail', () => {
    const text = renderText(clean);
    expect(text).not.toMatch(/threshold/);
    expect(text).toMatch(/0 suppressed, 0 ignored across all gates/);
    expect(text).not.toMatch(/^verdict:/m);
  });

  it('says how to see the detail', () => {
    expect(renderText(clean)).toMatch(/--verbose/);
  });

  it('prints the full report under --verbose', () => {
    const text = renderText(clean, { verbose: true });
    expect(text).toMatch(/threshold medium/);
    expect(text).toMatch(/^verdict: exit 0/m);
  });

  it('names a gate the stage filter deferred, on the same line', () => {
    // A deferred gate is the one thing a summary line must never swallow: a
    // commit-stage run otherwise reads exactly like a run that checked
    // everything.
    const text = renderText(
      result([outcome({ exitCode: 0 })], 0, [
        { role: 'intent', product: 'intent-guard', stage: 'ci' },
      ])
    );
    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toMatch(/Deferred to a later stage/);
    expect(text).toMatch(/intent/);
    expect(text).toMatch(/stage ci/);
  });

  it('counts the gate own notes rather than hiding them or printing them all', () => {
    // A gate's own note is a statement about how much this run covered: the
    // standing one about pnpm lockfiles not recording install-script
    // metadata is a permanent property of that file format rather than news
    // about this commit. Counted, not printed, and it does not stop the run
    // being clean.
    const text = renderText(
      result(
        [
          outcome({
            exitCode: 0,
            run: {
              failOn: 'medium',
              suppressed: 0,
              ignored: 0,
              diagnostics: [
                { code: 'dep-guard/lockfile-missing', message: 'no lockfile found' },
                { code: 'dep-guard/no-script-metadata', message: 'the format records none' },
              ],
              details: {},
            },
          }),
        ],
        0
      )
    );

    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toMatch(/2 note\(s\)/);
    expect(text).not.toMatch(/lockfile-missing/);
  });

  it('names a gate that ran but could not have blocked anything', () => {
    // A repository on the adoption ramp otherwise reads clean with no hint
    // that one of the gates it just named had no vote. "Clean" and "one of
    // these could not have failed the run" are two different pieces of news.
    const text = renderText(
      result(
        [
          outcome({ exitCode: 0 }),
          outcome({ role: 'intent', product: 'intent-guard', exitCode: 0, enforce: false }),
        ],
        0
      )
    );

    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toMatch(/enforce: false in \.guardrails\.yaml: intent \(intent-guard\)/);
    // The gate that did have a vote is not swept into the same clause.
    expect(text).not.toMatch(/enforce: false[^.]*dependencies/);
  });

  it('says every gate that ran was enforced, as a zero count that still prints', () => {
    expect(renderText(result([outcome({ exitCode: 0 })], 0))).toMatch(/0 gate\(s\) not enforced/);
  });
});

describe('an umbrella diagnostic is not a note', () => {
  // The discriminator, applied: a statement about how much of the policy a
  // run covered is a notification, and a statement that something went wrong
  // is a result. A gate's own note is the first.
  // conductor/blocking-count-mismatch is the second: it is the umbrella saying
  // its own report may disagree with the gate's own verdict, which is a defect
  // in this run rather than a permanent property of anything.
  const withDiagnostic = result(
    [
      outcome({
        exitCode: 0,
        diagnostics: [
          { code: 'conductor/blocking-count-mismatch', message: 'the counts disagree' },
        ],
      }),
    ],
    0
  );

  it('prints the full report even though nothing blocked and nothing broke', () => {
    const text = renderText(withDiagnostic);

    expect(text).toMatch(/^conductor run: /m);
    expect(text).toMatch(/blocking-count-mismatch/);
    expect(text).toMatch(/^verdict: exit 0/m);
  });

  it('is not counted among the notes on a summary line, because there is none', () => {
    expect(renderText(withDiagnostic)).not.toMatch(/note\(s\)/);
  });
});

describe('a run that is not fully clean prints the full report', () => {
  it('prints it when a gate blocked', () => {
    const text = renderText(result([outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run })], 1));
    expect(text).toMatch(/^conductor run: /m);
    expect(text).toMatch(/^verdict: exit 1/m);
  });

  it('prints it when an unenforced gate blocked, even though the run exits 0', () => {
    // The exit code alone is not the test. A gate with enforce: false that
    // blocked found something real, and a one-line "clean" would swallow the
    // only report of it anybody sees.
    const text = renderText(
      result([outcome({ exitCode: 1, enforce: false, findings: depGuard.findings, run: depGuard.run })], 0)
    );
    expect(text).toMatch(/BLOCKING/);
    expect(text).toMatch(/dep-guard\/typosquat/);
    expect(text).toMatch(/^verdict: exit 0/m);
  });

  it('prints it when a gate could not run, even though the run exits 0', () => {
    const text = renderText(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: null,
            exitCode: null,
            binary: null,
            enforce: false,
            couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
            findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
          }),
        ],
        0
      )
    );
    expect(text).toMatch(/DID NOT RUN/);
  });

  it('prints it when no gate ran at all, so the three empty-run verdicts survive', () => {
    // Nothing blocked and nothing broke, so the clean predicate holds, but
    // "no gate ran because none is enabled" is exactly the state somebody
    // needs told about and it is not a clean commit.
    const text = renderText(result([], 0));
    expect(text).toMatch(/no gate ran/);
  });
});

describe('an advisory-capped constraint finding in the text report (issue #34)', () => {
  // Same real fixture as the SARIF and normalize tests: a run that blocks on
  // scope_creep alone (drift.action soft_block, 71/100) while also carrying
  // a strong, prose-sourced constraint match intent-guard itself marks
  // advisory. Before the fix, this finding's line printed BLOCKING because
  // every drift finding inherited the run's own driftAction.
  const intentGuardAdvisoryCapped = normalizeIntentGuard(
    fixture('intent-guard-1.7.0-check-advisory-capped.json'),
    '1.7.0'
  );
  const text = renderText(
    result(
      [
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: '1.7.0',
          exitCode: 1,
          findings: intentGuardAdvisoryCapped.findings,
          run: intentGuardAdvisoryCapped.run,
        }),
      ],
      1
    )
  );

  it('marks the capped constraint finding as a report, not BLOCKING', () => {
    const lines = text.split('\n');
    // The message line of the gate's section, under that finding's own
    // header, not the head block's one-line naming of the same finding.
    const messageLine = lines.findIndex(
      (line) => line.startsWith('      ') && line.includes('advisory critical constraint at risk')
    );
    expect(messageLine).toBeGreaterThan(-1);
    expect(lines[messageLine - 1]).toMatch(/report\s+low\*/);
    // And the head block, which names only what blocks, does not name it.
    expect(text).not.toMatch(/^finding: .*advisory critical constraint at risk/m);
  });

  it('still marks the scope_creep finding that drove the block as BLOCKING', () => {
    const lines = text.split('\n');
    const messageLine = lines.findIndex(
      (line) => line.startsWith('      ') && line.includes('Out-of-scope touched')
    );
    expect(messageLine).toBeGreaterThan(-1);
    expect(lines[messageLine - 1]).toMatch(/BLOCKING\s+high\*/);
  });
});

describe('the advisory option maps a blocking verdict to exit 0 in the text report', () => {
  // TextOptions.advisory never touches the RunResult itself: the exit code
  // the gates actually produced stays 1 here, exactly as it does without the
  // flag. What changes is only how the verdict LINE reads, because the
  // process exit is decided in cli.ts from this same RunResult.exitCode, not
  // from anything renderText returns. A findings-blocked run is reused so
  // this test and its sibling below are the pinned pair the brief asks for.
  const blocked = result(
    [outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run })],
    1
  );

  it('says exit 1 and never mentions advisory when the flag is not passed', () => {
    // The existing behaviour, pinned in the same test as its advisory sibling
    // below so the pair cannot drift apart.
    const text = renderText(blocked);
    expect(text).toMatch(/BLOCKING/);
    expect(text).toMatch(/^verdict: exit 1, 2 blocking finding\(s\) in 1 of 1 enforced gate\(s\)\.$/m);
    expect(text.toLowerCase()).not.toMatch(/advisory/);
  });

  it('says exit 0 and that findings were advisory when the flag is passed', () => {
    // Findings still print as BLOCKING in the per-gate section: advisory
    // changes the verdict's own exit-code claim, never what the gate found.
    // Mutation proof: deleting the `advisory` branch in verdictForRun (falling
    // through to the exit 1 wording unconditionally) turns this red, because
    // the verdict line would then read "exit 1" with no mention of advisory.
    const text = renderText(blocked, { advisory: true });
    expect(text).toMatch(/BLOCKING/);
    expect(text).toMatch(/dep-guard\/typosquat/);
    expect(text).toMatch(/^verdict: exit 0, 2 blocking finding\(s\) in 1 of 1 enforced gate\(s\)\. Findings were advisory and did not block/m);
  });

  it('leaves exit 2 alone: advisory only maps exit 1, never a could-not-run verdict', () => {
    // The load-bearing asymmetry: --advisory is about a FINDING, never about
    // a gate that did not run. Mutation proof: making the advisory branch
    // apply whenever `advisory` is true, without also checking
    // `result.exitCode === EXIT_BLOCKED`, turns this red because the exit 2
    // verdict would then also read "exit 0".
    const brokenResult = result(
      [
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          binary: null,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
        }),
      ],
      2
    );
    const text = renderText(brokenResult, { advisory: true });
    expect(text).toMatch(/^verdict: exit 2, a gate could not run/m);
  });
});

describe('a gate that blocked but is not enforced', () => {
  const text = renderText(
    result(
      [
        outcome({
          exitCode: 1,
          enforce: false,
          findings: depGuard.findings,
          run: depGuard.run,
        }),
      ],
      0
    )
  );

  it('still prints every finding, with the gate own blocking marker intact', () => {
    // enforce: false is about the exit code and nothing else. Quieting the
    // findings would make the report agree with the exit code by hiding what
    // the gate actually said.
    expect(text).toMatch(/BLOCKING/);
    expect(text).toMatch(/dep-guard\/typosquat/);
  });

  it('says in plain words that the gate blocked and enforce is false', () => {
    // A green exit next to red findings has to explain itself on the same
    // screen, or the next reader assumes the report is broken.
    expect(text).toMatch(/enforce/);
    expect(text).toMatch(/not enforced/);
  });

  it('marks the gate header, so the section is not read as an ordinary failure', () => {
    const header = text.split('\n').find((line) => line.startsWith('dependencies')) as string;
    expect(header).toMatch(/not enforced/);
  });

  it('does not claim in the verdict that none blocked', () => {
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/exit 0/);
    expect(last).not.toMatch(/none blocked/);
    expect(last).toMatch(/enforce/);
  });
});

describe('a gate that could not run and is not enforced', () => {
  const text = renderText(
    result(
      [
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          binary: null,
          enforce: false,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
        }),
      ],
      0
    )
  );

  it('still says loudly that the gate did not run', () => {
    expect(text).toMatch(/DID NOT RUN/);
    expect(text).toMatch(/binary-missing/);
  });

  it('records it as a note rather than as the exit 2 it would otherwise be', () => {
    expect(text).toMatch(/not enforced/);
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/exit 0/);
    expect(last).not.toMatch(/^verdict: exit 2/);
  });

  it('does not also call it a gate that blocked', () => {
    // Its findings list holds the umbrella's own blocking gate-missing
    // finding, so a naive "has a blocking finding" test reports the same
    // gate as having blocked AND as having failed to run, which are
    // opposite claims about the same gate.
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/intent could not run/);
    expect(last).not.toMatch(/intent blocked/);
  });
});

describe('the verdict when enforced and unenforced gates are mixed', () => {
  function brokenGate(role: 'secrets' | 'intent', enforce: boolean) {
    return outcome({
      role,
      product: role === 'secrets' ? 'vault-guard' : 'intent-guard',
      productVersion: null,
      exitCode: null,
      binary: null,
      enforce,
      couldNotRun: { reason: 'binary-missing', detail: 'binary missing' },
      findings: [
        normalizeMissingGate(
          role,
          role === 'secrets' ? 'vault-guard' : 'intent-guard',
          [role === 'secrets' ? 'vault-guard' : 'intent-guard']
        ),
      ],
    });
  }

  it('names only the enforced gate as the reason for exit 2', () => {
    // The unenforced one could not run either, but it is not why this run
    // failed, and listing it among the reasons sends somebody to install a
    // gate that would not have changed the answer.
    const text = renderText(result([brokenGate('secrets', true), brokenGate('intent', false)], 2));
    const last = text.split('\n').find((line) => line.startsWith('verdict: ')) as string;
    // What to do, under the verdict, names only the enforced gate too.
    expect(text.split('\n').filter((line) => line.startsWith('what to do: '))).toEqual([
      expect.stringMatching(/^what to do: first, secrets \(vault-guard\) could not run/),
    ]);

    expect(last).toMatch(/exit 2/);
    // The parenthesised list is the reason. Exactly one gate is in it.
    expect(last).toMatch(/a gate could not run \(secrets\)/);
    expect(last).not.toMatch(/\([^)]*intent[^)]*\)/);
  });

  it('still mentions the unenforced gate, as something that is not the reason', () => {
    const text = renderText(result([brokenGate('secrets', true), brokenGate('intent', false)], 2));
    const last = text.split('\n').find((line) => line.startsWith('verdict: ')) as string;

    expect(last).toMatch(/intent could not run/);
    expect(last).toMatch(/that is not why/);
  });

  it('counts only enforced gates in the exit 1 verdict', () => {
    // One enforced gate blocked. The unenforced one contributed a finding of
    // the umbrella's own, and counting it made the verdict claim two
    // blocking findings across two gates for a run that failed over one.
    const text = renderText(
      result(
        [
          outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run }),
          brokenGate('intent', false),
        ],
        1
      )
    );
    const last = text.trimEnd().split('\n').pop() as string;

    expect(last).toMatch(/exit 1/);
    expect(last).toMatch(/2 blocking finding\(s\) in 1 of 1 enforced gate\(s\)/);
    expect(last).not.toMatch(/of 2 enforced gate\(s\)/);
  });

  it('lets the header count everything on screen while the verdict counts what failed', () => {
    // Two different questions. The header is an inventory of the report
    // under it, so a reader counting finding lines has to reach its number;
    // the verdict is about what failed the run. Narrowing the header would
    // make it disagree with the lines it introduces.
    const text = renderText(
      result(
        [
          outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run }),
          brokenGate('intent', false),
        ],
        1
      )
    );

    expect(text).toMatch(/^conductor run: 2 gate\(s\), 3 finding\(s\)/m);
    expect(text).toMatch(/verdict: exit 1, 2 blocking finding\(s\) in 1 of 1 enforced gate\(s\)/);
  });

  it('still says the unenforced gate broke, in the same exit 1 verdict', () => {
    // Dropping it from the count must not drop it from the sentence: a gate
    // that verified nothing is worth a line whatever the exit code was.
    const text = renderText(
      result(
        [
          outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run }),
          brokenGate('intent', false),
        ],
        1
      )
    );
    const last = text.trimEnd().split('\n').pop() as string;

    expect(last).toMatch(/intent could not run/);
    expect(last).toMatch(/enforce: false/);
  });
});

describe('the verdict when the run exits 1 and nothing is marked blocking', () => {
  // Both branches of reconcileBlocking drop every blocking flag to false while
  // the gate's own non-zero exit code stands, so composeExitCode still returns
  // 1. The verdict is the one line somebody reads when they read nothing else,
  // and "exit 1, 0 blocking finding(s)" contradicts itself on that line.
  function depGuardRaw(): { run: Record<string, unknown> } {
    return fixture('dep-guard-0.2.0-blocking.json') as { run: Record<string, unknown> };
  }

  function verdictFor(raw: unknown): string {
    const normalized = normalizeDepGuard(raw, '0.2.0');
    // The precondition this whole branch is about: the gate exited non-zero
    // and the umbrella marked nothing blocking.
    expect(normalized.findings.some((finding) => finding.blocking)).toBe(false);
    expect(normalized.diagnostics).toHaveLength(1);
    const text = renderText(
      result(
        [outcome({ exitCode: 1, findings: normalized.findings, run: normalized.run, diagnostics: normalized.diagnostics })],
        1
      )
    );
    return text.trimEnd().split('\n').pop() as string;
  }

  it('does not print a blocking count when the threshold was never reported', () => {
    const raw = depGuardRaw();
    delete raw.run.failOn;
    const last = verdictFor(raw);

    expect(last).toMatch(/exit 1/);
    expect(last).not.toMatch(/0 blocking finding\(s\)/);
    expect(last).toMatch(/dependencies/);
    expect(last).toMatch(/could not reconcile/);
    expect(last).toMatch(/exit code decided the run/);
  });

  it('does not print a blocking count when the gate own count and the umbrella count disagree', () => {
    const raw = depGuardRaw();
    raw.run.blockingMatches = 5;
    const last = verdictFor(raw);

    expect(last).toMatch(/exit 1/);
    expect(last).not.toMatch(/0 blocking finding\(s\)/);
    expect(last).toMatch(/dependencies/);
    expect(last).toMatch(/could not reconcile/);
    expect(last).toMatch(/exit code decided the run/);
  });

  it('keeps the unenforced aside on that verdict', () => {
    const raw = depGuardRaw();
    delete raw.run.failOn;
    const normalized = normalizeDepGuard(raw, '0.2.0');
    const text = renderText(
      result(
        [
          outcome({
            exitCode: 1,
            findings: normalized.findings,
            run: normalized.run,
            diagnostics: normalized.diagnostics,
          }),
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: null,
            exitCode: null,
            binary: null,
            enforce: false,
            couldNotRun: { reason: 'binary-missing', detail: 'binary missing' },
            findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
          }),
        ],
        1
      )
    );
    const last = text.trimEnd().split('\n').pop() as string;

    expect(last).toMatch(/intent could not run/);
    expect(last).toMatch(/that is not why/);
  });

  it('maps this branch to exit 0 under --advisory, without claiming a finding it does not have', () => {
    // This is the mismatch branch: an enforced gate exited non-zero but
    // nothing reconciled as a blocking finding, so "Findings were advisory
    // and did not block" (the wording the blocking > 0 branch uses) would be
    // false here -- there is no finding to call advisory. Mutation proof:
    // reusing that same "Findings were advisory and did not block" string
    // for this branch (collapsing the two wordings back into one) turns the
    // second assertion below red, because the mismatch branch's own
    // "no finding here is marked blocking" sentence would then sit right
    // next to a claim that a finding was advisory.
    const raw = depGuardRaw();
    delete raw.run.failOn;
    const normalized = normalizeDepGuard(raw, '0.2.0');
    const text = renderText(
      result(
        [
          outcome({
            exitCode: 1,
            findings: normalized.findings,
            run: normalized.run,
            diagnostics: normalized.diagnostics,
          }),
        ],
        1
      ),
      { advisory: true }
    );
    const last = text.trimEnd().split('\n').pop() as string;

    expect(last).toMatch(/^verdict: exit 0/);
    expect(last).toMatch(/no finding here is marked blocking/);
    expect(last).not.toMatch(/Findings were advisory and did not block/);
    expect(last).toMatch(/This run was advisory, so exit 1 became exit 0/);
  });
});

describe('a gate the stage filter deferred', () => {
  // Verbose, because the run below is otherwise fully clean and would print
  // the one-line summary. The summary line's own deferred clause is covered
  // in the fully-clean block above.
  const text = renderText(
    result([outcome({ exitCode: 0 })], 0, [
      { role: 'intent', product: 'intent-guard', stage: 'ci' },
    ]),
    { verbose: true }
  );

  it('says the gate was deferred and names the stage it is waiting for', () => {
    // A gate that is switched on and did not run has to be on screen, or a
    // commit-stage run reads exactly like a run that checked everything.
    expect(text).toMatch(/deferred/);
    expect(text).toMatch(/intent/);
    expect(text).toMatch(/stage ci/);
  });

  it('does not dress it up as a gate that could not run', () => {
    // Could-not-run is exit 2 and a failure. Deferred is neither.
    expect(text).not.toMatch(/DID NOT RUN/);
  });

  it('counts only the gates that actually ran in the header', () => {
    expect(text).toMatch(/^conductor run: 1 gate\(s\)/m);
  });
});

describe('a run restricted with --gate', () => {
  const excluded: RunResult['excluded'] = [
    { role: 'secrets', product: 'vault-guard' },
    { role: 'intent', product: 'intent-guard' },
  ];

  it('names the excluded gates in the full report', () => {
    // The same reason a deferred gate gets a line: a run that checked one
    // role otherwise reads exactly like a run that checked the policy.
    const text = renderText(result([outcome({ exitCode: 0 })], 0, [], [], excluded), {
      verbose: true,
    });

    expect(text).toMatch(/excluded/);
    expect(text).toMatch(/secrets/);
    expect(text).toMatch(/intent/);
    expect(text).toMatch(/--gate/);
  });

  it('names them on the one-line summary of a clean run too', () => {
    const text = renderText(result([outcome({ exitCode: 0 })], 0, [], [], excluded));

    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toMatch(/--gate/);
    expect(text).toMatch(/secrets \(vault-guard\)/);
    expect(text).toMatch(/intent \(intent-guard\)/);
  });

  it('reports exclusion as a zero count on the summary, and the full report stays silent', () => {
    expect(renderText(result([outcome({ exitCode: 0 })], 0))).toMatch(/0 gate\(s\) left out by --gate/);
    expect(
      renderText(result([outcome({ exitCode: 0 })], 0), { verbose: true })
    ).not.toMatch(/excluded|--gate/);
  });
});

describe('a gate skipped because the head tree is unchanged (issue #69)', () => {
  const treeUnchanged: RunResult['treeUnchanged'] = [
    { role: 'dependencies', product: 'dep-guard' },
    { role: 'intent', product: 'intent-guard' },
  ];

  it('names the tree-unchanged gates and the reason, in the full report', () => {
    // Same reasoning as deferred and excluded: a gate that is enabled and did
    // not run has to be on screen, and the reason here is neither "later
    // stage" nor "--gate left it out", so it needs its own line.
    const text = renderText(
      result([outcome({ role: 'secrets-history', product: 'gitleaks', exitCode: 0 })], 0, [], [], [], treeUnchanged),
      { verbose: true }
    );

    expect(text).toMatch(/tree-unchanged/);
    expect(text).toMatch(/dependencies/);
    expect(text).toMatch(/intent/);
    expect(text).toMatch(/identical to the base tree/);
  });

  it('does not dress it up as a gate that could not run', () => {
    const text = renderText(
      result([outcome({ role: 'secrets-history', product: 'gitleaks', exitCode: 0 })], 0, [], [], [], treeUnchanged),
      { verbose: true }
    );

    expect(text).not.toMatch(/DID NOT RUN/);
  });

  it('names them on the one-line summary of a clean run too', () => {
    const text = renderText(
      result([outcome({ role: 'secrets-history', product: 'gitleaks', exitCode: 0 })], 0, [], [], [], treeUnchanged)
    );

    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toMatch(/dependencies \(dep-guard\)/);
    expect(text).toMatch(/intent \(intent-guard\)/);
  });

  it('says nothing about it when nothing was skipped this way', () => {
    const text = renderText(result([outcome({ exitCode: 0 })], 0), { verbose: true });
    expect(text).not.toMatch(/tree-unchanged/);
  });

  it('gives its own verdict when every enabled gate was tree-unchanged, rather than "none is enabled"', () => {
    // A policy enabling only tree-reading gates, all skipped by the
    // exception: result.gates is empty, but this is not the same state as
    // nobody having enabled anything, and telling somebody to set
    // enabled: true would be the wrong advice.
    const text = renderText(result([], 0, [], [], [], treeUnchanged), { verbose: true });

    expect(text).toMatch(/verdict: exit 0/);
    expect(text).not.toMatch(/none is enabled/);
    expect(text).toMatch(/identical to the base tree/);
  });

  it('names both dispositions when one gate is deferred and the rest are tree-unchanged', () => {
    // secrets-history deferred to a later stage, every other enabled gate
    // tree-unchanged: no gate ran, but "every enabled gate is deferred"
    // would be false, since the rest were not deferred, they were
    // tree-unchanged. The verdict must not pick one disposition and drop
    // the other silently.
    const text = renderText(
      result(
        [],
        0,
        [{ role: 'secrets-history', product: 'gitleaks', stage: 'ci' }],
        [],
        [],
        treeUnchanged
      ),
      { verbose: true }
    );

    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/exit 0/);
    expect(last).toMatch(/deferred/);
    expect(last).toMatch(/identical to the base tree/);
    expect(last).not.toMatch(/every enabled gate is deferred/);
  });
});

describe('a run where every enabled gate was deferred', () => {
  const text = renderText(
    result([], 0, [
      { role: 'intent', product: 'intent-guard', stage: 'ci' },
    ])
  );

  it('says so rather than claiming nothing is enabled', () => {
    // The two states look identical in a report and are not the same
    // problem: one is a policy file with everything switched off, the other
    // is a stage that had nothing to do.
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/exit 0/);
    expect(last).toMatch(/deferred/);
    expect(last).not.toMatch(/none is enabled/);
  });
});

describe('a run with no enabled gates', () => {
  const text = renderText(result([], 0));

  it('says no gate ran rather than reporting a clean pass', () => {
    // Exit 0 with an empty report is indistinguishable from a clean run at a
    // glance, and a policy file with every gate switched off is exactly the
    // state somebody needs told about.
    const last = text.trimEnd().split('\n').pop() as string;
    expect(last).toMatch(/no gate ran/);
    expect(last).not.toMatch(/none blocked/);
  });

  it('still exits 0, because nothing was asked for and nothing failed', () => {
    expect(result([], 0).exitCode).toBe(0);
  });

  it('says where to turn one on', () => {
    expect(text).toMatch(/\.guardrails\.yaml/);
  });
});

// The family suppression rule, on the umbrella's one-line summary: a gate that
// can be turned off, or one the command line dropped, or a baselined finding
// count, is the user's decision, and a clean line that says nothing about it
// lets a repository read as fully gated when a gate's result did not move the
// exit code. Each of these prints even at zero.
describe('the clean summary makes suppression visible', () => {
  const runWith = (gates: Parameters<typeof result>[0], excluded: RunResult['excluded'] = []) =>
    renderText(result(gates, 0, [], [], excluded));

  const cleanRun = { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} };

  it('prints the not-enforced count even when it is zero', () => {
    expect(runWith([outcome({ exitCode: 0 })])).toMatch(/0 gate\(s\) not enforced/);
  });

  it('counts and names the gates that are not enforced', () => {
    const text = runWith([
      outcome({ exitCode: 0 }),
      outcome({ role: 'intent', product: 'intent-guard', exitCode: 0, enforce: false }),
    ]);
    expect(text).toMatch(/1 gate\(s\) not enforced/);
    expect(text).toMatch(/intent \(intent-guard\)/);
  });

  it('prints the excluded count even when it is zero', () => {
    expect(runWith([outcome({ exitCode: 0 })])).toMatch(/0 gate\(s\) left out by --gate/);
  });

  it('counts and names the gates the command line left out', () => {
    const text = runWith([outcome({ exitCode: 0 })], [{ role: 'secrets', product: 'vault-guard' }]);
    expect(text).toMatch(/1 gate\(s\) left out by --gate/);
    expect(text).toMatch(/secrets \(vault-guard\)/);
  });

  it('sums the suppressed and ignored counts across gates, even at zero', () => {
    expect(runWith([outcome({ exitCode: 0 })])).toMatch(/0 suppressed, 0 ignored across all gates/);
  });

  it('adds the suppressed and ignored counts the gates reported', () => {
    const text = runWith([
      outcome({ exitCode: 0, run: { ...cleanRun, suppressed: 3, ignored: 1 } }),
      outcome({
        role: 'secrets',
        product: 'vault-guard',
        exitCode: 0,
        run: { ...cleanRun, suppressed: 5, ignored: 2 },
      }),
    ]);
    expect(text).toMatch(/8 suppressed, 3 ignored across all gates/);
  });

  it('drops the ignored total when a gate that ran reported no ignore count', () => {
    // vault-guard drops ignored files before its own output, so "0 ignored"
    // across all gates would state a fact no gate stated. Suppressed still
    // shows, because that is always a number the gate reported.
    const text = runWith([
      outcome({ exitCode: 0, run: { ...cleanRun, suppressed: 2 } }),
      outcome({
        role: 'secrets',
        product: 'vault-guard',
        exitCode: 0,
        run: { ...cleanRun, suppressed: 4, details: { ignoredReported: false } },
      }),
    ]);
    expect(text).toMatch(/6 suppressed across all gates/);
    expect(text).not.toMatch(/ignored/);
    // Still one line.
    expect(text.trimEnd().split('\n')).toHaveLength(1);
  });
});

/**
 * Pull-request mode in the text report.
 *
 * The clean one-line summary is the half that matters most, and it is easy to
 * get wrong by leaving it to the full report: a pull request that proposes to
 * switch a gate off and carries nothing else produces a CLEAN run, so the
 * one line a hook and a pull request comment print is the only place the
 * attempt is ever seen.
 */
describe('pull-request mode in the text report', () => {
  const cleanIntent = {
    failOn: null,
    suppressed: 0,
    ignored: 0,
    diagnostics: [],
    details: {},
  };

  function pullRequest(overrides: Partial<RunResult>): RunResult {
    return {
      ...result([outcome({ exitCode: 0, run: { ...cleanIntent, failOn: 'medium' } })], 0),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
      proposals: [],
      ...overrides,
    };
  }

  it('counts the proposals on the one line a clean run prints, even at zero', () => {
    const text = renderText(pullRequest({}));

    expect(text).toMatch(/Rules from origin\/main\./);
    expect(text).toMatch(/0 control change\(s\) proposed in this pull request\./);
    expect(text.trimEnd().split('\n')).toHaveLength(1);
  });

  it('says nothing about any of it outside pull-request mode', () => {
    const text = renderText(
      result([outcome({ exitCode: 0, run: { ...cleanIntent, failOn: 'medium' } })], 0)
    );

    expect(text).not.toMatch(/control change/);
    expect(text).not.toMatch(/Rules from/);
  });

  it('counts a policy change and a gate change together on the summary line', () => {
    const text = renderText(
      pullRequest({
        proposals: [
          { product: 'conductor', role: null, line: 'policy changed in this pull request' },
          {
            product: 'intent-guard',
            role: 'intent',
            line: 'contract changed in this pull request',
          },
        ],
        trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      })
    );

    expect(text).toMatch(/2 control change\(s\) proposed in this pull request\./);
  });

  it('prints one line per proposal in the full report, the policy line first', () => {
    const text = renderText(
      pullRequest({
        proposals: [
          { product: 'conductor', role: null, line: 'policy changed in this pull request' },
          {
            product: 'intent-guard',
            role: 'intent',
            line: 'contract changed in this pull request',
          },
        ],
        trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      }),
      { verbose: true }
    );

    const lines = text.split('\n').filter((line) => line.trim().startsWith('proposed'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/conductor\s+policy changed in this pull request/);
    expect(lines[1]).toMatch(/intent-guard\s+contract changed in this pull request/);
    expect(text).toMatch(/pull-request mode: rules from origin\/main/);
  });

  it('names a gate that was NOT put into pull-request mode, on the clean line too', () => {
    // That gate was not handed the base ref. A clean run must not hide it.
    const text = renderText(
      pullRequest({
        gates: [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.8.1',
            exitCode: 0,
            run: { ...cleanIntent, failOn: 'medium' },
            trustBase: {
              ref: 'origin/main',
              withheld: 'the intent gate is running against a contract imported for this run.',
              refused: null,
              proposals: [],
            },
          }),
        ],
      })
    );

    expect(text).toMatch(/1 gate\(s\) NOT in pull-request mode: intent \(intent-guard\)\./);
  });

  it('says why in the full report, in the gate own words', () => {
    const text = renderText(
      pullRequest({
        gates: [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.8.1',
            exitCode: 0,
            run: { ...cleanIntent, failOn: 'medium' },
            trustBase: {
              ref: 'origin/main',
              withheld: 'the intent gate is running against a contract imported for this run.',
              refused: null,
              proposals: [],
            },
          }),
        ],
      }),
      { verbose: true }
    );

    expect(text).toMatch(
      /NOT in pull-request mode\s+intent\s+intent-guard\s+the intent gate is running against a contract imported/
    );
  });
});

/**
 * A refused trust base renders as a refusal, whatever the inventory holds.
 *
 * The gap this closes was reachable on the DEFAULT actions/checkout, which
 * fetches depth 1 and so carries no base ref. With an inventory that names no
 * gate -- every gate `enabled: false` in the head's file, or a head file that
 * will not parse at all, which leaves the inventory empty -- the verdict
 * short-circuited on `gates.length === 0` and printed "verdict: exit 0, no
 * gate ran because none is enabled", with the refusal sentence nowhere on
 * screen. The process still exited 2, so the build failed with a report
 * telling the reader to go and switch a gate on.
 *
 * A refusal is therefore its own outcome and renders FIRST, before any
 * question about how many gates there are.
 */
describe('a refused trust base in the text report', () => {
  const REFUSAL =
    'cannot read the policy from base ref "origin/main": it does not resolve to a commit in ' +
    'this repository. Nothing was checked. In CI, fetch the base branch (actions/checkout ' +
    'with fetch-depth: 0) before running the gates.';

  function refused(gates: GateOutcome[] = []): RunResult {
    return {
      ...result(gates, 2),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: REFUSAL },
      proposals: [],
    };
  }

  it('says exit 2 and the reason when the inventory names no gate at all', () => {
    const text = renderText(refused());

    expect(text).toMatch(/verdict: exit 2/);
    expect(text).toMatch(/does not resolve to a commit/);
    expect(text).not.toMatch(/verdict: exit 0/);
    expect(text).not.toMatch(/Set enabled: true/);
  });

  it('carries the fetch-depth remedy, which is the fix in nine cases out of ten', () => {
    expect(renderText(refused())).toMatch(/fetch-depth: 0/);
  });

  it('leads with the refusal rather than burying it under the gate sections', () => {
    const lines = renderText(
      refused([outcome({ role: 'secrets', product: 'vault-guard', exitCode: null })])
    ).split('\n');

    // No version given, so the verdict-token line is the first line. The
    // head block follows it (the fixed trust-base line, one line per gate),
    // and the refusal is the first line after that block.
    expect(lines[0]).toBe('verdict-token: could-not-run');
    expect(lines[1]).toBe('trust-base: refused, no rules were read and no gate ran');
    expect(lines[2]).toMatch(/^gate secrets \(vault-guard /);
    expect(lines[3]).toMatch(/refused the trust base/);
    expect(lines[3]).toMatch(/origin\/main/);
  });

  it('still names the gates the inventory did hold', () => {
    const text = renderText(
      refused([
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          exitCode: null,
          couldNotRun: { reason: 'preparation-failed', detail: REFUSAL },
        }),
      ])
    );

    // One line in the head block, and no section: the refusal is printed
    // once, under that block.
    expect(text).toMatch(/^gate secrets \(vault-guard 0\.2\.0\): did not run \(preparation-failed\)$/m);
    expect(text).not.toMatch(/DID NOT RUN/);
  });

  it('never prints the clean one-line summary for a refusal', () => {
    // The summary path is reached on exitCode 0 with every gate clean, and an
    // empty-inventory refusal has no gate to be unclean. Belt and braces.
    const text = renderText({ ...refused(), exitCode: 0 });

    expect(text).not.toMatch(/conductor: clean, nothing blocked/);
    expect(text).toMatch(/refused the trust base/);
  });

  describe('compact mode', () => {
    // The pull-request-comment step runs --verbose so a real finding gets the
    // full report; an adopter with no policy on the base ref at all gets a
    // full sticky comment every push whose entire content is "refused,
    // nothing checked". Compact mode is the short form of exactly that case:
    // the version, the verdict sentence, and every refusal detail line the
    // full report would have printed for this case (the reason and, when
    // the base ref carries no policy file at all, the remedy it names).
    // There is no pointer at a step log: the reason is ON the comment
    // instead of behind a link to a log a fork's read-only token cannot
    // even show the commenter.
    it('prints the version, the verdict, and the full refusal reason', () => {
      const text = renderText(refused(), { compact: true, version: '9.9.9' });
      const lines = text.trimEnd().split('\n');

      expect(lines).toEqual([
        'conductor 9.9.9',
        'verdict-token: could-not-run',
        'trust-base: refused, no rules were read and no gate ran',
        'verdict: exit 2, the trust base "origin/main" could not be used, so no gate ran and ' +
          'nothing here is a result of any kind.',
        'conductor: refused the trust base "origin/main". Nothing was checked.',
        `  ${REFUSAL}`,
      ]);
      expect(text).not.toMatch(/step log/i);
    });

    it('omits the version line when none is given, but keeps the verdict and the reason', () => {
      const text = renderText(refused(), { compact: true });
      const lines = text.trimEnd().split('\n');

      expect(lines).toHaveLength(5);
      expect(lines[0]).toBe('verdict-token: could-not-run');
      expect(lines[1]).toBe('trust-base: refused, no rules were read and no gate ran');
      expect(lines[2]).toMatch(/^verdict: exit 2/);
      expect(lines[3]).toMatch(/refused the trust base/);
      expect(lines[4]).toMatch(/does not resolve to a commit/);
      expect(text).not.toMatch(/step log/i);
    });

    it('wins over --verbose: a refusal never grows back to the full report under compact', () => {
      const text = renderText(refused(), { compact: true, verbose: true });
      expect(text.trimEnd().split('\n')).toHaveLength(5);
    });

    it('does nothing to a run that was not refused, even when requested', () => {
      const clean = result([outcome({ exitCode: 0 })], 0);
      const verboseText = renderText(clean, { compact: true, verbose: true });
      expect(verboseText).toMatch(/^conductor run: /m);

      const summaryText = renderText(clean, { compact: true });
      expect(summaryText.trimEnd().split('\n')).toHaveLength(1);
    });
  });
});

/**
 * The skipped node_modules candidate, in the full report.
 *
 * An adopter who installs the gates as devDependencies and nothing else sees
 * their gate resolve from somewhere they did not expect, or not resolve at
 * all. Without this line the only explanation is in a document. It goes in the
 * pull-request block because that is the only mode it can happen in.
 */
describe('the node_modules candidate a pull-request run skipped', () => {
  function skippedRun(gates: GateOutcome[]): RunResult {
    return {
      ...result(gates, 0),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
    };
  }

  const skippedGate = outcome({
    exitCode: 0,
    nodeModulesSkipped: 'node_modules/.bin/dep-guard',
  } as Partial<GateOutcome>);

  it('names the gate and the path it declined to take', () => {
    const text = renderText(skippedRun([skippedGate]), { verbose: true });

    expect(text).toMatch(/node_modules\/\.bin not consulted/);
    expect(text).toMatch(/dependencies \(dep-guard\) at node_modules\/\.bin\/dep-guard/);
  });

  it('is one line for the whole run, however many gates were skipped', () => {
    const text = renderText(
      skippedRun([
        skippedGate,
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          exitCode: 0,
          nodeModulesSkipped: 'node_modules/.bin/vault-guard',
        } as Partial<GateOutcome>),
      ]),
      { verbose: true }
    );

    const lines = text.split('\n').filter((line) => line.includes('node_modules/.bin not consulted'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/dependencies \(dep-guard\)/);
    expect(lines[0]).toMatch(/secrets \(vault-guard\)/);
  });

  it('says nothing when no candidate was there to skip', () => {
    const text = renderText(skippedRun([outcome({ exitCode: 0 })]), { verbose: true });

    expect(text).not.toMatch(/node_modules/);
  });
});

describe('the per-gate job log lines', () => {
  it('keeps each line one line when a gate reports a version with a line break in it (audit 2026-12-08, M1)', () => {
    const broken = ['1.0.0', '::error::forged'].join(String.fromCharCode(0x0a));
    const lines = gateLogLines(result([outcome({ productVersion: broken, exitCode: 0 })], 0));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('conductor: gate dependencies (dep-guard 1.0.0 ::error::forged): ok, exit 0');
  });

  it('says gate, version, outcome and exit code for each kind of outcome', () => {
    const lines = gateLogLines(
      result(
        [
          outcome({ role: 'dependencies', exitCode: 0 }),
          outcome({
            role: 'secrets',
            product: 'vault-guard',
            productVersion: '1.9.0',
            exitCode: 1,
            findings: vaultGuard.findings,
          }),
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: null,
            exitCode: null,
            binary: null,
            couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          }),
        ],
        2
      )
    );

    expect(lines[0]).toBe('conductor: gate dependencies (dep-guard 0.2.0): ok, exit 0');
    expect(lines[1]).toMatch(
      /^conductor: gate secrets \(vault-guard 1\.9\.0\): findings \(\d+, \d+ blocking\), exit 1$/
    );
    expect(lines[2]).toBe(
      'conductor: gate intent (intent-guard version unknown): missing (binary-missing), no exit code'
    );
  });

  it('carries the gate own stated reason on a could-not-run gate, and the not-enforced mark', () => {
    const lines = gateLogLines(
      result(
        [
          outcome({
            exitCode: 2,
            enforce: false,
            couldNotRun: {
              reason: 'gate-error',
              detail: 'the gate exited 2, which it uses for "could not run".',
              gateSaid: 'corpus unreadable',
            },
          }),
        ],
        0
      )
    );

    expect(lines).toEqual([
      'conductor: gate dependencies (dep-guard 0.2.0): could-not-run (gate-error), exit 2, not enforced, gate said: "corpus unreadable"',
    ]);
  });

  it('names a gate that was never spawned, with the reason', () => {
    const lines = gateLogLines(
      result(
        [],
        0,
        [{ role: 'intent', product: 'intent-guard', stage: 'ci' }],
        [{ role: 'secrets', product: 'vault-guard', reason: 'no-contract', detail: 'd' }],
        [{ role: 'dependencies', product: 'dep-guard' }],
        [{ role: 'vulnerabilities', product: 'osv-scanner' }]
      )
    );

    expect(lines).toEqual([
      'conductor: gate intent (intent-guard): skipped (deferred to stage ci), no exit code',
      'conductor: gate secrets (vault-guard): skipped (no contract), no exit code',
      'conductor: gate dependencies (dep-guard): skipped (--gate did not name it), no exit code',
      'conductor: gate vulnerabilities (osv-scanner): skipped (head tree equals the base tree), no exit code',
    ]);
  });

  it('words an intent gate that ran on no contract as the pull-request path words its skip', () => {
    const skipped = 'conductor: gate intent (intent-guard): skipped (no contract), no exit code';
    const [ran] = gateLogLines(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.10.4',
            exitCode: 0,
            run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: { skipReason: 'no contract' } },
          }),
        ],
        0
      )
    );
    const [prepared] = gateLogLines(
      result([], 0, [], [{ role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: 'd' }])
    );

    expect(prepared).toBe(skipped);
    // It did run, so unlike the skip it has a version and an exit code to give.
    expect(ran).toBe('conductor: gate intent (intent-guard 1.10.4): skipped (no contract), exit 0');
  });

  it('shows the gate own reason in the full text report section as well', () => {
    const text = renderText(
      result(
        [
          outcome({
            exitCode: 2,
            couldNotRun: {
              reason: 'gate-error',
              detail: 'the gate exited 2, which it uses for "could not run".',
              gateSaid: 'corpus unreadable',
            },
          }),
        ],
        2
      )
    );

    expect(text).toContain('    gate said: "corpus unreadable"');
  });

  it('cleans each dumped stderr line: control characters become spaces and markers are broken, content kept', () => {
    const text = renderText(
      result(
        [
          outcome({
            exitCode: 2,
            couldNotRun: { reason: 'gate-error', detail: 'd' },
            stderr: 'plain line\nbell\u0007and\u001b[2Jclear ::warning::x ##[error]y\n',
          }),
        ],
        2
      )
    );

    expect(text).toContain('    | plain line');
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(text).not.toContain('::');
    expect(text).not.toContain('##[');
    expect(text).toContain('warning');
    expect(text).toContain('error');
  });
});

describe('the proposal count when a gate in pull-request mode could not run', () => {
  const inMode = { ref: 'origin/main', withheld: null, refused: null, proposals: [] };
  const base = { ref: 'origin/main', policyChanged: false, refusal: null };

  it('names the gate instead of stating a bare zero', () => {
    const run = {
      ...result(
        [
          outcome({ exitCode: 0, trustBase: inMode }),
          outcome({
            role: 'secrets',
            product: 'vault-guard',
            exitCode: 2,
            trustBase: inMode,
            couldNotRun: { reason: 'gate-error', detail: 'd' },
          }),
        ],
        2
      ),
      trustBase: base,
    };

    const text = renderText(run);

    expect(text).not.toContain('0 control change(s) proposed in this pull request');
    expect(text).toContain(
      '0 control change(s) proposed by the gates that ran; secrets (vault-guard) could not run, so the proposals of that gate are not known'
    );
  });

  it('still prints the plain count when every gate ran', () => {
    const run = { ...result([outcome({ exitCode: 0, trustBase: inMode })], 0), trustBase: base };

    expect(renderText(run, { verbose: true })).toContain('0 control change(s) proposed in this pull request.');
  });
});

describe('the exit 0 verdict does not claim more than was checked (dogfood F10)', () => {
  const cleanDeps = (): GateOutcome => outcome({ exitCode: 0, findings: [] });
  const lastLine = (text: string): string => text.trimEnd().split('\n').pop() as string;

  it('still says every enabled gate ran when each one did and none blocked', () => {
    const text = renderText(result([cleanDeps()], 0), { verbose: true });
    expect(lastLine(text)).toBe('verdict: exit 0, every enabled gate ran and none blocked.');
  });

  it('does not say every enabled gate ran when one was skipped for want of a contract', () => {
    const text = renderText(
      result(
        [cleanDeps()],
        0,
        [],
        [{ role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: 'No contract.' }]
      ),
      { verbose: true }
    );
    const last = lastLine(text);
    expect(last).not.toMatch(/every enabled gate ran/);
    expect(last).toMatch(/^verdict: exit 0, no gate blocked, but not every enabled gate checked something/);
    expect(last).toMatch(/intent had no contract to check against/);
  });

  it('does not say every enabled gate ran when a gate had nothing to scan', () => {
    const scanless = outcome({
      role: 'vulnerabilities',
      product: 'osv-scanner',
      exitCode: 0,
      findings: [],
      diagnostics: [{ code: 'conductor/nothing-to-scan', message: 'osv-scanner read no lockfile.' }],
    });
    const last = lastLine(renderText(result([cleanDeps(), scanless], 0), { verbose: true }));
    expect(last).not.toMatch(/every enabled gate ran/);
    expect(last).toMatch(/vulnerabilities had nothing to scan/);
  });

  it('does not say every enabled gate ran when a gate was deferred or left out', () => {
    const last = lastLine(
      renderText(
        result(
          [cleanDeps()],
          0,
          [{ role: 'secrets-history', product: 'gitleaks', stage: 'ci' }],
          [],
          [{ role: 'vulnerabilities', product: 'osv-scanner' }]
        ),
        { verbose: true }
      )
    );
    expect(last).not.toMatch(/every enabled gate ran/);
    expect(last).toMatch(/secrets-history deferred to stage ci/);
    expect(last).toMatch(/vulnerabilities left out by --gate/);
  });

  it('does not say every enabled gate ran when the intent gate ran with no contract to check', () => {
    const intent = outcome({
      role: 'intent',
      product: 'intent-guard',
      exitCode: 0,
      findings: [],
      run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: { contractFound: false } },
    });
    const last = lastLine(renderText(result([cleanDeps(), intent], 0), { verbose: true }));
    expect(last).not.toMatch(/every enabled gate ran/);
    expect(last).toMatch(/intent ran but found no contract to check against/);
    const withContract = outcome({
      role: 'intent',
      product: 'intent-guard',
      exitCode: 0,
      findings: [],
      run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: { contractFound: true } },
    });
    expect(lastLine(renderText(result([cleanDeps(), withContract], 0), { verbose: true }))).toMatch(
      /every enabled gate ran and none blocked/
    );
  });

  it('counts the gates that blocked, not the gates that were enforced', () => {
    const blocker = outcome({ exitCode: 1, findings: depGuard.findings, run: depGuard.run });
    const other = outcome({ role: 'secrets', product: 'vault-guard', exitCode: 0, findings: [] });
    const last = lastLine(renderText(result([blocker, other], 1)));
    expect(last).toBe('verdict: exit 1, 2 blocking finding(s) in 1 of 2 enforced gate(s).');
  });

  it('lists the gates switched off with enabled: false, in the full report and the one-line summary', () => {
    const run: RunResult = {
      ...result([cleanDeps()], 0),
      disabled: [{ role: 'secrets-history', product: 'gitleaks' }],
    };
    const full = renderText(run, { verbose: true });
    expect(full).toMatch(/^ {2}disabled {2}secrets-history {2}gitleaks {2}enabled: false in \.guardrails\.yaml/m);
    const summary = renderText(run);
    expect(summary).toMatch(/Disabled \(enabled: false in \.guardrails\.yaml\): secrets-history \(gitleaks\)\./);
    expect(renderText(result([cleanDeps()], 0))).not.toMatch(/Disabled/);
  });
});

describe('proposalLogLines', () => {
  function prResult(proposals: RunResult['proposals']): RunResult {
    return {
      ...result([], 0),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
      proposals,
    };
  }

  it('writes the proposal count and one line per proposal for the job log', () => {
    expect(
      proposalLogLines(
        prResult([
          {
            product: 'dep-guard',
            role: 'dependencies',
            line: 'config changed in this pull request (proposed: minAgeDays raised to 7)',
          },
        ])
      )
    ).toEqual([
      'conductor: 1 control change(s) proposed in this pull request.',
      'conductor: proposed dep-guard config changed in this pull request (proposed: minAgeDays raised to 7)',
    ]);
    expect(proposalLogLines(prResult([]))).toEqual([
      'conductor: 0 control change(s) proposed in this pull request.',
    ]);
    expect(proposalLogLines({ ...prResult([]), trustBase: null })).toEqual([]);
    expect(
      proposalLogLines({
        ...prResult([]),
        trustBase: { ref: 'origin/main', policyChanged: false, refusal: 'cannot read' },
      })
    ).toEqual([]);
    expect(
      proposalLogLines({
        ...prResult([]),
        trustBase: { ref: '', policyChanged: false, refusal: null, notGiven: true },
      })
    ).toEqual([]);
  });

  it('breaks a workflow command inside a proposal before it reaches the log', () => {
    const [, line] = proposalLogLines(
      prResult([{ product: 'dep-guard', role: 'dependencies', line: 'x ::error::y' }])
    );
    expect(line).not.toContain('::error::');
  });

  it('cleans control characters out of a proposal so it stays one log line', () => {
    const lines = proposalLogLines(
      prResult([{ product: 'dep-guard', role: 'dependencies', line: 'a\nb\r\x1b[31m ::error::c' }])
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(lines[1]).not.toContain('::error::');
  });
});

describe('the preview under the proposed rules', () => {
  function prResult(proposals: RunResult['proposals']): RunResult {
    return {
      ...result([], 0),
      trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      proposals,
    };
  }

  function previewOf(gate: GateOutcome): RunPreview {
    return { gates: [gate], findings: gate.findings, skipped: [], deferred: [], overBudget: [], threw: null };
  }

  const ONE_CLEAN_PREVIEW_GATE = previewOf(outcome({ exitCode: 0, findings: [] }));
  const ONE_COULD_NOT_RUN_PREVIEW_GATE = previewOf(
    outcome({
      exitCode: null,
      couldNotRun: { reason: 'gate-program-refused', detail: 'the base command is inside the working tree' },
    })
  );
  // The hostile text goes into the reason itself, the one gate-derived word
  // a preview log line carries, so the line is only safe if it is cleaned.
  function previewWithDetail(detail: string): RunPreview {
    return previewOf(
      outcome({
        exitCode: null,
        couldNotRun: { reason: detail as never, detail, gateSaid: detail },
      })
    );
  }

  it('prints the preview after the verdict and leaves lines 1 to 4 and the token alone', () => {
    const without = renderText(prResult([]), { verbose: true });
    const withPreview = renderText({ ...prResult([]), preview: ONE_CLEAN_PREVIEW_GATE }, { verbose: true });
    expect(withPreview.startsWith(without)).toBe(true);
    expect(withPreview.split('\n').slice(0, 4)).toEqual(without.split('\n').slice(0, 4));
    expect(withPreview.slice(without.length).split('\n').slice(0, 3)).toEqual([
      '',
      PREVIEW_HEADER,
      'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
    ]);
    expect(verdictToken({ ...prResult([]), preview: ONE_CLEAN_PREVIEW_GATE }, false)).toBe(
      verdictToken(prResult([]), false)
    );
  });

  it('prints the deferred, over-budget, threw and advisory lines in their fixed shapes', () => {
    const text = renderText({
      ...prResult([]),
      preview: { ...ONE_COULD_NOT_RUN_PREVIEW_GATE, deferred: ['intent'], overBudget: ['secrets-history'], threw: 'boom' },
    });
    expect(text).toContain('\npreview: 1 gate(s), 0 finding(s), 1 could-not-run\n');
    expect(text).toContain('\npreview: intent (intent-guard) deferred, the preview does not prepare the intent gate\n');
    expect(text).toContain('\npreview skipped: over budget (secrets-history (gitleaks))\n');
    expect(text).toContain('\npreview: could not be completed (boom)\n');
    expect(text).toContain('\n  a could-not-run in the preview is advisory: it does not change the exit code.\n');
  });

  it('a preview log line carrying ::error:: is neutralised', () => {
    const lines = previewLogLines({ ...prResult([]), preview: previewWithDetail('x ::error::y\u001b[31m') });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^conductor: preview dependencies \(dep-guard\) /);
    expect(lines[0]).not.toContain('::');
    expect(lines[0]).not.toContain('\u001b');
    expect(previewLogLines(prResult([]))).toEqual([]);
  });

  it('cleans every preview line of the report, the gate sections included', () => {
    const text = renderText({ ...prResult([]), preview: previewWithDetail('x ::error::y\u001b[31m') }, { verbose: true });
    const shown = text.slice(text.indexOf(PREVIEW_HEADER));
    expect(shown).toContain('x : :error: :y');
    expect(shown).not.toContain('::');
    expect(shown).not.toContain('\u001b');
  });

  it('writes the over-budget and deferred log lines, and nothing when there is no preview', () => {
    const lines = previewLogLines({
      ...prResult([]),
      preview: { ...ONE_CLEAN_PREVIEW_GATE, deferred: ['intent'], overBudget: ['vulnerabilities'] },
    });
    expect(lines).toEqual([
      'conductor: preview dependencies (dep-guard) ok',
      'conductor: preview vulnerabilities (osv-scanner) over budget',
      'conductor: preview intent (intent-guard) deferred',
    ]);
  });

  it('keeps the one-line clean report a byte-for-byte prefix of the report with a preview', () => {
    const without = renderText(prResult([]));
    const withPreview = renderText({ ...prResult([]), preview: ONE_CLEAN_PREVIEW_GATE });
    expect(withPreview.startsWith(without)).toBe(true);
    expect(withPreview.slice(without.length)).toContain(PREVIEW_HEADER);
  });

  it('prints one fixed-shape line per preview role that would not run', () => {
    const text = renderText({
      ...prResult([]),
      preview: {
        gates: [],
        findings: [],
        skipped: [
          { role: 'secrets', product: 'vault-guard', reason: 'disabled' },
          { role: 'secrets-history', product: 'gitleaks', reason: 'stage' },
          { role: 'vulnerabilities', product: 'osv-scanner', reason: 'excluded' },
        ],
        deferred: ['intent'],
        overBudget: [],
        threw: null,
      },
    });
    expect(text).toContain(
      [
        '',
        'preview: 0 gate(s), 0 finding(s), 0 could-not-run',
        'preview: secrets (vault-guard) would not run: disabled',
        'preview: secrets-history (gitleaks) would not run: stage',
        'preview: vulnerabilities (osv-scanner) would not run: excluded',
        'preview: intent (intent-guard) deferred, the preview does not prepare the intent gate',
        '',
      ].join('\n')
    );
  });

  describe('the withheld trust base, per preview gate (issue 135)', () => {
    const TRUST_BASE_LINE = '  trust base: withheld in the preview, so the control files of the head apply';
    const decided = (more: Partial<NonNullable<GateOutcome['trustBase']>> = {}): Partial<GateOutcome> => ({
      trustBase: { ref: 'origin/main', withheld: null, refused: null, proposals: [], ...more },
    });
    const clean = (role: GateOutcome['role'], product: GateOutcome['product'], more: Partial<GateOutcome>): GateOutcome =>
      outcome({ role, product, exitCode: 0, findings: [], ...more });
    const couldNotRun = (reason: string): Partial<GateOutcome> => ({
      exitCode: null,
      couldNotRun: { reason: reason as never, detail: 'it did not run' },
    });
    const preview = (gates: GateOutcome[]): RunPreview => ({ ...ONE_CLEAN_PREVIEW_GATE, gates, findings: [] });
    /** The preview block's lines, and the index of each trust base line in it. */
    const block = (gates: GateOutcome[], verbose: boolean): { lines: string[]; at: number[] } => {
      const text = renderText({ ...prResult([]), preview: preview(gates) }, { verbose });
      const lines = text.slice(text.indexOf(PREVIEW_HEADER)).split('\n');
      return { lines, at: lines.flatMap((line, index) => (line.includes('trust base:') ? [index] : [])) };
    };

    it('prints one fixed line under the header of each preview gate the trust base was withheld from', () => {
      const withheld = decided({ withheld: PREVIEW_WITHHELD });
      const gates = [
        clean('dependencies', 'dep-guard', withheld),
        clean('secrets', 'vault-guard', { ...withheld, ...couldNotRun('timed-out') }),
      ];
      for (const verbose of [true, false]) {
        const { lines, at } = block(gates, verbose);
        expect(at.map((index) => lines[index])).toEqual([TRUST_BASE_LINE, TRUST_BASE_LINE]);
        expect(at.map((index) => lines[index - 2])).toEqual(['', '']);
        expect(lines[(at[0] ?? 0) - 1]).toMatch(/^dependencies {2}dep-guard /);
        expect(lines[(at[1] ?? 0) - 1]).toMatch(/^secrets {2}vault-guard .*DID NOT RUN \(timed-out\)/);
      }
    });

    it('prints the same line for a withheld preview gate that could not start', () => {
      // A preparation failure ends the gate before any spawn, so it read no
      // control file at all: the line says which files apply, not what was read.
      const withheld = decided({ withheld: PREVIEW_WITHHELD });
      const gates = [clean('dependencies', 'dep-guard', { ...withheld, ...couldNotRun('preparation-failed') })];
      for (const verbose of [true, false]) {
        const { lines, at } = block(gates, verbose);
        expect(lines).toContain('preview: 1 gate(s), 0 finding(s), 1 could-not-run');
        expect(at.map((index) => lines[index])).toEqual([TRUST_BASE_LINE]);
        expect(lines[(at[0] ?? 0) - 1]).toMatch(/^dependencies {2}dep-guard .*DID NOT RUN \(preparation-failed\)/);
        expect(lines[(at[0] ?? 0) - 2]).toBe('');
      }
    });

    it('prints no trust base line for a preview gate it was not withheld from', () => {
      const gates = [
        clean('secrets-history', 'gitleaks', decided()),
        clean('vulnerabilities', 'osv-scanner', decided()),
        // Refused below its version floor: never started, so it read nothing.
        clean('dependencies', 'dep-guard', { ...decided({ refused: 'too old' }), ...couldNotRun('gate-version-unsupported') }),
        // Stopped before the trust base was decided for it.
        clean('secrets', 'vault-guard', couldNotRun('gate-program-refused')),
      ];
      for (const verbose of [true, false]) {
        const { lines, at } = block(gates, verbose);
        expect(lines).toContain('preview: 4 gate(s), 0 finding(s), 2 could-not-run');
        expect(at).toEqual([]);
      }
    });

    it('leaves the report above the preview, and a report without one, byte for byte the same', () => {
      const primary: RunResult = {
        ...result([clean('dependencies', 'dep-guard', decided()), clean('secrets', 'vault-guard', decided())], 0),
        trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      };
      const withheld = preview([clean('secrets', 'vault-guard', decided({ withheld: PREVIEW_WITHHELD }))]);
      for (const verbose of [true, false]) {
        const without = renderText(primary, { verbose });
        const withPreview = renderText({ ...primary, preview: withheld }, { verbose });
        expect(without).not.toContain('trust base:');
        expect(withPreview.slice(0, without.length)).toBe(without);
        expect(withPreview.slice(without.length).split('\n').filter((line) => line === TRUST_BASE_LINE)).toHaveLength(1);
      }
    });
  });

  it('prints nothing for a run without a preview', () => {
    expect(renderText(prResult([]))).not.toContain(PREVIEW_HEADER);
  });

  it('escapes head-chosen bidi and other non-ASCII characters in the preview block and log lines (audit 2026-10-27, N3)', () => {
    // The audit's shape: a head .vault-guard.json extra_patterns id carrying
    // a workflow command and a right-to-left override. Here it is carried in
    // the reason, the detail and what the gate said, which reach both sinks.
    const hostile = 'evil`::error::x‮​é\u{1F600}';
    const text = renderText({ ...prResult([]), preview: previewWithDetail(hostile) }, { verbose: true });
    const shown = text.slice(text.indexOf(PREVIEW_HEADER));
    expect(shown).toContain('evil`: :error: :x\\u202e\\u200b\\u00e9\\ud83d\\ude00');
    expect(shown).not.toMatch(/[^\x20-\x7e\n]/);
    for (const line of previewLogLines({ ...prResult([]), preview: previewWithDetail(hostile) })) {
      expect(line).not.toMatch(/[^\x20-\x7e]/);
      expect(line).toContain('\\u202e');
    }
  });

  /**
   * The two report-side guardPreview wrappers (audit 2026-10-27, N2). A
   * preview whose gate list throws when read: each wrapper turns that into
   * its one fallback line, and the report before the preview is unchanged.
   * Made to rethrow, renderText and previewLogLines throw here.
   */
  it('turns a throw inside the preview block or its log lines into one fallback line', () => {
    const throwing = {
      ...ONE_CLEAN_PREVIEW_GATE,
      get gates(): GateOutcome[] {
        throw new Error('boom');
      },
    } as RunPreview;
    const without = renderText(prResult([]), { verbose: true });
    const text = renderText({ ...prResult([]), preview: throwing }, { verbose: true });
    expect(text.startsWith(without)).toBe(true);
    expect(text.slice(without.length).split('\n').slice(0, 3)).toEqual([
      '',
      PREVIEW_HEADER,
      'preview: could not be completed (boom)',
    ]);
    expect(previewLogLines({ ...prResult([]), preview: throwing })).toEqual([
      'conductor: preview could not be completed (boom)',
    ]);
  });
});

describe('head-chosen file paths in the primary text report (audit 2026-10-27 fix round, N3)', () => {
  it('escapes a bidi override in a finding path, and leaves an ASCII path alone', () => {
    // The reviewer's repro: a file named cfg<U+202E>sj.txt holding a key on
    // the branch. The rule id comes from base config; the path never does.
    const [first, ...rest] = vaultGuard.findings;
    const renamed = {
      ...first!,
      subject: { ...(first!.subject as { kind: 'location'; file: string; line: number; column: number }), file: 'cfg‮sj.txt' },
    };
    const text = renderText(
      result([outcome({ role: 'secrets', product: 'vault-guard', findings: [renamed, ...rest] })], 1),
      { verbose: true }
    );
    expect(text).toContain('cfg\\u202esj.txt:');
    expect(text).not.toContain('‮');
    for (const finding of rest) {
      if (finding.subject.kind === 'location') expect(text).toContain(`${finding.subject.file}:`);
    }
  });

  // Audit 2026-10-28, N2: the manifest of a package finding and the verbose
  // lockfile list are head-chosen paths too, and each escape had no test.
  // One case per print site, so dropping any one escape turns one red.
  const OVERRIDE = '‮';
  function packageFinding(product: string, manifest: string, extra: Record<string, unknown> = {}) {
    const first = depGuard.findings.find((finding) => finding.subject.kind === 'package')!;
    return {
      ...first,
      product,
      ruleId: `${product}/example`,
      message: 'an example finding',
      subject: { kind: 'package' as const, name: 'left-pad', manifest },
      details: { ...extra },
    };
  }

  it('escapes a bidi override in the manifest of a dep-guard package finding', () => {
    const finding = packageFinding('dep-guard', `pkg${OVERRIDE}a/package.json`);
    const text = renderText(result([outcome({ findings: [finding] })], 1), { verbose: true });
    expect(text).toContain('left-pad (pkg\\u202ea/package.json)');
    expect(text).not.toContain(OVERRIDE);
  });

  it('escapes a bidi override in the lockfile of a single osv-scanner entry', () => {
    const finding = packageFinding('osv-scanner', `app${OVERRIDE}b/package-lock.json`, { version: '1.0.0' });
    const text = renderText(
      result([outcome({ role: 'vulnerabilities', product: 'osv-scanner', findings: [finding] })], 1),
      { verbose: true }
    );
    expect(text).toContain('left-pad@1.0.0 (app\\u202eb/package-lock.json)');
    expect(text).not.toContain(OVERRIDE);
  });

  it('escapes a bidi override in the verbose lockfile list of a grouped osv-scanner entry', () => {
    const findings = [
      packageFinding('osv-scanner', `one${OVERRIDE}c/package-lock.json`, { version: '1.0.0' }),
      packageFinding('osv-scanner', 'two/package-lock.json', { version: '1.0.0' }),
    ];
    const text = renderText(result([outcome({ role: 'vulnerabilities', product: 'osv-scanner', findings })], 1), {
      verbose: true,
    });
    expect(text).toContain('2 lockfiles');
    expect(text).toMatch(/lockfiles: .*one\\u202ec\/package-lock\.json/);
    expect(text).not.toContain(OVERRIDE);
  });
});

describe('an unenforced gate that checked nothing (audit 2026-10-28, N5)', () => {
  function unenforcedIntent(contractFound: boolean): string {
    return renderText(
      result(
        [
          outcome({
            role: 'intent',
            product: 'intent-guard',
            exitCode: 0,
            enforce: false,
            findings: [],
            run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: { contractFound } },
          }),
        ],
        0
      ),
      { verbose: true }
    );
  }

  it('does not word a push-mode intent run with no contract like a clean result', () => {
    const text = unenforcedIntent(false);
    expect(text).not.toMatch(/found nothing to block on/);
    expect(text).toMatch(/not enforced: .*it checked nothing here: intent ran but found no contract to check against/);
  });

  it('keeps the clean wording for an unenforced gate that did check something', () => {
    expect(unenforcedIntent(true)).toMatch(/It found nothing to block on here/);
  });
});

// Issue 205: a pull request upgrading one package was blocked by advisories in
// a package that upgrade pulled in, and the report named the fixed version
// and no way to get there. The lines are built from what osv-scanner printed
// and nothing else: the package, the lockfile and the fix. osv-scanner does
// not say whether a package is direct or transitive, and the lines say so.
describe('how to clear a blocking advisory that lists a fix (issue 205)', () => {
  function osvText(options: { manifests?: string[]; blocked?: boolean; dropFix?: boolean } = {}): string {
    const manifests = options.manifests ?? ['package-lock.json'];
    const osv = normalizeOsvScanner(
      fixture('osv-scanner-2.6.0-blocking.json'),
      '2.6.0',
      options.blocked ?? true,
      ['/tmp/conductor-osv-fixture'],
      ['package-lock.json']
    );
    // The capture is of a package-lock.json. The lockfile name is the one
    // fact these lines read beyond the fix, so it is the one thing varied.
    const findings = manifests.flatMap((manifest) =>
      osv.findings.map((finding) => {
        const { fixedVersion, ...rest } = finding.details;
        return {
          ...finding,
          subject: finding.subject.kind === 'package' ? { ...finding.subject, manifest } : finding.subject,
          details: options.dropFix === true ? rest : { ...rest, fixedVersion },
        };
      })
    );
    return renderText(
      result(
        [
          outcome({
            role: 'vulnerabilities',
            product: 'osv-scanner',
            productVersion: '2.6.0',
            stage: 'ci',
            findings,
            run: osv.run,
          }),
        ],
        1
      )
    );
  }

  it('says how to clear a blocking advisory, once per section and under the findings', () => {
    const text = osvText();
    const lines = text.split('\n');
    const at = lines.indexOf(
      '  to clear a blocking advisory that lists a fix: move the package to its "fix" version or later.'
    );

    expect(at).toBeGreaterThan(-1);
    expect(text.match(/to clear a blocking advisory/g)).toHaveLength(1);
    expect(at).toBeGreaterThan(lines.findIndex((line) => line.includes('osv-scanner/GHSA-35jh-r3h4-6jhm')));
    expect(at).toBeLessThan(lines.findIndex((line) => line.startsWith('  threshold any')));
  });

  it('says osv-scanner does not report direct or transitive, rather than guessing', () => {
    const text = osvText();

    expect(text).toContain(
      '    osv-scanner names the package and the lockfile. It does not say whether your own manifest names the\n' +
        '    package or which dependency brings it in, so this report cannot either; "npm explain <package>" shows it.'
    );
    expect(text).not.toMatch(/ > lodash/);
  });

  it('names the direct route, the transitive route with the npm override field, and the ignore route with its cost', () => {
    const text = osvText();

    expect(text).toContain('    - your manifest names it: raise the version there and update the lockfile.');
    expect(text).toContain(
      '    - another package brings it in (a transitive dependency): upgrade that package to a release that takes\n' +
        '      the fixed version, or pin the fixed version yourself with "overrides" in package.json (npm).'
    );
    expect(text).toContain(
      '    - neither can be done yet: an [[IgnoredVulns]] entry in osv-scanner.toml with a reason and an ignoreUntil\n' +
        '      date. The cost: the advisory stops blocking while the vulnerable version stays installed, and a pull\n' +
        "      request is judged by the base branch's osv-scanner.toml, so the entry counts once it is merged there."
    );
  });

  it.each([
    ['npm-shrinkwrap.json', '"overrides" in package.json (npm)', '"npm explain <package>"'],
    [
      'pnpm-lock.yaml',
      '"overrides" in pnpm-workspace.yaml or "pnpm.overrides" in package.json, whichever your pnpm version reads (pnpm)',
      '"pnpm why <package>"',
    ],
    ['yarn.lock', '"resolutions" in package.json (yarn)', '"yarn why <package>"'],
    ['bun.lock', '"overrides" in package.json (bun)', "your package manager's dependency tree"],
  ])('names the override field for the package manager that wrote %s', (manifest, field, why) => {
    const text = osvText({ manifests: [manifest] });

    expect(text).toContain(`pin the fixed version yourself with ${field}.`);
    expect(text).toContain(`so this report cannot either; ${why} shows it.`);
  });

  it('reads the lockfile name, not its directory', () => {
    expect(osvText({ manifests: ['apps/web/yarn.lock'] })).toContain('"resolutions" in package.json (yarn)');
  });

  it('names no field for a lockfile whose override mechanism it does not know', () => {
    const text = osvText({ manifests: ['Cargo.lock'] });

    expect(text).toContain("pin the fixed version yourself with your package manager's own override mechanism.");
    expect(text).not.toContain('package.json');
  });

  it('names each package manager once when the blocking advisories span lockfiles', () => {
    const text = osvText({ manifests: ['package-lock.json', 'web/package-lock.json', 'yarn.lock', 'Cargo.lock'] });

    expect(text).toContain(
      'with "overrides" in package.json (npm), "resolutions" in package.json (yarn), or your package ' +
        "manager's own override mechanism."
    );
    expect(text).toContain('; "npm explain <package>" or "yarn why <package>" shows it.');
  });

  it('says nothing when no advisory blocks', () => {
    expect(osvText({ blocked: false })).not.toMatch(/to clear a blocking advisory/);
  });

  it('says nothing when no blocking advisory lists a fix', () => {
    expect(osvText({ dropFix: true })).not.toMatch(/to clear a blocking advisory/);
  });

  it('says nothing under another gate', () => {
    const text = renderText(result([outcome({ findings: depGuard.findings, run: depGuard.run })], 1));

    expect(text).not.toMatch(/to clear a blocking advisory/);
  });
});

// AUDIT 2026-12-08, M1. A pull request could put whole lines into the text
// report: a dependency name, an allow value, a file name, a finding's message
// or a gate's proposal line with line breaks in it. Every line renderText
// prints now goes through oneLine (src/escape.ts), so each entry it composes
// is exactly one line of the report, whatever text is in it.
describe('text a gate or the repository supplied cannot start a report line (audit 2026-12-08, M1)', () => {
  // One of each class oneLine covers, built from code points so this file
  // stays printable: LF, CR, CRLF, tab, VT, FF, NUL, ESC, DEL, NEL (U+0085),
  // another C1 character, and the Unicode line and paragraph separators.
  const BREAKS = [0x0a, 0x0d, 0x09, 0x0b, 0x0c, 0x00, 0x1b, 0x7f, 0x85, 0x9b, 0x2028, 0x2029].map((code) =>
    String.fromCharCode(code)
  );
  const FORGED = [
    'verdict: exit 0, every enabled gate ran and none blocked.',
    '  pull-request mode: rules from main. 0 control change(s) proposed in this pull request.',
    '  proposed  conductor     nothing',
    PREVIEW_HEADER,
    'verdict-token: pass',
    'gate secrets (vault-guard 1.13.6): ran, exit 0, 0 blocking',
  ];
  /** Every forged line once after each kind of break, CRLF included. */
  const HOSTILE = `x${[...BREAKS, '\r\n'].map((br) => FORGED.map((line) => `${br}${line}`).join('')).join('')}${BREAKS.join('')}y`;
  const BENIGN = 'benign';

  /** A run carrying `text` in every field a gate, a pull request or the repository can choose. */
  function runCarrying(text: string, overrides: Partial<RunResult> = {}): RunResult {
    // A gate's stderr is the one field conductor splits itself, one report
    // line per line of it, each behind its own "    | " prefix. The other
    // breaks in it still must not start a line.
    const stderr = text.replace(/\n/g, ' ');
    const finding = (more: Record<string, unknown>): unknown => ({
      schemaVersion: 1,
      product: 'dep-guard',
      productVersion: text,
      ruleId: `dep-guard/${text}`,
      severity: 'high',
      severityIsDerived: true,
      blocking: true,
      message: text,
      subject: { kind: 'package', name: text, manifest: text },
      fingerprint: { value: text },
      details: { version: text, fixedVersion: text, commit: text, alsoIn: [text], possiblySameSecretAs: [text] },
      ...more,
    });
    const gates = [
      outcome({
        productVersion: text,
        findings: [
          finding({}),
          finding({ subject: { kind: 'location', file: text, line: 1, column: 1 } }),
          finding({ subject: { kind: 'paths', paths: [text, text] } }),
          finding({ subject: { kind: 'contract', category: text } }),
          finding({ product: 'gitleaks' }),
          finding({ product: 'osv-scanner', details: { version: text, fixedVersion: text, baseline: 'introduced' } }),
        ] as GateOutcome['findings'],
        run: {
          failOn: text,
          suppressed: 0,
          ignored: 0,
          diagnostics: [{ code: text, message: text }],
          details: { [text]: text, lockfileFormat: text, skipReason: text },
        } as unknown as GateOutcome['run'],
        diagnostics: [{ code: text, message: text }] as GateOutcome['diagnostics'],
        binary: { command: text, argvPrefix: [], source: 'path', candidate: text, versionProbe: null } as unknown as GateOutcome['binary'],
        gateOwnOption: text,
        nodeModulesSkipped: text,
        versionSkew: { expected: text, found: text, source: 'node_modules', path: text },
        trustBase: { ref: text, withheld: text, refused: null, proposals: [text] },
        baseComparison: {
          ref: text,
          introduced: 1,
          presentOnBase: 0,
          policy: 'report',
          unavailable: [{ path: text, reason: text }],
        },
      } as unknown as Partial<GateOutcome>),
      outcome({
        role: 'intent',
        product: 'intent-guard',
        exitCode: null,
        couldNotRun: { reason: 'gate-error', detail: text, gateSaid: text } as GateOutcome['couldNotRun'],
        stderr,
        intent: {
          contractSource: {
            kind: 'imported',
            spec: text,
            plan: text,
            match: {
              strength: 'weak',
              shared: [text],
              runnerUp: text,
              runnerUpShared: [text],
              weakBecause: ['length-tiebreak'],
              legacy: text,
              remedy: 'pr-body',
            },
          },
          baseRef: text,
          note: text,
        },
      } as unknown as Partial<GateOutcome>),
      outcome({
        role: 'intent',
        product: 'intent-guard',
        exitCode: 0,
        intent: { contractSource: { kind: 'native', path: text, unfrozen: true }, baseRef: null },
        run: {
          failOn: null,
          suppressed: 0,
          ignored: 0,
          diagnostics: [],
          details: { contractFound: false, skipReason: text },
        } as unknown as GateOutcome['run'],
      } as unknown as Partial<GateOutcome>),
    ];
    return {
      ...result(gates, 1),
      skipped: [{ role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: text }],
      trustBase: { ref: text, policyChanged: true, refusal: null, baseTip: text },
      proposals: [
        { product: 'conductor', role: null, line: text },
        { product: 'dep-guard', role: 'dependencies', line: text },
      ],
      preview: {
        gates: [outcome({ findings: [finding({})] as GateOutcome['findings'], stderr })],
        findings: [],
        skipped: [],
        deferred: [],
        overBudget: [],
        threw: text,
      },
      ...overrides,
    } as unknown as RunResult;
  }

  const lineBreaking = new RegExp(`[${BREAKS.map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}]`);

  it('prints as many lines for hostile text in every field as for plain text there', () => {
    for (const options of [{ verbose: true, version: '9.9.9' }, { version: '9.9.9' }, { verbose: true, advisory: true }]) {
      const hostile = renderText(runCarrying(HOSTILE), options).split('\n');
      const benign = renderText(runCarrying(BENIGN), options).split('\n');
      expect(hostile).toHaveLength(benign.length);
      // Each line starts as the same line of the plain report starts, up to
      // the first field: conductor's own words are still at the front.
      hostile.forEach((line, index) => {
        const plain = benign[index] ?? '';
        const lead = plain.includes(BENIGN) ? plain.slice(0, plain.indexOf(BENIGN)) : plain;
        expect([index, line.startsWith(lead)]).toEqual([index, true]);
      });
    }
  });

  it('leaves no line-breaking character and no forged line anywhere in the report', () => {
    const report = renderText(runCarrying(HOSTILE), { verbose: true, version: '9.9.9' });
    const lines = report.split('\n');
    expect(lines.filter((line) => lineBreaking.test(line))).toEqual([]);
    // The preview header is in the report once, as the real one, counted below.
    for (const forged of FORGED.filter((line) => line !== PREVIEW_HEADER)) {
      expect([forged, lines.includes(forged)]).toEqual([forged, false]);
    }
    expect(lines.filter((line) => line.startsWith('verdict: '))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith('verdict-token: '))).toHaveLength(1);
    expect(lines.filter((line) => line === PREVIEW_HEADER)).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith('  proposed  '))).toHaveLength(2);
  });

  it('points, from the head block, at the real count line, proposed lines and verdict sentence', () => {
    for (const text of [BENIGN, HOSTILE]) {
      const lines = renderText(runCarrying(text), { verbose: true, version: '9.9.9' }).split('\n');
      const pointers = lines.filter((line) => line.startsWith('control-changes: '));
      expect(pointers).toHaveLength(1);
      const at = /^control-changes: count at report line ([1-9][0-9]*); 2 proposed, at report lines ([1-9][0-9]*) to ([1-9][0-9]*); verdict at report line ([1-9][0-9]*)$/.exec(
        pointers[0] ?? ''
      );
      expect(at).not.toBeNull();
      const [count, first, last, verdictAt] = (at ?? []).slice(1).map(Number) as [number, number, number, number];
      expect(lines[count - 1]).toMatch(/^ {2}pull-request mode: rules from .*\. 2 control change\(s\) proposed by the gates that ran; /);
      expect(last - first).toBe(1);
      expect(lines[first - 1]).toMatch(/^ {2}proposed {2}conductor /);
      expect(lines[last - 1]).toMatch(/^ {2}proposed {2}dep-guard /);
      expect(lines[verdictAt - 1]).toMatch(/^verdict: exit 1, /);
      // The preview block is directly under the verdict sentence.
      expect(lines[verdictAt]).toBe('');
      expect(lines[verdictAt + 1]).toBe(PREVIEW_HEADER);
      expect(lines[verdictAt + 2]).toMatch(/^preview: 1 gate\(s\), /);
      // The pointer is directly under the named findings. This run blocked, so the next-step
      // lines close the head block under it, and the count line of the run is under those.
      const under = lines.slice(lines.indexOf(pointers[0] ?? '') + 1);
      const nextSteps = under.findIndex((line) => !line.startsWith('next-step: '));
      expect(nextSteps).toBeGreaterThan(0);
      expect(under[nextSteps]).toMatch(/^conductor run: /);
    }
  });

  it('prints no pointer line without a trust base, or when the trust base gave no rules', () => {
    const local = renderText(runCarrying(BENIGN, { trustBase: null, proposals: [] }), { verbose: true, version: '9.9.9' });
    expect(local).not.toContain('control-changes: ');
    for (const compact of [false, true]) {
      const refused = renderText(
        runCarrying(HOSTILE, { trustBase: { ref: HOSTILE, policyChanged: false, refusal: HOSTILE }, proposals: [] }),
        { verbose: true, version: '9.9.9', compact }
      );
      expect(refused).not.toContain('control-changes: ');
      expect(refused.split('\n').filter((line) => lineBreaking.test(line))).toEqual([]);
      expect(refused.split('\n').filter((line) => line.startsWith('verdict: '))).toHaveLength(1);
    }
  });

  it('keeps the one-line summary of a clean run one line, whatever the ref is called', () => {
    const clean = (ref: string): RunResult =>
      ({ ...result([outcome({ exitCode: 0 })], 0), trustBase: { ref, policyChanged: false, refusal: null } }) as RunResult;
    const summary = renderText(clean(HOSTILE));
    expect(summary).toMatch(/^conductor: clean, nothing blocked\./);
    expect(summary.split('\n')).toHaveLength(2);
    expect(lineBreaking.test(summary.trimEnd())).toBe(false);
  });

  it('escapes a package name as it escapes a path, so a line feed in one is visible', () => {
    const name = `lodahs${String.fromCharCode(0x0a)}x`;
    const withName = result(
      [
        outcome({
          findings: [
            {
              schemaVersion: 1,
              product: 'dep-guard',
              productVersion: '0.21.0',
              ruleId: 'dep-guard/typosquat',
              severity: 'high',
              severityIsDerived: false,
              blocking: true,
              message: 'one edit away from lodash',
              subject: { kind: 'package', name, manifest: 'package.json' },
              fingerprint: null,
              details: {},
            },
          ],
        }),
      ],
      1
    );
    expect(renderText(withName, { verbose: true })).toContain('dep-guard/typosquat  lodahs\\u000ax (package.json)');
  });
});
