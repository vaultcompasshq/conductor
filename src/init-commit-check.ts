// What a commit would check under the policy file `conductor init` leaves
// behind, and the sentences init prints about it.
//
// A hook beside a policy under which no gate runs at commit lets every commit
// through with nothing checked, and looks installed. So init asks the run's
// own question (gatesAtStage) of the file it is about to leave in place, and
// refuses the hook when the answer is no gate. Nothing here starts a gate or
// reads a gate's own config.

import path from 'node:path';

import { breakHashMarker, escapeNonAscii, oneLine, summaryField } from './escape.js';
import { runGit } from './git.js';
import { readIfExists } from './init-manifest.js';
import { detectGates, nodePrefixOf, renderPolicy } from './init-policy.js';
import { frozenNativeContractPath } from './intent-prepare.js';
import { installName } from './normalize.js';
import {
  DEFAULT_STAGE_FOR_ROLE,
  GATE_ROLES,
  POLICY_FILE_NAME,
  PRODUCT_FOR_ROLE,
  enabledGates,
  gatesAtStage,
  parsePolicy,
} from './policy.js';
import type { GatePolicy, GateRole, Policy, Product } from './policy.js';
import { osvLockfileKind } from './products.js';
import { CANDIDATES, resolveGateBinary } from './resolve.js';

const POLICY_DOC = 'https://github.com/vaultcompasshq/conductor/blob/main/docs/policy-file.md';

/** The two roles a fresh policy runs at commit, in role order. */
const COMMIT_ROLES: readonly GateRole[] = GATE_ROLES.filter((role) => DEFAULT_STAGE_FOR_ROLE[role] === 'commit');

/** What gets past a commit while a role that runs there by default does not. */
const UNCHECKED: Partial<Record<GateRole, string>> = {
  dependencies: 'a hallucinated or tampered dependency',
  secrets: 'a credential',
};

/** The policy file as this init leaves it: the one on disk, or the one it is about to write. */
export interface PolicyInEffect {
  path: string;
  /** False when the file is not there yet, so init writes `text`. */
  exists: boolean;
  text: string;
  /** Null when `text` does not parse; `error` then says why, on one line. */
  policy: Policy | null;
  error: string | null;
  /** Where each gate's binary was found, for the gates that were. */
  detected: ReadonlyMap<GateRole, string>;
}

export function policyInEffect(root: string, pathValue: string): PolicyInEffect {
  const file = path.join(root, POLICY_FILE_NAME);
  const existing = readIfExists(file);
  const detected = detectGates(root, pathValue);
  const text = existing ?? renderPolicy(detected, frozenNativeContractPath(root));
  const found = { path: file, exists: existing !== undefined, text, detected };
  try {
    return { ...found, policy: parsePolicy(text, POLICY_FILE_NAME), error: null };
  } catch (err) {
    // The parser's message spans lines and quotes the file.
    const message = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
    return { ...found, policy: null, error: summaryField(message, 300) };
  }
}

const named = (role: GateRole, product: Product = PRODUCT_FOR_ROLE[role]): string => `${role} (${product})`;

/** A path to show in a sentence, as printable ASCII on one line. */
const shown = (file: string): string => `"${breakHashMarker(escapeNonAscii(oneLine(file)))}"`;

const withStages = (gates: readonly GatePolicy[]): string =>
  gates.map((gate) => `${named(gate.role, gate.product)} at stage ${gate.stage}`).join(', ');

const installCommand = `npm install -D ${COMMIT_ROLES.map((role) => installName(PRODUCT_FOR_ROLE[role])).join(' ')}`;

export interface HookSituation {
  /** A conductor hook already on disk, as a path to show, or null. */
  conductorHook: string | null;
  /** A hook that is not blank is on disk where git or init would look, conductor's or not. */
  hookInPlace: boolean;
  platform: NodeJS.Platform;
}

/**
 * Why --hook is refused under this policy, or null when at least one gate
 * would run at commit. A file that does not parse is a different state: the
 * hook would refuse every commit, so that text never says nothing is checked.
 */
