// The one policy file.
//
// Gates are keyed by the ROLE they fill (dependencies, secrets, intent,
// secrets-history, vulnerabilities) and
// name the product filling it in a `product` field. That indirection is
// worth the extra line: a product rename, or swapping one gate for another,
// becomes a one-line edit instead of a rename of the key a repository wrote
// its CI around, and a fourth role can arrive without the schema moving.
//
// Two rules this file exists to enforce, both of them decisions rather than
// mechanics:
//
//  1. THERE IS NO SHARED SEVERITY THRESHOLD. Five products, two of them
//     external tools. Two of the family's three share a four-level scale; the
//     third scores a weighted rubric from 0 to 100, gitleaks reports match
//     or no match, and osv-scanner carries CVSS scores. A single `failOn` at
//     the top of the file would read as one decision and mean five
//     different things, so a top-level `failOn` is rejected outright
//     rather than silently ignored. Each gate keeps its own threshold in
//     its own passthrough block, spelled the way that gate spells it.
//
//  2. THE PASSTHROUGH IS ACTUALLY A PASSTHROUGH. `options` keys are the
//     gate's own long-flag names with the dashes stripped, and this file
//     never maps, renames, or interprets one. That is what keeps the
//     umbrella from growing a second, drifting copy of five CLIs, and it
//     is why a gate gains a flag without this package needing a release.
//     The only keys rejected are the handful the umbrella itself passes,
//     because two writers of the same flag is a fight the user would have
//     to debug from a stack trace.

// The 2020-12 dialect entry point, not ajv's default export: the default is
// still draft-07 and refuses a schema whose $schema names 2020-12, which is
// the dialect the shipped schema file declares.
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export const POLICY_FILE_NAME = '.guardrails.yaml';

export const GATE_ROLES = [
  'dependencies',
  'secrets',
  'intent',
  'secrets-history',
  'vulnerabilities',
] as const;
export type GateRole = (typeof GATE_ROLES)[number];

/**
 * Five products. The first three are this family's own npm packages, which
 * the Action installs. The last two are external tools the adopter installs
 * on their own machine or runner; conductor finds them on PATH and downloads
 * nothing (src/products.ts, `managed: false`).
 */
export const PRODUCTS = ['dep-guard', 'vault-guard', 'intent-guard', 'gitleaks', 'osv-scanner'] as const;
export type Product = (typeof PRODUCTS)[number];

/**
 * When a gate runs, in order, earliest first.
 *
 * Stages are CUMULATIVE: a gate runs at its own stage and at every later
 * one, so a run at `ci` runs everything that is enabled. The order of this
 * array is the whole rule, which is why it is one array rather than three
 * booleans: adding a fourth stopping point is an entry here and nothing
 * else.
 */
export const GATE_STAGES = ['commit', 'push', 'ci'] as const;
export type GateStage = (typeof GATE_STAGES)[number];

/**
 * Where each gate sits when the policy file does not say.
 *
 * Runtime is not what decides this for the three family gates: together they
 * take under a second on a staged commit; the cost is CEREMONY, and only the intent gate
 * has any, because it wants a contract approved before the work starts.
 * The other two are silent until they find something, and a secret that
 * reaches a pull request is already on a remote, so the earliest stage is
 * the only honest place for them.
 */
export const DEFAULT_STAGE_FOR_ROLE: Record<GateRole, GateStage> = {
  dependencies: 'commit',
  secrets: 'commit',
  intent: 'ci',
  // A history scan and a registry lookup are pull-request work, not
  // commit-time work: one reads every commit, the other asks a network
  // service, and neither says anything about the files being staged.
  'secrets-history': 'ci',
  vulnerabilities: 'ci',
};

/** Whether a gate at `gateStage` runs during a run asked for at `requested`. */
export function runsAtStage(gateStage: GateStage, requested: GateStage): boolean {
  return GATE_STAGES.indexOf(gateStage) <= GATE_STAGES.indexOf(requested);
}

/**
 * Which product fills which role today. Enforced on load: a policy that
 * puts dep-guard in the `secrets` role is a mistake with a confusing
 * failure mode (the secrets section of the report would carry dependency
 * findings), so it is rejected at parse time instead.
 *
 * This map is the single place a rename lands. It is not the same thing as
 * the roles being closed forever: a role gains a product by gaining an
 * entry here and an adapter, and nothing else in the schema moves.
 */
