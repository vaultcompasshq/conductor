// THE SUMMARY ABOVE THE REPORT: a few lines a person reads first, on the
// pull request comment and on the step summary, rendered by this one module
// for both (scripts/pr-comment.mjs for the comment, scripts/step-summary.mjs
// for the gates step in action.yml). Today's text stays whole underneath it.
//
// IT NEVER SAYS MORE THAN THE REPORT. Everything here is read from the
// report's head block (readHead, scripts/lib/pr-comment.mjs), whose lines
// are closed shapes, and from every line under it down to the verdict
// sentence, read by a closed grammar (readBody): each line is shown, known
// not to narrow the verdict, or the report is one this does not understand.
// IT NEVER ASSERTS AN ABSENCE: nothing here says there are no limits, no
// notes or nothing else to know; with nothing to lift there is no Limits
// block, and the summary always ends with a sentence that defers to the
// report. The result word of a gate comes from its own
// per-gate line by a total mapping; when any part does not fit (a count that
// does not add up, a finding that names a gate with nothing blocking, a
// next-step line for a gate the table does not show as blocked) the whole
// summary is left out, with one line saying so, and the comment and the step
// summary are otherwise what they were before the summary existed. A wrong
// "passed" is the failure this is built against: "passed" is printed only
// for a gate whose line says it ran, exited 0, had 0 blocking findings,
// checked something and is enforced, on a run whose token agrees.
//
// EVERYTHING FROM THE REPORT THAT A PULL REQUEST CAN CHOOSE (a path, a
// package, a rule id, a note's message) is printed inside an inline code
// span, which GitHub renders as text: no mention, issue reference, link,
// autolink, emphasis or HTML. A backtick becomes an apostrophe (summaryField,
// src/escape.ts, does the same) so the span cannot be closed, every character
// outside printable ASCII becomes a backslash-u escape of four hex digits (as
// escapeNonAscii in src/escape.ts writes it), and inside a table cell a pipe
// becomes that escape of itself (007c), so no row or column can be forged.
// Gate roles, products, reasons, counts and commit ids are closed shapes or
// numbers and are printed as they are.

import { readHead } from './pr-comment.mjs';

/** The one line printed instead of a summary that could not be built. */
export const SUMMARY_UNBUILT =
  'Summary not shown: this report could not be read into a short summary, so only the full text below is given.';

/** The longest summary, in characters. Over it, none is shown (fail closed). */
export const SUMMARY_LIMIT = 12000;

/** How many findings a blocked gate's cell names, and how many lines of limits are listed (foldNotes). */
export const FINDINGS_PER_GATE = 3;
export const LIMITS_MAX = 10;
const NOTE_MAX = 400;
/** The existing-findings block, joined: longer than a note, and cut (marked) past this. */
const EXISTING_MAX = 2000;

/** A backslash and a u: the start of the escape escapeNonAscii writes. */
const ESC = String.fromCharCode(92) + 'u';

const ROLES = ['dependencies', 'secrets', 'intent', 'secrets-history', 'vulnerabilities'];
const PRODUCT_OF = {
  dependencies: 'dep-guard',
  secrets: 'vault-guard',
  intent: 'intent-guard',
  'secrets-history': 'gitleaks',
  vulnerabilities: 'osv-scanner',
};

/**
 * THE NOTES OF A GATE SECTION ARE TWO CLOSED LISTS. Every note line the
 * renderer prints in a gate section (`  note ID: ` for a gate's own note,
 * `  ! ID: ` for conductor's) has its id in exactly one of them, or the
 * report is one this does not understand and no summary is shown. The ids
 * are enumerated from src/output-text.ts and from the gates' own diagnostic
 * codes (the conductor/ ids conductor writes; dep-guard's, vault-guard's and
 * intent-guard's codes, which conductor carries through unchanged), and held
 * to the installed gates at the pinned versions by
 * scripts/tests/summary-codes.test.mjs, which fails on a code in neither.
 *
 * LIFTED_NOTES: each says the gate's answer covers less than its line
 * suggests, and is listed under "Limits of this run" in its own words.
 * `gate`: the only role whose section the id may appear in, or null for the
 * conductor/ ids, which may appear under any gate.
 */
const CONDUCTOR_LIFTED = [
  'conductor/nothing-scanned',
  'conductor/nothing-to-scan',
  'conductor/lockfiles-empty',
  'conductor/manifests-not-handed',
  'conductor/lockfile-no-longer-scanned',
  'conductor/requirements-not-pinned',
  'conductor/requirements-direct-only',
  'conductor/requirements-not-scanned',
  'conductor/base-comparison-unavailable',
  'conductor/blocking-count-mismatch',
  'conductor/blocking-threshold-unknown',
  'conductor/version-skew',
];
const DEP_GUARD_LIFTED = [
  'audit-anchor-differs',
  'audit-limits',
  'audit-no-tamper-comparison',
  'base-same-as-head',
  'check-single-name-only',
  'classification-input-unread',
  'delta-ambiguous-lock-entry',
  'delta-new-lock-entries',
  'delta-unknown-earlier-entry',
  'deny-entries-unread',
  'deny-entry-kept-from-comparison-side',
  'deny-head-config-invalid',
  'deny-kept-over-baseline',
  'deny-lockfile-acknowledged',
  'deny-lockfile-unread',
  'deny-nothing-to-judge',
  'deny-overrides-allow',
  'deny-review-overdue',
  'ignore-path-dropped',
  'ignore-path-project-kept',
  'ignore-path-unmatched',
  'local-name-file-unread',
  'local-name-listing-unread',
  'lockfile-binary-skipped',
  'lockfile-downgrade-acknowledged',
  'lockfile-format-manifest-only',
  'lockfile-missing',
  'lockfile-nested-changed',
  'lockfile-nested-ignored',
  'lockfile-nested-removed',
  'lockfile-not-read',
  'lockfile-outside-prefix',
  'lockfile-unread-comparison-side',
  'lockfile-unread-sibling',
  'manifest-alias-empty',
  'manifest-skipped-dirname',
  'manifest-unparsed',
  'multiple-lockfiles',
  'npm-lockfile-invalid-entry',
  'npm-lockfile-unverifiable-name',
  'npm-lockfile-v1',
  'npmrc-pin-unparseable',
  'online-check-unreachable',
  'online-deadline-exceeded',
  'online-local-name-not-sent',
  'online-local-name-unconfirmed',
  'online-names-unchecked',
  'path-outside-root',
  'pnpm-lockfile-invalid-entry',
  'pnpm-multi-document-lockfile',
  'pnpm-no-install-script-flag',
  'publish-age-allowed',
  'publish-age-package-unknown',
  'publish-age-private-origin-skipped',
  'publish-age-version-unknown',
  'pypi-names-not-checked',
  'pypi-private-index-skipped',
  'python-index-unread-comparison-side',
  'python-lockfile-unreadable',
  'python-name-invalid',
  'python-workspace-unconfirmed',
  'registered-squat-private-origin-skipped',
  'requirements-line-unread',
  'symlink-cycle',
  'symlinked-input-comparison-side',
  'tamper-resolution-unreadable',
  'typosquat-asymmetry-private-origin-skipped',
  'unknown-package-private-origin-skipped',
  'unknown-package-private-scope-skipped',
  'workspace-dir-unreadable',
  'workspace-duplicate-directory',
  'workspace-glob-unsupported',
  'workspace-link-unconfirmed',
  'workspace-pattern-unread-comparison-side',
];
const VAULT_GUARD_LIFTED = [
  'baseline.invalid',
  'baseline.outdated',
  'config.parse_error',
  'config.read_error',
  'config.unsafe_extra_pattern',
  'encoding.unsupported',
  'file.line_too_long',
  'file.read_error',
  'file.scan_timeout',
  'file.too_large',
  'file.type_mismatch',
  'fingerprint.cap_exceeded',
  'fs.permission_denied',
  'git.staged_files_failed',
  'git.warning',
  'pattern.invalid',
  'pattern.redos_unsafe',
  'pattern.too_long',
  'suppression.inline',
  'symlink.not_followed',
];
export const LIFTED_NOTES = [
  ...CONDUCTOR_LIFTED.map((id) => ({ id, gate: null })),
  ...DEP_GUARD_LIFTED.map((id) => ({ id, gate: 'dependencies' })),
  ...VAULT_GUARD_LIFTED.map((id) => ({ id, gate: 'secrets' })),
  { id: 'intent-guard/warning', gate: 'intent' },
];

/**
 * NOT_LIFTED_NOTES: notes known not to narrow the verdict, each with why.
 * They stay in the full report only.
 */
export const NOT_LIFTED_NOTES = [
  // Each under the gates conductor writes it for (src/gate-runner.ts), and
  // nowhere else: a kept note is known not to narrow a verdict only there.
  ...['dependencies', 'secrets', 'intent'].map((gate) => ({
    id: 'conductor/path-fallback',
    gate,
    why: 'where the gate program came from (PATH, not node_modules/.bin); the same gate checked the same files',
  })),
  {
    id: 'conductor/option-is-gate-own',
    gate: 'secrets-history',
    why: "an option (gitleaks' own --timeout) belongs to the gate, not to conductor; it changes nothing that was checked",
  },
  {
    id: 'conductor/option-overridden',
    gate: 'vulnerabilities',
    why:
      'options.no-resolve in the policy was not passed to osv-scanner, because requirements files are always scanned ' +
      'direct-only; what that leaves out is said by the conductor/requirements-direct-only note, which is lifted',
  },
  {
    id: 'baseline.entry_not_applied',
    gate: 'secrets',
    why:
      'a baseline entry that was not applied (vault-guard 1.16.0): the finding it used to accept is reported like any ' +
      'other finding and counted in the gate line, so the answer covers no less; the note says why it is reported again',
  },
];

/**
 * THE RESULT WORDS, a closed set. `group` orders the table: what blocked
 * first, then what did not run or could not be read, then what ran without
 * checking or was left out, then what passed. `unmapped` has no word: its
 * row shows the gate line's own words.
 */
export const RESULTS = {
  blocked: { word: 'blocked', group: 0 },
  advisory: { word: 'would block (advisory run)', group: 0 },
  proposalBlocks: { word: 'would block (proposal)', group: 0 },
  unenforcedBlocks: { word: 'not enforced', group: 0 },
  missing: { word: 'missing', group: 1 },
  couldNotRun: { word: 'could not run', group: 1 },
  unmapped: { word: null, group: 1 },
  checkedNothing: { word: 'checked nothing', group: 2 },
  skipped: { word: 'skipped', group: 2 },
  disabled: { word: 'disabled', group: 2 },
  unenforced: { word: 'not enforced', group: 2 },
  passed: { word: 'passed', group: 3 },
  proposalClean: { word: 'nothing would block (proposal)', group: 3 },
};

const GATE_PARTS = new RegExp(
  '^gate (dependencies|secrets|intent|secrets-history|vulnerabilities) ' +
    '\\((dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)(?: [^)]*)?\\): (.*)$'
);
const RAN = /^ran, (exit ([0-9]{1,3})|no exit code), ([0-9]{1,6}) blocking(, checked nothing)?(, not enforced)?$/;
const DID_NOT_RUN = /^did not run \(([a-z -]+)\)(?:, the action pinned [^,]+)?(, not enforced)?$/;
const MISSING_REASONS = new Set(['binary-missing', 'configured-command-missing']);
const SKIPPED = /^skipped \(([^)]+)\)$/;
const DISABLED = /^disabled \(enabled: false\)$/;

