import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Finding } from '../src/envelope.js';
import type { GateOutcome } from '../src/gate-runner.js';
import {
  normalizeDepGuard,
  normalizeFailedGate,
  normalizeGitleaks,
  normalizeIntentGuard,
  normalizeMissingGate,
  normalizeOsvScanner,
  normalizeVaultGuard,
} from '../src/normalize.js';
import { fingerprintKey, gateCheckRan, placeArtifact, renderSarif } from '../src/output-sarif.js';
import { renderText } from '../src/output-text.js';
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

function result(
  gates: GateOutcome[],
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
    summary: { blocking: 0, byProduct: {}, bySeverity: {} },
    exitCode: 1,
  };
}

const depGuard = normalizeDepGuard(fixture('dep-guard-0.2.0-blocking.json'), '0.2.0');
const vaultGuard = normalizeVaultGuard(fixture('vault-guard-1.4.2-blocking.json'), '1.4.2');
const intentGuard = normalizeIntentGuard(fixture('intent-guard-1.2.0-drift.json'), '1.2.0');
const intentGuardAdvisoryCapped = normalizeIntentGuard(
  fixture('intent-guard-1.7.0-check-advisory-capped.json'),
  '1.7.0'
);

const THREE_GATES = result([
  outcome({ role: 'dependencies', product: 'dep-guard', findings: depGuard.findings }),
  outcome({
    role: 'secrets',
    product: 'vault-guard',
    productVersion: '1.4.2',
    findings: vaultGuard.findings,
  }),
  outcome({
    role: 'intent',
    product: 'intent-guard',
    productVersion: '1.2.0',
    findings: intentGuard.findings,
  }),
]);

const gitleaks = normalizeGitleaks(fixture('gitleaks-8.30.1-history-blocking.json'), '8.30.1', true);
const osvScanner = normalizeOsvScanner(
  fixture('osv-scanner-2.6.0-blocking.json'),
  '2.6.0',
  true,
  ['/tmp/conductor-osv-fixture'],
  ['package-lock.json']
);

/** The three family gates plus the two external ones, over captured output. */
function fiveGateResult(): RunResult {
  return result([
    ...THREE_GATES.gates,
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
      findings: osvScanner.findings,
      run: osvScanner.run,
    }),
  ]);
}

function sarif(runResult: RunResult): Record<string, never> & {
  runs: Array<Record<string, unknown>>;
  version: string;
  $schema: string;
} {
  return JSON.parse(renderSarif(runResult, '0.1.0'));
}

/** The umbrella run's tool-execution notifications, or an empty list. */
function notificationsOf(log: { runs: Array<Record<string, unknown>> }): Array<
  Record<string, unknown>
> {
  const umbrella = log.runs.find(
    (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
  );
  const invocations = umbrella?.invocations as Array<Record<string, unknown>> | undefined;
  return (invocations?.[0]?.toolExecutionNotifications as Array<Record<string, unknown>>) ?? [];
}

/** Rule ids of the umbrella run's results, or an empty list. */
function umbrellaResultIds(log: { runs: Array<Record<string, unknown>> }): unknown[] {
  const umbrella = log.runs.find(
    (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
  );
  return ((umbrella?.results as Array<Record<string, unknown>>) ?? []).map((entry) => entry.ruleId);
}

/**
 * A statement about coverage is a notification, not a finding.
 *
 * Three of the umbrella's own note-level results were statements about what
 * this run covered rather than about anybody's code: a gate deferred to a
 * later stage, a gate the policy told not to decide anything, and a branch
 * with no contract for the intent gate to check against. As results they
 * accrued in code scanning on every run of a repository on the adoption
 * ramp, fingerprint-less and permanent, which is alert fatigue manufactured
 * by the tool that is supposed to reduce it.
 */
describe('coverage statements are notifications rather than results', () => {
  const DEFERRED = result([outcome({ exitCode: 0, findings: [] })], [
    { role: 'intent', product: 'intent-guard', stage: 'ci' },
  ]);
  const UNENFORCED = result([outcome({ enforce: false, findings: depGuard.findings })]);
  const SKIPPED = result(
    [outcome({ exitCode: 0, findings: [] })],
    [],
    [
      {
        role: 'intent',
        product: 'intent-guard',
        reason: 'no-contract',
        detail: 'no spec was named and no frozen contract is in the repository.',
      },
    ]
  );

  it('moves gate-deferred out of results', () => {
    expect(umbrellaResultIds(sarif(DEFERRED))).not.toContain('conductor/gate-deferred');
    expect(
      notificationsOf(sarif(DEFERRED)).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).toContain('conductor/gate-deferred');
  });

  it('records a gate --gate excluded as a notification, beside the deferred ones', () => {
    // Same discriminator, same answer: how much of the policy this run
    // covered is a statement about the run, not about anybody's code. Without
    // it an uploaded log from a --gate run cannot be told from a full one.
    const EXCLUDED = result(
      [outcome({ exitCode: 0, findings: [] })],
      [],
      [],
      [{ role: 'secrets', product: 'vault-guard' }]
    );

    expect(umbrellaResultIds(sarif(EXCLUDED))).not.toContain('conductor/gate-excluded');
    const entry = notificationsOf(sarif(EXCLUDED)).find(
      (candidate) => (candidate.descriptor as Record<string, unknown>).id === 'conductor/gate-excluded'
    ) as Record<string, unknown>;

    expect(entry).toBeDefined();
    expect(entry.level).toBe('note');
    expect((entry.message as Record<string, unknown>).text).toMatch(/secrets/);
    expect((entry.message as Record<string, unknown>).text).toMatch(/--gate/);
  });

  it('says nothing about exclusion when there was no --gate', () => {
    const log = sarif(result([outcome({ exitCode: 0, findings: [] })], [
      { role: 'intent', product: 'intent-guard', stage: 'ci' },
    ]));
    expect(
      notificationsOf(log).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).not.toContain('conductor/gate-excluded');
  });

  it('records a gate skipped because the head tree is unchanged, as a note beside the others (issue #69)', () => {
    // Same discriminator again: the head tree matching the base's is a
    // statement about this run's shape, not about anybody's code, so it is a
    // notification and never a result.
    const TREE_UNCHANGED = result(
      [outcome({ role: 'secrets-history', product: 'gitleaks', exitCode: 0, findings: [] })],
      [],
      [],
      [],
      [{ role: 'dependencies', product: 'dep-guard' }]
    );

    expect(umbrellaResultIds(sarif(TREE_UNCHANGED))).not.toContain('conductor/tree-unchanged');
    const entry = notificationsOf(sarif(TREE_UNCHANGED)).find(
      (candidate) => (candidate.descriptor as Record<string, unknown>).id === 'conductor/tree-unchanged'
    ) as Record<string, unknown>;

    expect(entry).toBeDefined();
    expect(entry.level).toBe('note');
    expect((entry.message as Record<string, unknown>).text).toMatch(/dependencies/);
    expect((entry.message as Record<string, unknown>).text).toMatch(/identical to the/);
  });

  it('says nothing about tree-unchanged when nothing was skipped that way', () => {
    const log = sarif(result([outcome({ exitCode: 0, findings: [] })]));
    expect(
      notificationsOf(log).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).not.toContain('conductor/tree-unchanged');
  });

  it('moves gate-not-enforced out of results', () => {
    expect(umbrellaResultIds(sarif(UNENFORCED))).not.toContain('conductor/gate-not-enforced');
    expect(
      notificationsOf(sarif(UNENFORCED)).map(
        (entry) => (entry.descriptor as Record<string, unknown>).id
      )
    ).toContain('conductor/gate-not-enforced');
  });

  it('moves the no-contract advisory out of results, keeping the gate own namespace', () => {
    expect(umbrellaResultIds(sarif(SKIPPED))).not.toContain('intent-guard/no-contract');
    expect(
      notificationsOf(sarif(SKIPPED)).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).toContain('intent-guard/no-contract');
  });

  it('sends the no-contract advisory at note level, like every other notification', () => {
    // The one notification whose descriptor id is a GATE'S namespace rather
    // than the umbrella's, and the one whose level nothing pinned. A branch
    // with no spec is the ordinary state of most branches on the adoption
    // ramp, so this arriving as anything but a note would put a permanent
    // alert on repositories that have done nothing wrong.
    const entry = notificationsOf(sarif(SKIPPED)).find(
      (candidate) =>
        (candidate.descriptor as Record<string, unknown>).id === 'intent-guard/no-contract'
    ) as Record<string, unknown>;

    expect(entry.level).toBe('note');
  });

  it('keeps the message text unchanged in the move', () => {
    const entry = notificationsOf(sarif(DEFERRED))[0];
    expect((entry.message as Record<string, unknown>).text).toBe(
      'The intent gate (intent-guard) did not run at this stage. It runs from stage ci onwards.'
    );
  });

  it('keeps gate-missing a result, because a gate that could not run is an alert', () => {
    // The deliberate asymmetry. A gate that could not run is the fail-closed
    // posture made visible, and a reviewer looking at a pull request's alerts
    // has to see it as an alert rather than as tool status.
    const log = sarif(
      result([
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [
            {
              schemaVersion: 1,
              product: 'conductor',
              productVersion: null,
              ruleId: 'conductor/gate-missing',
              severity: 'high',
              severityIsDerived: true,
              blocking: true,
              message: 'the intent gate is enabled but no intent-guard binary was found',
              subject: { kind: 'none' },
              fingerprint: null,
              details: {},
            } satisfies Finding,
          ],
        }),
      ])
    );

    expect(umbrellaResultIds(log)).toContain('conductor/gate-missing');
    expect(
      notificationsOf(log).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).not.toContain('conductor/gate-missing');
  });

  it('keeps gate-failed a result, for the same reason', () => {
    const log = sarif(
      result([
        outcome({
          exitCode: 3,
          couldNotRun: { reason: 'gate-error', detail: 'dep-guard exited 3' },
          findings: [
            {
              schemaVersion: 1,
              product: 'conductor',
              productVersion: null,
              ruleId: 'conductor/gate-failed',
              severity: 'high',
              severityIsDerived: true,
              blocking: true,
              message: 'dep-guard could not complete its scan',
              subject: { kind: 'none' },
              fingerprint: null,
              details: {},
            } satisfies Finding,
          ],
        }),
      ])
    );

    expect(umbrellaResultIds(log)).toContain('conductor/gate-failed');
    expect(
      notificationsOf(log).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).not.toContain('conductor/gate-failed');
  });

  it('writes notification objects SARIF 2.1.0 can read', () => {
    const log = sarif(DEFERRED);
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    ) as Record<string, unknown>;
    const invocation = (umbrella.invocations as Array<Record<string, unknown>>)[0];

    // executionSuccessful is required on an invocation object, and it is a
    // claim rather than a constant: every enabled gate here ran.
    expect(invocation.executionSuccessful).toBe(true);

    for (const entry of notificationsOf(log)) {
      expect(entry.descriptor).toEqual({ id: expect.any(String) });
      // Note, always, and asserted as that rather than as "one of the three
      // levels SARIF allows". The claim this stands for is that a statement
      // about coverage is never an error about the code, and a notification
      // arriving as a warning would push these straight back into the alert
      // list they were moved out of. The looser assertion passed whatever
      // level they arrived at, which is exactly the regression it names.
      expect(entry.level).toBe('note');
      expect((entry.message as Record<string, unknown>).text).toEqual(expect.any(String));
    }

    // Declared on the driver beside its rules, so a consumer can resolve the
    // descriptor reference rather than being handed a dangling id.
    const declared = (
      (umbrella.tool as Record<string, Record<string, unknown>>).driver
        .notifications as Array<Record<string, unknown>>
    ).map((entry) => entry.id);
    expect(declared).toContain('conductor/gate-deferred');
  });

  it('says the run did not succeed when a gate could not run', () => {
    const log = sarif(
      result([
        outcome({
          enforce: false,
          couldNotRun: { reason: 'binary-missing', detail: 'no dep-guard binary on PATH' },
          exitCode: null,
          findings: [],
        }),
      ])
    );
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    ) as Record<string, unknown>;

    expect((umbrella.invocations as Array<Record<string, unknown>>)[0].executionSuccessful).toBe(
      false
    );
  });

  it('still emits the umbrella run when the only thing to say is a notification', () => {
    // The regression this move could quietly cause: the umbrella run used to
    // be emitted only when it had findings, and a deferred gate was one. If
    // notifications did not also earn the run, a commit-stage log would say
    // nothing at all about the gate that did not run there.
    const log = sarif(DEFERRED);
    expect(
      log.runs.map((run) => (run.tool as Record<string, Record<string, unknown>>).driver.name)
    ).toContain('conductor');
  });

  it('gives a deferred gate no run of its own, notifications or not', () => {
    expect(
      sarif(DEFERRED).runs.map(
        (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name
      )
    ).toEqual(['dep-guard', 'conductor']);
  });

  it('does not count the umbrella own finding as a blocking finding of the gate', () => {
    // A gate that could not run carries the umbrella's own blocking
    // gate-missing finding in its findings list, and counting it made the
    // notification say the gate blocked one thing AND never ran, which are
    // opposite claims about the same gate in the same object. The text
    // report already guards against exactly this contradiction.
    const log = sarif(
      result([
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          enforce: false,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [
            {
              schemaVersion: 1,
              product: 'conductor',
              productVersion: null,
              ruleId: 'conductor/gate-missing',
              severity: 'high',
              severityIsDerived: true,
              blocking: true,
              message: 'the intent gate is enabled but no intent-guard binary was found',
              subject: { kind: 'none' },
              fingerprint: null,
              details: {},
            } satisfies Finding,
          ],
        }),
      ])
    );

    const entry = notificationsOf(log).find(
      (candidate) =>
        (candidate.descriptor as Record<string, unknown>).id === 'conductor/gate-not-enforced'
    );
    const details = (entry?.properties as Record<string, Record<string, unknown>>).details;

    expect(details.blockingFindings).toBe(0);
    expect(details.couldNotRun).toBe('binary-missing');
    expect((entry?.message as Record<string, unknown>).text).toMatch(/could not run/);
  });

  it('still counts the gate own blocking findings when it did run', () => {
    const log = sarif(result([outcome({ enforce: false, findings: depGuard.findings })]));
    const entry = notificationsOf(log).find(
      (candidate) =>
        (candidate.descriptor as Record<string, unknown>).id === 'conductor/gate-not-enforced'
    );
    const details = (entry?.properties as Record<string, Record<string, unknown>>).details;

    expect(details.blockingFindings).toBe(depGuard.findings.filter((f) => f.blocking).length);
    expect(details.blockingFindings).toBeGreaterThan(0);
  });

  it('leaves the exit code alone in every one of those cases', () => {
    // Rendering is not allowed to be a decision. The exit code was composed
    // in run.ts and the renderer only reads it.
    for (const runResult of [DEFERRED, UNENFORCED, SKIPPED]) {
      const before = runResult.exitCode;
      sarif(runResult);
      expect(runResult.exitCode).toBe(before);
    }
  });
});