export function hookRefusalFor(policy: PolicyInEffect, situation: HookSituation): string | null {
  const { conductorHook, platform } = situation;
  if (policy.policy === null) {
    return (
      `${POLICY_FILE_NAME} cannot be read as a policy: ${policy.error}. So init cannot tell which gates would run ` +
      'at commit, and a hook would refuse every commit until the file is fixed. ' +
      (conductorHook === null
        ? ''
        : `The conductor hook at ${shown(conductorHook)} is installed and was not changed: it refuses every commit ` +
          'until then. ') +
      'Fix the file, then run "conductor init --hook" again.'
    );
  }
  if (gatesAtStage(policy.policy, 'commit').length > 0) {
    return null;
  }

  const enabled = enabledGates(policy.policy);
  const state =
    enabled.length === 0
      ? `no gate is enabled in ${POLICY_FILE_NAME}`
      : `the gates enabled in ${POLICY_FILE_NAME} all run later: ${withStages(enabled)}`;
  const installed =
    conductorHook === null
      ? ''
      : `The conductor hook at ${shown(conductorHook)} is still installed and was not changed: each commit runs it, ` +
        'and it runs no gate. ';
  let fix: string;
  if (platform === 'win32') {
    fix = `Windows is not supported yet, so a gate installed here is not found either: run the gates in CI (${POLICY_DOC}).`;
  } else if (policy.exists) {
    fix =
      `Install the gates you want (${installCommand}), set enabled: true and stage: commit for them in ` +
      `${POLICY_FILE_NAME}, which init never rewrites, then run "conductor init --hook" again.`;
  } else {
    fix =
      `Install them (${installCommand}), then either delete ${POLICY_FILE_NAME} or set enabled: true for them in it, ` +
      'since init never rewrites that file, and run "conductor init --hook" again.';
  }
  return (
    `A commit would run no gate, so the hook would let every commit through with nothing checked: ${state}. ` +
    `${installed}By default two roles run at commit: ${COMMIT_ROLES.map((role) => named(role)).join(' and ')}. ${fix}`
  );
}

const roleOf = (product: Product): GateRole =>
  GATE_ROLES.find((candidate) => PRODUCT_FOR_ROLE[candidate] === product) as GateRole;

/** Why this gate does not stop a commit under `policy`; empty when it does. */
function whyNotStopping(policy: Policy, role: GateRole): string[] {
  const gate = policy.gates[role];
  if (gate === undefined || !gate.enabled) {
    return ['it is not enabled'];
  }
  return [
    ...(gatesAtStage(policy, 'commit').includes(gate) ? [] : [`it runs at stage ${gate.stage}`]),
    ...(gate.enforce ? [] : ['it has enforce: false']),
  ];
}

/**
 * Why --adopt may not replace a hook that runs `products`, its owner first,
 * or null. That hook blocks a commit today, so the policy has to make every
 * one of those gates do it: enabled, enforced, and at stage commit. Its
 * options are not compared (adoptNotes). Null under a file that does not
 * parse, which hookRefusalFor already refuses.
 */
export function adoptRefusalFor(policy: PolicyInEffect, products: readonly Product[]): string | null {
  const parsed = policy.policy;
  if (parsed === null) {
    return null;
  }
  const dropped = products
    .map((product) => ({ product, role: roleOf(product) }))
    .map((gate) => ({ ...gate, why: whyNotStopping(parsed, gate.role) }))
    .filter(({ why }) => why.length > 0);
  if (dropped.length === 0) {
    return null;
  }
  const [owner, ...others] = products;
  return (
    `--adopt would replace ${owner}'s own hook, ` +
    (others.length === 0 ? '' : `which also names ${others.join(' and ')}, `) +
    `and under ${POLICY_FILE_NAME} ` +
    dropped
      .map(({ role, product, why }) => `${named(role, product)} would no longer stop a commit: ${why.join(' and ')}`)
      .join('; ') +
    `. Your hook was not changed. Under ${dropped.map(({ role }) => `"${role}:"`).join(' and ')} in ` +
    `${POLICY_FILE_NAME} set enabled: true, enforce: true and stage: commit, ` +
    (dropped.some(({ product }) => product === 'intent-guard')
      ? 'and under "intent:" remove require-frozen: false if it is there, which lets a commit with no contract through, '
      : '') +
    (dropped.some(({ product }) => product !== owner)
      ? 'or, if the hook does not run it, take that name out of the hook, '
      : '') +
    'then run "conductor init --hook --adopt" again.'
  );
}

/**
 * One warning for each gate of a hook --adopt replaces: what the policy file
 * starts it with from now on. Which of the two command lines is stricter is
 * the reader's to judge, and is not claimed.
 */