/**
 * What one per-gate line says, as a table row. Total: a state this does not
 * know maps to `unmapped`, whose row shows the line's own words, and never
 * to passed. Null for a line that is not a per-gate line at all.
 */
export function gateRow(line, token) {
  const parts = GATE_PARTS.exec(line);
  if (parts === null || PRODUCT_OF[parts[1]] !== parts[2]) {
    return null;
  }
  const [, role, product, state] = parts;
  const kind = String(token).replace(/ \([0-9]+\)$/, '');
  const row = {
    role,
    product,
    state,
    blocking: 0,
    enforced: true,
    ran: false,
    exit: null,
    result: RESULTS.unmapped,
    // Read from the gate's section (readSection), and the count line.
    reported: 0,
    reportedShown: 0,
    reportedEntries: [],
    hidden: 0,
    // The partial results of a gate that could not finish (readPartial).
    partial: null,
    threshold: null,
    offline: false,
    osvToml: false,
    lockfileCount: 0,
    unfrozen: false,
    indexBase: false,
  };
  const ran = RAN.exec(state);
  if (ran !== null) {
    row.ran = true;
    row.exit = ran[2] === undefined ? null : Number(ran[2]);
    row.blocking = Number(ran[3]);
    row.enforced = ran[5] === undefined;
    const nothing = ran[4] !== undefined;
    row.checkedNothing = nothing;
    if (!row.enforced) {
      row.result = row.blocking > 0 ? RESULTS.unenforcedBlocks : RESULTS.unenforced;
    } else if (row.blocking > 0) {
      // could-not-run (exit 2) does not hide what an enforced gate found:
      // its line still says what blocked.
      row.result =
        kind === 'blocked' || kind === 'could-not-run'
          ? RESULTS.blocked
          : kind === 'advisory-blocked'
            ? RESULTS.advisory
            : kind === 'proposal'
              ? RESULTS.proposalBlocks
              : RESULTS.unmapped;
    } else if (nothing) {
      row.result = RESULTS.checkedNothing;
    } else if (row.exit === 0) {
      // Only on a token that can stand beside a gate that passed.
      row.result =
        kind === 'proposal' || kind === 'proposal-nothing-checked'
          ? RESULTS.proposalClean
          : kind === 'nothing-checked'
            ? RESULTS.unmapped
            : RESULTS.passed;
    }
    return row;
  }
  const didNot = DID_NOT_RUN.exec(state);
  if (didNot !== null) {
    row.enforced = didNot[2] === undefined;
    row.result = MISSING_REASONS.has(didNot[1]) ? RESULTS.missing : RESULTS.couldNotRun;
    return row;
  }
  if (SKIPPED.test(state)) {
    row.result = RESULTS.skipped;
  } else if (DISABLED.test(state)) {
    row.result = RESULTS.disabled;
  }
  return row;
}

/**
 * Text from the report that a pull request can choose, made inert for
 * markdown: one inline code span, or '' for nothing. See the top of this file.
 */
export function inert(raw, max, { cell = false } = {}) {
  let text = String(raw).replace(/[^\x20-\x7e]/g, (ch) => `${ESC}${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  text = text.replace(/`/g, "'");
  if (cell) {
    text = text.replace(/\|/g, `${ESC}007c`);
  }
  text = text.replace(/ {2,}/g, ' ').trim();
  if (text.length > max) {
    text = `${text.slice(0, Math.max(0, max - 3))}...`;
  }
  return text === '' ? '' : `\`${text}\``;
}

const FINDING_PARTS = /^finding: BLOCKING (dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner) (.+)$/;
const OMITTED_FINDING = 'finding: (line omitted: unsafe characters)';
const FIRST_PLACE = /:([0-9]{1,9}): /;
const ANY_PLACE = /:[0-9]{1,9}: /g;
/** The only gates whose named subject is a file and a line. */
const LOCATED = new Set(['vault-guard', 'gitleaks']);
/** The longest named subject (src/output-text.ts, findingSummaryLines). */
const SUBJECT_MAX = 160;
const PACKAGE_SUBJECT =
  /^([^ ]+@[^ ]* (?:\([^()]*\)|[0-9]+ lockfiles)(?: fix [^ :]+| no fix listed)?(?: dev(?: in [0-9]+ of [0-9]+)?)?): /;

/**
 * A named-finding line in short form: the rule without its gate prefix, and
 * where. Null for a line that is not one.
 *
 * A FILE AND A LINE ONLY WHEN THEY ARE CERTAIN: only for the two secrets
 * gates, whose subject is one, from the first ":N: " of the line, and only
 * when nothing could make that the wrong place: the part before it holds no
 * ":" at all, the line holds no second ":N: " anywhere, and the line holds
 * no "..." anywhere, the mark of a subject cut short (a message with "..." in
 * it loses its place too: where the subject ends cannot be told). Otherwise a secrets finding shows its rule and
 * no place. Every other gate shows its subject as the report gives it, up to
 * its first ": ", and never as a file and a line.
 */
export function parseFinding(line) {
  const parts = FINDING_PARTS.exec(line);
  if (parts === null) {
    return null;
  }
  const [, product, rest] = parts;
  const space = rest.indexOf(' ');
  const first = space === -1 ? rest : rest.slice(0, space);
  const ruleToken = first.endsWith(':') ? first.slice(0, -1) : first;
  const after = first.endsWith(':') || space === -1 ? '' : rest.slice(space + 1);
  const rule = ruleToken.startsWith(product + '/') ? ruleToken.slice(product.length + 1) : ruleToken;
  const entry = { product, rule, file: null, line: null, subject: null };
  // How many findings an osv-scanner line stands for: its lockfile count, or
  // one for a line that names its single lockfile; null when the line shows
  // neither (a subject cut short). Every other gate's line is one finding.
  if (product === 'osv-scanner') {
    const many = OSV_NAMED_MANY.exec(after);
    entry.weight = many !== null ? Number(many[1]) : OSV_ONE.test(after) ? 1 : null;
  }
  if (after === '') {
    return entry;
  }
  if (LOCATED.has(product)) {
    const place = FIRST_PLACE.exec(after);
    const file = place === null ? '' : after.slice(0, place.index);
    if (
      file !== '' &&
      !file.includes(':') &&
      (after.match(ANY_PLACE) ?? []).length === 1 &&
      !after.includes('...') &&
      (file + ':' + place[1]).length <= SUBJECT_MAX
    ) {
      entry.file = file;
      entry.line = place[1];
    }
    return entry;
  }
  const pkg = PACKAGE_SUBJECT.exec(after);
  if (pkg !== null && (product === 'osv-scanner' || product === 'dep-guard')) {
    entry.subject = pkg[1];
    return entry;
  }
  const cut = after.indexOf(': ');
  const subject = cut <= 0 ? null : after.slice(0, cut);
  entry.subject = subject;
  return entry;
}

const NEXT_STEP_PARTS = new RegExp(
  '^next-step: (dependencies|secrets|intent|secrets-history|vulnerabilities) ' +
    '\\((dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)\\) blocked\\. ' +
    'Full report: add --gate \\1 --verbose to the same command\\. Where to record a reviewed finding: ' +
    '(https://github\\.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook\\.md#record-reviewed-findings)$'
);
const POINTER_COUNT = /^control-changes: count at report line ([1-9][0-9]{0,6}); /;
const POINTER_VERDICT = /; verdict at report line ([1-9][0-9]{0,6})$/;
const RULES_FROM = /^  pull-request mode: rules from ([^ ]+)\. [0-9]+ control change\(s\) /;
const NO_POLICY_ON = /^  pull-request mode: no policy on [^;]+; this run previews the policy this pull request adds\. /;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SECTION_HEADER = new RegExp('^(' + ROLES.join('|') + ')  (dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner) [^ ].*$');
const VERDICT_SENTENCE = /^verdict: exit ([0-2]), /;
const PREVIEW_HEADER = 'Preview under the proposed rules (does not affect the verdict)';
// The third group is K of ", the first K": how many blocking findings the
// named lines stand for. A conductor before K counted findings printed the
// number of lines there, which is what this reader counted itself.
const FINDINGS_COUNT = /^(?:findings|would block once the policy is on the base): ([0-9]+) \(([0-9]+) blocking\)(?:, the first ([0-9]{1,3}):$)?/;
const MORE = /^and ([0-9]+) more blocking$/;
const TRUST_BASE_REFUSED = /^trust-base: (?:refused|not given on a pull-request job), no rules were read and no gate ran$/;
const POINTER_PROPOSED = /; (?:0 proposed|([1-9][0-9]{0,6}) proposed, at report lines [0-9]+ to [0-9]+); verdict at report line [0-9]+$/;
/** Both sentences of src/output-text.ts#proposalCount: every gate's proposals are known, or a gate that could not run is named. */
const CHANGES_SENTENCE =
  /\. (([0-9]{1,7}) control change\(s\) proposed (?:in this pull request|(by the gates that ran; [a-z0-9 (),-]+ could not run, so the proposals of (?:that gate|those gates) are not known))\.)(?: |$)/;
const PLAIN_PASS = 'verdict: exit 0, every enabled gate ran and none blocked.';
const BLOCKED_VERDICT = /^verdict: exit [01], ([0-9]+) blocking finding\(s\) in ([0-9]+) of ([0-9]+) enforced gate\(s\)\./;
const COULD_NOT_RUN_VERDICT = /^verdict: exit 2, a gate could not run \(([a-z, -]*)\), so nothing here is a clean result\./;
/** The longest verdict sentence shown; a longer one means no summary, never a cut one. */
const VERDICT_MAX = 1500;
/** The one sentence the summary always ends with, true on every report. */
export const CLOSING = 'This is a short reading of the report below; the report is the record.';
const CLOSING_STEP_SUMMARY = 'This is a short reading of the report; the report is the record.';

/**
 * THE RUN-LEVEL LINES, a closed list: every line the head block carries about
 * the run as a whole (src/output-text.ts#runLevelLines, and the
 * nothing-scanned lines of src/output-text.ts#nothingScannedLines, which
 * readHead hands over with them). Each is shown in the summary, above the
 * table, in its own words; a line outside this list means a report this
 * does not understand, and no summary is shown. `rules`: the line says this
 * pull request changes the rules it is judged by, and is shown under that
 * title and named in the heading.
 */
