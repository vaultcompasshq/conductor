// One run across every enabled gate.

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { type Finding, compareFindings } from './envelope.js';
import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK, composeExitCode, gateExitBlocks } from './exit-codes.js';
import { type ExistingFindings, collectExistingFindings } from './existing-findings.js';
import {
  type GateOutcome,
  type RunGateOptions,
  cleanOutputLine,
  expectedVersionBeforePreparation,
  gateProgramRefused,
  preparationFailed,
  preparationTimedOut,
  refuseHeadControlledBinary,
  resolveTimeLimit,
  runGate,
} from './gate-runner.js';
import { resolveBaseRef } from './intent-base.js';
import type { SelectionMiss } from './intent-spec.js';
import {
  type ContractSource,
  type IntentPreparation,
  nativeContractSource,
  prepareIntent,
} from './intent-prepare.js';
import type { GatePolicy, GateRole, GateStage, Policy, Product } from './policy.js';
import { GATE_ROLES, enabledGates, renderOptionFlags, runsAtStage } from './policy.js';
import { profileFor } from './products.js';
import { ResolveError, resolveGateBinary } from './resolve.js';
import { POLICY_PROPOSAL_LINE } from './trust-base.js';
import type { PolicyKeyChange } from './policy-diff.js';
import { policyChangeLine } from './policy-diff.js';

/**
 * An enabled gate the stage filter held back.
 *
 * Recorded rather than dropped. A gate that is switched on and did not run
 * has to be visible somewhere, or a run at `commit` reads exactly like a
 * run that checked everything, which is the confusion this whole family
 * exists to prevent. It is deliberately NOT a GateOutcome: no binary was
 * looked for, nothing was spawned, and there is no exit code to report.
 */
export interface DeferredGate {
  role: GateRole;
  product: Product;
  /** The earliest stage at which this gate will run. */
  stage: GateStage;
}

/**
 * A gate `--gate` left out of this run.
 *
 * Recorded for the same reason a deferred gate is, and it is deliberately the
 * same shape minus the stage: there is no stage at which this one comes back,
 * only another command line. A gate switched on in the policy file that did
 * not run has to be visible somewhere, or a `--gate secrets` run reads exactly
 * like a run that checked the whole policy. It is NOT a GateOutcome for the
 * same reason DeferredGate is not: no binary was looked for, nothing was
 * spawned, and there is no exit code to report.
 */
export interface ExcludedGate {
  role: GateRole;
  product: Product;
}

/**
 * An enabled gate skipped because the head tree equals the trust base's tree
 * (issue #69).
 *
 * Only reachable when `RunTrustBase.treeUnchanged` is true, which itself only
 * happens on the one accepted equal-tree shape (see trust-base.ts): a merge
 * commit whose first parent is the base. In that shape a tree-reading gate
 * has nothing to judge that the base ref did not already judge, so it is
 * recorded here rather than run, exactly the way DeferredGate and
 * ExcludedGate record a gate that did not run rather than reporting it as
 * clean. NOT a GateOutcome, for the same reason those two are not one: no
 * binary was looked for, nothing was spawned, and there is no exit code to
 * report.
 */
export interface TreeUnchangedGate {
  role: GateRole;
  product: Product;
}

/**
 * An enabled gate that had nothing to check.
 *
 * Two things produce this today, both of them an intent gate with no frozen
 * contract: a branch with no spec to import (`no-contract`), and a pull
 * request body that waived the spec with a `Spec: none` line
 * (`contract-waived`). Neither is a deferred gate (nobody asked for a
 * different stage), neither is a could-not-run (nothing broke), and neither
 * must ever reach the exit code, enforced or not. A branch that has no spec
 * is a branch this gate has no opinion about, and turning that into a failed
 * build is how a gate gets switched off repository-wide.
 *
 * The reason is carried rather than flattened because the two ask different
 * things of a reader: one wants a spec written, the other says a person
 * already decided there is none. It is also the second half of the
 * notification id in the SARIF log.
 */
export interface SkippedGate {
  role: GateRole;
  product: Product;
  /**
   * `spec-ambiguous` is the third: two or more specs matched the branch name
   * equally, so the convention chose none. Advisory exactly like the other
   * two, and for the same reason.
   */
  reason: 'no-contract' | 'contract-waived' | 'spec-ambiguous';
  detail: string;
  /** What the branch-name convention said, for the SARIF details bag. */
  selection?: SelectionMiss;
}

/**
 * One control input this pull request proposes to change.
 *
 * A statement about CONFIGURATION, never a finding. It carries no severity,
 * no fingerprint and no blocking flag, it is not in `findings`, and nothing
 * here reaches the exit code: a pull request is allowed to propose changing
 * the rules, and the whole of the mechanism is that the proposal does not
 * take effect for the run that carries it. What it must do is be VISIBLE, so
 * a reviewer meets "this pull request also proposes to loosen the gate" as
 * one sentence beside the verdict.
 *
 * `line` is the sentence the gate that owns the control input wrote, carried
 * verbatim. The umbrella writes only its own, about its own policy file.
 */
export interface ControlProposal {
  /** The gate that raised it, or the umbrella for its own policy file. */
  product: Product | 'conductor';
  /** The role that gate fills, or null for the umbrella's own. */
  role: GateRole | null;
  line: string;
}