export function adoptNotes(policy: PolicyInEffect, products: readonly Product[]): string[] {
  return products.map((product) => {
    const role = roleOf(product);
    const gate = policy.policy?.gates[role];
    const options = Object.entries(gate?.options ?? {}).map(
      ([key, value]) => `${key}: ${Array.isArray(value) ? JSON.stringify(value) : String(value)}`
    );
    const command = [...(gate?.command === undefined ? [] : [gate.command]), ...(gate?.args ?? [])].join(' ');
    const has =
      command === '' && options.length === 0
        ? 'no command and no options'
        : `${command === '' ? 'no command' : `command: ${command}`}; ` +
          (options.length === 0 ? 'no options' : `options: ${options.join(', ')}`);
    return (
      `WARNING: --adopt replaces the hook's own ${product} command line with what ${POLICY_FILE_NAME} has for ` +
      `${named(role, product)}: ${summaryField(has, 400)}. A check the old hook made with other settings may be lost, ` +
      'so compare the two.'
    );
  });
}

export interface NoteOptions extends HookSituation {
  /** --adopt is replacing the hook in place, so it checks nothing from now on. */
  adopting: boolean;
  root: string;
  /** --hook was given. */
  wantsHook: boolean;
  /** --hook was given and the hook was refused. */
  refused: boolean;
  /** The PATH the hook's gates are looked up on, the directories it records included. */
  hookPathValue: string;
}

/** The warnings about what will and will not be checked, most severe first. */
export function commitWarnings(policy: PolicyInEffect, options: NoteOptions): string[] {
  const windows = options.platform === 'win32';
  const warnings: string[] = [];
  const atCommit = policy.policy === null ? [] : gatesAtStage(policy.policy, 'commit');

  if (windows) {
    warnings.push(
      'WARNING: Windows is not supported yet. Gates are looked up by their POSIX names, so ' +
        (policy.policy === null
          ? `none is found, and ${POLICY_FILE_NAME} does not parse, so which gates it enables is not known. `
          : atCommit.length === 0
          ? 'none is found, and none is enabled at commit: conductor checks nothing at commit on this machine. '
          : `a gate enabled in ${POLICY_FILE_NAME} is not found on this machine and cannot run here. `) +
        `Run the gates in CI instead (${POLICY_DOC}).` +
        (options.conductorHook === null
          ? ''
          : ` A conductor hook is installed at ${shown(options.conductorHook)}: "conductor init --revert" takes ` +
            'back what init wrote, that hook included.')
    );
  }
  if (policy.policy === null) {
    return warnings;
  }

  if (!policy.exists && enabledGates(policy.policy).length === 0) {
    warnings.push(
      `WARNING: no gate is enabled. None was found on this machine, so every gate is off in ${POLICY_FILE_NAME}, and ` +
        '"conductor run" and CI will report that nothing was checked and exit 0. init never rewrites that file: ' +
        (windows
          ? 'set enabled: true by hand for the gates CI is to run. '
          : `after installing the gates, either delete ${POLICY_FILE_NAME} and run init again, or set enabled: true ` +
            'by hand. ') +
        `Full example: ${POLICY_DOC}`
    );
  }

  // Somebody else's hook may be checking the very thing, a gate's own one
  // above all, so beside it the sentence is about conductor only.
  const otherHook = options.hookInPlace && options.conductorHook === null && !options.adopting;
  const passes = (role: GateRole, conductorOnly = otherHook): string =>
    conductorOnly ? `conductor would let ${UNCHECKED[role]} commit` : `${UNCHECKED[role]} will commit`;
  for (const role of COMMIT_ROLES) {
    const gate = policy.policy.gates[role];
    if (gate === undefined || !gate.enabled) {
      warnings.push(`WARNING: ${named(role)} is off: ${passes(role)}.`);
    } else if (!atCommit.includes(gate)) {
      warnings.push(`WARNING: ${named(role)} runs at stage ${gate.stage}, not at commit: ${passes(role)}.`);
    }
  }
  // A gate that prints and does not stop: the two default ones always, any
  // other only where nothing at commit stops anything. One that is not found
  // prints nothing either, and the last loop says so instead.
  const noneEnforced = atCommit.every((gate) => !gate.enforce);
  const unenforced = atCommit.filter(
    (gate) => !gate.enforce && (COMMIT_ROLES.includes(gate.role) || (options.wantsHook && noneEnforced))
  );
  const missing = atCommit.filter((gate) => !canStart(gate, options));
  // A missing enforced gate blocks every commit, so nothing "will commit".
  const conductorOnly = otherHook || missing.some((gate) => gate.enforce);
  for (const gate of unenforced) {
    if (!missing.includes(gate)) {
      warnings.push(
        `WARNING: ${named(gate.role, gate.product)} has enforce: false: conductor's hook prints what it finds and does ` +
          `not stop the commit${COMMIT_ROLES.includes(gate.role) ? `, so ${passes(gate.role, conductorOnly)}` : ''}.`
      );
    }
  }

  if (policy.exists) {
    for (const [role, file] of policy.detected) {
      if (policy.policy.gates[role]?.enabled === false) {
        warnings.push(
          `WARNING: ${named(role)} is installed (${shown(file)}) and is disabled in ${POLICY_FILE_NAME}. init never ` +
            'rewrites that file: set enabled: true there to run it.'
        );
      }
    }
  }

  for (const gate of missing.filter((candidate) => options.wantsHook || unenforced.includes(candidate))) {
    const names =
      gate.command === undefined
        ? CANDIDATES[gate.product].map((candidate) => candidate.name).join(' or ')
        : shown(gate.command);
    warnings.push(
      `WARNING: ${named(gate.role, gate.product)} is enabled at commit and ${names} was not found: ` +
        (gate.enforce
          ? `${options.refused ? 'a conductor hook would' : 'the hook will'} block every commit until it is installed.`
          : 'with enforce: false a commit goes through without it.')
    );
  }
  return warnings;
}