export const RUN_LEVEL_LINES = [
  {
    shape: /^policy-removed: this pull request deletes \.guardrails\.yaml; once merged, nothing is enforced on the base branch and every pull-request run is refused until a policy is back on it$/,
    rules: true,
  },
  {
    shape: /^proposal: no \.guardrails\.yaml on the base branch, so nothing here was enforced; [0-9]+ would block once this policy is on the base branch$/,
    rules: false,
  },
  {
    shape: /^no-policy: this workflow checks nothing until \.guardrails\.yaml is on the base branch; run conductor init and merge it$/,
    rules: false,
  },
  { shape: /^present-on-base: [0-9]+ reported, not blocking$/, rules: false },
  {
    shape: /^intent-spec: (?:none chosen, two or more specs matched the branch equally|none chosen, this branch chose a spec before conductor 0\.11\.0|a different spec chosen than before conductor 0\.11\.0, see the report|weak match, see the intent gate in the report)$/,
    rules: false,
  },
  { shape: /^trust-base: (?:refused|not given on a pull-request job), no rules were read and no gate ran$/, rules: false },
  { shape: /^new in this pull request: [0-9]+ \(vulnerabilities gate; [0-9]+ already on the base\)$/, rules: false },
  {
    shape: /^nothing-scanned: (?:nothing is staged, so [0-9]+ gate\(s\) run on the staged set had nothing to scan|[0-9]+ gate\(s\) reported 0 files scanned)$/,
    rules: false,
  },
];

/**
 * THE FACTS LINE of a gate section: `key value` pairs, three spaces apart,
 * by a closed list of keys, each with its own value shape (FACT_VALUES,
 * below). An unknown key means no summary. The two that say less was checked
 * are lifted when above 0.
 */
const LIFTED_FACTS = new Set(['skipped-by-deadline', 'placeholderSkips']);

/**
 * THE LINES OF A GATE SECTION, a closed list of shapes, enumerated from
 * src/output-text.ts#gateSection in the order it prints them. Every line
 * under a section's header is exactly one of these, or a DETAIL LINE: a line
 * that directly follows a shape marked `details` (or another detail line of
 * it) and is indented deeper than that shape's line. Anything else means no
 * summary; there is no catch-all entry. `read` says what the summary does
 * with the line:
 * - kept: known not to narrow the verdict (the gate's row says it already,
 *   or it is detail the row is a short form of); it stays in the report.
 * - lifted: listed under Limits in its own words.
 * - note: a `  note ID: ` or `  ! ID: ` line, read by the two lists above.
 * - blocking: a blocking finding, counted in the row from the gate line.
 * - reported: a finding that does not block (`    report  `), counted and
 *   named in the row, and the rows add up to the count line.
 * - hidden: the findings the section does not show, by count.
 * - threshold, facts, contract: read for the row.
 * The output of a gate that did not run is its own shape, and only there. So
 * are the partial results of a gate that could not finish: their lead line,
 * whole, under the umbrella's own finding, where no line of the gate's output
 * can be; every line under it is a detail line (readPartial).
 */
const SECTION_SHAPES = [
  {
    shape: 'partial results',
    test: (line, at) => at.didNotRun && at.findingSeen && PARTIAL_LEAD.test(line),
    read: 'partial',
    details: true,
  },
  { shape: 'not covered', test: (line) => line.startsWith('  not covered: '), read: 'kept' },
  { shape: 'note', test: (line) => !line.startsWith('  note: ') && NOTE_LINE.test(line), read: 'note' },
  { shape: 'contract', test: (line) => line.startsWith('  contract: '), read: 'contract' },
  { shape: 'weak match', test: (line) => line.startsWith('  match: weak, '), read: 'lifted' },
  { shape: 'intent note', test: (line) => line.startsWith('  note: '), read: 'lifted' },
  { shape: 'chosen by', test: (line) => line.startsWith('  chosen by: '), read: 'kept' },
  { shape: 'blocking finding', test: (line) => line.startsWith('  BLOCKING  '), read: 'blocking', details: true },
  { shape: 'reported finding', test: (line) => line.startsWith('    report  '), read: 'reported', details: true },
  {
    shape: 'output of a gate that did not run',
    test: (line, at) => at.didNotRun && !at.findingSeen && /^ {4}[^ ]/.test(line),
    read: 'kept',
  },
  { shape: 'findings not shown', test: (line) => HIDDEN_LINE.test(line), read: 'hidden' },
  {
    shape: 'clearing steps',
    test: (line) => line.startsWith('  to clear a blocking advisory that lists a fix: '),
    read: 'kept',
    details: true,
  },
  { shape: 'threshold', test: (line) => THRESHOLD_LINE.test(line), read: 'threshold' },
  { shape: 'base comparison', test: (line) => line.startsWith('  base comparison  '), read: 'kept' },
  { shape: 'base comparison unavailable', test: (line) => line.startsWith('  base comparison unavailable for '), read: 'lifted' },
  { shape: 'facts', test: (line, at) => factParts(line, at.product) !== null, read: 'facts' },
  { shape: 'no contract', test: (line) => line.startsWith('  no contract: '), read: 'kept' },
  { shape: 'not enforced', test: (line) => line.startsWith('  not enforced: '), read: 'kept' },
];
const HIDDEN_LINE =
  /^  ([0-9]{1,9}) more finding\(s\) in this gate, not shown here: re-run with --verbose, or read the SARIF report \(--format sarif\)\. They count toward everything on this report\.$/;
/** The lead line of the partial results (src/output-text.ts#partialReportLines), whole: its count, and its words on blocking. */
const PARTIAL_LEAD =
  /^ {4}partial results, because this gate could not finish: ([0-9]{1,9}) finding\(s\) \(([0-9]{1,9} blocking|blocking threshold not known)\) it reported before it stopped\. They are not a complete result, and they change neither the verdict nor the exit code\.$/;
const PARTIAL_MANIFESTS =
  /^ {6}manifests, as the gate counted them: ((?:[0-9]{1,16} (?:found|judged|not judged)(?:, |$)){1,3})$/;
/** A finding's head line in the partial results, by its exact indent: marker, severity, rule, subject. */
const PARTIAL_FINDING = /^(?: {6}BLOCKING| {8}report| {7}finding) {2}([a-z]{1,20})\*? +([^ ]+)(?: {2}(.+))?$/;
/** A reported finding line: severity (padded), rule, and the subject when there is one. */
const REPORTED_PARTS = /^    report  ([a-z]+\*?) +([^ ]+)(?:  (.+))?$/;
/** A secrets gate's subject, file:line:column, and nothing else. */
const LOCATION = /^([^:]+):([0-9]{1,9}):[0-9]{1,9}$/;
/** An osv-scanner subject: one lockfile, or a count of them (the line stands for that many findings). */
const OSV_ONE = /^[^ ]+@[^ ]* \(/;
const OSV_MANY = /^[^ ]+@[^ ]* ([0-9]{1,6}) lockfiles  /;
/** The same count on a named-finding line of the head block, where runs of spaces are one. */
const OSV_NAMED_MANY = /^[^ ]+@[^ ]* ([0-9]{1,6}) lockfiles (?:fix |no fix listed)/;
/** dep-guard's own default threshold (failOn); another one is shown in its row. */
const DEPENDENCIES_DEFAULT_THRESHOLD = 'medium';
const THRESHOLD_LINE = /^  (threshold [^ ]+|threshold not reported)   suppressed ([0-9]+)   (?:ignored ([0-9]+)|ignored not reported)$/;
const NOTE_LINE = /^  (?:note|!) ([^\s:]+): (.*)$/;

/** The lines under the gate sections and above the verdict, a closed list of shapes too. */
const ASIDE_LINE = new RegExp(
  '^  (?:deferred  |skipped   |excluded  |tree-unchanged  |disabled  )(' + ROLES.join('|') + ')  (dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)  '
);
const TRUST_OK = [
  /^  pull-request mode: /,
  /^  only enabled, stage and enforce were taken from that policy; /,
  /^  proposed  /,
];
const NOT_IN_PR = new RegExp(
  '^  NOT in pull-request mode  (' + ROLES.join('|') + ')  (dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)  (.+)$'
);
const TRUST_SHOWN = [/^  The base branch moved past the merge ref this run is on, /, /^  node_modules\/\.bin not consulted: /];
const SEVERITY_NOTE = "* severity assigned by the umbrella; that gate reports no per-finding severity.";
const NOT_COVERED = /^not-covered: /;

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

class Unreadable extends Error {}
const need = (condition, why) => {
  if (!condition) {
    throw new Unreadable(why);
  }
};

function noteKind(id, role) {
  const fits = (entry) => entry.id === id && (entry.gate === null || entry.gate === role);
  if (LIFTED_NOTES.some(fits)) {
    return 'lifted';
  }
  if (NOT_LIFTED_NOTES.some(fits)) {
    return 'kept';
  }
  throw new Unreadable('a note this does not know');
}

/**
 * Every line between the report's count line and its verdict sentence, read
 * by a closed grammar: the not-covered lines, then blocks separated by one
 * blank line (a gate section under its header, the lines about gates that
 * did not run, the pull-request-mode block, the severity note, the existing
 * findings), then the verdict sentence. A line no shape fits, a section for a
 * gate the head block does not list as run, or no verdict sentence, means a
 * report this does not understand: unreadable, never a guess.
 *
 * Returns what the summary shows from it: the limits (lifted notes, facts and
 * lines, in their own words), the lines about the run as a whole, the gates
 * not in pull-request mode, and where the verdict sentence is.
 */
function readBody(lines, countAt, rows) {
  const limits = [];
  const runLines = [];
  const notInPr = [];
  const sections = new Set();
  let i = countAt + 1;
  while (NOT_COVERED.test(lines[i] ?? '')) {
    limits.push({ group: null, text: '- ' + inert(lines[i], NOTE_MAX) });
    i += 1;
  }
  for (;;) {
    need(i < lines.length, 'no verdict sentence under the gate sections');
    need(lines[i] === '', 'a line outside any block');
    i += 1;
    const first = lines[i] ?? '';
    if (VERDICT_SENTENCE.test(first)) {
      break;
    }
    const block = [];
    while (i < lines.length && lines[i] !== '') {
      block.push(lines[i]);
      i += 1;
    }
    need(block.length > 0, 'two blank lines');
    const header = SECTION_HEADER.exec(block[0]);
    if (header !== null) {
      const [, role, product] = header;
      need(PRODUCT_OF[role] === product, 'a section header for the wrong product');
      need(!sections.has(role), 'a gate section twice');
      sections.add(role);
      const row = rows.find((candidate) => candidate.role === role);
      need(row !== undefined && (row.ran || row.result === RESULTS.missing || row.result === RESULTS.couldNotRun), 'a section for a gate that did not run');
      readSection(block.slice(1), row, limits);
      continue;
    }
    if (ASIDE_LINE.test(block[0])) {
      for (const line of block) {
        const aside = ASIDE_LINE.exec(line);
        need(aside !== null && PRODUCT_OF[aside[1]] === aside[2], 'a line about a gate that did not run, of no known shape');
        need(rows.some((row) => row.role === aside[1] && !row.ran), 'a gate that did not run with no row saying so');
      }
      continue;
    }
    if (block[0].startsWith('  pull-request mode: ')) {
      for (const line of block) {
        const notIn = NOT_IN_PR.exec(line);
        if (notIn !== null) {
          need(PRODUCT_OF[notIn[1]] === notIn[2], 'a gate not in pull-request mode with the wrong product');
          notInPr.push(notIn[1]);
          runLines.push(line);
        } else if (TRUST_SHOWN.some((shape) => shape.test(line))) {
          runLines.push(line);
        } else {
          need(TRUST_OK.some((shape) => shape.test(line)), 'a pull-request-mode line of no known shape');
        }
      }
      continue;
    }
    if (block.length === 1 && block[0] === SEVERITY_NOTE) {
      continue;
    }
    if (block[0].startsWith('existing findings: ')) {
      need(block.slice(1).every((line) => line.startsWith('  ')), 'an existing-findings line of no known shape');
      // One line about the run: the renderer wraps its sentences, so the
      // wrapped lines are joined back into them.
      runLines.push({ line: block.map((line) => line.trim()).join(' '), max: EXISTING_MAX });
      continue;
    }
    throw new Unreadable('a block of no known shape under the count line');
  }
  const ranRoles = rows.filter((row) => row.ran || row.result === RESULTS.missing || row.result === RESULTS.couldNotRun);
  need(ranRoles.every((row) => sections.has(row.role)), 'a gate that ran with no section');
  return { limits, runLines, notInPr, verdictAt: i };
}

/**
 * THE VALUE OF EACH FACT, a closed shape per key, and THE KEYS OF EACH GATE
 * in the order the normalizers write them (run.details in src/normalize.ts,
 * and the two the umbrella adds to the vulnerabilities run in
 * src/gate-runner.ts). The facts line is split at each key OF ITS OWN GATE
 * that starts the line or follows the three-space separator; every key may
 * appear once, in that order, and every value must match its shape whole.
 * So only the values that can hold text, the two path lists (lockfiles,
 * describeLockfiles in src/normalize.ts, and not-scanned, notScannedDetail in
 * src/osv-coverage.ts) and the osv-scanner.toml suppressions, may hold the
 * separator. A path or a reason that holds another gate's key keeps it as
 * text; one that holds a key of its own gate splits the value, which then
 * fails its shape, comes twice or comes out of order: no summary.
 */
const INTEGER = /^[0-9]{1,12}$/;
const WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,40}$/;
const BOOLEAN = /^(?:true|false)$/;
const LISTED = /^(?:0|[0-9]{1,6} \(.*\))$/;
/**
 * intent-guard 1.13.1's drift.overall as String() prints it: a number from 0
 * to 100, either a rounded weighted score or a threshold from its own config,
 * which may be any finite number in that range (so a long fraction, or an
 * exponent below 1e-6).
 */
