// The combined report, for a terminal.
//
// One section per gate in gate order, findings within a gate ordered
// blocking-first, and a one-line verdict at the end. Three things are in
// here deliberately rather than for completeness:
//
//  - Each gate's own threshold is printed in its own section, because
//    there is no shared one and printing a single number would imply there
//    was.
//
//  - The suppressed and ignored counts are printed even when they are
//    zero. Those numbers are the user's own earlier decisions, and hiding
//    them makes a repository with two hundred baselined findings read as
//    clean.
//
//  - A gate that could not run gets a loud section rather than an empty
//    one. An empty section and a clean section look identical at a glance,
//    and that is exactly the confusion that lets a switched-on gate sit
//    uninstalled for months.
//
// No colour and no unicode. This output is read in a pre-commit hook, in
// CI logs, and in pasted issue reports, and the plainest thing that works
// everywhere is worth more here than a nicer-looking terminal.

import path from 'node:path';

import { appendAll } from './append-all.js';
import { type Finding, compareFindings } from './envelope.js';
import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, gateExitBlocks } from './exit-codes.js';
import { existingFindingsLines } from './existing-findings.js';
import {
  CONDUCTOR_OWN_REASONS,
  type GateOutcome,
  PREVIEW_WITHHELD,
  cleanOutputLine,
  cleanPreviewLine,
  conductorStatedReason,
  resolutionPlace,
  versionCharacters,
  versionSkewRemedy,
} from './gate-runner.js';
import { isLegacyContractPath, legacyChangedSentence } from './intent-prepare.js';
import type { ReportedMatch } from './intent-prepare.js';
import { SPEC_DIR } from './intent-spec.js';
import { POLICY_FILE_NAME, PRODUCT_FOR_ROLE } from './policy.js';
import { oneLine, summaryField } from './escape.js';
import { escapeNonAscii } from './policy-diff.js';
import { INTENT_WARNING } from './rule-ids.js';
import {
  FIELD_CHARS_MAX,
  SECTION_ROWS_MAX,
  type Whole,
  capField,
  capList,
  moreNotShown,
  whereWhole,
} from './section-caps.js';
import { notCoveredClause } from './unread-manifests.js';
import {
  type RunResult,
  TRUST_BASE_REFUSED_DETAIL,
  guardPreview,
  isProposal,
  ranProposedPolicy,
} from './run.js';

/** A field cut to the cap, then escaped: in that order, so no escape is cut in half. */
function escapedField(text: string, whole: Whole | null, options: { word?: boolean } = {}): string {
  return escapeNonAscii(whole === null ? text : capField(text, whole, options));
}

/**
 * Where a field over the cap is whole, for one SARIF does not always carry:
 * `whole` when one of `texts`, which SARIF does carry, holds it, else 'gate'.
 */
function wholeIfIn(text: string, texts: () => string[], whole: Whole): Whole {
  return text.length <= FIELD_CHARS_MAX || texts().some((each) => each.includes(text)) ? whole : 'gate';
}

// A file path in a finding is the head's choice on any pull-request run (a
// file named with a right-to-left override in it), so in the text report,
// and so in the pull-request comment, every path is printed with
// escapeNonAscii (audit 2026-10-27 fix round, N3). A package name is the
// head's choice in the same way (a dependency named with line feeds in it,
// audit 2026-12-08, M1) and is printed the same way. SARIF keeps the real
// path and name: code scanning has to find the file.
//
// `whole` is where the uncut text is when a field is over the cap
// (capField, src/section-caps.ts); null for the head block, whose lines have
// a shorter cap of their own (summaryField).
function subjectLabel(finding: Finding, whole: Whole | null): string {
  const subject = finding.subject;
  switch (subject.kind) {
    case 'package':
      return `${escapedField(subject.name, whole)} (${escapedField(subject.manifest, whole)})`;
    case 'location':
      return `${escapedField(subject.file, whole)}:${subject.line}:${subject.column}`;
    case 'paths':
      return (whole === null ? subject.paths : capList(subject.paths, whole)).map(escapeNonAscii).join(', ');
    case 'contract':
      if (subject.category === undefined) {
        return 'intent contract';
      }
      // Capped and not escaped, as the rule id beside it is.
      return `contract: ${whole === null ? subject.category : capField(subject.category, whole, { word: true })}`;
    case 'none':
      return '';
  }
}

/**
 * The findings of one section, as the entries a reader sees.
 *
 * For osv-scanner one entry per ADVISORY ON ONE INSTALLED PACKAGE, however
 * many lockfiles carry it: a repository with a dozen lockfiles pinning the
 * same lodash printed the same advisory a dozen times, and the one fact that
 * differed between those lines, the lockfile, is what --verbose lists. Every
 * other gate keeps one entry per finding. Presentation only: the findings
 * themselves, their count, SARIF and the exit decision are all untouched.
 */