/**
 * intent-guard 1.7.0's own advance-notice warnings, relayed as notifications.
 *
 * A frozen contract's protected_paths or allowed_paths carrying a shape no
 * git path can ever match is a statement about the contract's own
 * configuration, not about this commit's correctness today, so it belongs
 * beside the no-contract and skipped notes above: a notification, never a
 * result, at note level, with no effect on the exit code.
 */
describe("intent-guard's own 1.7.0 advance-notice warnings", () => {
  const intentWarnings = normalizeIntentGuard(
    fixture('intent-guard-1.7.0-check-warnings.json'),
    '1.7.0'
  );
  const WARNED = result([
    outcome({
      role: 'intent',
      product: 'intent-guard',
      productVersion: '1.7.0',
      exitCode: 0,
      findings: intentWarnings.findings,
      run: intentWarnings.run,
    }),
  ]);

  it('moves each warning out of results, keeping the gate own namespace', () => {
    expect(umbrellaResultIds(sarif(WARNED))).not.toContain('intent-guard/warning');
    const ids = notificationsOf(sarif(WARNED)).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );
    expect(ids.filter((id) => id === 'intent-guard/warning')).toHaveLength(2);
  });

  it('sends each warning at note level, with the message text unchanged', () => {
    const entries = notificationsOf(sarif(WARNED)).filter(
      (candidate) => (candidate.descriptor as Record<string, unknown>).id === 'intent-guard/warning'
    );
    for (const entry of entries) {
      expect(entry.level).toBe('note');
    }
    const texts = entries.map((entry) => (entry.message as Record<string, unknown>).text);
    expect(texts).toContain(
      "Budget protected_paths entry '/etc/widget.conf' is invalid: must not start with '/' " +
        '(paths are matched git-relative; a leading slash can never match). This will block ' +
        'check and report starting in 2.0.0; edit the contract and run intent-guard freeze ' +
        'again before then.'
    );
  });

  it('says nothing when the intent gate sent no warnings', () => {
    const ids = notificationsOf(sarif(THREE_GATES)).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );
    expect(ids).not.toContain('intent-guard/warning');
  });

  it('filters run.diagnostics by code, leaving a non-warning diagnostic on the same gate out', () => {
    // intentWarningNotifications filters gate.run.diagnostics down to the
    // intent-guard/warning code specifically (src/output-sarif.ts:712);
    // untested until now, so a mutation that dropped or widened that filter
    // would have passed every other test above, since none of them puts a
    // second, differently-coded diagnostic on the same gate.
    const mixed = result([
      outcome({
        role: 'intent',
        product: 'intent-guard',
        productVersion: '1.7.0',
        exitCode: 0,
        findings: [],
        run: {
          failOn: null,
          suppressed: 0,
          ignored: 0,
          diagnostics: [
            {
              code: 'intent-guard/warning',
              message: 'Budget protected_paths entry is invalid and will block in 2.0.0.',
            },
            {
              code: 'online-deadline-exceeded',
              message: 'an unrelated run diagnostic sharing the same gate',
            },
          ],
          details: {},
        },
      }),
    ]);

    const ids = notificationsOf(sarif(mixed)).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );
    expect(ids.filter((id) => id === 'intent-guard/warning')).toHaveLength(1);
    expect(ids).not.toContain('online-deadline-exceeded');
  });

  it('keeps a warning out of every run own results, not only the umbrella own', () => {
    // umbrellaResultIds above already checks the umbrella's run; this checks
    // the WHOLE log, intent-guard's own driver run included, because a
    // mutation that pushed the diagnostic into a gate's `findings` as well
    // as its `run.diagnostics` would still pass every assertion above.
    const log = sarif(WARNED);
    const allResults = log.runs.flatMap(
      (run) => (run.results as Array<Record<string, unknown>> | undefined) ?? []
    );
    expect(allResults.some((entry) => entry.ruleId === 'intent-guard/warning')).toBe(false);
    expect(
      allResults.some((entry) =>
        String((entry.message as Record<string, unknown> | undefined)?.text ?? '').includes(
          'This will block check and report starting in 2.0.0'
        )
      )
    ).toBe(false);
  });
});

/**
 * executionSuccessful is a claim, so it has to be made in both directions.
 *
 * It was being written only when there were notifications to hang it on, so
 * the field appeared when the answer was true and vanished when it was
 * false. An enforced gate that could not run, with nothing deferred and
 * nothing skipped, produced no invocation at all, which is exactly the run
 * where "the analysis did not complete" most needed saying.
 */
describe('the umbrella invocation', () => {
  function umbrellaInvocation(log: {
    runs: Array<Record<string, unknown>>;
  }): Record<string, unknown> | undefined {
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );
    return (umbrella?.invocations as Array<Record<string, unknown>> | undefined)?.[0];
  }

  const BROKEN_GATE = result([
    outcome({
      role: 'intent',
      product: 'intent-guard',
      productVersion: null,
      exitCode: null,
      couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
      findings: [
        {
          schemaVersion: 1,
          product: 'conductor',
          productVersion: null,
          ruleId: 'conductor/gate-missing',
          severity: 'high',
          severityIsDerived: true,
          blocking: true,
          message: 'the intent gate is enabled but no intent-guard binary was found',
          subject: { kind: 'none' },
          fingerprint: null,
          details: {},
        } satisfies Finding,
      ],
    }),
  ]);

  it('says the analysis did not complete, with no notification to hang it on', () => {
    const invocation = umbrellaInvocation(sarif(BROKEN_GATE));

    expect(invocation).toBeDefined();
    expect(invocation?.executionSuccessful).toBe(false);
    // Nothing was deferred, skipped or unenforced, so there is nothing to
    // notify. The invocation is still there, because the claim is about the
    // run rather than about the notifications.
    expect(invocation).not.toHaveProperty('toolExecutionNotifications');
  });

  it('says the analysis completed when every gate ran', () => {
    const log = sarif(
      result([
        outcome({
          exitCode: 0,
          findings: [],
          diagnostics: [
            { code: 'conductor/blocking-count-mismatch', message: 'the counts disagree' },
          ],
        }),
      ])
    );

    expect(umbrellaInvocation(log)?.executionSuccessful).toBe(true);
  });

  it('gives a gate that never ran no run, and a gate that ran an invocation of its own', () => {
    // A missing binary is a gate that never ran: no run carries its name.
    const gateRun = sarif(BROKEN_GATE).runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name !== 'conductor'
    );
    expect(gateRun).toBeUndefined();

    // A gate that ran says so on its own run (issue 104).
    const ranFine = sarif(result([outcome({ findings: depGuard.findings })]));
    expect(ranFine.runs[0].invocations).toEqual([{ executionSuccessful: true }]);
  });
});

describe('a clean run, whose text report is now one summary line', () => {
  // The summary line is a text-format decision and nothing else. SARIF is
  // read by machines, and a published log that got quieter because a run
  // happened to be clean would make a clean scan and a scan that found
  // nothing to say indistinguishable to whatever consumes it. This pins the
  // whole document, byte for byte, against a literal written out by hand
  // rather than against whatever the renderer currently produces.
  const clean = result([
    outcome({ role: 'dependencies', product: 'dep-guard', exitCode: 0 }),
    outcome({
      role: 'secrets',
      product: 'vault-guard',
      productVersion: '1.4.2',
      exitCode: 0,
    }),
  ]);

  it('renders exactly the log it rendered before the summary line existed', () => {
    const expected = JSON.stringify(
      {
        $schema:
          'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json',
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: 'dep-guard', version: '0.2.0', rules: [] } },
            results: [],
            invocations: [{ executionSuccessful: true }],
            properties: { enforced: true, stage: 'commit' },
          },
          {
            tool: { driver: { name: 'vault-guard', version: '1.4.2', rules: [] } },
            results: [],
            invocations: [{ executionSuccessful: true }],
            properties: { enforced: true, stage: 'commit' },
          },
        ],
      },
      null,
      2
    );

    expect(renderSarif(clean, '0.1.0')).toBe(expected);
  });
});

describe('one SARIF log, one run per gate', () => {
  const log = sarif(THREE_GATES);

  it('is SARIF 2.1.0 with a schema reference', () => {
    expect(log.version).toBe('2.1.0');
    expect(log.$schema).toMatch(/sarif/);
  });

  it('emits one run per gate, in gate order', () => {
    expect(log.runs).toHaveLength(3);
    const drivers = log.runs.map(
      (run) => ((run.tool as Record<string, Record<string, unknown>>).driver.name as string)
    );
    expect(drivers).toEqual(['dep-guard', 'vault-guard', 'intent-guard']);
    const five = sarif(fiveGateResult()).runs.map(
      (run) => ((run.tool as Record<string, Record<string, unknown>>).driver.name as string)
    );
    expect(five).toEqual(['dep-guard', 'vault-guard', 'intent-guard', 'gitleaks', 'osv-scanner']);
  });

  it('places a gitleaks finding at its file and line and an osv-scanner finding on its manifest', () => {
    const log = JSON.parse(renderSarif(fiveGateResult(), '0.5.0'));
    type Run = { tool: { driver: { name: string; rules: Array<{ id: string; name: string }> } }; results: any[] };
    const gl = log.runs.find((r: Run) => r.tool.driver.name === 'gitleaks');
    expect(gl.results[0].locations[0].physicalLocation.region.startLine).toBeGreaterThan(0);
    expect(gl.results[0].locations[0].physicalLocation.artifactLocation.uri).toBe('config.json');
    const osv = log.runs.find((r: Run) => r.tool.driver.name === 'osv-scanner');
    expect(osv.results[0].locations[0].physicalLocation.artifactLocation.uri).toMatch(/lock/);
    // The same rule shape as every other gate: the id keeps the product
    // namespace the finding carries, and the name is the tool's own id.
    expect(osv.tool.driver.rules[0].id).toMatch(/^osv-scanner\/GHSA-/);
    expect(osv.tool.driver.rules[0].name).not.toContain('osv-scanner/');
    expect(JSON.stringify(log)).not.toContain('dp.pt.q7ZkR2');
  });

  it('writes a schema-valid region for the EndColumn 0 gitleaks reports on a private key (audit 2026-10-18 B1)', () => {
    // No SARIF schema is vendored here, so the 2.1.0 constraints on a
    // region are asserted directly: startColumn and endColumn have a
    // minimum of 1, and on one line the end is not before the start.
    const privateKey = normalizeGitleaks(
      fixture('gitleaks-8.30.1-private-key-endcolumn-zero.json'),
      '8.30.1',
      true
    );
    const log = JSON.parse(
      renderSarif(
        result([
          outcome({
            role: 'secrets-history',
            product: 'gitleaks',
            productVersion: '8.30.1',
            stage: 'ci',
            exitCode: 3,
            findings: privateKey.findings,
            run: privateKey.run,
          }),
        ]),
        '0.11.1'
      )
    );
    type Run = { tool: { driver: { name: string } }; results: any[] };
    const gl = log.runs.find((r: Run) => r.tool.driver.name === 'gitleaks');
    const region = gl.results[0].locations[0].physicalLocation.region;
    expect(region).toEqual({ startLine: 1, startColumn: 1 });
    for (const run of log.runs as Run[]) {
      for (const entry of run.results ?? []) {
        for (const location of entry.locations ?? []) {
          const r = location.physicalLocation?.region;
          if (r === undefined) continue;
          expect(r.startColumn).toBeGreaterThanOrEqual(1);
          if (r.endColumn !== undefined) {
            expect(r.endColumn).toBeGreaterThanOrEqual(Math.max(1, r.startColumn));
          }
        }
      }
    }
  });

  it('takes each run tool name and version from that gate, not from the umbrella', () => {
    const versions = log.runs.map(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.version
    );
    expect(versions).toEqual(['0.2.0', '1.4.2', '1.2.0']);
  });

  it('omits the driver version rather than substituting the umbrella own', () => {
    const unknownVersion = sarif(
      result([outcome({ productVersion: null, findings: depGuard.findings })])
    );
    const driver = (unknownVersion.runs[0].tool as Record<string, Record<string, unknown>>).driver;
    expect(driver.name).toBe('dep-guard');
    expect(driver).not.toHaveProperty('version');
  });

  it('declares every rule its own run reports', () => {
    const rules = (
      (log.runs[0].tool as Record<string, Record<string, unknown>>).driver.rules as Array<{
        id: string;
      }>
    ).map((rule) => rule.id);
    expect(rules).toEqual(['dep-guard/typosquat', 'dep-guard/unknown-package']);
  });
});