export const PRODUCT_FOR_ROLE: Record<GateRole, Product> = {
  dependencies: 'dep-guard',
  secrets: 'vault-guard',
  intent: 'intent-guard',
  'secrets-history': 'gitleaks',
  vulnerabilities: 'osv-scanner',
};

/**
 * Flags the umbrella supplies itself, per product. A policy that also sets
 * one would put two writers on the same flag, and which one won would
 * depend on that CLI's argument parser rather than on anything the user
 * could read in their own policy file.
 */
//
// Two keys are reserved for a different reason: they name conductor's OWN
// setting, written in the wrong place. `timeout-seconds` is the gate-level
// time limit, beside `enforce`; no tool has a --timeout-seconds flag, so the
// only way to write it under options is to mean conductor's key. `timeout`
// is reserved on the four tools that have no --timeout flag (each rejects
// it, so no working policy can contain it), and NOT on gitleaks, whose
// --timeout is its own deadline and works: reserving it there would refuse
// policies that pass it today. Neither reservation is a trust control: they
// match exact option keys only, and on a pull request only the base policy is
// read anyway.
export const RESERVED_OPTIONS: Record<Product, readonly string[]> = {
  // `trust-base` is reserved for all three products, and the umbrella now
  // writes it for all three. It was reserved here before dep-guard's own
  // pull-request mode shipped, deliberately: a policy file is a standing
  // document, and a key that parsed one week and was rejected the next would
  // have broken repositories on an upgrade nobody asked for. The flag it
  // names is the one that decides where a gate reads its rules from, which
  // is the last place to leave a window open.
  'dep-guard': ['format', 'staged', 'base', 'trust-base', 'timeout-seconds', 'timeout'],
  'vault-guard': ['format', 'f', 'staged', 'trust-base', 'timeout-seconds', 'timeout'],
  // `base` is reserved even though the umbrella never passes it to this gate,
  // and that is the point. The umbrella works the changed-path set out itself
  // and hands over `--paths`, because `--project` may be a temporary
  // directory holding nothing but a contract. A policy that also sets `base`
  // sends intent-guard looking for git THERE, and the run exits 2 blaming git
  // for a line in the policy file. Rejecting the key at load time is the only
  // place that failure can be explained by the thing that caused it.
  // `trust-base` is written by the umbrella on a pull-request run, and only
  // there. It is reserved unconditionally rather than only in that mode,
  // because a policy file is a standing document: a key that is accepted on a
  // push build and rejected on a pull request would be a policy file that
  // parses on one event and not the other, which is the worst place to find
  // out. It is also the one flag where two writers would be a security
  // problem rather than a confusion, since the loser decides where the gate
  // reads its rules from.
  'intent-guard': ['json', 'staged', 'project', 'paths', 'base', 'trust-base', 'timeout-seconds', 'timeout'],
  // The umbrella writes every one of these for gitleaks: the report goes to a
  // file it owns, the exit code for a leak is moved off 1 so an error and a
  // leak stop sharing a number, history is scoped by --log-opts so one
  // branch's secret cannot redden every other pull request, and the config
  // is read from the base ref on a pull request, as is the ignore file.
  gitleaks: [
    'report-format',
    'report-path',
    'exit-code',
    'log-opts',
    'config',
    'gitleaks-ignore-path',
    'ignore-gitleaks-allow',
    'redact',
    'no-banner',
    'log-level',
    // Conductor's own setting; `timeout` stays a passthrough here (see above).
    'timeout-seconds',
  ],
  // osv-scanner: the umbrella owns the format (json to stdout), the config on
  // a pull-request run, and which lockfiles are scanned (every tracked one,
  // by name; there is no directory walk and so no --recursive).
  'osv-scanner': ['format', 'config', 'lockfile', 'timeout-seconds', 'timeout'],
};

/** The keys reserved under options because they name conductor's own time limit. */
const CONDUCTOR_SETTING_KEYS: ReadonlySet<string> = new Set(['timeout-seconds', 'timeout']);

export type OptionValue = string | number | boolean | Array<string | number>;