function canStart(gate: GatePolicy, options: NoteOptions): boolean {
  try {
    return resolveGateBinary(gate, options.root, options.hookPathValue) !== null;
  } catch {
    // A `command:` that names no file: the run could not start the gate.
    return false;
  }
}

/** One line per gate of a NEW policy file: where it was found, or where it was looked for. */
export function lookupNotes(policy: PolicyInEffect, root: string): string[] {
  if (policy.exists) {
    return [];
  }
  return GATE_ROLES.map((role) => {
    const file = policy.detected.get(role);
    if (file === undefined) {
      const names = CANDIDATES[PRODUCT_FOR_ROLE[role]].map((candidate) => candidate.name).join(' or ');
      return (
        `Gate not found: ${named(role)}. Looked for ${names} in node_modules/.bin at the git root of this checkout, ` +
        'then in each directory on PATH.'
      );
    }
    if (path.dirname(file) === path.join(root, 'node_modules', '.bin')) {
      return `Gate found: ${named(role)} at ${shown(path.relative(root, file))} in this checkout.`;
    }
    const prefix = nodePrefixOf(file);
    return `Gate found: ${named(role)} at ${shown(file)}${
      prefix === null ? '' : `, installed under the Node at ${shown(prefix)}`
    }.`;
  });
}

/** Said when the vulnerabilities gate is on and git tracks nothing for it to read. */
export function lockfileNotes(policy: PolicyInEffect, root: string): string[] {
  const gate = policy.policy?.gates.vulnerabilities;
  if (gate?.enabled !== true) {
    return [];
  }
  // The run's own listing: tracked files only (src/gate-runner.ts).
  const listing = runGit(root, ['ls-files', '-z'], { maxBuffer: 64 * 1024 * 1024 });
  if (listing.error !== undefined || listing.status !== 0) {
    return [];
  }
  if (listing.stdout.split('\0').some((file) => osvLockfileKind(file) !== null)) {
    return [];
  }
  return [
    `Note: ${named(gate.role, gate.product)} is enabled and git tracks no lockfile it reads in this repository, so it ` +
      'has nothing to scan until one is added to git.',
  ];
}

/**
 * For a run at stage commit under `policy`: one sentence when no gate is
 * enabled there, or null. Words for the job log only.
 */
export function uncheckedCommitNotice(policy: Policy): string | null {
  if (gatesAtStage(policy, 'commit').length > 0) {
    return null;
  }
  const enabled = enabledGates(policy);
  return (
    'this commit was checked by no gate: ' +
    (enabled.length === 0
      ? `no gate is enabled in ${POLICY_FILE_NAME}.`
      : `every gate enabled in ${POLICY_FILE_NAME} runs later (${withStages(enabled)}).`) +
    ' Set enabled: true and stage: commit there for a gate that is to run at commit.'
  );
}
