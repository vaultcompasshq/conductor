// The combined report as SARIF 2.1.0.
//
// SARIF is the family's published finding format; the envelope in
// envelope.ts is internal and never leaves this process. The mapping below
// is dep-guard's mapping, applied to every gate (the three family gates and
// the two external ones) from one place, which is the whole point: one
// hand-written emitter per gate is how a family ends up
// with one tool emitting absolute paths and another omitting fingerprints
// entirely, and both of those really happened here.
//
// The rules, and why each is the way it is:
//
//  - ONE RUN PER GATE. SARIF puts the tool name and version on the run, so
//    a single run cannot honestly describe three tools. Each run's driver
//    name and version come from that gate; a gate whose version could not
//    be read gets no version field rather than a placeholder.
//
//  - EVERY GATE RUN SAYS WHETHER ITS EXECUTION SUCCEEDED. Each gate's run
//    carries invocations[0].executionSuccessful: true when the gate ran and
//    its output was read, false when it did not complete. That is what the
//    field is for, and a consumer reading one run should not have to go to
//    another run to learn whether this one's empty results mean "clean".
//
//  - A GATE THAT RAN AND FAILED GETS ITS OWN RUN, with executionSuccessful
//    false and a toolExecutionNotification giving the reason, even when it
//    produced no findings. Its check was spawned and was stopped, crashed,
//    exited with a code that is not a verdict, or printed something that
//    could not be read: that IS something the tool did, so its name on the
//    run is true. Until 1.0 such a gate got no run, and the umbrella's
//    conductor/gate-failed result was the only place the log said anything
//    about it (issue 104).
//
//  - A GATE THAT NEVER RAN GETS NO RUN. The tempting alternative is an
//    empty run named for the missing product, which would put that tool's
//    name on something it never did. The umbrella's own findings about it
//    (conductor/gate-missing, or conductor/gate-failed for a gate the
//    umbrella declined to spawn) go into a final run whose driver IS the
//    umbrella, which is the only honest owner of a statement about a tool
//    that did not run. Which could-not-run reasons mean "never ran" is
//    decided in one table, CHECK_RAN below, total over the reasons.
//
//    The umbrella's conductor/gate-failed and conductor/gate-output-
//    unparseable RESULTS are unchanged by the two rules above and still
//    carry the child's own stderr (normalizeFailedGate in normalize.ts):
//    they are the alert a reviewer meets, and the gate's run is the tool
//    status beside it.
//
//  - A STATEMENT ABOUT COVERAGE OR CONFIGURATION IS A NOTIFICATION, NOT A
//    FINDING. A gate deferred to a later stage, a gate the policy told not
//    to decide anything, and a branch with no contract to check against are
//    statements about how much of the policy this run represents. They go in
//    `invocations[0].toolExecutionNotifications` on the umbrella's run,
//    keeping their rule ids as descriptor ids. As results they were
//    fingerprint-less note alerts that reappeared on every run, so a
//    repository on the adoption ramp accrued permanent alerts about this
//    tool's own configuration.
//
//    `conductor/gate-missing` and `conductor/gate-failed` are the deliberate
//    exception and stay RESULTS. A gate that could not run is the
//    fail-closed posture made visible: a class of problem went unlooked-for
//    on this change, and a reviewer scanning a pull request's alerts has to
//    meet that as an alert rather than as tool status.
//
//  - `properties.blocking` is the gate's decision as reconciled in
//    normalize.ts, never recomputed here from a severity ladder. A second
//    copy of the gate living in the renderer would drift silently, and the
//    report would say "blocking: false" about a finding that had just
//    failed somebody's build.
//
//  - `partialFingerprints` carries the product's own fingerprint, unhashed,
//    under a key that names the product and a version. Hashing it together
//    with anything would mint a second identity for every finding, one that
//    moves when the first does not, and every alert would resurface on the
//    next scan. The key is versioned so a future change to a product's
//    fingerprint inputs ships as "/v2" and a consumer can tell the two
//    apart instead of silently comparing hashes of different things.
//
//  - A PATH IS ONLY PUT UNDER `%SRCROOT%` WHEN IT IS ACTUALLY UNDER IT.
//    A uri with `%SRCROOT%` on it is a claim that the file sits inside the
//    scanned source root, and a consumer resolves it that way. Two kinds of
//    path are not:
//
//      An ABSOLUTE path. One of the gates keeps a path absolute exactly when
//      the file is outside the directory it scanned, so an absolute path is
//      positive evidence the file is NOT under the source root. Stripping
//      the leading slash off it, which is what this file used to do, does
//      not make it relative to anything: it fabricates a source-root-
//      relative path that points at a different file, or at no file, and
//      %SRCROOT% then vouches for it. Those get a `file:` uri and no
//      uriBaseId, which is the spec's own way of saying "elsewhere".
//
//      A path that still contains a `..` segment after normalizing. It
//      escapes the root and cannot be resolved without knowing where the
//      root is, so the physical location is DROPPED and the raw path is kept
//      in the properties bag instead. No location is honest; a wrong one is
//      not, and is indistinguishable from a right one once uploaded.
//
//    Everything genuinely inside keeps the relative, forward-slashed,
//    `%SRCROOT%`-based spelling that GitHub code scanning wants.
//
//  - EVERY RESULT CARRIES AT LEAST ONE LOCATION, and the fallback is a real
//    file rather than an invented one. GitHub code scanning rejects a whole
//    uploaded log with "locationFromSarifResult: expected at least one
//    location" the moment any single result has none, so one location-less
//    result loses the entire report rather than one alert. That happened on
//    every main-branch run of a sibling repository's guardrails job, and the
//    offender was `intent-guard/gate-blocked`, whose subject is `none`.
//
//    This does NOT weaken the two rules above it. A location the gate gave is
//    never overwritten, no region is invented, and no path is fabricated: the
//    fallback is the CONTROL FILE this result is a statement about, which is
//    a file that exists in the repository and is the one a reader would open.
//    For the umbrella's own results and for the two gates whose control files
//    the umbrella does not read, that is the policy file, which is where the
//    gate that produced the result is enabled. For the intent gate it is the
//    frozen contract, when the run recorded which of the two state
//    directories answered.
//
//  - A REGION ONLY WHEN A REAL POSITION IS KNOWN. One of the three gates
//    reports a line and a column; the other two report no position at all.
//    An invented startLine annotates an unrelated line of somebody's file
//    and is indistinguishable from a true one once uploaded. No endColumn
//    either, for the same reason: the secret scanner's JSON output leaves
//    the match length off the match object, so the end of the match is
//    unknown from the channel the umbrella reads. Not unknown to that
//    product, which puts an end column in its own SARIF; see the note in
//    normalize.ts, which is where the omission would stop mattering if the
//    field were ever carried.

import type { Finding, Severity } from './envelope.js';
import { gateExitBlocks } from './exit-codes.js';
import {
  type CouldNotRunReason,
  type GateOutcome,
  cleanOutputLine,
  cleanPreviewLine,
  versionCharacters,
} from './gate-runner.js';
import { NATIVE_CONTRACT_PATH, isLegacyContractPath } from './intent-prepare.js';
import { INTENT_WARNING } from './normalize.js';
import { GATE_DID_NOT_COMPLETE, PATH_FALLBACK } from './rule-ids.js';
import {
  baseMovedSentences, gateOutcomeWords, intentEmptyChangeSet, intentNothingWording,
  intentCheckedNothing,
  INTENT_NO_CONTRACT_FALLBACK,
  intentSkipReason,
  skewFound,
  skewPlace,
} from './output-text.js';
import { POLICY_FILE_NAME } from './policy.js';
import { policyChangeLine } from './policy-diff.js';
import { type RunResult, guardPreview, isProposal, ranProposedPolicy } from './run.js';

const SARIF_SCHEMA =
  'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json';

export const UMBRELLA_DRIVER_NAME = 'conductor';

/**
 * Total over Severity, not a lookup with a fallback: a level added to the
 * union without an entry here is a compile error rather than a result that
 * uploads with no level.
 */
