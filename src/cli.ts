#!/usr/bin/env node
// The umbrella's command-line entry point: "init" and "run", and "doctor",
// which reports installed and published versions and is the only command in
// which conductor itself makes a network request (src/doctor.ts, loaded
// inside its own action). The gates a run starts make their own.
//
// Nothing here decides anything. init.ts decides what to write, run.ts
// decides what to run, exit-codes.ts decides the exit code, and this file
// parses arguments and prints. That split is what lets every one of those
// decisions be tested without a subprocess.

import { Command, CommanderError } from 'commander';
import {
  appendFileSync,
  closeSync,
  constants as fsConstants,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXIT_BLOCKED, EXIT_COULD_NOT_RUN, EXIT_OK } from './exit-codes.js';
import {
  absolutePathEntries,
  createGitShim,
  insideDotGit,
  pinGitOutside,
  pinnedGitInside,
  realPathInside,
  removeGitShim,
  repositoryInFiles,
  repositoryInFilesMessage,
  runGit,
  tempInsideTreeMessage,
  workTreeAbove,
} from './git.js';
import {
  applyInit,
  inactiveHookNotice,
  planInit,
  renderInitHuman,
  renderRevertHuman,
  revertInit,
} from './init.js';
import { uncheckedCommitNotice } from './init-commit-check.js';
import { renderSarif } from './output-sarif.js';
import {
  findingLogLines,
  gateLogLines,
  pathFallbackLogLines,
  jobLogSummary,
  previewLogLines,
  proposalLogLines,
  renderText,
  verdictToken,
  NO_POLICY_LINE,
  versionSkewAnnotations,
  versionSkewSummaryLines,
  versionSkewWarnings,
} from './output-text.js';
import {
  GATE_ROLES,
  GATE_STAGES,
  MissingPolicyError,
  POLICY_FILE_NAME,
  PolicyError,
  applyCliOverrides,
  loadPolicy,
  parsePolicy,
} from './policy.js';
import type { CliOverrides, GateRole, GateStage, Policy } from './policy.js';
import { refuseAdoptionProposal } from './adoption-proposal.js';
import { escapeNonAscii, oneLine, summaryField } from './escape.js';
import { diffPolicies, previewPolicy, previewRoles } from './policy-diff.js';
import { asProposal, refusedTrustBase, runAll } from './run.js';
import type { RunOptions, RunTrustBase } from './run.js';
import {
  headTreeEqualsBase, withMovedBaseTip,
  policyDiffers,
  readFileAtRef,
  refuseTrustBaseForPullRequest,
  unreadableBaseRemedy,
  refuseTrustBaseRef,
} from './trust-base.js';

const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };

/**
 * Refuses a report path that is a symbolic link, dangling or not.
 *
 * --output defaults to conductor.sarif in the checkout, and a pull request can
 * commit a symlink by that name. writeFileSync follows it, so the run would
 * overwrite whatever it points at (a hook, .git/config, a runner file) with
 * report text. lstat, never stat: stat follows the link and reports the
 * target. A missing path is fine, and so is an ordinary file.
 */
function refuseSymlinkReportPath(target: string, what: string): void {
  let info;
  try {
    info = lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }
  if (info.isSymbolicLink()) {
    throw new PolicyError(
      `refusing to write ${what} to ${target}: it is a symbolic link, and writing would follow it ` +
        'to whatever it points at. Remove the link or choose another path.'
    );
  }
}

/**
 * Writes a report file without ever following a symbolic link at the final
 * path: the lstat refusal above for the message, plus O_NOFOLLOW where the
 * platform has it so a link swapped in between the check and the open is
 * refused by the kernel rather than followed.
 */
function writeReportFile(target: string, what: string, body: string): void {
  refuseSymlinkReportPath(target, what);
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  const fd = openSync(
    target,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | noFollow,
    0o666
  );
  try {
    writeSync(fd, body);
  } finally {
    closeSync(fd);
  }
}

/**
 * The working-tree root, or a thrown one-line diagnosis of why there is none.
 *
 * The policy file, the hook, and every child's working directory are all
 * anchored at the working-tree root, so a run from a subdirectory behaves
 * exactly like a run from the top.
 *
 * This used to catch everything and return the working directory. Two quite
 * different failures hid in that: git is not on PATH, and this directory is
 * not inside a repository. Both then produced "no .guardrails.yaml here, run
 * conductor init" from a subdirectory of a repository that has one, which is
 * a confident answer to a question nobody asked. The generated hook has
 * always named a missing git in its own words (src/init.ts), for the same
 * reason.
 *
 * Errors rather than a fallback root, because the alternative is silently
 * gating a commit against the wrong tree. `run`'s own catch turns these into
 * one line on stderr with no stack and the could-not-run exit code, so
 * nothing here has to know about either.
 */
/**
 * True when `cwd` is itself a `.git` directory (or another directory git
 * manages as one, such as a worktree's own git dir), rather than a working
 * tree with no repository at all.
 *
 * Only consulted once `--show-toplevel` has already failed, so the extra
 * spawn is on an error path already about to fail the whole command, never
 * on the path every ordinary run takes. Both failure shapes exit non-zero,
 * so this is what tells "point conductor at a .git directory" apart from
 * "point conductor at a plain, ungoverned directory" without guessing from
 * the path's spelling.
 */
function isGitDirectory(cwd: string): boolean {
  const result = runGit(cwd, ['rev-parse', '--is-inside-git-dir']);
  return result.error === undefined && result.status === 0 && result.stdout.trim() === 'true';
}

function repoRoot(cwd: string): string {
  // Before any git call here: git would take the configuration, and the
  // root, from such a directory.
  const planted = repositoryInFiles(cwd);
  if (planted !== null) {
    throw new Error(
      insideDotGit(planted)
        ? `${cwd} is a git directory, not a working tree. Point conductor at the repository's ` +
          'working tree instead of at its .git directory.'
        : repositoryInFilesMessage(planted)
    );
  }
  const result = runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (result.error === undefined && result.status === 0) {
    return result.stdout.trim();
  }
  {
    const err = result.error;
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      throw new Error(
        'git is not on PATH, so the repository root could not be found. Install git, or ' +
          'run conductor from a shell that has it.'
      );
    }
    if (err === undefined && typeof result.status === 'number') {
      // git ran and refused. The directory is named because it is the one
      // thing the reader has to check, and it is the directory they typed
      // the command in rather than anything internal to this tool.
      if (isGitDirectory(cwd)) {
        throw new Error(
          `${cwd} is a git directory, not a working tree. Point conductor at the repository's ` +
            'working tree instead of at its .git directory.'
        );
      }
      throw new Error(
        `not a git repository: ${cwd}. conductor anchors every gate at the working-tree ` +
          'root, so run it inside a checkout.'
      );
    }
    // git is there and never got as far as an exit code: a permissions
    // problem, or a machine out of processes. Neither of the two sentences
    // above would be true, so this says what actually happened.
    throw new Error(
      `git could not be run to find the repository root: ${err?.message ?? 'it did not exit normally'}`
    );
  }
}

/**
 * The repository root for one command, from --project when it was given and
 * from the working directory otherwise (issue #55).
 *
 * --project changes WHERE the repository is, never WHAT is trusted: once
 * resolved, the root it names goes through the exact same discovery as the
 * working directory always has, `repoRoot`'s own `git rev-parse
 * --show-toplevel`, so a subdirectory of a repository resolves to that
 * repository's top level exactly as a bare `conductor init` or `conductor
 * run` from that subdirectory already does. Nothing downstream of this
 * function -- the trust-base checks, the node_modules/.bin skip on a
 * pull-request run, the program-vetting rules -- reads the working directory
 * again; every one of them takes this root explicitly.
 *
 * A relative value resolves against the working directory, never against
 * anything already discovered, so this has to run before any git call. A
 * path that does not exist, is not a directory, or is not inside a git
 * repository is a usage error naming the path, never a silent fall back to
 * the working directory: guessing which repository a scripted caller meant
 * is how a CI job ends up gating the wrong tree while reporting a clean run
 * of nothing.
 */
