// Giving the intent gate a frozen contract for one run, without writing one
// into the repository.
//
// The gate refuses to check anything against a contract nobody approved, and
// approving one is a per-task human step. That step is the ceremony the
// stopping-points design exists to keep out of a pull request, so this file
// stands in for it: it takes the document the work was actually approved
// from, hands it to intent-guard's own importer, freezes the draft in a
// TEMPORARY directory, and points the gate at that directory for the length
// of one run.
//
// Two rules keep that from being a lie:
//
//  - NOTHING IS EVER WRITTEN UNDER THE REPOSITORY'S OWN STATE DIRECTORY,
//    under either of its two names. A contract is a committed artifact with
//    an approver's name on it. A pull-request run that dropped one into the
//    working tree would either be committed by accident or picked up by the
//    next run as though a person had approved it, and the second failure is
//    silent.
//
//  - THE REPOSITORY'S OWN FROZEN CONTRACT ALWAYS WINS. Where a team has done
//    the native flow, the native flow is what runs; the import is the
//    fallback for a repository that has not, not a replacement for one that
//    has. "Exists" is not the test, though: an unfrozen contract is a draft
//    somebody left behind, and running the gate against it fails every pull
//    request on "not frozen by user" without checking anything. The one
//    exception is the policy's own: with require-frozen: false the gate is
//    told --no-require-frozen and scores a draft itself, so the draft is
//    handed to it in the frozen contract's place (issue 174). Whether the
//    draft passes is the gate's answer, never this file's.
//
// Every step can fail, and every failure NAMES ITS STEP. The gate is
// could-not-run for the whole run either way, so the only thing that
// distinguishes a shallow checkout from a spec the importer choked on is the
// sentence in the report.

import { spawnSync } from 'node:child_process';
import { gateChildEnv } from './git.js';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import { gitComplaint, runGit } from './git.js';
import {
  changedPathsSince,
  currentBranch,
  orderForPathsFlag,
  pathsFlagRefusal,
  resolveBaseRefInRepo,
} from './intent-base.js';
import { summariseStderr } from './normalize.js';
import {
  PLAN_DIR,
  SPEC_DIR,
  SPEC_WAIVER_TOKEN,
  discoverSpec,
  matchOf,
  normalizeStem,
  prBodyFromEvent,
  selectByBranch,
  specFromPrBody,
} from './intent-spec.js';
import type { ConventionMatch, SelectionMiss } from './intent-spec.js';
import type { ResolvedBinary } from './resolve.js';
import { readFileAtRef, unreadableBaseRemedy } from './trust-base.js';

/** Prefix of the per-run directory, exported so a test can count leaks. */
export const TEMP_PREFIX = 'conductor-intent-';

/**
 * Where intent-guard keeps a project's frozen contract, canonical first.
 *
 * intent-guard 1.3.0 renamed its per-project state directory from
 * `.conductor` to `.intent-guard`, because `.conductor` had become the name
 * of a DIFFERENT product in the same family: a repository adopting both
 * showed `.conductor/` and `.guardrails/` side by side with nothing to say
 * which tool owned which. The umbrella has to read both, because the two
 * versions will be installed side by side across repositories for as long as
 * anybody is slow to upgrade, and a gate whose contract the umbrella cannot
 * find is a pull request blocked on nothing.
 *
 * THE ORDER IS THE RULE, and it is the same order intent-guard itself uses:
 * canonical wins outright, and the legacy path is consulted only when the
 * canonical one holds nothing. Reversing it would make a migrated repository
 * keep reading the directory the migration left behind.
 */
export const STATE_DIR = '.intent-guard';

/** The pre-1.3.0 directory. Read as a fallback, never written to. */
export const LEGACY_STATE_DIR = '.conductor';

export const NATIVE_CONTRACT_PATH = `${STATE_DIR}/intent-contract.yaml`;

/** The pre-1.3.0 path. Read as a fallback, never written to. */
export const LEGACY_NATIVE_CONTRACT_PATH = `${LEGACY_STATE_DIR}/intent-contract.yaml`;

/** Both, canonical first, so no caller has to spell the order itself. */
export const NATIVE_CONTRACT_PATHS = [
  NATIVE_CONTRACT_PATH,
  LEGACY_NATIVE_CONTRACT_PATH,
] as const;

/**
 * Whether a contract source path is the pre-1.3.0 one.
 *
 * A PREDICATE over the path rather than a flag carried beside it. The path is
 * already the fact, and a boolean travelling next to it is a second copy that
 * can disagree with the first -- the failure this repository has written down
 * about recomputing a gate's decision in a renderer, in the same shape.
 */
export function isLegacyContractPath(contractPath: string): boolean {
  return contractPath === LEGACY_NATIVE_CONTRACT_PATH;
}

export type ContractSource =
  /**
   * The repository's own contract, used untouched. Frozen, unless `unfrozen`
   * is set: a committed draft handed to a gate the policy told
   * --no-require-frozen (issue 174), which the gate itself then scores.
   */
  | { kind: 'native'; path: string; unfrozen?: true }
  /**
   * A spec imported and frozen for this run only. Repository-relative paths.
   * `ref` is set on a run with a trust base: the spec and plan were read from
   * that ref, never from the tree being judged.
   */
  | {
      kind: 'imported';
      spec: string;
      plan: string | null;
      ref?: string;
      /**
       * Set only when the branch-name convention chose the spec. Its presence
       * is how every renderer knows the branch name chose it; nothing
       * recomputes that from the policy or the path.
       */
      match?: ReportedMatch;
    }
  | { kind: 'none' };

/**
 * A convention match as the report carries it: how the spec was chosen, plus
 * which remedy the weak-match line names. `pr-body` on a run with a pull
 * request event (a "Spec:" line), `spec-flag` locally (--spec).
 */
export type ReportedMatch = ConventionMatch & { remedy: 'pr-body' | 'spec-flag' };

/** How many tied specs a report sentence names before "and N more". */
export const TIED_SHOWN = 5;

/** The tied specs, as repository paths, capped for a report sentence. */
function tiedList(tied: string[]): string {
  const shown = tied.slice(0, TIED_SHOWN).map((name) => `${SPEC_DIR}/${name}`);
  const more = tied.length - shown.length;
  return more > 0 ? `${shown.join(', ')}, and ${more} more` : shown.join(', ');
}

/** The skip detail when two or more specs match the branch equally (5.2). */
function ambiguousDetail(branch: string, tied: string[], ref?: string): string {
  return (
    `No spec was chosen: the branch name "${branch}" matches ${tied.length} specs equally` +
    `${ref === undefined ? '' : ` on "${ref}"`} (${tiedList(tied)}), and conductor does not ` +
    'guess between them. Add a "Spec: <path>" line to the pull request body or pass --spec, ' +
    "or rename the branch to one spec's name."
  );
}

/**
 * The legacy clause for a branch 0.10.0 bound and this release does not.
 * Reporting only, for one minor release.
 */
export function legacyNoneSentence(legacy: string): string {
  return (
    `Before conductor 0.11.0 this branch name chose ${SPEC_DIR}/${legacy} by a partial-word ` +
    'match; it no longer does.'
  );
}

/** The legacy clause for a branch whose chosen spec changed this release. */
export function legacyChangedSentence(legacy: string): string {
  return (
    `Before conductor 0.11.0 this branch name chose ${SPEC_DIR}/${legacy}; it now chooses this ` +
    'spec, which matches it on whole words.'
  );
}