describe('result mapping', () => {
  const log = sarif(THREE_GATES);
  const depResults = log.runs[0].results as Array<Record<string, unknown>>;
  const secretResults = log.runs[1].results as Array<Record<string, unknown>>;
  const intentResults = log.runs[2].results as Array<Record<string, unknown>>;

  it('keeps rule ids product-namespaced', () => {
    expect(depResults.map((entry) => entry.ruleId)).toEqual([
      'dep-guard/unknown-package',
      'dep-guard/typosquat',
    ]);
  });

  it('maps severity to a SARIF level', () => {
    // critical and high are error, medium is warning, low and info are note.
    expect(depResults[0].level).toBe('error');
    expect(depResults[1].level).toBe('error');
    const noteLevel = sarif(
      result([
        outcome({
          findings: [{ ...depGuard.findings[0], severity: 'info' } as Finding],
        }),
      ])
    );
    expect((noteLevel.runs[0].results as Array<Record<string, unknown>>)[0].level).toBe('note');
  });

  it('does not recompute blocking from the severity ladder', () => {
    // The discriminating fixture, and the reason the wholesale properties
    // assertion below cannot stand on its own: in every fixture this file
    // has, blocking agrees with severity, so a renderer that derived
    // blocking from the level would pass all of them. This one is a
    // BLOCKING finding rendered at note level, which only a renderer taking
    // the flag from the normalizer gets right. A second copy of the gate
    // living in here would drift silently, and the report would say
    // "blocking: false" about a finding that had just failed a build.
    const noteLevel = sarif(
      result([
        outcome({
          findings: [{ ...depGuard.findings[0], severity: 'info' } as Finding],
        }),
      ])
    );
    const entry = (noteLevel.runs[0].results as Array<Record<string, unknown>>)[0];

    expect(entry.level).toBe('note');
    expect((entry.properties as Record<string, unknown>).blocking).toBe(true);
  });

  it('carries blocking, severity, severityIsDerived and the verbatim details bag', () => {
    expect(depResults[1].properties).toEqual({
      blocking: true,
      severity: 'critical',
      severityIsDerived: false,
      fingerprintStability: 'stable',
      details: {
        matchedBy: 'alias-list',
        target: 'lodash',
        targetRank: 149,
        specifier: '1.0.0',
        depType: 'dependencies',
      },
    });
  });

  it('keys partialFingerprints by product and carries the value unhashed', () => {
    expect(depResults[1].partialFingerprints).toEqual({
      'dep-guard/v1': '2e42ec0c067e77b5c97f3e8c1cdf9275aba9d3b439973de3035719b6f3a265e7',
    });
    expect(secretResults[0].partialFingerprints).toEqual({
      'vault-guard/v1': '85ce78fecbada885e18040c4ef1299a29367a1d2eec35fec239ab556a0172c79',
    });
  });

  it('records fingerprint stability next to the fingerprint rather than hiding it', () => {
    expect((secretResults[0].properties as Record<string, unknown>).fingerprintStability).toBe(
      'positional'
    );
  });

  it('omits partialFingerprints entirely when the product mints none', () => {
    const blocked = normalizeIntentGuard(
      {
        status: 'blocked',
        exitCode: 1,
        reasons: ['not frozen'],
        contractFound: true,
        contractFrozen: false,
      },
      '1.2.0'
    );
    const log2 = sarif(
      result([outcome({ role: 'intent', product: 'intent-guard', findings: blocked.findings })])
    );
    const entry = (log2.runs[0].results as Array<Record<string, unknown>>)[0];
    expect(entry).not.toHaveProperty('partialFingerprints');
  });
});

describe('an advisory-capped constraint finding in SARIF (issue #34)', () => {
  // intent-guard 1.6.0 caps a prose-sourced constraint finding at advisory:
  // it never raises the gate's own exit code, but this run still blocks
  // (drift.action soft_block, 71/100) because of an unrelated scope_creep
  // finding. Before the fix both findings inherited driftBlocks and the
  // capped one rendered as a blocking high-severity error, which is exactly
  // the false-positive noise the cap exists to remove.
  const log = sarif(
    result([
      outcome({
        role: 'intent',
        product: 'intent-guard',
        productVersion: '1.7.0',
        findings: intentGuardAdvisoryCapped.findings,
      }),
    ])
  );
  const results = log.runs[0].results as Array<Record<string, unknown>>;
  const capped = results.find((entry) => entry.ruleId === 'intent-guard/drift.constraint_violation');
  const uncapped = results.find((entry) => entry.ruleId === 'intent-guard/drift.scope_creep');

  it('renders the capped finding as non-blocking, unlike the run it belongs to', () => {
    expect((capped?.properties as Record<string, unknown>).blocking).toBe(false);
  });

  it('renders it at note level rather than the run action-derived error level', () => {
    expect(capped?.level).toBe('note');
    expect((capped?.properties as Record<string, unknown>).severity).toBe('low');
  });

  it('still renders the uncapped scope_creep finding as blocking, at error level', () => {
    expect((uncapped?.properties as Record<string, unknown>).blocking).toBe(true);
    expect(uncapped?.level).toBe('error');
  });
});

describe('locations', () => {
  const log = sarif(THREE_GATES);
  const depResults = log.runs[0].results as Array<Record<string, unknown>>;
  const secretResults = log.runs[1].results as Array<Record<string, unknown>>;
  const intentResults = log.runs[2].results as Array<Record<string, unknown>>;

  it('gives a package finding a logical package location and its manifest', () => {
    expect(depResults[1].locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: 'package.json', uriBaseId: '%SRCROOT%' },
        },
        logicalLocations: [{ kind: 'package', fullyQualifiedName: 'lodahs' }],
      },
    ]);
  });

  it('gives a secret finding a region, with the 1-based column the envelope holds', () => {
    expect(secretResults[0].locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: 'src/config.js', uriBaseId: '%SRCROOT%' },
          region: { startLine: 2, startColumn: 23 },
        },
      },
    ]);
  });

  it('never emits a region for a finding with no known line', () => {
    const withRegion = JSON.stringify(depResults);
    expect(withRegion).not.toMatch(/startLine/);
  });

  it('emits one location per path for a path-list finding, with no region', () => {
    const budget = intentResults.find(
      (entry) => entry.ruleId === 'intent-guard/budget.max_files'
    ) as Record<string, unknown>;
    expect(budget.locations).toEqual([
      {
        physicalLocation: { artifactLocation: { uri: 'package.json', uriBaseId: '%SRCROOT%' } },
      },
      {
        physicalLocation: { artifactLocation: { uri: 'src/config.js', uriBaseId: '%SRCROOT%' } },
      },
    ]);
  });

  it('gives a drift finding a logical contract location, and the control file beside it', () => {
    // The logical location is the claim: this is about a contract category
    // and not about a line of anybody's file. The physical one is there
    // because a result with no location at all makes code scanning reject the
    // whole log, and the file it names is the one a reader would open.
    const drift = intentResults.find((entry) =>
      String(entry.ruleId).startsWith('intent-guard/drift.')
    ) as Record<string, unknown>;
    expect(drift.locations).toEqual([
      {
        logicalLocations: [{ kind: 'contract', fullyQualifiedName: 'undocumented_pivot' }],
        physicalLocation: {
          artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' },
        },
      },
    ]);
  });

  it('normalizes backslashes and a leading dot-slash to a relative reference', () => {
    const nested: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'x', manifest: '.\\packages\\app\\package.json' },
    };
    const log2 = sarif(result([outcome({ findings: [nested] })]));
    const location = (
      (log2.runs[0].results as Array<Record<string, unknown>>)[0].locations as Array<
        Record<string, Record<string, Record<string, unknown>>>
      >
    )[0];
    expect(location.physicalLocation.artifactLocation).toEqual({
      uri: 'packages/app/package.json',
      uriBaseId: '%SRCROOT%',
    });
  });

  it('does not put %SRCROOT% on an absolute path, since that path is not under it', () => {
    // One of the gates keeps a path absolute exactly when the file is
    // OUTSIDE the directory it scanned, so an absolute path is evidence the
    // file is not in the source root. Stripping the leading slash would
    // fabricate a source-root-relative path pointing at a different file,
    // and %SRCROOT% would then vouch for it.
    const posix: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'x', manifest: '/elsewhere/app/package.json' },
    };
    const windows: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'y', manifest: 'C:\\elsewhere\\app\\package.json' },
    };
    const log2 = sarif(result([outcome({ findings: [posix, windows] })]));
    const locations = (log2.runs[0].results as Array<Record<string, unknown>>).map(
      (entry) =>
        (entry.locations as Array<Record<string, Record<string, Record<string, unknown>>>>)[0]
          .physicalLocation.artifactLocation
    );
    expect(locations[0]).toEqual({ uri: 'file:///elsewhere/app/package.json' });
    expect(locations[1]).toEqual({ uri: 'file:///C%3A/elsewhere/app/package.json' });
    for (const location of locations) {
      expect(location).not.toHaveProperty('uriBaseId');
    }
  });

  it('drops the physical location for a path that escapes the source root', () => {
    const escaping: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'x', manifest: '../outside/package.json' },
    };
    const log2 = sarif(result([outcome({ findings: [escaping] })]));
    const entry = (log2.runs[0].results as Array<Record<string, unknown>>)[0];
    const locations = entry.locations as Array<Record<string, unknown>>;

    // Never "outside/package.json" under %SRCROOT%: that uri would point at a
    // file that is not the one the gate found, and %SRCROOT% would vouch for
    // it. The escaping path is not turned into a location; the fallback, the
    // policy file, is what the result is filed against instead.
    expect(locations[0].physicalLocation).toEqual({
      artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' },
    });
    // The package is still named.
    expect(locations[0].logicalLocations).toEqual([
      { kind: 'package', fullyQualifiedName: 'x' },
    ]);
    // And the path itself is not lost.
    expect((entry.properties as Record<string, unknown>).unresolvablePaths).toEqual([
      '../outside/package.json',
    ]);
  });

  it('catches a .. that only escapes after the segments cancel out', () => {
    const sneaky: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'x', manifest: 'a/../../outside/package.json' },
    };
    const log2 = sarif(result([outcome({ findings: [sneaky] })]));
    const entry = (log2.runs[0].results as Array<Record<string, unknown>>)[0];
    // The escaping path never becomes a uri; the fallback is what is there.
    expect(
      (entry.locations as Array<Record<string, Record<string, Record<string, unknown>>>>)[0]
        .physicalLocation.artifactLocation.uri
    ).toBe('.guardrails.yaml');
    expect((entry.properties as Record<string, unknown>).unresolvablePaths).toEqual([
      'a/../../outside/package.json',
    ]);
  });

  it('resolves an inner .. that stays inside the root', () => {
    const inner: Finding = {
      ...depGuard.findings[0],
      subject: { kind: 'package', name: 'x', manifest: 'packages/app/../lib/package.json' },
    };
    const log2 = sarif(result([outcome({ findings: [inner] })]));
    const location = (
      (log2.runs[0].results as Array<Record<string, unknown>>)[0].locations as Array<
        Record<string, Record<string, Record<string, unknown>>>
      >
    )[0];
    expect(location.physicalLocation.artifactLocation.uri).toBe('packages/lib/package.json');
  });

  it('drops the region of a secret finding whose file escapes the root', () => {
    const escaping: Finding = {
      ...vaultGuard.findings[0],
      subject: { kind: 'location', file: '../outside/config.js', line: 2, column: 23 },
    };
    const log2 = sarif(
      result([outcome({ role: 'secrets', product: 'vault-guard', findings: [escaping] })])
    );
    const entry = (log2.runs[0].results as Array<Record<string, unknown>>)[0];
    const location = (entry.locations as Array<Record<string, Record<string, unknown>>>)[0];

    // THE REGION IS THE PART THAT MUST NOT SURVIVE. Line 2 and column 24 of
    // the policy file is a different place from line 2 of the file the gate
    // scanned, and once uploaded the two are indistinguishable. So the
    // fallback carries the artifact and nothing else, and the path the gate
    // named is kept in the properties bag rather than turned into a uri.
    expect(location.physicalLocation).toEqual({
      artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' },
    });
    expect(location.physicalLocation).not.toHaveProperty('region');
    expect((entry.properties as Record<string, unknown>).unresolvablePaths).toEqual([
      '../outside/config.js',
    ]);
  });
});