/**
 * Pull-request mode as the whole run saw it.
 *
 * `policyChanged` is decided in one place, before any gate runs, by comparing
 * the policy file at the base ref with the one at the head commit. It is
 * reported and never acted on: the base ref's policy is the one that ran.
 */
export interface RunTrustBase extends BaseTipForDisplay {
  /** The ref the umbrella took its own policy from. */
  ref: string;
  /** Whether the head commit's own policy file differs from that one. */
  policyChanged: boolean;
  /**
   * The keys that differ, when `policyChanged` is true: one entry per key,
   * computed from the parsed base and head files before any CLI override.
   * Empty or absent on a changed policy means no effective key differs (a
   * default spelled out, or the YAML reordered), and the report falls back to
   * the one-line POLICY_PROPOSAL_LINE. A head whose keys are not known is not
   * an empty list: it is the single not-known entry.
   */
  policyChanges?: PolicyKeyChange[];
  /**
   * Why this ref could not be used at all, or null when it was.
   *
   * A SEPARATE FIELD RATHER THAN AN ABSENT `trustBase`, and it is load-bearing
   * in both renderers. A refusal is the worst outcome this tool has -- nothing
   * was checked, on a run that was supposed to be the gate -- and it has to be
   * the first thing a reader meets rather than something inferred from an exit
   * code. Both reports used to work the number of gates out first, and an
   * inventory naming no gate (every gate `enabled: false` in the head's file,
   * or a head file that will not parse) then printed "no gate ran because none
   * is enabled" in text and `{"runs": []}` in SARIF, with the refusal sentence
   * nowhere. That is reachable on the DEFAULT actions/checkout, which fetches
   * depth 1 and so carries no base ref.
   */
  refusal: string | null;
  /**
   * Whether HEAD's tree is byte-identical to this ref's tree, on a run that
   * was not refused (issue #69).
   *
   * OPTIONAL, and read as false wherever absent, rather than a required
   * field: most `RunTrustBase` values in this codebase's own tests are built
   * by hand for a run where the trees plainly differ, and a required field
   * would be a mechanical edit to every one of them for a fact that is false
   * in all of them. The one place this is actually computed is `policyForRun`
   * in cli.ts, which calls `headTreeEqualsBase` (trust-base.ts) right after
   * `refuseTrustBaseRef` returns null, on the one shape that check accepts
   * despite an identical tree. `runAll` reads it to decide which enabled
   * gates run: every gate whose profile says `readsHistory` runs as usual,
   * and every other enabled gate is recorded in `RunResult.treeUnchanged`
   * instead of being spawned.
   */
  treeUnchanged?: boolean;
  /**
   * True on the refusal for a pull-request job that gave no trust base at
   * all (GITHUB_ACTIONS and GITHUB_BASE_REF set, no --trust-base). `ref` is
   * then empty, and the reports say no trust base was given and no rules
   * were read, rather than naming a ref.
   */
  notGiven?: boolean;
  /**
   * Set when this run's policy is the one the pull request ADDS, because the
   * trust base has none (issue 101): `enabled`, `stage` and `enforce` from
   * the HEAD blob, everything else the product default. Only
   * `src/cli.ts#policyForRun` sets it, and only after
   * `src/adoption-proposal.ts#refuseAdoptionProposal` returned null. Every
   * pull-request protection still keys on the trust base being present, not
   * on this. What this changes is the exit code (`asProposal`) and the words.
   */
  proposal?: { reason: 'no-policy-on-base' };
  /**
   * True on a refusal where neither the trust base nor HEAD has a policy
   * file: the workflow is there and nothing can be checked until a policy
   * is. The reports add one fixed line saying so.
   */
  noPolicy?: boolean;
  /**
   * True when the trust base has a policy and HEAD has no policy file: this
   * pull request deletes it. The run is the ordinary one under the base's
   * rules; the reports add one fixed line saying what merging it does.
   */
  policyRemoved?: boolean;
}

/**
 * A gate the policy file declares with `enabled: false`. Listed so an adopter
 * sees what is off; it is not a GateOutcome, nothing was looked for or run.
 */
export interface DisabledGate {
  role: GateRole;
  product: Product;
}

export interface RunResult {
  schemaVersion: 1;
  generatedAt: string;
  gates: GateOutcome[];
  /**
   * Gates the policy file declares with `enabled: false`. A gate the --gate
   * flag left out is in `excluded` instead. Absent counts as none.
   */
  disabled?: DisabledGate[];
  /** Enabled gates the requested stage held back. Empty with no --stage. */
  deferred: DeferredGate[];
  /** Enabled gates that ran at this stage and found nothing to check. */
  skipped: SkippedGate[];
  /** Gates the --gate flag left out. Empty with no --gate. */
  excluded: ExcludedGate[];
  /**
   * Enabled gates skipped because the head tree equals the trust base's tree
   * (issue #69). Always empty outside that one shape.
   */
  treeUnchanged: TreeUnchangedGate[];
  /**
   * Every finding, flat across products, ordered blocking-first. Which gate
   * produced a finding is IN the finding rather than in the structure, so a
   * consumer reads one list instead of three.
   */
  findings: Finding[];
  /** Present only on a pull-request run; null means ordinary mode. */
  trustBase: RunTrustBase | null;
  /**
   * Every control input this pull request proposes to change, the umbrella's
   * own policy file first and then each gate's, in gate order. Empty outside
   * pull-request mode, and empty inside it when nothing was proposed.
   */
  proposals: ControlProposal[];
  summary: {
    blocking: number;
    byProduct: Record<string, number>;
    bySeverity: Record<string, number>;
  };
  exitCode: number;
  /**
   * Facts for the "existing findings" message: present only on a run with no
   * trust base where the history or vulnerabilities gate blocked. WORDS ONLY:
   * computed after `exitCode` and `summary` are fixed, read by the text
   * report, and never read back by anything that decides a verdict.
   */
  existingFindings?: ExistingFindings;
  /**
   * The preview under the proposed rules: the roles whose `enabled` or
   * `stage` the pull request changes, run once more under those keys. It
   * decides nothing: computed after every field above is fixed, and never
   * read back by any of them. Absent, not empty, when the run was not asked
   * for one.
   */
  preview?: RunPreview;
}