function resolveProjectRoot(cwd: string, project: string | undefined): string {
  if (project === undefined) {
    return repoRoot(cwd);
  }
  const resolved = path.resolve(cwd, project);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new Error(`--project ${project}: no such directory (resolved to ${resolved}).`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`--project ${project}: not a directory (resolved to ${resolved}).`);
  }
  // repoRoot names `resolved` in its own "not a git repository" sentence,
  // which is what makes that refusal name the path here too, without a
  // second, separately-worded check that could drift from the one bare `cwd`
  // already goes through.
  return repoRoot(resolved);
}

interface RunCliOptions {
  staged?: boolean;
  format: string;
  gate?: string[];
  stage?: string;
  base?: string;
  trustBase?: string;
  spec?: string;
  output?: string;
  textReport?: string;
  verbose?: boolean;
  compactOnRefusal?: boolean;
  advisory?: boolean;
  project?: string;
  preview?: boolean;
  adoptionProposal?: boolean;
}

const PROJECT_OPTION_HELP =
  'run against this directory instead of the current one, resolved to its repository root ' +
  'the same way the current directory already is: a subdirectory resolves to the top of that ' +
  'repository. Relative values resolve against the current directory. A path that does not ' +
  'exist, is not a directory, or is not inside a git repository is a usage error (exit 2) ' +
  'naming the path, never a silent fall back to the current directory.';

/**
 * The "Examples:" block under `conductor init --help`.
 *
 * Help text only: nothing reads these lines back, and no flag is defined
 * here. Every flag named below is one the init command declares in
 * buildProgram, and docs/commands.md carries the same block under the
 * command, so a flag renamed there has to be renamed in both.
 */
const INIT_HELP_EXAMPLES = [
  '',
  'Examples:',
  '  # Print every file init would write or change, and write nothing.',
  '  conductor init --dry-run',
  '',
  '  # Write the policy file, the manifest and one pre-commit hook running the',
  '  # commit-stage gates.',
  '  conductor init --hook',
  '',
  '  # Write the policy file and the manifest, and print the result as one line',
  '  # of JSON for a script.',
  '  conductor init --json',
  '',
  '  # Remove exactly what a previous init wrote.',
  '  conductor init --revert',
].join('\n');

/**
 * The "Examples:" block under `conductor run --help`, on the same terms as
 * INIT_HELP_EXAMPLES above.
 *
 * The Action reads `run --help` to learn which flags an installed conductor
 * has (action.yml, the gates step), by looking for the flag's name anywhere
 * in the output. An example therefore names only flags the run command
 * declares below, never one it does not have.
 */
const RUN_HELP_EXAMPLES = [
  '',
  'Examples:',
  '  # Run every enabled gate and print one text report.',
  '  conductor run',
  '',
  '  # What the pre-commit hook runs: the index against HEAD, commit-stage',
  '  # gates only.',
  '  conductor run --staged --stage commit',
  '',
  '  # A pull-request run: rules from the base ref, and the intent gate measured',
  '  # against what the branch changed since it. Needs a clone that has the ref.',
  '  conductor run --base refs/remotes/origin/main --trust-base refs/remotes/origin/main',
  '',
  '  # Write a SARIF log to a file, for a CI step that uploads it.',
  '  conductor run --format sarif --output conductor.sarif',
  '',
  '  # Report blocking findings without failing the run: exit 1 becomes exit 0.',
  '  # A gate that could not run still exits 2.',
  '  conductor run --advisory',
].join('\n');

/**
 * What `conductor doctor --help` says after its options: what is sent, what
 * "published" means and the exit codes. Help text only; docs/commands.md
 * says the same under the command.
 */
const DOCTOR_HELP_NOTES = [
  '',
  'The only command in which conductor itself makes a network request (the',
  'gates a run starts make their own). It sends one GET request to',
  'registry.npmjs.org for conductor and one for each gate the policy does not',
  'disable, by package name, and nothing else: no version, no path, nothing',
  'from the repository. A registry setting (.npmrc) is not read, so a private',
  'mirror is not asked.',
  '',
  'Published means on npm for at least 7 days. That is a window of its own,',
  "fixed, and not dep-guard's minAgeDays setting. A newer, younger release is",
  'named and not recommended.',
  '',
  'What it runs: a gate binary found on PATH outside the repository, with',
  '--version, and nothing else: no git, and nothing from the repository. That',
  'gate is started from a directory outside the repository, with a PATH that',
  'has no entry inside it and without OLDPWD, INIT_CWD and NODE_PATH; the rest',
  'of the environment is passed through. A gate in node_modules/.bin is not',
  'run: its version is read from its package.json. A program a policy',
  'command: names is not run unless --run-policy-commands is passed, and then',
  'only that program, and only when it is named like the gate or is an',
  'interpreter handed a script: the version of a wrapper such as pnpm exec is',
  "not the gate's. A gate the policy does not enable is not looked for.",
  'A copy on PATH that is inside the repository is not run, where the',
  'repository is every directory above that has a .git entry. With no .git',
  'entry above, only a copy under the working directory is not run. Each',
  'program is killed if it has not answered within 10 seconds.',
  '',
  'Outside a git repository no policy is read, the gates are looked for on',
  'PATH only, one that is not installed does not change the exit code, and',
  'gitleaks and osv-scanner are listed as found or not, asked their version on',
  'the same terms.',
  '',
  'States: current, behind, not-installed, disabled, policy-command-not-run,',
  'version-unknown, lookup-failed, and for an installed version newer than the',
  'published one: inside-window (a release younger than 7 days),',
  'not-comparable (a prerelease), deprecated, not-published.',
  'Exit codes: 0 nothing to do; 1 one or more is behind, deprecated or not',
  'installed; 2 a lookup failed, an installed version could not be read or is',
  'not-published, so nothing here says "current", or .guardrails.yaml is there',
  'and could not be used. inside-window, not-comparable, disabled and',
  'policy-command-not-run do not change the exit code.',
  '',
  'Examples:',
  '  # One line per package, and the upgrade command for each one behind.',
  '  conductor doctor',
  '',
  '  # The same as one line of JSON, for a script.',
  '  conductor doctor --json',
].join('\n');

/**
 * The process exit code for a run, with --advisory applied.
 *
 * ONE PLACE, so the mapping cannot drift from what the verdict line claims:
 * this reads the same `result.exitCode` that `renderText`'s own `advisory`
 * option reads, and the two are always passed the same boolean from the same
 * call site below.
 *
 * ONLY EXIT_BLOCKED (1) IS EVER REMAPPED, and only to EXIT_OK (0). A gate
 * that could not run (2) is left exactly alone: "advisory" means a finding
 * does not block, never that the umbrella cannot fail. Swallowing a
 * could-not-run exit is the precise failure this flag exists to close (a
 * crashed `npm audit signatures` read as nothing wrong for two days,
 * issue #36, because every step carried `continue-on-error` instead of a
 * flag that only ever touches a FINDING's verdict). Any other code -- there
 * is none today besides 0, 1 and 2, but a future one would land here too --
 * passes through unchanged for the same reason.
 */
function applyAdvisory(exitCode: number, advisory: boolean): number {
  return advisory && exitCode === EXIT_BLOCKED ? EXIT_OK : exitCode;
}

/**
 * The policy for one run, and where it came from.
 *
 * Two shapes rather than one, because a run that could not use its trust base
 * is not a run with a different policy: it is a run with NO policy, and it
 * has to report every enabled gate as could-not-run rather than fall back to
 * the head's file.
 */