export interface GatePolicy {
  role: GateRole;
  product: Product;
  enabled: boolean;
  /** Resolved, never absent: the file's own value or this role's default. */
  stage: GateStage;
  /**
   * Whether this gate's verdict reaches the composed exit code. Defaults to
   * true. An unenforced gate runs, reports, and appears in both output
   * formats exactly as an enforced one does; the only thing it cannot do is
   * change the exit code.
   */
  enforce: boolean;
  /**
   * Whether `--gate` switched this gate off, as opposed to the policy file.
   *
   * The two are different facts about a run and only one of them is news. A
   * gate the file disables is a standing decision somebody wrote down; a gate
   * `--gate` left out was on in the file and did not run this once, and
   * without this flag nothing downstream can tell them apart. That is what
   * made an uploaded log from a `--gate` run indistinguishable from a full
   * one, which is exactly the confusion the deferred notification exists to
   * prevent.
   */
  excludedByCli: boolean;
  /** Absolute path to the gate's executable, overriding resolution. */
  command?: string;
  /** Argument prefix used with `command` when it cannot be inferred. */
  args?: string[];
  /** Handed to the gate unchanged. */
  options: Record<string, OptionValue>;
  /**
   * The vulnerabilities gate only, and always set there: whether a finding
   * that is also on the base branch blocks (`block`, the default when the key
   * is absent) or is reported without blocking (`report`). Gate-level beside
   * `enforce`, never under `options`, which are a pure passthrough. Absent on
   * every other gate; a reader of an absent value treats it as `block`.
   */
  presentOnBase?: PresentOnBase;
  /**
   * conductor's own time limit for this gate, in whole seconds (10 to 21600,
   * the schema's bounds). Set only when the policy names the key; absent
   * means the product's profile default (src/products.ts). Gate-level beside
   * `enforce`, never under `options`. Resolved, with the test hook, by
   * `resolveTimeLimit` in src/gate-runner.ts and nowhere else.
   */
  timeoutSeconds?: number;
}

/** The two values of the vulnerabilities gate's present-on-base key. */
export type PresentOnBase = 'block' | 'report';

export interface Policy {
  version: 1;
  gates: Partial<Record<GateRole, GatePolicy>>;
  report: { format: 'text' | 'sarif' };
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}

/**
 * There is no policy file on disk at all (ENOENT, and nothing else). A
 * PolicyError, so every caller treats it as before; the run command reads
 * the subclass to say, in the Actions step summary, that the workflow is
 * present and checks nothing.
 */
export class MissingPolicyError extends PolicyError {
  constructor(message: string) {
    super(message);
    this.name = 'MissingPolicyError';
  }
}

const SCHEMA_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'schema',
  'guardrails.schema.json'
);

let validator: ValidateFunction | undefined;

/**
 * The compiled schema validator, built once. The schema is a shipped file
 * rather than an object literal in here so a user can point an editor at
 * it and get completion in their own policy file, and so the published
 * contract is a thing on disk that can be diffed between releases.
 */
type AjvConstructor = new (options: Record<string, unknown>) => {
  compile: (schema: object) => ValidateFunction;
};

function policyValidator(): ValidateFunction {
  if (validator === undefined) {
    // Ajv ships as CommonJS with an interop default; under NodeNext the
    // namespace object is what an `import` binds, so the constructor has to
    // be reached through `.default` when it is there. The cast is the price
    // of that interop, and it is kept to this one line.
    const imported = Ajv2020 as unknown as { default?: AjvConstructor };
    const AjvCtor = (imported.default ?? (Ajv2020 as unknown as AjvConstructor)) as AjvConstructor;
    const ajv = new AjvCtor({ allErrors: true, strict: false, useDefaults: false });
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object;
    validator = ajv.compile(schema);
  }
  return validator;
}

function describeErrors(errors: ValidateFunction['errors'], source: string): string {
  const lines = (errors ?? []).map((error) => {
    const where = error.instancePath === '' ? '(root)' : error.instancePath;
    // Name the offending key. Ajv puts it in a different param depending on
    // which keyword failed, and an error that says only "property name must
    // be valid" makes the user hunt for which one, which is exactly the
    // moment a config-file error is most annoying.
    const params = (error.params ?? {}) as Record<string, unknown>;
    const offender = params.additionalProperty ?? params.propertyName;
    const extra = offender === undefined ? '' : `: ${String(offender)}`;
    return `  ${where} ${error.message ?? 'is invalid'}${extra}`;
  });
  return `${source} is not a valid policy file:\n${lines.join('\n')}`;
}