describe('the umbrella own findings', () => {
  it('go in a run of their own rather than under a gate that never ran', () => {
    const missing = outcome({
      role: 'secrets',
      product: 'vault-guard',
      productVersion: null,
      exitCode: null,
      couldNotRun: { reason: 'binary-missing', detail: 'nothing found' },
      findings: [
        {
          schemaVersion: 1,
          product: 'conductor',
          productVersion: null,
          ruleId: 'conductor/gate-missing',
          severity: 'critical',
          severityIsDerived: true,
          blocking: true,
          message: 'no vault-guard binary',
          subject: { kind: 'none' },
          fingerprint: { value: 'abc', scope: 'conductor', stability: 'stable' },
          details: {},
        },
      ],
    });

    const log = sarif(result([missing]));

    // A gate that never ran has no tool version and no invocation to
    // report, so inventing a vault-guard run for it would put a tool name
    // and a missing version on something vault-guard never did.
    expect(log.runs).toHaveLength(1);
    const driver = (log.runs[0].tool as Record<string, Record<string, unknown>>).driver;
    expect(driver.name).toBe('conductor');
    expect(driver.version).toBe('0.1.0');
    expect((log.runs[0].results as Array<Record<string, unknown>>)[0].ruleId).toBe(
      'conductor/gate-missing'
    );
  });

  it('is filed against the policy file, because a missing binary is not somewhere in the tree', () => {
    const missing = outcome({
      couldNotRun: { reason: 'binary-missing', detail: 'x' },
      findings: [
        {
          schemaVersion: 1,
          product: 'conductor',
          productVersion: null,
          ruleId: 'conductor/gate-missing',
          severity: 'critical',
          severityIsDerived: true,
          blocking: true,
          message: 'missing',
          subject: { kind: 'none' },
          fingerprint: null,
          details: {},
        },
      ],
    });
    const log = sarif(result([missing]));
    // No invented location in the scanned tree, and no result without one
    // either: the policy file is where that gate is enabled, which is the
    // file somebody reading this alert has to open.
    expect((log.runs[0].results as Array<Record<string, unknown>>)[0].locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' },
        },
      },
    ]);
  });

  it('carries the umbrella own diagnostics as note-level results', () => {
    // A blocking-count mismatch means the umbrella and the gate disagree
    // about what blocked. That is exactly the signal a published report has
    // to carry: it says the report may be understating what the gate did.
    const withDiagnostic = result([
      outcome({
        findings: depGuard.findings,
        diagnostics: [
          {
            code: 'conductor/blocking-count-mismatch',
            message: 'dep-guard reported 1 blocking finding(s) but the umbrella reconstructed 2.',
          },
        ],
      }),
    ]);

    const log = sarif(withDiagnostic);
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );
    const entry = (umbrella?.results as Array<Record<string, unknown>>)[0];

    expect(entry.ruleId).toBe('conductor/blocking-count-mismatch');
    expect(entry.level).toBe('note');
    expect((entry.message as Record<string, string>).text).toMatch(/reconstructed 2/);
    // A diagnostic is not a finding: it does not block, and it names no
    // place in the scanned code, because it is about the run. It is still
    // filed against the policy file, since a result with no location makes
    // code scanning reject the whole log.
    expect((entry.properties as Record<string, unknown>).blocking).toBe(false);
    expect(entry.locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' },
        },
      },
    ]);
  });

  it('names the gate a diagnostic came from, since the run it lands in is not that gate', () => {
    const withDiagnostic = result([
      outcome({
        role: 'secrets',
        product: 'vault-guard',
        findings: [],
        diagnostics: [{ code: 'conductor/blocking-threshold-unknown', message: 'no threshold' }],
      }),
    ]);
    const log = sarif(withDiagnostic);
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );
    const entry = (umbrella?.results as Array<Record<string, unknown>>)[0];
    const details = (entry.properties as Record<string, Record<string, unknown>>).details;
    expect(details.role).toBe('secrets');
    expect(details.product).toBe('vault-guard');
  });

  it('keeps an unenforced gate results at their own level rather than downgrading them', () => {
    // A critical finding is critical whoever decided not to block on it.
    // Rewriting the level would put the umbrella's enforcement policy into
    // the field a code-scanning UI uses to describe the finding itself.
    const log = sarif(result([outcome({ enforce: false, findings: depGuard.findings })]));
    const gateRun = log.runs[0];
    const levels = (gateRun.results as Array<Record<string, unknown>>).map((entry) => entry.level);

    expect(levels).toContain('error');
    expect(levels).not.toContain('note');
  });

  it('keeps a gate that could not run an error-level result even when it is not enforced', () => {
    // enforce: false is about the exit code and nothing else. A gate that
    // could not run means a class of problem went unlooked-for on this
    // change whoever was enforcing it, so the result keeps its severity and
    // its error level; the gate-not-enforced notification beside it is what
    // records that the verdict never reached the exit code.
    const log = sarif(
      result([
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: null,
          exitCode: null,
          enforce: false,
          couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
          findings: [normalizeMissingGate('intent', 'intent-guard', ['intent-guard'])],
        }),
      ])
    );
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    ) as Record<string, unknown>;
    const entry = (umbrella.results as Array<Record<string, unknown>>).find(
      (candidate) => candidate.ruleId === 'conductor/gate-missing'
    ) as Record<string, unknown>;

    expect(entry.level).toBe('error');
    expect((entry.properties as Record<string, unknown>).severity).toBe('critical');
    expect(
      notificationsOf(log).map((item) => (item.descriptor as Record<string, unknown>).id)
    ).toContain('conductor/gate-not-enforced');
  });

  it('marks the gate own run as unenforced, and an enforced one as enforced', () => {
    const unenforced = sarif(result([outcome({ enforce: false, findings: depGuard.findings })]));
    const enforced = sarif(result([outcome({ findings: depGuard.findings })]));

    // Always present, so an absent property never has to be read as either
    // answer.
    expect((unenforced.runs[0].properties as Record<string, unknown>).enforced).toBe(false);
    expect((enforced.runs[0].properties as Record<string, unknown>).enforced).toBe(true);
  });

  it('records which stage the gate ran at, beside whether it was enforced', () => {
    // A log from a commit-stage run and one from a ci run are otherwise
    // indistinguishable for a gate that appears in both, and a consumer
    // comparing two uploads cannot tell a narrower run from a full one.
    const log = sarif(
      result([outcome({ stage: 'push', findings: depGuard.findings })])
    );
    expect(log.runs[0].properties).toEqual({ enforced: true, stage: 'push' });
  });

  it('carries the vulnerabilities lockfile fact into the osv-scanner run properties (issue #72)', () => {
    const log = sarif(fiveGateResult());
    const osv = log.runs.find((r) => (r.tool as Record<string, Record<string, unknown>>).driver.name === 'osv-scanner');
    const details = (osv?.properties as Record<string, Record<string, unknown>>).details;
    expect(details.lockfiles).toBe('1 (package-lock.json)');
    expect(details['sources-with-findings']).toBe(1);
  });

  it('carries dep-guard\'s online reporting into that gate own run properties (issue #72)', () => {
    const raw = JSON.parse(JSON.stringify(fixture('dep-guard-0.2.0-clean.json'))) as {
      run: Record<string, unknown>;
    };
    raw.run.online = { enabled: true, lookupsAttempted: 5, lookupsSkippedByDeadline: 2 };
    const online = normalizeDepGuard(raw, '0.2.0', false);
    const log = sarif(result([outcome({ run: online.run, findings: [] })]));
    const details = (log.runs[0].properties as Record<string, Record<string, unknown>>).details;
    expect(details.online).toBe(true);
    expect(details.lookups).toBe(5);
    expect(details['skipped-by-deadline']).toBe(2);
  });

  it('pins the full non-empty run.details bag a real gate publishes into SARIF, not only the two new facts (issue #72 fix round)', () => {
    // The strict properties assertions elsewhere in this file (e.g. "records
    // which stage the gate ran at") pass on an empty details bag by
    // construction; this one uses a real captured vault-guard run, so it
    // pins that the WHOLE bag -- including ignoredReported, which the text
    // report deliberately hides from its own facts line -- reaches SARIF
    // verbatim, not just the vulnerabilities and dependencies facts added
    // for issue #72.
    const log = sarif(
      result([
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          productVersion: '1.4.2',
          run: vaultGuard.run,
          findings: [],
        }),
      ])
    );
    const vg = log.runs.find((r) => (r.tool as Record<string, Record<string, unknown>>).driver.name === 'vault-guard');
    expect(vg?.properties).toEqual({
      enforced: true,
      stage: 'commit',
      // placeholderSkips is null here: the captured run is vault-guard
      // 1.4.2, older than the 1.13.4 that first reports the count.
      // The suppression counts are null for the same reason (issue 142).
      details: {
        filesScanned: 2,
        patternsActive: 59,
        placeholderSkips: null,
        ignoredReported: false,
        suppressions: { baseline: null, inline: null, ignoredFiles: null },
      },
    });
  });

  it('also names an unenforced gate in the umbrella run, where a gate with no run still fits', () => {
    const log = sarif(result([outcome({ enforce: false, findings: depGuard.findings })]));
    const entry = notificationsOf(log).find(
      (candidate) =>
        (candidate.descriptor as Record<string, unknown>).id === 'conductor/gate-not-enforced'
    );

    expect(entry).toBeDefined();
    expect(entry?.level).toBe('note');
    const details = (entry?.properties as Record<string, Record<string, unknown>>).details;
    expect(details.role).toBe('dependencies');
    expect(details.product).toBe('dep-guard');
  });

  it('keeps saying a gate is unenforced when it could not run and so has no run of its own', () => {
    // The case the run-level property alone cannot carry, and the one where
    // it matters most: exit 0 with a gate that verified nothing.
    const missing = outcome({
      role: 'intent',
      product: 'intent-guard',
      productVersion: null,
      exitCode: null,
      enforce: false,
      couldNotRun: { reason: 'binary-missing', detail: 'no intent-guard binary on PATH' },
      findings: [
        {
          schemaVersion: 1,
          product: 'conductor',
          productVersion: null,
          ruleId: 'conductor/gate-missing',
          severity: 'high',
          severityIsDerived: true,
          blocking: true,
          message: 'the intent gate is enabled but no intent-guard binary was found',
          subject: { kind: 'none' },
          fingerprint: null,
          details: {},
        } satisfies Finding,
      ],
    });

    const log = sarif(result([missing]));

    expect(
      log.runs.map((run) => (run.tool as Record<string, Record<string, unknown>>).driver.name)
    ).toEqual(['conductor']);
    expect(
      notificationsOf(log).map((entry) => (entry.descriptor as Record<string, unknown>).id)
    ).toContain('conductor/gate-not-enforced');
    // And the gate that could not run is still an ALERT, in the same log.
    expect((log.runs[0].results as Array<Record<string, unknown>>).map((e) => e.ruleId)).toContain(
      'conductor/gate-missing'
    );
  });

  it('records a stage-deferred gate as a notification in the umbrella run, with no run of its own', () => {
    // Same rule as a gate that could not run: the gate produced no tool
    // output, so putting its name on a SARIF run would attribute an empty
    // run to a tool that never executed. The umbrella is the honest owner
    // of a statement about a gate that did not run.
    const log = sarif(
      result([outcome({ exitCode: 0, findings: [] })], [
        { role: 'intent', product: 'intent-guard', stage: 'ci' },
      ])
    );

    expect(
      log.runs.map((run) => (run.tool as Record<string, Record<string, unknown>>).driver.name)
    ).toEqual(['dep-guard', 'conductor']);

    const entry = notificationsOf(log)[0];
    expect((entry.descriptor as Record<string, unknown>).id).toBe('conductor/gate-deferred');
    expect(entry.level).toBe('note');
    expect(entry).not.toHaveProperty('locations');

    const details = (entry.properties as Record<string, Record<string, unknown>>).details;
    expect(details.role).toBe('intent');
    expect(details.product).toBe('intent-guard');
    expect(details.stage).toBe('ci');
  });

  it('emits no umbrella run at all when nothing was deferred and nothing went wrong', () => {
    const log = sarif(result([outcome({ exitCode: 0, findings: [] })]));
    expect(
      log.runs.map((run) => (run.tool as Record<string, Record<string, unknown>>).driver.name)
    ).toEqual(['dep-guard']);
  });

  it('still emits a gate run for a gate that ran and found nothing', () => {
    const log = sarif(result([outcome({ exitCode: 0, findings: [] })]));
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0].results).toEqual([]);
  });
});