/** The whole preview's hard deadline (spec 5.2, finding 2). */
export const PREVIEW_BUDGET_MS = 300_000;

/** A preview role that did not run, and why: the run's --stage, enabled: false, or --gate. */
export interface PreviewSkipped {
  role: GateRole;
  product: Product;
  reason: 'stage' | 'disabled' | 'excluded';
}

/** What the preview under the proposed rules did. */
export interface RunPreview {
  gates: GateOutcome[];
  /** Every preview finding, ordered as the primary run's are. */
  findings: Finding[];
  skipped: PreviewSkipped[];
  /** The intent role, when enabled: the preview never prepares it (finding 9). */
  deferred: GateRole[];
  /** The gate reached with no budget left, and every gate after it. */
  overBudget: GateRole[];
  /** The preview threw: its message, cleaned and cut to 200 characters. */
  threw: string | null;
}

export interface RunOptions {
  repoRoot: string;
  /**
   * A test hook: replaces the collection of the existing-findings facts, so a
   * test can inject a throw or switch the collection off. No CLI path sets it.
   */
  existingFindingsCollector?: (
    outcomes: readonly GateOutcome[],
    repoRoot: string
  ) => ExistingFindings | null;
  staged: boolean;
  pathValue: string;
  /**
   * A test hook: every gate's time limit, outranking the policy. No CLI path
   * sets it; `resolveTimeLimit` (src/gate-runner.ts) decides the limit.
   */
  timeoutMs?: number;
  /**
   * Which stopping point this run is. Absent means every enabled gate runs,
   * which is what v0.1 did and what a bare `conductor run` still does.
   */
  stage?: GateStage;
  /** The ref to measure the intent gate's change set against. */
  base?: string;
  /** An explicit spec for the intent gate, outranking every other source. */
  spec?: string;
  /**
   * Pull-request mode. The policy this run was handed was ALREADY read from
   * this ref by the caller: `runAll` does not read it, because the policy has
   * to be parsed before there is a run to configure. What this carries is the
   * ref, so it can be passed down to every child that can take it, and the
   * one fact the caller established while reading it.
   */
  trustBase?: RunTrustBase;
  /**
   * The environment the pull-request defaults are read from.
   *
   * Injected rather than read off `process`, exactly like `pathValue`, and it
   * defaults to EMPTY rather than to `process.env`. A run is then a function
   * of its arguments: without this, running this package's own suite inside a
   * pull request build would put every gate into the pull-request flow,
   * because Actions sets GITHUB_BASE_REF for the whole job.
   */
  env?: NodeJS.ProcessEnv;
  /** Injected in tests so a run's output is comparable between runs. */
  now?: () => Date;
  /**
   * Where the intent gate's per-run temporary project is created. Injected
   * in tests so the one that counts leaked directories counts its own and
   * not another jest worker's; nothing in production passes it. See
   * IntentPrepareOptions.tempRoot.
   */
  tempRoot?: string;
  /**
   * The preview under the proposed rules, run after the primary result is
   * fixed. Its policy is built by the caller (`previewPolicy`, which takes
   * only `enabled`, `stage` and `enforce` from the head). Absent means no
   * preview, which is every run without --preview.
   */
  preview?: { policy: Policy };
  /** A test hook: the preview's clock. No CLI path sets it; absent is Date.now. */
  previewClock?: () => number;
}

/**
 * Whether this run is the pull-request shaped one.
 *
 * The whole intent-at-pull-request flow engages on a trust base, a resolved
 * base ref or an explicit `--spec`, and on nothing else. Without one of
 * those, the intent gate keeps exactly the command line v0.1 gave it: a
 * developer running `conductor run` on their own machine has not asked for a
 * contract to be imported, and importing one anyway would change what a
 * local run means without anybody having written that down.
 *
 * A TRUST BASE ALWAYS MAKES THE RUN PULL-REQUEST SHAPED, with or without a
 * base ref or GITHUB_BASE_REF (merge_group, workflow_dispatch and any CLI
 * run that passes --trust-base alone). A run with a trust base is always
 * judged as a pull request against that base: the change set is measured
 * from it.
 */
function isPullRequestShaped(options: RunOptions, env: NodeJS.ProcessEnv): boolean {
  if (options.spec !== undefined || options.trustBase !== undefined) {
    return true;
  }
  return resolveBaseRef({ ...(options.base === undefined ? {} : { base: options.base }), env }) !== null;
}