/**
 * Why one reserved key is reserved.
 *
 * The general sentence, at the bottom, is that the umbrella writes that exact
 * flag itself, and it is true of most of these keys. Two keys are reserved
 * although the umbrella writes no such flag, and that is what
 * policy.test.ts pins: format on vault-guard, and base on intent-guard. The
 * test derives the flags gateArgs actually writes and holds that
 * reserved-without-writing list to exactly those two, so another one cannot
 * be added without saying why. trust-base, and base on dep-guard, get their
 * own messages as well, because the umbrella writes those flags only on some
 * runs and the general sentence would send somebody looking for a flag that
 * is not on the command line of the run they are debugging.
 */
function reservedReason(product: Product, role: GateRole, key: string): string {
  if (CONDUCTOR_SETTING_KEYS.has(key)) {
    return key === 'timeout-seconds'
      ? "timeout-seconds is conductor's own limit for this gate. Set it beside enforce, as " +
          `gates.${role}.timeout-seconds, not under options.`
      : "This gate has no --timeout flag; conductor's own limit is " +
          `gates.${role}.timeout-seconds, beside enforce.`;
  }
  if (key === 'trust-base') {
    return (
      'That flag says where a gate reads its rules from, and on a pull-request run the umbrella ' +
      'writes it itself, pointing at the base ref it read its own policy from. A value here ' +
      'would be a second writer of the flag that decides the trust boundary, set in the file ' +
      "the pull request controls. Use the umbrella own --trust-base instead."
    );
  }
  if (product === 'intent-guard' && key === 'base') {
    return (
      'The umbrella works the changed-path set out itself and passes --paths, because ' +
      '--project may be a temporary directory holding only a contract. A --base here ' +
      'would be resolved against that directory, where there is no repository. ' +
      "Use the umbrella's own --base instead."
    );
  }
  if (product === 'dep-guard' && key === 'base') {
    return (
      'On a pull-request run the umbrella writes --base to this gate itself, pointing at the ' +
      'same ref as --trust-base, so a value here would be a second writer of the flag that ' +
      'decides what changed. Otherwise the umbrella passes --staged on a staged run, and a ' +
      "base here would fight it: dep-guard's own CLI refuses --staged and --base together. On " +
      'a plain run the umbrella passes neither flag, and a base here would silently decide ' +
      'what that run compares dependencies against, without going through the trust base the ' +
      'umbrella itself decided. Leave it off; the umbrella decides it either way.'
    );
  }
  if (product === 'vault-guard' && key === 'format') {
    return (
      'The umbrella writes this option itself under its short name, -f json. A --format here ' +
      'is a second writer of the same option, and which one wins depends on that CLI argument ' +
      'parser. The report format is chosen with the umbrella own --format.'
    );
  }
  const external = EXTERNAL_RESERVED_REASONS[product]?.[key];
  if (external !== undefined) {
    return `The umbrella passes --${key} to ${product} itself. ${external}`;
  }
  return (
    `The umbrella passes that flag to ${product} itself, and two writers of one flag ` +
    'would resolve differently depending on that CLI argument parser.'
  );
}

/**
 * Why each flag the umbrella writes for an external tool is the umbrella's.
 * Every one of them is written; the sentence says what a second writer would
 * break, which for these tools is a verdict rather than a formatting detail.
 */