const DRIFT_SCORE = /^(?:100|[0-9]{1,2}(?:\.[0-9]{1,24})?|[1-9](?:\.[0-9]{1,20})?e-[0-9]{1,3})$/;
/** An advisory id as normalizeOsvScanner accepts it (OSV_FILTERED_ID, cut by cleanReason). */
const OSV_ID = /^[A-Za-z0-9._:-]{1,83}$/;
/** cleanReason's longest reason: 80 characters and a marker. */
const OSV_REASON_MAX = 83;
const OSV_IDS_SHOWN = 20;
/** The fixed words normalizeOsvScanner writes after the advisories osv-scanner.toml filtered. */
const OSV_TOML_TAIL = '; counted by osv-scanner once per advisory per lockfile; expiry not reported by osv-scanner';
const OSV_TOML_FACT = 'suppressed-by-osv-scanner.toml';
const FACT_VALUES = {
  mode: WORD,
  corpusBuiltAt: /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{1,20}Z$/,
  lockfileFormat: WORD,
  'online-flag': /^(?:passed|not passed)$/,
  online: BOOLEAN,
  lookups: INTEGER,
  'skipped-by-deadline': INTEGER,
  filesScanned: INTEGER,
  patternsActive: INTEGER,
  placeholderSkips: INTEGER,
  contractFound: BOOLEAN,
  contractFrozen: BOOLEAN,
  driftOverall: DRIFT_SCORE,
  driftAction: WORD,
  budgetAction: WORD,
  'entries-raw': INTEGER,
  'entries-distinct': INTEGER,
  lockfiles: LISTED,
  // Only on a run where two findings are one advisory under two ids (src/normalize.ts).
  'findings-alias-merged': INTEGER,
  'sources-with-findings': INTEGER,
  // A plain check, not a pattern built from the words.
  [OSV_TOML_FACT]: {
    test: (value) => value.length > OSV_TOML_TAIL.length && !value.startsWith(' ') && value.endsWith(OSV_TOML_TAIL),
  },
  'packages-read': INTEGER,
  'not-scanned': LISTED,
};
export const FACT_ORDER = {
  'dep-guard': ['mode', 'corpusBuiltAt', 'lockfileFormat', 'online-flag', 'online', 'lookups', 'skipped-by-deadline'],
  'vault-guard': ['filesScanned', 'patternsActive', 'placeholderSkips'],
  'intent-guard': ['contractFound', 'contractFrozen', 'driftOverall', 'driftAction', 'budgetAction'],
  gitleaks: ['entries-raw', 'entries-distinct'],
  'osv-scanner': ['lockfiles', 'findings-alias-merged', 'sources-with-findings', OSV_TOML_FACT, 'packages-read', 'not-scanned'],
};

/** A facts line's `[part, key, value]` parts for this gate, or null for a line of another shape. */
function factParts(line, product) {
  const order = Object.hasOwn(FACT_ORDER, product) ? FACT_ORDER[product] : null;
  if (order === null || !line.startsWith('  ') || line.startsWith('   ')) {
    return null;
  }
  const text = line.slice(2);
  const starts = [];
  for (const key of order) {
    for (let at = text.indexOf(key + ' '); at >= 0; at = text.indexOf(key + ' ', at + 1)) {
      if (at === 0 || text.startsWith('   ', at - 3)) {
        starts.push([at, key]);
      }
    }
  }
  starts.sort((x, y) => x[0] - y[0]);
  if (starts.length === 0 || starts[0][0] !== 0) {
    return null;
  }
  const parts = [];
  let rank = -1;
  for (let n = 0; n < starts.length; n++) {
    const [at, key] = starts[n];
    const end = n + 1 < starts.length ? starts[n + 1][0] - 3 : text.length;
    if (order.indexOf(key) <= rank || end < at + key.length + 1) {
      return null;
    }
    rank = order.indexOf(key);
    const value = text.slice(at + key.length + 1, end);
    if (!FACT_VALUES[key].test(value)) {
      return null;
    }
    // The suppressions follow sources-with-findings, as normalizeOsvScanner writes them.
    if (key === OSV_TOML_FACT && (parts.length === 0 || parts[parts.length - 1][1] !== 'sources-with-findings')) {
      return null;
    }
    parts.push([key + ' ' + value, key, value]);
  }
  return parts;
}

/**
 * The ids in the osv-scanner.toml suppressions, `<id> (<reason>)` joined by
 * ', ' as normalizeOsvScanner writes them, or null when the list is not of
 * that shape. A reason is text from a repository file and can hold the
 * separator, so the list is split at every place an entry can start: a
 * reason that forges an entry adds an id, which the count check in
 * readSection then refuses (each id is counted at least once and at most
 * once per lockfile).
 */
function osvTomlIds(value) {
  const list = value.slice(0, value.length - OSV_TOML_TAIL.length);
  const starts = [0];
  for (const match of list.matchAll(/\), (?=[A-Za-z0-9._:-]{1,83} \()/g)) {
    starts.push(match.index + 3);
  }
  const ids = [];
  for (let n = 0; n < starts.length; n++) {
    const entry = list.slice(starts[n], n + 1 < starts.length ? starts[n + 1] - 2 : list.length);
    const parts = /^([^ ]+) \((.*)\)$/.exec(entry);
    if (parts === null || !OSV_ID.test(parts[1]) || parts[2].length > OSV_REASON_MAX || ids.includes(parts[1])) {
      return null;
    }
    ids.push(parts[1]);
  }
  return { ids, list };
}

const indentOf = (line) => line.length - line.trimStart().length;

/**
 * One gate section, line by line, by SECTION_SHAPES. Sets on the row what it
 * shows: suppressed and ignored, the threshold, whether dep-guard made no
 * registry lookups, the intent contract's qualifiers, and the reported
 * findings (counted, and named for the cell).
 */
function readSection(block, row, limits) {
  const label = row.role + ' (' + row.product + ')';
  const at = { didNotRun: !row.ran, findingSeen: false, product: row.product };
  let parent = null;
  for (const line of block) {
    const shape = SECTION_SHAPES.find((entry) => entry.test(line, at));
    if (shape === undefined) {
      // A detail line: under a shape that has details, deeper than it.
      need(parent !== null && parent.details && indentOf(line) > parent.indent, 'a gate section line of no known shape');
      if (parent.partial) {
        readPartial(line, row);
      }
      continue;
    }
    parent = { indent: indentOf(line), details: shape.details === true, partial: shape.read === 'partial' };
    switch (shape.read) {
      case 'kept':
        break;
      case 'partial': {
        need(row.partial === null, 'a gate section line of no known shape');
        const lead = PARTIAL_LEAD.exec(line);
        row.partial = { total: Number(lead[1]), blocking: lead[2], manifests: null, entries: [] };
        break;
      }
      case 'lifted':
        limits.push({ group: label, text: '- ' + label + ': ' + inert(line, NOTE_MAX) });
        break;
      case 'note': {
        const note = NOTE_LINE.exec(line);
        if (noteKind(note[1], row.role) === 'lifted') {
          const message = inert(note[2], NOTE_MAX);
          limits.push({ group: label, text: noteLine(label, note[1], 1, false, message), note: { id: note[1], message, raw: note[2] } });
        }
        break;
      }
      case 'blocking':
        at.findingSeen = true;
        break;
      case 'reported':
        at.findingSeen = true;
        readReported(line, row);
        break;
      case 'hidden':
        need(row.hidden === 0, 'two lines of findings not shown in one section');
        row.hidden = Number(HIDDEN_LINE.exec(line)[1]);
        break;
      case 'threshold': {
        const threshold = THRESHOLD_LINE.exec(line);
        row.threshold = threshold[1];
        row.suppressed = Number(threshold[2]);
        row.ignored = threshold[3] === undefined ? 0 : Number(threshold[3]);
        break;
      }
      case 'contract':
        // The two qualifiers a passed intent row does not carry on its own.
        // The prefix is the renderer's own words before the path; the base
        // is the last part of the line, and no ref name holds a space.
        row.unfrozen = line.startsWith("  contract: the repository's own unfrozen draft ");
        row.indexBase = line.endsWith('   base: none, the git index');
        break;
      case 'facts':
        for (const [, key, value] of factParts(line, row.product)) {
          need(Object.hasOwn(FACT_VALUES, key), 'a fact this does not know');
          // The advisories osv-scanner.toml ignored, and why, in the
          // repository's own words: listed under Limits, cut and marked.
          if (key === 'lockfiles') {
            row.lockfileCount = Number(value.split(' ')[0]);
          }
          if (key === OSV_TOML_FACT) {
            // Every id first, short and of a fixed shape, so no reason can
            // push one past the cut; then the reasons, cut and marked.
            const parsed = osvTomlIds(value);
            need(parsed !== null, 'a gate section line of no known shape');
            row.osvToml = parsed.ids.length;
            const more = parsed.ids.length - OSV_IDS_SHOWN;
            limits.push({
              group: label,
              text:
                '- ' + label + ': ' + parsed.ids.length + (parsed.ids.length === 1 ? ' advisory' : ' advisories') +
                ' ignored by osv-scanner.toml: ' +
                parsed.ids.slice(0, OSV_IDS_SHOWN).map((id) => inert(id, OSV_REASON_MAX)).join(', ') +
                (more > 0 ? ', and ' + more + ' more ids in the full report' : '') +
                '. Reasons, as written in that file: ' + inert(parsed.list, NOTE_MAX) +
                '. Counted by osv-scanner once per advisory per lockfile; expiry not reported by osv-scanner.',
            });
          }
          if (LIFTED_FACTS.has(key) && value !== '0') {
            limits.push({ group: label, text: '- ' + label + ': ' + inert(key + ' ' + value, NOTE_MAX) });
          }
          // dep-guard's own claim that it made no registry lookups, or, from a
          // dep-guard that makes no claim, that conductor did not ask for any.
          if (key === 'online' && value === 'false') {
            row.offline = 'no registry lookups';
          } else if (key === 'online-flag' && value === 'not passed') {
            row.offline = 'registry lookups not requested';
          }
        }
        break;
      default:
        throw new Unreadable('a gate section line of no known shape');
    }
  }
  // normalizeOsvScanner writes the suppressions only with a count above 0;
  // osv-scanner counts each id once per lockfile that carries it.
  need(
    row.osvToml === false || (row.suppressed >= row.osvToml && row.suppressed <= row.osvToml * row.lockfileCount),
    'a gate section line of no known shape'
  );
}