/**
 * The intent-guard binary, or null when there is none to prepare with.
 *
 * SAME SKIP AS runGate's, and it is not decoration: preparation SPAWNS this
 * binary, before runGate has looked at anything. Resolving it out of
 * node_modules on a pull-request run would execute a program the head chose,
 * three times, before the program check the boundary rests on had run once.
 */
function intentBinary(gate: GatePolicy, options: RunOptions) {
  try {
    return resolveGateBinary(gate, options.repoRoot, options.pathValue, {
      skipNodeModules: options.trustBase !== undefined,
    });
  } catch (err) {
    // A ResolveError means the policy named a command that is not there.
    // runGate reports that properly; preparation just has nothing to run.
    if (err instanceof ResolveError) {
      return null;
    }
    return null;
  }
}

/**
 * The three lists a stage filter and a `--gate` flag produce between them.
 *
 * Factored out because the trust-base refusal below needs the same partition:
 * a run that could not read its policy from the base ref still has to report
 * the gates it did not run and the stage each of them sits at, or the report
 * of the most serious failure this tool has is thinner than the report of an
 * ordinary one.
 */
function partitionGates(
  policy: Policy,
  requested: GateStage | undefined
): { gates: GatePolicy[]; deferred: DeferredGate[]; excluded: ExcludedGate[] } {
  const enabled = enabledGates(policy);

  // Partitioned before anything is spawned, and before any binary is even
  // looked for: a gate that will not run at this stage must not be able to
  // fail the run by being uninstalled here. An intent gate that lives only
  // on the CI image is the ordinary case, not an error.
  const gates =
    requested === undefined ? enabled : enabled.filter((gate) => runsAtStage(gate.stage, requested));
  const deferred: DeferredGate[] =
    requested === undefined
      ? []
      : enabled
          .filter((gate) => !runsAtStage(gate.stage, requested))
          .map((gate) => ({ role: gate.role, product: gate.product, stage: gate.stage }));

  // Read off the policy rather than off the enabled list, because these gates
  // are exactly the ones the override took out of it. In role order, so a
  // report's ordering never depends on the order the flags were typed.
  const excluded: ExcludedGate[] = GATE_ROLES.map((role) => policy.gates[role])
    .filter((gate): gate is GatePolicy => gate !== undefined && gate.excludedByCli)
    .map((gate) => ({ role: gate.role, product: gate.product }));

  return { gates, deferred, excluded };
}

/** Declared in the policy file with enabled: false, in role order. */
function disabledGates(policy: Policy): DisabledGate[] {
  return GATE_ROLES.map((role) => policy.gates[role])
    .filter((gate): gate is GatePolicy => gate !== undefined && !gate.enabled && !gate.excludedByCli)
    .map((gate) => ({ role: gate.role, product: gate.product }));
}

/**
 * How the could-not-run detail of every gate of a refused run starts. The
 * per-gate summary line (src/output-text.ts, gateSummaryLine) reads it to say
 * "trust base refused" from the outcome alone. Wording only: a gate carrying
 * it is could-not-run either way.
 */
export const TRUST_BASE_REFUSED_DETAIL = 'the trust base could not be used: ';

/**
 * The run that never happened, because the trust base could not be judged
 * against.
 *
 * EVERY ENABLED GATE IS COULD-NOT-RUN, which is the fail-closed half of
 * pull-request mode. A base ref that will not resolve is not a reason to fall
 * back to the head's policy: falling back to the head is the behaviour this
 * release removes, and it would be reachable by anybody who could make the
 * base ref unfetchable.
 *
 * TWO THINGS HERE ARE DELIBERATELY NOT READ OFF THE POLICY, and both are the
 * point rather than shortcuts. The policy handed in is the HEAD's, used only
 * as an inventory so the report can name the gates that did not run; it
 * cannot be trusted, so:
 *
 *  - Every synthesized outcome is ENFORCED, whatever the file says. The
 *    `enforce` flag is itself a control input, and the file it lives in is
 *    the one that could not be read from the base. A head policy setting
 *    `enforce: false` everywhere must not be able to turn this into exit 0.
 *  - The exit code is written here rather than composed. A head policy
 *    enabling NO gate at all would otherwise compose to 0 over an empty list,
 *    which would report a run that checked nothing as a clean one.
 */
export function refusedTrustBase(
  policy: Policy,
  ref: string,
  detail: string,
  options: { stage?: GateStage; now?: () => Date; notGiven?: boolean; noPolicy?: boolean }
): RunResult {
  const { gates, deferred, excluded } = partitionGates(policy, options.stage);
  const outcomes = gates.map((gate) =>
    preparationFailed({ ...gate, enforce: true }, `${TRUST_BASE_REFUSED_DETAIL}${detail}`)
  );
  const findings = outcomes.flatMap((outcome) => outcome.findings).sort(compareFindings);

  const byProduct: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  for (const finding of findings) {
    byProduct[finding.product] = (byProduct[finding.product] ?? 0) + 1;
    bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
  }

  return {
    schemaVersion: 1,
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
    gates: outcomes,
    deferred,
    skipped: [],
    excluded,
    // Always empty here: the equal-tree exception only ever applies to a run
    // that was NOT refused, and this whole function is the refused path.
    treeUnchanged: [],
    findings,
    // policyChanged is unknowable: the base side of the comparison is the
    // thing that could not be read. False rather than a third state, because
    // no proposal is reported on a run where nothing was judged. The refusal
    // itself is carried, and it is what both renderers lead with.
    trustBase: {
      ref,
      policyChanged: false,
      refusal: detail,
      ...(options.notGiven === true ? { notGiven: true } : {}),
      ...(options.noPolicy === true ? { noPolicy: true } : {}),
    },
    proposals: [],
    summary: {
      blocking: findings.filter((finding) => finding.blocking).length,
      byProduct,
      bySeverity,
    },
    exitCode: EXIT_COULD_NOT_RUN,
  };
}