const EXTERNAL_RESERVED_REASONS: Partial<Record<Product, Record<string, string>>> = {
  gitleaks: {
    'report-format':
      'The report is parsed as JSON; another format would make every run unparseable.',
    'report-path':
      'The report goes to a file the umbrella owns and reads back; pointing it elsewhere would ' +
      'leave the umbrella nothing to read.',
    'exit-code':
      'The umbrella moves the leak exit code to 3 because gitleaks also exits 1 on an error; ' +
      'another value would make a crash read as a leak, or a leak read as clean.',
    'log-opts':
      'The umbrella scopes history to HEAD, or to base..HEAD on a pull request, so a secret on ' +
      'another branch cannot redden this one. Narrow the scan in .gitleaks.toml instead.',
    config:
      'On a pull request the config is read from the base ref, so the pull request cannot ' +
      'allowlist what it adds. Commit .gitleaks.toml instead.',
    'gitleaks-ignore-path':
      'On a pull request the ignore file is read from the base ref, so the pull request cannot ' +
      'ignore the fingerprint of the leak it adds. Commit .gitleaksignore instead.',
    'ignore-gitleaks-allow':
      'On a pull request inline gitleaks:allow comments are ignored, because an inline allow ' +
      'lives in the tree being judged and the pull request controls it. A legitimate allow ' +
      'belongs in the base ref .gitleaks.toml allowlist or .gitleaksignore.',
    redact:
      'Findings reach a pull-request comment and a SARIF upload; the umbrella keeps secrets ' +
      'redacted in the report it reads.',
    'no-banner': 'The banner is noise on stderr, which the report shows when a gate fails.',
    'log-level':
      'The umbrella depends on gitleaks ERR lines to tell a failed scan from a clean one: gitleaks ' +
      'reports a git failure as exit 0 with an empty report. A lower level would silence them and ' +
      'turn a scan that never happened into a pass, so the umbrella pins it at info.',
  },
  'osv-scanner': {
    format: 'The output is parsed as JSON from stdout; another format would make every run unparseable.',
    config:
      'On a pull request the config is read from the base ref, so the pull request cannot ' +
      'ignore the advisory it introduces. Commit osv-scanner.toml instead.',
    lockfile:
      'The umbrella hands osv-scanner every tracked lockfile by name, so no lockfile is left ' +
      'out by a policy line or by a .gitignore entry.',
  },
};

/**
 * Parses and validates policy YAML.
 *
 * `source` is only used in error messages, so the same function serves the
 * file loader and the tests without either needing a temporary directory.
 */
export function parsePolicy(text: string, source: string): Policy {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new PolicyError(`${source} is not valid YAML: ${(err as Error).message}`);
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PolicyError(`${source} must contain a mapping at the top level.`);
  }

  const validate = policyValidator();
  if (!validate(raw)) {
    throw new PolicyError(describeErrors(validate.errors, source));
  }

  const document = raw as {
    version: 1;
    gates: Record<string, Record<string, unknown>>;
    report?: { format?: 'text' | 'sarif' };
  };

  const gates: Partial<Record<GateRole, GatePolicy>> = {};

  for (const role of GATE_ROLES) {
    const entry = document.gates[role];
    if (entry === undefined) {
      continue;
    }

    const product = entry.product as Product;
    if (PRODUCT_FOR_ROLE[role] !== product) {
      throw new PolicyError(
        `${source}: the "${role}" role is filled by ${PRODUCT_FOR_ROLE[role]}, not ${product}. ` +
          'Gates are keyed by role; put the product in the role it fills.'
      );
    }

    const options = (entry.options ?? {}) as Record<string, OptionValue>;
    for (const key of Object.keys(options)) {
      if (RESERVED_OPTIONS[product].includes(key)) {
        throw new PolicyError(
          `${source}: "${key}" under gates.${role}.options is reserved. ` +
            reservedReason(product, role, key)
        );
      }
    }

    // Only the vulnerabilities gate has a base comparison to apply the key to.
    // On another gate it would read as a promise nothing keeps, so it is
    // refused rather than ignored.
    const presentOnBase = entry['present-on-base'] as PresentOnBase | undefined;
    if (presentOnBase !== undefined && role !== 'vulnerabilities') {
      throw new PolicyError(
        `${source}: gates.${role}.present-on-base is set, but only the vulnerabilities gate ` +
          '(osv-scanner) compares a pull request with its base, so the key has nothing to decide ' +
          `on the ${role} gate. Remove it there.`
      );
    }

    const command = entry.command as string | undefined;
    if (command !== undefined && !path.isAbsolute(command)) {
      throw new PolicyError(
        `${source}: gates.${role}.command must be an absolute path, got "${command}". ` +
          'A bare name would be resolved against PATH, which is what resolution already does; ' +
          'the override exists to name a build PATH cannot reach.'
      );
    }

    gates[role] = {
      role,
      product,
      enabled: entry.enabled === undefined ? true : Boolean(entry.enabled),
      // The schema has already refused anything outside the enum, so the
      // only two cases left are "the file said one" and "it did not".
      stage: (entry.stage as GateStage | undefined) ?? DEFAULT_STAGE_FOR_ROLE[role],
      // Defaults to true, and the schema has already refused anything that
      // is not a boolean. Enforcement is the state a gate is in unless
      // somebody wrote down that it is not.
      enforce: entry.enforce === undefined ? true : Boolean(entry.enforce),
      // Nothing on the command line has been read at this point, so no gate
      // can have been excluded by one yet.
      excludedByCli: false,
      ...(command === undefined ? {} : { command }),
      ...(entry.args === undefined ? {} : { args: entry.args as string[] }),
      options,
      // Absent means block: a policy written before the key existed blocks
      // on every known vulnerability, so no policy is loosened by an upgrade.
      ...(role === 'vulnerabilities' ? { presentOnBase: presentOnBase ?? 'block' } : {}),
      // Only when the key is present: an absent key is the profile default,
      // decided in resolveTimeLimit, never a value frozen in here.
      ...(entry['timeout-seconds'] === undefined
        ? {}
        : { timeoutSeconds: entry['timeout-seconds'] as number }),
    };
  }

  return {
    version: 1,
    gates,
    report: { format: document.report?.format ?? 'text' },
  };
}