/** The sentences a no-contract skip gains from the convention's answer. */
function selectionSuffix(branch: string | null, selection: SelectionMiss | undefined): string {
  if (selection === undefined) {
    return '';
  }
  const sentences: string[] = [];
  if (selection.why === 'no-usable-token' && branch !== null) {
    sentences.push(
      `The branch name "${branch}" has no word of three or more letters that is not a common ` +
        'branch word (fix, feat, wip, ...), so it cannot choose a spec.'
    );
  }
  if (selection.legacy !== null) {
    sentences.push(legacyNoneSentence(selection.legacy));
  }
  return sentences.map((sentence) => ` ${sentence}`).join('');
}

/**
 * The selection a skip carries for its details bag, or undefined when it
 * says nothing the ordinary adoption-ramp skip does not: a usable branch name
 * that matched no spec, under either rule, keeps its 0.10.0 shape exactly.
 */
function reportedSelection(selection: SelectionMiss | undefined): SelectionMiss | undefined {
  if (selection === undefined || (selection.why === 'no-candidate' && selection.legacy === null)) {
    return undefined;
  }
  return selection;
}

/** The skip for a convention that found nothing, on either path. */
function noSpecChosen(
  branch: string | null,
  selection: SelectionMiss | undefined,
  noContractDetail: string,
  proposals: string[],
  ref?: string
): IntentPrepareResult {
  const reported = reportedSelection(selection);
  const withProposals = proposals.length === 0 ? {} : { proposals };
  if (selection !== undefined && selection.why === 'ambiguous' && branch !== null) {
    return {
      kind: 'skip',
      reason: 'spec-ambiguous',
      detail:
        ambiguousDetail(branch, selection.tied, ref) +
        (selection.legacy === null ? '' : ` ${legacyNoneSentence(selection.legacy)}`),
      selection,
      ...withProposals,
    };
  }
  return {
    kind: 'skip',
    reason: 'no-contract',
    detail: noContractDetail + selectionSuffix(branch, selection),
    ...(reported === undefined ? {} : { selection: reported }),
    ...withProposals,
  };
}

export interface IntentPreparation {
  contractSource: ContractSource;
  /** The ref the change set was measured against, or null for a staged run. */
  baseRef: string | null;
  /** Whether that ref was asked for or inferred from the CI environment. */
  baseSource: 'flag' | 'github' | 'trust-base' | null;
  /** What to hand the gate as --project: "." or an absolute temporary path. */
  projectDir: string;
  /** The changed paths, or null to leave v0.1's staged behaviour alone. */
  paths: string[] | null;
  /** Removes anything written outside the repository. Safe to call twice. */
  cleanup: () => void;
  /**
   * On a run with a trust base: intent control files this pull request adds
   * or changes that did not decide this run, one line each. Reported as
   * proposals, never acted on.
   */
  proposals?: string[];
  /**
   * One plain sentence the report prints under the contract line, for an
   * input the person gave that this run did not use: --spec, when the base's
   * frozen contract outranks it, or a spec chosen by a "Spec:" line or the
   * branch name, when an accepted unfrozen draft outranks it (issue 174).
   */
  note?: string;
  /**
   * Why `paths` cannot be handed over as one --paths value (pathsFlagRefusal
   * in intent-base.ts), on a native contract. The runner then uses the
   * gate's own --base where the gate has it, and refuses with this reason
   * where it does not.
   */
  pathsRefusal?: string;
}

/** Which link of the chain broke. Carried into the report verbatim. */
export type PrepareStep =
  | 'spec'
  | 'base'
  /**
   * The repository holds a frozen contract at BOTH the canonical and the
   * legacy path, so which one the gate is about cannot be answered. Its own
   * step because it happens before anything is spawned and before a spec is
   * even looked for, and because the fix is in the repository rather than in
   * anything conductor did.
   */
  | 'contract-source'
  | 'import-spec'
  | 'write-contract'
  | 'freeze';

export type IntentPrepareResult =
  | { kind: 'ready'; preparation: IntentPreparation }
  /**
   * Nothing to check against: an advisory, never an exit code.
   *
   * Two reasons, and they are different facts about the same run.
   * `no-contract` is the ordinary state of a branch nobody has written a
   * spec for; `contract-waived` is somebody saying in the pull request body
   * that there is deliberately no spec for this one. Reporting the second as
   * the first tells a reviewer to go and write a spec that was already
   * decided against.
   */
  | {
      kind: 'skip';
      /**
       * `spec-ambiguous`: two or more specs matched the branch name equally,
       * so none was chosen. Its own reason because its remedy differs (a
       * spec exists; choose one) and because a tie that 0.10.0 silently
       * broke must not file itself under "nobody wrote one".
       */
      reason: 'no-contract' | 'contract-waived' | 'spec-ambiguous';
      detail: string;
      /** As on IntentPreparation: what this pull request proposes. */
      proposals?: string[];
      /** What the branch-name convention said, for the details bag. */
      selection?: SelectionMiss;
    }
  | { kind: 'failed'; step: PrepareStep; detail: string }
  /**
   * A preparation spawn was stopped at the intent gate's time limit (spawn
   * error ETIMEDOUT, checked before the status). Not `failed`: the caller
   * reports it as the timed-out could-not-run reason.
   */
  | { kind: 'timed-out'; step: 'import-spec' | 'freeze'; elapsedMs: number; signal: string | null };

export interface IntentPrepareOptions {
  repoRoot: string;
  /** The resolved intent-guard binary, or null when none is installed. */
  binary: ResolvedBinary | null;
  env: NodeJS.ProcessEnv;
  base?: string;
  spec?: string;
  /**
   * The trust base, on a pull-request run. The change set is measured from
   * it when no --base and no GITHUB_BASE_REF names another base.
   */
  trustBase?: string;
  /**
   * The intent gate's resolved time limit (`resolveTimeLimit` in
   * src/gate-runner.ts), given in full to each preparation spawn. REQUIRED,
   * with no fallback here, so the type checker holds the preparation to the
   * one resolver.
   */
  timeoutMs: number;
  /**
   * The directory the per-run temporary project is created under.
   *
   * Injected exactly like `env` and `pathValue` are, and for the same kind
   * of reason: the two tests that prove nothing is leaked count the
   * `conductor-intent-` directories either side of a run, and counting them
   * in the shared temporary directory made each of those tests depend on
   * what the other jest worker happened to be doing at that moment. Nothing
   * in production passes it, so a real run still uses the system temporary
   * directory. It cannot be steered with TMPDIR from a test either: node
   * reads that from the real process environment, and a jest test's
   * `process.env` is a copy that never reaches it.
   */
  tempRoot?: string;
  /**
   * Whether this run's policy hands the gate --no-require-frozen (issue 174).
   * Read from the policy the run is using, which on a run with a trust base
   * is the BASE's (`policyForRun` in src/cli.ts), so a pull request cannot
   * turn it on for itself. When true, a committed contract that is not
   * frozen is handed to the gate as the repository's own, where it would
   * otherwise be passed over: the gate accepts a draft in that mode, and
   * whether the draft passes is the gate's decision, not this file's.
   */
  draftAccepted?: boolean;
}

/**
 * Whether a contract on disk has been approved.
 *
 * `frozen_by: user` and nothing else, because that is the marker THE GATE
 * ITSELF reads. Accepting an `approval` block as an alternative was a guess
 * dressed up as tolerance: a real 1.2.1 freeze writes both, so the only
 * contracts the second test admitted were hand-edited or half-written ones,
 * and admitting those skipped the import and then let the gate block every
 * pull request with "exists but is not frozen by user" -- the exact failure
 * this function exists to prevent.
 *
 * A file that cannot be parsed is treated as not frozen, which sends the run
 * down the import path rather than handing the gate something it will reject.
 */