/**
 * Every proposed control change, the umbrella's own policy first.
 *
 * The umbrella's line comes first because it is the one that decides what the
 * others even are: a pull request that rewrites `.guardrails.yaml` is
 * proposing to change which gates run at all, and reading that after a gate's
 * own contract line would bury it.
 */
function collectProposals(
  outcomes: GateOutcome[],
  trustBase: RunTrustBase | undefined,
  /**
   * The intent gate's own control files this pull request adds or changes,
   * observed while preparing it from the base ref (a contract or spec the
   * base does not carry yet, an edit to the imported spec). They arrive here
   * whether the gate then ran or was skipped.
   */
  preparation: ControlProposal[] = []
): ControlProposal[] {
  const proposals: ControlProposal[] = [];
  if (trustBase?.policyChanged === true) {
    const changes = trustBase.policyChanges ?? [];
    // On a proposal the list holds only the keys that were NOT applied
    // (src/cli.ts#policyForRun). Empty then means every key the head wrote
    // was applied, and there is no unapplied change to announce.
    if (changes.length === 0 && trustBase.proposal === undefined) {
      proposals.push({ product: 'conductor', role: null, line: POLICY_PROPOSAL_LINE });
    }
    for (const change of changes) {
      proposals.push({ product: 'conductor', role: null, line: policyChangeLine(change) });
    }
  }
  proposals.push(...preparation);
  for (const outcome of outcomes) {
    for (const line of outcome.trustBase?.proposals ?? []) {
      proposals.push({ product: outcome.product, role: outcome.role, line });
    }
  }
  return proposals;
}

/**
 * The `intentContract` option for a run with no preparation, or nothing.
 *
 * A small helper rather than an inline conditional because the spread at the
 * call site is already three lines, and because "nothing" has to be an empty
 * object rather than an undefined property: the option is optional and
 * `exactOptionalPropertyTypes` refuses an explicit undefined.
 */
function nativeContractOption(
  repoRoot: string,
  gate: GatePolicy
): { intentContract?: Extract<ContractSource, { kind: 'native' }> } {
  const contract = nativeContractSource(repoRoot, draftAccepted(gate));
  return contract === null ? {} : { intentContract: contract };
}

/**
 * Whether this run hands the intent gate --no-require-frozen (issue 174).
 *
 * Read off the argument the gate is actually given, from the policy this run
 * uses, not off one spelling of the key: `require-frozen: false` and
 * `no-require-frozen: true` both render that flag. On a run with a trust base
 * `gate` comes from the BASE's policy (`policyForRun` in src/cli.ts), so a
 * pull request that sets the key on its own head changes nothing here.
 *
 * The umbrella decides nothing about the contract with it: it only stops
 * passing over a committed draft that the gate, so told, would score.
 */
export function draftAccepted(gate: GatePolicy): boolean {
  return (
    gate.product === 'intent-guard' &&
    renderOptionFlags(gate.options, gate.product).includes('--no-require-frozen')
  );
}

/**
 * Splits the gates a stage and a --gate flag left in two: the ones this run
 * actually spawns, and the ones it records as tree-unchanged instead
 * (issue #69).
 *
 * A no-op, returning `gates` unchanged with an empty second list, whenever
 * `treeUnchanged` is not true -- which is every run outside the one accepted
 * equal-tree shape (`headTreeEqualsBase`, called from `policyForRun` in
 * cli.ts right after `refuseTrustBaseRef` returns null). Inside that shape a
 * tree-reading gate has nothing to judge that the base ref did not already
 * judge, so only the gates whose profile says `readsHistory` -- gitleaks
 * today, see src/products.ts -- are kept to run with their ordinary
 * arguments; gitleaks already gets `--log-opts <base>..HEAD`
 * (src/gate-runner.ts, gateArgs), which is the range that still holds
 * whatever was committed and backed out.
 */
function splitOnTreeUnchanged(
  gates: GatePolicy[],
  trustBase: RunTrustBase | undefined
): { toRun: GatePolicy[]; treeUnchanged: TreeUnchangedGate[] } {
  if (trustBase?.treeUnchanged !== true) {
    return { toRun: gates, treeUnchanged: [] };
  }
  const toRun: GatePolicy[] = [];
  const treeUnchanged: TreeUnchangedGate[] = [];
  for (const gate of gates) {
    if (profileFor(gate.product).readsHistory) {
      toRun.push(gate);
    } else {
      treeUnchanged.push({ role: gate.role, product: gate.product });
    }
  }
  return { toRun, treeUnchanged };
}