/** Reads the policy file at a repository root. */
export function loadPolicy(repoRoot: string): Policy {
  const filePath = path.join(repoRoot, POLICY_FILE_NAME);
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    const message =
      `No ${POLICY_FILE_NAME} in ${repoRoot}. Run "conductor init" to write one. ` +
      'The umbrella deliberately has no implicit default policy: a run that gates a commit ' +
      'should be explainable from a file in the repository, not from a built-in.';
    // Only a file that is not there is "missing". One that is there and
    // cannot be read (permissions, a directory at that name) keeps the same
    // sentence and is not told to run init.
    throw (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      ? new MissingPolicyError(message)
      : new PolicyError(message);
  }
  return parsePolicy(text, POLICY_FILE_NAME);
}

export interface CliOverrides {
  /** Restrict the run to these roles, whatever the policy enabled. */
  gates?: GateRole[];
}

/**
 * Layer three of the precedence chain.
 *
 * Layer one is each product's own config file, which the umbrella never
 * writes or reads. Layer two is this policy file, delivered to the child as
 * command-line flags, which every one of the three treats as higher
 * precedence than its own config. Layer three is a flag on the umbrella's
 * own command line, and in v0.1 that is exactly one thing: restricting the
 * run to named roles. There is deliberately no umbrella flag that rewrites
 * a gate's threshold, because a threshold means something different in each
 * product and a single flag would have to pick one meaning silently.
 */
export function applyCliOverrides(policy: Policy, overrides: CliOverrides): Policy {
  if (overrides.gates === undefined) {
    return policy;
  }

  for (const role of overrides.gates) {
    if (policy.gates[role] === undefined) {
      throw new PolicyError(
        `--gate ${role} was asked for, but ${POLICY_FILE_NAME} declares no "${role}" gate.`
      );
    }
  }

  const gates: Partial<Record<GateRole, GatePolicy>> = {};
  for (const role of GATE_ROLES) {
    const gate = policy.gates[role];
    if (gate === undefined) {
      continue;
    }
    const named = overrides.gates.includes(role);
    gates[role] = {
      ...gate,
      enabled: named,
      // Only a gate that WAS on and is not now. A gate the policy file had
      // already switched off was not excluded by this flag, and reporting it
      // as such would read the user's own standing decision back to them as
      // something the command line did.
      excludedByCli: !named && gate.enabled,
    };
  }

  return { ...policy, gates };
}

/** Enabled gates in role order, so a report's section order never depends on file order. */
export function enabledGates(policy: Policy): GatePolicy[] {
  return GATE_ROLES.map((role) => policy.gates[role]).filter(
    (gate): gate is GatePolicy => gate !== undefined && gate.enabled
  );
}

/**
 * The gates a run starts at `requested`, in role order; every enabled gate
 * when no stage is asked for. The one answer for the run and for `conductor
 * init --hook`, which refuses a hook that would start none at commit.
 */