/**
 * A reported finding line, for the row of a gate that ran. A gate that did
 * not run carries the umbrella's own finding, which the count line does not
 * count, so it is not counted here either.
 */
function readReported(line, row) {
  const parts = REPORTED_PARTS.exec(line);
  need(parts !== null, 'a reported finding this cannot read');
  if (!row.ran) {
    return;
  }
  const [, , ruleId, subject = ''] = parts;
  const entry = sectionEntry(row.product, ruleId, subject);
  if (row.product === 'osv-scanner') {
    // One line per advisory on one installed package, however many
    // lockfiles carry it: the line counts that many findings.
    const many = OSV_MANY.exec(subject);
    need(many !== null || OSV_ONE.test(subject), 'a reported finding this cannot read');
    entry.weight = many === null ? 1 : Number(many[1]);
  }
  row.reportedShown += entry.weight;
  row.reportedEntries.push(entry);
}

/** A section's finding line as an entry: the rule without its gate prefix, and a place only when certain. */
function sectionEntry(product, ruleId, subject) {
  const rule = ruleId.startsWith(product + '/') ? ruleId.slice(product.length + 1) : ruleId;
  const entry = { product, rule, file: null, line: null, subject: null, weight: 1 };
  if (LOCATED.has(product)) {
    // A place only when it is certain: the whole subject is one file:line:col,
    // with no run of two spaces (a rule id with one in it shifts the subject)
    // and no "..." anywhere.
    const place = LOCATION.exec(subject);
    if (place !== null && !subject.includes('  ') && !subject.includes('...') && subject.length <= SUBJECT_MAX) {
      entry.file = place[1];
      entry.line = place[2];
    }
  }
  return entry;
}

/**
 * One line under the lead of the partial results. A finding's head line is
 * named, up to FINDINGS_PER_GATE; a line of any other shape (a message, a head
 * line this cannot read) is passed over, since the lead line has the counts.
 * Nothing here is added to a count the rest of the summary is checked against.
 */
function readPartial(line, row) {
  const manifests = PARTIAL_MANIFESTS.exec(line);
  if (manifests !== null) {
    row.partial.manifests = manifests[1];
    return;
  }
  const parts = PARTIAL_FINDING.exec(line);
  if (parts === null || row.partial.entries.length > FINDINGS_PER_GATE) {
    return;
  }
  const [, severity, ruleId, subject = ''] = parts;
  const entry = sectionEntry(row.product, ruleId, subject);
  if (!LOCATED.has(row.product) && subject !== '') {
    entry.subject = subject;
  }
  row.partial.entries.push({ severity, entry });
}

/** The partial results of a gate that could not finish, for its row. */
function partialWords({ total, blocking, manifests, entries }) {
  const shown = entries.slice(0, FINDINGS_PER_GATE).map(({ severity, entry }) => severity + ' ' + entryWords(entry));
  const named =
    shown.length === 0
      ? 'see the full report'
      : shown.join('; ') + (entries.length > shown.length ? '; and more in the full report' : '');
  return (
    'partial results from before it stopped, not counted in the verdict: ' +
    plural(total, 'finding', 'findings') + ' (' + blocking + '): ' + named +
    (manifests === null ? '' : '; manifests as the gate counted them: ' + manifests)
  );
}

/**
 * The reported findings of each gate, so the rows add up to the count line,
 * or no summary. A section shows its findings blocking first and rolls up
 * the rest past its cap, so a section that shows a reported finding and
 * hides some hides only reported ones. A section that hides findings and
 * shows none reported is unknown; with one such section it holds what the
 * count line has left, and with two or more the count line has to leave
 * nothing, or which gate reported what cannot be told.
 */
function reportedCounts(rows, countLine) {
  const total = countLine === null ? 0 : Number(countLine[1]) - Number(countLine[2]);
  need(total >= 0, 'the findings count does not match the gate lines');
  let known = 0;
  const unknown = [];
  for (const row of rows) {
    if (!row.ran) {
      row.reported = 0;
    } else if (row.hidden > 0 && row.reportedShown === 0) {
      unknown.push(row);
    } else {
      row.reported = row.reportedShown + row.hidden;
      known += row.reported;
    }
  }
  const rest = total - known;
  if (unknown.length === 1) {
    need(rest >= 0 && rest <= unknown[0].hidden, 'the reported findings do not add up to the count line');
    unknown[0].reported = rest;
  } else {
    need(rest === 0, unknown.length > 1 ? 'reported findings no one gate can be given' : 'the reported findings do not add up to the count line');
    for (const row of unknown) {
      row.reported = 0;
    }
  }
  return total;
}

function blockedWords(count, rows, verdict, advisory) {
  const said = BLOCKED_VERDICT.exec(verdict);
  need(said !== null, 'a blocked verdict sentence of no known shape');
  const [n, x, y] = [Number(said[1]), Number(said[2]), Number(said[3])];
  need(n === count, 'the verdict sentence and the token disagree on the count');
  const enforced = rows.filter((row) => row.enforced && (row.ran || row.result === RESULTS.missing || row.result === RESULTS.couldNotRun));
  const least = enforced.filter((row) => row.ran && row.blocking > 0).length;
  const most = least + enforced.filter((row) => row.ran && row.blocking === 0 && row.exit !== null && row.exit !== 0).length;
  need(y === enforced.length && x >= least && x <= most && x > 0, 'the verdict sentence and the gate lines disagree on the gates');
  const words = plural(n, 'blocking finding', 'blocking findings') + ' in ' + x + ' of ' + y + ' enforced gate' + (y === 1 ? '' : 's');
  return advisory ? 'Conductor: advisory run, ' + words + ', not failing this job' : 'Conductor: blocked, ' + words;
}

/** The kinds whose heading already counts blocking findings: reported ones are "more". */
const COUNTS_BLOCKING = new Set(['blocked', 'advisory-blocked', 'proposal', 'unenforced-findings']);

function heading(kind, count, rows, facts, verdict) {
  const base = headingWords(kind, count, rows, facts, verdict);
  // A pass says where to look in its own words (headingWords); every other
  // heading names the findings that do not block and the lines above the
  // table here.
  const reported =
    kind === 'pass' || facts.reported === 0
      ? []
      : [plural(facts.reported, COUNTS_BLOCKING.has(kind) ? 'more finding' : 'finding', COUNTS_BLOCKING.has(kind) ? 'more findings' : 'findings') + ' reported, not blocking'];
  const extra = [
    ...reported,
    ...(facts.changes > 0 ? [plural(facts.changes, 'control change proposed', 'control changes proposed')] : []),
    ...(facts.removed ? ['this pull request deletes the policy file'] : []),
    ...(kind !== 'pass' && facts.other > 0 ? [plural(facts.other, 'line', 'lines') + ' about this run below'] : []),
  ];
  return extra.length === 0 ? base : base + '; ' + extra.join('; ');
}

function headingWords(kind, count, rows, facts, verdict) {
  const total = rows.length;
  const ran = rows.filter((row) => row.ran).length;
  const gatesRan = ran + ' of ' + total + ' gate' + (total === 1 ? '' : 's') + ' ran';
  switch (kind) {
    case 'blocked':
      return blockedWords(count, rows, verdict, false);
    case 'advisory-blocked':
      return blockedWords(count, rows, verdict, true);
    case 'unenforced-findings': {
      // Findings and gates that did not run are counted apart: a gate that
      // did not run found nothing, and is never counted as a finding.
      const found = rows.filter((row) => !row.enforced && row.ran).reduce((sum, row) => sum + row.blocking, 0);
      const notRun = rows.filter((row) => !row.enforced && !row.ran).length;
      const parts = [
        ...(found > 0 ? [plural(found, 'blocking finding', 'blocking findings')] : []),
        ...(notRun > 0 ? [plural(notRun, 'gate that did not run', 'gates that did not run')] : []),
      ];
      return 'Conductor: nothing enforced blocked; from gates that are not enforced: ' + parts.join(' and ');
    }
    case 'proposal':
      return 'Conductor: proposal, nothing enforced; ' + count + ' would block once this policy is on the base branch';
    case 'proposal-nothing-checked':
      return 'Conductor: proposal, nothing enforced and nothing checked';
    case 'pass': {
      // Plain "passed" only for the renderer's own plain sentence, with every
      // gate line a pass. Anything less is "passed what ran", and the verdict
      // sentence under the heading says what was not checked, in its words.
      // "nothing blocked" never stands alone beside findings that were
      // reported and did not block: the heading counts them. And a plain
      // "passed, nothing blocked" only when nothing is shown above the table
      // or under Limits either: otherwise the heading says where, by what
      // is printed (the lines about this run above the table, the Limits
      // block below it).
      const plain = verdict === PLAIN_PASS && rows.every((row) => row.result === RESULTS.passed);
      const rules = facts.rules.length > 0 ? ' under the base rules' : '';
      const where = [...(facts.above ? ['the lines about this run'] : []), ...(facts.limits ? ['the limits'] : [])];
      const see = where.length === 0 ? '' : '; see ' + where.join(' and ') + ' below';
      const reported = facts.reported > 0 ? '; ' + plural(facts.reported, 'finding', 'findings') + ' reported, not blocking' : '';
      const nothing = reported === '' && !(plain && see !== '') ? ', nothing blocked' : '';
      return 'Conductor: passed' + (plain ? '' : ' what ran') + rules + nothing + reported + see + '; ' + gatesRan;
    }
    case 'nothing-checked':
      return 'Conductor: nothing checked, so exit 0 here is not a clean result';
    case 'could-not-run': {
      if (facts.refused) {
        return 'Conductor: could not run, so this is not a verdict on the change';
      }
      const said = COULD_NOT_RUN_VERDICT.exec(verdict);
      need(said !== null, 'a could-not-run verdict sentence of no known shape');
      const names = said[1].split(', ');
      const broken = rows.filter((row) => row.enforced && (row.result === RESULTS.missing || row.result === RESULTS.couldNotRun)).map((row) => row.role);
      need(names.length === broken.length && names.every((name) => broken.includes(name)), 'the verdict sentence and the gate lines disagree on what could not run');
      return 'Conductor: could not run (' + names.join(', ') + '), so nothing here is a clean result';
    }
    default:
      throw new Unreadable('a token outside the closed set');
  }
}

