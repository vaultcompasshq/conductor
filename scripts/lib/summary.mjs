// THE SUMMARY ABOVE THE REPORT: a few lines a person reads first, on the
// pull request comment and on the step summary, rendered by this one module
// for both (scripts/pr-comment.mjs for the comment, scripts/step-summary.mjs
// for the gates step in action.yml). Today's text stays whole underneath it.
//
// IT NEVER SAYS MORE THAN THE REPORT. Everything here is read from the
// report's head block (readHead, scripts/lib/pr-comment.mjs), whose lines
// are closed shapes, and from the note lines of the gate sections under it,
// by a closed list of note ids. The result word of a gate comes from its own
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

/** How many findings a blocked gate's cell names, and how many limit notes are listed. */
export const FINDINGS_PER_GATE = 3;
export const LIMITS_MAX = 10;
const NOTE_MAX = 400;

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
 * THE NOTES THAT NARROW A VERDICT, by id: the closed list lifted out of the
 * gate sections into "Limits of this run". Each one says that a gate's
 * answer covers less than its line suggests. Any other note stays in the
 * full report only. `gate`: the only role whose section the id is read in,
 * or null for any gate (the conductor/ ids, which only conductor writes).
 */
export const LIMIT_NOTES = [
  { id: 'conductor/nothing-scanned', gate: null },
  { id: 'conductor/nothing-to-scan', gate: null },
  { id: 'conductor/lockfiles-empty', gate: null },
  { id: 'conductor/manifests-not-handed', gate: null },
  { id: 'conductor/lockfile-no-longer-scanned', gate: null },
  { id: 'conductor/requirements-not-pinned', gate: null },
  { id: 'conductor/requirements-direct-only', gate: null },
  { id: 'conductor/requirements-not-scanned', gate: null },
  { id: 'conductor/base-comparison-unavailable', gate: null },
  { id: 'conductor/blocking-count-mismatch', gate: null },
  { id: 'conductor/blocking-threshold-unknown', gate: null },
  { id: 'pypi-names-not-checked', gate: 'dependencies' },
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
  const row = { role, product, state, blocking: 0, enforced: true, ran: false, exit: null, result: RESULTS.unmapped };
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
 * A FILE AND A LINE ONLY FOR THE TWO SECRETS GATES, whose subject is one, and
 * only from the first ":N: " of the line, which is where the subject ends
 * unless the subject itself carries one. Never when the part before it could
 * not be the whole subject: longer than a subject can be, holding ": " (the
 * separator before the message, so the place would be the message's), or
 * holding "..." (a subject cut short, whose own line number was cut with
 * it). Then, and for every other gate, the subject is shown as the report
 * gives it, up to its first ": ", with no line.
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
  const rule = ruleToken.startsWith(`${product}/`) ? ruleToken.slice(product.length + 1) : ruleToken;
  const entry = { product, rule, file: null, line: null, subject: null };
  if (after !== '') {
    const pkg = PACKAGE_SUBJECT.exec(after);
    const place = LOCATED.has(product) ? FIRST_PLACE.exec(after) : null;
    const file = place === null ? '' : after.slice(0, place.index);
    if (pkg !== null && (product === 'osv-scanner' || product === 'dep-guard')) {
      entry.subject = pkg[1];
    } else if (
      file !== '' &&
      !file.includes(': ') &&
      !file.includes('...') &&
      `${file}:${place[1]}`.length <= SUBJECT_MAX
    ) {
      entry.file = file;
      entry.line = place[1];
    } else {
      const cut = after.indexOf(': ');
      entry.subject = cut <= 0 ? null : after.slice(0, cut);
    }
  }
  return entry;
}

const NEXT_STEP_PARTS = new RegExp(
  '^next-step: (dependencies|secrets|intent|secrets-history|vulnerabilities) ' +
    '\\((dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)\\) blocked\\. ' +
    'Full report: add --gate \\1 --verbose to the same command\\. Where to record a reviewed finding: ' +
    '(https://github\\.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook\\.md#record-reviewed-findings)$'
);
const POINTER_COUNT = /^control-changes: count at report line ([1-9][0-9]{0,6}); /;
const RULES_FROM = /^  pull-request mode: rules from ([^ ]+)\. [0-9]+ control change\(s\) /;
const NO_POLICY_ON = /^  pull-request mode: no policy on [^;]+; this run previews the policy this pull request adds\. /;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SECTION_HEADER = new RegExp(`^(${ROLES.join('|')})  (dep-guard|vault-guard|intent-guard|gitleaks|osv-scanner)(?: |$)`);
const NOTE_LINE = /^  (?:note|!) ([a-z0-9/-]+): (.*)$/;
const VERDICT_SENTENCE = /^verdict: /;
const PREVIEW_HEADER = 'Preview under the proposed rules (does not affect the verdict)';
const FINDINGS_COUNT = /^(?:findings|would block once the policy is on the base): ([0-9]+) \(([0-9]+) blocking\)/;
const MORE = /^and ([0-9]+) more blocking$/;
const TRUST_BASE_REFUSED = /^trust-base: (?:refused|not given on a pull-request job), no rules were read and no gate ran$/;
const POINTER_PROPOSED = /; (?:0 proposed|([1-9][0-9]{0,6}) proposed, at report lines [0-9]+ to [0-9]+); verdict at report line [0-9]+$/;
const CHANGES_SENTENCE = /\. (([0-9]{1,7}) control change\(s\) proposed in this pull request\.)(?: |$)/;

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

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

class Unreadable extends Error {}
const need = (condition, why) => {
  if (!condition) {
    throw new Unreadable(why);
  }
};

/**
 * The limit notes, by gate, from the gate sections between the report's
 * count line and its verdict sentence (never the preview under it, which is
 * a run under other rules). A note is taken only under a gate section header
 * and only by an id in LIMIT_NOTES. No verdict sentence under the sections
 * means the report is cut short, and then "none" cannot be said: unreadable.
 */
function readLimitNotes(lines, countAt, rows) {
  const notes = [];
  let section = null;
  for (let i = countAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (VERDICT_SENTENCE.test(line) || line === PREVIEW_HEADER) {
      return notes;
    }
    const header = SECTION_HEADER.exec(line);
    if (header !== null && PRODUCT_OF[header[1]] === header[2]) {
      section = header[1];
      continue;
    }
    const note = NOTE_LINE.exec(line);
    if (note === null) {
      continue;
    }
    const known = LIMIT_NOTES.find((entry) => entry.id === note[1]);
    if (known === undefined) {
      continue;
    }
    need(section !== null, 'a limit note outside any gate section');
    need(rows.some((row) => row.role === section), 'a gate section the table has no row for');
    if (known.gate !== null && known.gate !== section) {
      continue;
    }
    notes.push({ role: section, id: note[1], message: note[2] });
  }
  throw new Unreadable('no verdict sentence under the gate sections');
}

function heading(kind, count, rows, facts) {
  const base = headingWords(kind, count, rows, facts.rules.length > 0);
  const extra = [
    ...(facts.changes > 0 ? [plural(facts.changes, 'control change proposed', 'control changes proposed')] : []),
    ...(facts.removed ? ['this pull request deletes the policy file'] : []),
    ...(facts.other > 0 ? [`${plural(facts.other, 'line', 'lines')} about this run below`] : []),
  ];
  return extra.length === 0 ? base : `${base}; ${extra.join('; ')}`;
}

function headingWords(kind, count, rows, rulesChanged) {
  const total = rows.length;
  const hit = rows.filter((row) => row.result.group === 0).length;
  const ran = rows.filter((row) => row.ran).length;
  const gates = `${hit} of ${total} gate${total === 1 ? '' : 's'}`;
  switch (kind) {
    case 'blocked':
      return `Conductor: blocked, ${plural(count, 'blocking finding', 'blocking findings')} in ${gates}`;
    case 'advisory-blocked':
      return `Conductor: advisory run, ${plural(count, 'blocking finding', 'blocking findings')} in ${gates}, not failing this job`;
    case 'unenforced-findings': {
      // Findings and gates that did not run are counted apart: a gate that
      // did not run found nothing, and is never counted as a finding.
      const found = rows.filter((row) => !row.enforced && row.ran).reduce((sum, row) => sum + row.blocking, 0);
      const notRun = rows.filter((row) => !row.enforced && !row.ran).length;
      const parts = [
        ...(found > 0 ? [plural(found, 'blocking finding', 'blocking findings')] : []),
        ...(notRun > 0 ? [plural(notRun, 'gate that did not run', 'gates that did not run')] : []),
      ];
      return `Conductor: nothing enforced blocked; from gates that are not enforced: ${parts.join(' and ')}`;
    }
    case 'proposal':
      return `Conductor: proposal, nothing enforced; ${count} would block once this policy is on the base branch`;
    case 'proposal-nothing-checked':
      return 'Conductor: proposal, nothing enforced and nothing checked';
    case 'pass':
      return `Conductor: passed${rulesChanged ? ' under the base rules' : ''}, nothing blocked; ${ran} of ${total} gate${total === 1 ? '' : 's'} ran`;
    case 'nothing-checked':
      return 'Conductor: nothing checked, so exit 0 here is not a clean result';
    case 'could-not-run': {
      const blocking = rows.filter((row) => row.result === RESULTS.blocked).reduce((sum, row) => sum + row.blocking, 0);
      return blocking === 0
        ? 'Conductor: could not run, so this is not a verdict on the change'
        : `Conductor: could not run, and ${plural(blocking, 'blocking finding', 'blocking findings')} in ${gates}`;
    }
    default:
      throw new Unreadable('a token outside the closed set');
  }
}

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
    line = `Judged commit ${short(commit)}, a merge commit whose second parent is ${short(mergeOf)}.`;
  } else if (shallowMerge === true) {
    // The Action says so only on a pull_request event whose checkout is the
    // merge ref GitHub made, with no second parent to read (a shallow clone).
    line = `Judged commit ${short(commit)}, the merge GitHub made for this pull request (shallow checkout: the pushed head it merges is not shown).`;
  } else {
    line = `Judged commit ${short(commit)}.`;
  }
  return rules === null ? line : `${line} ${rules}`;
}