const SARIF_LEVELS: Record<Severity, 'error' | 'warning' | 'note'> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
  info: 'note',
};

/** The partialFingerprints key for a product's own fingerprint. */
export function fingerprintKey(scope: string): string {
  return `${scope}/v1`;
}

/** Both spellings of absolute: a leading slash, and a Windows drive prefix. */
function isAbsolutePath(forwardSlashed: string): boolean {
  return forwardSlashed.startsWith('/') || /^[A-Za-z]:\//.test(forwardSlashed);
}

export type ArtifactPlacement =
  /** Inside the source root: relative uri under %SRCROOT%. */
  | { placement: 'in-root'; uri: string }
  /** Known to be elsewhere: an absolute file uri with no uriBaseId. */
  | { placement: 'outside-root'; uri: string }
  /** Unresolvable from here: no physical location at all. */
  | { placement: 'unresolvable' };

/**
 * Decides how one path can honestly be named in SARIF.
 *
 * Exported so the rules above can be tested directly rather than only
 * through a whole rendered log.
 */
export function placeArtifact(rawPath: string): ArtifactPlacement {
  const forwardSlashed = rawPath.split('\\').join('/');

  if (isAbsolutePath(forwardSlashed)) {
    // Encode each segment, keeping the separators. A path can legitimately
    // contain a space or a hash, and neither is legal raw in a uri.
    const encoded = forwardSlashed
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return {
      placement: 'outside-root',
      uri: forwardSlashed.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`,
    };
  }

  let uri = forwardSlashed;
  while (uri.startsWith('./')) {
    uri = uri.slice(2);
  }

  // A ".." segment escapes the root. Not "starts with", because "a/../../b"
  // escapes too and only the second one is visible after normalizing.
  const segments = uri.split('/').filter((segment) => segment !== '.' && segment !== '');
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment !== '..') {
      resolved.push(segment);
      continue;
    }
    if (resolved.length === 0) {
      return { placement: 'unresolvable' };
    }
    resolved.pop();
  }
  if (resolved.length === 0) {
    return { placement: 'unresolvable' };
  }

  return { placement: 'in-root', uri: resolved.join('/') };
}

function artifact(rawPath: string): Record<string, unknown> | null {
  const placed = placeArtifact(rawPath);
  switch (placed.placement) {
    case 'in-root':
      return { artifactLocation: { uri: placed.uri, uriBaseId: '%SRCROOT%' } };
    case 'outside-root':
      // No uriBaseId. Attaching %SRCROOT% to an absolute uri is a claim the
      // file is inside the scanned root when the gate said the opposite.
      return { artifactLocation: { uri: placed.uri } };
    case 'unresolvable':
      return null;
  }
}

/** Paths this finding named that could not be placed honestly. */
function unplaceablePaths(finding: Finding): string[] {
  const subject = finding.subject;
  const paths =
    subject.kind === 'package'
      ? [subject.manifest]
      : subject.kind === 'location'
        ? [subject.file]
        : subject.kind === 'paths'
          ? subject.paths
          : [];
  return paths.filter((entry) => placeArtifact(entry).placement === 'unresolvable');
}

function locationsFor(finding: Finding): Array<Record<string, unknown>> | undefined {
  const subject = finding.subject;
  switch (subject.kind) {
    case 'package': {
      // The manifest is a real file, so it gets a physical location, and
      // the package itself is a logical one. No region: no rule in the
      // dependency gate records a line number today, and guessing one would
      // annotate an unrelated line of the user's manifest.
      const logicalLocations = [{ kind: 'package', fullyQualifiedName: subject.name }];
      const physicalLocation = artifact(subject.manifest);
      // The package is still worth naming even when its manifest cannot be
      // placed, so the logical location survives on its own.
      return [physicalLocation === null ? { logicalLocations } : { physicalLocation, logicalLocations }];
    }
    case 'location': {
      const physicalLocation = artifact(subject.file);
      if (physicalLocation === null) {
        return undefined;
      }
      const region: Record<string, number> = {
        startLine: subject.line,
        startColumn: subject.column,
      };
      if (subject.endColumn !== undefined) {
        region.endColumn = subject.endColumn;
      }
      return [{ physicalLocation: { ...physicalLocation, region } }];
    }
    case 'paths': {
      const placed = subject.paths
        .map((entry) => artifact(entry))
        .filter((entry): entry is Record<string, unknown> => entry !== null)
        .map((physicalLocation) => ({ physicalLocation }));
      return placed.length === 0 ? undefined : placed;
    }
    case 'contract':
      return [
        {
          logicalLocations: [
            {
              kind: 'contract',
              fullyQualifiedName: subject.category ?? 'intent-contract',
            },
          ],
        },
      ];
    case 'none':
      // No location at all. A missing location is honest; a fabricated one
      // is worse than none and indistinguishable from a true one once the
      // report is uploaded.
      return undefined;
  }
}

/**
 * The file a result with no location of its own is filed against.
 *
 * A real, repository-relative path, never a placeholder: the policy file is
 * where every gate is enabled and where a reader goes to change what ran, and
 * for the intent gate the frozen contract is the file its gate-state findings
 * are literally about. Both exist in the repository whenever a run happened at
 * all, so this never points at nothing.
 */
export function fallbackLocationFor(gate: GateOutcome | null): string {
  const source = gate?.intent?.contractSource;
  if (source !== undefined && source.kind === 'native') {
    return source.path;
  }
  return POLICY_FILE_NAME;
}

/**
 * The locations for one result, with the fallback filled in where a real one
 * is missing.
 *
 * TWO SEPARATE CASES, and conflating them would lose information. A finding
 * with no locations at all gets one made of the fallback. A finding that has
 * a LOGICAL location and no physical one (a drift finding's contract
 * category, a package whose manifest could not be placed) keeps the logical
 * one and gains the physical fallback beside it, because the logical location
 * is what a consumer groups on and replacing it would drop that.
 */
function withFallbackLocation(
  locations: Array<Record<string, unknown>> | undefined,
  fallbackUri: string
): Array<Record<string, unknown>> {
  const physicalLocation = { artifactLocation: { uri: fallbackUri, uriBaseId: '%SRCROOT%' } };
  if (locations === undefined || locations.length === 0) {
    return [{ physicalLocation }];
  }
  return locations.map((location) =>
    location.physicalLocation === undefined ? { ...location, physicalLocation } : location
  );
}

function toResult(finding: Finding, fallbackUri: string, proposal = false): Record<string, unknown> {
  // A path that escapes the source root gets no physical location, so the
  // path itself is carried here instead. Dropping a location is honest;
  // dropping the information as well would just lose the finding's subject.
  const unplaceable = unplaceablePaths(finding);

  const entry: Record<string, unknown> = {
    ruleId: finding.ruleId,
    level: SARIF_LEVELS[finding.severity],
    message: { text: finding.message },
    properties: {
      blocking: finding.blocking,
      severity: finding.severity,
      severityIsDerived: finding.severityIsDerived,
      fingerprintStability: finding.fingerprint?.stability ?? 'none',
      // On a run of the policy a pull request adds (issue 101): `blocking`
      // above is what the proposed policy WOULD do, and nothing was enforced.
      // On the result itself, so a consumer that reads results and never the
      // run's properties still cannot take it for an enforced verdict.
      ...(proposal ? { proposal: true } : {}),
      ...(unplaceable.length === 0 ? {} : { unresolvablePaths: unplaceable }),
      // The details bag verbatim. Not reshaped, not filtered: it is where
      // each gate puts what it actually established.
      details: finding.details,
    },
  };

  if (finding.fingerprint !== null) {
    entry.partialFingerprints = { [fingerprintKey(finding.fingerprint.scope)]: finding.fingerprint.value };
  }

  // SARIF's own baselineState, only where the umbrella has a baseline to
  // support it: an osv result from a compared pull-request run, `new` for
  // introduced (including every finding in a lockfile the comparison was
  // unavailable for) and `unchanged` for present-on-base. A run with no
  // comparison sets no label, and so no state.
  const baseline = finding.details.baseline;
  if (baseline === 'introduced') {
    entry.baselineState = 'new';
  } else if (baseline === 'present-on-base') {
    entry.baselineState = 'unchanged';
  }

  // Unconditional. The old code omitted the key when there was nothing
  // honest to say, and one such result makes GitHub reject the whole log.
  entry.locations = withFallbackLocation(locationsFor(finding), fallbackUri);

  return entry;
}

function ruleDeclarations(findings: Finding[]): Array<Record<string, unknown>> {
  const ids = [...new Set(findings.map((finding) => finding.ruleId))].sort();
  return ids.map((id) => ({
    id,
    // The bare rule name, with the product namespace removed, so a
    // consumer's rule list reads the way the product's own docs do.
    name: id.slice(id.indexOf('/') + 1),
  }));
}

/**
 * One statement about what this run covered, rather than about any code.
 *
 * Carried separately from Finding because it is not one and must never be
 * able to become one by accident: nothing here reaches a severity ladder, a
 * summary, a fingerprint, or an exit code.
 */
interface Notification {
  /** The rule id this used to be filed under. Kept, so nothing loses identity. */
  id: string;
  message: string;
  details: Record<string, unknown>;
  /**
   * Note unless this says otherwise, and exactly one thing does.
   *
   * A statement about coverage is never an error about anybody's code, so
   * every notification here is a note and a warning-level one would push the
   * whole family back into the alert list they were moved out of. The single
   * exception is a REFUSED TRUST BASE, which is not a coverage statement at
   * all: nothing was checked, on a run whose entire job was to check. It is
   * not a result either, because there is no code and no configuration it is
   * about; it is the run failing closed, and a consumer reading only the log
   * has to be able to tell it from a clean scan of a repository with no
   * gates enabled. The same holds for a refused gate program, and for the
   * one notification a GATE'S run can carry, conductor/gate-did-not-complete:
   * that is the run itself failing, not a statement about coverage.
   */
  level?: 'note' | 'warning' | 'error';
}

function toNotification(notification: Notification): Record<string, unknown> {
  return {
    // A reportingDescriptorReference. The id is the one this statement was
    // filed under when it was a result, so a consumer that had rules for
    // these still recognises them.
    descriptor: { id: notification.id },
    level: notification.level ?? 'note',
    message: { text: notification.message },
    properties: { details: notification.details },
  };
}

function notificationDeclarations(
  notifications: Notification[]
): Array<Record<string, unknown>> {
  const ids = [...new Set(notifications.map((notification) => notification.id))].sort();
  return ids.map((id) => ({ id, name: id.slice(id.indexOf('/') + 1) }));
}

/**
 * How a run went: whether the analysis completed, and what the run has to
 * say about that.
 *
 * Every run gets one. On the umbrella's run the notifications are its
 * statements about coverage. On a gate's run executionSuccessful is the one
 * thing this package can say about a run of another tool from what it saw
 * itself (the gate was spawned and its output read, or not), and the only
 * notification is the reason it did not complete, when it did not.
 */
interface Invocation {
  /**
   * Whether the analysis completed. A CLAIM, so it is written whenever the
   * umbrella's run is written and never only when something happens to be
   * hanging off it. Emitting it with the notifications made the field
   * present when the answer was true and absent when it was false, which is
   * the one direction that matters: an enforced gate that could not run,
   * with nothing deferred or skipped, produced no invocation at all.
   */
  executionSuccessful: boolean;
  notifications: Notification[];
}

/**
 * The trust base as the log carries it: the per-key changes become their
 * rendered lines (escaped and truncated), never the raw head values.
 */
function sarifTrustBase(trustBase: NonNullable<RunResult['trustBase']>): Record<string, unknown> {
  const { policyChanges, ...rest } = trustBase;
  return policyChanges === undefined
    ? rest
    : { ...rest, policyChanges: policyChanges.map(policyChangeLine) };
}

function makeRun(
  name: string,
  version: string | null,
  findings: Finding[],
  /** The artifact a result with no location of its own is filed against. */
  fallbackUri: string,
  properties?: Record<string, unknown>,
  invocation?: Invocation,
  /** Whether this is a run of the policy a pull request adds (issue 101). */
  proposal = false
): Record<string, unknown> {
  const notifications = invocation?.notifications ?? [];
  return {
    tool: {
      driver: {
        name,
        // No placeholder version. SARIF makes version optional, and an
        // invented one would be a claim about which build produced the
        // findings.
        ...(version === null ? {} : { version }),
        rules: ruleDeclarations(findings),
        // Declared beside the rules, so a descriptor reference in the
        // notifications below resolves to something rather than dangling.
        ...(notifications.length === 0
          ? {}
          : { notifications: notificationDeclarations(notifications) }),
      },
    },
    results: findings.map((finding) => toResult(finding, fallbackUri, proposal)),
    ...(invocation === undefined
      ? {}
      : {
          invocations: [
            {
              executionSuccessful: invocation.executionSuccessful,
              // The conditional half. An empty notification list is nothing
              // to say, and an empty array says it at length.
              ...(notifications.length === 0
                ? {}
                : { toolExecutionNotifications: notifications.map(toNotification) }),
            },
          ],
        }),
    ...(properties === undefined ? {} : { properties }),
  };
}

/**
 * The umbrella's own diagnostics, as SARIF results.
 *
 * These are not findings about the code, so they are note level, do not
 * block, and carry no location. They still belong in the published log: a
 * blocking-count mismatch means the umbrella and the gate disagree about
 * what blocked, which is precisely the thing a consumer reading only the
 * SARIF would otherwise never learn. They are synthesized here rather than
 * added to the envelope's findings list, so they never count toward a
 * summary or an exit code.
 */
function diagnosticFindings(result: RunResult): Finding[] {
  return result.gates.flatMap((gate) =>
    gate.diagnostics.filter((diagnostic) => !COVERAGE_NOTES.has(diagnostic.code)).map((diagnostic) => ({
      schemaVersion: 1 as const,
      product: UMBRELLA_DRIVER_NAME,
      productVersion: null,
      // The diagnostic codes are already umbrella-namespaced.
      ruleId: diagnostic.code,
      severity: 'info' as const,
      severityIsDerived: true,
      blocking: false,
      message: diagnostic.message,
      subject: { kind: 'none' as const },
      fingerprint: null,
      // Which gate it is about. The run it lands in is the umbrella's, so
      // without this a reader cannot tell which gate the disagreement was
      // with.
      details: { role: gate.role, product: gate.product },
    }))
  );
}

/**
 * The gates the stage filter held back, as notifications.
 *
 * They follow the same rule as a gate that could not run: no tool output,
 * so no run of their own, and the statement about them belongs to the
 * umbrella. It is not silence either: a consumer reading only the SARIF can
 * otherwise not tell a commit-stage log from a full one.
 *
 * A NOTIFICATION rather than a result, which is the whole of the change. A
 * deferred gate is a statement about what this run covered, not a statement
 * about anybody's code, and as a result it was a fingerprint-less note alert
 * that reappeared on every run of a repository running the commit stage.
 * Permanent alerts about the tool's own configuration are how a code
 * scanning tab becomes something nobody reads.
 */
function deferredNotifications(result: RunResult): Notification[] {
  return result.deferred.map((gate) => ({
    id: 'conductor/gate-deferred',
    message:
      `The ${gate.role} gate (${gate.product}) did not run at this stage. ` +
      `It runs from stage ${gate.stage} onwards.`,
    details: { role: gate.role, product: gate.product, stage: gate.stage },
  }));
}

/**
 * The intent gate reading its contract from the pre-1.3 state directory.
 *
 * intent-guard 1.3.0 renamed `.conductor` to `.intent-guard`, and the
 * umbrella reads both so a repository on either version is checked rather
 * than blocked. That fallback is silent otherwise, and a silent fallback is
 * how a repository ends up on the old layout for a year: the log should say
 * which directory the verdict was actually about.
 *
 * A NOTIFICATION by the discriminator below, and it is worth saying why,
 * because it is the closest call of the five. Nothing went wrong. The gate
 * ran, the contract was read, the verdict is exactly what it would have been
 * after the migration, and the run is complete. What this says is which of
 * two layouts the run covered, it stays true on every run until somebody
 * upgrades the gate, and as a result it would be a fingerprint-less alert
 * reappearing on every pull request for as long as that takes -- the precise
 * shape of permanent alert the notification rule exists to keep out.
 */
function legacyStateDirNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    const source = gate.intent?.contractSource;
    if (source === undefined || source.kind !== 'native' || !isLegacyContractPath(source.path)) {
      return [];
    }
    return [
      {
        id: 'intent-guard/legacy-state-dir',
        message:
          `The ${gate.role} gate (${gate.product}) read its ${source.unfrozen === true ? 'unfrozen draft' : 'frozen'} contract from ` +
          `${source.path}, the state directory intent-guard used before 1.3.0. This run's ` +
          `verdict is unaffected. 1.3.0 renamed that directory, reads the old one while it ` +
          `is the only one there, and migrates it on its first write, after which the ` +
          `contract is at ${NATIVE_CONTRACT_PATH}.`,
        details: {
          role: gate.role,
          product: gate.product,
          contractPath: source.path,
          canonicalPath: NATIVE_CONTRACT_PATH,
        },
      },
    ];
  });
}