function findingEntries(gate: Pick<GateOutcome, 'product' | 'findings'>): Finding[][] {
  const sorted = [...gate.findings].sort(compareFindings);
  if (gate.product !== 'osv-scanner') {
    return sorted.map((finding) => [finding]);
  }
  const groups = new Map<string, Finding[]>();
  for (const finding of sorted) {
    const name = finding.subject.kind === 'package' ? finding.subject.name : '';
    const key = JSON.stringify([
      finding.ruleId,
      name,
      finding.details.version ?? null,
      finding.blocking,
      finding.severity,
      finding.details.baseline ?? null,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  return [...groups.values()];
}

/**
 * Entries with a repeated NAME made one: the same rule, package name,
 * severity, blocking mark and message in several manifests. Presentation only,
 * and for the partial results only (partialReportLines): a gate that ran keeps
 * one line per finding, which the summary's reader (scripts/lib/summary.mjs)
 * adds up to the report's count line. A finding with no package name is left
 * alone, and so are osv-scanner's entries, which are grouped above.
 */
function groupRepeatedNames(entries: Finding[][]): Finding[][] {
  const groups = new Map<string, Finding[]>();
  const out: Finding[][] = [];
  for (const entry of entries) {
    const first = entry[0] as Finding;
    if (first.product === 'osv-scanner' || first.subject.kind !== 'package') {
      out.push(entry);
      continue;
    }
    const key = JSON.stringify([first.ruleId, first.subject.name, first.severity, first.blocking, first.message]);
    const group = groups.get(key);
    if (group === undefined) {
      const started = [...entry];
      groups.set(key, started);
      out.push(started);
    } else {
      appendAll(group, entry);
    }
  }
  return out;
}

/** How many manifests a grouped entry names on its head line; --verbose lists them all under it. */
const MANIFESTS_NAMED = 3;

/**
 * The manifests of a grouped entry as the gate gave them, one for each that
 * reads differently once escaped. They are cut and escaped where they are
 * printed, so two long paths with the same start still count as two.
 */
function manifestsOf(entry: Finding[]): string[] {
  const byPrinted = new Map<string, string>();
  for (const each of entry) {
    const manifest = each.subject.kind === 'package' ? each.subject.manifest : '';
    byPrinted.set(escapeNonAscii(manifest), manifest);
  }
  return [...byPrinted.values()];
}

/** The head-line subject of a grouped entry: the name, the count, the first few manifests. */
function repeatedSubject(entry: Finding[], whole: Whole): string {
  const subject = (entry[0] as Finding).subject;
  const name = subject.kind === 'package' ? escapedField(subject.name, whole) : '';
  const manifests = manifestsOf(entry);
  const named = manifests.slice(0, MANIFESTS_NAMED).map((manifest) => escapedField(manifest, whole));
  const more = manifests.length - MANIFESTS_NAMED;
  return (
    `${name}  ${entry.length} findings in ${manifests.length} manifest${manifests.length === 1 ? '' : 's'} ` +
    `(${named.join(', ')}${more > 0 ? ` and ${more} more` : ''})`
  );
}

function isDev(finding: Finding): boolean {
  const groups = finding.details.dependencyGroups;
  return Array.isArray(groups) && groups.includes('dev');
}

/** The osv-scanner head-line subject: package@installed, the lockfile or the count, the fix, dev. */
function osvSubject(entry: Finding[], whole: Whole | null): string {
  const first = entry[0] as Finding;
  const plain = (text: string, options: { word?: boolean } = {}): string =>
    whole === null ? text : capField(text, whole, options);
  const name = first.subject.kind === 'package' ? first.subject.name : '';
  const installed = typeof first.details.version === 'string' ? first.details.version : '';
  const where =
    entry.length === 1 && first.subject.kind === 'package'
      ? `(${escapedField(first.subject.manifest, whole)})`
      : `${entry.length} lockfiles`;
  const fixed =
    typeof first.details.fixedVersion === 'string' ? `fix ${plain(first.details.fixedVersion)}` : 'no fix listed';
  const dev = entry.filter(isDev).length;
  const devLabel = dev === 0 ? '' : dev === entry.length ? '  dev' : `  dev in ${dev} of ${entry.length}`;
  // One word each: the summary's reader finds the package and its version by
  // the spaces around them.
  return `${escapedField(name, whole, { word: true })}@${plain(installed, { word: true })} ${where}  ${fixed}${devLabel}`;
}

/**
 * Where a pinned version of a transitive package goes, and the command that
 * shows what brings a package in, by the NAME of the lockfile osv-scanner
 * found the advisory through. The name is the only thing read: a lockfile
 * says which package manager wrote it, and nothing here opens one.
 */
const OVERRIDE_ROUTES: Readonly<Record<string, { field: string; why?: string }>> = {
  'package-lock.json': { field: '"overrides" in package.json (npm)', why: '"npm explain <package>"' },
  'npm-shrinkwrap.json': { field: '"overrides" in package.json (npm)', why: '"npm explain <package>"' },
  'pnpm-lock.yaml': {
    field:
      '"overrides" in pnpm-workspace.yaml or "pnpm.overrides" in package.json, whichever your pnpm version reads (pnpm)',
    why: '"pnpm why <package>"',
  },
  'yarn.lock': { field: '"resolutions" in package.json (yarn)', why: '"yarn why <package>"' },
  'bun.lock': { field: '"overrides" in package.json (bun)' },
  'bun.lockb': { field: '"overrides" in package.json (bun)' },
};

function orList(items: string[]): string {
  return items.length <= 2 ? items.join(' or ') : `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;
}

/**
 * How to clear a blocking advisory that lists a fix (issue 205), once per
 * section: a pull request that upgraded one package was blocked by
 * advisories in a package the upgrade pulled in, and the report named the
 * fixed version and no way to reach it.
 *
 * Built from what osv-scanner printed and nothing else: that an advisory
 * blocks, that it lists a fix, and the lockfile it was found through.
 * osv-scanner's JSON carries no dependency path and no direct-or-transitive
 * mark, and the umbrella resolves no dependency graph, so the lines give both
 * routes and say which fact is missing rather than guess which applies.
 * Words only: nothing here is read by a count, SARIF or the exit code.
 */
function clearingLines(gate: GateOutcome): string[] {
  if (gate.product !== 'osv-scanner') {
    return [];
  }
  const manifests = new Set<string>();
  for (const finding of gate.findings) {
    if (finding.blocking && typeof finding.details.fixedVersion === 'string' && finding.subject.kind === 'package') {
      manifests.add(path.posix.basename(finding.subject.manifest));
    }
  }
  if (manifests.size === 0) {
    return [];
  }
  // hasOwn, because the name is the pull request's: "constructor" is a key
  // every object answers to.
  const routes = [...manifests]
    .sort()
    .map((manifest) => (Object.hasOwn(OVERRIDE_ROUTES, manifest) ? OVERRIDE_ROUTES[manifest] : undefined));
  const fields = [...new Set(routes.flatMap((route) => (route === undefined ? [] : [route.field])))];
  if (routes.some((route) => route === undefined)) {
    fields.push("your package manager's own override mechanism");
  }
  const whys = [...new Set(routes.flatMap((route) => (route?.why === undefined ? [] : [route.why])))];
  const why = whys.length === 0 ? "your package manager's dependency tree" : orList(whys);
  return [
    '  to clear a blocking advisory that lists a fix: move the package to its "fix" version or later.',
    '    osv-scanner names the package and the lockfile. It does not say whether your own manifest names the',
    `    package or which dependency brings it in, so this report cannot either; ${why} shows it.`,
    '    - your manifest names it: raise the version there and update the lockfile.',
    '    - another package brings it in (a transitive dependency): upgrade that package to a release that takes',
    `      the fixed version, or pin the fixed version yourself with ${orList(fields)}.`,
    '    - neither can be done yet: an [[IgnoredVulns]] entry in osv-scanner.toml with a reason and an ignoreUntil',
    '      date. The cost: the advisory stops blocking while the vulnerable version stays installed, and a pull',
    "      request is judged by the base branch's osv-scanner.toml, so the entry counts once it is merged there.",
  ];
}

function shortCommit(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 7) : null;
}

/** gitleaks' own identity for a finding: the commit it was seen in and its fingerprint. */
function gitleaksLines(finding: Finding, whole: Whole): string[] {
  const commit = shortCommit(finding.details.commit);
  const parts = [
    ...(commit === null ? [] : [`commit ${commit}`]),
    ...(finding.fingerprint === null ? [] : [`fingerprint ${capField(finding.fingerprint.value, whole)}`]),
  ];
  // Whole, unlike the kept commit, whose full id is in the fingerprint beside
  // it: these ids are printed nowhere else in the text, and .gitleaksignore
  // matches a full one only.
  const alsoIn = Array.isArray(finding.details.alsoIn)
    ? finding.details.alsoIn.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : [];
  if (alsoIn.length > 0) {
    parts.push(`also in ${capList(alsoIn, whole).join(', ')}`);
  }
  const lines = parts.length === 0 ? [] : [`      ${parts.join('  ')}`];
  const twins = finding.details.possiblySameSecretAs;
  if (Array.isArray(twins) && twins.length > 0) {
    lines.push(
      `      possibly the same secret as ${capList(twins.map(String), whole).join(', ')} (same rule, file, columns and entropy; ` +
        'a merge reports a moved line again)'
    );
  }
  return lines;
}

/**
 * The umbrella's own finding for a gate that did not complete, whose message
 * is that gate's detail plus its stderr: both already printed in the section
 * just above it. gate-missing is not one, its message carries the install
 * remedy, which the section does not print anywhere else.
 */
function isRepeatedProblem(finding: Finding): boolean {
  return (
    finding.product === 'conductor' &&
    (finding.ruleId === 'conductor/gate-failed' || finding.ruleId === 'conductor/gate-output-unparseable')
  );
}

/** What the partial results change in a finding's lines: a marker that claims nothing, and gate-failed's sentence. */
interface PartialWording {
  thresholdUnknown?: boolean;
  listFollows?: boolean;
}

/** `whole` says where a field over the cap is to be read whole (src/section-caps.ts). */
function findingLines(
  entry: Finding[],
  verbose: boolean,
  shortProblem: boolean,
  whole: Whole,
  partial: PartialWording = {}
): string[] {
  const finding = entry[0] as Finding;
  const marker = partial.thresholdUnknown === true ? ' finding' : finding.blocking ? 'BLOCKING' : '  report';
  // Text, whatever its type says: dep-guard's normalizer checks only that it
  // is a string. One word, as the summary's reader takes it.
  const level = capField(finding.severity, whole, { word: true });
  const severity = finding.severityIsDerived ? `${level}*` : level;
  const osv = finding.product === 'osv-scanner' && finding.subject.kind === 'package';
  const subject = osv
    ? osvSubject(entry, whole)
    : entry.length > 1
      ? repeatedSubject(entry, whole)
      : subjectLabel(finding, whole);
  // The vulnerabilities gate's base-comparison label, on a compared
  // pull-request run only: the label is set nowhere else.
  const baseline = finding.details.baseline;
  const label = baseline === 'introduced' || baseline === 'present-on-base' ? `  ${baseline}` : '';
  // One word, because the summary's reader ends the rule id at a space.
  const head = `  ${marker}  ${severity.padEnd(9)} ${capField(finding.ruleId, whole, { word: true })}${
    subject === '' ? '' : `  ${subject}`
  }${label}`;
  // A gate that could not run already printed its reason, and the gate's own
  // output, in the lines above this one. The umbrella's finding carries the
  // same two again for SARIF, where they are the only record; here they were
  // the second and third copy of one failure.
  // The unparseable finding keeps the one sentence the section above does not
  // say: whose side the problem is on.
  const message = !shortProblem
    ? capField(finding.message, whole)
    : finding.ruleId === 'conductor/gate-output-unparseable'
      ? 'Nothing was verified by this gate; the reason is above. This is the umbrella being out of date with that gate, not a problem in your code.'
      : partial.listFollows === true
        ? 'This gate did not complete; the reason is above. What it printed before it stopped follows, and none of it is counted.'
        : 'Nothing was verified by this gate; the reason is above.';
  const lines = [head, `      ${message}`];
  if (finding.product === 'gitleaks') {
    lines.push(...gitleaksLines(finding, whole));
  }
  if (verbose && entry.length > 1) {
    const listed = (paths: string[]): string => capList(paths, whole).map(escapeNonAscii).join(', ');
    if (osv) {
      const lockfiles = entry.map((each) => (each.subject.kind === 'package' ? each.subject.manifest : ''));
      lines.push(`      lockfiles: ${listed(lockfiles)}`);
    } else {
      lines.push(`      manifests: ${listed(manifestsOf(entry))}`);
    }
  }
  return lines;
}

/**
 * THE PARTIAL RESULTS of a gate that could not finish and printed what it had
 * found (GateOutcome.partialReport), under that gate's gate-failed finding: a
 * lead line in fixed words, the manifest counts when the gate gave them, then
 * the findings through the renderer every section uses, four columns deeper,
 * with the same cap.
 *
 * THE INDENT IS PART OF THE SHAPE. The lead is indented deeper than the
 * gate-failed finding and everything else deeper than the lead, so a reader of
 * the section that does not know this block (the summary of an older Action)
 * reads it as detail of that finding and counts nothing from it.
 * scripts/lib/summary.mjs reads the lead line whole, then the lines under it.
 *
 * Every line goes through cleanPreviewLine, stricter than a section of a gate
 * that ran: one line, no workflow command, printable ASCII.
 */
function partialReportLines(gate: GateOutcome, verbose: boolean): string[] {
  const partial = gate.partialReport;
  if (partial === undefined || gate.couldNotRun === null) {
    return [];
  }
  // The threshold itself is never printed: it is the gate's text.
  const thresholdUnknown = partial.thresholdUnknown === true;
  const blocking = thresholdUnknown
    ? 'blocking threshold not known'
    : `${partial.findings.filter((finding) => finding.blocking).length} blocking`;
  const lines = [
    `    partial results, because this gate could not finish: ${partial.findings.length} finding(s) ` +
      `(${blocking}) it reported before it stopped. They are not a complete result, and they ` +
      'change neither the verdict nor the exit code.',
  ];
  const { found, judged, notJudged } = partial.manifests ?? {};
  const counts = [
    ...(found === undefined ? [] : [`${found} found`]),
    ...(judged === undefined ? [] : [`${judged} judged`]),
    ...(notJudged === undefined ? [] : [`${notJudged} not judged`]),
  ];
  if (counts.length > 0) {
    lines.push(`      manifests, as the gate counted them: ${counts.join(', ')}`);
  }
  const entries = groupRepeatedNames(findingEntries({ product: gate.product, findings: partial.findings }));
  const shown = entries.slice(0, verbose ? SECTION_ROWS_MAX : FINDINGS_SHOWN_PER_GATE);
  for (const entry of shown) {
    // 'gate', never 'sarif': the SARIF log carries no partial result.
    for (const line of findingLines(entry, verbose, false, 'gate', { thresholdUnknown })) {
      lines.push(`    ${line}`);
    }
  }
  const hidden = entries.slice(shown.length).reduce((total, entry) => total + entry.length, 0);
  if (hidden > 0) {
    const where = verbose ? whereWhole('gate') : 're-run with --verbose.';
    lines.push(`      ${moreNotShown(hidden, 'finding(s) in the partial results', where)}`);
  }
  return lines.map(cleanPreviewLine);
}

/**
 * How many entries a section prints before it rolls the rest up into one
 * line, unless --verbose. A full-history gitleaks scan or an osv-scanner run
 * over an old lockfile printed six hundred lines on one repository, which
 * buries the verdict and every other gate. Findings past the cap are still
 * findings: they are counted in every number on the report, they are in the
 * SARIF log, --verbose prints them (up to SECTION_ROWS_MAX,
 * src/section-caps.ts), and the exit code never reads this.
 */
export const FINDINGS_SHOWN_PER_GATE = 20;

/**
 * The facts that are a list conductor composed (files, and the advisories
 * osv-scanner.toml filtered). Printed whole: the summary's reader matches the
 * end of each and counts the advisory ids in the last one, so a cut one would
 * cost the run its summary, and a monorepo's list is long on an ordinary run.
 */
const LIST_FACTS = new Set(['lockfiles', 'not-scanned', 'suppressed-by-osv-scanner.toml']);

/**
 * The base comparison under the vulnerabilities gate's threshold line: the
 * ref, the two counts, the base policy and what it means here, then one line
 * per lockfile the comparison was unavailable for. Nothing on a run with no
 * comparison.
 */
function baseComparisonLines(gate: GateOutcome, whole: Whole): string[] {
  const comparison = gate.baseComparison;
  if (comparison === undefined) {
    return [];
  }
  const meaning = comparison.policy === 'report' ? 'report (not blocking)' : 'block (blocking)';
  // The log carries these two only inside conductor's own note about them.
  const notes = (): string[] => gate.diagnostics.map((diagnostic) => diagnostic.message);
  const field = (text: string): string => capField(text, wholeIfIn(text, notes, whole));
  return [
    `  base comparison  ${comparison.ref}  introduced ${comparison.introduced}  ` +
      `present-on-base ${comparison.presentOnBase}  present-on-base: ${meaning}`,
    ...comparison.unavailable.map(
      (entry) =>
        `  base comparison unavailable for ${field(entry.path)}: ${field(entry.reason)}; counted as introduced`
    ),
  ];
}

/**
 * How many present-on-base findings were reported and NOT blocking, across
 * the gates: the vulnerabilities gate under present-on-base: report. The
 * number on the report's third line and in the exit-0 verdict clause.
 */
function presentOnBaseReported(result: RunResult): number {
  return result.gates
    .filter((gate) => gate.baseComparison?.policy === 'report')
    .flatMap((gate) => gate.findings)
    .filter((finding) => finding.details.baseline === 'present-on-base' && !finding.blocking).length;
}

function header(gate: GateOutcome, verbose: boolean): string {
  const version = gate.productVersion === null ? '(version unknown)' : capField(gate.productVersion, 'gate');
  // On the header line rather than only at the bottom of the section: a
  // reader scanning headers for the gate that refused their commit has to
  // be able to see, in the same glance, that this one did not.
  const enforcement = gate.enforce ? '' : '  [not enforced]';
  if (gate.couldNotRun !== null) {
    return `${gate.role}  ${gate.product} ${version}  DID NOT RUN (${gate.couldNotRun.reason})${enforcement}`;
  }
  const source = gate.binary === null ? '' : `  via ${gate.binary.candidate} on ${gate.binary.source}`;
  // Only with --verbose, and only a limit the policy set: a default is the
  // same on every run and says nothing about this repository.
  const limit =
    verbose && gate.timeLimit?.source === 'policy' ? `  limit ${Math.round(gate.timeLimit.ms / 1000)}s (policy)` : '';
  return `${gate.role}  ${gate.product} ${version}  exit ${gate.exitCode ?? '?'}  ${gate.durationMs}ms${limit}${source}${enforcement}`;
}

/**
 * The line that keeps a green exit from being a surprise.
 *
 * A report with BLOCKING on it and exit 0 at the bottom reads as a bug in
 * the umbrella unless the reason is on the same screen, in words rather
 * than in a flag somebody has to go and look up in the policy file.
 */
function enforcementNote(gate: GateOutcome): string | null {
  if (gate.enforce) {
    return null;
  }
  if (gate.couldNotRun !== null) {
    return (
      `  not enforced: this gate could not run, and enforce is false for it in .guardrails.yaml, ` +
      'so it is a note here rather than a failed run. ' +
      (gate.partialReport === undefined
        ? 'Nothing was checked by it.'
        : 'What it reported above is partial, and does not fail the run.')
    );
  }
  const blocking = gate.findings.filter((finding) => finding.blocking).length;
  if (blocking > 0 || gateExitBlocks(gate)) {
    return (
      `  not enforced: this gate reported ${blocking} blocking finding(s) and exited ` +
      `${gate.exitCode ?? '?'}, and enforce is false for it in .guardrails.yaml, so the commit ` +
      'proceeds. Set enforce: true there to make it block.'
    );
  }
  // A gate that ran and checked nothing (an intent gate with no contract, a
  // scanner with nothing to scan) found nothing because it looked at nothing,
  // and "found nothing to block on" reads as a clean result (audit
  // 2026-10-28, N5). The same predicate and words as the verdict's list.
  if (gateCheckedNothing(gate)) {
    return (
      '  not enforced: enforce is false for this gate in .guardrails.yaml, and it checked ' +
      `nothing here: ${checkedNothingWording(gate)}. This is not a clean result.`
    );
  }
  return '  not enforced: enforce is false for this gate in .guardrails.yaml. It found nothing to block on here.';
}

/**
 * Where the intent gate's contract came from, and what it measured against.
 *
 * Both halves are on one line and both are always printed when there is a
 * prepared run, including the base. A reader looking at a drift finding has
 * to be able to tell "checked the branch against main using the spec" from
 * "checked the index against a contract in the repository" without opening
 * the policy file or the CI configuration, because those are two different
 * claims and only one of them is about the pull request.
 */
function contractLine(gate: GateOutcome): string | null {
  if (gate.intent === undefined) {
    return null;
  }
  const source = gate.intent.contractSource;
  const where =
    source.kind === 'native'
      ? // The path already names the directory, and the aside says what a
        // reader who has not followed intent-guard's releases cannot get from
        // the path alone: that this is the old name and a newer gate moves it.
        // An unfrozen draft is named as one: the gate scored it because the
        // policy sets require-frozen: false (issue 174), and calling it frozen
        // would say a person approved it.
        `the repository's own ${source.unfrozen === true ? 'unfrozen draft' : 'frozen'} ${source.path}${
          isLegacyContractPath(source.path) ? ' (pre-1.3 directory, still read)' : ''
        }${source.unfrozen === true ? ' (require-frozen: false)' : ''}`
      : source.kind === 'imported'
        ? `spec ${source.spec}${source.plan === null ? '' : ` plus plan ${source.plan}`}`
        : 'none';
  const base =
    gate.intent.baseRef === null ? 'base: none, the git index' : `base: ${gate.intent.baseRef}`;
  return `  contract: ${where}   ${base}`;
}

/** The convention match behind a gate's contract, when the branch name chose it. */
export function conventionMatch(gate: GateOutcome): ReportedMatch | null {
  const source = gate.intent?.contractSource;
  return source?.kind === 'imported' && source.match !== undefined ? source.match : null;
}

/**
 * The weak-match line, printed under the contract line in every report.
 *
 * The shared words are charset-restricted tokens (isSignificant in
 * intent-spec.ts), so nothing the branch was called beyond them reaches this
 * line, and the runner-up is a filename the specs directory listed.
 */
function weakMatchLine(match: ReportedMatch): string {
  const words = (list: string[]): string => list.map((word) => `"${word}"`).join(', ');
  const why =
    match.weakBecause.includes('length-tiebreak') && match.runnerUp !== null
      ? `the branch name shares ${words(match.shared)} with this spec and ` +
        `${words(match.runnerUpShared)} with ${SPEC_DIR}/${match.runnerUp}; the longer word decided it.`
      : `the branch name shares only ${words(match.shared)} with this spec's name.`;
  const remedy =
    match.remedy === 'pr-body'
      ? 'To be sure this is the right contract, add a "Spec: <path>" line to the pull request body ' +
        "or rename the branch to the spec's name."
      : "To be sure this is the right contract, pass --spec <path> or rename the branch to the spec's name.";
  return `  match: weak, ${why} ${remedy}`;
}

/**
 * The lines a convention match adds to the gate block: the weak line and the
 * changed-winner note, printed in every report, and the chosen-by line,
 * printed for every strength under --verbose so a strong or exact choice is
 * visible too.
 */
function conventionLines(gate: GateOutcome): { under: string[]; chosenBy: string | null } {
  const match = conventionMatch(gate);
  if (match === null) {
    return { under: [], chosenBy: null };
  }
  const under: string[] = [];
  if (match.strength === 'weak') {
    under.push(weakMatchLine(match));
  }
  if (match.legacy !== null) {
    under.push(`  note: ${legacyChangedSentence(match.legacy)}`);
  }
  const chosenBy =
    `  chosen by: branch name, ${match.strength}, shared: ${match.shared.join(' ')}` +
    (match.runnerUp === null ? '' : `, runner-up ${SPEC_DIR}/${match.runnerUp}`);
  return { under, chosenBy };
}

/**
 * One gate's section. A field a gate printed is cut to one shared cap
 * (src/section-caps.ts) before it is put in a line. `whole` is where the
 * notice on a cut field sends the reader when the SARIF log carries such a
 * field: the log for a primary run, the gate itself for a preview, which the
 * log does not carry. A field the log never has says 'gate' on both.
 *
 * NOT CAPPED: the lists of files on the facts line and the NUMBER of note
 * lines and base-comparison lines, because scripts/lib/summary.mjs reads or
 * counts every one; and the lines conductor composes itself from its own
 * words, the policy, refs and the names of files it opened.
 */
function gateSection(gate: GateOutcome, verbose: boolean, whole: Whole = 'sarif'): string[] {
  const lines: string[] = ['', header(gate, verbose)];

  // Directly under the header: what this gate's verdict does not cover
  // (the vulnerabilities gate only), so the section does not read as a scan
  // of ecosystems it was never handed.
  const notCovered = notCoveredOf(gate);
  if (notCovered !== null) {
    lines.push(`  not covered: ${notCoveredClause(notCovered)}`);
  }

  // Under the header, on every outcome that carries it: gitleaks' own
  // --timeout is not conductor's limit, and the gate-error it produces is the
  // outcome a reader most needs this on.
  if (gate.gateOwnOption !== undefined) {
    lines.push(`  note conductor/option-is-gate-own: ${gate.gateOwnOption}`);
  }
  // Under the header too: a family gate run from PATH because the
  // repository's own node_modules/.bin had no copy (issue 185).
  const fallback = pathFallbackLine(gate);
  if (fallback !== null) {
    lines.push(fallback);
  }
  // Under the header too: the header names the version and the location,
  // and this says that version is not the one the run was pinned to.
  const skew = versionSkewLine(gate);
  if (skew !== null) {
    lines.push(skew);
  }

  const contract = contractLine(gate);
  if (contract !== null) {
    lines.push(contract);
    // The weak line and the changed-winner note sit directly under the
    // contract line; the chosen-by line, --verbose only, after any other note.
    const convention = conventionLines(gate);
    lines.push(...convention.under);
    if (gate.intent?.note !== undefined) {
      // 'gate': the SARIF log does not carry this note.
      lines.push(`  note: ${capField(gate.intent.note, 'gate')}`);
    }
    if (verbose && convention.chosenBy !== null) {
      lines.push(convention.chosenBy);
    }
  }

  if (gate.couldNotRun !== null) {
    // The log carries the detail when the finding about this gate repeats it.
    const { detail } = gate.couldNotRun;
    const messages = (): string[] => gate.findings.map((finding) => finding.message);
    lines.push(`    ${capField(detail, wholeIfIn(detail, messages, whole))}`);
    if (gate.couldNotRun.gateSaid !== undefined) {
      lines.push(`    gate said: "${gate.couldNotRun.gateSaid}"`);
    }
    if (gate.stderr.trim().length > 0) {
      if (gate.couldNotRun.reason === 'timed-out') {
        // What a stopped gate printed is often a warning that has nothing to
        // do with the stop; the line above is the reason.
        lines.push('    (printed by the gate before it was stopped; not the reason it stopped)');
      }
      // 'gate': the SARIF log carries the first 2,000 characters of a stderr.
      const printed = gate.stderr.trim().split('\n');
      for (const line of printed.slice(0, SECTION_ROWS_MAX)) {
        lines.push(`    | ${cleanOutputLine(capField(line, 'gate'))}`);
      }
      if (printed.length > SECTION_ROWS_MAX) {
        // No "| " in front, which every line of the gate's own has.
        const more = printed.length - SECTION_ROWS_MAX;
        lines.push(`    ${moreNotShown(more, 'line(s) of what this gate printed', whereWhole('gate'))}`);
      }
    }
  }

  // Sorted here rather than relying on the order the gate happened to emit:
  // blocking first, then by severity. A section whose first line is a low
  // finding buries the one that just refused a commit. The cap keeps that
  // order, so what it rolls up is always the least severe.
  const entries = findingEntries(gate);
  const shown = entries.slice(0, verbose ? SECTION_ROWS_MAX : FINDINGS_SHOWN_PER_GATE);
  const listFollows = gate.partialReport !== undefined;
  for (const entry of shown) {
    const shortProblem = gate.couldNotRun !== null && isRepeatedProblem(entry[0] as Finding);
    lines.push(...findingLines(entry, verbose, shortProblem, whole, { listFollows }));
  }
  const hidden = entries.slice(shown.length).reduce((total, entry) => total + entry.length, 0);
  if (hidden > 0) {
    if (verbose) {
      // The line under this one is matched whole by every released summary
      // reader, so its words stay, and they tell a --verbose reader to pass
      // --verbose. This one, indented as detail of the finding above it, says
      // what that reader can do instead.
      lines.push(`      --verbose lists at most ${SECTION_ROWS_MAX} rows in a section; for the rest, ${whereWhole(whole)}`);
    }
    lines.push(
      `  ${moreNotShown(
        hidden,
        'finding(s) in this gate',
        're-run with --verbose, or read the SARIF report (--format sarif). They count toward everything on this report.'
      )}`
    );
  }
  appendAll(lines, partialReportLines(gate, verbose));
  // Under the findings it is about and above the gate's own run facts. Read
  // from every finding, not only the ones shown: the cap hides lines, never
  // what the section is about.
  if (gate.couldNotRun === null) {
    lines.push(...clearingLines(gate));
  }

  if (gate.couldNotRun === null) {
    const threshold =
      gate.run.failOn === null
        ? 'threshold not reported'
        : `threshold ${capField(String(gate.run.failOn), 'gate', { word: true })}`; // Not in the SARIF log.
    // "ignored 0" would state a fact the gate never stated for a gate that
    // drops ignored files before they reach its output, and it reads as
    // "nothing was ignored". The normalizer records which is which.
    const ignored =
      gate.run.details.ignoredReported === false
        ? 'ignored not reported'
        : `ignored ${gate.run.ignored}`;
    lines.push(`  ${threshold}   suppressed ${gate.run.suppressed}   ${ignored}`);
    appendAll(lines, baseComparisonLines(gate, whole));

    // The gate's own run facts: what it scanned, with what, against what.
    // These were being collected and then dropped.
    //
    // Scalars only. String() on an object gives "[object Object]", and on an
    // empty array gives nothing at all, so a naive render produced both a
    // line of noise and a key with no value. The structured members of this
    // bag (a category breakdown, a reason list) are already in the SARIF
    // details and, for the reasons, in a finding of their own; a terminal
    // summary line is not where they belong.
    // An intent gate that checked nothing ran no drift scoring, and the
    // normalizer's drift default ("proceed") would read as a drift verdict
    // it never reached (issue 174). Its row carries the skip reason instead.
    const checkedNothing = intentCheckedNothing(gate);
    const facts = Object.entries(gate.run.details)
      .filter(
        ([key, value]) =>
          // ignoredReported drives the line above rather than being a fact
          // about the run, so it is not printed twice. skipReason gets its
          // own line, below.
          key !== 'ignoredReported' &&
          key !== 'skipReason' &&
          !(checkedNothing && INTENT_SCORING_KEYS.has(key)) &&
          (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') &&
          value !== ''
      )
      .map(([key, value]) => `${key} ${LIST_FACTS.has(key) ? String(value) : capField(String(value), whole)}`);
    if (facts.length > 0) {
      lines.push(`  ${facts.join('   ')}`);
    }

    // The gate's own sentence for having checked nothing (issue 103), in the
    // words the pull-request path's skipped line uses for the same state.
    // The gate wrote it, so it is cleaned like any other gate text.
    // An older gate that found no contract gives no sentence of its own; the
    // row then says what the SARIF notification says for the same state.
    if (checkedNothing) {
      const skipReason = intentSkipReason(gate);
      lines.push(
        `  ${skipWording('no-contract').line}: ${
          skipReason === null ? INTENT_NO_CONTRACT_FALLBACK : cleanOutputLine(capField(skipReason, whole))
        }`
      );
    }

    for (const diagnostic of gate.run.diagnostics) {
      // The SARIF log carries one kind of gate note only, intent-guard's
      // warning (intentWarningNotifications, src/output-sarif.ts).
      const noteWhole = diagnostic.code === INTENT_WARNING ? whole : 'gate';
      lines.push(
        `  note ${capField(diagnostic.code, 'gate', { word: true })}: ${capField(diagnostic.message, noteWhole)}`
      );
    }
  }

  for (const diagnostic of gate.diagnostics) {
    lines.push(`  ! ${diagnostic.code}: ${capField(diagnostic.message, whole)}`);
  }

  // Last in the section, so it is the line under the findings it explains.
  const enforcement = enforcementNote(gate);
  if (enforcement !== null) {
    lines.push(enforcement);
  }

  return lines;
}

/**
 * One line per gate the stage filter held back.
 *
 * Deliberately not a section: nothing ran, so there is no header, no exit
 * code and no duration to put in one. It still has to be on screen, because
 * a run at the commit stage otherwise reads exactly like a run that checked
 * everything, and the whole point of a stage is that some gates did not.
 */
function deferredLines(result: RunResult): string[] {
  return result.deferred.map(
    (gate) =>
      `  deferred  ${gate.role}  ${gate.product}  did not run here; it runs from stage ${gate.stage} onwards`
  );
}

/**
 * One line per gate that had nothing to check.
 *
 * A line rather than silence, and a line rather than a finding. Silence makes
 * a branch with no spec read as a branch that passed the intent gate, which
 * is the confusion this family exists to prevent. A finding would put the
 * absence of a spec on the same footing as a drift, and it is not one: it is
 * the ordinary state of most branches in a repository that has not adopted
 * the flow yet.
 */
function skippedLines(result: RunResult): string[] {
  return result.skipped.map(
    (gate) =>
      `  skipped   ${gate.role}  ${gate.product}  ${skipWording(gate.reason).line}: ${gate.detail}`
  );
}

/**
 * How a skipped gate is worded, in each of the three places it is worded.
 *
 * ONE function rather than a phrase at each call site, because the report has
 * three of them and the first attempt changed one: the full report's own line
 * said "spec waived" while the verdict under it still said "had no contract
 * to check against" and the one-line summary still said "Nothing to check
 * against". Both of those tell a reader to go and write the spec that
 * whoever opened the pull request had just written down there is none of, and
 * the summary line is the one a pre-commit hook and a pull request comment
 * actually print.
 *
 * The `no-contract` wording is unchanged, deliberately: it was right, and a
 * repository on the adoption ramp reads it on most branches.
 */
interface SkipWording {
  /** The label in front of the skipped line in the full report. */
  line: string;
  /** The clause naming what happened, for the verdict sentence. */
  verdict: string;
  /** The lead-in on the one-line summary of an otherwise clean run. */
  summary: string;
}

type SkippedReason = RunResult['skipped'][number]['reason'];

function skipWording(reason: SkippedReason): SkipWording {
  if (reason === 'contract-waived') {
    return {
      line: 'spec waived',
      verdict: 'had its spec waived by the pull request body',
      summary: 'Spec waived by the pull request body',
    };
  }
  if (reason === 'spec-ambiguous') {
    // A spec exists; two or more matched equally. Never "nothing to check
    // against", which tells a reader to go and write one.
    return {
      line: 'spec ambiguous',
      verdict: 'matched two or more specs equally, so none was chosen',
      summary: 'No spec chosen, two or more matched the branch equally',
    };
  }
  return {
    line: 'no contract',
    verdict: 'had no contract to check against',
    summary: 'Nothing to check against',
  };
}

/**
 * One line per gate the --gate flag left out.
 *
 * The same reasoning as the deferred lines above, with the one difference
 * that there is no later stage to name: this gate is on in the policy file
 * and did not run because of how this one command was typed. Without the
 * line, a --gate run and a full run produce the same report.
 */
function excludedLines(result: RunResult): string[] {
  return result.excluded.map(
    (gate) =>
      `  excluded  ${gate.role}  ${gate.product}  did not run here; --gate did not name it`
  );
}

/**
 * One line per gate the policy file switches off with enabled: false, so an
 * adopter sees what is not running at all. Absent when none is.
 */
function disabledLines(result: RunResult): string[] {
  return (result.disabled ?? []).map(
    (gate) =>
      `  disabled  ${gate.role}  ${gate.product}  enabled: false in .guardrails.yaml; it did not run`
  );
}

/**
 * One line per gate skipped because the head tree equals the trust base's
 * (issue #69).
 *
 * Modeled on deferredLines and excludedLines just above: nothing ran for
 * these gates either, so there is no header, no exit code and no duration to
 * put in a section, and the reason has to be on screen or a run in this shape
 * reads exactly like a run that judged every enabled gate's tree.
 */
function treeUnchangedLines(result: RunResult): string[] {
  return result.treeUnchanged.map(
    (gate) =>
      `  tree-unchanged  ${gate.role}  ${gate.product}  did not run: the head tree is identical to the base tree, so there is no change for this gate to judge`
  );
}

/**
 * The one sentence the whole of pull-request mode has to fit into.
 *
 * Counted even at ZERO, by the family suppression rule: the number is the
 * answer to "did this pull request also try to change the rules", and leaving
 * it out when the answer is none makes a run in pull-request mode
 * indistinguishable from a run that was never in it.
 *
 * NEVER A COUNT THAT TREATS A GATE THAT COULD NOT RUN AS ZERO. A gate that
 * was put into pull-request mode and could not run reported no summary the
 * umbrella reads, so its proposals are not known rather than none. The
 * sentence then names those gates and counts only what the others proposed.
 * On a run with a trust base that includes a gate that stopped before its
 * pull-request mode was even decided (it carries no trustBase: a preparation
 * that failed, a git older than the floor, a missing binary), because it was
 * meant to run in that mode and reported nothing either.
 */
export function proposalCount(result: RunResult): string {
  const unknown = result.gates.filter(
    (gate) =>
      gate.couldNotRun !== null &&
      (gate.trustBase === undefined
        ? result.trustBase !== null
        : gate.trustBase.withheld === null && gate.trustBase.refused === null)
  );
  if (unknown.length === 0) {
    return `${result.proposals.length} control change(s) proposed in this pull request`;
  }
  const names = unknown.map((gate) => `${gate.role} (${gate.product})`).join(', ');
  return (
    `${result.proposals.length} control change(s) proposed by the gates that ran; ` +
    `${names} could not run, so the proposals of ${unknown.length === 1 ? 'that gate are' : 'those gates are'} not known`
  );
}

/**
 * The gates the umbrella did not hand the trust base to.
 *
 * This is the loud half and it must never be silent: a run where one gate was
 * not handed the base ref must not read like a run where every gate was. A
 * gate below its pull-request-mode minimum is never here (it is
 * could-not-run); what is left is an intent gate judging a contract imported
 * from the base for this run, and a product with no pull-request mode at all.
 * It is a statement about coverage rather than about anybody's code, so it is
 * a line and a notification rather than a finding, and it never reaches the
 * exit code.
 */
function withheldTrustBase(result: RunResult): Array<{ gate: GateOutcome; reason: string }> {
  return result.gates.flatMap((gate) => {
    const reason = gate.trustBase?.withheld;
    return reason === undefined || reason === null ? [] : [{ gate, reason }];
  });
}

/**
 * The gates whose own node_modules/.bin copy this run declined to take.
 *
 * ONE LINE FOR THE WHOLE RUN rather than one per gate. The fact is about the
 * run's mode, not about any gate's verdict, and in the repository shape it is
 * most likely to happen in, gates installed as devDependencies and nothing
 * else, it is true of all three at once. Three lines saying the same thing
 * would read as three problems.
 */
function nodeModulesSkippedLine(result: RunResult): string[] {
  const skipped = result.gates.flatMap((gate) =>
    gate.nodeModulesSkipped === undefined
      ? []
      : [`${gate.role} (${gate.product}) at ${gate.nodeModulesSkipped}`]
  );
  if (skipped.length === 0) {
    return [];
  }
  return [
    `  node_modules/.bin not consulted: ${skipped.join(', ')}. What is installed there is ` +
      'chosen by the head own manifest and lockfile, so no ref approves it; each of those gates ' +
      'was resolved from PATH or from an absolute command: instead, or reported as could-not-run.',
  ];
}

/**
 * The pull-request-mode block of the full report.
 *
 * Four things in one place, because they answer one question between them:
 * where the rules came from, what this pull request proposes to change them
 * to, which gates were not covered by any of it, and where the programs that
 * did run came from.
 */
function trustBaseLines(result: RunResult): TrustBlock {
  const fixed = (line: string): TrustBlock => ({ lines: [line], countAt: null, proposedAt: 0, proposed: 0 });
  if (result.trustBase === null) {
    return { lines: [], countAt: null, proposedAt: 0, proposed: 0 };
  }
  if (result.trustBase.notGiven === true) {
    return fixed('  pull-request mode: no trust base was given, so no rules were read.');
  }
  // A refused ref gave no rules and no gate was asked what the pull request
  // proposes, so neither "rules from <ref>" nor a proposal count is true.
  if (result.trustBase.refusal !== null && result.trustBase.refusal !== undefined) {
    return fixed('  pull-request mode: the trust base was refused, so no rules were read.');
  }
  // A run of the policy the pull request adds took no rule from the ref: it
  // has none. The count that follows is of what the head wrote and this run
  // did NOT apply, plus what the gates said was proposed.
  const lines = ranProposedPolicy(result)
    ? [
        `  pull-request mode: no policy on ${result.trustBase.ref}; this run previews the policy this ` +
          `pull request adds. ${proposalCount(result)}.`,
        '  only enabled, stage and enforce were taken from that policy; any other key it sets is ' +
          'listed as proposed and was not applied.',
      ]
    : [`  pull-request mode: rules from ${result.trustBase.ref}. ${proposalCount(result)}.`];
  // The count line is the first line and the proposed lines are one run
  // directly under the lead: the two places the head block points at.
  const proposedAt = lines.length;
  for (const proposal of result.proposals) {
    lines.push(`  proposed  ${proposal.product.padEnd(13)} ${proposal.line}`);
  }
  for (const { gate, reason } of withheldTrustBase(result)) {
    lines.push(`  NOT in pull-request mode  ${gate.role}  ${gate.product}  ${reason}`);
  }
  lines.push(...baseMovedSentences(result).map((moved) => `  ${moved}`), ...nodeModulesSkippedLine(result));
  return { lines, countAt: 0, proposedAt, proposed: result.proposals.length };
}

/**
 * The pull-request-mode block and where two things sit in it: the count line
 * (null when no rules were read, so there is no count) and the run of
 * `proposed` lines. Indexes into `lines`.
 */
interface TrustBlock {
  lines: string[];
  countAt: number | null;
  proposedAt: number;
  proposed: number;
}

/**
 * THE POINTER LINE, in the head block directly under the named findings, on
 * a run that read its rules from a trust base (audit 2026-12-08, M1). The
 * next-step lines of a blocked run come under it. The step summary shows the
 * control-change count line, the `proposed` lines and the preview's count
 * line, and all three sit further down the report, among lines that carry
 * text a pull request chose. The Action used to find them by looking through
 * the whole report for a line of the right shape, so any text that reached
 * the report as a line of its own could stand in for them or end the search
 * early. Now conductor says where they are, in the head block, which is read
 * by position, and the Action reads those line numbers and no others.
 *
 * A CLOSED SHAPE: fixed words and line numbers, counted from 1 as `sed -n`
 * counts them, with no leading zero. The numbers are computed in renderText
 * from the finished list of lines, every one of which goes through oneLine,
 * so a number here is the line it says it is whatever text the report
 * carries.
 *
 * The verdict line is named for the preview: the preview block, when there
 * is one, comes directly after the verdict sentence, a blank line and then
 * its header (previewLines), so its header is two lines under the line named
 * here and its count line three. The gates step of this Action and of every
 * released one that reads the pointer finds the preview at exactly that
 * distance, so nothing may be printed between the two: the `what to do:`
 * lines of an exit 2 run come after the preview block (renderText).
 * Naming the verdict line instead of the
 * preview keeps this line, and every line above the preview, the same with a
 * preview and without one.
 */
export function controlChangesPointer(
  countLine: number,
  proposedFirst: number,
  proposed: number,
  verdictLine: number
): string {
  const lines =
    proposed === 0
      ? '0 proposed'
      : `${proposed} proposed, at report lines ${proposedFirst} to ${proposedFirst + proposed - 1}`;
  return `control-changes: count at report line ${countLine}; ${lines}; verdict at report line ${verdictLine}`;
}

/**
 * What an unenforced gate did, as clauses for a verdict line.
 *
 * Shared by the exit 0 and exit 1 branches: an unenforced gate is left out
 * of the count and out of the reason either way, but it still gets a
 * sentence. A gate that verified nothing is worth a line whatever the exit
 * code turned out to be.
 */
function unenforcedClauses(result: RunResult): string[] {
  const unenforced = result.gates.filter((gate) => !gate.enforce);
  // A gate that could not run is only that. Its findings list carries the
  // umbrella's own blocking gate-missing finding, so a naive test for "has a
  // blocking finding" reports the same gate as having blocked AND as having
  // failed to run, which are opposite claims.
  const blocked = unenforced.filter(
    (gate) =>
      gate.couldNotRun === null &&
      (gateExitBlocks(gate) || gate.findings.some((finding) => finding.blocking))
  );
  const broken = unenforced.filter((gate) => gate.couldNotRun !== null);

  const clauses: string[] = [];
  if (blocked.length > 0) {
    clauses.push(`${blocked.map((gate) => gate.role).join(', ')} blocked`);
  }
  if (broken.length > 0) {
    clauses.push(`${broken.map((gate) => gate.role).join(', ')} could not run`);
  }
  return clauses;
}

/**
 * The refusal, as the first line of the report and as the verdict.
 *
 * FIRST, and before any question about how many gates there are. The old
 * order asked that question first, and an inventory naming no gate -- every
 * gate `enabled: false` in the head's file, or a head file that will not
 * parse -- fell into the "no gate ran because none is enabled" branch, which
 * printed exit 0 and told the reader to switch a gate on while the process
 * exited 2 and nothing had been checked. The refusal is the whole story of
 * such a run and there is no arrangement of the other clauses that tells it.
 */
function refusalLines(result: RunResult): string[] {
  const refusal = result.trustBase?.refusal;
  if (refusal === undefined || refusal === null) {
    return [];
  }
  return [
    result.trustBase?.notGiven === true
      ? 'conductor: this is a pull-request job and no trust base was given, so no rules were read. Nothing was checked.'
      : `conductor: refused the trust base "${result.trustBase?.ref ?? ''}". Nothing was checked.`,
    `  ${refusal}`,
  ];
}

/**
 * The one-line summary a `--output` run prints to the job log after writing
 * its report to a file (see cli.ts). Refused first, exactly like every other
 * renderer in this file, and for the same reason: `refusedTrustBase` fills
 * `result.gates` and `result.findings` with a could-not-run outcome PER
 * ENABLED GATE, so counting them the ordinary way reports "N gate(s), N
 * finding(s)" on a run where nothing ran and nothing was found -- issue #46.
 * A reader with only this line, no --verbose and no pull-request comment
 * (a fork's read-only token, or pr-comment left off) deserves the same words
 * the comment's own compact body gives them, not a count that implies gates
 * ran.
 *
 * `refusal` (from refuseTrustBaseRef in trust-base.ts) already says "Nothing
 * was checked" itself as part of its own sentence, so this does not repeat
 * that lead-in: doing so used to print the phrase twice on one line. Nor
 * does it append its own closing sentence: cli.ts joins this return value
 * with "; " before the rest of the job-log line, and a trailing period here
 * left every refused run's log line reading "...; sarif report written",
 * with a period sitting directly before that semicolon. A trailing period
 * on `refusal` itself is trimmed for the same reason.
 *
 * A normal run is untouched: the exact same
 * "N gate(s), N finding(s)" text as before, so a working adopter's log does
 * not change.
 */
export function jobLogSummary(result: RunResult): string {
  const refusal = result.trustBase?.refusal;
  if (refusal !== undefined && refusal !== null) {
    return result.trustBase?.notGiven === true
      ? `pull-request job with no trust base, no rules read: ${refusal.replace(/\.+\s*$/, '')}`
      : `refused the trust base "${result.trustBase?.ref ?? ''}": ${refusal.replace(/\.+\s*$/, '')}`;
  }
  const counts = `${result.gates.length} gate(s), ${result.findings.length} finding(s)`;
  // A proposal's counts must not read as an enforced run's.
  return isProposal(result) ? `proposal, no policy on "${result.trustBase?.ref ?? ''}": ${counts}` : counts;
}

/**
 * The proposal lines for a job log: the count sentence, then one line per
 * proposed control change. Empty outside pull-request mode, and empty when
 * the trust base was refused or never given, because no rules were read and
 * there is nothing proposed to count. Each line goes through
 * cleanOutputLine, since a proposal carries text a gate printed.
 */
export function proposalLogLines(result: RunResult): string[] {
  const trust = result.trustBase;
  if (trust === null || trust.notGiven === true || (trust.refusal !== null && trust.refusal !== undefined)) {
    return [];
  }
  return [
    cleanOutputLine(`conductor: ${proposalCount(result)}.`),
    ...result.proposals.map((proposal) =>
      cleanOutputLine(`conductor: proposed ${proposal.product} ${proposal.line}`)
    ),
  ];
}

/**
 * A gate's outcome in the job log's words: `ok`, `findings (N, M blocking)`
 * with dep-guard's deadline clause when it said so, `could-not-run (reason)`
 * or `missing (reason)`. Shared by the per-gate lines and the preview's.
 */
export function gateOutcomeWords(gate: GateOutcome): string {
  if (gate.couldNotRun !== null) {
    const reason = gate.couldNotRun.reason;
    return reason === 'binary-missing' || reason === 'configured-command-missing'
      ? `missing (${reason})`
      : `could-not-run (${reason})`;
  }
  const total = gate.findings.length;
  const blocking = gate.findings.filter((finding) => finding.blocking).length;
  let outcome = total === 0 && (gate.exitCode ?? 0) === 0 ? intentCleanWords(gate) : `findings (${total}, ${blocking} blocking)`;
  // Only when the gate said so; the outcome word above is unchanged.
  const coverage = deadlineCoverage(gate);
  if (coverage !== null) {
    outcome += `, ${coverage}`;
  }
  return outcome;
}

/**
 * The header the preview block starts with, in the report and the comment.
 * scripts/lib/pr-comment.mjs spells it too, to cut the preview first from a
 * comment over the limit, and action.yml checks that the line two under
 * the verdict line the head block names is this one (controlChangesPointer).
 */
export const PREVIEW_HEADER = 'Preview under the proposed rules (does not affect the verdict)';

/**
 * One preview gate's section, with a line of fixed text under its header when
 * the preview withheld --trust-base from it (PREVIEW_WITHHELD: dep-guard and
 * vault-guard). Added here and not in gateSection, which the primary report
 * uses too, so no line outside the preview block can change. The text says
 * which control files apply and not what the gate read, so it is as true of
 * a withheld gate that failed before it started as of one that ran.
 */
function previewGateSection(gate: GateOutcome, verbose: boolean): string[] {
  // 'gate': the SARIF log carries no finding or note of a preview gate.
  const section = gateSection(gate, verbose, 'gate');
  if (gate.trustBase?.withheld !== PREVIEW_WITHHELD) {
    return section;
  }
  // gateSection starts with a blank line and the header.
  return [
    ...section.slice(0, 2),
    '  trust base: withheld in the preview, so the control files of the head apply',
    ...section.slice(2),
  ];
}

/**
 * The preview under the proposed rules, as report lines: empty without a
 * preview, otherwise a blank line, the header, the fixed-shape count line,
 * one gate section per preview gate, then the deferred, over-budget, threw
 * and advisory lines. Printed only AFTER the verdict line, and read by
 * nothing that decides one. Every line goes through cleanOutputLine: a
 * preview runs under head-proposed keys, so its gate text is not trusted to
 * be free of a workflow command.
 */
export function previewLines(result: RunResult, verbose: boolean): string[] {
  const preview = result.preview;
  if (preview === undefined) {
    return [];
  }
  const body = guardPreview(
    (): string[] => {
      const couldNotRun = preview.gates.filter((gate) => gate.couldNotRun !== null).length;
      const lines = [
        `preview: ${preview.gates.length} gate(s), ${preview.findings.length} finding(s), ${couldNotRun} could-not-run`,
        ...preview.gates.flatMap((gate) => previewGateSection(gate, verbose)),
        ...preview.skipped.map((skip) => `preview: ${skip.role} (${skip.product}) would not run: ${skip.reason}`),
      ];
      if (preview.deferred.includes('intent')) {
        lines.push('preview: intent (intent-guard) deferred, the preview does not prepare the intent gate');
      }
      if (preview.overBudget.length > 0) {
        lines.push(
          `preview skipped: over budget (${preview.overBudget
            .map((role) => `${role} (${PRODUCT_FOR_ROLE[role]})`)
            .join(', ')})`
        );
      }
      if (preview.threw !== null) {
        lines.push(`preview: could not be completed (${preview.threw})`);
      }
      if (couldNotRun > 0) {
        lines.push('  a could-not-run in the preview is advisory: it does not change the exit code.');
      }
      return lines;
    },
    (message) => [`preview: could not be completed (${message})`]
  );
  // cleanPreviewLine, not cleanOutputLine: a head .vault-guard.json can name
  // a pattern id with a right-to-left override in it (audit 2026-10-27, N3).
  return ['', PREVIEW_HEADER, ...body].map(cleanPreviewLine);
}

/**
 * The preview's job log lines: one per preview gate in the per-gate lines'
 * outcome words, one per over-budget role, and one for a deferred intent
 * gate. Empty without a preview. Each line goes through cleanOutputLine.
 */
export function previewLogLines(result: RunResult): string[] {
  const preview = result.preview;
  if (preview === undefined) {
    return [];
  }
  const lines = guardPreview(
    (): string[] => [
      ...preview.gates.map((gate) => `conductor: preview ${gate.role} (${gate.product}) ${gateOutcomeWords(gate)}`),
      ...preview.overBudget.map((role) => `conductor: preview ${role} (${PRODUCT_FOR_ROLE[role]}) over budget`),
      ...(preview.deferred.includes('intent') ? ['conductor: preview intent (intent-guard) deferred'] : []),
    ],
    (message) => [`conductor: preview could not be completed (${message})`]
  );
  return lines.map(cleanPreviewLine);
}

/**
 * One plain line per gate, for the job log: which gate, which version, what
 * happened, and the exit code. Written to stderr by cli.ts on EVERY run, so
 * an adopter reading the log learns which gate did what without opening a
 * report (the SARIF log, the text report file or the pull request comment).
 *
 * Outcomes, in the words the lines use: `ok`, `findings (N, M blocking)`,
 * `could-not-run (reason)` with the gate's own stated reason when it gave
 * one, or conductor's own reason when the refusal was conductor's (both
 * cleaned, one line, capped and quoted), `missing (reason)` for a gate that
 * was not found, and `skipped (why)`
 * for a gate that was enabled and never spawned (deferred by stage, left out
 * by --gate, no contract, tree unchanged). A gate with no process behind it
 * says `no exit code`, never a made-up one.
 *
 * Describes, decides nothing: every word is read off the outcomes the exit
 * code was already composed from. Same plain ASCII as the rest of this file.
 */
export function gateLogLines(result: RunResult, options: { terminal?: boolean } = {}): string[] {
  // On a terminal a refused run's per-gate lines are the refusal sentence once
  // per gate, under a report that already led with it. One line instead; a
  // job log (never a terminal) keeps one line per gate.
  const refusal = result.trustBase?.refusal;
  if (options.terminal === true && refusal !== undefined && refusal !== null && result.gates.length > 0) {
    return [
      `conductor: the trust base was refused, so no gate ran: ` +
        `${result.gates.map((gate) => `${gate.role} (${gate.product})`).join(', ')}; could-not-run, no exit code`,
    ];
  }
  const lines: string[] = [];
  for (const gate of result.gates) {
    const version = gate.productVersion === null ? 'version unknown' : gate.productVersion;
    const exit = gate.exitCode === null ? 'no exit code' : `exit ${gate.exitCode}`;
    const outcome = gateOutcomeWords(gate);
    // conductor's own refusals (a git below the floor, a path list it cannot
    // pass, a PATH or git-directory failure, a gate below its minimum) carry
    // their reason the same way, since no gate said anything for them.
    const conductorSaid =
      gate.couldNotRun !== null &&
      gate.couldNotRun.gateSaid === undefined &&
      CONDUCTOR_OWN_REASONS.has(gate.couldNotRun.reason)
        ? conductorStatedReason(gate.couldNotRun.detail)
        : null;
    lines.push(
      `conductor: gate ${gate.role} (${gate.product} ${version}): ${outcome}, ${exit}` +
        (gate.enforce ? '' : ', not enforced') +
        (gate.couldNotRun?.gateSaid === undefined ? '' : `, gate said: "${gate.couldNotRun.gateSaid}"`) +
        (conductorSaid === null ? '' : `, conductor said: "${conductorSaid}"`) +
        notCoveredSuffix(gate)
    );
  }
  const notRun = (role: string, product: string, why: string): string =>
    `conductor: gate ${role} (${product}): skipped (${why}), no exit code`;
  for (const gate of result.deferred) {
    lines.push(notRun(gate.role, gate.product, `deferred to stage ${gate.stage}`));
  }
  for (const gate of result.skipped) {
    lines.push(notRun(gate.role, gate.product, skipWording(gate.reason).line));
  }
  for (const gate of result.excluded) {
    lines.push(notRun(gate.role, gate.product, '--gate did not name it'));
  }
  for (const gate of result.treeUnchanged) {
    lines.push(notRun(gate.role, gate.product, 'head tree equals the base tree'));
  }
  // One job-log line each, whatever a gate's version string holds: the
  // quoted reasons are cleaned where they are made, the version is not.
  return lines.map(oneLine);
}

/**
 * A version as the summary lines print it: version characters only, since a
 * probed version can carry anything after x.y.z, or the words for none.
 */
function summaryVersion(raw: string | null): string {
  const version = raw === null ? '' : versionCharacters(raw);
  return version === '' ? 'version unknown' : version;
}

/**
 * What a gate's verdict did not cover (`GateOutcome.notCovered`, the
 * vulnerabilities gate only), or null for a gate that is fully covered and
 * for one that did not run, whose line already says it checked nothing.
 * Every place that says it reads it here, so the two cases stay the same
 * everywhere.
 */
function notCoveredOf(gate: GateOutcome): NonNullable<GateOutcome['notCovered']> | null {
  return gate.couldNotRun !== null || gate.notCovered === undefined || gate.notCovered.length === 0
    ? null
    : gate.notCovered;
}

/**
 * The clause the gate's JOB LOG line ends with when its verdict did not
 * cover part of the repository's dependencies: "; not covered: Python (no
 * lockfile), Gradle (no lockfile)". Empty otherwise (`notCoveredOf`). Only
 * the job log line: the per-gate line of the head block (`gateSummaryLine`)
 * is a shape an Action of 1.2.3 or earlier matches whole, so it is never
 * changed by this; the report says it on its own line instead
 * (`notCoveredLines`).
 */
function notCoveredSuffix(gate: GateOutcome): string {
  const list = notCoveredOf(gate);
  return list === null ? '' : `; not covered: ${notCoveredClause(list)}`;
}

/**
 * THE NOT-COVERED LINE of the text report, one per gate whose verdict did
 * not cover part of the repository's dependencies, and so in practice at
 * most one: the vulnerabilities gate is the only one that carries the list.
 * "not-covered: vulnerabilities (osv-scanner): Python (no lockfile), Gradle
 * (no lockfile)". A closed shape: a role, a product, and items from two
 * closed sets (src/unread-manifests.ts).
 *
 * Printed DIRECTLY UNDER THE REPORT'S COUNT LINE ("conductor run: N
 * gate(s), M finding(s)"), and nowhere in the head block above it. Every
 * reader of the head block an Action has shipped stops at the first line it
 * does not know, and at the count line at the latest, so a line above the
 * count line cost an Action of 1.2.3 or earlier the gate rows, findings and
 * next-step lines under it; one under the count line is never read by them.
 * The readers of this release (action.yml's gates step and
 * scripts/lib/pr-comment.mjs) read that one position, and only when the
 * line above it is the count line their own head-block scan stopped at.
 */
export function notCoveredLines(result: RunResult): string[] {
  return result.gates.flatMap((gate) => {
    const list = notCoveredOf(gate);
    return list === null ? [] : [`not-covered: ${gate.role} (${gate.product}): ${notCoveredClause(list)}`];
  });
}

/**
 * ONE LINE FOR ONE GATE, from its outcome alone (issue 105): ran, with the
 * gate version, the exit code and the blocking count, or did not run, with
 * the reason. The line the step summary and the pull request comment lead
 * with, so a gate that did not run can never read as one that passed.
 *
 * A CLOSED SHAPE. Every word is conductor's own (a role, a product, a
 * could-not-run reason) and every other field is a number or a version cut
 * to version characters, so nothing a pull request or a gate printed reaches
 * the line. action.yml and scripts/lib/pr-comment.mjs copy a line only when
 * it matches that shape whole.
 *
 * The blocking count is the findings the report marks blocking, not the
 * token's count: a gate that exited non-zero with none marked says "exit 1,
 * 0 blocking", which is what happened. A gate whose resolved version is not
 * the one the run expected is could-not-run (version-skew) since 0.13.0, so
 * that line is the one that prints both versions.
 *
 * PARTIAL COVERAGE is NOT on this line: an Action of 1.2.3 or earlier
 * matches it whole and stops reading at a line it does not match. The
 * report says it on its own line under the count line (`notCoveredLines`)
 * and under the gate's own section header.
 *
 * Describes, decides nothing: the exit code was composed before this is read.
 */
export function gateSummaryLine(gate: GateOutcome): string {
  const head = `gate ${gate.role} (${gate.product} ${summaryVersion(gate.productVersion)}): `;
  const enforcement = gate.enforce ? '' : ', not enforced';
  if (gate.couldNotRun !== null) {
    const refused =
      gate.couldNotRun.reason === 'preparation-failed' && gate.couldNotRun.detail.startsWith(TRUST_BASE_REFUSED_DETAIL);
    if (refused) {
      // Never spawned, so nobody asked it for a version: no version at all,
      // as for a deferred or disabled gate. "version unknown" is kept for a
      // gate that was asked and did not say.
      return `gate ${gate.role} (${gate.product}): did not run (trust base refused)${enforcement}`;
    }
    const pinned =
      gate.versionSkew === undefined ? '' : `, the action pinned ${summaryVersion(gate.versionSkew.expected)}`;
    return `${head}did not run (${gate.couldNotRun.reason})${pinned}${enforcement}`;
  }
  // AT MOST THREE DIGITS, which the closed shape in action.yml and
  // scripts/lib/pr-comment.mjs relies on. A gate reaches this branch only
  // when its exit code is one its product lists as clean or blocked
  // (src/products.ts: 0, 1 and 3 today); any other status, a Windows
  // 32-bit one or a signal's null included, is could-not-run in runGate
  // and takes the branch above, which prints no exit code.
  const exit = gate.exitCode === null ? 'no exit code' : `exit ${gate.exitCode}`;
  const blocking = gate.findings.filter((finding) => finding.blocking).length;
  const nothing = gateCheckedNothing(gate) ? ', checked nothing' : '';
  return `${head}ran, ${exit}, ${blocking} blocking${nothing}${enforcement}`;
}

/**
 * The per-gate lines of a run: one per gate that has an outcome, then one per
 * enabled gate that was never spawned (in the job log's own words for why),
 * then one per gate the policy file switches off. The same closed shape.
 */
export function gateSummaryLines(result: RunResult): string[] {
  const notRun = (gate: { role: string; product: string }, what: string): string =>
    `gate ${gate.role} (${gate.product}): ${what}`;
  return [
    ...result.gates.map(gateSummaryLine),
    ...result.deferred.map((gate) => notRun(gate, `skipped (deferred to stage ${gate.stage})`)),
    ...result.skipped.map((gate) => notRun(gate, `skipped (${skipWording(gate.reason).line})`)),
    ...result.excluded.map((gate) => notRun(gate, 'skipped (--gate did not name it)')),
    ...result.treeUnchanged.map((gate) => notRun(gate, 'skipped (head tree equals the base tree)')),
    ...(result.disabled ?? []).map((gate) => notRun(gate, 'disabled (enabled: false)')),
  ];
}

/**
 * The two fixed lines for a run whose trust base gave no rules. They name no
 * ref and carry none of the refusal's own text, which is printed once in the
 * report under them.
 */
export const TRUST_BASE_LINES = [
  'trust-base: refused, no rules were read and no gate ran',
  'trust-base: not given on a pull-request job, no rules were read and no gate ran',
] as const;

/**
 * The fixed line of a PROPOSAL (issue 101): a run of the policy a pull
 * request adds to a base that has none, which exits 0 and enforced nothing.
 * One number and no other text that varies: no ref, no branch, no file. The
 * number is the verdict token's, `wouldBlock`.
 */
export function proposalLine(wouldBlockCount: number): string {
  return (
    `proposal: no ${POLICY_FILE_NAME} on the base branch, so nothing here was enforced; ` +
    `${wouldBlockCount} would block once this policy is on the base branch`
  );
}

/**
 * The fixed line of a refused pull-request run where neither the base nor
 * the pull request has a policy file, and of a run with no trust base that
 * found no policy file at all (the CLI appends it to the Actions step
 * summary there). The workflow is present and checks nothing: said in so
 * many words, since a red step alone was read as a broken tool.
 */
export const NO_POLICY_LINE =
  `no-policy: this workflow checks nothing until ${POLICY_FILE_NAME} is on the base branch; ` +
  'run conductor init and merge it';

/**
 * The fixed line of a pull request that deletes the policy file from a base
 * that has one. That run is the ordinary one under the base's rules, so
 * without this line the deletion is one "proposed" line among gate output.
 * What it says about afterwards is what the code does: with no policy on the
 * base every pull-request run is refused, and a pull request that adds one
 * back is refused too (src/adoption-proposal.ts#refuseAdoptionProposal, the
 * first-parent history rule).
 */
export const POLICY_REMOVED_LINE =
  `policy-removed: this pull request deletes ${POLICY_FILE_NAME}; once merged, nothing is enforced on ` +
  'the base branch and every pull-request run is refused until a policy is back on it';

/** The heading of the named findings on a proposal, in place of "findings". */
export const PROPOSAL_FINDINGS_HEADING = 'would block once the policy is on the base';

/** The headings `findingSummaryLines` is ever given: a closed set the two readers spell too. */
export const FINDINGS_HEADINGS = ['findings', PROPOSAL_FINDINGS_HEADING] as const;

/**
 * The lines about the run for gates that ran clean and scanned nothing
 * (`GateOutcome.nothingScanned`): one fixed sentence per reason, with the
 * number of gates it is true of. They say WHY the gate lines above them end
 * in "checked nothing", and they name no file, ref or branch, so the Action
 * and the comment poster copy them. Empty on every other run.
 *
 * NOT IN THE RUN-LEVEL SLOT: renderText prints them LAST in the head block,
 * after the named findings, after the pointer line when there is one, and
 * after the next-step lines of a blocked run (`nextStepLines`), so they are
 * always directly above the report's count line.
 * The head-block readers of the Action at 1.1.0 and earlier (the gates step
 * and scripts/lib/pr-comment.mjs) stop at the first line they do not know,
 * and a workflow can pin such an Action while installing this conductor.
 * Above the gate lines that cost them the gate rows and the findings; above
 * the pointer line it cost them the control changes. Last, it costs them
 * nothing: they stop where they would have stopped anyway, at the line
 * after the head block.
 */
export function nothingScannedLines(result: RunResult): string[] {
  const count = (reason: NonNullable<GateOutcome['nothingScanned']>): number =>
    result.gates.filter((gate) => gate.couldNotRun === null && gate.nothingScanned === reason).length;
  const staged = count('staged-set-empty');
  const zero = count('zero-files-reported');
  return [
    ...(staged === 0
      ? []
      : [`nothing-scanned: nothing is staged, so ${staged} gate(s) run on the staged set had nothing to scan`]),
    ...(zero === 0 ? [] : [`nothing-scanned: ${zero} gate(s) reported 0 files scanned`]),
  ];
}

/**
 * THE RUN-LEVEL SLOT: the fixed lines about the run as a whole, printed
 * directly under the verdict token and above the per-gate lines. Each is a
 * closed shape (a fixed sentence, or one with numbers in it), so the Action
 * and the comment poster can copy them without reading anything a pull
 * request wrote. A later line about the run is added here and to the two
 * closed sets that read it, and nowhere else.
 *
 * The present-on-base line stays first and the intent-spec line second, the
 * two positions an Action older than this slot reads, on every run such an
 * Action can be handed. The proposal line and the no-policy line go above
 * them, because each is the first thing to know about its run: an older
 * Action never passes --adoption-proposal, so it never sees a proposal, and
 * a refused run has neither of the two older lines. The policy-removed line
 * is on an ordinary run, so it goes below them. The nothing-scanned lines
 * are not here: they close the head block (`nothingScannedLines`).
 */
export function runLevelLines(result: RunResult): string[] {
  const reported = presentOnBaseReported(result);
  const specLine = intentSpecLine(result);
  const refusal = result.trustBase?.refusal;
  const refused = refusal !== undefined && refusal !== null;
  // What this pull request introduced (issue 102, first cut), from the one
  // split conductor already computes: the vulnerabilities gate's comparison
  // with the base, which runs only when its head scan found something. The
  // line says which gate, because only the vulnerabilities gate reports a split
  // between introduced and present on base, and a bare count would claim the
  // other gates' findings were all split too. Absent when no comparison ran.
  // No second base scan is made for it.
  const compared = result.gates.flatMap((gate) => (gate.baseComparison === undefined ? [] : [gate.baseComparison]));
  const sum = (pick: (comparison: (typeof compared)[number]) => number): number =>
    compared.reduce((total, comparison) => total + pick(comparison), 0);
  return [
    ...(isProposal(result) ? [proposalLine(wouldBlock(result))] : []),
    ...(refused && result.trustBase?.noPolicy === true ? [NO_POLICY_LINE] : []),
    ...(reported === 0 ? [] : [`present-on-base: ${reported} reported, not blocking`]),
    ...(specLine === null ? [] : [specLine]),
    ...(refused ? [TRUST_BASE_LINES[result.trustBase?.notGiven === true ? 1 : 0]] : []),
    ...(!refused && result.trustBase?.policyRemoved === true ? [POLICY_REMOVED_LINE] : []),
    ...(compared.length === 0
      ? []
      : [
          `new in this pull request: ${sum((c) => c.introduced)} (vulnerabilities gate; ` +
            `${sum((c) => c.presentOnBase)} already on the base)`,
        ]),
  ];
}

/** How many findings the head block and the job log name before "and M more". */
export const FINDINGS_NAMED = 10;

/** The largest K of "the first K": three digits, the shape the Action and the comment poster read. */
const FIRST_K_MAX = 999;

/** The longest a named-finding line can be: its fixed words plus the four field caps below. */
export const FINDING_LINE_MAX = 520;

/** Where a named finding is: the package and its version, the file and line, or the paths. */
function namedSubject(entry: Finding[]): string {
  const first = entry[0] as Finding;
  const subject = first.subject;
  if (first.product === 'osv-scanner' && subject.kind === 'package') {
    return osvSubject(entry, null);
  }
  switch (subject.kind) {
    case 'package': {
      const version = typeof first.details.version === 'string' ? `@${first.details.version}` : '';
      return `${subject.name}${version} (${subject.manifest})`;
    }
    case 'location':
      return `${subject.file}:${subject.line}`;
    case 'paths': {
      const more = subject.paths.length - 3;
      return `${subject.paths.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    }
    default:
      return subjectLabel(first, null);
  }
}

/**
 * THE BLOCKING FINDINGS, NAMED (issue 144): a count line over every finding,
 * then the first `limit` BLOCKING entries as gate, rule, where and the
 * reason, then "and M more blocking". A finding that does not block is
 * counted and not named: it is in the gate's section. When none blocks the
 * count line stands alone, with no colon and no list. "Blocking" is the
 * gate's own mark on the finding, whatever --advisory or enforce: false
 * then does with the exit code. For the head block of the text report, which the Action copies to
 * the step summary and the comment poster lifts above the collapsed report,
 * and for the job log. Empty when no gate that ran reported one.
 *
 * EVERY FIELD IS TEXT A PULL REQUEST CAN CHOOSE (a path, a package name, a
 * rule a user pattern named, a message), so each goes through summaryField
 * (src/escape.ts) and nothing else writes one: a line is one printable ASCII
 * line with no backtick, tag or workflow command, at most FINDING_LINE_MAX
 * long, and always starts with the fixed word "finding: ", so it can never
 * be read as a per-gate line or a verdict.
 *
 * Only gates that RAN are named. A gate that could not run carries the
 * umbrella's own finding about the gate, and its per-gate line already says
 * it did not run. An osv-scanner advisory is one entry however many lockfiles
 * carry it, as in the gate's section. The heading is a parameter because a
 * later run mode lists the same findings under different words.
 */
export function findingSummaryLines(
  result: RunResult,
  options: { heading?: string; limit?: number } = {}
): string[] {
  const heading = options.heading ?? 'findings';
  const limit = options.limit ?? FINDINGS_NAMED;
  const entries = result.gates
    .filter((gate) => gate.couldNotRun === null)
    .flatMap(findingEntries)
    .sort((a, b) => compareFindings(a[0] as Finding, b[0] as Finding));
  if (entries.length === 0) {
    return [];
  }
  // T, B, K AND M ALL COUNT FINDINGS, as every other count on the report
  // does, so "the first K" and "and M more blocking" always add up to B. A
  // line below is an entry: one osv advisory on one package is one line
  // however many lockfiles carry it, and that line says "N lockfiles", so K
  // is the blocking findings the lines shown stand for, not how many lines
  // there are. Before this K and M counted lines and B counted findings, and
  // a report said "536 blocking, the first 10" and "520 more" with nothing
  // to say where the other six were (first-hour dry run, 2026-12-25).
  const total = entries.reduce((sum, entry) => sum + entry.length, 0);
  const blocking = entries.flat().filter((finding) => finding.blocking).length;
  const named = entries.filter((entry) => entry.some((finding) => finding.blocking));
  if (named.length === 0) {
    return [`${heading}: ${total} (0 blocking)`];
  }
  const standFor = (list: Finding[][]): number => list.flat().filter((finding) => finding.blocking).length;
  let shown = named.slice(0, limit);
  // K has at most three digits in the shape every released Action reads: a
  // longer one costs its step summary the finding lines. Lines that would
  // stand for more name fewer entries. One entry is always named, and when
  // that one alone stands for more (an advisory in 1,000 or more lockfiles)
  // K is FIRST_K_MAX and M is the rest of B, so the two still add up; the
  // line itself says how many lockfiles.
  while (shown.length < named.length && shown.length > 1 && standFor(shown) > FIRST_K_MAX) {
    shown = shown.slice(0, -1);
  }
  const firstK = shown.length === named.length ? blocking : Math.min(standFor(shown), FIRST_K_MAX);
  const more = blocking - firstK;
  const lines = [`${heading}: ${total} (${blocking} blocking)${more > 0 ? `, the first ${firstK}` : ''}:`];
  for (const entry of shown) {
    const first = entry[0] as Finding;
    const subject = summaryField(namedSubject(entry), 160);
    lines.push(
      `finding: BLOCKING ${summaryField(first.product, 40)} ` +
        `${summaryField(first.ruleId, 80)}${subject === '' ? '' : ` ${subject}`}: ${summaryField(first.message, 200)}`
    );
  }
  if (more > 0) {
    lines.push(`and ${more} more blocking`);
  }
  return lines;
}

/**
 * The same lines for the job log, so a run whose report went to a file still
 * says what was found where its log is read (issue 144: a blocked run's log
 * said only "findings (36, 36 blocking)").
 */
export function findingLogLines(result: RunResult): string[] {
  return findingSummaryLines(result, findingsHeading(result)).map((line) => `conductor: ${line}`);
}

/**
 * The heading option for this run's named findings: on a proposal they are
 * what would block, never what did.
 */
function findingsHeading(result: RunResult): { heading?: string } {
  return isProposal(result) ? { heading: PROPOSAL_FINDINGS_HEADING } : {};
}

type VersionSkew = NonNullable<GateOutcome['versionSkew']>;

/** Where a skewed binary came from, in words. Never a machine path. */
export function skewPlace(skew: VersionSkew): string {
  return resolutionPlace(skew.source);
}

/** The reported version as it may be printed: version characters only (`versionCharacters`). */
export function skewFound(skew: VersionSkew): string {
  return versionCharacters(skew.found);
}

/** The remedy, which depends on where the binary came from. One source: `versionSkewRemedy`. */
function skewFix(product: string, skew: VersionSkew): string {
  return versionSkewRemedy(product, skew.source, skew.expected);
}

/**
 * The sentence every GitHub surface shares (0.13.0): what was found, what was
 * expected, and that the gate was therefore not run. No machine path.
 */
function skewSentence(product: string, skew: VersionSkew): string {
  return (
    `${product} resolved from ${skewPlace(skew)} reports version ${skewFound(skew)}, but this run expects ` +
    `${skew.expected} (the version the action pinned), so conductor did not run it: the gate is ` +
    'could-not-run (version-skew).'
  );
}

/**
 * One error line per gate whose resolved binary reported a version other
 * than the one this run expected (the Action's pin), wherever it was found:
 * node_modules/.bin, PATH or a policy command. Since 0.13.0 every such gate
 * is could-not-run, so the line says so.
 *
 * For the job log: it names the file the binary was found at, which for PATH
 * is an absolute machine path, so this exact line is never part of a report.
 * The reports carry the same fact without that path (gateSection here, the
 * conductor/version-skew notification in SARIF). Resolution is unchanged.
 */
export function versionSkewWarnings(result: RunResult): string[] {
  return result.gates.flatMap((gate) =>
    gate.versionSkew === undefined
      ? []
      : [
          `conductor: error: ${skewSentence(gate.product, gate.versionSkew)} It was found at ` +
            `${gate.versionSkew.path}. ${skewFix(gate.product, gate.versionSkew)}`,
        ]
  );
}

/** A workflow-command message: `%`, CR and LF escaped, as the runner requires. */
function workflowCommandData(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * The same lines as GitHub Actions `::error::` annotations (a could-not-run
 * since 0.13.0, a `::warning::` before), so a skew shows on the run's summary
 * page without anybody opening the log. No machine path: the location is
 * named in words.
 */
export function versionSkewAnnotations(result: RunResult): string[] {
  return result.gates.flatMap((gate) =>
    gate.versionSkew === undefined
      ? []
      : [
          '::error title=conductor version skew::' +
            workflowCommandData(
              `${skewSentence(gate.product, gate.versionSkew)} ${skewFix(gate.product, gate.versionSkew)}`
            ),
        ]
  );
}

/** The step-summary lines for the same errors, one paragraph each. */
export function versionSkewSummaryLines(result: RunResult): string[] {
  return result.gates.flatMap((gate) =>
    gate.versionSkew === undefined
      ? []
      : [`conductor error: ${skewSentence(gate.product, gate.versionSkew)} ${skewFix(gate.product, gate.versionSkew)}`]
  );
}

/** The gate-block line of the text report. Repository-relative paths only. */
/** A gate and its version as the path-fallback lines print them: "dep-guard 0.11.1", or "(version unknown)". */
function fallbackGateVersion(gate: GateOutcome): string {
  const version = gate.productVersion === null ? '' : versionCharacters(gate.productVersion);
  return `${gate.product} ${version === '' ? '(version unknown)' : version}`;
}

/**
 * THE PATH-FALLBACK NOTE in the gate's section, under its header (issue 185):
 * the family gate that ran came from PATH because the repository's own
 * node_modules/.bin, where conductor looks first, had no copy of it. Names
 * the gate, its version and where conductor looked, never the machine path
 * (that is the job log line's, `pathFallbackLogLines`). Below the count line,
 * where no Action's head-block reader looks, so every head-block and gate
 * line is what it was.
 */
function pathFallbackLine(gate: GateOutcome): string | null {
  const fallback = gate.pathFallback;
  if (fallback === undefined) {
    return null;
  }
  return (
    `  note conductor/path-fallback: ${fallbackGateVersion(gate)} ran from PATH: it is not in ` +
    `${fallback.lookedFirst}, where conductor looks first. To run the repository's own copy, add ` +
    `@vaultcompass/${gate.product} to its devDependencies.`
  );
}

/**
 * The job log's path-fallback lines, one per gate that carries the note, and
 * the one place its absolute path is printed: the job log is the machine's
 * own, where every other surface can be published (issue 185).
 */
export function pathFallbackLogLines(result: RunResult): string[] {
  return result.gates.flatMap((gate) =>
    gate.pathFallback === undefined
      ? []
      : [
          oneLine(
            `conductor: note: ${gate.role} (${fallbackGateVersion(gate)}) ran ${gate.pathFallback.path} from PATH: ` +
              `it is not in ${gate.pathFallback.lookedFirst}, where conductor looks first.`
          ),
        ]
  );
}

function versionSkewLine(gate: GateOutcome): string | null {
  const skew = gate.versionSkew;
  if (skew === undefined) {
    return null;
  }
  const from = skew.source === 'node_modules' ? skew.path : skewPlace(skew);
  return (
    `  ! conductor/version-skew: ${gate.product} ${skewFound(skew)}, from ${from}, was not run: this run expects ` +
    `${skew.expected} (the version the action pinned). Resolution is unchanged. ${skewFix(gate.product, skew)}`
  );
}

/**
 * How many blocking findings one gate that RAN is carrying, for the token.
 *
 * A gate that exited non-zero with nothing on screen marked blocking (the
 * mismatch shape the verdict sentence already has its own wording for) counts
 * as one, so a state that is not a pass never prints a count of zero. A gate
 * that could not run is not counted here at all: its findings list carries
 * the umbrella's own blocking gate-missing finding, and counting that as well
 * would report one broken gate as two things.
 */
function blockingCount(gate: RunResult['gates'][number]): number {
  if (gate.couldNotRun !== null) {
    return 0;
  }
  const blocking = gate.findings.filter((finding) => finding.blocking).length;
  return blocking === 0 && gateExitBlocks(gate) ? 1 : blocking;
}

/**
 * N of `proposal (N)`: what would block once the proposed policy is on the
 * base branch. Counted exactly as `blocked (N)` is, over the gates the
 * proposed policy enforces, so a gate that could not run is never in it.
 */
function wouldBlock(result: RunResult): number {
  return result.gates.filter((gate) => gate.enforce).reduce((total, gate) => total + blockingCount(gate), 0);
}

/**
 * The verdict token: a label for the umbrella's OWN exit decision, in a
 * closed set, so a person or a script reading a report or a job summary gets
 * the state without parsing the verdict sentence.
 *
 *   pass                     exit 0 and nothing was hidden by it
 *   nothing-checked          exit 0, but nothing was checked: no gate ran at
 *                            all (none enabled, or every one deferred,
 *                            tree-unchanged or skipped), or every gate that
 *                            ran checked nothing (nothing to scan, no contract,
 *                            or an empty change set; audit finding F4)
 *   advisory-blocked (N)     exit 1 that --advisory turned into exit 0
 *   unenforced-findings (N)  exit 0, but enforce: false gates blocked or
 *                            could not run
 *   blocked (N)              exit 1
 *   could-not-run            exit 2, a refused trust base included
 *
 * PRECEDENCE, when several apply: could-not-run, then blocked or
 * advisory-blocked, then unenforced-findings, then pass. So an advisory run
 * whose only blocking findings sit on an unenforced gate is
 * unenforced-findings and never advisory-blocked: --advisory did nothing
 * there, and saying it did would be a false statement of what was hidden.
 *
 * This decides nothing. Every branch reads the exit code composeExitCode
 * already produced (result.exitCode) and the enforce flags already on the
 * gates; the only counting is over what those gates said. It never
 * overrules a gate. It is also the same `advisory` boolean cli.ts hands to
 * applyAdvisory, so the label and the process exit code cannot disagree.
 *
 * A SKIPPED gate (no contract, or a waived spec) is in result.skipped rather
 * than result.gates, is neither a blocking finding nor a could-not-run, and
 * so does not by itself move the token off pass when another gate ran. When
 * NO gate ran, the token is nothing-checked, matching the verdict sentence.
 *
 * Any exit code outside 0, 1 and 2 is could-not-run: an unknown state is
 * not a pass.
 */
export function verdictToken(result: RunResult, advisory: boolean): string {
  const refusal = result.trustBase?.refusal;
  const refused = refusal !== undefined && refusal !== null;
  if (refused || (result.exitCode !== 0 && result.exitCode !== EXIT_BLOCKED)) {
    return 'could-not-run';
  }

  // A PROPOSAL (issue 101), after the refusal and before every other token:
  // exit 0 on a run that enforced nothing must never read as pass,
  // nothing-checked or any token an enforced run can have. `isProposal` is
  // true only at exit 0, so a run of a proposed policy in which an enforced
  // gate could not run took the could-not-run branch above.
  if (isProposal(result)) {
    return result.gates.length === 0 || result.gates.every(gateCheckedNothing)
      ? 'proposal-nothing-checked'
      : `proposal (${wouldBlock(result)})`;
  }

  if (result.exitCode === EXIT_BLOCKED) {
    const count = result.gates
      .filter((gate) => gate.enforce)
      .reduce((total, gate) => total + blockingCount(gate), 0);
    return advisory ? `advisory-blocked (${count})` : `blocked (${count})`;
  }

  // Exit 0 with no gate having run at all (none enabled, every one deferred,
  // tree-unchanged or skipped): the exit code stays 0, since nothing failed,
  // but the label must not say pass. It is the same condition the verdict
  // sentence words as "nothing was checked".
  if (result.gates.length === 0) {
    return 'nothing-checked';
  }

  const unenforced = result.gates
    .filter((gate) => !gate.enforce)
    .reduce((total, gate) => total + (gate.couldNotRun !== null ? 1 : blockingCount(gate)), 0);
  if (unenforced > 0) {
    return `unenforced-findings (${unenforced})`;
  }
  // Exit 0 where every gate that RAN checked nothing (audit finding F4): the
  // vulnerabilities gate with no lockfile it reads, an intent gate with no
  // contract. Gates ran, so the rule above does not fire, but nothing was
  // examined, and a pass here is the same false statement as a pass with no
  // gate at all. Same token, same exit code (0), same predicate the verdict
  // sentence uses, so the two cannot disagree.
  return result.gates.every(gateCheckedNothing) ? 'nothing-checked' : 'pass';
}

/**
 * A gate that ran and examined nothing: osv-scanner with nothing to scan,
 * osv-scanner whose every handed lockfile parsed to no packages (exit 128,
 * marked `packages-read 0`; a sole lockfile rewritten to {} is exactly the
 * same news as no lockfile), or an intent gate with no contract to check
 * against or no changed path. The one predicate behind both the verdict token and the
 * verdict sentence's list of what was not checked.
 *
 * NOT the partial-empty case: `conductor/lockfiles-empty` is also raised
 * when osv-scanner read packages from other lockfiles (audit finding F2),
 * and that gate checked something. Only the `packages-read` marker, which
 * the exit-128 branch alone writes, tells the two apart.
 */
function readNoPackages(gate: RunResult['gates'][number]): boolean {
  return gate.run.details['packages-read'] === 0;
}

function gateCheckedNothing(gate: RunResult['gates'][number]): boolean {
  if (gate.couldNotRun !== null) {
    return false;
  }
  return (
    gate.diagnostics.some((d) => d.code === 'conductor/nothing-to-scan') ||
    // dep-guard or vault-guard, clean, on an empty staged set or 0 files.
    gate.nothingScanned !== undefined ||
    readNoPackages(gate) ||
    intentCheckedNothing(gate) || intentEmptyChangeSet(gate)
  );
}

/**
 * The intent run details that describe scoring: drift and budget. Left off
 * the facts line of an intent gate that checked nothing, which scored
 * nothing (issue 174).
 */
const INTENT_SCORING_KEYS = new Set(['driftOverall', 'driftAction', 'driftCategories', 'budgetAction']);

/**
 * What an intent gate that checked nothing and gave no skipReason of its own
 * is reported as saying. Shared with the SARIF notification.
 */
export const INTENT_NO_CONTRACT_FALLBACK = 'It found no contract to check against.';

/**
 * The gate's own skipReason (intent-guard 1.10.4, issue 103), or null. Put
 * in the run details by normalizeIntentGuard only when non-empty.
 */
export function intentSkipReason(gate: GateOutcome): string | null {
  const said = gate.run.details.skipReason;
  return typeof said === 'string' && said !== '' ? said : null;
}

/**
 * An intent gate that RAN and checked nothing: it said so with skipReason,
 * or (before 1.10.4) it reported no contract found. The one predicate the
 * text report, its one-line summary and the SARIF notification all read, so
 * a directly spawned run reports this state on the same surfaces as the
 * pull-request path's no-contract skip (issue 103). Never for a gate that
 * could not run or that blocked: a missing contract under require-frozen is
 * a block, not a skip.
 */
export function intentCheckedNothing(gate: GateOutcome): boolean {
  return (
    gate.role === 'intent' &&
    gate.couldNotRun === null &&
    !gate.findings.some((finding) => finding.blocking) &&
    (intentSkipReason(gate) !== null || gate.run.details.contractFound === false)
  );
}

/** How the verdict sentence names a gate that ran and checked nothing. */
function checkedNothingWording(gate: RunResult['gates'][number]): string {
  if (gate.role === 'intent') {
    return intentNothingWording(gate);
  }
  if (gate.nothingScanned !== undefined) {
    return gate.nothingScanned === 'staged-set-empty'
      ? `${gate.role} ran with --staged and nothing is staged`
      : `${gate.role} reported 0 files scanned`;
  }
  return readNoPackages(gate)
    ? `${gate.role} read no packages from its lockfiles`
    : `${gate.role} had nothing to scan`;
}

function verdict(result: RunResult, advisory: boolean): string {
  const refusal = result.trustBase?.refusal;
  if (refusal !== undefined && refusal !== null) {
    // Written rather than composed, exactly as the exit code is: no gate ran,
    // so there is nothing for the clauses below to count, and every one of
    // them would describe a different run from the one that happened. A
    // refusal is a could-not-run outcome (exit 2), which --advisory never
    // touches, so this branch reads advisory or not exactly the same.
    return result.trustBase?.notGiven === true
      ? 'verdict: exit 2, this is a pull-request job and no trust base was given, so no rules ' +
          'were read, no gate ran and nothing here is a result of any kind.'
      : `verdict: exit 2, the trust base "${result.trustBase?.ref ?? ''}" could not be used, ` +
          'so no gate ran and nothing here is a result of any kind.';
  }
  if (isProposal(result)) {
    return proposalVerdict(result);
  }
  return verdictForRun(result, advisory);
}

/**
 * The closing sentence of a proposal. Written rather than composed, as the
 * refusal's is: exit 0 here is not a count of anything, and no clause of
 * `verdictForRun` ("every enabled gate ran and none blocked") is true of a
 * run that enforced nothing. --advisory has nothing to say on it.
 */
function proposalVerdict(result: RunResult): string {
  const lead =
    `verdict: exit 0, proposal, not a verdict: there is no ${POLICY_FILE_NAME} on ` +
    `"${result.trustBase?.ref ?? ''}", so nothing here could be enforced.`;
  if (result.gates.length === 0) {
    return `${lead} The policy this pull request adds ran no gate, so nothing was checked.`;
  }
  if (result.gates.every(gateCheckedNothing)) {
    return (
      `${lead} Nothing was checked: ${result.gates.map(checkedNothingWording).join('; ')}.`
    );
  }
  // An unenforced gate that could not run changes no exit code, here as
  // anywhere, and is named so the count beside it is not read as complete.
  const broken = result.gates.filter((gate) => !gate.enforce && gate.couldNotRun !== null).map((gate) => gate.role);
  return (
    `${lead} ${wouldBlock(result)} would block once this policy is on the base branch.` +
    (broken.length === 0
      ? ''
      : ` ${broken.join(', ')} could not run, and the proposed policy has enforce: false there.`)
  );
}

function verdictForRun(result: RunResult, advisory: boolean): string {
  // Counted over ENFORCED gates only. The exit code came from those alone,
  // so a count taken over all of them describes a different run from the one
  // the number at the front of the line is about, and the umbrella's own
  // findings about an unenforced broken gate inflate it further.
  const enforcedGates = result.gates.filter((gate) => gate.enforce);
  const blocking = enforcedGates
    .flatMap((gate) => gate.findings)
    .filter((finding) => finding.blocking).length;

  if (
    result.gates.length === 0 &&
    (result.deferred.length > 0 || result.treeUnchanged.length > 0 || result.skipped.length > 0)
  ) {
    // Three distinct states can each leave result.gates empty, and a run can
    // land in more than one of them at once: a stage that deferred one gate
    // while another was tree-unchanged (issue #69) is a real shape, not a
    // hypothetical, so this names EVERY one that applies rather than the
    // first one found. Naming only "every enabled gate is deferred" when a
    // tree-unchanged gate was also in the mix would be false: not every gate
    // was deferred, some had nothing to judge for a different reason. All
    // three are also distinct from "none is enabled" below, and each needs
    // its own fix: set enabled: true is wrong for all three of them, since
    // every gate named here IS enabled.
    const clauses: string[] = [];
    if (result.deferred.length > 0) {
      // Never "every enabled gate is deferred" here: that claim is only true
      // when nothing else in this branch fired, and a mix with a
      // tree-unchanged or skipped gate makes it false.
      const names = result.deferred.map((gate) => `${gate.role} at stage ${gate.stage}`).join(', ');
      clauses.push(`deferred to a later stage (${names})`);
    }
    if (result.treeUnchanged.length > 0) {
      // The head tree is identical to the trust base's, so there is nothing
      // for these gates to judge (issue #69).
      const names = result.treeUnchanged.map((gate) => gate.role).join(', ');
      clauses.push(
        `the head tree is identical to the base tree, so there is no change for these gates to judge (${names})`
      );
    }
    if (result.skipped.length > 0) {
      // What to do about this is NOT the same for every reason, which is why
      // the clause comes from the skip reason rather than being written
      // here: for a missing spec the fix is to write one, and for a waiver
      // there is nothing to fix, because a person decided it.
      clauses.push(
        result.skipped.map((gate) => `${gate.role} ${skipWording(gate.reason).verdict}`).join(', ')
      );
    }
    return `verdict: exit 0, nothing was checked: ${clauses.join('; ')}.`;
  }
  if (result.gates.length === 0) {
    // Exit 0 with an empty report is indistinguishable from a clean run at a
    // glance, and a policy file with every gate switched off is exactly the
    // state somebody needs told about. Still 0: nothing was asked for and
    // nothing failed, so this is not the umbrella's decision to overturn.
    return (
      'verdict: exit 0, no gate ran because none is enabled. ' +
      'Nothing was checked. Set enabled: true on a gate in .guardrails.yaml.'
    );
  }
  const clauses = unenforcedClauses(result);
  const aside =
    clauses.length === 0
      ? ''
      : ` ${clauses.join(' and ')}, but those gates have enforce: false in .guardrails.yaml, ` +
        'so that is not why.';

  if (result.exitCode === EXIT_COULD_NOT_RUN) {
    // Only the ENFORCED gates. An unenforced gate that could not run is not
    // why this run failed, and naming it here sends somebody off to install
    // a gate that would not have changed the answer.
    const names = enforcedGates
      .filter((gate) => gate.couldNotRun !== null)
      .map((gate) => gate.role)
      .join(', ');
    return `verdict: exit 2, a gate could not run (${names}), so nothing here is a clean result.${aside}`;
  }
  if (result.exitCode === EXIT_BLOCKED) {
    // Exit 1 with nothing on screen marked blocking. The sibling of the exit 0
    // clause below, and it exists for the same reason: composeExitCode returns
    // 1 for a non-zero gate exit code OR a blocking finding, and both branches
    // of reconcileBlocking in normalize.ts drop every blocking flag to false
    // while the gate's own non-zero exit still stands. "0 blocking finding(s)"
    // on the one line somebody reads when they read nothing else contradicts
    // the exit code printed beside it, and sends a reader looking for a
    // finding that this report deliberately does not claim.
    //
    // ADVISORY ONLY EVER REWRITES THIS ONE BRANCH. The process's own exit
    // code is decided in cli.ts by mapping EXIT_BLOCKED to EXIT_OK when
    // --advisory was given; this function never changes result.exitCode
    // itself, so a could-not-run verdict a few lines up is untouched
    // whatever `advisory` says. The findings above this line still print
    // with their BLOCKING marker: advisory changes what the exit code
    // claims, never what a gate found.
    if (blocking === 0) {
      // The mismatch branch: composeExitCode also lands here when an
      // enforced gate exited non-zero but nothing reconciled as a blocking
      // finding (conductor/blocking-count-mismatch or
      // conductor/blocking-threshold-unknown; see normalize.ts). "Findings
      // were advisory and did not block" would claim a finding this branch
      // explicitly says there is none of, so it gets its own, narrower
      // wording that is true here and says nothing about findings at all.
      const names = enforcedGates
        .filter((gate) => gateExitBlocks(gate))
        .map((gate) => `${gate.role} (exit ${gate.exitCode ?? '?'})`)
        .join(', ');
      const base =
        `and no finding here is marked blocking. Enforced gate(s) that exited ` +
        `non-zero: ${names}. The umbrella could not reconcile a blocking count with what those ` +
        `gates reported, so the gate exit code decided the run.${aside}`;
      return advisory
        ? `verdict: exit 0, ${base} This run was advisory, so exit 1 became exit 0.`
        : `verdict: exit 1, ${base}`;
    }
    // Gates that blocked out of gates that could have, not a bare count of
    // the enforced ones, which read as if every one of them had blocked.
    const blockedGates = enforcedGates.filter((gate) => blockingCount(gate) > 0).length;
    const base =
      `${blocking} blocking finding(s) in ${blockedGates} of ${enforcedGates.length} ` +
      `enforced gate(s).${aside}`;
    return advisory
      ? `verdict: exit 0, ${base} Findings were advisory and did not block, so this run exits 0 rather than 1.`
      : `verdict: exit 1, ${base}`;
  }

  // Known advisories already on the base branch, reported and not blocking
  // (the vulnerabilities gate under present-on-base: report). Said on the
  // exit-0 verdict, so a pass that carries them never reads as spotless.
  const reported = presentOnBaseReported(result);
  const presentClause =
    reported === 0
      ? ''
      : `; ${reported} known ${reported === 1 ? 'vulnerability' : 'vulnerabilities'} already on the ` +
        `base ${reported === 1 ? 'was' : 'were'} reported, not blocking (vulnerabilities: present-on-base: report)`;

  // Exit 0 with red on the screen above it. The verdict is the one line
  // somebody reads when they read nothing else, so it is the line that has
  // to carry the reason rather than leaving it to the sections.
  if (clauses.length > 0) {
    return (
      `verdict: exit 0, but ${clauses.join(' and ')}${presentClause}. ` +
      'Those gates have enforce: false in .guardrails.yaml, so nothing here failed the run.'
    );
  }

  // "Every enabled gate ran" is only true when each one actually checked
  // something. A gate that was held back, left out, skipped, or found nothing
  // to scan did not, and the sentence a reader reads alone must say so.
  const unchecked: string[] = [
    ...result.deferred.map((gate) => `${gate.role} deferred to stage ${gate.stage}`),
    ...result.excluded.map((gate) => `${gate.role} left out by --gate`),
    ...result.treeUnchanged.map((gate) => `${gate.role} skipped, head tree equals the base tree`),
    ...result.skipped.map((gate) => `${gate.role} ${skipWording(gate.reason).verdict}`),
    // A gate with nothing to scan, or the intent gate with require-frozen:
    // false running with no contract: it ran and checked nothing.
    ...result.gates.filter(gateCheckedNothing).map(checkedNothingWording),
  ];
  // Every gate that ran checked nothing: the token is nothing-checked (audit
  // finding F4), and the sentence says what the token says.
  if (result.gates.every(gateCheckedNothing)) {
    return `verdict: exit 0, nothing was checked: ${unchecked.join('; ')}.`;
  }
  if (unchecked.length > 0) {
    return (
      'verdict: exit 0, no gate blocked, but not every enabled gate checked something: ' +
      `${unchecked.join('; ')}${presentClause}.`
    );
  }

  return `verdict: exit 0, every enabled gate ran and none blocked${presentClause}.`;
}

export interface TextOptions {
  /**
   * Print the full report even when the run is fully clean.
   *
   * A flag on the command line rather than a key in the policy file. The
   * schema describes what a repository gates on, and how loud one developer
   * wants their own terminal to be is not that.
   */
  verbose?: boolean;

  /**
   * The umbrella's own package version, printed as the first line of the
   * full report. This text report is also the pull-request comment body,
   * and without this line nothing on it says which conductor produced it.
   *
   * Left out of the one-line clean summary on purpose: that line is kept to
   * one line by design, and the version is not the fact a clean run needs to
   * lead with. Omitted entirely (no line at all) when no version is given,
   * so a caller that does not pass one sees the same report as before.
   */
  version?: string;

  /**
   * Renders a short body instead of the full report when the trust base was
   * refused and no gate ran: the version, the verdict sentence, and every
   * refusal detail line the full report would have printed for this case
   * (`refusalLines`) -- which is the reason and, when the base ref carries
   * no policy file at all, the remedy that reason names. There is no
   * pointer at a step log: a fork's read-only token cannot even show the
   * commenter that log, so the reason has to be ON the comment rather than
   * behind a link to one.
   *
   * Built for the pull-request-comment step. Its whole point is otherwise a
   * full sticky comment whose only content is "the trust base was refused,
   * nothing was checked" -- true, but not worth the ceremony of the full
   * per-gate report on every push. Every other run is unaffected: this only
   * fires when the trust base was actually refused, whatever --verbose says.
   */
  compact?: boolean;

  /**
   * Maps an EXIT_BLOCKED verdict to exit 0 in the printed verdict line, and
   * says so in words. This never touches the RunResult passed in: the exit
   * code composed for this run (`result.exitCode`) is unchanged, and so is
   * every finding's own `blocking` marker in the sections above the verdict.
   * `cli.ts` is what actually maps the PROCESS exit code, from the same
   * `result.exitCode` this option reads; this flag exists so the one line a
   * reader is most likely to read alone does not contradict the exit code
   * the process is about to produce.
   *
   * Has no effect on any other verdict shape: a could-not-run run (exit 2)
   * reads the same whatever this says, because advisory is about a finding
   * that did not block, never about a gate that did not run.
   */
  advisory?: boolean;

  /**
   * Never print the one-line nothing-staged form (`nothingStagedLine`): the
   * --text-report copy, which is a file somebody reads for the full answer,
   * gets the full report with its verdict token on a run with nothing
   * staged, with or without --verbose. Has no effect on the one-line clean
   * summary, which the --text-report copy keeps as before.
   */
  fullWhenNothingStaged?: boolean;
}

/**
 * Whether this run has nothing at all to report.
 *
 * Three conditions, and the second and third are why this is not just a test
 * of the exit code. A gate with enforce: false is left out of the composed
 * code entirely, so a run where such a gate blocked, or could not run at
 * all, still exits 0; collapsing those to one "clean" line would silently
 * swallow the only report of them anybody sees.
 *
 * A GATE'S OWN NOTES ARE NOT IN HERE; THE UMBRELLA'S OWN DIAGNOSTICS ARE.
 * The two are printed with different markers in the full report and the
 * difference is real. A statement about how much of the policy a run covered
 * is a notification: the standing note that pnpm lockfiles do not record
 * install-script metadata is a permanent property of that file format, true
 * on every run forever, and forcing a screenful over it would make the
 * summary line useless in the repositories that most need it. A statement
 * that something went wrong is a result: conductor/blocking-count-mismatch
 * and conductor/blocking-threshold-unknown, the two codes reconcileBlocking
 * raises in normalize.ts, are the umbrella saying its own report may disagree
 * with the gate's own verdict about what blocked, which is a defect in THIS
 * run and cannot be reported as a number on a line that also says "clean,
 * nothing blocked".
 *
 * A run where no gate ran at all is not clean either, whatever the exit code
 * says. "No gate ran because none is enabled", "every gate was deferred" and
 * "nothing had a contract to check" are three distinct states somebody needs
 * telling about, and a summary line that named no gates would be the exact
 * confusion this family exists to prevent.
 */
function isFullyClean(result: RunResult): boolean {
  // A run of the policy a pull request adds enforced nothing, and "clean,
  // nothing blocked" on one line would be the pass it is not. Always the
  // full report, with or without --verbose.
  if (result.trustBase?.proposal !== undefined) {
    return false;
  }
  // Every gate that ran checked nothing is the nothing-checked token's state
  // (audit finding F4), and a line opening "clean" would contradict it.
  if (result.exitCode !== 0 || result.gates.length === 0 || result.gates.every(gateCheckedNothing) || result.gates.some(intentEmptyChangeSet)) {
    return false;
  }
  // A tie the convention refused to guess, or a skip whose branch 0.10.0
  // bound to a spec, carries a sentence the one-line summary would drop.
  if (
    result.skipped.some(
      (gate) => gate.reason === 'spec-ambiguous' || (gate.selection?.legacy ?? null) !== null
    )
  ) {
    return false;
  }
  return result.gates.every(
    (gate) =>
      gate.couldNotRun === null &&
      (gate.exitCode ?? 0) === 0 &&
      gate.diagnostics.length === 0 &&
      // A note about an input this run did not use is never folded into the
      // one-line summary, where nobody would see it.
      gate.intent?.note === undefined &&
      // Nor a weak convention match, or a winner that changed this release.
      conventionMatch(gate)?.strength !== 'weak' &&
      (conventionMatch(gate)?.legacy ?? null) === null &&
      !gate.findings.some((finding) => finding.blocking)
  );
}

/**
 * The intent-spec header line: a CLOSED SET of four strings, in precedence
 * order, naming no branch, no file and no token. The Action copies one to the
 * step summary only on a whole-line match, so nothing the repository or the
 * head branch carries can reach that summary through it.
 */
export const INTENT_SPEC_LINES = [
  'intent-spec: none chosen, two or more specs matched the branch equally',
  'intent-spec: none chosen, this branch chose a spec before conductor 0.11.0',
  'intent-spec: a different spec chosen than before conductor 0.11.0, see the report',
  'intent-spec: weak match, see the intent gate in the report',
] as const;

/** The first of the four lines that applies to this run, or null. */
function intentSpecLine(result: RunResult): string | null {
  const misses = result.skipped.flatMap((gate) => (gate.selection === undefined ? [] : [gate.selection]));
  const matches = result.gates.flatMap((gate) => {
    const match = conventionMatch(gate);
    return match === null ? [] : [match];
  });
  if (misses.some((miss) => miss.why === 'ambiguous')) {
    return INTENT_SPEC_LINES[0];
  }
  if (misses.some((miss) => miss.legacy !== null)) {
    return INTENT_SPEC_LINES[1];
  }
  if (matches.some((match) => match.legacy !== null)) {
    return INTENT_SPEC_LINES[2];
  }
  if (matches.some((match) => match.strength === 'weak')) {
    return INTENT_SPEC_LINES[3];
  }
  return null;
}

/**
 * dep-guard's own diagnostic code for an online budget that ran out before
 * every lookup was made (dep-guard core, online/deadline.ts,
 * ONLINE_DEADLINE_CODE). Read, never minted: the umbrella only repeats it.
 */
export const DEP_GUARD_DEADLINE_CODE = 'online-deadline-exceeded';

/**
 * The coverage clause for a dep-guard run whose online lookups were cut short
 * by its own deadline, or null. Not a verdict: dep-guard still exits 0 for
 * this and so does the run; the clause exists because a summary that read
 * "ok" while some names were never looked up overstated what was checked.
 */
function deadlineCoverage(gate: GateOutcome): string | null {
  if (gate.product !== 'dep-guard' || gate.couldNotRun !== null) {
    return null;
  }
  const said = gate.run.diagnostics.some((diagnostic) => diagnostic.code === DEP_GUARD_DEADLINE_CODE);
  const skipped = gate.run.details['skipped-by-deadline'];
  const count = typeof skipped === 'number' ? skipped : null;
  if (!said && (count === null || count === 0)) {
    return null;
  }
  return count === null || count === 0
    ? `online lookups incomplete (${DEP_GUARD_DEADLINE_CODE})`
    : `online lookups incomplete, ${count} skipped by the deadline (${DEP_GUARD_DEADLINE_CODE})`;
}

/**
 * How many matches a vault-guard run declined as placeholders, or null when
 * there were none or the gate did not say. Read from the count the gate
 * reported; the umbrella never sees the values.
 */
function placeholderSkips(gate: GateOutcome): number | null {
  if (gate.product !== 'vault-guard' || gate.couldNotRun !== null) {
    return null;
  }
  const count = gate.run.details.placeholderSkips;
  return typeof count === 'number' && count > 0 ? count : null;
}

/**
 * The gates' own notes, and only those.
 *
 * The umbrella's own diagnostics are deliberately not added in. They force
 * the full report instead, by the rule on isFullyClean above, so a count of
 * them here would be a count of something that can never be on this line.
 */
function noteCount(result: RunResult): number {
  return result.gates.reduce((total, gate) => total + gate.run.diagnostics.length, 0);
}

/**
 * The whole report of a clean run, on one line.
 *
 * The v0.2 design constraint is that the gates must not slow development
 * down, and the cost it names is ceremony rather than runtime. Twelve lines
 * of per-gate detail on a commit that found nothing is that cost, paid on
 * every commit, and it is what makes a team switch a hook off. What it must
 * still carry: which gates actually ran, which ones did not run here, and
 * that there is more to read. Everything else waits for --verbose.
 */
function summaryLine(result: RunResult): string {
  const ran = result.gates.map((gate) => `${gate.role} (${gate.product})`).join(', ');
  const parts = [`conductor: clean, nothing blocked. ${result.gates.length} gate(s) ran: ${ran}.`];

  if (result.deferred.length > 0) {
    const names = result.deferred
      .map((gate) => `${gate.role} (${gate.product}) from stage ${gate.stage}`)
      .join(', ');
    parts.push(`Deferred to a later stage: ${names}.`);
  }

  // Same reasoning as the deferred clause, for the equal-tree shape
  // (issue #69): these gates are enabled and did not run, so a clean run in
  // this shape must not read like a run that judged their tree too.
  if (result.treeUnchanged.length > 0) {
    const names = result.treeUnchanged.map((gate) => `${gate.role} (${gate.product})`).join(', ');
    parts.push(`Tree unchanged from the trust base, skipped: ${names}.`);
  }

  // Same reasoning as the deferred clause. A gate that ran and had nothing to
  // check covered none of this commit, and silence there makes a branch with
  // no spec read as a branch that passed the intent gate.
  //
  // One clause per REASON, not one clause for all of them. This line is the
  // whole report on a clean run, which is what a pre-commit hook and a pull
  // request comment print, so a shared "nothing to check against" would hide
  // the difference between nobody having written a spec and somebody having
  // decided there is none exactly where most readers stop reading. Grouped in
  // first-seen order so the sentence does not reorder itself between runs.
  const skippedByWording = new Map<string, string[]>();
  // An intent gate that ran and checked nothing (issue 103) is named in the
  // same clause as the pull-request path's no-contract skip: it is the same
  // state, and this line is all a hook or a pull request comment prints.
  const checkedNothing: Array<{ role: string; product: string; reason: SkippedReason }> = [
    ...result.skipped,
    ...result.gates
      .filter(intentCheckedNothing)
      .map((gate) => ({ role: gate.role, product: gate.product, reason: 'no-contract' as const })),
  ];
  for (const gate of checkedNothing) {
    const lead = skipWording(gate.reason).summary;
    skippedByWording.set(lead, [
      ...(skippedByWording.get(lead) ?? []),
      `${gate.role} (${gate.product})`,
    ]);
  }
  for (const [lead, names] of skippedByWording) {
    parts.push(`${lead}: ${names.join(', ')}.`);
  }

  // Same reasoning, for the vulnerabilities gate that was not handed part of
  // the repository's dependencies: this line has no gate line under it, and
  // "clean" alone would read as a scan of Python or Gradle it never saw.
  for (const gate of result.gates) {
    const list = notCoveredOf(gate);
    if (list !== null) {
      parts.push(`Not covered by ${gate.role} (${gate.product}): ${notCoveredClause(list)}.`);
    }
  }

  // Same reasoning, for a family gate that ran from PATH because the
  // repository's own node_modules/.bin had no copy (issue 185): on a clean
  // run this line is the whole report, so the gate section's note would not
  // be printed at all.
  const fromPath = result.gates
    .filter((gate) => gate.pathFallback !== undefined)
    .map((gate) => `${gate.role} (${fallbackGateVersion(gate)})`);
  if (fromPath.length > 0) {
    parts.push(`Ran from PATH, not from node_modules/.bin where conductor looks first: ${fromPath.join(', ')}.`);
  }

  // Same reasoning again, for the gates the command line left out. This one
  // is the easiest of the three to lose: a --gate run is usually somebody
  // narrowing a run on purpose, and a log of it that says nothing about the
  // narrowing is the log that gets uploaded and read as a full run later.
  // Counted even at zero for the same suppression reason as the enforcement
  // count above: a gate the command line dropped had no vote, and "0 gate(s)
  // left out by --gate" says the run was not narrowed.
  if (result.excluded.length > 0) {
    const names = result.excluded.map((gate) => `${gate.role} (${gate.product})`).join(', ');
    parts.push(`${result.excluded.length} gate(s) left out by --gate: ${names}.`);
  } else {
    parts.push('0 gate(s) left out by --gate.');
  }

  // A gate that ran with enforce: false could not have failed this run
  // whatever it found. Naming it among the gates that ran and then saying
  // nothing more makes a repository on the adoption ramp read as fully
  // gated, and being fully gated is exactly what the ramp is not yet. The
  // full report says this in the line under that gate's findings; on a clean
  // run there are no findings, so the summary line is the only place left to
  // say it.
  //
  // Printed as a count even when it is zero. This is the family suppression
  // rule: a gate that can be turned off is the user's decision, and a clean
  // line that says nothing about enforcement lets a repository read as fully
  // gated when a gate's result did not move the exit code. "0 gate(s) not
  // enforced" is the umbrella saying every gate that ran had a vote.
  const unenforced = result.gates.filter((gate) => !gate.enforce);
  if (unenforced.length > 0) {
    const names = unenforced.map((gate) => `${gate.role} (${gate.product})`).join(', ');
    parts.push(
      `${unenforced.length} gate(s) not enforced, could not have blocked, enforce: false in .guardrails.yaml: ${names}.`
    );
  } else {
    parts.push('0 gate(s) not enforced.');
  }

  // Gates the policy file switches off. Only when there are some: a count of
  // zero here would be noise on the line a hook prints on every commit.
  const disabled = result.disabled ?? [];
  if (disabled.length > 0) {
    const names = disabled.map((gate) => `${gate.role} (${gate.product})`).join(', ');
    parts.push(`Disabled (enabled: false in .guardrails.yaml): ${names}.`);
  }

  // Non-blocking findings are counted rather than hidden, for the same reason
  // the full report prints the suppressed and ignored counts at zero: they
  // are things the gates actually said, and a summary that omitted them would
  // let a repository accumulate them unread.
  const counts: string[] = [];
  if (result.findings.length > 0) {
    counts.push(`${result.findings.length} non-blocking finding(s)`);
  }
  const notes = noteCount(result);
  if (notes > 0) {
    counts.push(`${notes} note(s)`);
  }
  if (counts.length > 0) {
    parts.push(`${counts.join(', ')}.`);
  }

  // A clean run whose dependency gate did not finish its online lookups is
  // still exit 0, and still this line, but it says so in words.
  for (const gate of result.gates) {
    const coverage = deadlineCoverage(gate);
    if (coverage !== null) {
      parts.push(`${gate.role} (${gate.product}): ${coverage}.`);
    }
  }

  // A value the secrets gate saw and declined as a placeholder is not a
  // finding and does not change the exit code, but this line is all a
  // pre-commit hook prints on a clean run, and vault-guard's own "Skipped as
  // placeholder" text line never reaches it: the gate is run for its JSON.
  // Without the count here, somebody whose test credential was skipped is
  // told nothing was seen (vault-guard issue 276). Only above zero: a gate
  // older than 1.13.4 reports no count, and a zero on every commit is noise.
  for (const gate of result.gates) {
    const skips = placeholderSkips(gate);
    if (skips !== null) {
      parts.push(
        `${gate.role} (${gate.product}): ${skips} match(es) skipped as a placeholder, not reported; ` +
          '"vault-guard scan --verbose" lists the file and line of each.'
      );
    }
  }

  // The suppressed and ignored counts the gates reported, summed across them
  // and printed even at zero. The full report prints these per gate for the
  // same reason, so a quiet report is not mistaken for a clean one; the clean
  // summary line is the one a hook and a pull request comment actually print,
  // and it is where a repository baselining findings without saying so would
  // otherwise read as clean. Suppressed always shows because it is always a
  // number the gate reported. Ignored shows only when every gate that ran
  // reported it: a gate that drops ignored files before its own output has no
  // count to give, and "0 ignored" there would state a fact no gate stated.
  const suppressed = result.gates.reduce((total, gate) => total + gate.run.suppressed, 0);
  const gatesReportingIgnored = result.gates.filter(
    (gate) => gate.run.details.ignoredReported !== false
  );
  const ignored = gatesReportingIgnored.reduce((total, gate) => total + gate.run.ignored, 0);
  parts.push(
    gatesReportingIgnored.length === result.gates.length
      ? `${suppressed} suppressed, ${ignored} ignored across all gates.`
      : `${suppressed} suppressed across all gates.`
  );

  // Pull-request mode, on the one line a hook and a pull request comment
  // actually print. A clean run is exactly where this matters most: a pull
  // request that proposes to switch a gate off and carries nothing else
  // produces a clean report, and without this clause the only trace of the
  // attempt would be in a file nobody re-reads.
  if (result.trustBase !== null) {
    parts.push(`Rules from ${result.trustBase.ref}. ${proposalCount(result)}.`, ...baseMovedSentences(result));
    const withheld = withheldTrustBase(result);
    if (withheld.length > 0) {
      const names = withheld.map(({ gate }) => `${gate.role} (${gate.product})`).join(', ');
      parts.push(`${withheld.length} gate(s) NOT in pull-request mode: ${names}.`);
    }
  }

  parts.push('Re-run with --verbose for the full report.');
  return parts.join(' ');
}

/**
 * A `--staged` run with nothing staged and nothing else to say: every gate
 * that ran is dep-guard or vault-guard, clean, with no finding and no note
 * but the nothing-scanned one, on an empty staged set. This is what a hook
 * prints on `git commit --amend` or `--allow-empty`, where the full report
 * is fifteen lines about nothing. Any other fact (a finding, a gate's own
 * note, a skipped, left-out or tree-unchanged gate, a trust base, a gate
 * that could not run, a placeholder skip, an unfinished lookup) keeps the
 * full report. The verdict token stays nothing-checked; this only chooses
 * how much of the report a terminal sees.
 */
function nothingStagedOnly(result: RunResult): boolean {
  return (
    result.exitCode === 0 &&
    result.trustBase === null &&
    result.gates.length > 0 &&
    result.skipped.length === 0 &&
    result.excluded.length === 0 &&
    result.treeUnchanged.length === 0 &&
    result.findings.length === 0 &&
    result.gates.every(
      (gate) =>
        gate.couldNotRun === null &&
        // With no finding, gateExitBlocks is false only on a zero exit, so
        // this keeps the one line to gates that exited clean.
        !gateExitBlocks(gate) &&
        gate.nothingScanned === 'staged-set-empty' &&
        gate.findings.length === 0 &&
        gate.diagnostics.every((diagnostic) => diagnostic.code === 'conductor/nothing-scanned') &&
        gate.run.diagnostics.length === 0 &&
        gate.intent === undefined &&
        placeholderSkips(gate) === null &&
        deadlineCoverage(gate) === null
    )
  );
}

/**
 * The whole report of a `--staged` run with nothing staged, on one line
 * (`nothingStagedOnly`). It never opens "clean": nothing was checked, and
 * the line says so first.
 */
function nothingStagedLine(result: RunResult): string {
  const ran = result.gates.map((gate) => `${gate.role} (${gate.product})`).join(', ');
  const parts = [`conductor: nothing staged, so nothing was scanned. ${result.gates.length} gate(s) ran: ${ran}.`];
  if (result.deferred.length > 0) {
    const names = result.deferred
      .map((gate) => `${gate.role} (${gate.product}) from stage ${gate.stage}`)
      .join(', ');
    parts.push(`Deferred to a later stage: ${names}.`);
  }
  const disabled = result.disabled ?? [];
  if (disabled.length > 0) {
    const names = disabled.map((gate) => `${gate.role} (${gate.product})`).join(', ');
    parts.push(`Disabled (enabled: false in .guardrails.yaml): ${names}.`);
  }
  parts.push('Exit 0. Re-run with --verbose for the full report.');
  return parts.join(' ');
}

/**
 * The version line, as the first line of every report that carries one.
 *
 * One function rather than one literal at each of the two call sites below:
 * the compact body and the full report both lead with it, and a change to
 * the line's wording only needs one edit to stay in sync between them.
 */
function versionLine(version: string | undefined): string[] {
  return version === undefined ? [] : [`conductor ${version}`];
}

/**
 * Where the next-step lines send a reader: the section of the adopter
 * runbook that says, gate by gate, where a reviewed finding is recorded and
 * links each gate's own documentation. A file in this repository, and the
 * anchor is pinned by a test, so the line never points at a page that is
 * not there.
 *
 * AN EXPLICIT ANCHOR, not the heading's own: released copies of conductor
 * print this address for as long as they are installed, so it must not
 * depend on the section's number or wording. The runbook carries
 * `<a id="record-reviewed-findings"></a>` above the heading, with a comment
 * saying released versions link it.
 */
export const NEXT_STEP_DOCS =
  'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings';

/**
 * THE NEXT-STEP LINES: one per gate that blocked, on a blocked run. Which
 * gate blocked, the two flags that, added to the same command, show its full
 * report, and where the documentation says how a reviewed finding is
 * recorded. Before this a blocked run listed its findings and stopped.
 *
 * "Add to the same command", not "re-run with": the blocked run may have had
 * --staged, --trust-base or --base, and a re-run without them is a different
 * run.
 *
 * A CLOSED SHAPE: a role, a product, two flags `run` has and one fixed
 * address, so nothing a gate or a pull request printed reaches the line and
 * the Action copies it to the job summary when the whole of it matches.
 *
 * WORDS ONLY. Printed on exit 1 as composed (before any advisory mapping,
 * so an advisory run that would have blocked has them too), for exactly the
 * gates the verdict sentence counts as having blocked: enforced, and
 * `blockingCount` above 0. A run that could not run says that instead, and
 * an unenforced gate did not block anything. It reads the exit code and the
 * findings the run already has and changes neither.
 */
export function nextStepLines(result: RunResult): string[] {
  if (result.exitCode !== EXIT_BLOCKED) {
    return [];
  }
  return result.gates
    .filter((gate) => gate.enforce && blockingCount(gate) > 0)
    .map(
      (gate) =>
        `next-step: ${gate.role} (${gate.product}) blocked. Full report: add --gate ${gate.role} --verbose ` +
        `to the same command. Where to record a reviewed finding: ${NEXT_STEP_DOCS}`
    );
}

/**
 * WHAT A RUN THAT COULD NOT RUN SAYS TO DO: on exit 2 as composed, one line
 * per enforced gate that could not run, then one per enforced gate that
 * blocked beside it. Before these an exit 2 report gave no next step at
 * all, though the findings of the gates that did run still stand.
 *
 * NOT NEXT-STEP LINES AND NOT IN THE HEAD BLOCK. The head block of an exit
 * 2 run stays without a next-step line (nextStepLines, and the readers in
 * action.yml and scripts/lib hold that shape), and the body between the
 * count line and the verdict sentence is a closed grammar to the summary
 * reader. Directly under the verdict sentence is taken too: the gates step
 * looks for the preview header exactly two lines under it. So renderText
 * prints these LAST in the report: under the verdict sentence on a run with
 * no preview, and after the preview block and a blank line on a run with one.
 * "Its section above the verdict", because the preview between them can hold
 * a section for the same gate. A comment over its limit keeps them
 * (scripts/lib/pr-comment.mjs, truncateReport).
 *
 * THE GATES THAT COULD NOT RUN COME FIRST, and no line says the rest of the
 * run is clean: a gate that blocked is said to have reported blocking
 * findings that stand, never that the run is otherwise anything. A closed
 * shape all the same: a role, a product, a count, two flags `run` has and
 * the one address, so nothing a gate or a pull request printed is in it.
 *
 * WORDS ONLY. It reads the exit code and the findings the run already has
 * and changes neither. Nothing on a refused run: its refusal carries the
 * fix, and no gate has a section to point at.
 */
export function couldNotRunStepLines(result: RunResult): string[] {
  if (result.exitCode !== EXIT_COULD_NOT_RUN) {
    return [];
  }
  const enforced = result.gates.filter((gate) => gate.enforce);
  const broken = enforced.filter((gate) => gate.couldNotRun !== null);
  if (broken.length === 0) {
    return [];
  }
  const theBroken =
    broken.length === 1
      ? 'the gate that could not run says once it runs'
      : 'the gates that could not run say once they run';
  return [
    // One "first" however many could not run, and "run it again" once, on the
    // last of them: running again before all are fixed only stops here again.
    ...broken.map((gate, index) => {
      const [lead, either, too] = index === 0 ? ['first', '', ''] : ['next', ' either', ' too'];
      const again = index === broken.length - 1 ? ' and run the same command again' : '';
      return (
        `what to do: ${lead}, ${gate.role} (${gate.product}) could not run${either}, and its section above the ` +
        `verdict says why. Fix that${too}${again}: until it runs, nothing here is a clean result.`
      );
    }),
    ...enforced
      .filter((gate) => blockingCount(gate) > 0)
      .map((gate) => {
        const blocking = gate.findings.filter((finding) => finding.blocking).length;
        const what =
          blocking > 0
            ? `reported ${blocking} blocking finding(s)`
            : 'exited non-zero with no finding marked blocking';
        return (
          `what to do: then, ${gate.role} (${gate.product}) ${what}, and that stands whatever ${theBroken}. ` +
          `Full report: add --gate ${gate.role} --verbose to the same command. ` +
          `Where to record a reviewed finding: ${NEXT_STEP_DOCS}`
        );
      }),
  ];
}

/**
 * THE HEAD BLOCK: the version line, the verdict-token line directly under it
 * (the first line without a version), then the run-level fixed lines, then
 * one line per gate, then the named findings, then the pointer line
 * renderText adds on a run that read rules from a trust base
 * (controlChangesPointer), then the next-step lines renderText adds on a
 * blocked run (nextStepLines), then the nothing-scanned lines renderText
 * adds (nothingScannedLines). Contiguous, in that order. A
 * reader of the report (the Action, the comment poster) takes lines from the
 * third on for as long as each matches and stops at the first that does not.
 * Down to the last per-gate line every line is a closed shape: no text from
 * a gate or a pull request sits there. The named findings under them do
 * carry such text, each field escaped and capped by summaryField, each line
 * starting with a fixed word. The pointer line is a closed shape again, and
 * so are the next-step lines and the nothing-scanned lines under it. Both
 * go LAST so that a reader that does not know them (an Action older than
 * they are) has already read everything it knows: it stops one line under
 * the named findings or the pointer line. The nothing-scanned lines are the
 * very last, directly above the report's count line, because that is where
 * their readers believe them; the next-step lines sit between the pointer
 * and them.
 * The closing verdict sentence is a separate thing and stays where it was.
 */
function headerLines(result: RunResult, options: TextOptions): string[] {
  return [
    ...versionLine(options.version),
    `verdict-token: ${verdictToken(result, Boolean(options.advisory))}`,
    ...runLevelLines(result),
    ...gateSummaryLines(result),
    ...findingSummaryLines(result, findingsHeading(result)),
  ];
}

/**
 * The report as text: every line through oneLine (src/escape.ts), then joined.
 * This is the one place a report line is finished, on every path through
 * renderText, so no entry of `lines` can become two lines of the report,
 * whatever a gate or the scanned repository put into it (audit 2026-12-08,
 * M1). The line numbers in the head block's pointer line rely on exactly
 * that: entry N is line N.
 */
function finishReport(lines: string[]): string {
  return `${lines.map(oneLine).join('\n')}\n`;
}

export function renderText(result: RunResult, options: TextOptions = {}): string {
  const refusal = refusalLines(result);

  if (options.compact === true && refusal.length > 0) {
    // The version, then the verdict sentence, then EVERY refusal detail
    // line the full report would have printed for this case -- refusalLines
    // itself, which already carries the base-ref-specific remedy (running
    // "conductor init", or reading the pull request's own file as a
    // proposal) as part of the same sentence. Nothing here points at a step
    // log: the reason has to be readable on the comment itself.
    const lines: string[] = [
      ...headerLines(result, options),
      verdict(result, Boolean(options.advisory)),
      ...refusal,
    ];
    return finishReport(lines);
  }

  // The preview, when there is one, goes after the one-line summary here and
  // directly after the verdict line below, so every report line above it is
  // byte for byte the same run's without one. Only the `what to do:` lines of
  // an exit 2 run come after it.
  const preview = previewLines(result, Boolean(options.verbose));

  if (refusal.length === 0 && !options.verbose && isFullyClean(result)) {
    return finishReport([summaryLine(result), ...preview]);
  }

  // Nothing staged and nothing else to say: one line, as on a clean run.
  if (refusal.length === 0 && !options.verbose && options.fullWhenNothingStaged !== true && nothingStagedOnly(result)) {
    return finishReport([nothingStagedLine(result), ...preview]);
  }

  // Counted over EVERY gate, unenforced ones included, and deliberately not
  // the same number the verdict prints. This line is an inventory of what
  // follows it: a reader counting the finding lines on screen has to arrive
  // at this number, and narrowing it to the enforced gates would make the
  // header disagree with the report under it. The verdict is the other
  // question, what failed the run, and that one is enforced gates only. Two
  // different questions, so two numbers, and the section headers and the
  // "not enforced" lines are what connect them.
  // The head block carries the fixed lines the Action copies to the job
  // summary: the present-on-base line (osv design, section 4.4), the
  // intent-spec line, and one line per gate.
  //
  // A REFUSED RUN prints its refusal once, here, and no gate section: every
  // gate is already "did not run (trust base refused)" in the head block,
  // and a section per gate repeated the refusal in each header and again in
  // each gate's finding. Its count line counts nothing either: refusedTrustBase
  // fills result.gates and result.findings with one could-not-run outcome per
  // enabled gate, so "N gate(s), N finding(s)" described a run that did not
  // happen (the same defect jobLogSummary was fixed for, issue #46).
  const refused = refusal.length > 0;
  const head = headerLines(result, options);
  const lines: string[] = [
    ...refusal,
    ...(refused ? [''] : []),
    refused
      ? 'conductor run: no gate ran and nothing was checked'
      : `conductor run: ${result.gates.length} gate(s), ${result.findings.length} finding(s)`,
    // Directly under the count line, where no Action's head-block reader
    // before this release looks (notCoveredLines says why).
    ...(refused ? [] : notCoveredLines(result)),
  ];

  if (!refused) {
    for (const gate of result.gates) {
      appendAll(lines, gateSection(gate, Boolean(options.verbose)));
    }
  }

  const aside = [
    ...deferredLines(result),
    ...skippedLines(result),
    ...excludedLines(result),
    ...treeUnchangedLines(result),
    ...disabledLines(result),
  ];
  if (aside.length > 0) {
    lines.push('', ...aside);
  }

  const trust = trustBaseLines(result);
  // Where the pull-request-mode block starts, as an index into `lines`.
  const trustAt = lines.length + 1;
  if (trust.lines.length > 0) {
    lines.push('');
    appendAll(lines, trust.lines);
  }

  // A derived severity is marked with a trailing asterisk above; say what
  // that means rather than leaving a reader to guess, and only when one is
  // actually on screen.
  // A refused run prints no finding line at all, so no asterisk.
  if (!refused && result.findings.some((finding) => finding.severityIsDerived)) {
    lines.push('', '* severity assigned by the umbrella; that gate reports no per-finding severity.');
  }

  // After the gates and before the verdict. Words only: it reads nothing the
  // verdict reads and changes none of it. Never on a trust-base run, and only
  // on a blocked run (exit 1 as composed, before any advisory mapping): a
  // run that could not run says that, not how old its findings are.
  if (
    result.existingFindings !== undefined &&
    result.trustBase === null &&
    !refused &&
    result.exitCode === EXIT_BLOCKED
  ) {
    lines.push('', ...existingFindingsLines(result.existingFindings));
  }

  lines.push('', verdict(result, Boolean(options.advisory)));
  // The verdict sentence is the last entry of `lines`, and what follows it in
  // the report is the preview, whose header the gates step reads two lines
  // under it. What to do on a run that could not run therefore closes the
  // report, after the preview (couldNotRunStepLines). Never on a refused run.
  const verdictAt = lines.length - 1;
  const whatToDo = refused ? [] : couldNotRunStepLines(result);

  // THE POINTER LINE, directly under the named findings: where the count
  // line, the proposed lines and the verdict sentence are in the finished
  // report. A report line number is the head block's length, the pointer line
  // itself, the next-step lines and the nothing-scanned lines under it, and
  // the index under them, counted from 1. The verdict sentence is the last
  // entry of `lines`; the preview, when there is one, follows it directly,
  // and the `what to do:` lines come after both.
  //
  // THE NEXT-STEP LINES come under the pointer, on a blocked run only. A
  // refused run never has them: it is exit 2.
  //
  // THE NOTHING-SCANNED LINES close the head block, after the pointer and
  // the next-step lines and directly above the count line: the one position
  // an Action of 1.1.0 or earlier reads past without losing a line it copies
  // (nothingScannedLines says why), and the one its readers believe them in.
  const nextSteps = refused ? [] : nextStepLines(result);
  const nothing = nothingScannedLines(result);
  const pointers = trust.countAt === null ? 0 : 1;
  const lineNumber = (index: number): number =>
    head.length + pointers + nextSteps.length + nothing.length + index + 1;
  return finishReport([
    ...head,
    ...(trust.countAt === null
      ? []
      : [
          controlChangesPointer(
            lineNumber(trustAt + trust.countAt),
            lineNumber(trustAt + trust.proposedAt),
            trust.proposed,
            lineNumber(verdictAt)
          ),
        ]),
    ...nextSteps,
    ...nothing,
    ...lines,
    ...preview,
    ...(preview.length > 0 && whatToDo.length > 0 ? [''] : []),
    ...whatToDo,
  ]);
}

/**
 * An intent gate that ran with a contract on a change set of no paths: a branch
 * the base it was measured against already carries, or a net-empty one. The
 * gate says it is clean and it is, about nothing. Never for a gate that could
 * not run or that blocked: every could-not-run outcome carries a blocking finding,
 * so the one clause covers both. It does its work in the SARIF notification, which
 * reads this directly; the text report sorts those gates out before it gets here.
 */
export function intentEmptyChangeSet(gate: GateOutcome): boolean {
  return (
    gate.role === 'intent' &&
    !gate.findings.some((finding) => finding.blocking) &&
    gate.intent?.changedPaths === 0
  );
}

/** How the verdict sentence names an intent gate that ran and checked nothing. */
export function intentNothingWording(gate: GateOutcome): string {
  return intentCheckedNothing(gate)
    ? `${gate.role} ran but found no contract to check against`
    : `${gate.role} ran on an empty change set, so no path was judged against its contract`;
}

/**
 * The outcome word on a gate's log line when it found nothing and exited 0. A
 * gate that scanned nothing (`GateOutcome.nothingScanned`) says so. An
 * intent gate with no contract gets the words of the pull-request path's skipped
 * line for the same state, though it did run and so has an exit code to give.
 */
function intentCleanWords(gate: GateOutcome): string {
  // dep-guard or vault-guard, clean on an empty staged set or 0 files.
  if (gate.nothingScanned !== undefined) {
    return 'ok, nothing scanned';
  }
  if (intentCheckedNothing(gate)) {
    return `skipped (${skipWording('no-contract').line})`;
  }
  return intentEmptyChangeSet(gate) ? 'ok, empty change set' : 'ok';
}

/**
 * Why the rules commit is not the base branch's tip, on a run the Action moved
 * past it, as a list of one, or of none. Says what happened and never that
 * anything merged: the same shape occurs on an open pull request. The text
 * report and the SARIF log read this one sentence, so they cannot disagree.
 */
export function baseMovedSentences(result: RunResult): string[] {
  const trust = result.trustBase;
  return trust === null || trust.baseTip === undefined
    ? []
    : [
        `The base branch moved past the merge ref this run is on, to ${trust.baseTip}, which has ` +
          `the same tree, so the rules are from ${trust.ref}, the commit the merge ref was built from.`,
      ];
}