/**
 * The two exported helpers, exercised directly.
 *
 * They are exported so these rules can be read one at a time rather than only
 * through a whole rendered log, and until now nothing imported either of them,
 * so the comment saying so promised a test that did not exist. A path rule is
 * exactly the kind of thing worth pinning here: a wrong uri is
 * indistinguishable from a right one once the log is uploaded, and a rendered
 * log only ever exercises whichever spellings the fixtures happen to contain.
 */
describe('placing one path in a SARIF log', () => {
  it('keeps a path inside the root relative, for %SRCROOT%', () => {
    expect(placeArtifact('src/index.ts')).toEqual({ placement: 'in-root', uri: 'src/index.ts' });
  });

  it('forward-slashes a Windows-spelled relative path', () => {
    expect(placeArtifact('src\\deep\\index.ts')).toEqual({
      placement: 'in-root',
      uri: 'src/deep/index.ts',
    });
  });

  it('strips a leading ./, which names the same file', () => {
    expect(placeArtifact('./src/index.ts')).toEqual({ placement: 'in-root', uri: 'src/index.ts' });
  });

  it('calls an absolute path elsewhere, rather than stripping the slash off it', () => {
    // Stripping the leading slash fabricates a source-root-relative path that
    // points at a different file, and %SRCROOT% then vouches for it. One of
    // the gates keeps a path absolute exactly when the file is OUTSIDE the
    // directory it scanned, so an absolute path is positive evidence against
    // the claim %SRCROOT% would make.
    expect(placeArtifact('/etc/hosts')).toEqual({
      placement: 'outside-root',
      uri: 'file:///etc/hosts',
    });
  });

  it('treats a Windows drive prefix as absolute too', () => {
    expect(placeArtifact('C:\\Users\\dev\\secrets.txt')).toEqual({
      placement: 'outside-root',
      uri: 'file:///C%3A/Users/dev/secrets.txt',
    });
  });

  it('encodes each segment of an absolute path, keeping the separators', () => {
    // A path can legitimately hold a space or a hash and neither is legal raw
    // in a uri, but encoding the separators too would collapse the path into
    // one opaque segment.
    const placed = placeArtifact('/tmp/my notes/a#b.txt');
    expect(placed).toEqual({ placement: 'outside-root', uri: 'file:///tmp/my%20notes/a%23b.txt' });
  });

  it('refuses to place a path that escapes the root', () => {
    expect(placeArtifact('../outside.txt')).toEqual({ placement: 'unresolvable' });
  });

  it('refuses one that only escapes after normalizing, not just one that starts with ..', () => {
    // "a/../../b" escapes too, and only the second .. is visible without
    // resolving the path first.
    expect(placeArtifact('a/../../b')).toEqual({ placement: 'unresolvable' });
  });

  it('refuses a path that normalizes away to nothing', () => {
    expect(placeArtifact('.')).toEqual({ placement: 'unresolvable' });
    expect(placeArtifact('a/..')).toEqual({ placement: 'unresolvable' });
  });

  it('keeps a path that walks up and back down inside the root', () => {
    expect(placeArtifact('src/../lib/index.ts')).toEqual({
      placement: 'in-root',
      uri: 'lib/index.ts',
    });
  });
});

describe('the partialFingerprints key', () => {
  it('names the product and a version, so a later change to the inputs ships as v2', () => {
    // Hashing a product's own fingerprint together with anything would mint a
    // second identity that moves when the first does not, and every alert
    // would resurface on the next scan. The version is what lets a consumer
    // tell two generations of inputs apart instead of silently comparing
    // hashes of different things.
    expect(fingerprintKey('dep-guard')).toBe('dep-guard/v1');
    expect(fingerprintKey('conductor')).toBe('conductor/v1');
  });
});

/**
 * The published log has to carry the gate's own words, not only the
 * umbrella's.
 *
 * A gate that could not run gets no SARIF run of its own, by the rule at the
 * top of output-sarif.ts, so the umbrella's `conductor/gate-failed` result is
 * the only place in the whole log where anything about that failure can be
 * written. Before this it said "the gate exited 2, which it uses for could
 * not run" and nothing else, in both `message.text` and
 * `properties.details.detail`, while the text report beside it printed the
 * gate's actual line. A reader with only the log could not learn what was
 * wrong.
 */
describe("a failing gate's own error in the published log", () => {
  const LINE = 'dep-guard: pnpm-lock.yaml: not valid YAML (lockfile-parse)';

  function gateFailedResult(stderr: string | null): Record<string, unknown> {
    const log = sarif(
      result([
        outcome({
          exitCode: 2,
          stderr: stderr ?? '',
          couldNotRun: {
            reason: 'gate-error',
            detail: 'the gate exited 2, which it uses for "could not run".',
          },
          findings: [
            normalizeFailedGate(
              'dependencies',
              'dep-guard',
              'the gate exited 2, which it uses for "could not run".',
              stderr
            ),
          ],
        }),
      ])
    );
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );
    return (umbrella?.results as Array<Record<string, unknown>>)[0];
  }

  it("puts the child's line in message.text, after the umbrella's own sentence", () => {
    const entry = gateFailedResult(LINE);

    const text = String((entry.message as Record<string, unknown>).text);
    expect(text).toContain(LINE);
    expect(text.indexOf('exited 2')).toBeLessThan(text.indexOf(LINE));
  });

  it('puts it in properties.details as its own field, beside the generic detail', () => {
    const entry = gateFailedResult(LINE);

    const properties = entry.properties as Record<string, Record<string, unknown>>;
    expect(properties.details.stderr).toBe(LINE);
    expect(String(properties.details.detail)).toMatch(/exited 2/);
  });

  it('leaves the result exactly as it was when the gate said nothing', () => {
    const entry = gateFailedResult(null);

    const properties = entry.properties as Record<string, Record<string, unknown>>;
    expect(properties.details.stderr).toBeNull();
    expect(String((entry.message as Record<string, unknown>).text)).toBe(
      'The "dependencies" gate did not complete: the gate exited 2, which it uses for ' +
        '"could not run". Nothing was verified by this gate.'
    );
  });

  it('is still a result at error level rather than a notification', () => {
    // The carry must not move where the statement lives. gate-failed stays a
    // result because a class of problem went unlooked-for on this change.
    const entry = gateFailedResult(LINE);

    expect(entry.ruleId).toBe('conductor/gate-failed');
    expect(entry.level).toBe('error');
  });
});

/**
 * Every result carries at least one location.
 *
 * GitHub code scanning rejects a whole uploaded log with
 * "locationFromSarifResult: expected at least one location" when any single
 * result has none, so one location-less result loses the entire report. Every
 * main-branch run of a sibling repository's guardrails job was annotated with
 * exactly that, and running the umbrella against that checkout found the
 * offender: `intent-guard/gate-blocked`, whose subject is `none`, rendered
 * with no `locations` key at all.
 *
 * The subjects that produced no location were `none` (every umbrella
 * gate-missing, gate-failed and gate-output-unparseable finding, both
 * normalization diagnostics, and intent-guard's gate-blocked), `paths` with
 * nothing placeable in it (a budget violation whose `matched` list is empty),
 * and `location` whose file escapes the source root. A `contract` subject had
 * a logical location and no physical one, which is not what a consumer
 * resolving a location looks for either.
 */
describe('every result has a location, because a log with one that does not is rejected whole', () => {
  /** A budget violation with no matched paths: a `paths` subject that places nothing. */
  const EMPTY_PATHS = normalizeIntentGuard(
    {
      status: 'blocked',
      exitCode: 1,
      reasons: ['Budget hard_block: new dependency added'],
      contractFound: true,
      contractFrozen: true,
      budget: {
        action: 'hard_block',
        violations: [
          {
            rule: 'allow_new_dependencies',
            severity: 'hard_block',
            message: 'A new dependency was added and the contract forbids it.',
            matched: [],
            fingerprint: 'a1b2c3',
          },
        ],
      },
    },
    '1.4.0'
  );

  /** A gate-state block: the `none` subject that actually broke the upload. */
  const GATE_BLOCKED = normalizeIntentGuard(
    {
      status: 'blocked',
      exitCode: 1,
      reasons: ['Intent contract exists but is not frozen by user.'],
      contractFound: true,
      contractFrozen: false,
    },
    '1.4.0'
  );

  const EVERY_SHAPE = result([
    outcome({ role: 'dependencies', product: 'dep-guard', findings: depGuard.findings }),
    outcome({
      role: 'secrets',
      product: 'vault-guard',
      productVersion: '1.4.2',
      findings: vaultGuard.findings,
    }),
    outcome({
      role: 'intent',
      product: 'intent-guard',
      productVersion: '1.4.0',
      findings: [
        ...intentGuard.findings,
        ...EMPTY_PATHS.findings,
        ...GATE_BLOCKED.findings,
        normalizeMissingGate('intent', 'intent-guard', ['intent-guard']),
      ],
      diagnostics: [{ code: 'conductor/blocking-count-mismatch', message: 'they disagree' }],
    }),
  ]);

  function everyResult(log: { runs: Array<Record<string, unknown>> }): Array<
    Record<string, unknown>
  > {
    return log.runs.flatMap((run) => run.results as Array<Record<string, unknown>>);
  }

  it('gives every result in a log a non-empty locations array', () => {
    const results = everyResult(sarif(EVERY_SHAPE));

    expect(results.length).toBeGreaterThan(5);
    const withoutLocation = results
      .filter((entry) => !Array.isArray(entry.locations) || (entry.locations as unknown[]).length === 0)
      .map((entry) => entry.ruleId);
    expect(withoutLocation).toEqual([]);
  });

  it('gives every location an artifact a consumer can resolve', () => {
    const locations = everyResult(sarif(EVERY_SHAPE)).flatMap(
      (entry) => entry.locations as Array<Record<string, unknown>>
    );

    for (const location of locations) {
      const physical = location.physicalLocation as
        | { artifactLocation?: { uri?: string } }
        | undefined;
      expect(typeof physical?.artifactLocation?.uri).toBe('string');
    }
  });

  it("falls back to the policy file, which is where the gate that produced the result is enabled", () => {
    const umbrella = sarif(EVERY_SHAPE).runs.find(
      (run) => ((run.tool as Record<string, Record<string, unknown>>).driver.name) === 'conductor'
    ) as Record<string, unknown>;
    const results = umbrella.results as Array<Record<string, unknown>>;

    expect(results.length).toBeGreaterThan(0);
    for (const entry of results) {
      expect(entry.locations).toEqual([
        { physicalLocation: { artifactLocation: { uri: '.guardrails.yaml', uriBaseId: '%SRCROOT%' } } },
      ]);
    }
  });

  it('files a self-approval refusal against the contract on a plain native run', () => {
    // The branch below is documented and was unreachable in the shape it
    // matters most: on a run with no PREPARATION, `gate.intent` was undefined
    // even though the repository has a frozen contract the child reads, so a
    // contract-state result was filed against the policy file. runAll now
    // records the contract for that case too.
    const withContract = result([
      outcome({
        role: 'intent',
        product: 'intent-guard',
        productVersion: '1.4.0',
        findings: GATE_BLOCKED.findings,
        intent: {
          contractSource: { kind: 'native', path: '.intent-guard/intent-contract.yaml' },
          baseRef: null,
        },
      }),
    ]);

    const entry = (sarif(withContract).runs[0].results as Array<Record<string, unknown>>)[0];
    expect(entry.locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: {
            uri: '.intent-guard/intent-contract.yaml',
            uriBaseId: '%SRCROOT%',
          },
        },
      },
    ]);
  });

  it("uses the intent gate's own contract file when the run says which one it read", () => {
    // A result about the contract belongs on the contract, not on the policy
    // file, and the run already carries which of the two state directories
    // answered.
    const withContract = result([
      outcome({
        role: 'intent',
        product: 'intent-guard',
        productVersion: '1.4.0',
        findings: GATE_BLOCKED.findings,
        intent: {
          contractSource: { kind: 'native', path: '.intent-guard/intent-contract.yaml' },
          baseRef: 'origin/main',
        },
      }),
    ]);

    const entry = (sarif(withContract).runs[0].results as Array<Record<string, unknown>>)[0];
    expect(entry.locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: {
            uri: '.intent-guard/intent-contract.yaml',
            uriBaseId: '%SRCROOT%',
          },
        },
      },
    ]);
  });

  it('keeps a logical location it already had and adds the physical one beside it', () => {
    // The drift findings carry a `contract` subject: a logical location and,
    // before this, nothing physical. Losing the logical one to gain a
    // physical one would drop the category a consumer groups on.
    const driftResults = (
      sarif(EVERY_SHAPE).runs.find(
        (run) => ((run.tool as Record<string, Record<string, unknown>>).driver.name) === 'intent-guard'
      )?.results as Array<Record<string, unknown>>
    ).filter((entry) => String(entry.ruleId).startsWith('intent-guard/drift.'));

    expect(driftResults.length).toBeGreaterThan(0);
    for (const entry of driftResults) {
      const location = (entry.locations as Array<Record<string, unknown>>)[0];
      expect(location.logicalLocations).toBeDefined();
      expect(location.physicalLocation).toBeDefined();
    }
  });

  it('leaves a result that named a real file pointing at that file', () => {
    // The fallback must not overwrite a location the gate actually gave, or
    // every secret in the log would point at the policy file.
    const secrets = sarif(EVERY_SHAPE).runs.find(
      (run) => ((run.tool as Record<string, Record<string, unknown>>).driver.name) === 'vault-guard'
    )?.results as Array<Record<string, unknown>>;

    const location = (secrets[0].locations as Array<Record<string, unknown>>)[0];
    const physical = location.physicalLocation as { artifactLocation: { uri: string } };
    expect(physical.artifactLocation.uri).not.toBe('.guardrails.yaml');
    expect(physical.artifactLocation.uri).toMatch(/\./);
  });
});