/**
 * The gates the --gate flag left out, as notifications.
 *
 * The discriminator at skippedNotifications below settles this one without a
 * fresh judgment: how much of the policy a run covered is a statement about
 * the run, so it is a notification. It is not a result, because nothing went
 * wrong; it is not silence, because an uploaded log from a --gate run is
 * otherwise indistinguishable from a full one, and that is the confusion the
 * deferred notification already exists to prevent.
 */
function excludedNotifications(result: RunResult): Notification[] {
  return result.excluded.map((gate) => ({
    id: 'conductor/gate-excluded',
    message:
      `The ${gate.role} gate (${gate.product}) is enabled in the policy file but did not run: ` +
      'this run was restricted with --gate and did not name it.',
    details: { role: gate.role, product: gate.product },
  }));
}

/**
 * The gates skipped because the head tree equals the trust base's tree, as
 * notifications (issue #69).
 *
 * Same discriminator as excludedNotifications just above: how much of the
 * policy this run covered is a statement about the run, not about anybody's
 * code, so it is a NOTE and never a result. Reachable only on the one
 * accepted equal-tree shape (a merge commit whose first parent is the trust
 * base; see trust-base.ts), where every enabled gate whose profile does not
 * say readsHistory is recorded here instead of being spawned.
 */
function treeUnchangedNotifications(result: RunResult): Notification[] {
  return result.treeUnchanged.map((gate) => ({
    id: 'conductor/tree-unchanged',
    message:
      `The ${gate.role} gate (${gate.product}) did not run: the head tree is identical to the ` +
      'base tree, so there is no change for this gate to judge.',
    details: { role: gate.role, product: gate.product },
  }));
}