function contractIsFrozenAt(absolutePath: string): boolean {
  let text: string;
  try {
    text = readFileSync(absolutePath, 'utf8');
  } catch {
    return false;
  }
  return contractTextIsFrozen(text);
}

/** The same judgment as `contractIsFrozenAt`, on text already read (from a ref). */
function contractTextIsFrozen(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== 'object') {
    return false;
  }
  // BOTH halves, because both halves are the gate's own test
  // (`isContractFrozen`: frozen_by === "user" && approval != null), and its
  // comment says frozen_by alone, hand-set in YAML, is not enough. This
  // function reconstructs that judgment from the file rather than asking the
  // gate, so reconstructing only half of it means calling a contract frozen
  // that the gate will call unfrozen -- which skips the import and then
  // blocks the pull request on "exists but is not frozen by user" without
  // checking anything, the exact failure the surrounding rule exists to
  // prevent. A real freeze on either version writes both, so requiring both
  // excludes no contract either tool produced.
  const contract = parsed as { frozen_by?: unknown; approval?: unknown };
  return (
    contract.frozen_by === 'user' && contract.approval !== undefined && contract.approval !== null
  );
}

/**
 * Every state directory in this repository holding a FROZEN contract,
 * canonical first.
 *
 * Zero is the ordinary case for a repository that has not done the native
 * flow, one is the answer this exists to give, and two cannot reach here:
 * `stateDirsConflict` below has already refused that repository, on a rule
 * wider than this one.
 *
 * FROZEN is the test rather than EXISTS for the reason the single-path
 * version of this already recorded: an unfrozen contract is a draft somebody
 * left behind, and handing the gate one fails every pull request on "not
 * frozen by user" without checking anything.
 */
function frozenNativeContracts(repoRoot: string): string[] {
  return NATIVE_CONTRACT_PATHS.filter((relative) =>
    contractIsFrozenAt(path.join(repoRoot, relative))
  );
}

/**
 * The repository's own frozen contract, or null, for a run with no
 * preparation at all.
 *
 * The whole of `prepareIntent` only runs on a pull-request shaped run. A
 * plain `conductor run` against a repository that HAS a frozen contract still
 * judges against that contract -- the child resolves it from `--project .` --
 * but the umbrella recorded nothing about it, so both reports had to say
 * nothing and the SARIF fallback filed the gate's own results against the
 * policy file rather than against the contract they are actually about.
 *
 * Exported for that one caller. It is deliberately the same predicate the
 * preparation uses, FROZEN rather than present, so the two cannot disagree
 * about which file the gate will read.
 */
export function frozenNativeContractPath(repoRoot: string): string | null {
  return frozenNativeContracts(repoRoot)[0] ?? null;
}

/**
 * The first contract path holding a regular file, canonical first, whatever
 * it says. Consulted only when no frozen contract was found and the policy
 * hands the gate --no-require-frozen, so it is the draft the gate itself
 * would read from `--project .`. Nothing here judges the file: an unparseable
 * or half-written draft is the gate's to report.
 */