/**
 * The rules sentence and the control changes, read only through the pointer
 * line the head block names: `{ sentence, changes, words }`, where `words` is
 * the count line's own sentence about the control changes. The pointer's
 * count and the count line's have to agree.
 */
function rulesFacts(lines, pointerAt) {
  if (pointerAt < 0) {
    return { sentence: null, changes: 0, words: null };
  }
  const at = POINTER_COUNT.exec(lines[pointerAt] ?? '');
  need(at !== null, 'a pointer line without a count line number');
  const proposed = POINTER_PROPOSED.exec(lines[pointerAt]);
  need(proposed !== null, 'a pointer line without a count of control changes');
  const count = lines[Number(at[1]) - 1] ?? '';
  const changes = CHANGES_SENTENCE.exec(count);
  need(changes !== null, 'a count line without its control changes');
  need(Number(changes[2]) === Number(proposed[1] ?? 0), 'the pointer and the count line disagree on the control changes');
  const facts = { changes: Number(changes[2]), words: changes[1] };
  const from = RULES_FROM.exec(count);
  if (from !== null) {
    return {
      ...facts,
      sentence: SHA.test(from[1])
        ? `Rules read from the base branch (commit ${from[1].slice(0, 7)}).`
        : 'Rules read from the trust base this workflow named.',
    };
  }
  if (NO_POLICY_ON.test(count)) {
    return { ...facts, sentence: 'No policy on the base branch: this run previews the policy this pull request adds.' };
  }
  throw new Unreadable('the pointer line does not lead to the count line');
}