/** The exit status each token stands beside in the verdict sentence. */
const TOKEN_EXIT = {
  pass: '0',
  'nothing-checked': '0',
  'could-not-run': '2',
  'proposal-nothing-checked': '0',
  'advisory-blocked': '0',
  'unenforced-findings': '0',
  blocked: '1',
  proposal: '0',
};

/**
 * The rows must add up to the token, or nothing is shown. The guard against
 * a wrong "passed": a pass token beside any gate that did not pass, or a
 * blocked count the gate lines do not reach, is a report this does not
 * understand, and it says so rather than guess.
 */
function checkCounts(kind, count, rows) {
  const enforcedBlocking = rows.filter((row) => row.ran && row.enforced).reduce((sum, row) => sum + row.blocking, 0);
  const unenforced = rows.filter((row) => !row.enforced).reduce((sum, row) => sum + (row.ran ? row.blocking : 1), 0);
  switch (kind) {
    case 'blocked':
    case 'advisory-blocked':
      need(count > 0 && enforcedBlocking === count, 'the gate lines do not add up to the token');
      break;
    case 'proposal':
      need(enforcedBlocking === count, 'the gate lines do not add up to the token');
      break;
    case 'unenforced-findings':
      need(count > 0 && enforcedBlocking === 0 && unenforced === count, 'the unenforced gates do not add up to the token');
      break;
    case 'pass':
      need(enforcedBlocking === 0 && unenforced === 0, 'a pass beside a blocking or unenforced gate');
      // One state beyond those is allowed, and shown in the gate line's own
      // words: ran, a non-zero exit, 0 blocking. The vulnerabilities gate
      // exits 1 on advisories already on the base branch, which conductor
      // reports and does not block on. It is never called passed.
      need(
        rows.every(
          (row) =>
            [RESULTS.passed, RESULTS.checkedNothing, RESULTS.unenforced, RESULTS.skipped, RESULTS.disabled].includes(row.result) ||
            (row.result === RESULTS.unmapped && row.ran && row.blocking === 0 && row.exit !== null && row.exit !== 0)
        ),
        'a pass beside a gate that did not pass'
      );
      need(rows.some((row) => row.result === RESULTS.passed), 'a pass with no gate that passed');
      break;
    case 'nothing-checked':
    case 'proposal-nothing-checked':
      // Every gate that ran checked nothing, and none failed to run: the
      // only way the renderer gives this token (verdictToken).
      need(
        rows.every((row) => (row.ran ? row.checkedNothing === true && row.blocking === 0 : row.result === RESULTS.skipped || row.result === RESULTS.disabled)),
        'nothing checked beside a gate that checked something or did not run'
      );
      break;
    case 'could-not-run':
      break;
    default:
      throw new Unreadable('a token outside the closed set');
  }
  need(rows.every((row) => !(row.ran && row.blocking > 0 && row.result === RESULTS.unmapped)), 'blocking findings the token does not account for');
}

/**
 * Which commit was judged, from the ids the Action recorded from git (the
 * checkout's HEAD and, on a merge commit, its second parent). Never from the
 * report, and never from the event's head commit id: on a pull request the
 * second parent of GitHub's merge commit is the head that was pushed, which
 * is what a reader matches against the pull request.
 */
export function commitLine({ commit, mergeOf, shallowMerge } = {}, rules = null) {
  const short = (sha) => sha.slice(0, 7);
  const valid = (sha) => typeof sha === 'string' && SHA.test(sha);
  let line;
  if (!valid(commit)) {
    line = 'The judged commit was not recorded.';
  } else if (valid(mergeOf)) {
    line = 'Judged commit ' + short(commit) + ', a merge commit whose second parent is ' + short(mergeOf) + '.';
  } else if (shallowMerge === true) {
    // The Action says so only on a pull_request event whose checkout is the
    // merge ref GitHub made, with no second parent to read (a shallow clone).
    line = 'Judged commit ' + short(commit) + ', the merge GitHub made for this pull request (shallow checkout: the pushed head it merges is not shown).';
  } else {
    line = 'Judged commit ' + short(commit) + '.';
  }
  return rules === null ? line : line + ' ' + rules;
}

/**
 * The rules sentence and the control changes, read only through the pointer
 * line the head block names: `{ sentence, changes, words, unknown }`, where
 * `words` is the count line's own sentence about the control changes and
 * `unknown` says it names a gate whose proposals are not known. The pointer's
 * count and the count line's have to agree. A gate the report says was not
 * in pull-request mode is named in the sentence.
 */
function rulesFacts(lines, pointerAt, notInPr) {
  if (pointerAt < 0) {
    need(notInPr.length === 0, 'a gate not in pull-request mode on a run with no pointer line');
    return { sentence: null, changes: 0, words: null, unknown: false };
  }
  const at = POINTER_COUNT.exec(lines[pointerAt] ?? '');
  need(at !== null, 'a pointer line without a count line number');
  const proposed = POINTER_PROPOSED.exec(lines[pointerAt]);
  need(proposed !== null, 'a pointer line without a count of control changes');
  const count = lines[Number(at[1]) - 1] ?? '';
  const changes = CHANGES_SENTENCE.exec(count);
  need(changes !== null, 'a count line without its control changes');
  need(Number(changes[2]) === Number(proposed[1] ?? 0), 'the pointer and the count line disagree on the control changes');
  const facts = { changes: Number(changes[2]), words: changes[1], unknown: changes[3] !== undefined };
  const except =
    notInPr.length === 0
      ? ''
      : ', except for ' + notInPr.map((role) => role + ' (' + PRODUCT_OF[role] + ')').join(' and ') +
        ', which ' + (notInPr.length === 1 ? 'was' : 'were') + ' not in pull-request mode';
  const from = RULES_FROM.exec(count);
  if (from !== null) {
    return {
      ...facts,
      sentence: (SHA.test(from[1])
        ? 'Rules read from the base branch (commit ' + from[1].slice(0, 7) + ')'
        : 'Rules read from the trust base this workflow named') + except + '.',
    };
  }
  if (NO_POLICY_ON.test(count)) {
    return { ...facts, sentence: 'No policy on the base branch: this run previews the policy this pull request adds' + except + '.' };
  }
  throw new Unreadable('the pointer line does not lead to the count line');
}

/** One named finding, short: the rule, and where only when that is certain. */
function entryWords(entry) {
  const rule = inert(entry.rule, 80, { cell: true });
  if (entry.file !== null) {
    return rule + ' in ' + inert(entry.file, SUBJECT_MAX, { cell: true }) + ' line ' + entry.line;
  }
  if (entry.subject !== null) {
    return rule + ' in ' + inert(entry.subject, SUBJECT_MAX, { cell: true });
  }
  return rule;
}

/**
 * What a row's result does not carry and the report says, in fixed words:
 * dep-guard made no registry lookups, its threshold is not its default, the
 * intent contract is an unfrozen draft, the intent base is the git index.
 */
function qualifiers(row) {
  if (!row.ran) {
    return [];
  }
  const words = [];
  if (row.role === 'dependencies') {
    if (row.offline !== false) {
      words.push(row.offline);
    }
    if (row.threshold === 'threshold not reported') {
      words.push('threshold not reported');
    } else if (row.threshold !== null && row.threshold !== 'threshold ' + DEPENDENCIES_DEFAULT_THRESHOLD) {
      words.push('threshold ' + inert(row.threshold.slice('threshold '.length), 40, { cell: true }));
    }
  }
  if (row.role === 'intent') {
    if (row.unfrozen) {
      words.push('unfrozen draft contract');
    }
    if (row.indexBase) {
      words.push('base: the git index');
    }
  }
  return words;
}

function foundCell(row, entries) {
  const counts = [
    ...(row.suppressed > 0 ? [row.osvToml !== false ? row.suppressed + ' suppressed by osv-scanner.toml' : 'suppressed ' + row.suppressed] : []),
    ...(row.ignored > 0 ? ['ignored ' + row.ignored] : []),
  ];
  const parts = [];
  if (row.result.group !== 0) {
    // A row in the line's own words already says it in the Result cell.
    if (![RESULTS.passed, RESULTS.proposalClean, RESULTS.unmapped].includes(row.result)) {
      parts.push(row.state);
    }
    if (row.partial !== null) {
      parts.push(partialWords(row.partial));
    }
    if (row.reported > 0) {
      // Named by the rule, with a place only for the two secrets gates and
      // only when certain (readReported); every other gate's reported
      // finding shows its rule alone. Counted in findings.
      const shown = row.reportedEntries.slice(0, FINDINGS_PER_GATE);
      const more = row.reported - shown.reduce((sum, entry) => sum + entry.weight, 0);
      const named = shown.length === 0 ? '' : ': ' + shown.map(entryWords).join('; ') + (more > 0 ? '; and ' + more + ' more' : '');
      parts.push(row.reported + ' reported, not blocking' + named);
    }
  } else {
    const shown = entries.slice(0, FINDINGS_PER_GATE);
    // Counted in findings from the gate line, so N blocking, those the named
    // lines stand for and M more add up. A line that does not say how many it
    // stands for is at least one, and then no M is given.
    const more = row.blocking - shown.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);
    const rest = shown.some((entry) => entry.weight === null) ? '; see the full report' : '; and ' + more + ' more';
    const named = shown.length === 0 ? '' : shown.map(entryWords).join('; ') + (more > 0 ? rest : '');
    const lead = row.blocking + ' blocking' + (row.enforced ? '' : ', not enforced');
    if (row.reported > 0) {
      parts.push(lead + ', ' + row.reported + ' more reported' + (named === '' ? '' : '; blocking: ' + named));
    } else {
      parts.push(lead + (named === '' ? '' : ': ' + named));
    }
  }
  return [...parts, ...qualifiers(row), ...counts].join('; ');
}

/**
 * A lifted note's line. `times` is how many notes it stands for, `message` the
 * first one's message, already inert, and `differs` says that not all of them
 * have that message.
 */
function noteLine(gate, id, times, differs, message) {
  const count = times === 1 ? '' : ', ' + times + ' times' + (differs ? ', the first' : '');
  return '- ' + gate + ', note ' + id + count + ': ' + message;
}

/**
 * THE SAME NOTE ID MORE THAN ONCE FROM ONE GATE IS ONE LINE, where the first
 * one was: the gate, the id, how many notes, and the first one's message.
 * Never across gates, so no gate is given another's message. The id is
 * compared as it is, case included. Messages are compared whole, before they
 * are escaped and cut, and when any differs from the first the line says the
 * one shown is the first. The other messages are in the full report, which
 * this never changes. A limit that is not a note is passed through, and so is
 * a note that came once, byte for byte. `times` is what the line that counts
 * what LIMITS_MAX left out adds up.
 */