/**
 * Pull-request mode in the published log.
 *
 * Both statements here are NOTIFICATIONS by the rule at the top of
 * output-sarif.ts, and neither is a close call once the rule is applied. A
 * proposed control change is a statement about configuration: nothing went
 * wrong, the proposal did not take effect, and it stays true of every push to
 * the branch until it merges, so as a result it would be a fingerprint-less
 * alert reappearing on every run. A gate that could not be put into
 * pull-request mode is a statement about coverage in the same shape: it is
 * true because an older gate is installed, and stays true until somebody
 * upgrades.
 */
describe('pull-request mode in the SARIF log', () => {
  function pullRequestLog(overrides: Partial<RunResult>) {
    return sarif({
      ...result([outcome({ exitCode: 0, findings: [] })]),
      trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
      proposals: [
        { product: 'conductor', role: null, line: 'policy changed in this pull request' },
        {
          product: 'intent-guard',
          role: 'intent',
          line: 'contract changed in this pull request',
        },
      ],
      ...overrides,
    });
  }

  it('emits one notification per proposed control change, and no result', () => {
    const log = pullRequestLog({});
    const proposed = notificationsOf(log).filter(
      (entry) =>
        (entry.descriptor as Record<string, unknown>).id === 'conductor/control-change-proposed'
    );

    expect(proposed).toHaveLength(2);
    expect(umbrellaResultIds(log)).not.toContain('conductor/control-change-proposed');
  });

  it('keeps them at note level and names the gate that raised each', () => {
    const proposed = notificationsOf(pullRequestLog({})).filter(
      (entry) =>
        (entry.descriptor as Record<string, unknown>).id === 'conductor/control-change-proposed'
    );

    expect(proposed.map((entry) => entry.level)).toEqual(['note', 'note']);
    const details = proposed.map(
      (entry) => (entry.properties as Record<string, Record<string, unknown>>).details
    );
    expect(details[0]).toEqual({
      product: 'conductor',
      role: null,
      proposal: 'policy changed in this pull request',
      ref: 'origin/main',
    });
    expect(details[1].product).toBe('intent-guard');
    expect(details[1].role).toBe('intent');
  });

  it('says in the message that the proposal did NOT take effect', () => {
    const first = notificationsOf(pullRequestLog({})).find(
      (entry) =>
        (entry.descriptor as Record<string, unknown>).id === 'conductor/control-change-proposed'
    );

    expect(String((first?.message as Record<string, unknown>).text)).toMatch(
      /did NOT take effect for this run/
    );
    expect(String((first?.message as Record<string, unknown>).text)).toMatch(/origin\/main/);
  });

  it('declares the descriptor beside the rules, so the reference resolves', () => {
    const umbrella = pullRequestLog({}).runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );
    const declared = (
      (umbrella?.tool as Record<string, Record<string, unknown>>).driver.notifications as Array<
        Record<string, unknown>
      >
    ).map((entry) => entry.id);

    expect(declared).toContain('conductor/control-change-proposed');
  });

  it('puts the ref on the umbrella run, so an ordinary run is distinguishable', () => {
    const umbrella = pullRequestLog({}).runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );

    expect((umbrella?.properties as Record<string, unknown>).trustBase).toEqual({
      ref: 'origin/main',
      policyChanged: true,
      refusal: null,
    });
  });

  it('emits a notification for a gate that was NOT put into pull-request mode', () => {
    const log = pullRequestLog({
      proposals: [],
      gates: [
        outcome({
          role: 'intent',
          product: 'intent-guard',
          productVersion: '1.8.1',
          exitCode: 0,
          trustBase: {
            ref: 'origin/main',
            withheld: 'the intent gate is running against a contract imported for this run.',
            refused: null,
            proposals: [],
          },
        }),
      ],
    });

    const withheld = notificationsOf(log).find(
      (entry) =>
        (entry.descriptor as Record<string, unknown>).id === 'conductor/trust-base-not-passed'
    );

    expect(withheld).toBeDefined();
    expect(String((withheld?.message as Record<string, unknown>).text)).toMatch(
      /did NOT run in pull-request mode: it was not handed --trust-base origin\/main\. the intent gate/
    );
    const details = (withheld?.properties as Record<string, Record<string, unknown>>).details;
    expect(details.product).toBe('intent-guard');
    expect(details.productVersion).toBe('1.8.1');
    expect(details.ref).toBe('origin/main');
  });

  it('says nothing about any of it on an ordinary run', () => {
    const ids = notificationsOf(sarif(THREE_GATES)).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );

    expect(ids).not.toContain('conductor/control-change-proposed');
    expect(ids).not.toContain('conductor/trust-base-not-passed');
  });
});

/**
 * A refused trust base always produces a log, whatever the inventory holds.
 *
 * `{"runs": []}` was the output for the worst run this tool can have: the
 * base ref could not be read, so nothing was checked, and with an inventory
 * naming no gate there were neither findings nor notifications to earn the
 * umbrella's run. An empty log uploads cleanly and says nothing, which is
 * indistinguishable from a repository nobody scanned. Reachable on the
 * default actions/checkout, which fetches depth 1.
 */
describe('a refused trust base in the SARIF log', () => {
  const REFUSAL =
    'cannot read the policy from base ref "origin/main": it does not resolve to a commit ' +
    'in this repository. Nothing was checked.';

  function refused(gates: GateOutcome[] = []) {
    return sarif({
      ...result(gates),
      exitCode: 2,
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: REFUSAL },
      proposals: [],
    });
  }

  it('writes the umbrella run even when there is no gate and no finding', () => {
    const log = refused();

    expect(log.runs).toHaveLength(1);
    expect((log.runs[0].tool as Record<string, Record<string, unknown>>).driver.name).toBe(
      'conductor'
    );
  });

  it('carries a conductor/trust-base-refused notification naming the ref', () => {
    const refusal = notificationsOf(refused()).find(
      (entry) => (entry.descriptor as Record<string, unknown>).id === 'conductor/trust-base-refused'
    );

    expect(refusal).toBeDefined();
    expect(String((refusal?.message as Record<string, unknown>).text)).toMatch(
      /does not resolve to a commit/
    );
    const details = (refusal?.properties as Record<string, Record<string, unknown>>).details;
    expect(details.ref).toBe('origin/main');
  });

  it('raises it at error level, unlike every other notification here', () => {
    // Every other notification in this file is a statement about coverage and
    // is note level on purpose. This one says nothing was checked at all,
    // which is not tool status: it is the run failing closed.
    const notifications = notificationsOf(refused());
    const refusal = notifications.find(
      (entry) => (entry.descriptor as Record<string, unknown>).id === 'conductor/trust-base-refused'
    );

    expect(refusal?.level).toBe('error');
  });

  it('says the analysis did not complete', () => {
    const invocations = refused().runs[0].invocations as Array<Record<string, unknown>>;

    expect(invocations[0].executionSuccessful).toBe(false);
  });

  it('keeps the could-not-run results for whatever gates the inventory named', () => {
    const log = refused([
      outcome({
        role: 'secrets',
        product: 'vault-guard',
        exitCode: null,
        couldNotRun: { reason: 'preparation-failed', detail: REFUSAL },
        findings: [normalizeFailedGate('secrets', 'vault-guard', REFUSAL)],
      }),
    ]);

    expect(umbrellaResultIds(log)).toContain('conductor/gate-failed');
  });

  it('says nothing of the kind on a run that was not refused', () => {
    const ids = notificationsOf(sarif(THREE_GATES)).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );

    expect(ids).not.toContain('conductor/trust-base-refused');
  });
});

/**
 * The skipped node_modules candidate, as one notification.
 *
 * A NOTE and a NOTIFICATION, by the discriminator in this file: nothing went
 * wrong, nobody's code is at fault, and the fact is true of the repository's
 * install layout rather than of this change. It says how the gate that ran was
 * found, which is a coverage statement in the same shape as the withheld one.
 */
describe('the node_modules candidate a pull-request run skipped', () => {
  function skippedRun(gates: GateOutcome[]): RunResult {
    return {
      ...result(gates),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
    };
  }

  const skipped = notificationsOf(
    sarif(
      skippedRun([
        outcome({ nodeModulesSkipped: 'node_modules/.bin/dep-guard' } as Partial<GateOutcome>),
        outcome({
          role: 'secrets',
          product: 'vault-guard',
          nodeModulesSkipped: 'node_modules/.bin/vault-guard',
        } as Partial<GateOutcome>),
      ])
    )
  ).filter((entry) => (entry.descriptor as Record<string, unknown>).id === 'conductor/node-modules-skipped');

  it('raises exactly one, however many gates were skipped', () => {
    expect(skipped).toHaveLength(1);
  });

  it('is a note, because nothing went wrong', () => {
    expect(skipped[0]?.level).toBe('note');
  });

  it('names every gate and the path each one declined, in the details', () => {
    const details = (skipped[0]?.properties as Record<string, Record<string, unknown>>).details;

    expect(details.ref).toBe('origin/main');
    expect(details.skipped).toEqual([
      { role: 'dependencies', product: 'dep-guard', path: 'node_modules/.bin/dep-guard' },
      { role: 'secrets', product: 'vault-guard', path: 'node_modules/.bin/vault-guard' },
    ]);
  });

  it('says nothing when no candidate was there to skip', () => {
    const ids = notificationsOf(sarif(skippedRun([outcome({})]))).map(
      (entry) => (entry.descriptor as Record<string, unknown>).id
    );

    expect(ids).not.toContain('conductor/node-modules-skipped');
  });
});