function draftNativeContract(repoRoot: string): string | null {
  return (
    NATIVE_CONTRACT_PATHS.find((relative) => {
      try {
        return statSync(path.join(repoRoot, relative)).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

/**
 * The repository's own contract as the gate will read it on a run with no
 * preparation, or null: the frozen one, else, when the policy hands the gate
 * --no-require-frozen, a committed draft. The same order as the preparation.
 */
export function nativeContractSource(
  repoRoot: string,
  draftAccepted: boolean
): Extract<ContractSource, { kind: 'native' }> | null {
  const frozen = frozenNativeContractPath(repoRoot);
  if (frozen !== null) {
    return { kind: 'native', path: frozen };
  }
  const draft = draftAccepted ? draftNativeContract(repoRoot) : null;
  return draft === null ? null : { kind: 'native', path: draft, unfrozen: true };
}

/**
 * The files only intent-guard writes into its state directory.
 *
 * Copied from the gate's own `holdsIntentGuardState`, because the rule below
 * has to be the gate's rule and not an approximation of it. A `.conductor`
 * holding none of these belongs to something else, and neither tool touches
 * it.
 */
const STATE_MARKERS = [
  'config.yaml',
  'intent-contract.yaml',
  'index.md',
  'drift-log.jsonl',
  'contracts',
];

function isDirectory(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A real directory, not a symlink to one.
 *
 * `ln -s .intent-guard .conductor` is the obvious workaround for a script
 * that still names the old path, and following it makes ONE directory look
 * like two: the legacy path would hold state, the canonical path would
 * exist, and the run would fail closed on a conflict that is not one. lstat
 * does not follow the link, so a symlink is simply not a legacy state
 * directory.
 *
 * THE ASYMMETRY WITH `isDirectory` ABOVE IS DELIBERATE AND IS THE GATE'S
 * OWN: the canonical side follows symlinks and the legacy side does not.
 * Making both sides lstat would be tidier and wrong, because a canonical
 * directory reached through a symlink is still a canonical directory that
 * intent-guard will read and write.
 */
function isRealDirectory(candidate: string): boolean {
  try {
    return lstatSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function holdsIntentGuardState(dir: string): boolean {
  if (!isRealDirectory(dir)) {
    return false;
  }
  return STATE_MARKERS.some((marker) => existsSync(path.join(dir, marker)));
}

/**
 * Whether this repository is in the state intent-guard 1.3.0 refuses to run
 * ANY command in.
 *
 * THIS MIRRORS THE GATE'S OWN CONFLICT RULE, deliberately and exactly
 * (`inspectStateDir` in the gate's state-dir.ts): the canonical directory
 * merely EXISTING, even empty, beside a legacy directory holding any state
 * marker, frozen or not. Both halves are wider than they look and both
 * matter.
 *
 * An earlier version of this file used a narrower rule -- both directories
 * holding a FROZEN contract -- on the reasoning that a stale unfrozen draft
 * beside a real contract has an obvious right answer and refusing would fail
 * pull requests over a file nobody had looked at in months. That reasoning
 * was about the wrong tool. The gate does not share it: in that exact state
 * `stateDir` throws and every intent-guard command exits 1. So the narrower
 * rule did not save those pull requests, it just moved where they broke --
 * conductor handed the gate a repository the gate refuses to run in, the
 * child exited non-zero with no JSON, and the run surfaced as
 * gate-output-unparseable with a message about the umbrella being out of
 * date. A guess about somebody else's tool is worth what the run that
 * checked it is worth, and this one had not been checked.
 */
function stateDirsConflict(repoRoot: string): boolean {
  return (
    isDirectory(path.join(repoRoot, STATE_DIR)) &&
    holdsIntentGuardState(path.join(repoRoot, LEGACY_STATE_DIR))
  );
}

/**
 * The contract file inside a prepared temporary project, canonical first, or
 * null when neither path holds one.
 *
 * EXISTS rather than FROZEN, unlike the repository-side lookup above, and the
 * difference is deliberate: this asks whether the freeze step left a file
 * where the gate will look for it, and reading `frozen_by` here would be the
 * umbrella double-checking a decision it just asked intent-guard to make.
 */
function frozenContractIn(projectDir: string): string | null {
  return (
    NATIVE_CONTRACT_PATHS.find((relative) => existsSync(path.join(projectDir, relative))) ?? null
  );
}

/**
 * The command line for one intent-guard subcommand.
 *
 * The resolved binary already carries `check` as its argument prefix, since
 * running the gate is what every other caller wants. The chain needs two
 * other subcommands off the same binary, so the trailing `check` is replaced.
 * A binary whose prefix does not end in `check` is one the candidate table
 * did not choose (the per-command `intent-guard-check`, or a `command:`
 * override with its own `args:`), and neither can run `import-spec` at all.
 */
function subcommand(
  binary: ResolvedBinary,
  name: string
): { command: string; argv: string[] } | null {
  const prefix = binary.argvPrefix;
  if (prefix[prefix.length - 1] !== 'check') {
    return null;
  }
  return { command: binary.command, argv: [...prefix.slice(0, -1), name] };
}

interface ChildResult {
  status: number | null;
  stdout: string;
  stderr: string;
  errorMessage: string | null;
  /** The spawn error's code (ETIMEDOUT for the time limit), or null. */
  errorCode: string | null;
  signal: string | null;
  elapsedMs: number;
}

function run(
  command: string,
  argv: string[],
  cwd: string,
  timeoutMs: number
): ChildResult {
  const started = Date.now();
  const child = spawnSync(command, argv, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    // The same pin as every other gate spawn. conductor cannot put it on
    // the command line of a git call this binary makes itself.
    env: gateChildEnv(process.env),
  });
  return {
    status: child.status,
    stdout: child.stdout ?? '',
    stderr: child.stderr ?? '',
    errorMessage: child.error === undefined ? null : child.error.message,
    errorCode:
      child.error === undefined ? null : ((child.error as NodeJS.ErrnoException).code ?? null),
    signal: child.signal ?? null,
    elapsedMs: Date.now() - started,
  };
}

/** A preparation spawn stopped at the limit, as a result; null for any other outcome. */
function timedOutStep(
  result: ChildResult,
  step: 'import-spec' | 'freeze'
): IntentPrepareResult | null {
  return result.errorCode === 'ETIMEDOUT'
    ? { kind: 'timed-out', step, elapsedMs: result.elapsedMs, signal: result.signal }
    : null;
}

/**
 * Everything the child complained with, trimmed and capped.
 *
 * THIS USED TO BE THE FIRST LINE, and that was a real defect rather than a
 * stylistic choice. The draft is written under the legacy directory name, so
 * intent-guard 1.3.0 prints "reading project state from .conductor/, renamed
 * to .intent-guard/ in 1.3.0" as line one of stderr on EVERY import-spec and
 * EVERY freeze in a prepared project. Taking line one therefore reported the
 * rename notice as the reason the step failed and discarded the sentence
 * saying what was actually wrong, on every failure, on the version this
 * release exists to support.
 *
 * The cap is the same one the gate-failed carry uses, and for the same
 * reason: this string ends up in an uploaded report, and a child that dumps
 * a stack must not grow it without a bound.
 */
function complaint(result: ChildResult): string {
  return summariseStderr(result.stderr.trim() === '' ? result.stdout : result.stderr) ?? '';
}

/** The short commit the contract is attributed to, or a placeholder. */
function shortHead(repoRoot: string): string {
  const child = runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
  const value = child.stdout.trim();
  return child.status === 0 && value !== '' ? value : 'an unknown commit';
}

export function prepareIntent(options: IntentPrepareOptions): IntentPrepareResult {
  if (options.trustBase !== undefined) {
    return prepareAgainstTrustBase(options, options.trustBase);
  }
  const { repoRoot, env } = options;

  // The contract source is decided FIRST, before the base ref is resolved. A
  // repository with no spec is never blocked by this gate, and that promise
  // has to hold on a shallow checkout too: resolving the base ref first would
  // turn a fetch-depth of 1 into exit 2 on a repository the gate was never
  // going to check anything in.
  const eventPath = env.GITHUB_EVENT_PATH;
  const prBody = eventPath === undefined ? null : prBodyFromEvent(eventPath);
  const branch = currentBranch(repoRoot, env);

  const discovery = discoverSpec({
    repoRoot,
    ...(options.spec === undefined ? {} : { spec: options.spec }),
    ...(prBody === null ? {} : { prBody }),
    ...(branch === null ? {} : { branch }),
  });

  if (discovery.kind === 'missing-flag') {
    return {
      kind: 'failed',
      step: 'spec',
      detail:
        `--spec named "${discovery.spec}", which is not in this repository. ` +
        'A spec asked for by name is never replaced by a discovered one.',
    };
  }

  if (discovery.kind === 'escaped') {
    return {
      kind: 'failed',
      step: 'spec',
      detail:
        `${discovery.path} resolves outside the repository (its directory is a symbolic link ` +
        'pointing out of the checkout), so it was not read, and nothing was checked by this ' +
        'gate. Replace the link with the directory itself, or name the spec with --spec.',
    };
  }

  // A repository holding both state directories stops the run before
  // anything else is decided, INCLUDING before --spec is honoured. The flag
  // would otherwise take the import path, which runs "import-spec --project ."
  // in this same repository, where intent-guard 1.3.0 fails closed on the
  // same conflict and reports it as an opaque non-zero exit from a
  // subcommand. One sentence naming both directories beats that, and it is
  // the same answer either way.
  if (stateDirsConflict(repoRoot)) {
    return { kind: 'failed', step: 'contract-source', detail: stateDirsConflictDetail() };
  }
  // Frozen first; a draft only when the policy hands the gate
  // --no-require-frozen, and then in the same place in the order a frozen
  // contract takes, because the gate run directly in that mode reads the
  // draft exactly as it would read a frozen one (issue 174).
  const nativeContract = nativeContractSource(repoRoot, options.draftAccepted === true);

  let source: ContractSource;
  if (discovery.kind === 'flag') {
    source = { kind: 'imported', spec: discovery.spec, plan: discovery.plan };
  } else if (nativeContract !== null) {
    source = nativeContract;
  } else if (discovery.kind === 'waived') {
    // BELOW the native check, and the order is the whole meaning of the
    // token: "Spec: none" says there is no spec to import, not that this
    // repository's own frozen contract should be ignored. Above the
    // convention, though, which discoverSpec has already settled: an
    // explicit statement beats an inferred one.
    return {
      kind: 'skip',
      reason: 'contract-waived',
      detail:
        'The pull request body waived the spec with a "Spec: none" line, so there was ' +
        `nothing to import and no ${contractWord(options)} ${NATIVE_CONTRACT_PATHS.join(' or ')} to fall ` +
        'back on.',
    };
  } else if (discovery.kind === 'none') {
    source = { kind: 'none' };
  } else if (discovery.kind === 'convention') {
    source = {
      kind: 'imported',
      spec: discovery.spec,
      plan: discovery.plan,
      match: { ...discovery.match, remedy: eventPath === undefined ? 'spec-flag' : 'pr-body' },
    };
  } else {
    source = { kind: 'imported', spec: discovery.spec, plan: discovery.plan };
  }

  if (source.kind === 'none') {
    return noSpecChosen(
      branch,
      discovery.kind === 'none' ? discovery.selection : undefined,
      `No ${contractWord(options)} ${NATIVE_CONTRACT_PATHS.join(' or ')} and no spec under ${SPEC_DIR} matching ` +
        `${branch === null ? 'this branch' : `branch "${branch}"`}. ` +
        'Name one with a "Spec: <path>" line in the pull request body, or pass --spec.',
      []
    );
  }

  // An accepted draft outranks a spec the pull request body named or the
  // branch name matched, exactly as a frozen contract does, and the report
  // says which spec was passed over (issue 174). `discovery` was already
  // made above, so the line costs nothing.
  const passedOver =
    source.kind === 'native' &&
    source.unfrozen === true &&
    (discovery.kind === 'pr-body' || discovery.kind === 'convention')
      ? passedOverSpecNote(discovery.spec, discovery.kind, source.path, null)
      : undefined;
  return finishPreparation(options, source, null, [], passedOver);
}

/**
 * "frozen" on a run that only takes a frozen contract, "intent contract at"
 * on one whose policy hands the gate --no-require-frozen: there an unfrozen
 * file at a contract path would have been used too, so "no frozen" would
 * describe a rule this run did not apply (issue 174).
 */
function contractWord(options: IntentPrepareOptions): string {
  return options.draftAccepted === true ? 'intent contract at' : 'frozen';
}

/**
 * The note for a spec this run would have imported had an accepted unfrozen
 * draft not come first (issue 174). `ref` is the trust base the spec and the
 * draft were both found on, or null on a run that read the working tree.
 */
function passedOverSpecNote(
  spec: string,
  how: 'pr-body' | 'convention',
  draft: string,
  ref: string | null
): string {
  const chosen =
    how === 'convention'
      ? 'matched to this branch by name'
      : 'named by the "Spec:" line in the pull request body';
  return ref === null
    ? `the spec ${spec} (${chosen}) was not used: this repository has an unfrozen intent ` +
        `contract (${draft}), and an unfrozen contract outranks a spec when the policy sets ` +
        'require-frozen: false.'
    : `the spec ${spec} on "${ref}" (${chosen}) was not used: "${ref}" has an unfrozen intent ` +
        `contract (${draft}), and an unfrozen contract on the base outranks a spec when the ` +
        'policy sets require-frozen: false.';
}

/**
 * Where an imported spec's bytes come from. Null: the working tree, as on
 * every run without a trust base. Otherwise the texts already read from the
 * trust base, written into the temporary project before the import, so the
 * importer never opens a file in the tree being judged.
 */
type ImportInput = { ref: string; specText: string; planText: string | null } | null;

/**
 * Everything after the contract source is decided: the change set, then for
 * an imported source the import-and-freeze chain. Shared by both preparations
 * so the change set and the chain cannot differ between them.
 */
function finishPreparation(
  options: IntentPrepareOptions,
  source: Exclude<ContractSource, { kind: 'none' }>,
  importInput: ImportInput,
  proposals: string[],
  note?: string
): IntentPrepareResult {
  const { repoRoot, env, timeoutMs } = options;

  const resolvedBase = resolveBaseRefInRepo(repoRoot, {
    ...(options.base === undefined ? {} : { base: options.base }),
    ...(options.trustBase === undefined ? {} : { trustBase: options.trustBase }),
    env,
  });
  if (!resolvedBase.ok) {
    return { kind: 'failed', step: 'base', detail: resolvedBase.detail };
  }
  const base = resolvedBase.base;

  let paths: string[] | null = null;
  let pathsRefusal: string | null = null;
  if (base !== null) {
    const changed = changedPathsSince(repoRoot, base.ref);
    if (!changed.ok) {
      return { kind: 'failed', step: 'base', detail: changed.detail };
    }
    pathsRefusal = pathsFlagRefusal(changed.paths);
    paths = orderForPathsFlag(changed.paths);
  }

  // An imported contract can only take the change set as --paths: its project
  // is a temporary directory, where the gate's own --base has no repository
  // to read. So a change set --paths cannot carry is refused here, with the
  // way to clear it. A native contract carries the reason on to the runner,
  // which knows the gate's version and uses the gate's own --base instead
  // where the gate has it.
  if (pathsRefusal !== null && source.kind === 'imported') {
    return {
      kind: 'failed',
      step: 'base',
      detail:
        `${pathsRefusal} The contract for this run is imported from a spec, so the change set ` +
        'can only be handed over as that list, and nothing was checked. To clear it, freeze ' +
        'the contract and commit it to the base branch (intent-guard import-spec, then ' +
        'freeze), and use intent-guard 1.8.1 or later, which then reads the change set from ' +
        'git itself.',
    };
  }

  const common = {
    baseRef: base === null ? null : base.ref,
    baseSource: base === null ? null : base.source,
    paths,
  };

  if (source.kind === 'native') {
    return {
      kind: 'ready',
      preparation: {
        ...common,
        contractSource: source,
        // The repository itself, spelled the way every other gate is spelled:
        // the child already runs with the repository root as its working
        // directory.
        projectDir: '.',
        cleanup: () => undefined,
        ...(proposals.length === 0 ? {} : { proposals }),
        ...(note === undefined ? {} : { note }),
        ...(pathsRefusal === null ? {} : { pathsRefusal }),
      },
    };
  }

  if (options.binary === null) {
    // Nothing to run the chain with. The caller reports the missing binary
    // through the ordinary gate-missing path, so this never becomes a second
    // way of saying the same thing.
    return {
      kind: 'failed',
      step: 'import-spec',
      detail: 'no intent-guard binary was resolved, so the spec could not be imported.',
    };
  }

  const importCommand = subcommand(options.binary, 'import-spec');
  if (importCommand === null) {
    return {
      kind: 'failed',
      step: 'import-spec',
      detail:
        `the resolved binary is ${options.binary.candidate}, which has no import-spec ` +
        'subcommand. Importing a spec needs the unified intent-guard binary.',
    };
  }

  // ON A RUN WITH A TRUST BASE the spec and plan were read from the base ref,
  // and the importer is pointed at copies of those bytes inside the temporary
  // project, with the temporary project as its --project and its working
  // directory. Nothing in the tree being judged is opened by the import, so
  // an edit the pull request makes to the spec is a proposal, not the
  // contract. Without a trust base the working tree is read, as before.
  const staged = importInput === null ? null : stageBaseCopies(options, source, importInput);
  if (staged !== null && staged.kind === 'failed') {
    return staged.result;
  }
  const stagedDir = staged === null ? null : staged.projectDir;
  const discard = (): void => {
    if (stagedDir !== null) {
      rmSync(stagedDir, { recursive: true, force: true });
    }
  };
  const readRoot = stagedDir ?? repoRoot;

  const importResult = run(
    importCommand.command,
    [
      ...importCommand.argv,
      '--project',
      stagedDir ?? '.',
      '--from',
      'superpowers',
      '--spec',
      path.join(readRoot, source.spec),
      ...(source.plan === null ? [] : ['--plan', path.join(readRoot, source.plan)]),
      '--dry-run',
    ],
    readRoot,
    timeoutMs
  );

  // The time limit first, before the status, as in the runner: a stopped
  // child's status is not an answer.
  const importStopped = timedOutStep(importResult, 'import-spec');
  if (importStopped !== null) {
    discard();
    return importStopped;
  }
  if (importResult.errorMessage !== null) {
    discard();
    return { kind: 'failed', step: 'import-spec', detail: importResult.errorMessage };
  }
  if (importResult.status !== 0) {
    discard();
    return {
      kind: 'failed',
      step: 'import-spec',
      detail: `import-spec exited ${importResult.status ?? -1}: ${complaint(importResult)}`,
    };
  }

  let contractYaml: string;
  try {
    const parsed = JSON.parse(importResult.stdout) as { contract_yaml?: unknown };
    if (typeof parsed.contract_yaml !== 'string' || parsed.contract_yaml === '') {
      discard();
      return {
        kind: 'failed',
        step: 'import-spec',
        detail: 'import-spec printed no contract_yaml, so there is nothing to freeze.',
      };
    }
    contractYaml = parsed.contract_yaml;
  } catch {
    discard();
    return {
      kind: 'failed',
      step: 'import-spec',
      detail: 'import-spec printed something that is not JSON, so no draft could be read.',
    };
  }

  const projectDir =
    stagedDir ?? mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), TEMP_PREFIX));
  const cleanup = (): void => {
    rmSync(projectDir, { recursive: true, force: true });
  };

  try {
    // The DRAFT goes to the legacy path, which is the one both versions can
    // find. A 1.2.x intent-guard reads only that directory; a 1.3.0 one reads
    // it as the legacy fallback and renames it to the canonical name on its
    // first write, which the freeze below is. Writing the canonical name
    // instead would work on 1.3.0 and leave 1.2.x freezing an empty project.
    // This is a temporary directory the umbrella made two lines ago, so
    // writing the old name here is not a migration anybody has to live with.
    mkdirSync(path.join(projectDir, path.dirname(LEGACY_NATIVE_CONTRACT_PATH)), {
      recursive: true,
    });
    writeFileSync(path.join(projectDir, LEGACY_NATIVE_CONTRACT_PATH), contractYaml);
  } catch (err) {
    cleanup();
    return {
      kind: 'failed',
      step: 'write-contract',
      detail: `the drafted contract could not be written: ${(err as Error).message}`,
    };
  }

  const freezeCommand = subcommand(options.binary, 'freeze');
  if (freezeCommand === null) {
    cleanup();
    return { kind: 'failed', step: 'freeze', detail: 'no freeze subcommand on this binary.' };
  }

  const freezeResult = run(
    freezeCommand.command,
    [
      ...freezeCommand.argv,
      '--project',
      projectDir,
      '--approved-by',
      // Says what approved it and against which commit, so the approval is
      // never mistaken for a person's. The spec path is repository-relative,
      // because this string ends up in a contract and a machine path in a
      // contract is exactly what intent-guard's own docs warn about. On a
      // trust-base run the commit named is the base's, which is where the
      // spec was read from.
      `conductor: ${source.spec} at ${importInput === null ? shortHead(repoRoot) : shortCommit(repoRoot, importInput.ref)}`,
      '--yes',
      '--json',
    ],
    readRoot,
    timeoutMs
  );

  const freezeStopped = timedOutStep(freezeResult, 'freeze');
  if (freezeStopped !== null) {
    cleanup();
    return freezeStopped;
  }
  if (freezeResult.errorMessage !== null || freezeResult.status !== 0) {
    cleanup();
    return {
      kind: 'failed',
      step: 'freeze',
      detail:
        freezeResult.errorMessage ??
        `freeze exited ${freezeResult.status ?? -1}: ${complaint(freezeResult)}`,
    };
  }

  // Exit 0 is not proof there is a contract to hand the gate. freeze writes
  // through intent-guard's own state directory, so a 1.3.0 build has just
  // renamed the directory this function created and a 1.2.x one has not, and
  // the whole point of this release is that the umbrella cannot assume which.
  // Looking for the file, canonical first, turns "the gate found no contract
  // in a directory conductor prepared" into a named preparation failure here
  // rather than a confusing verdict from the gate three steps later.
  if (frozenContractIn(projectDir) === null) {
    cleanup();
    return {
      kind: 'failed',
      step: 'freeze',
      detail:
        'freeze reported success but left no contract in the prepared project: neither ' +
        `${NATIVE_CONTRACT_PATHS.join(' nor ')} is there. That is a version of ` +
        'intent-guard writing its state somewhere this umbrella does not know about.',
    };
  }

  return {
    kind: 'ready',
    preparation: {
      ...common,
      contractSource: source,
      projectDir,
      cleanup,
      ...(proposals.length === 0 ? {} : { proposals }),
    },
  };
}

/** The short commit a ref resolves to, or a placeholder. */
function shortCommit(repoRoot: string, ref: string): string {
  if (ref.startsWith('-')) {
    return 'an unknown commit';
  }
  const child = runGit(repoRoot, ['rev-parse', '--short', '--verify', '--quiet', `${ref}^{commit}`]);
  const value = child.stdout.trim();
  return child.status === 0 && value !== '' ? value : 'an unknown commit';
}

/**
 * A temporary project holding the base ref's copies of the spec and plan at
 * their repository-relative paths, ready for the importer. The paths were
 * checked to be plain relative paths before they were read, so every write
 * lands inside the directory made here.
 */
function stageBaseCopies(
  options: IntentPrepareOptions,
  source: { spec: string; plan: string | null },
  input: NonNullable<ImportInput>
): { kind: 'ok'; projectDir: string } | { kind: 'failed'; result: IntentPrepareResult } {
  const projectDir = mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), TEMP_PREFIX));
  const copies: Array<[string, string]> = [[source.spec, input.specText]];
  if (source.plan !== null && input.planText !== null) {
    copies.push([source.plan, input.planText]);
  }
  try {
    for (const [relative, text] of copies) {
      const target = path.join(projectDir, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  } catch (err) {
    rmSync(projectDir, { recursive: true, force: true });
    return {
      kind: 'failed',
      result: {
        kind: 'failed',
        step: 'import-spec',
        detail: `the base copy of the spec could not be staged for import: ${(err as Error).message}`,
      },
    };
  }
  return { kind: 'ok', projectDir };
}

/** The refusal sentence for a repository holding both state directories. */
function stateDirsConflictDetail(): string {
  return (
    `this repository has both ${STATE_DIR}/ and a ${LEGACY_STATE_DIR}/ holding ` +
    `intent-guard state. ${LEGACY_STATE_DIR}/ is the pre-1.3 name for ${STATE_DIR}/, and ` +
    'intent-guard reads one state directory and never merges two, so it refuses every ' +
    `command here rather than guessing. Move ${LEGACY_STATE_DIR}/ aside, or move what ` +
    `is still needed out of it into ${STATE_DIR}/, and re-run. Nothing was checked by ` +
    'this gate.'
  );
}

/** Whether a repository-relative path is plain: not absolute, no "." or ".." segment. */
function isPlainRelative(relative: string): boolean {
  if (relative === '' || path.posix.isAbsolute(relative)) {
    return false;
  }
  return relative.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** A user-given path, repository-relative and with forward slashes. */
function toRepoRelative(repoRoot: string, candidate: string): string {
  const relative = path.isAbsolute(candidate)
    ? path.relative(repoRoot, candidate)
    : path.normalize(candidate);
  return relative.split(path.sep).join('/');
}

type FrozenAtRef =
  | { kind: 'none' }
  | { kind: 'frozen'; path: string }
  /** A file at a contract path that is not frozen; only when drafts are accepted. */
  | { kind: 'draft'; path: string }
  | { kind: 'error'; path: string; detail: string };

/**
 * The frozen contract at a ref, canonical path first, by the same predicate
 * the working-tree lookup uses. A path git cannot read as a regular file (a
 * symlink, a directory, a submodule, a missing blob) is an ERROR, never "no
 * contract": a base contract that could not be read must not let the pull
 * request decide what it is judged against.
 */
function frozenContractAtRef(repoRoot: string, ref: string, draftAccepted: boolean): FrozenAtRef {
  let draft: string | null = null;
  for (const relative of NATIVE_CONTRACT_PATHS) {
    const read = readFileAtRef(repoRoot, ref, relative);
    if (read.kind === 'error') {
      return { kind: 'error', path: relative, detail: read.detail };
    }
    if (read.kind === 'file' && contractTextIsFrozen(read.text)) {
      return { kind: 'frozen', path: relative };
    }
    if (read.kind === 'file' && draft === null) {
      draft = relative;
    }
  }
  // A draft ON THE REF, never on the head, and only when the policy this run
  // took from the same ref hands the gate --no-require-frozen (issue 174).
  // A frozen contract at either path still outranks it.
  return draftAccepted && draft !== null ? { kind: 'draft', path: draft } : { kind: 'none' };
}

/** Markdown files directly under `dir` at a ref, sorted. */
function markdownFilesAtRef(
  repoRoot: string,
  ref: string,
  dir: string
): { ok: true; names: string[] } | { ok: false; detail: string } {
  if (ref.startsWith('-')) {
    return { ok: false, detail: `refusing "${ref}": it starts with "-"` };
  }
  const child = runGit(repoRoot, ['ls-tree', '-z', ref, '--', `./${dir}/`]);
  if (child.error !== undefined || child.status !== 0) {
    return { ok: false, detail: `cannot list ${dir} at "${ref}": ${gitComplaint(child)}` };
  }
  const names: string[] = [];
  for (const entry of child.stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) {
      continue;
    }
    const [mode, type] = entry.slice(0, tab).split(' ');
    const name = entry.slice(tab + 1);
    if (
      type === 'blob' &&
      (mode === '100644' || mode === '100755') &&
      path.posix.dirname(name) === dir &&
      /\.md$/i.test(name)
    ) {
      names.push(path.posix.basename(name));
    }
  }
  return { ok: true, names: names.sort() };
}

type SpecAtRef =
  | {
      kind: 'found';
      spec: string;
      specText: string;
      plan: string | null;
      planText: string | null;
      /** Set when the branch-name convention chose the spec. */
      match?: ConventionMatch;
    }
  | { kind: 'waived' }
  /**
   * Nothing on the base. `flagOnHead` is a --spec path only the head carries;
   * `selection` is what the convention said about the base's specs, when a
   * branch was available.
   */
  | { kind: 'none'; flagOnHead: string | null; selection?: SelectionMiss }
  | { kind: 'failed'; detail: string };

/** The plan for a spec at a ref: equal stem, newest name, or null. */
function planAtRef(
  repoRoot: string,
  ref: string,
  spec: string
): { ok: true; plan: string | null; planText: string | null } | { ok: false; detail: string } {
  const listed = markdownFilesAtRef(repoRoot, ref, PLAN_DIR);
  if (!listed.ok) {
    return listed;
  }
  const stem = normalizeStem(path.posix.basename(spec));
  const matches = listed.names.filter((name) => normalizeStem(name) === stem);
  const newest = matches[matches.length - 1];
  if (newest === undefined) {
    return { ok: true, plan: null, planText: null };
  }
  const plan = `${PLAN_DIR}/${newest}`;
  const read = readFileAtRef(repoRoot, ref, plan);
  if (read.kind !== 'file') {
    return {
      ok: false,
      detail: read.kind === 'error' ? read.detail : `${plan} was listed at "${ref}" but not found`,
    };
  }
  return { ok: true, plan, planText: read.text };
}

/**
 * The spec for this run, found AT THE TRUST BASE by the same three sources
 * and the same order as `discoverSpec` uses on the working tree: --spec, a
 * "Spec:" line in the pull request body (or its waiver), then the branch-name
 * convention. Every byte comes from the ref. A read git could not make is a
 * failure, never "no spec".
 */
function discoverSpecAtRef(
  repoRoot: string,
  ref: string,
  inputs: { spec?: string; prBody: string | null; branch: string | null }
): SpecAtRef {
  const found = (spec: string, specText: string, match?: ConventionMatch): SpecAtRef => {
    const plan = planAtRef(repoRoot, ref, spec);
    if (!plan.ok) {
      return { kind: 'failed', detail: plan.detail };
    }
    return {
      kind: 'found',
      spec,
      specText,
      plan: plan.plan,
      planText: plan.planText,
      ...(match === undefined ? {} : { match }),
    };
  };

  if (inputs.spec !== undefined) {
    const relative = toRepoRelative(repoRoot, inputs.spec);
    if (!isPlainRelative(relative)) {
      return {
        kind: 'failed',
        detail:
          `--spec names "${inputs.spec}", which is not a path inside the repository. On a run ` +
          `with a trust base the spec is read from "${ref}", so it has to be a file the base ` +
          'branch carries: commit it there, or name it by its path inside the repository.',
      };
    }
    const read = readFileAtRef(repoRoot, ref, relative);
    if (read.kind === 'error') {
      return { kind: 'failed', detail: read.detail };
    }
    if (read.kind === 'file') {
      return found(relative, read.text);
    }
    return { kind: 'none', flagOnHead: relative };
  }

  if (inputs.prBody !== null) {
    const named = specFromPrBody(inputs.prBody);
    if (named === SPEC_WAIVER_TOKEN) {
      return { kind: 'waived' };
    }
    if (named !== null) {
      const relative = toRepoRelative(repoRoot, named);
      // An unusable Spec: line falls through to the convention, exactly as
      // on the working tree: a typo in a pull request description must not
      // be able to fail a build.
      if (isPlainRelative(relative)) {
        const read = readFileAtRef(repoRoot, ref, relative);
        if (read.kind === 'error') {
          return { kind: 'failed', detail: read.detail };
        }
        if (read.kind === 'file') {
          return found(relative, read.text);
        }
      }
    }
  }

  if (inputs.branch !== null) {
    const listed = markdownFilesAtRef(repoRoot, ref, SPEC_DIR);
    if (!listed.ok) {
      return { kind: 'failed', detail: listed.detail };
    }
    // The same selector as the working tree, over the names listed AT THE
    // BASE: a head branch name only ever chooses among the base's specs.
    const selection = selectByBranch(listed.names, inputs.branch);
    if (selection.kind === 'none') {
      return {
        kind: 'none',
        flagOnHead: null,
        selection: { why: selection.why, tied: selection.tied, legacy: selection.legacy },
      };
    }
    const relative = `${SPEC_DIR}/${selection.name}`;
    const read = readFileAtRef(repoRoot, ref, relative);
    if (read.kind !== 'file') {
      return {
        kind: 'failed',
        detail: read.kind === 'error' ? read.detail : `${relative} was listed at "${ref}" but not found`,
      };
    }
    return found(relative, read.text, matchOf(selection));
  }

  return { kind: 'none', flagOnHead: null };
}

/**
 * One line per file the head carries at a contract path the base has no
 * contract this run would use at. With `draftAccepted`, which is the BASE
 * policy's require-frozen: false, the line says what is true under that
 * setting: the file governs pull requests as soon as it is on the base
 * branch, frozen or not (issue 174).
 */
function headContractProposals(repoRoot: string, ref: string, draftAccepted: boolean): string[] {
  return NATIVE_CONTRACT_PATHS.filter(
    (relative) => readFileAtRef(repoRoot, 'HEAD', relative).kind !== 'absent'
  ).map((relative) =>
    draftAccepted
      ? `${relative} is in this pull request, and "${ref}" carries no intent contract: it is a ` +
        `proposal on this run, and because the policy on "${ref}" sets require-frozen: false, ` +
        'pull requests are judged against it as soon as it is on the base branch, without ' +
        'being frozen.'
      : `${relative} is in this pull request, and "${ref}" carries no frozen intent contract: it ` +
        'is a proposal, and pull requests are judged against it once it is frozen on the base branch.'
  );
}

/**
 * The note for a spec on the trust base that an accepted unfrozen draft on
 * the same ref was used instead of, or undefined (issue 174). The spec is
 * looked for the way the run would have looked for it, from the base, with
 * no --spec (that flag has its own note).
 *
 * It only ever adds a line to the report. The contract is already decided
 * when this runs, so a lookup that fails, or throws, says nothing: it must
 * not turn a run the gate can judge into could-not-run.
 */
function passedOverSpecAtBase(
  options: IntentPrepareOptions,
  trustBase: string,
  draft: string
): string | undefined {
  try {
    const eventPath = options.env.GITHUB_EVENT_PATH;
    const atBase = discoverSpecAtRef(options.repoRoot, trustBase, {
      prBody: eventPath === undefined ? null : prBodyFromEvent(eventPath),
      branch: currentBranch(options.repoRoot, options.env),
    });
    return atBase.kind === 'found'
      ? passedOverSpecNote(
          atBase.spec,
          atBase.match === undefined ? 'pr-body' : 'convention',
          draft,
          trustBase
        )
      : undefined;
  } catch {
    return undefined;
  }
}

/** One line per imported file (spec, plan) whose head copy differs from the base copy. */
function importedFileProposals(
  repoRoot: string,
  ref: string,
  files: Array<{ path: string; baseText: string }>
): string[] {
  const lines: string[] = [];
  for (const file of files) {
    const head = readFileAtRef(repoRoot, 'HEAD', file.path);
    if (head.kind === 'file' && head.text === file.baseText) {
      continue;
    }
    const what =
      head.kind === 'absent' ? 'is removed in this pull request' : 'changed in this pull request';
    lines.push(
      `${file.path} ${what}; the copy on "${ref}" was imported, and the change takes effect once ` +
        'it is on the base branch.'
    );
  }
  return lines;
}

/**
 * The intent gate's preparation on a run with a trust base.
 *
 * THE CONTRACT DECISION IS MADE FROM THE BASE ONLY. Whether a frozen contract
 * governs this pull request is a control decision, and the head is the tree
 * under judgment, so nothing the head carries is consulted for it:
 *
 *  - The base has a frozen contract: it is used, native, and the gate is
 *    handed the trust base. That outranks --spec, a "Spec:" line and the
 *    convention. A pull request that edits or deletes the contract is judged
 *    against the base's copy, and the gate itself reports the change.
 *  - The base has an unfrozen contract and the run's policy, which on this
 *    path is the base's own, hands the gate --no-require-frozen: the same,
 *    with the draft (issue 174). A head that only sets require-frozen: false
 *    on its own policy file does not reach here.
 *  - The base has none: nothing on the head may become the contract. A spec
 *    on the base (found the usual way, read from the base) is imported from
 *    its base copy. Otherwise the gate is skipped with "no contract on the
 *    base". A contract or spec the head adds is reported as a proposal, so
 *    first adoption merges, and is judged from the next pull request on.
 *  - A base contract that cannot be read is could-not-run.
 */
function prepareAgainstTrustBase(options: IntentPrepareOptions, trustBase: string): IntentPrepareResult {
  const { repoRoot, env } = options;

  // Mirrors the gate's own refusal on the tree it is about to run in, so it
  // reads that tree, like the gate.
  if (stateDirsConflict(repoRoot)) {
    return { kind: 'failed', step: 'contract-source', detail: stateDirsConflictDetail() };
  }

  const baseContract = frozenContractAtRef(repoRoot, trustBase, options.draftAccepted === true);
  if (baseContract.kind === 'error') {
    return {
      kind: 'failed',
      step: 'contract-source',
      detail:
        `${baseContract.detail}. Whether a frozen intent contract governs this pull request is ` +
        `decided from "${trustBase}" alone, and it could not be read there, so nothing was ` +
        `checked by this gate. ${unreadableBaseRemedy(baseContract.path)}`,
    };
  }
  if (baseContract.kind === 'frozen' || baseContract.kind === 'draft') {
    // Said in one line, so the person who passed --spec learns which
    // contract the report is about and why.
    const which = baseContract.kind === 'frozen' ? 'a frozen' : 'an unfrozen';
    const note =
      options.spec !== undefined
        ? `the spec named by --spec (${options.spec}) was not used: "${trustBase}" has ${which} ` +
          `intent contract (${baseContract.path}), and ${which} contract on the base outranks --spec` +
          (baseContract.kind === 'frozen' ? '.' : ' when the policy sets require-frozen: false.')
        : // With no --spec, a spec the base carries for this branch is what an
          // accepted draft was used instead of, and the report names it too.
          baseContract.kind === 'draft'
          ? passedOverSpecAtBase(options, trustBase, baseContract.path)
          : undefined;
    return finishPreparation(
      options,
      baseContract.kind === 'frozen'
        ? { kind: 'native', path: baseContract.path }
        : { kind: 'native', path: baseContract.path, unfrozen: true },
      null,
      [],
      note
    );
  }

  const proposals = headContractProposals(repoRoot, trustBase, options.draftAccepted === true);
  const eventPath = env.GITHUB_EVENT_PATH;
  const prBody = eventPath === undefined ? null : prBodyFromEvent(eventPath);
  const branch = currentBranch(repoRoot, env);
  const atBase = discoverSpecAtRef(repoRoot, trustBase, {
    ...(options.spec === undefined ? {} : { spec: options.spec }),
    prBody,
    branch,
  });

  if (atBase.kind === 'failed') {
    return { kind: 'failed', step: 'spec', detail: atBase.detail };
  }
  if (atBase.kind === 'waived') {
    return {
      kind: 'skip',
      reason: 'contract-waived',
      detail:
        'The pull request body waived the spec with a "Spec: none" line, so there was nothing ' +
        `to import, and "${trustBase}" carries no ${contractWord(options)} ${NATIVE_CONTRACT_PATHS.join(' or ')} ` +
        'to fall back on.',
      ...(proposals.length === 0 ? {} : { proposals }),
    };
  }
  if (atBase.kind === 'found') {
    const files = [{ path: atBase.spec, baseText: atBase.specText }];
    if (atBase.plan !== null && atBase.planText !== null) {
      files.push({ path: atBase.plan, baseText: atBase.planText });
    }
    proposals.push(...importedFileProposals(repoRoot, trustBase, files));
    return finishPreparation(
      options,
      {
        kind: 'imported',
        spec: atBase.spec,
        plan: atBase.plan,
        ref: trustBase,
        ...(atBase.match === undefined
          ? {}
          : { match: { ...atBase.match, remedy: eventPath === undefined ? 'spec-flag' : 'pr-body' } }),
      },
      { ref: trustBase, specText: atBase.specText, planText: atBase.planText },
      proposals
    );
  }

  // The base carries SEVERAL specs the branch name matches equally. Saying
  // the base has no spec for the branch would be false, so this returns
  // before the head-spec proposal below: no spec is proposed when the base
  // already has candidates. The proposals already collected are kept.
  if (atBase.selection?.why === 'ambiguous') {
    return noSpecChosen(branch, atBase.selection, '', proposals, trustBase);
  }

  // Nothing on the base. A spec the head carries is a proposal, and a --spec
  // that names a file neither side has is still reported as missing.
  const onHead = discoverSpec({
    repoRoot,
    ...(options.spec === undefined ? {} : { spec: options.spec }),
    ...(prBody === null ? {} : { prBody }),
    ...(branch === null ? {} : { branch }),
  });
  if (options.spec !== undefined && onHead.kind === 'missing-flag') {
    return {
      kind: 'failed',
      step: 'spec',
      detail:
        `--spec named "${onHead.spec}", which is neither on "${trustBase}" nor in this pull ` +
        'request. A spec asked for by name is never replaced by a discovered one.',
    };
  }
  const headSpec =
    atBase.flagOnHead ??
    (onHead.kind === 'flag' || onHead.kind === 'pr-body' || onHead.kind === 'convention'
      ? onHead.spec
      : null);
  if (headSpec !== null) {
    proposals.push(
      `${headSpec} is a spec in this pull request but not on "${trustBase}": it is a proposal, ` +
        'and pull requests are judged against it once it is on the base branch.'
    );
  }
  return noSpecChosen(
    branch,
    atBase.selection,
    `No contract on the base: "${trustBase}" has no ` +
      `${options.draftAccepted === true ? 'intent' : 'frozen'} contract or spec for ` +
      `${branch === null ? 'this branch' : `branch "${branch}"`}. See ` +
      'https://github.com/vaultcompasshq/conductor/blob/main/docs/intent-at-a-pull-request.md',
    proposals,
    trustBase
  );
}