export function foldNotes(limits) {
  const byKey = new Map();
  const folded = [];
  for (const entry of limits) {
    const key = entry.note === undefined ? undefined : JSON.stringify([entry.group, entry.note.id]);
    const first = byKey.get(key);
    if (first !== undefined) {
      first.times += 1;
      first.differs ||= entry.note.raw !== first.note.raw;
      continue;
    }
    const kept = { ...entry, times: 1, differs: false };
    folded.push(kept);
    if (key !== undefined) {
      byKey.set(key, kept);
    }
  }
  return folded.map((entry) =>
    entry.times === 1
      ? entry
      : { ...entry, text: noteLine(entry.group, entry.note.id, entry.times, entry.differs, entry.note.message) }
  );
}

/**
 * Limits past LIMITS_MAX: every source (the run as a whole, then each gate
 * in the order the report gives them) keeps one line before any keeps a
 * second, and the line about the rest names whose they are. The rest is
 * counted in notes, not lines (a folded line stands for `times` of them),
 * since the full report has each note on its own.
 */
function capLimits(limits) {
  if (limits.length <= LIMITS_MAX) {
    return { shown: limits, rest: '' };
  }
  const groups = [...new Set(limits.map((entry) => entry.group))];
  const keep = new Set();
  for (let round = 0; keep.size < LIMITS_MAX; round += 1) {
    const before = keep.size;
    for (const group of groups) {
      const entry = limits.filter((each) => each.group === group)[round];
      if (entry !== undefined && keep.size < LIMITS_MAX) {
        keep.add(entry);
      }
    }
    if (keep.size === before) {
      break;
    }
  }
  const hidden = limits.filter((entry) => !keep.has(entry));
  const notesIn = (entries) => entries.reduce((n, entry) => n + (entry.times ?? 1), 0);
  const whose = groups
    .map((group) => [group, notesIn(hidden.filter((entry) => entry.group === group))])
    .filter(([, n]) => n > 0)
    .map(([group, n]) => n + ' about ' + (group === null ? 'the run as a whole' : group));
  return {
    shown: limits.filter((entry) => keep.has(entry)),
    rest: '- and ' + notesIn(hidden) + ' more in the full report: ' + whose.join(', '),
  };
}

/**
 * WHY NO SUMMARY, in a closed set of fixed phrases keyed by the reason
 * buildSummary gives. Never text from the report. Every reason this module
 * gives is in exactly one of them (scripts/tests/summary.test.mjs holds it).
 */
export const UNBUILT_REASONS = [
  {
    phrase: 'the report has a note this version does not know',
    reasons: ['a note this does not know'],
  },
  {
    phrase: 'the report has a line this version does not know',
    reasons: [
      'a line outside any block',
      'two blank lines',
      'a line about a gate that did not run, of no known shape',
      'a pull-request-mode line of no known shape',
      'an existing-findings line of no known shape',
      'a gate section line of no known shape',
      'a fact this does not know',
      'a reported finding this cannot read',
      'two lines of findings not shown in one section',
      'a blocked verdict sentence of no known shape',
      'a could-not-run verdict sentence of no known shape',
      'a run-level line outside the closed list',
      'an unreadable token',
      'a token outside the closed set',
      'a gate line this cannot read',
      'a named finding this cannot read',
      'a next-step line this cannot read',
      'a block of no known shape under the count line',
    ],
  },
  {
    phrase: "the report's counts do not agree with each other",
    reasons: [
      'the verdict sentence and the token disagree on the count',
      'the verdict sentence and the gate lines disagree on the gates',
      'the verdict sentence and the gate lines disagree on what could not run',
      'the gate lines do not add up to the token',
      'the unenforced gates do not add up to the token',
      'a pass beside a blocking or unenforced gate',
      'a pass beside a gate that did not pass',
      'a pass with no gate that passed',
      'nothing checked beside a gate that checked something or did not run',
      'blocking findings the token does not account for',
      'the pointer and the count line disagree on the control changes',
      'a named finding for a gate with nothing blocking',
      'the findings count does not match the gate lines',
      'more findings named than the gate line counts',
      'the named findings do not add up to the count line',
      'the reported findings do not add up to the count line',
      'the next-step lines do not match the gates that blocked',
      'the verdict sentence and the token disagree on the exit',
      'the pointer line and the verdict sentence disagree',
    ],
  },
  {
    phrase: 'the report does not say which gate reported the findings that do not block',
    reasons: ['reported findings no one gate can be given'],
  },
  {
    phrase: "the report's gate sections do not match its gate lines",
    reasons: [
      'a section header for the wrong product',
      'a gate section twice',
      'a section for a gate that did not run',
      'a gate that did not run with no row saying so',
      'a gate not in pull-request mode with the wrong product',
      'a gate that ran with no section',
      'a gate listed twice',
      'a gate not in pull-request mode on a run with no pointer line',
    ],
  },
  {
    phrase: 'the report is missing a part the summary is read from',
    reasons: [
      'no head block',
      'no gate lines',
      'no verdict sentence',
      'no verdict sentence under the gate sections',
      'no count line under the head block',
      'findings without their count line',
      'next-step lines with no count line under them',
      'a pointer line without a count line number',
      'a pointer line without a count of control changes',
      'a count line without its control changes',
      'the pointer line does not lead to the count line',
    ],
  },
  {
    phrase: 'the summary would be too long to show whole',
    reasons: ['a verdict sentence too long to show whole', 'the summary is over its limit'],
  },
  {
    phrase: 'reading the report failed unexpectedly',
    reasons: ['unexpected error'],
  },
];

/** The one line printed instead of a summary, with its reason in fixed words. */
export function unbuiltLine(reason) {
  const entry = UNBUILT_REASONS.find((each) => each.reasons.includes(reason));
  return entry === undefined
    ? SUMMARY_UNBUILT
    : 'Summary not shown: ' + entry.phrase + ', so only the full text below is given.';
}

/**
 * The summary: `{ built: true, lines }`, or `{ built: false, lines:
 * [unbuiltLine(reason)], reason }` when any part of the report does not fit, or
 * `{ built: false, lines: [] }` for a report with no head block.
 * `context` holds the judged commit and the second parent of a merge commit,
 * each a full commit id or absent, and `shallowMerge` (see commitLine); the
 * Action records them from git, and the report is never read for them.
 * `surface` is 'comment' (the default) or 'step-summary', for where the What
 * to do lines point. `limit` is SUMMARY_LIMIT unless given; only the tests
 * give a smaller one, since no report in the renderer's shapes reaches it.
 */
export function buildSummary(reportText, context = {}) {
  try {
    const text = String(reportText ?? '');
    // No head block (the Action's own could-not-run notes, a one-line
    // summary): nothing at all above the text, not even the unbuilt line.
    if (readHead(text).head === null) {
      return { built: false, lines: [], reason: 'no head block' };
    }
    return { built: true, lines: summaryLines(text, context ?? {}) };
  } catch (err) {
    return {
      built: false,
      lines: [unbuiltLine(err instanceof Unreadable ? err.message : 'unexpected error')],
      reason: err instanceof Unreadable ? err.message : 'unexpected error',
    };
  }
}

/**
 * The gates that could not run in the preview under the proposed rules,
 * which the report prints after its verdict sentence: each one's section
 * header, in the report's words, for the lines above the table. The preview
 * does not change the verdict; a reader still has to know it is incomplete.
 */
const PREVIEW_DID_NOT_RUN = /  DID NOT RUN \([a-z -]+\)(?:  \[not enforced\])?$/;
const PREVIEW_LEAD = 'in the preview under the proposed rules, which does not affect the verdict: ';
function previewNotRun(lines, verdictAt) {
  const at = lines.indexOf(PREVIEW_HEADER, verdictAt + 1);
  if (at < 0 || lines[at - 1] !== '') {
    return [];
  }
  return lines
    .slice(at + 1)
    .filter((line, index, rest) => (index === 0 ? false : rest[index - 1] === '') && SECTION_HEADER.test(line) && PREVIEW_DID_NOT_RUN.test(line))
    .map((line) => ({ lead: PREVIEW_LEAD, line }));
}

/**
 * THE COMPACT REFUSAL: a pull-request run whose trust base was refused (or
 * not given) before any gate was listed prints no gate line at all, only
 * the token, the trust-base line, the verdict sentence, its lead line and
 * the refusal under it (src/output-text.ts#refusalLines). That exact shape,
 * and no other report without gate lines, gets the refused heading and the
 * verdict sentence, with no table.
 */
const COMPACT_REFUSALS = [
  {
    runLevel: 'trust-base: refused, no rules were read and no gate ran',
    verdict: /^verdict: exit 2, the trust base "[^"]*" could not be used, so no gate ran and nothing here is a result of any kind\.$/,
    lead: /^conductor: refused the trust base "[^"]*"\. Nothing was checked\.$/,
  },
  {
    runLevel: 'trust-base: not given on a pull-request job, no rules were read and no gate ran',
    verdict: /^verdict: exit 2, this is a pull-request job and no trust base was given, so no rules were read, no gate ran and nothing here is a result of any kind\.$/,
    lead: /^conductor: this is a pull-request job and no trust base was given, so no rules were read\. Nothing was checked\.$/,
  },
];
function compactRefusal(lines, head, context) {
  const shape = COMPACT_REFUSALS.find((each) => head.runLevel.length === 1 && head.runLevel[0] === each.runLevel);
  need(shape !== undefined && head.token === 'could-not-run' && head.findings.length === 0 && head.notCovered.length === 0, 'no gate lines');
  const body = lines.slice(5);
  while (body.length > 0 && body[body.length - 1] === '') {
    body.pop();
  }
  need(
    /^conductor [^ ]+$/.test(lines[0] ?? '') &&
      lines[1] === 'verdict-token: could-not-run' &&
      lines[2] === shape.runLevel &&
      shape.verdict.test(lines[3] ?? '') &&
      shape.lead.test(lines[4] ?? '') &&
      body.length > 0 &&
      body.every((line) => line.startsWith('  ')),
    'no gate lines'
  );
  need(lines[3].length <= VERDICT_MAX, 'a verdict sentence too long to show whole');
  return [
    '### Conductor: could not run, so this is not a verdict on the change',
    '',
    "The report's verdict: " + inert(lines[3], Infinity),
    '',
    commitLine(context),
    '',
    context.surface === 'step-summary' ? CLOSING_STEP_SUMMARY : CLOSING,
    '',
  ];
}

/** How many findings these named lines stand for: a line that does not say is at least one. */
const standFor = (entries) => entries.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);

/** The largest K the renderer prints (src/output-text.ts, FIRST_K_MAX). */
const FIRST_K_MAX = 999;

/**
 * Whether K of ", the first K", M of "and M more blocking" and the lines
 * between them account for the B blocking findings of the count line, in one
 * of the two ways a conductor has written them:
 *
 * - K and M count findings: K is what the lines stand for (or FIRST_K_MAX,
 *   when one line stands for more) and K + M is B.
 * - A conductor through 1.5.0: K and M count lines. K is the lines there are,
 *   and each of the M left stands for one finding or more, so what the lines
 *   stand for plus M is B at most.
 *
 * With no K the list was not cut, in either: no M, and the lines stand for
 * all of B. "At least" replaces "is" when a line does not say how many
 * findings it stands for. What this cannot tell: a report of the first kind
 * whose lines stand for one finding each and whose M is too small reads as
 * one of the second. The second kind passes with any M from 1 up to what B
 * leaves after the lines, since a correct report of that kind can have a
 * small M.
 */