/**
 * The gates that had nothing to check, as notifications.
 *
 * The descriptor id is the GATE'S namespace rather than the umbrella's,
 * because the statement is about that gate's coverage of this branch and a
 * consumer filtering on `intent-guard/` should see it. The run it lands in is
 * still the umbrella's: the statement is the umbrella's reading of the
 * gate's coverage, not something the gate reported about itself.
 *
 * The comment that used to sit here said this was kept consistent with
 * gate-deferred and gate-not-enforced, and that whether the whole family
 * should be notifications was one decision to take once rather than three.
 * That decision has now been taken, for all three at once, and the rule it
 * was taken on is written out here so the next case decides itself instead
 * of going to somebody's judgment a fourth time:
 *
 *   A statement about HOW MUCH OF THE POLICY A RUN COVERED is a
 *   NOTIFICATION. It is true of the configuration rather than of this
 *   change, so it is identical on every run until somebody edits the policy
 *   file, and on the adoption ramp it is deliberately true for weeks. A
 *   permanent alert is a dismissed alert, and it teaches the reader to
 *   dismiss the next one.
 *
 *   A statement that SOMETHING WENT WRONG is a RESULT. It is about this run,
 *   it goes away when somebody fixes it, and a reviewer of this change is
 *   the person who should see it.
 *
 * That is why conductor/gate-missing and conductor/gate-failed stay results:
 * a gate that could not run means a class of problem went unlooked-for on
 * this change. It is also why the normalization diagnostics stay results:
 * conductor/blocking-count-mismatch and conductor/blocking-threshold-unknown,
 * the two codes reconcileBlocking raises in normalize.ts, are the umbrella
 * saying its own report may disagree with the gate's own verdict, which is a
 * defect in this run and not a property of anybody's configuration. Those two
 * ids are the whole set; a conductor/blocking-mismatch was named here, in the
 * text report and in the README for a while, and nothing ever emitted it. The
 * same rule decides the text
 * report's summary line, in isFullyClean in output-text.ts, and the two must
 * keep answering it the same way.
 */
function skippedNotifications(result: RunResult): Notification[] {
  return [...preparedSkipNotifications(result), ...ranAndCheckedNothingNotifications(result)];
}

/**
 * An intent gate that RAN and checked nothing (issue 103): intent-guard
 * 1.10.4's skipReason on a directly spawned run, or, before it, no contract
 * found with require-frozen off. Filed under the same id as the
 * pull-request path's no-contract skip, with the same message shape and the
 * gate's own sentence as the detail, because it is the same state and a
 * consumer filtering on intent-guard/no-contract should see both. The same
 * predicate the text report reads (intentCheckedNothing), so the two agree.
 * The gate's own run is still in the log, since it did run.
 */
function ranAndCheckedNothingNotifications(result: RunResult): Notification[] {
  return result.gates.filter(intentCheckedNothing).map((gate) => ({
    id: `${gate.product}/no-contract`,
    message:
      `The ${gate.role} gate (${gate.product}) checked nothing on this branch. ` +
      (intentSkipReason(gate) ?? INTENT_NO_CONTRACT_FALLBACK),
    details: { role: gate.role, product: gate.product, reason: 'no-contract' },
  }));
}

function preparedSkipNotifications(result: RunResult): Notification[] {
  return result.skipped.map((gate) => ({
    // The reason IS the second half of the id, which keeps
    // intent-guard/no-contract exactly where consumers already have it and
    // gives the waiver its own id rather than filing two different facts
    // under one. A waiver is a statement about configuration in the purest
    // form the rule above describes: a person wrote it in the pull request
    // body on purpose, so it is a notification and never a result.
    id: `${gate.product}/${gate.reason}`,
    message:
      `The ${gate.role} gate (${gate.product}) checked nothing on this branch. ${gate.detail}`,
    details: {
      role: gate.role,
      product: gate.product,
      reason: gate.reason,
      // The full tied list here; the message caps it for reading.
      ...(gate.selection?.why === 'ambiguous'
        ? { tied: gate.selection.tied, tiedCount: gate.selection.tied.length }
        : {}),
      ...(gate.selection === undefined || gate.selection.legacy === null
        ? {}
        : { legacySelection: gate.selection.legacy }),
    },
  }));
}

/**
 * A spec the branch-name convention chose on thin evidence, as a NOTE.
 *
 * A notification by the rule above: it says how much this run's verdict can
 * be trusted to be about the right contract, which is a statement about the
 * run's coverage, true on every run of this branch until somebody pins the
 * spec. The verdict and enforcement are unchanged by it.
 */
function weakMatchNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    const source = gate.intent?.contractSource;
    if (source === undefined || source.kind !== 'imported' || source.match?.strength !== 'weak') {
      return [];
    }
    const match = source.match;
    return [
      {
        id: `${gate.product}/spec-weak-match`,
        message:
          `The ${gate.role} gate (${gate.product}) used ${source.spec}, chosen by the branch name on ` +
          `a weak match (${match.weakBecause.join(', ')}). Name the spec with a "Spec: <path>" line ` +
          'or --spec, or rename the branch to the spec name, to be sure it is the right contract.',
        details: {
          role: gate.role,
          product: gate.product,
          spec: source.spec,
          shared: match.shared,
          weakBecause: match.weakBecause,
          runnerUp: match.runnerUp,
          ...(match.legacy === null ? {} : { legacySelection: match.legacy }),
        },
      },
    ];
  });
}

/**
 * intent-guard 1.7.0's own advance-notice warnings, as notifications.
 *
 * A frozen contract's protected_paths or allowed_paths entry that no git
 * path can ever match is a statement about that contract's own
 * configuration, in the same sense skippedNotifications above already
 * describes: nothing went wrong with this commit, nobody's code is at
 * fault, and the statement is true of every run against this contract until
 * it is edited. As a result it belongs beside no-contract and the rest, a
 * notification rather than a result, so it never gains a severity, a
 * fingerprint, or a place in the exit code.
 *
 * Read off `run.diagnostics` rather than `diagnostics`, deliberately: this
 * repository's `diagnostics` field is the umbrella's OWN fixed set of ids
 * (see AGENTS.md), and intent-guard/warning is not one of them. It is the
 * gate's own statement, carried through unchanged, the same way
 * dep-guard's online-deadline-exceeded diagnostic already prints under the
 * gate in the text report; this is the SARIF half of that same channel,
 * scoped to intent-guard's own warning code so a future run-diagnostic on
 * another gate does not silently start appearing here too.
 */
function intentWarningNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) =>
    gate.run.diagnostics
      .filter((diagnostic) => diagnostic.code === INTENT_WARNING)
      .map((diagnostic) => ({
        id: diagnostic.code,
        message: diagnostic.message,
        details: { role: gate.role, product: gate.product },
      }))
  );
}

/**
 * The control inputs this pull request proposes to change, as notifications.
 *
 * A NOTIFICATION and never a result, decided by the rule at
 * skippedNotifications below rather than by a fresh judgment. A proposed
 * control change is a statement about CONFIGURATION in the purest form that
 * rule describes: nothing went wrong, nobody's code is at fault, the
 * proposal did not take effect, and it is true of every run of this pull
 * request until it merges or the file is reverted. As a result it would be a
 * fingerprint-less alert reappearing on every push to the branch, which is
 * how a code scanning tab becomes something nobody reads.
 *
 * The id is the UMBRELLA'S, even for a line a gate wrote, and that is a
 * deliberate departure from skippedNotifications, which uses the gate's
 * namespace. The statement here is the umbrella's summing: it is the one
 * place a reviewer sees that a pull request tried to change three gates'
 * rules at once, which is the sentence the whole wave exists to produce. The
 * gate that raised each line is in the details.
 */
function proposalNotifications(result: RunResult): Notification[] {
  // On a run of the policy the pull request adds, no rule came from the ref:
  // it has no policy. What did not take effect is said without that claim.
  const source = ranProposedPolicy(result)
    ? `There is no policy on ${result.trustBase?.ref ?? 'the base ref'}, and this run took only ` +
      'enabled, stage and enforce from the policy this pull request adds'
    : `The rules came from ${result.trustBase?.ref ?? 'the base ref'}`;
  return result.proposals.map((proposal) => ({
    id: 'conductor/control-change-proposed',
    message:
      `This pull request proposes a control change that did NOT take effect for this run: ` +
      `${proposal.line} (${proposal.product}). ${source}; the proposed change decides what runs once ` +
      'it is on the base branch.',
    details: {
      product: proposal.product,
      role: proposal.role,
      proposal: proposal.line,
      ref: result.trustBase?.ref ?? null,
    },
  }));
}

/**
 * The preview under the proposed rules, one note per preview gate.
 *
 * NOTES ONLY, and never a result, a rule, a fingerprint or a run: the
 * preview decides nothing, so nothing of it may reach the alert list or the
 * code scanning tab's identity for a finding. The caller appends these only
 * to a notification list that is non-empty without them, so a preview never
 * creates the umbrella's run, and executionSuccessful still reads only the
 * primary gates. A throw here yields no preview notification at all.
 */
function previewNotifications(result: RunResult): Notification[] {
  const preview = result.preview;
  if (preview === undefined) {
    return [];
  }
  return guardPreview(
    (): Notification[] =>
      preview.gates.map((gate) => {
        const outcome = cleanPreviewLine(gateOutcomeWords(gate));
        return {
          id: 'conductor/preview-under-proposed-rules',
          message:
            'Preview under the proposed rules, which does not affect the verdict: ' +
            `${gate.role} (${gate.product}) ${outcome}, ${gate.findings.length} finding(s).`,
          details: { role: gate.role, product: gate.product, outcome, findings: gate.findings.length },
        };
      }),
    () => []
  );
}

/**
 * The trust base the umbrella refused, when it refused one.
 *
 * ERROR LEVEL, one of the two notifications here that are not notes, and the
 * wider of the two: a refused program says one gate did not run, and this one
 * says the whole run did not. Every other notification in this file says how
 * much of the policy a run covered. These two say what was not covered at
 * all, and a reader must not be able to scroll past either.
 *
 * A NOTIFICATION rather than a result even so, and the reason is the
 * discriminator further down: a result is about a place in somebody's code,
 * and this is about a ref. The could-not-run RESULTS for whatever gates the
 * inventory named sit beside it in the same run and carry the same sentence,
 * so a consumer that reads only results still learns that nothing ran.
 */
/**
 * A run of the policy a pull request adds to a base that has none (issue
 * 101), said once on the umbrella's run.
 *
 * WARNING level, between the notes and the refusal's error: this is not a
 * coverage statement about one gate, it is that NOTHING in this log was
 * enforced, and a consumer reading only the log has to be able to tell that
 * from an enforced run. Not an error, because nothing failed. It always
 * exists on such a run, so the umbrella's run, and with it
 * `properties.trustBase.proposal`, is always written.
 */
function proposalRunNotifications(result: RunResult): Notification[] {
  if (!ranProposedPolicy(result)) {
    return [];
  }
  const ref = result.trustBase?.ref ?? '';
  return [
    {
      id: 'conductor/proposal-run',
      level: 'warning',
      message:
        `There is no ${POLICY_FILE_NAME} on "${ref}", so NOTHING IN THIS LOG WAS ENFORCED. This run ` +
        'took enabled, stage and enforce from the policy this pull request adds and every other ' +
        'setting from the product defaults. Each result is what would be reported once that policy ' +
        'is on the base branch' +
        (isProposal(result)
          ? ', and the run exits 0 whatever they say.'
          : '. A gate the proposed policy enforces could not run, so the run is could-not-run.'),
      details: { ref, reason: 'no-policy-on-base', exitCode: result.exitCode },
    },
  ];
}

function trustBaseRefusedNotifications(result: RunResult): Notification[] {
  const refusal = result.trustBase?.refusal;
  if (refusal === undefined || refusal === null) {
    return [];
  }
  return [
    {
      id: 'conductor/trust-base-refused',
      level: 'error',
      message:
        (result.trustBase?.notGiven === true
          ? 'this is a pull-request job and no trust base was given, so no rules were read, no gate ran and '
          : `conductor refused the trust base "${result.trustBase?.ref ?? ''}", so no gate ran and `) +
        `NOTHING WAS CHECKED by this run. ${refusal}`,
      details: { ref: result.trustBase?.ref ?? null, reason: refusal },
    },
  ];
}

/**
 * The gates whose PROGRAM the umbrella refused to run.
 *
 * ERROR level, beside the refused trust base and for the same reason: this is
 * not a statement about how much of the policy a run covered. A pull request
 * put a file where the gate's binary resolves and the umbrella declined to
 * execute it, which a reviewer has to meet rather than scroll past.
 *
 * The gate's could-not-run RESULT carries the same sentence, so a consumer
 * reading only results still learns the gate did not run. This adds the
 * structured half: which gate, which program, and which ref it was measured
 * against.
 */
function programRefusedNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    if (gate.couldNotRun?.reason !== 'gate-program-refused') {
      return [];
    }
    return [
      {
        id: 'conductor/gate-program-refused',
        level: 'error' as const,
        message:
          `The ${gate.role} gate (${gate.product}) did NOT run: its program is a file this pull ` +
          `request controls, so running it would let the pull request choose the program that ` +
          `judges it. ${gate.couldNotRun.detail}`,
        details: {
          role: gate.role,
          product: gate.product,
          program: gate.binary?.program ?? null,
          ref: gate.trustBase?.ref ?? null,
          reason: gate.couldNotRun.detail,
        },
      },
    ];
  });
}

/**
 * The gates the umbrella did not hand the trust base to.
 *
 * The loud half of the same mode, and by the discriminator below it is a
 * close call that lands on notification: nothing went wrong with the run.
 * What it says is how much of the pull-request boundary this run actually
 * had, which is a coverage statement. A gate below its pull-request-mode
 * minimum never lands here: it is could-not-run. What is left is an intent
 * gate judging a contract imported for this run from the base, and a
 * product with no pull-request mode at all (none today).
 */
function trustBaseWithheldNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    const withheld = gate.trustBase?.withheld;
    if (withheld === undefined || withheld === null) {
      return [];
    }
    return [
      {
        id: 'conductor/trust-base-not-passed',
        message:
          `The ${gate.role} gate (${gate.product}) did NOT run in pull-request mode: it was not ` +
          `handed --trust-base ${gate.trustBase?.ref ?? 'the base ref'}. ${withheld}`,
        details: {
          role: gate.role,
          product: gate.product,
          productVersion: gate.productVersion,
          ref: gate.trustBase?.ref ?? null,
          reason: withheld,
        },
      },
    ];
  });
}

/**
 * The node_modules/.bin candidates a pull-request run declined to take.
 *
 * ONE NOTIFICATION FOR THE RUN, not one per gate. This is a statement about
 * the run's mode: node_modules/.bin is not a location a pull-request run has,
 * and in the repository shape it happens in most, gates installed as
 * devDependencies and nothing else, it is true of every gate at once.
 *
 * A NOTE, by the discriminator above, and not a close call. Nothing went
 * wrong, nobody's code is at fault, and the gates still ran: it says WHERE the
 * program that ran came from, which is a coverage statement in the same shape
 * as the withheld one. When the skip actually cost a gate its run, that gate's
 * own could-not-run result carries the remedy, so a consumer reading only
 * results still learns what to do.
 */
function nodeModulesSkippedNotifications(result: RunResult): Notification[] {
  const skipped = result.gates.flatMap((gate) =>
    gate.nodeModulesSkipped === undefined
      ? []
      : [{ role: gate.role, product: gate.product, path: gate.nodeModulesSkipped }]
  );
  if (skipped.length === 0) {
    return [];
  }
  return [
    {
      id: 'conductor/node-modules-skipped',
      message:
        'Resolution did NOT consult node_modules/.bin on this pull-request run: ' +
        `${skipped.map((entry) => `${entry.role} (${entry.product}) at ${entry.path}`).join(', ')}. ` +
        'What is installed there is chosen by the head own manifest and lockfile, so no ref ' +
        'approves it. Each of those gates was resolved from PATH or from an absolute command: ' +
        'instead, or reported as could-not-run with the install remedy.',
      details: { ref: result.trustBase?.ref ?? null, skipped },
    },
  ];
}

/**
 * A family gate that ran from PATH because the repository's own
 * node_modules/.bin, where resolution looks first, had no copy of it (issue
 * 185). ONE PER GATE, unlike node-modules-skipped: it is a statement about
 * one gate's install, not about the run's mode. A NOTE, by the discriminator
 * above: the gate ran and nothing went wrong; it says which build ran. No
 * machine path: the PATH copy's absolute path stays in the job log line.
 */
function pathFallbackNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    const fallback = gate.pathFallback;
    if (fallback === undefined) {
      return [];
    }
    const version = gate.productVersion === null ? '' : versionCharacters(gate.productVersion);
    return [
      {
        id: PATH_FALLBACK,
        message:
          `The ${gate.role} gate (${gate.product} ${version === '' ? '(version unknown)' : version}) ran from PATH: ` +
          `it is not in ${fallback.lookedFirst}, where conductor looks first. Resolution and the verdict are unchanged.`,
        details: {
          role: gate.role,
          product: gate.product,
          lookedFirst: fallback.lookedFirst,
          source: 'path',
          version: version === '' ? null : version,
        },
      },
    ];
  });
}

/**
 * A gate whose resolved binary reported a version other than the one the
 * run was pinned to (the Action's CONDUCTOR_EXPECTED_* variables), from any
 * location: a node_modules/.bin devDependency, PATH, or a policy command.
 * A NOTE: it says which build was found, a statement in the same shape as
 * node-modules-skipped, and the gate's own outcome (a version-skew
 * could-not-run since 0.13.0) is reported on its own, at its own level.
 * The path is carried only when it is repository-relative (node_modules);
 * a PATH binary's absolute machine path stays in the job log line.
 */
function versionSkewNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) => {
    const skew = gate.versionSkew;
    if (skew === undefined) {
      return [];
    }
    const found = skewFound(skew);
    return [
      {
        id: 'conductor/version-skew',
        message:
          `The ${gate.role} gate (${gate.product}) reported version ${found}, but this run expects ` +
          `${skew.expected} (the version the action pinned); it was resolved from ${skewPlace(skew)}. ` +
          'Resolution is unchanged; the gate was not run and is could-not-run (version-skew).',
        details: {
          role: gate.role,
          product: gate.product,
          expected: skew.expected,
          found,
          source: skew.source,
          ...(skew.source === 'node_modules' ? { path: skew.path } : {}),
        },
      },
    ];
  });
}

/**
 * A passthrough option that is a gate's own setting under a name conductor
 * also uses (gitleaks' `options.timeout`), as notifications. A NOTE: nothing
 * went wrong, and the gate's own outcome, whatever it was, is reported on its
 * own. It says which deadline is whose.
 */
function gateOwnOptionNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) =>
    gate.gateOwnOption === undefined
      ? []
      : [
          {
            id: 'conductor/option-is-gate-own',
            message: gate.gateOwnOption,
            details: { role: gate.role, product: gate.product, option: 'timeout' },
          },
        ]
  );
}

/**
 * The gates the policy file told not to decide anything, as notifications.
 *
 * These are written in TWO places on purpose, and neither one is redundant:
 *
 *  - `properties.enforced` on the gate's own run. That is the natural owner
 *    of the fact, because enforcement is a property of the gate rather than
 *    of any one finding, and it sits where a consumer already looks to find
 *    out whose results these are. It is emitted for enforced gates too, so
 *    an absent property never has to be read as either answer.
 *
 *  - a notification in the umbrella's run, always. The run-level property cannot
 *    carry the case that matters most: a gate that NEVER RAN produces
 *    no run of its own, by the rule at the top of this file, so the only
 *    place left to say "and it was not enforced, which is why this log
 *    reports exit 0 with a gate that verified nothing" is the umbrella's
 *    own run. Emitting the note only in that case would make it look like
 *    an error report rather than a statement about coverage, so it is
 *    emitted for every unenforced gate.
 *
 * What is deliberately NOT done: touching the results themselves. A
 * critical finding stays critical, and `blocking` stays whatever the gate
 * decided. Enforcement is this repository's policy about the exit code, and
 * writing it into the field a code-scanning UI uses to describe the finding
 * would make the finding lie about what the gate found.
 */