describe('a gate that could not run says nothing about proposals in the SARIF log', () => {
  it('emits no control-change notification and no statement that none were proposed', () => {
    const failed = outcome({
      role: 'secrets',
      product: 'vault-guard',
      exitCode: 2,
      couldNotRun: { reason: 'gate-error', detail: 'the gate exited 2, which it uses for "could not run".' },
      findings: [normalizeFailedGate('secrets', 'vault-guard', 'the gate exited 2')],
      trustBase: { ref: 'origin/main', withheld: null, refused: null, proposals: [] },
    });
    const run = {
      ...result([failed]),
      trustBase: { ref: 'origin/main', policyChanged: false, refusal: null },
      exitCode: 2,
    };

    const text = renderSarif(run, '0.8.0');

    expect(text).not.toContain('conductor/control-change-proposed');
    expect(text).not.toMatch(/none proposed|no control change|0 control change/i);
  });
});

describe('policy changes in the SARIF log', () => {
  it('carries only the rendered per-key policy change lines under policyChanges', () => {
    const log = sarif({
      ...result([outcome({ exitCode: 0, findings: [] })]),
      proposals: [
        { product: 'conductor', role: null, line: 'policy: gates.dependencies.enabled true -> false' },
      ],
      trustBase: {
        ref: 'origin/main',
        policyChanged: true,
        refusal: null,
        policyChanges: [
          { role: 'dependencies', key: 'enabled', old: true, new: false },
          { role: 'dependencies', key: 'options.x', old: undefined, new: 'a\u202eb' },
        ],
      },
    });
    const umbrella = log.runs.find(
      (run) => (run.tool as Record<string, Record<string, unknown>>).driver.name === 'conductor'
    );

    expect((umbrella?.properties as Record<string, unknown>).trustBase).toEqual({
      ref: 'origin/main',
      policyChanged: true,
      refusal: null,
      policyChanges: [
        'policy: gates.dependencies.enabled true -> false',
        'policy: gates.dependencies.options.x (absent) -> "a\\u202eb"',
      ],
    });
  });
});

describe('the preview under the proposed rules in the SARIF log', () => {
  const PR_FIELDS: Partial<RunResult> = {
    trustBase: { ref: 'origin/main', policyChanged: true, refusal: null },
    proposals: [{ product: 'conductor', role: null, line: 'policy: gates.secrets.enabled false -> true' }],
  };
  const BLOCKING_PR_RESULT: RunResult = {
    ...result([outcome({ findings: depGuard.findings })]),
    ...PR_FIELDS,
    exitCode: 1,
  };
  const CLEAN_PR_RESULT: RunResult = {
    ...result([outcome({ exitCode: 0, findings: [] })]),
    ...PR_FIELDS,
    exitCode: 0,
  };

  function previewOf(gate: GateOutcome): RunPreview {
    return { gates: [gate], findings: gate.findings, skipped: [], deferred: [], overBudget: [], threw: null };
  }
  const ONE_BLOCKING_PREVIEW_GATE = previewOf(outcome({ findings: depGuard.findings }));
  const ONE_COULD_NOT_RUN_PREVIEW_GATE = previewOf(
    outcome({ exitCode: null, couldNotRun: { reason: 'gate-error', detail: 'it broke' } })
  );
  const PREVIEW_ID = 'conductor/preview-under-proposed-rules';

  it('a run with a preview renders SARIF whose runs, results and partialFingerprints deep-equal the same run without it, apart from umbrella notifications', () => {
    const plain = JSON.parse(renderSarif(BLOCKING_PR_RESULT, '9.9.9'));
    const shown = JSON.parse(renderSarif({ ...BLOCKING_PR_RESULT, preview: ONE_BLOCKING_PREVIEW_GATE }, '9.9.9'));
    // The notification and its declaration beside the rules, which is what
    // makes its descriptor reference resolve.
    const dropPreview = (log: any) => {
      for (const run of log.runs) {
        for (const invocation of run.invocations ?? []) {
          invocation.toolExecutionNotifications = (invocation.toolExecutionNotifications ?? []).filter(
            (n: any) => n.descriptor?.id !== PREVIEW_ID
          );
        }
        if (run.tool.driver.notifications !== undefined) {
          run.tool.driver.notifications = run.tool.driver.notifications.filter(
            (n: any) => n.id !== PREVIEW_ID
          );
        }
      }
      return log;
    };
    // On copies: dropPreview edits the log in place, and the notes are read from `shown` below.
    expect(dropPreview(structuredClone(shown))).toEqual(dropPreview(structuredClone(plain)));
    expect(shown.runs).toHaveLength(plain.runs.length);
    const notes = shown.runs
      .at(-1)
      .invocations[0].toolExecutionNotifications.filter((n: any) => n.descriptor?.id === PREVIEW_ID);
    expect(notes).toHaveLength(1);
    expect(notes[0].level).toBe('note');
    expect(shown.runs.at(-1).tool.driver.notifications.map((n: any) => n.id)).toContain(PREVIEW_ID);
    expect(notes[0].message.text).toBe(
      `Preview under the proposed rules, which does not affect the verdict: dependencies (dep-guard) ` +
        `findings (${depGuard.findings.length}, ${depGuard.findings.filter((f) => f.blocking).length} blocking), ` +
        `${depGuard.findings.length} finding(s).`
    );
  });

  it('a preview could-not-run leaves executionSuccessful and the exit code unchanged', () => {
    const result = { ...CLEAN_PR_RESULT, preview: ONE_COULD_NOT_RUN_PREVIEW_GATE };
    const umbrella = JSON.parse(renderSarif(result, '9.9.9')).runs.at(-1);
    expect(umbrella.invocations[0].executionSuccessful).toBe(true);
    expect(result.exitCode).toBe(CLEAN_PR_RESULT.exitCode);
  });

  it('never creates the umbrella run on its own', () => {
    const lone = { ...result([outcome({ exitCode: 0, findings: [] })]), exitCode: 0 };
    const plain = JSON.parse(renderSarif(lone, '9.9.9'));
    const shown = JSON.parse(renderSarif({ ...lone, preview: ONE_COULD_NOT_RUN_PREVIEW_GATE }, '9.9.9'));
    expect(shown).toEqual(plain);
  });

  it('a preview that throws while its notes are built leaves the log as it is without a preview', () => {
    // Pins the guardPreview wrapper in previewNotifications (audit 2026-10-27,
    // N2): made to rethrow, renderSarif throws here.
    const throwing = {
      ...ONE_BLOCKING_PREVIEW_GATE,
      get gates(): GateOutcome[] {
        throw new Error('boom');
      },
    } as RunPreview;
    const plain = JSON.parse(renderSarif(BLOCKING_PR_RESULT, '9.9.9'));
    const shown = JSON.parse(renderSarif({ ...BLOCKING_PR_RESULT, preview: throwing }, '9.9.9'));
    expect(shown).toEqual(plain);
  });

  it('escapes head-chosen non-ASCII text in a preview note (audit 2026-10-27, N3)', () => {
    const hostile = previewOf(
      outcome({ exitCode: null, couldNotRun: { reason: 'evil‮::error::x' as never, detail: 'd' } })
    );
    const shown = JSON.parse(renderSarif({ ...BLOCKING_PR_RESULT, preview: hostile }, '9.9.9'));
    const note = shown.runs
      .at(-1)
      .invocations[0].toolExecutionNotifications.find((n: any) => n.descriptor?.id === PREVIEW_ID);
    expect(note.message.text).not.toMatch(/[^\x20-\x7e]/);
    expect(note.message.text).toContain('\\u202e');
    expect(JSON.stringify(note)).not.toContain('‮');
  });
});

describe('coverage statements, continued', () => {
  it.each([
    ['a skipReason', { skipReason: 'no contract' }],
    ['no contract found', { contractFound: false }],
  ])('says no-contract for no intent gate that could not run, whatever its details hold: %s', (_label, details) => {
    const notified = (couldNotRun: GateOutcome['couldNotRun']): unknown[] =>
      notificationsOf(
        sarif(
          result([
            outcome({
              role: 'intent',
              product: 'intent-guard',
              exitCode: couldNotRun === null ? 0 : 2,
              couldNotRun,
              run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details },
            }),
          ])
        )
      ).map((entry) => (entry.descriptor as Record<string, unknown>).id);

    // The control: the same details on a gate that ran are the notification.
    expect(notified(null)).toContain('intent-guard/no-contract');
    expect(notified({ reason: 'gate-error', detail: 'it crashed' })).not.toContain('intent-guard/no-contract');
  });

  it('moves nothing-to-scan out of results, with the gate named and the sentence unchanged', () => {
    // True on every run until somebody adds a lockfile, so it is a statement
    // about coverage and not an alert.
    const message = 'osv-scanner read no lockfile, so nothing was scanned.';
    const log = sarif(
      result([
        outcome({
          role: 'vulnerabilities',
          product: 'osv-scanner',
          exitCode: 0,
          diagnostics: [{ code: 'conductor/nothing-to-scan', message }],
        }),
      ])
    );

    expect(umbrellaResultIds(log)).not.toContain('conductor/nothing-to-scan');
    const entry = notificationsOf(log).find(
      (candidate) => (candidate.descriptor as Record<string, unknown>).id === 'conductor/nothing-to-scan'
    ) as Record<string, unknown>;
    expect(entry.level).toBe('note');
    expect((entry.message as Record<string, unknown>).text).toBe(message);
    expect((entry.properties as { details: Record<string, unknown> }).details.role).toBe('vulnerabilities');
  });

  it('keeps every other gate diagnostic a result', () => {
    const log = sarif(
      result([
        outcome({ exitCode: 0, diagnostics: [{ code: 'conductor/lockfiles-empty', message: 'read no packages' }] }),
      ])
    );
    expect(umbrellaResultIds(log)).toContain('conductor/lockfiles-empty');
  });
});

/**
 * Issue 104: every gate run says whether its execution succeeded, a gate
 * that ran and failed gets its own run saying it did not, and a gate that
 * never ran still gets none.
 */