function foundCell(row, entries) {
  if (row.result.group !== 0) {
    // A row in the line's own words already says it in the Result cell.
    return [RESULTS.passed, RESULTS.proposalClean, RESULTS.unmapped].includes(row.result) ? '' : row.state;
  }
  const shown = entries.slice(0, FINDINGS_PER_GATE).map((entry) => {
    const rule = inert(entry.rule, 80, { cell: true });
    let where = '';
    if (entry.file !== null) {
      where = ` in ${inert(entry.file, 160, { cell: true })} line ${entry.line}`;
    } else if (entry.subject !== null) {
      where = ` in ${inert(entry.subject, 160, { cell: true })}`;
    }
    return `${rule}${where}${entry.same === undefined ? '' : ` (same file and line as the ${entry.same} finding)`}`;
  });
  // Counted from the gate line, so N blocking, K named and M more add up.
  const more = row.blocking - shown.length;
  const named = shown.length === 0 ? '' : `: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
  return `${row.blocking} blocking${row.enforced ? '' : ', not enforced'}${named}`;
}

/**
 * The summary: `{ built: true, lines }`, or `{ built: false, lines:
 * [SUMMARY_UNBUILT], reason }` when any part of the report does not fit.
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
      lines: [SUMMARY_UNBUILT],
      reason: err instanceof Unreadable ? err.message : 'unexpected error',
    };
  }
}

function summaryLines(reportText, context) {
  const lines = reportText.split('\n');
  const { head, pointerAt, nextSteps, countAt } = readHead(reportText);
  need(head !== null, 'no head block');
  const runLevel = head.runLevel.map((line) => ({ line, kind: RUN_LEVEL_LINES.find((entry) => entry.shape.test(line)) }));
  need(runLevel.every((entry) => entry.kind !== undefined), 'a run-level line outside the closed list');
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
  let named = 0;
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
    named += 1;
  }
  const allBlocking = rows.filter((row) => row.ran).reduce((sum, row) => sum + row.blocking, 0);
  need(
    countLine === null ? allBlocking === 0 : Number(countLine[2]) === allBlocking,
    'the findings count does not match the gate lines'
  );
  for (const row of rows) {
    // One named entry per finding, except osv-scanner's, which is one per
    // advisory however many lockfiles carry it: never more entries than that.
    need(entries.get(row.role).length <= row.blocking, 'more findings named than the gate line counts');
  }

  // Same file and line, one finding from each secrets gate: an annotation, never a merge.
  for (const a of entries.get('secrets') ?? []) {
    for (const b of entries.get('secrets-history') ?? []) {
      if (a.file !== null && b.file !== null && a.file === b.file && a.line === b.line) {
        a.same = 'secrets-history';
        b.same = 'secrets';
      }
    }
  }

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

  // Limits: the not-covered line, and the closed list of notes.
  const refused = head.runLevel.some((line) => TRUST_BASE_REFUSED.test(line));
  let notes = [];
  if (!refused) {
    need(countAt >= 0, 'no count line under the head block');
    notes = readLimitNotes(lines, countAt, rows);
  }
  const rules = rulesFacts(lines, pointerAt);
  const changing = runLevel.filter((entry) => entry.kind.rules);
  const other = runLevel.filter((entry) => !entry.kind.rules);
  const facts = {
    changes: rules.changes,
    removed: changing.length > 0,
    other: other.length,
    rules: [
      ...(rules.changes > 0 ? [`- ${inert(rules.words, NOTE_MAX)}, listed in the full report below.`] : []),
      ...changing.map((entry) => `- ${inert(entry.line, NOTE_MAX)}`),
    ],
  };

  const order = [...rows].sort((a, b) => a.result.group - b.result.group);
  const out = [`### ${heading(kind, count, rows, facts)}`, ''];
  if (facts.rules.length > 0) {
    out.push('This pull request changes the rules it is judged by:', '', ...facts.rules, '');
  }
  if (other.length > 0) {
    out.push('What the report says about this run as a whole:', '', ...other.map((entry) => `- ${inert(entry.line, NOTE_MAX)}`), '');
  }
  out.push(
    commitLine(context, rules.sentence),
    '',
    '| Gate | Result | What it found |',
    '|---|---|---|',
    ...order.map(
      (row) => `| ${row.role} (${row.product}) | ${row.result.word ?? row.state} | ${foundCell(row, entries.get(row.role))} |`
    ),
    ''
  );
  if (more > 0) {
    out.push(`The report names the first ${named + omitted} blocking findings; ${more} more ${more === 1 ? 'is' : 'are'} in the full report.`, '');
  }
  if (omitted > 0) {
    out.push(
      `${plural(omitted, 'named finding is', 'named findings are')} not shown here: the report's lead left ${omitted === 1 ? 'it' : 'them'} out for unsafe characters.`,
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
          : `Full detail: the folded report below, section ${step[1]}.`;
      out.push(`- ${step[1]} (${step[2]}) ${word}. ${detail} Where to record a reviewed finding: ${step[3]}`);
    }
    out.push('');
  }
  const partial = rows.filter((row) =>
    [RESULTS.missing, RESULTS.couldNotRun, RESULTS.checkedNothing, RESULTS.unenforced, RESULTS.unenforcedBlocks].includes(row.result)
  ).length;
  const limits = [
    ...(partial === 0
      ? []
      : [
          `- ${partial} of ${rows.length} gate${rows.length === 1 ? '' : 's'} did not give a full answer (missing, could not run, checked nothing or not enforced): see the table above.`,
        ]),
    ...new Set([
      ...head.notCovered.map((line) => `- ${inert(line, NOTE_MAX)}`),
      ...notes.map((note) => `- ${note.role} (${PRODUCT_OF[note.role]}), note ${note.id}: ${inert(note.message, NOTE_MAX)}`),
    ]),
  ];
  if (refused) {
    out.push('Limits of this run: no gate ran, so no gate notes.', '');
  } else if (limits.length === 0 && (runLevel.length > 0 || rules.changes > 0)) {
    out.push('Limits of this run: the report lists no gate notes; read the lines about this run above.', '');
  } else if (limits.length === 0) {
    out.push('Limits of this run: the report lists none.', '');
  } else {
    out.push('Limits of this run:', '', ...limits.slice(0, LIMITS_MAX));
    if (limits.length > LIMITS_MAX) {
      out.push(`- and ${limits.length - LIMITS_MAX} more in the full report`);
    }
    out.push('');
  }
  need(out.join('\n').length <= (context.limit ?? SUMMARY_LIMIT), 'the summary is over its limit');
  return out;
}

/**
 * The comment body: the marker first, as before, then the summary (or the
 * one line saying it could not be built), then today's body whole, under
 * its own "Conductor report" heading. The summary's length comes out of the
 * room the report has, so the body stays under the same limit as before.
 */
export function composeCommentBody(reportText, marker, context, buildCommentBody) {
  const summary = buildSummary(reportText, { ...context, surface: 'comment' }).lines;
  if (summary.length === 0) {
    return buildCommentBody(reportText, marker);
  }
  const room = summary.join('\n').length + 2;
  const today = buildCommentBody(reportText, marker, room);
  const rest = today.startsWith(`${marker}\n`) ? today.slice(marker.length + 1) : null;
  if (rest === null) {
    return today;
  }
  return [marker, ...summary, '', rest].join('\n');
}