/**
 * The environment variables the Action sets to say which version of each
 * family gate it pinned. Since 0.13.0 a control input, in ONE DIRECTION
 * ONLY: a gate that reports another version, or none, is could-not-run
 * (runGate, and for the intent gate also before its preparation, below), and
 * nothing else reads them. They can add a could-not-run and
 * never clear a gate or drop a finding, so a run that sets them wrongly fails
 * closed and a run without them is the plain run it always was. Resolution
 * is unchanged.
 */
const EXPECTED_VERSION_ENV: Partial<Record<Product, string>> = {
  'dep-guard': 'CONDUCTOR_EXPECTED_DEP_GUARD_VERSION',
  'vault-guard': 'CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION',
  'intent-guard': 'CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION',
};

/** The `expectedVersion` option for one gate, or nothing. Exact versions only. */
function expectedVersionOption(product: Product, env: NodeJS.ProcessEnv): { expectedVersion?: string } {
  const name = EXPECTED_VERSION_ENV[product];
  const value = name === undefined ? undefined : env[name];
  return value !== undefined && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value)
    ? { expectedVersion: value }
    : {};
}

/**
 * The runGate options every gate of a run gets, the preview's included: the
 * preview runs a gate with exactly these, plus its own `preview`.
 */
function gateRunOptions(gate: GatePolicy, options: RunOptions, env: NodeJS.ProcessEnv): RunGateOptions {
  return {
    repoRoot: options.repoRoot,
    staged: options.staged,
    pathValue: options.pathValue,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...expectedVersionOption(gate.product, env),
    // Offered to every child. runGate decides which ones take it: a gate
    // below its pull-request-mode minimum is could-not-run, and a gate it is
    // withheld from carries the reason on the outcome. NEVER left out of the
    // preview: every pull-request protection keys off it (spec 5.2, finding 1).
    ...(options.trustBase === undefined ? {} : { trustBase: options.trustBase.ref }),
    // Where an external gate's working directory goes (its report file, its
    // config from the base ref). The runner removes what it makes.
    ...(options.tempRoot === undefined ? {} : { tempRoot: options.tempRoot }),
  };
}

/**
 * Runs `work`, and turns any throw into `fallback(message)`, the message
 * cleaned for a log line and cut to 200 characters. Never rethrows: nothing
 * the preview does may reach the verdict, and a throw would (spec 5.2,
 * finding 3).
 */
export function guardPreview<T>(work: () => T, fallback: (message: string) => T): T {
  try {
    return work();
  } catch (err) {
    let raw: string;
    try {
      raw = err instanceof Error ? err.message : String(err);
    } catch {
      raw = 'an error that could not be described';
    }
    return fallback(cleanOutputLine(raw).slice(0, 200));
  }
}

/**
 * The preview under the proposed rules: each role of `policy` run once more,
 * with the primary run's own options, trust base included, under one hard
 * deadline. The intent role is deferred and never prepared.
 */
export function runPreview(policy: Policy, options: RunOptions): RunPreview {
  const clock = options.previewClock ?? Date.now;
  const start = clock();
  const deadline = start + PREVIEW_BUDGET_MS;
  const env = options.env ?? {};

  const skipped: PreviewSkipped[] = [];
  const deferred: GateRole[] = [];
  const toRun: GatePolicy[] = [];
  for (const role of GATE_ROLES) {
    const gate = policy.gates[role];
    if (gate === undefined) continue;
    if (gate.excludedByCli) {
      skipped.push({ role, product: gate.product, reason: 'excluded' });
    } else if (!gate.enabled) {
      skipped.push({ role, product: gate.product, reason: 'disabled' });
    } else if (role === 'intent') {
      // BEFORE the loop, and it never enters it: prepareIntent spawns the
      // intent program (spec 5.2, finding 9).
      deferred.push(role);
    } else if (options.stage !== undefined && !runsAtStage(gate.stage, options.stage)) {
      skipped.push({ role, product: gate.product, reason: 'stage' });
    } else {
      toRun.push(gate);
    }
  }

  const gates: GateOutcome[] = [];
  const overBudget: GateRole[] = [];
  const cacheDir = mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'conductor-preview-'));
  try {
    for (const [index, gate] of toRun.entries()) {
      if (deadline - clock() <= 0) {
        overBudget.push(...toRun.slice(index).map((later) => later.role));
        break;
      }
      gates.push(runGate(gate, { ...gateRunOptions(gate, options, env), preview: { deadline, clock, cacheDir } }));
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }

  return {
    gates,
    findings: gates.flatMap((outcome) => outcome.findings).sort(compareFindings),
    skipped,
    deferred,
    overBudget,
    threw: null,
  };
}