describe('per-gate execution status (issue 104)', () => {
  type Run = {
    tool: { driver: { name: string; notifications?: Array<{ id: string }> } };
    results: Array<Record<string, any>>;
    invocations?: Array<Record<string, any>>;
  };
  const runs = (runResult: RunResult): Run[] => sarif(runResult).runs as unknown as Run[];
  const named = (all: Run[], name: string): Run | undefined =>
    all.find((run) => run.tool.driver.name === name);

  const failedFinding = (ruleId: string): Finding => ({
    schemaVersion: 1,
    product: 'conductor',
    productVersion: null,
    ruleId,
    severity: 'high',
    severityIsDerived: true,
    blocking: true,
    message: 'The "dependencies" gate did not complete.',
    subject: { kind: 'none' },
    fingerprint: null,
    details: {},
  });

  const ranAndFailed = (couldNotRun: GateOutcome['couldNotRun'], exitCode: number | null = 2) =>
    outcome({
      exitCode,
      couldNotRun,
      findings: [failedFinding('conductor/gate-failed')],
    });

  it('marks a gate that ran and completed executionSuccessful true, with no notification', () => {
    const run = named(runs(result([outcome({ exitCode: 0 })])), 'dep-guard');
    expect(run?.invocations).toEqual([{ executionSuccessful: true }]);
    expect(run?.tool.driver).not.toHaveProperty('notifications');
  });

  it('gives a gate that ran and failed its own run, executionSuccessful false, with the reason', () => {
    const all = runs(
      result([
        ranAndFailed({
          reason: 'gate-error',
          detail: 'the gate exited 2, which it uses for "could not run".',
          gateSaid: 'cannot parse package-lock.json',
        }),
      ])
    );
    const run = named(all, 'dep-guard');
    expect(run).toBeDefined();
    expect(run?.results).toEqual([]);
    expect(run?.invocations).toHaveLength(1);
    const invocation = run?.invocations?.[0] ?? {};
    expect(invocation.executionSuccessful).toBe(false);
    const [notification] = invocation.toolExecutionNotifications;
    expect(notification.descriptor).toEqual({ id: 'conductor/gate-did-not-complete' });
    expect(notification.level).toBe('error');
    expect(notification.message.text).toContain('gate-error');
    expect(notification.message.text).toContain('cannot parse package-lock.json');
    expect(notification.properties.details.reason).toBe('gate-error');
    // The descriptor the notification references is declared on the run.
    expect(run?.tool.driver.notifications?.map((entry) => entry.id)).toEqual([
      'conductor/gate-did-not-complete',
    ]);
  });

  it('gives an unparseable gate and one stopped mid-scan their own failed runs', () => {
    const unparseable = outcome({
      exitCode: 1,
      couldNotRun: { reason: 'unparseable-output', detail: 'not JSON' },
      findings: [failedFinding('conductor/gate-output-unparseable')],
    });
    expect(named(runs(result([unparseable])), 'dep-guard')?.invocations?.[0].executionSuccessful).toBe(
      false
    );

    const stopped = ranAndFailed(
      {
        reason: 'timed-out',
        detail: 'stopped at 60 seconds',
        timedOut: {
          step: 'scan',
          limitSeconds: 60,
          elapsedSeconds: 60,
          limitSource: 'default',
          signal: 'SIGTERM',
        },
      },
      null
    );
    const run = named(runs(result([stopped])), 'dep-guard');
    expect(run?.invocations?.[0].executionSuccessful).toBe(false);
    expect(run?.invocations?.[0].toolExecutionNotifications[0].properties.details.timedOut.step).toBe(
      'scan'
    );
  });

  it('gives a gate that never ran no run at all', () => {
    const neverRan: Array<GateOutcome['couldNotRun']> = [
      { reason: 'binary-missing', detail: 'no dep-guard binary on PATH' },
      { reason: 'configured-command-missing', detail: 'no such command' },
      { reason: 'gate-program-refused', detail: 'the program is in the pull request' },
      { reason: 'version-skew', detail: '0.1.0 is not the pinned 0.2.0' },
      { reason: 'version-unverified', detail: 'no version' },
      { reason: 'gate-version-unsupported', detail: 'too old' },
      { reason: 'trust-base-unverified', detail: 'no version' },
      { reason: 'preparation-failed', detail: 'the base ref does not resolve' },
      { reason: 'history-shallow', detail: 'shallow' },
      { reason: 'spawn-failed', detail: 'spawnSync dep-guard EACCES' },
      {
        reason: 'timed-out',
        detail: 'the version probe was stopped',
        timedOut: {
          step: 'version-probe',
          limitSeconds: 5,
          elapsedSeconds: 5,
          limitSource: 'default',
          signal: null,
        },
      },
    ];
    for (const couldNotRun of neverRan) {
      const all = runs(result([ranAndFailed(couldNotRun, null)]));
      expect(named(all, 'dep-guard')).toBeUndefined();
      // The umbrella still carries the result about it.
      expect(named(all, 'conductor')?.results.map((entry) => entry.ruleId)).toEqual([
        'conductor/gate-failed',
      ]);
    }
  });

  it('decides the emptied-lockfile reasons by whether the head scan exited', () => {
    const emptied = { reason: 'lockfile-emptied' as const, detail: 'emptied' };
    expect(gateCheckRan({ couldNotRun: emptied, exitCode: 1 })).toBe(true);
    expect(gateCheckRan({ couldNotRun: emptied, exitCode: null })).toBe(false);
    const baseCheck = {
      reason: 'timed-out' as const,
      detail: 'stopped',
      timedOut: {
        step: 'base-check' as const,
        limitSeconds: 1,
        elapsedSeconds: 1,
        limitSource: 'default' as const,
        signal: null,
      },
    };
    expect(gateCheckRan({ couldNotRun: baseCheck, exitCode: 1 })).toBe(true);
    expect(gateCheckRan({ couldNotRun: baseCheck, exitCode: null })).toBe(false);
    expect(gateCheckRan({ couldNotRun: null, exitCode: 0 })).toBe(true);
  });

  it('leaves the umbrella run unchanged: gate-failed and gate-missing stay results, and it is false', () => {
    const missing = outcome({
      role: 'secrets',
      product: 'vault-guard',
      productVersion: null,
      exitCode: null,
      couldNotRun: { reason: 'binary-missing', detail: 'no vault-guard binary on PATH' },
      findings: [failedFinding('conductor/gate-missing')],
    });
    const all = runs(result([ranAndFailed({ reason: 'gate-error', detail: 'exited 2' }), missing]));
    expect(all.map((run) => run.tool.driver.name)).toEqual(['dep-guard', 'conductor']);
    const umbrella = named(all, 'conductor');
    expect(umbrella?.results.map((entry) => entry.ruleId).sort()).toEqual([
      'conductor/gate-failed',
      'conductor/gate-missing',
    ]);
    expect(umbrella?.invocations?.[0].executionSuccessful).toBe(false);
    // The gate's own did-not-complete notification is on the gate's run,
    // never on the umbrella's.
    expect(
      (umbrella?.invocations?.[0].toolExecutionNotifications ?? []).map(
        (entry: { descriptor: { id: string } }) => entry.descriptor.id
      )
    ).not.toContain('conductor/gate-did-not-complete');
  });
});

/**
 * Issue 142: a consumer that tracks findings over time has to tell a finding
 * that was removed from one that was silenced in place, so each gate's run
 * carries the suppression counts that gate reported, keyed by mechanism.
 */
describe("each gate's own suppression counts (issue 142)", () => {
  type Bag = Record<string, any>;

  const withRun = (name: string, extra: Bag, top: Bag = {}): Bag => {
    const raw = fixture(name) as Bag;
    return { ...raw, ...top, run: { ...raw.run, ...extra } };
  };
  const dep = normalizeDepGuard(
    withRun('dep-guard-0.2.0-clean.json', {}, { suppressed: 2, ignored: 3, allowed: 4 }),
    '0.23.1'
  );
  const vault = normalizeVaultGuard(
    withRun('vault-guard-1.4.2-clean.json', {
      baseline_suppressed: 5,
      inline_suppressed: 6,
      config_ignored_files: 7,
    }),
    '1.15.5'
  );
  const osv = normalizeOsvScanner(
    fixture('osv-scanner-2.6.0-clean.json'),
    '2.4.0',
    false,
    [],
    ['a/package-lock.json', 'b/package-lock.json'],
    readFileSync(path.join(FIXTURES, 'osv-scanner-2.4.0-filtered.stderr.txt'), 'utf8')
  );
  const leaks = normalizeGitleaks(fixture('gitleaks-8.30.1-history-clean.json'), '8.30.1', false);
  const intent = normalizeIntentGuard(fixture('intent-guard-1.2.1-check-passing.json'), '1.13.1');

  const gate = (role: string, product: string, normalized: { run: GateOutcome['run'] }) =>
    outcome({ role, product, exitCode: 0, findings: [], run: normalized.run } as Partial<GateOutcome>);

  const ALL_FIVE = result([
    gate('dependencies', 'dep-guard', dep),
    gate('secrets', 'vault-guard', vault),
    gate('intent', 'intent-guard', intent),
    gate('secrets-history', 'gitleaks', leaks),
    gate('vulnerabilities', 'osv-scanner', osv),
  ]);

  const countsOf = (runResult: RunResult, product: string): unknown => {
    const run = sarif(runResult).runs.find((entry) => (entry.tool as Bag).driver.name === product);
    return (run?.properties as Bag).details.suppressions;
  };

  it('carries the counts dep-guard, vault-guard and osv-scanner report, each under its own mechanism', () => {
    expect(countsOf(ALL_FIVE, 'dep-guard')).toEqual({ baseline: 2, ignorePaths: 3, allowedPackages: 4 });
    expect(countsOf(ALL_FIVE, 'vault-guard')).toEqual({ baseline: 5, inline: 6, ignoredFiles: 7 });
    expect(countsOf(ALL_FIVE, 'osv-scanner')).toEqual({ 'osv-scanner.toml': 4 });
  });

  it('says null, never 0, for a gate that reports no suppression count at all', () => {
    expect(countsOf(ALL_FIVE, 'gitleaks')).toBeNull();
    expect(countsOf(ALL_FIVE, 'intent-guard')).toBeNull();
  });

  it('says null, never 0, for a single count the gate did not report', () => {
    const oldVault = normalizeVaultGuard(fixture('vault-guard-1.4.2-clean.json'), '1.4.2');
    expect(oldVault.run.details.suppressions).toEqual({ baseline: null, inline: null, ignoredFiles: null });

    const oldDep = normalizeDepGuard(fixture('dep-guard-0.2.0-clean.json'), '0.2.0');
    expect(oldDep.run.details.suppressions).toEqual({ baseline: 0, ignorePaths: 0, allowedPackages: null });

    // osv-scanner prints a count only when it filtered something, and a
    // lowered verbosity hides that line, so silence is not a zero.
    const quietOsv = normalizeOsvScanner(fixture('osv-scanner-2.6.0-clean.json'), '2.6.0', false);
    expect(quietOsv.run.details.suppressions).toEqual({ 'osv-scanner.toml': null });
  });

  it('says null for a count that is not a whole number of zero or more', () => {
    for (const bad of [-1, 1.5, '3', null, 1e400]) {
      const odd = normalizeVaultGuard(
        withRun('vault-guard-1.4.2-clean.json', {
          baseline_suppressed: bad,
          inline_suppressed: bad,
          config_ignored_files: bad,
        }),
        '1.15.5'
      );
      expect(odd.run.details.suppressions).toEqual({ baseline: null, inline: null, ignoredFiles: null });
    }
  });

  it('reads an omitted vault-guard baseline count as 0 only beside an inline count', () => {
    // vault-guard omits run.baseline_suppressed at zero and, from 1.5.0,
    // always writes run.inline_suppressed.
    const none = normalizeVaultGuard(
      withRun('vault-guard-1.4.2-clean.json', { inline_suppressed: 0, config_ignored_files: 0 }),
      '1.15.5'
    );
    expect(none.run.details.suppressions).toEqual({ baseline: 0, inline: 0, ignoredFiles: 0 });
  });

  it('gives the numbers the text report prints for the same result', () => {
    const text = renderText(ALL_FIVE, { verbose: true });
    const line = (product: string): string => {
      const lines = text.split('\n');
      const header = lines.findIndex((entry) => new RegExp(`^[a-z-]+  ${product} .*exit 0`).test(entry));
      return lines.slice(header).find((entry) => /^ {2}threshold /.test(entry)) as string;
    };
    const depCounts = countsOf(ALL_FIVE, 'dep-guard') as Bag;
    const vaultCounts = countsOf(ALL_FIVE, 'vault-guard') as Bag;
    const osvCounts = countsOf(ALL_FIVE, 'osv-scanner') as Bag;

    expect(line('dep-guard')).toContain(`suppressed ${depCounts.baseline}   ignored ${depCounts.ignorePaths}`);
    expect(line('vault-guard')).toContain(`suppressed ${vaultCounts.baseline}   ignored not reported`);
    expect(line('osv-scanner')).toContain(`suppressed ${osvCounts['osv-scanner.toml']} `);
    // An object is not a fact line, so the text report does not change.
    expect(text).not.toContain('suppressions');
  });

  it('carries no counts for a gate that could not run, was deferred, excluded or skipped', () => {
    const empty = { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: {} };
    const log = renderSarif(
      result(
        [
          outcome({ exitCode: 2, couldNotRun: { reason: 'gate-error', detail: 'exited 2' }, run: empty }),
          outcome({
            role: 'secrets',
            product: 'vault-guard',
            exitCode: null,
            couldNotRun: { reason: 'binary-missing', detail: 'no binary' },
            run: empty,
          }),
        ],
        [{ role: 'vulnerabilities', product: 'osv-scanner', stage: 'ci' }],
        [{ role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: 'none.' }],
        [{ role: 'secrets-history', product: 'gitleaks' }]
      ),
      '0.1.0'
    );
    expect(log).toContain('conductor/gate-did-not-complete');
    expect(log).toContain('conductor/gate-deferred');
    expect(log).not.toContain('suppressions');
  });

  it('changes nothing else in the log: without the new key it is byte for byte the same', () => {
    const without = result(
      ALL_FIVE.gates.map((entry) => {
        const { suppressions: _dropped, ...details } = entry.run.details;
        return { ...entry, run: { ...entry.run, details } };
      })
    );
    const log = JSON.parse(renderSarif(ALL_FIVE, '0.1.0')) as { runs: Bag[] };
    let removed = 0;
    for (const run of log.runs) {
      if ('suppressions' in run.properties.details) {
        removed += 1;
        delete run.properties.details.suppressions;
      }
    }
    expect(removed).toBe(5);
    expect(JSON.stringify(log, null, 2)).toBe(renderSarif(without, '0.1.0'));
    // The keys each gate's bag had before issue 142, in their order.
    expect(log.runs.map((run) => Object.keys(run.properties.details))).toEqual([
      ['mode', 'corpusBuiltAt', 'lockfileFormat', 'online-flag'],
      ['filesScanned', 'patternsActive', 'placeholderSkips', 'ignoredReported'],
      [
        'contractFound',
        'contractFrozen',
        'driftOverall',
        'driftAction',
        'driftCategories',
        'budgetAction',
        'reasons',
      ],
      ['entries-raw', 'entries-distinct'],
      ['lockfiles', 'sources-with-findings', 'suppressed-by-osv-scanner.toml'],
    ]);
  });
});