function unenforcedNotifications(result: RunResult): Notification[] {
  return result.gates
    .filter((gate) => !gate.enforce)
    .map((gate) => {
      // The GATE'S own blocking findings, which is why the umbrella's are
      // filtered out rather than counted. A gate that could not run carries
      // the umbrella's own blocking gate-missing finding in this same list,
      // and counting it made this object say the gate blocked one thing and
      // also that it never ran, which are opposite claims. Filtering by
      // product rather than special-casing couldNotRun, because the question
      // this number answers is "what did the gate say", and the umbrella's
      // own findings are never the gate's answer.
      const blocking = gate.findings.filter(
        (finding) => finding.blocking && finding.product !== UMBRELLA_DRIVER_NAME
      ).length;
      // Through gateExitBlocks, like every other reader of a non-zero child
      // exit: under present-on-base: report an osv exit of 1 can be one that
      // does not block, and saying only "exited 1" there would read as a
      // block the exit code never had.
      const exitBlocks = gateExitBlocks(gate);
      const what =
        gate.couldNotRun !== null
          ? `It could not run (${gate.couldNotRun.reason}), and nothing was checked by it.`
          : `It reported ${blocking} blocking finding(s) and exited ${gate.exitCode ?? -1}` +
            (exitBlocks || gate.baseComparison === undefined
              ? '.'
              : ', which does not block here: every finding was already on the base branch, under present-on-base: report.');
      return {
        id: 'conductor/gate-not-enforced',
        message:
          `The ${gate.role} gate (${gate.product}) has enforce: false, so its verdict did not ` +
          `reach the exit code. ${what}`,
        details: {
          role: gate.role,
          product: gate.product,
          enforced: false,
          couldNotRun: gate.couldNotRun === null ? null : gate.couldNotRun.reason,
          blockingFindings: blocking,
          exitBlocks,
        },
      };
    });
}

/**
 * A gate's run facts for its SARIF run, plus the base comparison when one
 * ran (the vulnerabilities gate on a compared pull-request run): the ref, the
 * two counts and the base policy's present-on-base value. not-scanned is in
 * the gate's own run details already.
 */
function runDetails(gate: GateOutcome): Record<string, unknown> {
  const comparison = gate.baseComparison;
  if (comparison === undefined) {
    return gate.run.details;
  }
  return {
    ...gate.run.details,
    'baseline-ref': comparison.ref,
    introduced: comparison.introduced,
    'present-on-base': comparison.presentOnBase,
    'present-on-base-policy': comparison.policy,
  };
}

/**
 * Whether a could-not-run reason means the gate's CHECK was spawned, which
 * is what earns a gate its own run (the rules at the top of this file).
 *
 * Total over CouldNotRunReason, not a set with a default: a reason added to
 * the union without a decision here is a compile error rather than a gate
 * silently landing on one side. `true` and `false` are decided by the
 * reason alone; 'head-exited' means the gate's check ran only when it
 * exited, which is when the outcome carries an exit code (the
 * vulnerabilities gate's emptied-lockfile check runs either after a head
 * scan or, with no lockfile handed, instead of one); 'by-step' is the
 * timed-out reason, decided by which spawn was stopped.
 *
 * NEVER RAN, and why:
 *  - binary-missing, configured-command-missing: nothing to spawn.
 *  - spawn-failed: the spawn itself errored, which in practice is a program
 *    that could not be executed. Erring toward no run is the safe side of
 *    the rule: a missing run loses tool status the umbrella's result still
 *    carries, a wrong run puts a tool's name on something it did not do.
 *  - preparation-failed, history-shallow: decided before any check spawn.
 *  - trust-base-unverified, gate-program-refused, gate-version-unsupported,
 *    version-skew, version-unverified: the umbrella declined to run the
 *    check. At most the version probe ran, and a probe is not the analysis.
 *
 * RAN AND FAILED, and why:
 *  - gate-error: the check exited with a code that is not a verdict, was
 *    killed by a signal, or exited clean while logging an error.
 *  - report-missing: the check exited with a verdict and wrote no report.
 *  - unparseable-output: the check's output could not be read or
 *    normalized.
 *  - timed-out at the scan step: the check was started and stopped at its
 *    limit; at base-check, when the head scan exited first.
 *  - lockfile-emptied, lockfile-emptied-unverified: when the head scan
 *    exited, the check ran and its verdict could not be trusted.
 */
const CHECK_RAN: Record<CouldNotRunReason, boolean | 'head-exited' | 'by-step'> = {
  'binary-missing': false,
  'configured-command-missing': false,
  'spawn-failed': false,
  'preparation-failed': false,
  'history-shallow': false,
  'trust-base-unverified': false,
  'gate-program-refused': false,
  'gate-version-unsupported': false,
  'version-skew': false,
  'version-unverified': false,
  'gate-error': true,
  'report-missing': true,
  'unparseable-output': true,
  'timed-out': 'by-step',
  'lockfile-emptied': 'head-exited',
  'lockfile-emptied-unverified': 'head-exited',
};

/**
 * Whether this gate's check ran, so whether it gets a run of its own.
 * True for a gate that completed. Exported so the table above can be tested
 * directly.
 */
export function gateCheckRan(gate: Pick<GateOutcome, 'couldNotRun' | 'exitCode'>): boolean {
  const couldNotRun = gate.couldNotRun;
  if (couldNotRun === null) {
    return true;
  }
  // A reason from outside the union (a hand-built outcome, a newer runner)
  // reads as never ran, the side of the rule that claims nothing.
  const decision = CHECK_RAN[couldNotRun.reason] ?? false;
  if (decision === 'head-exited') {
    return gate.exitCode !== null;
  }
  if (decision === 'by-step') {
    const step = couldNotRun.timedOut?.step;
    return step === 'scan' || (step === 'base-check' && gate.exitCode !== null);
  }
  return decision;
}

/** The reason a gate that ran did not complete, on that gate's own run. */
function didNotCompleteNotifications(gate: GateOutcome): Notification[] {
  const couldNotRun = gate.couldNotRun;
  if (couldNotRun === null) {
    return [];
  }
  return [
    {
      id: GATE_DID_NOT_COMPLETE,
      level: 'error',
      message:
        `${gate.product} ran and did not complete (${couldNotRun.reason}), so nothing was verified ` +
        `by this run: ${couldNotRun.detail}` +
        (couldNotRun.gateSaid === undefined ? '' : ` The gate said: "${couldNotRun.gateSaid}"`),
      details: {
        role: gate.role,
        product: gate.product,
        reason: couldNotRun.reason,
        exitCode: gate.exitCode,
        ...(couldNotRun.timedOut === undefined ? {} : { timedOut: couldNotRun.timedOut }),
        ...(couldNotRun.gateSaid === undefined ? {} : { gateSaid: couldNotRun.gateSaid }),
      },
    },
  ];
}

/**
 * Renders a whole run as one SARIF log.
 *
 * `umbrellaVersion` names this package's own version, used only for the
 * umbrella's own run. Passed in rather than read from disk so this module
 * stays free of filesystem access.
 */