type PolicyForRun =
  | {
      kind: 'policy';
      policy: Policy;
      trustBase?: RunTrustBase;
      /**
       * The policy of the preview under the proposed rules, built here from
       * the parsed head, which itself is never returned. Null without a trust
       * base, when the head does not parse, and when no role's `enabled` or
       * `stage` changed.
       */
      previewPolicy: Policy | null;
    }
  /**
   * The policy this pull request ADDS, on a base that has none (issue 101):
   * `enabled`, `stage` and `enforce` from the HEAD blob and nothing else.
   *
   * A SEPARATE VARIANT WITH NO `previewPolicy` FIELD, on purpose. The preview
   * withholds --trust-base from dep-guard and vault-guard, so each reads its
   * own config from the head; on a proposal that would let the pull
   * request's own config hide what it adds. With no field to set, no later
   * edit can attach a preview to a proposal, and --preview is ignored on one.
   */
  | { kind: 'proposal'; policy: Policy; trustBase: RunTrustBase }
  /** The trust base could not be judged against. `inventory` only names gates. */
  | {
      kind: 'refused';
      ref: string;
      detail: string;
      inventory: Policy;
      notGiven?: boolean;
      /** Neither the base nor HEAD has a policy file. */
      noPolicy?: boolean;
    };

/**
 * A policy parse error as one line for a refusal: its text quotes keys and
 * values from a file the pull request can write, so it is flattened, escaped
 * and capped like any other head-chosen text, and ends in a full stop.
 */