export function runAll(policy: Policy, options: RunOptions): RunResult {
  const { gates: partitioned, deferred, excluded } = partitionGates(policy, options.stage);
  const { toRun: gates, treeUnchanged } = splitOnTreeUnchanged(partitioned, options.trustBase);

  const env = options.env ?? {};
  const skipped: SkippedGate[] = [];
  const preparationProposals: ControlProposal[] = [];
  const cleanups: Array<() => void> = [];

  // Sequential, not concurrent. Three Node process starts is real overhead
  // in a pre-commit hook and running them at once would hide most of it,
  // but interleaved stderr from three gates is unreadable exactly when a
  // commit has just been refused, and v0.1's job is to be legible. This is
  // the obvious thing to revisit with a measurement rather than a guess.
  const outcomes: GateOutcome[] = [];
  try {
    for (const gate of gates) {
      let intent: IntentPreparation | undefined;

      if (gate.role === 'intent' && isPullRequestShaped(options, env)) {
        const binary = intentBinary(gate, options);
        // A gate with no binary is left to runGate, which raises the
        // umbrella's own gate-missing finding. Reporting the same absence
        // twice, once as a failed preparation and once as a missing gate,
        // would read as two problems where there is one.
        if (binary !== null) {
          // BEFORE ANYTHING IS SPAWNED, and that ordering is the whole of it.
          // runGate makes this check for every other gate and makes it first;
          // for this one the preparation gets there earlier and runs the gate
          // three times, so the check has to be made here as well or the
          // boundary begins after the program the pull request chose has
          // already run. Same builder as runGate's, so the enforce override
          // cannot drift between the two places that produce this outcome.
          const trustBaseRef = options.trustBase?.ref;
          if (trustBaseRef !== undefined) {
            const refusal = refuseHeadControlledBinary(options.repoRoot, trustBaseRef, binary);
            if (refusal !== null) {
              outcomes.push(gateProgramRefused(gate, trustBaseRef, refusal, binary));
              continue;
            }
          }

          // THEN THE EXPECTED VERSION, still before the preparation spawns
          // anything (residual 3, 2026-10-20). A failed or timed-out
          // preparation ends this gate below, before runGate's own version
          // check, so an off-pin build whose import-spec failed on a run with
          // no trust base and enforce: false read as an unenforced
          // preparation-failed, exit 0, instead of version-skew, exit 2. Same
          // probe and same builder as runGate's. No expectation, no change.
          const expected = expectedVersionOption(gate.product, env).expectedVersion;
          if (expected !== undefined) {
            const notExpected = expectedVersionBeforePreparation(gate, binary, {
              repoRoot: options.repoRoot,
              expectedVersion: expected,
              ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
              ...(trustBaseRef === undefined ? {} : { trustBase: trustBaseRef }),
            });
            if (notExpected !== null) {
              outcomes.push(notExpected);
              continue;
            }
          }

          const intentLimit = resolveTimeLimit(gate, options.timeoutMs);
          const prepared = prepareIntent({
            repoRoot: options.repoRoot,
            binary,
            env,
            ...(options.base === undefined ? {} : { base: options.base }),
            ...(options.spec === undefined ? {} : { spec: options.spec }),
            // The same resolver runGate uses, so the preparation spawns and
            // the gate's own spawns cannot disagree about its limit; each
            // preparation spawn gets the full limit.
            timeoutMs: intentLimit.ms,
            ...(options.tempRoot === undefined ? {} : { tempRoot: options.tempRoot }),
            ...(trustBaseRef === undefined ? {} : { trustBase: trustBaseRef }),
            draftAccepted: draftAccepted(gate),
          });

          const proposed =
            prepared.kind === 'skip'
              ? prepared.proposals
              : prepared.kind === 'ready'
                ? prepared.preparation.proposals
                : undefined;
          for (const line of proposed ?? []) {
            preparationProposals.push({ product: gate.product, role: gate.role, line });
          }

          if (prepared.kind === 'skip') {
            skipped.push({
              role: gate.role,
              product: gate.product,
              reason: prepared.reason,
              detail: prepared.detail,
              ...(prepared.selection === undefined ? {} : { selection: prepared.selection }),
            });
            continue;
          }
          if (prepared.kind === 'timed-out') {
            outcomes.push(
              preparationTimedOut(
                // The same enforce rule as a failed preparation, below.
                trustBaseRef === undefined ? gate : { ...gate, enforce: true },
                {
                  step: prepared.step,
                  elapsedMs: prepared.elapsedMs,
                  signal: prepared.signal,
                  limit: intentLimit,
                  ...(trustBaseRef === undefined ? {} : { trustBase: trustBaseRef }),
                }
              )
            );
            continue;
          }
          if (prepared.kind === 'failed') {
            outcomes.push(
              preparationFailed(
                // ENFORCED under a trust base, by the same argument as
                // `refusedTrustBase` below: `enforce` is itself a control
                // input, this gate produced no findings for it to be a
                // decision about, and a pull-request run where the intent
                // gate could not be prepared is one where nothing judged the
                // intent. Reading the flag here let a base policy with
                // enforce: false report the failure and still exit 0.
                trustBaseRef === undefined ? gate : { ...gate, enforce: true },
                `the intent gate could not be prepared at the ${prepared.step} step: ${prepared.detail}`
              )
            );
            continue;
          }
          intent = prepared.preparation;
          cleanups.push(prepared.preparation.cleanup);
        }
      }

      outcomes.push(
        runGate(gate, {
          ...gateRunOptions(gate, options, env),
          ...(intent === undefined ? {} : { intent }),
          // For a run with no preparation: which contract the child will read
          // out of the repository itself. Looked up only for the gate it is
          // about, so no other gate pays for the two stat calls.
          ...(intent !== undefined || gate.role !== 'intent'
            ? {}
            : nativeContractOption(options.repoRoot, gate)),
        })
      );
    }
  } finally {
    // Once every gate has run, and whatever happened while they did. runGate
    // is total and nothing in the loop is expected to throw, which is exactly
    // why the try is worth two lines: the cost of being wrong about that is
    // one leaked directory per pull request on a shared CI runner, with
    // nothing in any report pointing at the cause.
    for (const cleanup of cleanups) {
      cleanup();
    }
  }

  const findings = outcomes.flatMap((outcome) => outcome.findings).sort(compareFindings);

  const byProduct: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  for (const finding of findings) {
    byProduct[finding.product] = (byProduct[finding.product] ?? 0) + 1;
    bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
  }

  const exitCode = composeExitCode(
    outcomes.map((outcome) => ({
      couldNotRun: outcome.couldNotRun,
      exitBlocks: gateExitBlocks(outcome),
      hasBlockingFinding: outcome.findings.some((finding) => finding.blocking),
      enforce: outcome.enforce,
    }))
  );
  const summary = {
    blocking: findings.filter((finding) => finding.blocking).length,
    byProduct,
    bySeverity,
  };
  const proposals = collectProposals(outcomes, options.trustBase, preparationProposals);
  // Words only, and never on a pull-request run: counted after the exit code
  // is fixed, so nothing it reads can move it.
  // Only on a blocked run (exit 1 as composed); a could-not-run run says that.
  // Guarded like the preview: a throw here is no section, never exit 2 and
  // never a lost report.
  const existing =
    options.trustBase === undefined && exitCode === EXIT_BLOCKED
      ? guardPreview(
          () => (options.existingFindingsCollector ?? collectExistingFindings)(outcomes, options.repoRoot),
          () => null
        )
      : null;
  // Before the preview too, so a preview of up to 300 s cannot move it.
  const generatedAt = (options.now?.() ?? new Date()).toISOString();

  // LAST, after outcomes, findings, summary, exitCode and proposals are
  // fixed, and nothing above reads it. Inside the throw wrapper, so a throw
  // here is one line in the report and never exit 2 (spec 5.2, finding 3).
  const previewPolicy = options.preview?.policy;
  const preview =
    previewPolicy === undefined
      ? undefined
      : guardPreview(
          () => runPreview(previewPolicy, options),
          (message): RunPreview => ({
            gates: [],
            findings: [],
            skipped: [],
            deferred: [],
            overBudget: [],
            threw: message,
          })
        );

  return {
    schemaVersion: 1,
    generatedAt,
    gates: outcomes,
    // Absent rather than empty when nothing is disabled, so a run with every
    // gate on serialises exactly as it did before this field existed.
    ...(disabledGates(policy).length === 0 ? {} : { disabled: disabledGates(policy) }),
    deferred,
    skipped,
    excluded,
    treeUnchanged,
    findings,
    trustBase: options.trustBase ?? null,
    proposals,
    summary,
    exitCode,
    ...(existing === null ? {} : { existingFindings: existing }),
    ...(preview === undefined ? {} : { preview }),
  };
}