export function gatesAtStage(policy: Policy, requested: GateStage | undefined): GatePolicy[] {
  return enabledGates(policy).filter((gate) => requested === undefined || runsAtStage(gate.stage, requested));
}

/**
 * Flags that take NO value, per product, read from each gate's own `--help`
 * (osv-scanner 2.4.0 `scan source`, gitleaks 8.30.1 `git`, dep-guard 0.17.0
 * and vault-guard 1.12.1 `scan`, intent-guard 1.10.2 `check`, and 1.10.3
 * `check` again for issue 161, which lists the same flags). Two readers:
 *
 *  - gateArgEntries in resolve.ts: the word after one of these is NOT its
 *    value, so `osv-scanner scan source -r .` keeps `.` as a positional scan
 *    target (re-review 2026-10-28, R1). Any flag not listed stays
 *    fail-closed there: the word after it is read as its value. A wrong
 *    entry would let a value be read as a positional, which leaves a
 *    directory unvetted, so entries come only from a gate's own help text.
 *  - renderOptionFlags below: a `true` option whose gate lists `--no-<key>`
 *    and not `--<key>` is not rendered (issue 161).
 */
export const NO_VALUE_FLAGS: Record<Product, readonly string[]> = {
  'osv-scanner': [
    '-r', '--recursive', '--no-ignore', '--include-git-root', '--serve', '--offline',
    '--offline-vulnerabilities', '--download-offline-databases', '--no-resolve',
    '--allow-no-lockfiles', '--all-packages', '--all-vulns',
    '--experimental-flag-deprecated-packages', '--experimental-no-default-plugins', '-h', '--help',
  ],
  gitleaks: [
    '-v', '--verbose', '--pre-commit', '--staged', '--ignore-gitleaks-allow', '--no-banner',
    '--no-color', '--redact', '-h', '--help',
  ],
  'dep-guard': ['--staged', '--online', '--no-online', '-h', '--help'],
  'vault-guard': ['--staged', '-h', '--help'],
  'intent-guard': ['--staged', '--no-require-frozen', '--log', '--json', '-h', '--help', '-v', '--version'],
};

/**
 * Whether `--<key>` is a spelling the gate does not have while `--no-<key>`
 * is: its own help lists only the negation. The gate's default for such a
 * flag is then on (a `--no-` flag exists to turn a default off), so a policy
 * value `true` asks for exactly the default, and rendering it would hand the
 * gate an option it refuses (issue 161: intent-guard 1.10.3 `check
 * --require-frozen` exits 1 with "unknown option", which every directly
 * spawned run reported as unparseable output).
 *
 * General across gates, not an intent-guard case: gitleaks `banner` and
 * `color` and osv-scanner `ignore` and `resolve` take the same path. The
 * premise is the table's: NO_VALUE_FLAGS lists only value-less flags, so
 * this reads "the gate has a value-less --no-<key> and no value-less
 * --<key>". A gate with a VALUED --<key> beside a value-less --no-<key>
 * would wrongly lose `true`; no gate has that shape today.
 */
function onlyNegatedSpelling(key: string, product: Product): boolean {
  const known = NO_VALUE_FLAGS[product];
  return known.includes(`--no-${key}`) && !known.includes(`--${key}`);
}

/**
 * Renders a passthrough option bag as child-process arguments.
 *
 * Keys are sorted so two policy files that differ only in key order produce
 * the same command line, which is what makes a run reproducible and a
 * report diffable.
 *
 * `product` is required so every caller renders what that gate accepts:
 * `true` is `--key`, except where the gate's own help has only `--no-key`
 * (onlyNegatedSpelling), where it is nothing.
 */
export function renderOptionFlags(options: Record<string, OptionValue>, product: Product): string[] {
  const args: string[] = [];
  for (const key of Object.keys(options).sort()) {
    const value = options[key];
    if (value === true) {
      if (!onlyNegatedSpelling(key, product)) {
        args.push(`--${key}`);
      }
    } else if (value === false) {
      // Both dep-guard and intent-guard spell a negated boolean this way,
      // and it is commander's own convention, so it is the one negation
      // rendering that is right without the umbrella knowing the flag.
      args.push(`--no-${key}`);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        args.push(`--${key}`, String(item));
      }
    } else {
      args.push(`--${key}`, String(value));
    }
  }
  return args;
}