export function renderSarif(result: RunResult, umbrellaVersion: string): string {
  const runs: Array<Record<string, unknown>> = [];

  for (const gate of result.gates) {
    const own = gate.findings.filter((finding) => finding.product === gate.product);
    // A gate that never ran did nothing a run could describe; the only
    // findings about it belong to the umbrella, and they go in the umbrella's
    // run. A gate that ran and failed keeps its run (gateCheckRan). Own
    // findings always earn one, as they did before.
    if (!gateCheckRan(gate) && own.length === 0) {
      continue;
    }
    // The stage sits beside the enforcement flag because the two answer the
    // same question about a published log: how much of the policy this run
    // actually represents. Without it a commit-stage log and a full one are
    // indistinguishable for any gate that appears in both.
    // contractSource and baseRef sit beside the enforcement flag and the
    // stage for the same reason those two do: they say what this run's
    // results are ABOUT. A drift finding measured against an imported spec
    // and one measured against a contract somebody approved by hand are
    // different claims, and so are one over a branch diff and one over an
    // index.
    runs.push(
      makeRun(gate.product, gate.productVersion, own, fallbackLocationFor(gate), {
        enforced: gate.enforce,
        stage: gate.stage,
        ...(gate.intent === undefined
          ? {}
          : { contractSource: gate.intent.contractSource, baseRef: gate.intent.baseRef }),
        // What 0.10.0 would have chosen, when the branch-name convention now
        // chooses a different spec. Reporting only, for one minor release.
        ...(gate.intent?.contractSource.kind === 'imported' &&
        gate.intent.contractSource.match !== undefined &&
        gate.intent.contractSource.match.legacy !== null
          ? { legacySelection: gate.intent.contractSource.match.legacy }
          : {}),
        // The gate's own run facts (issue #72: the lockfiles the umbrella
        // handed osv-scanner, and dep-guard's online-lookup reporting), the
        // same bag the text report renders as scalars. Carried verbatim and
        // only when there is something in it, so a gate that reports none of
        // this keeps the properties shape it had before.
        ...(Object.keys(runDetails(gate)).length === 0 ? {} : { details: runDetails(gate) }),
        // The ecosystems the vulnerabilities gate's verdict does not cover,
        // each with why, as the gate's line in the text report ends with
        // them. Only on a partial run: a fully covered gate keeps the shape
        // it had. Reporting only, like every other property here.
        ...(gate.notCovered === undefined || gate.notCovered.length === 0 ? {} : { notCovered: gate.notCovered }),
      }, {
        executionSuccessful: gate.couldNotRun === null,
        notifications: didNotCompleteNotifications(gate),
      }, ranProposedPolicy(result))
    );
  }

  // Still RESULTS, deliberately, and the asymmetry with the three above is
  // the point. gate-missing and gate-failed are the fail-closed posture made
  // visible: a gate that could not run means a class of problem went
  // unlooked-for on this change, and a reviewer scanning a pull request's
  // alerts has to meet that as an alert rather than as tool status. The
  // three below it are statements about how much of the policy this run
  // represents, which is the tool describing itself.
  const umbrellaFindings = [
    ...result.gates
      .flatMap((gate) => gate.findings)
      .filter((finding) => finding.product === UMBRELLA_DRIVER_NAME),
    ...diagnosticFindings(result),
  ];

  const notifications = [
    ...deferredNotifications(result),
    ...excludedNotifications(result),
    ...treeUnchangedNotifications(result),
    ...skippedNotifications(result), ...emptyChangeSetNotifications(result), ...nothingToScanNotifications(result), ...baseMovedNotifications(result),
    ...unenforcedNotifications(result),
    ...legacyStateDirNotifications(result),
    ...weakMatchNotifications(result),
    ...trustBaseRefusedNotifications(result),
    ...proposalRunNotifications(result),
    ...programRefusedNotifications(result),
    ...proposalNotifications(result),
    ...trustBaseWithheldNotifications(result),
    ...nodeModulesSkippedNotifications(result),
    ...pathFallbackNotifications(result),
    ...versionSkewNotifications(result),
    ...intentWarningNotifications(result),
    ...gateOwnOptionNotifications(result),
  ];
  // Only onto a list that is already non-empty: the preview never earns the
  // umbrella's run on its own.
  if (notifications.length > 0) {
    notifications.push(...previewNotifications(result));
  }

  // Notifications earn the run on their own. Before this, the umbrella run
  // existed only when it had findings and a deferred gate was one; without
  // this clause a commit-stage log would say nothing whatever about the gate
  // that did not run there.
  //
  // A REFUSAL EARNS IT UNCONDITIONALLY, and that clause is not redundant with
  // the two beside it even though a refusal always adds a notification: it
  // says out loud that the worst run this tool can have is the one case where
  // an empty log is not acceptable. `{"runs": []}` was the output when the
  // base ref could not be read and the head's inventory named no gate, and an
  // empty log uploads cleanly and is indistinguishable from a repository
  // nobody scanned.
  if (
    umbrellaFindings.length > 0 ||
    notifications.length > 0 ||
    (result.trustBase?.refusal ?? null) !== null
  ) {
    runs.push(
      makeRun(
        UMBRELLA_DRIVER_NAME,
        umbrellaVersion,
        umbrellaFindings,
        POLICY_FILE_NAME,
        // On the umbrella's run rather than on any gate's, because it is a
        // fact about the whole run: every gate that could take the flag was
        // handed this same ref. A consumer reading only the log can then tell
        // a pull-request run from an ordinary one without parsing sentences.
        result.trustBase === null
          ? undefined
          : { trustBase: sarifTrustBase(result.trustBase) },
        {
          // A claim about whether the analysis completed, taken from the
          // gates rather than from the exit code: an unenforced gate that
          // could not run leaves the run at exit 0, and nothing was checked
          // by it either way. Written whenever this run is written, in both
          // directions.
          // A refusal is false whatever the gate list says, and with an
          // empty inventory `every` over nothing is vacuously true, which
          // would have claimed the analysis completed on the one run where
          // nothing was even attempted.
          executionSuccessful:
            (result.trustBase?.refusal ?? null) === null &&
            result.gates.every((gate) => gate.couldNotRun === null),
          notifications,
        },
        ranProposedPolicy(result)
      )
    );
  }

  return JSON.stringify({ $schema: SARIF_SCHEMA, version: '2.1.0', runs }, null, 2);
}

/**
 * The base branch moved past the merge ref, as a notification: what this run
 * was judged against is a statement about the run. The same sentence as the
 * text report.
 */
function baseMovedNotifications(result: RunResult): Notification[] {
  return baseMovedSentences(result).map((message) => ({
    id: 'conductor/base-moved',
    message,
    details: { ref: result.trustBase?.ref ?? null, baseTip: result.trustBase?.baseTip ?? null },
  }));
}

/**
 * An intent gate that ran with a contract on no changed paths, as a notification:
 * how much a run covered, by the rule at skippedNotifications. In the gate's own
 * namespace, like its no-contract skip, with the words of the verdict sentence. A
 * gate with no contract is left to that skip, which already says it checked nothing.
 */
function emptyChangeSetNotifications(result: RunResult): Notification[] {
  return result.gates
    .filter((gate) => intentEmptyChangeSet(gate) && !intentCheckedNothing(gate))
    .map((gate) => ({
      id: `${gate.product}/empty-change-set`,
      message: `${intentNothingWording(gate)}.`,
      details: { role: gate.role, product: gate.product, reason: 'empty-change-set' },
    }));
}

/**
 * The gate diagnostics the log carries as a notification, never a result:
 * nothing to scan (no lockfile), and nothing scanned (dep-guard or
 * vault-guard on an empty staged set, or vault-guard reporting 0 files).
 */
const NOTHING_TO_SCAN = 'conductor/nothing-to-scan';
const NOTHING_SCANNED = 'conductor/nothing-scanned';
const COVERAGE_NOTES: ReadonlySet<string> = new Set([NOTHING_TO_SCAN, NOTHING_SCANNED]);

/**
 * A gate with nothing to scan, as a notification.
 *
 * True on every run until somebody adds a lockfile, so by the rule at
 * skippedNotifications it says how much a run covered and is not a result. The
 * sentence is the gate's diagnostic, unchanged, which the text report prints too.
 * The nothing-scanned note (an empty staged set, or 0 files reported) is the
 * same kind of statement and is carried the same way, with its reason.
 */
function nothingToScanNotifications(result: RunResult): Notification[] {
  return result.gates.flatMap((gate) =>
    gate.diagnostics
      .filter((diagnostic) => COVERAGE_NOTES.has(diagnostic.code))
      .map((diagnostic) => ({
        id: diagnostic.code,
        message: diagnostic.message,
        details: {
          role: gate.role,
          product: gate.product,
          // Why, as one of two fixed words, on a nothing-scanned note only.
          ...(diagnostic.code === NOTHING_SCANNED && gate.nothingScanned !== undefined
            ? { reason: gate.nothingScanned }
            : {}),
        },
      }))
  );
}