function parseErrorLine(error: PolicyError): string {
  const line = summaryField(error.message.replace(/\s+/g, ' '), 400);
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

/** No policy at all: what the base of an adoption proposal contributes. */
const EMPTY_POLICY: Policy = { version: 1, gates: {}, report: { format: 'text' } };

/**
 * Reads the policy for one run, from the base ref in pull-request mode.
 *
 * THE HEAD'S POLICY FILE IS NEVER PARSED INTO A RUN IN PULL-REQUEST MODE, and
 * that is the whole of the fix. A pull request that rewrites `.guardrails.yaml`
 * to point a gate's `command:` at a script it added, or to switch off the gate
 * that would have caught what else is in the commit, gets the base ref's
 * policy and a line saying its own was proposed.
 *
 * The head's file is read for exactly two things, neither of which can change
 * what runs: it is compared with the base's so the difference can be
 * reported, and, when the trust base itself cannot be used, it names the
 * gates the report says did not run.
 */
/**
 * An inventory, and only an inventory: a list of gate NAMES for the report,
 * taken from the one file available when the trust base itself cannot supply
 * a policy. It is head-controlled, so it can be SHORTER as well as longer
 * than the base's -- every gate `enabled: false`, or a file that will not
 * parse at all, leaves it empty.
 *
 * Neither direction can weaken the verdict, and that is the property this
 * rests on rather than on the inventory being right. refusedTrustBase
 * enforces every gate it names and writes exit 2 itself, and the refusal is
 * carried on the result so both renderers lead with it whether the inventory
 * names three gates or none. A longer list makes the report longer; a
 * shorter one makes it shorter; the verdict is the same sentence either way.
 *
 * An unreadable head file leaves the list empty rather than throwing: the
 * trust base is what went wrong, and reporting the head's malformed file
 * would send the reader to the wrong fix on a run that would have ignored
 * that file anyway.
 */
function inventoryFromHead(root: string, overrides: CliOverrides): Policy {
  try {
    return applyCliOverrides(loadPolicy(root), overrides);
  } catch {
    return { version: 1, gates: {}, report: { format: 'text' } };
  }
}

/**
 * Exported so a test can see that no preview policy is built unless one was
 * asked for (`preview`): a run without --preview never reaches that code.
 */
export function policyForRun(
  root: string,
  trustBase: string | undefined,
  overrides: CliOverrides,
  githubBaseRef: string | undefined,
  githubActions: string | undefined,
  /** Whether this run asked for the preview under the proposed rules. */
  preview = false,
  /**
   * Whether --adoption-proposal was given. Without it a base with no policy
   * is refused exactly as before the flag existed, whoever calls the CLI.
   */
  adoptionProposal = false,
  /** The environment git will run in, for the proposal's own check of it. */
  env: NodeJS.ProcessEnv = process.env
): PolicyForRun {
  if (trustBase === undefined) {
    // A PULL-REQUEST JOB WITH NO TRUST BASE would take its rules from the
    // tree being judged. In Actions (GITHUB_ACTIONS and GITHUB_BASE_REF both
    // set) that is refused, could-not-run, naming the two ways to clear it.
    // Outside Actions one notice line, and the run goes on as before: a local
    // shell that happens to export GITHUB_BASE_REF is the user's own tree.
    if (githubBaseRef !== undefined && githubBaseRef !== '') {
      const why =
        `GITHUB_BASE_REF is set to "${githubBaseRef}", so this is a pull-request job, and no ` +
        '--trust-base was given: the policy would come from the tree being judged.';
      if (githubActions === 'true') {
        return {
          kind: 'refused',
          ref: '',
          notGiven: true,
          detail:
            `${why} Pass --trust-base refs/remotes/origin/${githubBaseRef} (check out with ` +
            'fetch-depth: 0), or use the Action, which passes it. A pre-commit hook run inside ' +
            'a pull-request job (conductor run --staged) hits this too: skip the hook in CI, ' +
            'or pass --trust-base to it. Nothing was checked.',
          inventory: inventoryFromHead(root, overrides),
        };
      }
      process.stderr.write(
        `conductor: ${why} Outside GitHub Actions the run goes on with the working tree policy; ` +
          'in Actions it is refused. Pass --trust-base for pull-request mode.\n'
      );
    }
    return {
      kind: 'policy',
      policy: applyCliOverrides(loadPolicy(root), overrides),
      previewPolicy: null,
    };
  }

  // DEFENCE IN DEPTH, ISSUE #58. action.yml's validate step already refuses
  // an explicit trust-base input outright on a pull_request event; this is
  // the same rule for anyone invoking the CLI directly in CI, bypassing that
  // step. Checked BEFORE refuseTrustBaseRef and deliberately narrower than
  // it: it says nothing about HEAD or about tree equality, only about
  // whether the given ref agrees with the base branch (the full commit id the
  // composite action's fetch step published). So on an
  // ordinary pull-request run this returns null immediately and
  // refuseTrustBaseRef runs its own checks unchanged, the equal-tree
  // first-parent exception (issue #69/#73) included.
  const pullRequestRefusal = refuseTrustBaseForPullRequest(root, trustBase, githubBaseRef);
  const refusal = pullRequestRefusal ?? refuseTrustBaseRef(root, trustBase);
  if (refusal !== null) {
    return {
      kind: 'refused',
      ref: trustBase,
      detail: refusal,
      inventory: inventoryFromHead(root, overrides),
    };
  }

  const baseRead = readFileAtRef(root, trustBase, POLICY_FILE_NAME);
  const headRead = readFileAtRef(root, 'HEAD', POLICY_FILE_NAME);

  if (baseRead.kind === 'error') {
    // UNREADABLE IS NOT ABSENT. The base may carry a policy, and nothing was
    // judged against it, so this is the could-not-run refusal with git's own
    // reason, never the "run conductor init" sentence below and never a run
    // under any other policy.
    return {
      kind: 'refused',
      ref: trustBase,
      detail:
        `cannot read ${POLICY_FILE_NAME} at "${trustBase}": ${baseRead.detail}. On a pull-request ` +
        `run every rule comes from the base ref, so nothing was checked. ` +
        unreadableBaseRemedy(POLICY_FILE_NAME),
      inventory: inventoryFromHead(root, overrides),
    };
  }
  const baseText = baseRead.kind === 'file' ? baseRead.text : null;
  const headText = headRead.kind === 'file' ? headRead.text : null;

  if (baseText === null) {
    // CONFIG ABSENT ON THE BASE, not a policy error thrown from here. The old
    // shape threw a PolicyError, which the run command's catch prints as one
    // line on STDERR and nothing else: no report on stdout, no SARIF file
    // written, exit code 2 by accident of `fail()` rather than by the same
    // could-not-run machinery every other trust-base failure goes through.
    // Two real adopters, running in advisory mode, hit exactly this on their
    // first pull request -- before "conductor init" had ever landed on their
    // base branch -- and read a red step with an empty report as either
    // nothing to see or a broken tool, never as "finish adopting".
    //
    // This is DISCOVERED-empty, not IMPOSED-empty: nobody wrote a policy file
    // down and disabled every gate in it, the base ref simply has none yet.
    // That is the same "nothing here is a result of any kind" shape as a base
    // ref that will not resolve, so it goes through the exact same
    // refusedTrustBase reporting: could-not-run (exit 2), the reason on the
    // text report and in the SARIF log, and the head's own gates named as not
    // having run. A base ref whose file is merely ABSENT must not be treated
    // more gently than one that will not resolve at all; both mean this run
    // has no policy to have been judged by.
    //
    // CONTRAST: a base ref that DOES carry a policy file in which the user
    // switched every gate off, or deferred them all past this stage, is left
    // alone below in the ordinary `runAll` path and keeps reporting a clean
    // exit 0 -- see the "no gate ran because none is enabled" verdict in
    // output-text.ts. That is an IMPOSED-empty state, a decision written down
    // on the base branch on purpose, and mirrors the no-contract
    // (discovered, write one) vs contract-waived (imposed, a person already
    // decided) distinction the intent gate already makes for a missing spec.
    //
    // THE ONE WAY OUT OF THE REFUSAL (issue 101) is at the bottom of this
    // block: --adoption-proposal was given, the HEAD blob parses, and
    // refuseAdoptionProposal found no reason to refuse. Every other path
    // through here is the refusal above, exit 2.
    const lead =
      `No ${POLICY_FILE_NAME} on "${trustBase}". On a pull-request run every rule comes from the ` +
      'base ref, so this run has no policy at all and nothing was checked. ';
    const refused = (rest: string, noPolicy = false): PolicyForRun => ({
      kind: 'refused',
      ref: trustBase,
      detail: `${lead}${rest}`,
      inventory: inventoryFromHead(root, overrides),
      ...(noPolicy ? { noPolicy: true } : {}),
    });
    if (headRead.kind === 'error') {
      // UNREADABLE IS NOT ABSENT, on the head as on the base. Not the "run
      // conductor init" sentence: the pull request does carry something at
      // that path, and it is not a file git will hand back.
      return refused(`The ${POLICY_FILE_NAME} in this pull request cannot be read: ${headRead.detail}.`);
    }
    if (headRead.kind === 'absent') {
      return refused(`Run "conductor init" on the base branch.`, true);
    }
    // THE HEAD BLOB, never the file on disk: the working tree can hold an
    // uncommitted edit, and loadPolicy follows a symbolic link.
    let head: Policy;
    try {
      head = parsePolicy(headRead.text, `HEAD:${POLICY_FILE_NAME}`);
    } catch (error) {
      if (!(error instanceof PolicyError)) throw error;
      return refused(
        `The ${POLICY_FILE_NAME} in this pull request is not a policy either: ${parseErrorLine(error)}`
      );
    }
    if (!adoptionProposal) {
      return refused(
        `The ${POLICY_FILE_NAME} in this pull request is a proposal: it decides what runs ` +
          'once it is on the base branch, and never on the pull request that adds it.'
      );
    }
    const whyNot = refuseAdoptionProposal(root, trustBase, env);
    if (whyNot !== null) {
      return refused(`The ${POLICY_FILE_NAME} in this pull request was not run as a proposal: ${whyNot}`);
    }
    // A PROPOSAL. Only enabled, stage and enforce come from the head, over
    // what the policy file gives for each product alone (previewPolicy, the
    // one function that takes a subset of a head policy): never its command,
    // args, options, timeout-seconds, present-on-base or report.format.
    const declared = GATE_ROLES.filter((role) => head.gates[role] !== undefined);
    const proposed = previewPolicy(EMPTY_POLICY, head, declared);
    return {
      kind: 'proposal',
      // --gate as on any primary run (applyCliOverrides), a role the proposed
      // policy does not declare being the same usage error it is there.
      policy: applyCliOverrides(proposed, overrides),
      trustBase: {
        ref: trustBase,
        policyChanged: true,
        refusal: null,
        proposal: { reason: 'no-policy-on-base' },
        // What the head wrote and this run did NOT apply: every key in which
        // the head policy differs from the policy that ran. Compared with
        // that policy and not with an empty one, so a product default the
        // head merely leaves alone is not listed as a change it proposes.
        policyChanges: diffPolicies(proposed, head),
      },
    };
  }

  // Parsed once, before applyCliOverrides, so a --gate override never shows up
  // as a policy change. The parsed head is never handed to a run: the
  // comparison reads it, and the preview policy below takes only enabled,
  // stage and enforce from it.
  //
  // A BASE POLICY THAT DOES NOT PARSE (an empty file included) IS A REFUSAL
  // WITH A REPORT, like every other base this run cannot be judged against.
  // It used to throw from here, which left one line on stderr and no report
  // at all. Never a proposal: the base has a policy file.
  let baseParsed: Policy;
  try {
    baseParsed = parsePolicy(baseText, `${trustBase}:${POLICY_FILE_NAME}`);
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    return {
      kind: 'refused',
      ref: trustBase,
      detail:
        `The ${POLICY_FILE_NAME} on "${trustBase}" is not a policy this run can use: ` +
        `${parseErrorLine(error)} On a pull-request run every rule comes from the base ` +
        'ref, so nothing was checked. Fix the file on the base branch; the pull request that does ' +
        'so is judged against this same base, so it has to be merged by someone allowed to merge ' +
        'without this check passing.',
      inventory: inventoryFromHead(root, overrides),
    };
  }
  const policyChanged = headRead.kind === 'error' ? true : policyDiffers(baseText, headText);
  let headPolicy: Policy | null = null;
  if (headText !== null) {
    try {
      headPolicy = parsePolicy(headText, `HEAD:${POLICY_FILE_NAME}`);
    } catch (error) {
      if (!(error instanceof PolicyError)) throw error;
    }
  }
  // The preview under the proposed rules: only the roles whose enabled or
  // stage the head changes, and only enabled, stage and enforce from the
  // head (previewPolicy). A head that does not parse gets none (spec 5.2,
  // finding 8). The same --gate overrides, restricted to the roles the
  // preview holds: a --gate role it does not hold leaves its roles excluded.
  // Built only when the run asked for a preview, so nothing here can fail a
  // run that did not.
  const roles = !preview || headPolicy === null ? [] : previewRoles(diffPolicies(baseParsed, headPolicy));
  const proposed =
    headPolicy === null || roles.length === 0 ? null : previewPolicy(baseParsed, headPolicy, roles);
  return {
    kind: 'policy',
    policy: applyCliOverrides(baseParsed, overrides),
    previewPolicy: proposed === null ? null : previewWithOverrides(proposed, overrides),
    trustBase: {
      ref: trustBase,
      // A head file git could not read is reported as a change, the
      // fail-closed direction: it is never taken to match the base.
      policyChanged,
      refusal: null,
      // The base has a policy and HEAD has no policy file at all: this pull
      // request deletes it. Only for a file that is truly absent, never for
      // one git could not read or one that does not parse.
      ...(headRead.kind === 'absent' ? { policyRemoved: true } : {}),
      ...(policyChanged ? { policyChanges: diffPolicies(baseParsed, headPolicy) } : {}),
      // Computed AFTER refuseTrustBaseRef has already returned null, on the
      // one shape that check accepts despite an identical tree: a merge
      // commit whose first parent is this ref (issue #69). runAll reads this
      // to run only the gates whose profile says readsHistory and to report
      // every other enabled gate as tree-unchanged instead of spawning it.
      treeUnchanged: headTreeEqualsBase(root, trustBase),
    },
  };
}

/**
 * The --gate overrides on the preview policy. Restricted to the roles it
 * holds, so a --gate role it does not hold leaves its roles excluded rather
 * than throwing. And a role the head switched off stays off: applyCliOverrides
 * turns a named role on, and the preview of a role switched off is not a run
 * of it, so runPreview lists it as disabled.
 */
function previewWithOverrides(preview: Policy, overrides: CliOverrides): Policy {
  if (overrides.gates === undefined) {
    return preview;
  }
  const applied = applyCliOverrides(preview, {
    ...overrides,
    gates: overrides.gates.filter((role) => preview.gates[role] !== undefined),
  });
  const gates: Policy['gates'] = {};
  for (const [role, gate] of Object.entries(applied.gates) as Array<[GateRole, NonNullable<Policy['gates'][GateRole]>]>) {
    gates[role] = preview.gates[role]?.enabled === false ? { ...gate, enabled: false, excludedByCli: false } : gate;
  }
  return { ...applied, gates };
}

/**
 * On a run with a trust base: removes every PATH entry that resolves against
 * the working directory, for this process and for every child it starts,
 * says what it removed, and pins git to the first git on PATH whose real path
 * is outside the repository's work tree.
 *
 * Nearly every child runs with the repository root as its working directory,
 * and that tree is the one under judgment, so every PATH lookup resolves
 * against an absolute directory, and conductor's own git is never a program
 * inside that tree. An absolute PATH entry inside the tree is kept: a gate
 * installed as a dependency is reached that way, and the program check
 * (refuseHeadControlledProgram) governs it. Runs without a trust base keep
 * PATH exactly as given: a local hook commonly relies on a relative entry,
 * and the tree there is the user's own. A gate that can no longer be found
 * is the ordinary gate-missing outcome, cleared with an absolute PATH entry
 * or an absolute command:.
 *
 * The work tree is found without running git (`workTreeAbove`), from the
 * directory the run starts in; the caller checks the pinned git again
 * against the root git then reports.
 *
 * Then puts a private directory first on PATH for this process and every
 * child (`createGitShim`): a directory outside the tree holding only a link
 * named git to the pinned program, so a gate, or anything a gate starts, that
 * looks git up by name runs the pinned git even when an absolute PATH entry
 * inside the tree holds a git of its own. Returns that directory, for the
 * caller to remove when the run ends, or null on Windows, where none is made.
 */
function pinPathForTrustBase(start: string): string | null {
  const { value, removed } = absolutePathEntries(process.env.PATH ?? '');
  if (removed.length > 0) {
    process.env.PATH = value;
    process.stderr.write(
      `conductor: pull-request mode removed ${removed.length} PATH ` +
        `${removed.length === 1 ? 'entry' : 'entries'} that resolve against the working ` +
        `directory (${removed.map((entry) => JSON.stringify(entry)).join(', ')}), which on a ` +
        'pull-request run is the tree being judged. Use absolute PATH entries for any tool a ' +
        'gate needs.\n'
    );
  }
  const workTree = workTreeAbove(start);
  const excluded = workTree === null ? [start] : [workTree];
  const pinned = pinGitOutside(value, excluded);
  if (pinned === null) {
    throw new Error(noGitOutsideMessage());
  }
  const shim = createGitShim(pinned, os.tmpdir(), excluded);
  if (shim !== null) {
    // Never a trailing separator: an empty entry would mean the working
    // directory, which is the tree being judged.
    process.env.PATH = value === '' ? shim : `${shim}${path.delimiter}${value}`;
  }
  return shim;
}

function noGitOutsideMessage(): string {
  return (
    'no git outside the repository was found on PATH. On a pull-request run conductor runs ' +
    'git only from a directory outside the tree being judged. Put the directory that holds ' +
    'your git installation on PATH as an absolute entry. Nothing was checked.'
  );
}

function parseFormat(value: string): 'text' | 'sarif' {
  if (value !== 'text' && value !== 'sarif') {
    throw new PolicyError(`--format must be "text" or "sarif", got "${value}".`);
  }
  return value;
}

/**
 * An unknown stage is a usage error, never a silent full run.
 *
 * The dangerous failure here is the quiet one. A typo in a CI file that
 * makes the job run every gate reads as a passing build with more coverage
 * than it has, and a typo that makes it run none reads as a passing build
 * with no coverage at all. Both look like success.
 */
function parseStage(value: string | undefined): GateStage | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!(GATE_STAGES as readonly string[]).includes(value)) {
    throw new PolicyError(`--stage must be one of ${GATE_STAGES.join(', ')}, got "${value}".`);
  }
  return value as GateStage;
}