function namedAddUp(countLine, entries, omitted, more) {
  const blocking = Number(countLine[2]);
  const least = standFor(entries) + omitted;
  const exact = omitted === 0 && entries.every((entry) => entry.weight !== null);
  if (countLine[3] === undefined) {
    return more === 0 && (exact ? least === blocking : least <= blocking);
  }
  const first = Number(countLine[3]);
  const floor = Math.min(least, FIRST_K_MAX);
  const countsFindings = first + more === blocking && (exact ? first === floor : first >= floor);
  const countsLines = first === entries.length + omitted && least + more <= blocking;
  return more > 0 && (countsFindings || countsLines);
}

function summaryLines(reportText, context) {
  const lines = reportText.split('\n');
  const { head, pointerAt, nextSteps, countAt } = readHead(reportText);
  need(head !== null, 'no head block');
  const runLevel = head.runLevel.map((line) => ({ line, kind: RUN_LEVEL_LINES.find((entry) => entry.shape.test(line)) }));
  need(runLevel.every((entry) => entry.kind !== undefined), 'a run-level line outside the closed list');
  if (head.gates.length === 0) {
    return compactRefusal(lines, head, context);
  }
  need(head.gates.length > 0, 'no gate lines');
  const token = /^([a-z-]+)(?: \(([0-9]+)\))?$/.exec(head.token);
  need(token !== null, 'an unreadable token');
  const kind = token[1];
  const count = token[2] === undefined ? 0 : Number(token[2]);

  const rows = head.gates.map((line) => gateRow(line, head.token));
  need(rows.every((row) => row !== null), 'a gate line this cannot read');
  need(new Set(rows.map((row) => row.role)).size === rows.length, 'a gate listed twice');
  checkCounts(kind, count, rows);

  // The named findings, each attributed to the gate line of its product.
  const entries = new Map(rows.map((row) => [row.role, []]));
  let omitted = 0;
  let more = 0;
  let countLine = null;
  for (const line of head.findings) {
    if (countLine === null) {
      countLine = FINDINGS_COUNT.exec(line);
      need(countLine !== null, 'findings without their count line');
      continue;
    }
    const extra = MORE.exec(line);
    if (extra !== null) {
      more = Number(extra[1]);
      continue;
    }
    if (line === OMITTED_FINDING) {
      omitted += 1;
      continue;
    }
    const entry = parseFinding(line);
    need(entry !== null, 'a named finding this cannot read');
    const row = rows.find((candidate) => candidate.product === entry.product);
    need(row !== undefined && row.ran && row.blocking > 0, 'a named finding for a gate with nothing blocking');
    entries.get(row.role).push(entry);
  }
  const allBlocking = rows.filter((row) => row.ran).reduce((sum, row) => sum + row.blocking, 0);
  need(
    countLine === null ? allBlocking === 0 : Number(countLine[2]) === allBlocking,
    'the findings count does not match the gate lines'
  );
  for (const row of rows) {
    // In findings: a named line stands for one, except osv-scanner's, which
    // stands for one per lockfile it says (at least one when it says none).
    // Never more than the gate line counts, so the cell's "and M more" is
    // never below nothing (foundCell).
    need(standFor(entries.get(row.role)) <= row.blocking, 'more findings named than the gate line counts');
  }
  need(
    countLine === null || namedAddUp(countLine, [...entries.values()].flat(), omitted, more),
    'the named findings do not add up to the count line'
  );

  // What to do: the report's own next-step lines, exactly one per gate that blocked.
  need(nextSteps.length === 0 || countAt >= 0, 'next-step lines with no count line under them');
  const steps = nextSteps.map((line) => NEXT_STEP_PARTS.exec(line));
  need(steps.every((step) => step !== null), 'a next-step line this cannot read');
  // The renderer prints them on exit 1 only (nextStepLines): never on
  // could-not-run, whatever blocked beside the gate that could not run.
  const blockedRows =
    kind === 'blocked' || kind === 'advisory-blocked'
      ? rows.filter((row) => row.result === RESULTS.blocked || row.result === RESULTS.advisory)
      : [];
  need(
    steps.length === blockedRows.length &&
      blockedRows.every((row) => steps.some((step) => step[1] === row.role && step[2] === row.product)),
    'the next-step lines do not match the gates that blocked'
  );

  // The body under the count line, by its closed grammar. A refused run
  // prints no count line and no gate section: its verdict sentence is the
  // first line of that shape under the head block.
  const refused = head.runLevel.some((line) => TRUST_BASE_REFUSED.test(line));
  let body;
  if (refused) {
    const at = lines.findIndex((line, index) => index > 1 && VERDICT_SENTENCE.test(line));
    need(at > 0, 'no verdict sentence');
    body = { limits: [], runLines: [], notInPr: [], verdictAt: at };
  } else {
    need(countAt >= 0, 'no count line under the head block');
    body = readBody(lines, countAt, rows);
  }
  const verdict = lines[body.verdictAt];
  need(verdict.length <= VERDICT_MAX, 'a verdict sentence too long to show whole');
  need(VERDICT_SENTENCE.exec(verdict)[1] === TOKEN_EXIT[kind], 'the verdict sentence and the token disagree on the exit');
  if (pointerAt >= 0) {
    const at = POINTER_VERDICT.exec(lines[pointerAt]);
    need(at !== null && Number(at[1]) === body.verdictAt + 1, 'the pointer line and the verdict sentence disagree');
  }
  const rules = rulesFacts(lines, pointerAt, body.notInPr);
  const changing = runLevel.filter((entry) => entry.kind.rules);
  const other = [
    ...runLevel.filter((entry) => !entry.kind.rules).map((entry) => ({ lead: '', line: entry.line })),
    ...body.runLines.map((entry) => (typeof entry === 'string' ? { lead: '', line: entry } : { lead: '', ...entry })),
    ...previewNotRun(lines, body.verdictAt),
    // With a count above 0 the same words are in the rules block below.
    ...(rules.unknown && rules.changes === 0 ? [{ lead: '', line: rules.words }] : []),
  ];
  const facts = {
    changes: rules.changes,
    removed: changing.length > 0,
    other: other.length,
    reported: refused ? 0 : reportedCounts(rows, countLine),
    refused,
    rules: [
      ...(rules.changes > 0 ? ['- ' + inert(rules.words, NOTE_MAX) + ', listed in the full report below.'] : []),
      ...changing.map((entry) => '- ' + inert(entry.line, NOTE_MAX)),
    ],
  };

  // LIMITS: only what the report says narrows the run, in its own words.
  // Nothing here ever says there is none: with nothing to lift, there is no
  // Limits block at all.
  const partial = rows.filter((row) =>
    [RESULTS.missing, RESULTS.couldNotRun, RESULTS.checkedNothing, RESULTS.unenforced, RESULTS.unenforcedBlocks].includes(row.result)
  ).length;
  const limits = foldNotes([
    ...(partial === 0
      ? []
      : [
          {
            group: null,
            text:
              '- ' + partial + ' of ' + rows.length + ' gate' + (rows.length === 1 ? '' : 's') +
              ' did not give a full answer (missing, could not run, checked nothing or not enforced): see the table above.',
          },
        ]),
    ...head.notCovered.map((line) => ({ group: null, text: '- ' + inert(line, NOTE_MAX) })),
    ...body.limits,
  ]).filter((entry, index, all) => all.findIndex((each) => each.text === entry.text) === index);
  facts.limits = limits.length > 0;
  facts.above = other.length > 0 || facts.rules.length > 0;
  const order = [...rows].sort((a, b) => a.result.group - b.result.group);
  const out = ['### ' + heading(kind, count, rows, facts, verdict), '', 'The report\'s verdict: ' + inert(verdict, Infinity), ''];
  if (facts.rules.length > 0) {
    out.push('This pull request changes the rules it is judged by:', '', ...facts.rules, '');
  }
  if (other.length > 0) {
    // One push per line, not a spread (issue 297). `other` is short today (the
    // summary counts proposals rather than listing them), so this is defence
    // against a list that grows later, not a fix of a reachable crash.
    out.push('What the report says about this run as a whole:', '');
    for (const entry of other) {
      out.push('- ' + entry.lead + inert(entry.line.trim(), entry.max ?? NOTE_MAX));
    }
    out.push('');
  }
  out.push(
    commitLine(context, rules.sentence),
    '',
    '| Gate | Result | What it found |',
    '|---|---|---|',
    ...order.map(
      (row) => '| ' + row.role + ' (' + row.product + ') | ' + (row.result.word ?? row.state) + ' | ' + foundCell(row, entries.get(row.role)) + ' |'
    ),
    ''
  );
  if (more > 0) {
    // The report's own K: namedAddUp takes no "and M more" without one.
    const first = Number(countLine[3]);
    out.push('The report names the first ' + first + ' blocking findings; ' + more + ' more ' + (more === 1 ? 'is' : 'are') + ' in the full report.', '');
  }
  if (omitted > 0) {
    out.push(
      plural(omitted, 'named finding is', 'named findings are') + ' not shown here: the report\'s lead left ' + (omitted === 1 ? 'it' : 'them') + ' out for unsafe characters.',
      ''
    );
  }
  if (steps.length > 0) {
    out.push('What to do:', '');
    for (const step of steps) {
      // The row's own word, and where the detail is on this surface: the
      // comment folds the full report under the summary; the step summary
      // names the findings further down. The report's own next-step line,
      // with its command, stays whole in the report.
      const row = rows.find((candidate) => candidate.role === step[1]);
      const word = row.result === RESULTS.advisory ? 'would block (advisory run)' : 'blocked';
      const detail =
        context.surface === 'step-summary'
          ? 'Full detail: the findings named further down this summary.'
          : 'Full detail: the folded report below, section ' + step[1] + '.';
      out.push('- ' + step[1] + ' (' + step[2] + ') ' + word + '. ' + detail + ' Where to record a reviewed finding: ' + step[3]);
    }
    out.push('');
  }
  if (limits.length > 0) {
    const capped = capLimits(limits);
    out.push('Limits of this run:', '', ...capped.shown.map((entry) => entry.text), ...(capped.rest === '' ? [] : [capped.rest]), '');
  }
  out.push(context.surface === 'step-summary' ? CLOSING_STEP_SUMMARY : CLOSING, '');
  need(out.join('\n').length <= (context.limit ?? SUMMARY_LIMIT), 'the summary is over its limit');
  return out;
}

/**
 * The comment body: the marker first, as before, then the summary (or the
 * one line saying it could not be built), then today's body whole, under
 * its own "Conductor report" heading. The summary's length comes out of the
 * room the report has, so the body stays under the same limit as before.
 * A report with no head block gets today's body exactly, nothing above it.
 */
export function composeCommentBody(reportText, marker, context, buildCommentBody) {
  const summary = buildSummary(reportText, { ...context, surface: 'comment' }).lines;
  if (summary.length === 0) {
    return buildCommentBody(reportText, marker);
  }
  const room = summary.join('\n').length + 2;
  const today = buildCommentBody(reportText, marker, room);
  const rest = today.startsWith(marker + '\n') ? today.slice(marker.length + 1) : null;
  if (rest === null) {
    return today;
  }
  return [marker, ...summary, '', rest].join('\n');
}