/**
 * Whether this run's policy was the one the pull request adds (issue 101).
 * A fact about where the rules came from, whatever the run then exited with.
 */
export function ranProposedPolicy(result: RunResult): boolean {
  return result.trustBase?.proposal !== undefined && (result.trustBase.refusal ?? null) === null;
}

/**
 * Whether this run is a PROPOSAL OUTCOME: it ran the policy the pull request
 * adds, and exits 0 because nothing on the base could have been enforced.
 * False for a run of a proposed policy in which an enforced gate could not
 * run: that one is could-not-run, exit 2, like any other.
 */
export function isProposal(result: RunResult): boolean {
  return ranProposedPolicy(result) && result.exitCode === EXIT_OK;
}

/**
 * THE ONE PLACE A PROPOSAL'S EXIT CODE IS WRITTEN, applied by the CLI to the
 * result of `runAll` on a run of the policy a pull request adds, exactly as
 * `refusedTrustBase` writes its own.
 *
 * Two answers and no third:
 *
 *  - 2 when any gate the proposed policy ENFORCES could not run (ruled
 *    2026-11-10). A setup fault is what a red check is for, the adoption
 *    pull request is the cheapest place to fix it, and a named gate under a
 *    green check is in practice a silent pass. `composeExitCode` already
 *    said 2 for this; it is kept, never softened. Anything `runAll` returned
 *    that is not 0 or 1 is kept as could-not-run too.
 *  - 0 otherwise, whatever the gates found. The base has no policy, so
 *    nothing here could have been enforced, and a blocking finding is
 *    reported as what WOULD block once the policy is on the base branch.
 *
 * A gate with enforce: false that could not run does not change the code,
 * as on every other run. Throws when handed a run that was not marked as a
 * proposed policy, or was refused: turning any other run's exit code into 0
 * is exactly what this must never do.
 */
export function asProposal(result: RunResult): RunResult {
  if (!ranProposedPolicy(result)) {
    throw new Error('asProposal was handed a run that is not a run of a proposed policy');
  }
  const couldNotRun =
    (result.exitCode !== EXIT_OK && result.exitCode !== EXIT_BLOCKED) ||
    result.gates.some((gate) => gate.enforce && gate.couldNotRun !== null);
  return { ...result, exitCode: couldNotRun ? EXIT_COULD_NOT_RUN : EXIT_OK };
}

/** The part of a trust base only the reports read. */
interface BaseTipForDisplay {
  /**
   * The base branch's tip, when the Action moved this trust base past it
   * (`withMovedBaseTip`, trust-base.ts). Printed by the reports and read by
   * nothing else.
   */
  baseTip?: string;
}