function parseRoles(values: string[] | undefined): GateRole[] | undefined {
  if (values === undefined) {
    return undefined;
  }
  for (const value of values) {
    if (!(GATE_ROLES as readonly string[]).includes(value)) {
      throw new PolicyError(`--gate must be one of ${GATE_ROLES.join(', ')}, got "${value}".`);
    }
  }
  return values as GateRole[];
}

function fail(message: string): number {
  process.stderr.write(`${message}\n`);
  return EXIT_COULD_NOT_RUN;
}

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('conductor')
    .description('One policy file, one hook, and one report over independently installed gates.')
    .version(pkg.version)
    // Without this, commander calls process.exit() itself on any usage
    // problem, which makes the CLI untestable in-process and bypasses the
    // exit-code vocabulary the rest of this tool uses.
    .exitOverride();

  program
    .command('init')
    .description('Write the policy file. Add --hook for a pre-commit hook running the commit-stage gates.')
    .option('--dry-run', 'print every file that would be written or changed, and write nothing')
    .option(
      '--hook',
      'also write a pre-commit hook running the commit-stage gates. Without it, only the policy ' +
        'file and the manifest are written. .git/hooks is never part of a clone, so a second ' +
        'clone needs its own "conductor init --hook".'
    )
    .option('--adopt', "replace a gate's own pre-commit hook with the umbrella hook (needs --hook)")
    .option('--revert', 'remove exactly what a previous init wrote')
    .option(
      '--force',
      'act on a file that has changed since init wrote it: replace a managed hook somebody has ' +
        'edited (needs --hook), or with --revert remove one and restore any adopted hook'
    )
    .option('--json', 'print the result as JSON')
    .option('--project <dir>', PROJECT_OPTION_HELP)
    .addHelpText('after', INIT_HELP_EXAMPLES)
    .exitOverride()
    .action(
      (options: {
        dryRun?: boolean;
        hook?: boolean;
        adopt?: boolean;
        revert?: boolean;
        force?: boolean;
        json?: boolean;
        project?: string;
      }) => {
        try {
          // options.project === undefined takes the EXACT path main always
          // did: process.cwd() straight through, with no resolveProjectRoot
          // call at all. planInit and revertInit already do their own
          // repoRootOf(options.cwd) and report a non-repository as a
          // structured conflict (not-a-git-repository, JSON under --json,
          // exit 2 through the ordinary result.ok branch below) rather than
          // throwing, and planInit checks flag-requires-hook (--adopt or
          // --force without --hook) BEFORE it ever asks whether it is in a
          // repository at all. Calling resolveProjectRoot unconditionally
          // here used to short-circuit both of those: it threw its own
          // differently-worded, JSON-less error before planInit ever ran, so
          // a plain "conductor init" outside a repository stopped matching
          // main, and "--adopt" without "--hook" outside a repository
          // reported the wrong conflict. Only an EXPLICIT --project goes
          // through resolveProjectRoot, whose own usage errors (a path that
          // does not exist, is not a directory, or is not inside a git
          // repository) are new behaviour this flag introduces on purpose.
          const cwd =
            options.project === undefined
              ? process.cwd()
              : resolveProjectRoot(process.cwd(), options.project);
          const shared = { cwd, pathValue: process.env.PATH ?? '' };

          if (options.revert) {
            const result = revertInit({
              ...shared,
              force: Boolean(options.force),
              dryRun: Boolean(options.dryRun),
            });
            const rendered = `${renderRevertHuman(result)}\n`;
            if (options.json) {
              process.stdout.write(`${JSON.stringify(result)}\n`);
            } else if (result.ok) {
              process.stdout.write(rendered);
            } else {
              // A partial revert left something behind, so it is not success
              // output. Writing it to stdout would let a script pipe it past a
              // reader who needed to see it.
              process.stderr.write(rendered);
            }
            process.exitCode = result.ok ? 0 : EXIT_COULD_NOT_RUN;
            return;
          }

          const initOptions = {
            ...shared,
            ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
            ...(options.hook === undefined ? {} : { hook: options.hook }),
            ...(options.adopt === undefined ? {} : { adopt: options.adopt }),
            ...(options.force === undefined ? {} : { force: options.force }),
            // Issue 215: the node running this command and this CLI module
            // itself, for the hook to record. From this process only, never
            // from a file in the repository, and never process.argv[1], which
            // is an embedder's own script when it calls buildProgram().
            // planInit resolves both through their links and decides whether
            // they may be recorded. process.argv[1] is passed only as the
            // command whose directory may be recorded (issue 229), and
            // planInit records that directory only when the command resolves
            // to this very module.
            runtime: {
              node: process.execPath,
              entry: fileURLToPath(import.meta.url),
              ...(process.argv[1] === undefined ? {} : { command: process.argv[1] }),
            },
          };
          const result = applyInit(planInit(initOptions), initOptions);

          if (options.json) {
            process.stdout.write(`${JSON.stringify(result)}\n`);
          } else if (result.ok) {
            process.stdout.write(`${renderInitHuman(result)}\n`);
          } else {
            process.stderr.write(`${renderInitHuman(result)}\n`);
          }
          process.exitCode = result.ok ? 0 : EXIT_COULD_NOT_RUN;
        } catch (err) {
          // planInit, applyInit and revertInit report every ordinary
          // conflict as a structured result rather than throwing, exactly as
          // they did before this flag existed, so in practice only an
          // explicit --project's own usage error reaches here. But this is
          // not narrowed to that: any throw from this block lands here and
          // gets the same one-line, no-stack treatment main's own outer catch
          // gives an uncaught error, which is what this local catch replaces
          // for the init command, the same shape "run"'s own catch below
          // uses for the same kind of failure.
          process.exitCode = fail(`conductor: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    );

  program
    .command('run')
    .description('Run every enabled gate and print one combined report.')
    .option('--staged', 'gate the git index against HEAD, the way the pre-commit hook does')
    .option(
      '--preview',
      'pull-request mode only: when the pull request changes a gate\'s enabled or stage, run those gates once more under the proposed values, as a preview that never changes the exit code or the verdict. Every other policy key still comes from the base ref, and so do the gitleaks and osv-scanner configs; dep-guard and vault-guard read their own config files from the head. Not on --staged.'
    )
    .option('--format <format>', 'output format: text or sarif')
    .option(
      '--stage <stage>',
      `which stopping point this run is: ${GATE_STAGES.join(', ')}. Stages are cumulative, so a gate runs at its own stage and every later one. Omit it to run every enabled gate.`
    )
    .option(
      '--base <ref>',
      'measure the intent gate against what this branch changed since <ref>, rather than against the index. In Actions this defaults to the base the action resolved (refs/conductor/trust-base, else refs/remotes/origin/<GITHUB_BASE_REF>, as a commit id) when GITHUB_BASE_REF is set.'
    )
    .option(
      '--trust-base <ref>',
      'pull-request mode: read .guardrails.yaml from this ref instead of from the tree being judged, and pass the same ref to every gate that supports it. A policy change in the pull request is reported as a proposal and never takes effect for the run, so a pull request cannot change the rules it is judged by. In Actions the composite action fetches the base branch and passes its full commit id on a pull_request event, or the commit the merge ref was built from when the fetched tip has the merge ref\'s exact tree.'
    )
    .option(
      '--output <path>',
      'write the report to this file instead of to stdout, for a CI step that uploads it'
    )
    .option(
      '--text-report <path>',
      'with --format sarif, also write the text report to this file, from the same run: exactly what --format text would have rendered for this result, --verbose, --compact-on-refusal and --advisory respected, and no gate is run a second time. In a full report (any run that is not fully clean, or any run with --verbose) the second line is "verdict-token: <token>"; the one-line summary of a clean run without --verbose has none. The token is a label for this run\'s own exit decision: pass, nothing-checked (exit 0 but nothing was checked: no gate ran, or every gate that ran had nothing to scan, read no packages, had no contract, or was handed an empty change set), advisory-blocked (N), unenforced-findings (N), blocked (N), could-not-run, or on an --adoption-proposal run that enforced nothing, proposal (N) or proposal-nothing-checked. Only meaningful with --format sarif: with --format text the text report is already the output, so the combination is a usage error (exit 2).'
    )
    .option(
      '--spec <path>',
      'the spec the intent gate imports its contract from, outranking a Spec: line in the pull request body and the branch-name convention. On a pull-request run (--trust-base) the spec is read from the base ref, and a frozen contract on the base takes precedence over it, as does an unfrozen one when the policy sets require-frozen: false'
    )
    .option(
      '--verbose',
      'print the full per-gate report even when the run is clean. A clean run prints one summary line by default, because a pre-commit hook that prints a screenful on every commit is a hook a team switches off. Text output only; SARIF is unaffected.'
    )
    .option(
      '--compact-on-refusal',
      'when the trust base was refused and no gate ran, print a short body instead of the full refusal report: the version, the verdict, and the refusal reason (with its remedy, when one applies), never the full per-gate report. Built for the pull-request-comment step; every other run is unaffected, whatever --verbose says. Text output only; SARIF is unaffected.'
    )
    .option(
      '--gate <role>',
      'restrict the run to this role; repeatable',
      (value: string, previous: string[] = []) => [...previous, value]
    )
    .option(
      '--advisory',
      'maps exit 1 (every enabled gate ran and at least one blocked) to exit 0, so a blocking finding never fails this run. A gate that could not run is unaffected and still exits 2: advisory changes what a FINDING does, never what a broken gate does. The report is unchanged and a blocking finding still prints as BLOCKING; only the process exit code and the verdict line, which says findings were advisory, are different.'
    )
    .option(
      '--adoption-proposal',
      'pull-request mode only, needs --trust-base, never with --staged: when the trust base has no .guardrails.yaml and this pull request adds one, run the policy it adds as a proposal instead of refusing. Only enabled, stage and enforce are taken from it, from the committed file; every other key is the product default. The run exits 0 whatever the gates find, with the verdict token proposal (N) or proposal-nothing-checked and a line saying nothing was enforced; it exits 2 when a gate the proposed policy enforces could not run. Refused, exit 2 as without the flag, unless all of this holds: the policy file is absent from the trust base, from every merge base of the trust base and HEAD, and from the first-parent history of the trust base; the repository is not shallow; no GIT_ variable outside a short allowlist is set. Pass it only for a pull request into the default branch: the Action does exactly that. On any other run it changes nothing.'
    )
    .option('--project <dir>', PROJECT_OPTION_HELP)
    .addHelpText('after', RUN_HELP_EXAMPLES)
    .exitOverride()
    .action((options: RunCliOptions) => {
      const cwd = process.cwd();
      let textReportPath: string | undefined;
      // The private git directory of a trust-base run, removed in the
      // finally below on every way out of this action.
      let gitShim: string | null = null;

      try {
        // USAGE ERRORS, before anything runs. A proposal is a statement about
        // a pull request against a base: the index of a local commit has no
        // base to lack a policy, and without a trust base there is nothing
        // the policy could be absent from.
        if (options.adoptionProposal === true && options.staged === true) {
          throw new PolicyError(
            '--adoption-proposal cannot be combined with --staged: a proposal is about a pull request, never about the index.'
          );
        }
        if (options.adoptionProposal === true && options.trustBase === undefined) {
          throw new PolicyError(
            '--adoption-proposal needs --trust-base: it only decides what a run does when the trust base has no policy.'
          );
        }
        // BEFORE ANY GIT CALL, including the one that finds the repository.
        if (options.trustBase !== undefined) {
          gitShim = pinPathForTrustBase(
            options.project === undefined ? cwd : path.resolve(cwd, options.project)
          );
        }
        // Inside the try, because resolveProjectRoot (like repoRoot before
        // it) reports rather than guesses, and the catch below is what turns
        // any of its sentences into one line on stderr and the could-not-run
        // exit code.
        const root = resolveProjectRoot(cwd, options.project);
        // And once more against the root git reported, which is the tree the
        // gates judge: the pinned git is never a program inside it.
        if (options.trustBase !== undefined && pinnedGitInside(root)) {
          throw new Error(noGitOutsideMessage());
        }
        // The same for the private git directory: never inside that tree.
        if (gitShim !== null && realPathInside(root, gitShim)) {
          throw new Error(tempInsideTreeMessage(os.tmpdir()));
        }
        const overrides: CliOverrides = {
          ...(parseRoles(options.gate) === undefined
            ? {}
            : { gates: parseRoles(options.gate) as GateRole[] }),
        };
        const stage = parseStage(options.stage);
        const source = policyForRun(
          root,
          options.trustBase,
          overrides,
          process.env.GITHUB_BASE_REF,
          process.env.GITHUB_ACTIONS,
          options.preview === true && options.staged !== true,
          options.adoptionProposal === true
        );
        const policy = source.kind === 'refused' ? source.inventory : source.policy;
        const format = parseFormat(options.format ?? policy.report.format);
        // BEFORE ANY GATE RUNS. With --format text the text report already is
        // the run's output, so a second copy of it in a file is not something
        // this option can add: refused as a usage error rather than accepted
        // and ignored, which would leave a caller reading a file that was
        // never written, or one that duplicates stdout.
        if (options.textReport !== undefined && format !== 'sarif') {
          throw new PolicyError(
            '--text-report is only meaningful with --format sarif: with --format text the text report is the output already.'
          );
        }

        // What every run of the gates is handed, a proposal's included.
        const runOptions = (trustBase: RunTrustBase | undefined): RunOptions => ({
          repoRoot: root,
          staged: Boolean(options.staged),
          pathValue: process.env.PATH ?? '',
          env: process.env,
          ...(stage === undefined ? {} : { stage }),
          ...(options.base === undefined ? {} : { base: options.base }),
          ...(options.spec === undefined ? {} : { spec: options.spec }),
          ...(trustBase === undefined ? {} : { trustBase: withMovedBaseTip(root, trustBase, process.env.CONDUCTOR_BASE_TIP) }),
        });
        const result =
          source.kind === 'refused'
            ? refusedTrustBase(source.inventory, source.ref, source.detail, {
                ...(stage === undefined ? {} : { stage }),
                ...(source.notGiven === true ? { notGiven: true } : {}),
                ...(source.noPolicy === true ? { noPolicy: true } : {}),
              })
            : source.kind === 'proposal'
              ? // THE PRIMARY PATH, WITH THE TRUST BASE, AND NEVER A PREVIEW:
                // every pull-request protection keys on the trust base being
                // set, and a proposal has no preview to pass (see the type).
                // asProposal then writes the exit code, and nothing else does.
                asProposal(runAll(source.policy, runOptions(source.trustBase)))
              : runAll(source.policy, {
                  ...runOptions(source.trustBase),
                  // Only on request, never on --staged, and only with a trust
                  // base and a preview policy: a head that parsed and changed
                  // at least one role's enabled or stage.
                  ...(options.preview === true &&
                  options.staged !== true &&
                  source.trustBase !== undefined &&
                  source.previewPolicy !== null
                    ? { preview: { policy: source.previewPolicy } }
                    : {}),
                });

        const advisory = Boolean(options.advisory);

        // SARIF carries no verdict line, so --advisory has nothing to say
        // there: each finding's `properties.blocking` is the gate's own
        // decision (see output-sarif.ts) and is unaffected by this flag,
        // exactly as the text report's per-finding BLOCKING marker is.
        // One rendering for a terminal, a file, a pipe and the --text-report
        // copy: a refused run is the short form on every one of them.
        // The --text-report copy never takes the one-line nothing-staged
        // form: it is the file somebody opens for the whole answer.
        const renderTextReport = (file = false): string =>
          renderText(result, {
            verbose: Boolean(options.verbose),
            version: pkg.version,
            compact: Boolean(options.compactOnRefusal),
            advisory,
            fullWhenNothingStaged: file,
          });
        const rendered = format === 'sarif' ? `${renderSarif(result, pkg.version)}\n` : renderTextReport();
        // The SAME result, rendered a second time, never a second run: the
        // token in this file is for the run that set the exit code below.
        const textReport = options.textReport === undefined ? undefined : renderTextReport(true);

        if (options.output === undefined) {
          process.stdout.write(rendered);
        } else {
          // A failure to write is the umbrella not carrying out what it was
          // asked, so it takes the could-not-run code rather than the run's
          // own. Reporting exit 0 next to a report nobody can read is the
          // worst of the available answers: the upload step downstream would
          // fail on a missing file with no explanation here.
          writeReportFile(options.output, 'the report', rendered);
        }

        // WRITTEN LAST, after the SARIF log or stdout, and removed again in
        // the catch below if anything after it throws. A run that exits 2
        // because a write failed must never leave a finished text report on
        // disk: the action would read a clean report and publish a pass, and
        // post it as a comment, beside a red job. A text report that cannot
        // be written takes the could-not-run code, like an unwritable --output.
        if (options.textReport !== undefined && textReport !== undefined) {
          // Checked BEFORE textReportPath is set, so the catch below never
          // unlinks a path this run refused to touch.
          refuseSymlinkReportPath(options.textReport, 'the text report');
          textReportPath = options.textReport;
          writeReportFile(options.textReport, 'the text report', textReport);
        }

        if (options.output !== undefined) {
          // One line, so a CI job whose only product is an uploaded artifact
          // does not read as a job that did nothing. jobLogSummary carries
          // its own "N gate(s), N finding(s)" on an ordinary run, unchanged,
          // and a refusal sentence instead on a refused run: refusedTrustBase
          // fills result.gates and result.findings with one couldNotRun
          // outcome per enabled gate, so the plain count used to read as
          // "N gate(s), N finding(s)" on a run where nothing ran and nothing
          // was found (issue #46).
          process.stdout.write(
            `conductor run: ${jobLogSummary(result)}; verdict-token ${verdictToken(result, advisory)}; ` +
              `${format} report written to ${options.output}\n`
          );
        }
        // One plain line per gate on stderr, on every run and after the report
        // is out, so the job log says which gate did what and why without
        // anybody opening a report. stderr rather than stdout so that stdout
        // stays exactly the report (SARIF or text) for a caller that pipes it.
        // Written after the report file, so a failure above still takes the
        // catch below and these lines never describe a run that then exits 2
        // for an unwritable file.
        //
        // The last line is about this clone's setup and not about a gate
        // (issue 203): the hook init wrote is there and git does not run it.
        // Here only, never in the report, the verdict or the exit code. Not
        // asked at the ci stage or on a pull-request run, where a commit
        // hook is nobody's concern and the manifest may be the pull request's.
        const inactiveHook =
          stage === 'ci' || options.trustBase !== undefined ? null : inactiveHookNotice(root);
        // Beside it, and also the log alone: a commit no gate was enabled
        // for. Not when --gate chose the gates, which is the caller's answer.
        const uncheckedCommit =
          stage !== 'commit' ||
          options.trustBase !== undefined ||
          options.gate !== undefined ||
          source.kind === 'refused'
            ? null
            : uncheckedCommitNotice(source.policy);
        const logLines = [
          ...gateLogLines(result, process.stderr.isTTY === true ? { terminal: true } : {}),
          // The findings by name, only when the report went to a file: then
          // the log is the one place a reader of the job sees them (issue
          // 144). A report on stdout names them itself, directly above.
          ...(options.output === undefined ? [] : findingLogLines(result)),
          ...proposalLogLines(result),
          ...previewLogLines(result),
          ...versionSkewWarnings(result),
          ...pathFallbackLogLines(result),
          ...(inactiveHook === null ? [] : [`conductor: ${inactiveHook}`]),
          ...(uncheckedCommit === null ? [] : [`conductor: ${uncheckedCommit}`]),
        ];
        if (logLines.length > 0) {
          process.stderr.write(`${logLines.join('\n')}\n`);
        }
        // IN GITHUB ACTIONS, A VERSION SKEW IS ALSO AN ANNOTATION AND A
        // STEP-SUMMARY LINE, so a run on a stale gate is visible on the run's
        // page without anybody opening the log (audit 2026-10-18: every guard
        // repository's own push runs used a stale devDependency for weeks and
        // only the log said which version ran). Since 0.13.0 that gate is
        // could-not-run, decided in runGate; these lines only say so. The
        // annotation goes to stdout when stdout is not the report (--output
        // given, which is how the Action runs), and to stderr otherwise. A
        // summary that cannot be written is skipped: it never changes the
        // exit code.
        if (process.env.GITHUB_ACTIONS === 'true') {
          const annotations = versionSkewAnnotations(result);
          if (annotations.length > 0) {
            (options.output !== undefined ? process.stdout : process.stderr).write(`${annotations.join('\n')}\n`);
          }
          const summaryFile = process.env.GITHUB_STEP_SUMMARY;
          const summaryLines = versionSkewSummaryLines(result);
          if (summaryFile !== undefined && summaryFile !== '' && summaryLines.length > 0) {
            try {
              appendFileSync(summaryFile, summaryLines.map((line) => `${line}\n\n`).join(''));
            } catch {
              // The annotation and the log line above already say it.
            }
          }
        }
        process.exitCode = applyAdvisory(result.exitCode, advisory);
      } catch (err) {
        // A text report this run already wrote (or half wrote) is removed:
        // this run exits 2, and no report may say otherwise.
        if (textReportPath !== undefined) {
          try {
            unlinkSync(textReportPath);
          } catch {
            // Nothing to remove, or not removable; the exit code stands.
          }
        }
        // One line, never a stack. runGate is total, so nothing from a gate
        // reaches here; anything that does is the umbrella's own problem and
        // still must not put a local filesystem path in front of a user who
        // cannot act on it, or into a pre-commit hook's output.
        //
        // The working directory in repoRoot's "not a git repository" sentence
        // is the deliberate exception, and it is the shape of the rule rather
        // than a hole in it: the user typed the command in that directory, it
        // is the one thing they have to check, and a message that withheld it
        // would be telling somebody their directory is wrong without saying
        // which one. What the rule is really about is a path this tool knows
        // and the reader does not, in a stack frame or a message they cannot
        // act on.
        process.exitCode = fail(
          err instanceof PolicyError
            ? err.message
            : `conductor: ${err instanceof Error ? err.message : String(err)}`
        );
        // NO POLICY FILE AT ALL, IN ACTIONS: the workflow is installed and
        // checks nothing, and a red step with one stderr line was read as a
        // broken tool (issue 101). The same fixed line the refused
        // pull-request run prints goes on the run's page. Only a run with no
        // trust base reaches here with this error (a trust-base run reads the
        // policy from a ref and reports its absence itself). A summary that
        // cannot be written is skipped: the exit code is already 2.
        const summaryFile = process.env.GITHUB_STEP_SUMMARY;
        if (
          err instanceof MissingPolicyError &&
          process.env.GITHUB_ACTIONS === 'true' &&
          summaryFile !== undefined &&
          summaryFile !== ''
        ) {
          try {
            appendFileSync(summaryFile, `${NO_POLICY_LINE}\n\n`);
          } catch {
            // The line on stderr above already says there is no policy.
          }
        }
      } finally {
        if (gitShim !== null) {
          removeGitShim(gitShim);
        }
      }
    });

  program
    .command('doctor')
    .description(
      'Report the installed version of conductor and of dep-guard, vault-guard and intent-guard, and whether each is behind what is published. Reads the public npm registry; installs and changes nothing.'
    )
    .option('--json', 'print the result as one line of JSON')
    .option(
      '--run-policy-commands',
      'also run, with --version, a program that a gate\'s command: in .guardrails.yaml names. Off by default: that program is chosen by the repository, and without this flag such a gate is reported as policy-command-not-run.'
    )
    .option(
      '--project <dir>',
      'report on the repository this directory is in, instead of the current one. The root is found by walking up the file system for a .git entry; git is not started. A path that is not in a repository is refused.'
    )
    .addHelpText('after', DOCTOR_HELP_NOTES)
    .exitOverride()
    .action(async (options: { json?: boolean; project?: string; runPolicyCommands?: boolean }) => {
      try {
        // THE ONLY IMPORT OF src/doctor.ts, and through it of the registry
        // lookup: inside this action, so no other command loads either
        // (tests/doctor-import-graph.test.ts).
        const { fetchGet, renderDoctorText, repositoryBoundary, runDoctor } = await import('./doctor.js');
        // THE ROOT IS FOUND WITH THE FILE SYSTEM ALONE, never with
        // repoRoot(): that starts git, found on PATH and run in the
        // checkout, and doctor starts nothing a checkout could have placed.
        // run and init keep repoRoot(). An explicit --project that is not a
        // directory under a .git entry is a usage error.
        // With none, a directory outside any repository is not an error
        // here: "what is installed on this machine" has an answer without
        // one, from PATH alone.
        let start = process.cwd();
        if (options.project !== undefined) {
          start = path.resolve(process.cwd(), options.project);
          let isDirectory = false;
          try {
            isDirectory = statSync(start).isDirectory();
          } catch {
            // Not there at all: the same refusal.
          }
          if (!isDirectory) {
            throw new Error(`--project ${options.project}: not a directory (resolved to ${start}).`);
          }
        }
        // The root, and every directory with a .git entry above the
        // directory as written and above the directory it really is: all of
        // them are what a program must be outside of to be run.
        const found = repositoryBoundary(start);
        if (options.project !== undefined && found.boundary.length === 0) {
          throw new Error(`--project ${options.project}: not inside a git repository (resolved to ${start}).`);
        }
        const report = await runDoctor({
          repoRoot: found.root,
          boundary: found.boundary,
          boundaryUnresolved: !found.resolved,
          cwd: start,
          pathValue: process.env.PATH ?? '',
          self: { version: pkg.version, entry: fileURLToPath(import.meta.url) },
          nowMs: Date.now(),
          httpGet: fetchGet,
          runPolicyCommands: options.runPolicyCommands === true,
        });
        process.stdout.write(options.json === true ? `${JSON.stringify(report)}\n` : renderDoctorText(report));
        process.exitCode = report.exitCode;
      } catch (err) {
        // One line of printable ASCII: the message can carry the --project
        // value and the path it resolved to, which are text like any other.
        process.exitCode = fail(escapeNonAscii(oneLine(`conductor: ${err instanceof Error ? err.message : String(err)}`)));
      }
    });

  return program;
}

async function main(): Promise<void> {
  try {
    await buildProgram().parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help and --version already printed what they needed and carry
      // exitCode 0. Everything else is a bad command line, which is the
      // umbrella's "could not carry out what it was asked".
      process.exitCode = err.exitCode === 0 ? 0 : EXIT_COULD_NOT_RUN;
      return;
    }
    // The last backstop. Still one line, still no stack: an unhandled throw
    // printing a stack into a pre-commit hook's output is how a local path
    // ends up pasted into an issue.
    process.exitCode = fail(`conductor: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// realpath both sides before comparing: on macOS the OS temp directory and
// other mount points resolve through a symlink, so import.meta.url reports
// the resolved path while process.argv[1] reports whatever the caller
// typed, and a naive comparison can silently skip main() entirely.
function isMainModule(): boolean {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void main();
}
