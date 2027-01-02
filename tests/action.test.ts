// The composite Action, read as a file rather than trusted as prose.
//
// Nothing in CI type-checks a workflow file, and a broken one fails on
// somebody else's pull request rather than on this repository's suite. So
// the action is parsed here and the command line it builds is asserted, the
// same way every other command line in this package is.

import { afterAll, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { NATIVE_CONTRACT_PATHS } from '../src/intent-prepare.js';
import type { GateOutcome } from '../src/gate-runner.js';
import type { Finding } from '../src/envelope.js';
import {
  INTENT_SPEC_LINES,
  TRUST_BASE_LINES,
  controlChangesPointer,
  findingSummaryLines,
  gateSummaryLines,
  nextStepLines,
  renderText,
} from '../src/output-text.js';
import { type RunResult, refusedTrustBase } from '../src/run.js';
import { PRODUCTS } from '../src/policy.js';
import { profileFor } from '../src/products.js';
import { childEnv, shimGit } from './helpers/child-env.js';
import { CLEAN_DEP_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ActionFile {
  name?: string;
  description?: string;
  inputs?: Record<string, { default?: string; description?: string; required?: boolean }>;
  outputs?: Record<string, { value?: string; description?: string }>;
  runs?: {
    using?: string;
    steps?: Array<{
      name?: string;
      shell?: string;
      run?: string;
      env?: Record<string, string>;
      id?: string;
      if?: string;
    }>;
  };
}

const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as ActionFile;

const steps = action.runs?.steps ?? [];
const script = steps.map((step) => step.run ?? '').join('\n');

// Each step's own script, by id. Not "the step mentioning conductor": three
// steps now name the same package, so a search like that returns whichever
// one happens to be first and proves nothing about the one under test.
//
// `script` (every step joined) is for claims that are genuinely about the
// whole file, such as "no step reaches into node_modules". A claim about what
// the gates are RUN with belongs to gatesScript, or it passes on a line in
// another step that happens to look similar.
const gatesScript = steps.find((step) => step.id === 'gates')?.run ?? '';
/**
 * The line the gates step writes to the job summary for a report's next-step
 * line: the same gate and address, but where the full report is instead of
 * CLI flags, which a workflow cannot add to the command the Action ran. These
 * runs set no GITHUB_EVENT_NAME, so not a pull request event: the line names
 * the SARIF log and no comment (tests/next-step.test.ts covers the events).
 */
function summaryNextStep(line: string): string {
  return line.replace(
    / Full report: add --gate [a-z-]+ --verbose to the same command\. /,
    ' Full report: the SARIF log this action wrote. '
  );
}
const validateScript = steps.find((step) => step.id === 'validate')?.run ?? '';
const installScript = steps.find((step) => step.id === 'install')?.run ?? '';

function stepEnv(id: string): Record<string, string> {
  return steps.find((step) => step.id === id)?.env ?? {};
}

describe('action.yml', () => {
  it('is a composite action, so it adds no container and no second runner', () => {
    expect(action.runs?.using).toBe('composite');
  });

  it('gives every step an explicit shell, which composite steps require', () => {
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(step.shell).toBe('bash');
    }
  });

  it('runs the ci stage by default, so every enabled gate runs', () => {
    expect(action.inputs?.stage?.default).toBe('ci');
    expect(gatesScript).toMatch(/--stage "\$STAGE"/);
  });

  it('asks for SARIF into a file the caller can upload', () => {
    expect(gatesScript).toMatch(/--format sarif/);
    expect(gatesScript).toMatch(/--output/);
  });

  it('exposes that path as an output rather than making the caller guess it', () => {
    expect(action.outputs?.sarif).toBeDefined();
    expect(action.outputs?.sarif?.value).toContain('outputs.sarif');
  });

  it('runs the umbrella from the install prefix and never out of the tree it is judging', () => {
    // node_modules is the head's own install, chosen by the head's own
    // lockfile. Running the umbrella from there hands a pull request the
    // program that judges it, which is the one thing this action must not do.
    //
    // Comment lines are stripped first, the same as the SHA rule below: the
    // action explains at length why node_modules is never reached into, and a
    // rule that fired on the explanation would push the explanation out of
    // the file.
    const code = script
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');

    expect(code).not.toMatch(/node_modules/);
    // By absolute path into the install prefix, which satisfies this rule
    // more strongly than a PATH lookup did: PATH is something a workflow can
    // prepend to, and runner.temp is not the tree being judged.
    expect(gatesScript).toMatch(/^\s*"\$CONDUCTOR_BIN" "\$\{ARGS\[@\]\}"/m);
    expect(stepEnv('gates')['CONDUCTOR_BIN']).toMatch(/runner\.temp/);
  });

  it('plumbs through the three variables the pull-request flow reads', () => {
    const env = steps.flatMap((step) => Object.keys(step.env ?? {}));
    expect(env).toContain('GITHUB_EVENT_PATH');
    expect(env).toContain('GITHUB_BASE_REF');
    expect(env).toContain('GITHUB_HEAD_REF');
  });

  it('passes --base only when a ref was actually named', () => {
    // The base-ref input, not github.base_ref: left empty, the umbrella reads
    // GITHUB_BASE_REF itself and treats an empty value as "not a pull
    // request". Passing --base unconditionally would hand it the literal ref
    // "origin/" on every push build and fail it closed for no reason.
    expect(gatesScript).toMatch(/if \[ -n "\$BASE_REF" \]/);
  });

  it('takes the exit code from conductor rather than from the last thing in the script', () => {
    expect(gatesScript).toMatch(/set -eu/);
  });

  it('builds its arguments as an array and expands it quoted', () => {
    // A string built with += and expanded bare is word-split and then
    // glob-expanded by the shell. An output or spec input containing a space
    // becomes two arguments, and one containing a bracket or a star is
    // matched against the workspace, so the gate is handed whatever happens
    // to be checked out.
    expect(gatesScript).toMatch(/ARGS=\(/);
    expect(gatesScript).toMatch(/"\$\{ARGS\[@\]\}"/);
    expect(gatesScript).not.toMatch(/conductor \$ARGS/);
    expect(gatesScript).not.toMatch(/ARGS="\$ARGS/);
  });

  it('quotes every input it puts into the argument list', () => {
    // Only the lines that build or run the argument list: those are where an
    // unquoted expansion changes what the gate is asked to do.
    const argumentLines = gatesScript
      .split('\n')
      .filter((line) => line.includes('ARGS'))
      .join('\n');

    for (const name of ['BASE_REF', 'TRUST_BASE', 'TRUST_BASE_SHA', 'SPEC', 'STAGE', 'OUTPUT']) {
      const quoted = new RegExp(`"\\$${name}"`, 'g');
      // (?![A-Z_]) so TRUST_BASE is not tripped by the longer TRUST_BASE_SHA.
      expect(argumentLines.replace(quoted, '')).not.toMatch(new RegExp(`\\$${name}(?![A-Z_])`));
    }
  });

  it('reports the SARIF path relative to the workspace, not to the working directory', () => {
    // A caller whose checkout is in a subdirectory otherwise gets a path that
    // does not resolve from where the upload step runs.
    expect(action.outputs?.sarif?.value).toMatch(/steps\./);
    expect(gatesScript).toMatch(/GITHUB_OUTPUT/);
    expect(gatesScript).toMatch(/WORKDIR/);
  });

  it('publishes that path before running the gates, so a failed run still has one', () => {
    // The log is most worth uploading on the run that failed, and the
    // caller's upload step is the one with if: always() on it.
    expect(gatesScript.indexOf('GITHUB_OUTPUT')).toBeGreaterThan(-1);
    expect(gatesScript.indexOf('GITHUB_OUTPUT')).toBeLessThan(
      gatesScript.indexOf('"${ARGS[@]}"')
    );
  });
});

/**
 * The `advisory` input: findings never fail the run, a gate that could not
 * run always does. The gates step's own ARGS array is what actually
 * decides this, so it is proven here by RUNNING that script with a
 * conductor stub that records its argv, not by pattern-matching the YAML.
 */
describe('action.yml: the advisory input', () => {
  it('exists, defaults to "false", so an existing consumer is unaffected', () => {
    expect(action.inputs?.advisory).toBeDefined();
    expect(action.inputs?.advisory?.default).toBe('false');
  });

  it('documents that a gate which could not run is unaffected', () => {
    const description = String(action.inputs?.advisory?.description ?? '');
    expect(description.toLowerCase()).toMatch(/could not run/);
  });

  /**
   * Runs the real gates step script with `conductor` replaced by a stub that
   * records its own argv, so the wiring from the input's env var to the
   * built ARGS array is proven by execution rather than a substring match.
   * No git needed: GITHUB_BASE_REF is left empty, so the trust-base fetch
   * branch is never reached.
   */
  function runGatesForAdvisory(advisory: string): { status: number; argv: string[] } {
    const dir = tempDir();
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const record = path.join(dir, 'conductor-argv.txt');
    writeFileSync(record, '');
    const conductorShim = path.join(bin, 'conductor');
    writeFileSync(
      conductorShim,
      `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg" >> ${JSON.stringify(record)}; done\nexit 0\n`
    );
    chmodSync(conductorShim, 0o755);
    const githubOutput = path.join(dir, 'github-output.txt');
    writeFileSync(githubOutput, '');

    const result = spawnSync('bash', ['-c', gatesScript], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        CONDUCTOR_BIN: conductorShim,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_EVENT_PATH: '',
        GITHUB_BASE_REF: '',
        GITHUB_HEAD_REF: '',
        BASE_REF: '',
        TRUST_BASE: '',
        SPEC: '',
        STAGE: 'ci',
        OUTPUT: 'conductor.sarif',
        WORKDIR: '.',
        ADVISORY: advisory,
      },
    });
    return {
      status: result.status ?? -1,
      argv: readFileSync(record, 'utf8').split('\n').filter((line) => line.length > 0),
    };
  }

  it(
    'adds --advisory to the gates invocation only when the input is exactly "true"',
    () => {
      // Mutation proof: dropping the `if [ "${ADVISORY:-}" = "true" ]` guard
      // (always appending --advisory, or never appending it) turns one of
      // these two red without touching the other. Changing the comparison to
      // `!= "false"`, or to an alternation like `= "true" || = "yes"`, would
      // pass both of these unchanged, which is exactly why the negative
      // cases below exist: 'false' alone does not distinguish an exact-match
      // guard from a not-equal-false or a multi-value one.
      const on = runGatesForAdvisory('true');
      expect(on.status).toBe(0);
      expect(on.argv).toContain('--advisory');

      const off = runGatesForAdvisory('false');
      expect(off.status).toBe(0);
      expect(off.argv).not.toContain('--advisory');
    }
  );

  it(
    'never adds --advisory for a near-miss value: wrong case, a truthy-looking word, "1", or empty',
    () => {
      // The actual mutation this exercise caught in review: changing the
      // gates step's guard from `[ "${ADVISORY:-}" = "true" ]` to
      // `[ "${ADVISORY:-}" != "false" ]` (or to `= "true" || = "yes"`) left
      // the test above fully green, because it only ever drove 'true' and
      // 'false'. Every value here is something a workflow author could
      // plausibly type for a boolean-shaped input without it being the exact
      // string "true" the Action's own YAML boolean semantics require.
      for (const value of ['TRUE', 'yes', '1', '']) {
        const result = runGatesForAdvisory(value);
        expect([value, result.status]).toEqual([value, 0]);
        expect([value, result.argv.includes('--advisory')]).toEqual([value, false]);
      }
    }
  );
});

/**
 * Pull-request mode, as the action enters it.
 *
 * Nothing in CI type-checks a workflow file, so the shape of the command line
 * this builds is asserted here or nowhere. The one that would be silent is
 * passing a SHA: a run with `--trust-base ${{ github.sha }}` reports
 * pull-request mode as on while every rule still comes from the tree being
 * judged. The umbrella refuses that, but the action must not produce it.
 */
describe('action.yml enters pull-request mode', () => {
  it('passes the full commit id the fetch step published when the event set a base, never a ref name (B2)', () => {
    expect(gatesScript).toContain('ARGS+=(--trust-base "$TRUST_BASE_SHA")');
    expect(gatesScript).not.toMatch(/--trust-base "(origin|refs)\//);
  });

  it('passes nothing when GITHUB_BASE_REF is empty, which is every push build', () => {
    // Actions defines the variable and leaves it EMPTY outside a pull
    // request, so an unconditional pass would hand every push the literal
    // ref "origin/" and fail it closed for no reason.
    expect(gatesScript).toMatch(/elif \[ -n "\$\{GITHUB_BASE_REF:-\}" \]/);
  });

  it('never builds the ref out of a commit SHA', () => {
    // github.sha on a pull_request event IS the merge commit, which is HEAD,
    // and head.sha is a different commit carrying HEAD's tree whenever the
    // base has not moved. Either one puts the rules back in the tree being
    // judged.
    // Comment lines are stripped first: the comment in the action explains
    // why neither SHA is used, and a rule that fired on the explanation would
    // push the explanation out of the file.
    //
    // The one permitted reader is the fetch step, issue 159: it takes each of
    // the two under one name. The second half of this test proves only that the
    // env values appear nowhere but in those comparison lines, not that the
    // step writes or publishes the right commit: a first_parent assigned from
    // $head or from the second parent passes here. The issue 159 behavior tests
    // below, which assert the published id and the private ref, cover that.
    const COMPARED_ONLY = ['CONDUCTOR_RUN_SHA', 'CONDUCTOR_PR_HEAD_SHA'];
    const code = [
      ...steps.flatMap((step) =>
        Object.entries(step.env ?? {})
          .filter(([key]) => !(step.id === 'fetch-base' && COMPARED_ONLY.includes(key)))
          .map(([, value]) => value)
      ),
      ...script.split('\n').filter((line) => !line.trim().startsWith('#')),
    ].join('\n');

    expect(code).not.toMatch(/github\.sha/);
    expect(code).not.toMatch(/head\.sha/);

    const uses = script.split('\n').filter((line) => COMPARED_ONLY.some((name) => line.includes(name)));
    expect(uses.map((line) => line.trim())).toEqual([
      // The checkout has to contain the pull request: these can only stop the step.
      'if [ -n "${CONDUCTOR_PR_HEAD_SHA:-}" ]; then',
      'if [ "$head_id" = "$CONDUCTOR_PR_HEAD_SHA" ]; then has_head=1; fi',
      'if [ "$line" = "parent $CONDUCTOR_PR_HEAD_SHA" ]; then has_head=1; fi',
      'if [ "$has_head" -ne 1 ] && ! git merge-base --is-ancestor "$CONDUCTOR_PR_HEAD_SHA" "$head_id" >/dev/null 2>&1; then',
      expect.stringMatching(/^fail "the checked-out commit does not contain this pull request /),
      '[ "$head" = "${CONDUCTOR_RUN_SHA:-}" ] || return 1',
      '[ "${parent_ids[2]}" = "${CONDUCTOR_PR_HEAD_SHA:-}" ] || return 1',
    ]);
  });

  it('reads every value from the environment rather than expanding it into the script', () => {
    // An expression expanded inside a run block is pasted in as source text
    // before the shell sees it, so a value carrying a quote rewrites the
    // script. The trust base decides where the rules come from, which makes
    // it the worst possible place for that.
    const env = steps.flatMap((step) => Object.keys(step.env ?? {}));
    expect(env).toContain('TRUST_BASE');
    expect(gatesScript).not.toMatch(/\$\{\{/);
  });

  it('declares TRUST_BASE in the validate step, so the pull-request refusal below can read it', () => {
    // Nothing else in this file drives the validate step's own env mapping:
    // `env` above only proves SOME step declares TRUST_BASE, which the gates
    // step already did before issue #58. Deleting the validate step's own
    // copy of this line would leave every test in "action.yml refuses an
    // explicit trust-base input on a pull request" green for the wrong
    // reason, because runValidate builds its child's environment from
    // scratch (see runValidateScript below) rather than from this mapping --
    // this is the one assertion that would actually go red.
    expect(stepEnv('validate').TRUST_BASE).toBe('${{ inputs.trust-base }}');
  });

  it('lets a caller name the ref explicitly', () => {
    expect(action.inputs?.['trust-base']).toBeDefined();
    expect(action.inputs?.['trust-base']?.default).toBe('');
    expect(gatesScript).toMatch(/if \[ -n "\$TRUST_BASE" \]/);
  });

  it('offers no value that switches pull-request mode off', () => {
    // Base-ref judging is the floor, not a knob. On a pull_request event the
    // workflow file itself runs from the pull request's own ref, so an
    // opt-out input would be settable by the pull request the mode exists to
    // judge: the knob and the thing it protects against are the same file.
    expect(gatesScript).not.toMatch(/"\$TRUST_BASE" = "off"/);
    expect(String(action.inputs?.['trust-base']?.description)).toMatch(
      /no value that turns pull-request mode off/
    );
  });
});

/**
 * Issue #58: dep-guard's own base input took the stronger line for its base
 * input in 0.8.0, refusing an explicit value outright on a pull_request
 * event. conductor's own trust-base input now does the same, in the validate
 * step -- modelled on the backward-pin rule above, same event test
 * (GITHUB_BASE_REF non-empty), same accept-only-if-clean shape. Driven by
 * running the real validate step's script, the same device the backward-pin
 * suite uses, not by pattern-matching the YAML.
 */
describe('action.yml refuses an explicit trust-base input on a pull request', () => {
  it(
    'refuses it on a pull_request event, naming the event, the value given, and the fix',
    () => {
      // Mutation proof: dropping the `-n "${TRUST_BASE:-}"` half of the guard
      // (always refusing on a pull_request event) turns the accepted
      // "no input given" case below red; dropping the
      // `-n "${GITHUB_BASE_REF:-}"` half turns the "off a pull_request event"
      // case below red.
      const run = runValidate({}, { GITHUB_BASE_REF: 'main', TRUST_BASE: 'refs/heads/feature/x' });

      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/trust-base/);
      expect(run.stderr).toMatch(/pull_request/);
      expect(run.stderr).toContain('refs/heads/feature/x');
      expect(run.stderr).toMatch(/remove the input/i);
      expect(run.stderr).toContain('fetches the base branch');
    }
  );

  it('accepts the same input off a pull_request event, where it exists for exactly this', () => {
    const run = runValidate({}, { GITHUB_BASE_REF: '', TRUST_BASE: 'refs/heads/feature/x' });
    expect(run.status).toBe(0);
  });

  it('does not refuse a pull_request event when no trust-base input was given at all', () => {
    // The ordinary case: the action derives origin/$GITHUB_BASE_REF itself
    // (see "action.yml enters pull-request mode" above), and this rule must
    // never stand in the way of that.
    const run = runValidate({}, { GITHUB_BASE_REF: 'main' });
    expect(run.status).toBe(0);
  });
});

/**
 * The base-ref fetch, run for real against a real (if tiny) git remote.
 *
 * A shallow checkout is what actions/checkout gives a consumer by default
 * (fetch-depth: 1, the head commit alone), so origin/$GITHUB_BASE_REF is
 * simply not in that checkout and conductor's own git reads refuse it as a
 * ref that does not resolve. One real consumer team hit exactly this and
 * worked around it with their own fetch step; this suite runs the gates
 * step's actual script -- not a regex over it -- against a real shallow
 * clone, with `conductor` replaced by a no-op stub and `git` replaced by a
 * pass-through shim that also logs every `fetch` invocation, so "did it
 * fetch" and "did it skip the fetch" are both answered by what git actually
 * did rather than by a pattern match on the YAML.
 */
describe('action.yml shallow-fetches the trust base for a pull-request run', () => {
  function git(args: string[], cwd: string): string {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} in ${cwd} failed: ${result.stderr ?? result.stdout ?? ''}`);
    }
    return result.stdout ?? '';
  }

  function resolves(ref: string, cwd: string): boolean {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd, encoding: 'utf8' })
      .status === 0;
  }

  /**
   * A bare "origin" carrying two branches, "main" (the base) and "feature"
   * (the head, one commit ahead), plus a shallow, single-branch clone of
   * "feature" only. That last part is the actions/checkout default shape on
   * a pull_request event: fetch-depth 1, the head branch alone. origin/main
   * does not resolve in the clone until something fetches it.
   */
  function makeShallowCheckout(): { workdir: string; origin: string } {
    const origin = tempDir();
    git(['init', '--quiet', '--bare', '-b', 'main'], origin);

    const seed = tempDir();
    git(['clone', '--quiet', origin, seed], os.tmpdir());
    git(['config', 'user.email', 'test@example.com'], seed);
    git(['config', 'user.name', 'Test'], seed);
    writeFileSync(path.join(seed, 'file.txt'), 'base\n');
    git(['add', '-A'], seed);
    git(['commit', '--quiet', '-m', 'base'], seed);
    git(['push', '--quiet', 'origin', 'main'], seed);

    git(['checkout', '--quiet', '-b', 'feature'], seed);
    writeFileSync(path.join(seed, 'file.txt'), 'feature\n');
    git(['add', '-A'], seed);
    git(['commit', '--quiet', '-m', 'feature'], seed);
    git(['push', '--quiet', 'origin', 'feature'], seed);

    const workdir = tempDir();
    git(
      // file:// on purpose: git ignores --depth for a plain-path local clone,
      // which made this fixture a full clone with the base branch merely
      // not fetched, not the shallow shape actions/checkout produces.
      ['clone', '--quiet', '--depth', '1', '--branch', 'feature', '--no-tags', `file://${origin}`, workdir],
      os.tmpdir()
    );
    git(['config', 'user.email', 'test@example.com'], workdir);
    git(['config', 'user.name', 'Test'], workdir);

    // The step fetches from GITHUB_SERVER_URL/GITHUB_REPOSITORY.git, never
    // from the remote named origin: a file:// "server" whose acme/widgets.git
    // is the bare repository.
    const server = tempDir();
    mkdirSync(path.join(server, 'acme'), { recursive: true });
    symlinkSync(origin, path.join(server, 'acme', 'widgets.git'));
    serverFor.set(workdir, server);

    return { workdir, origin };
  }

  const serverFor = new Map<string, string>();
  const PRIVATE_REF = 'refs/conductor/trust-base';
  const TOKEN = 'ghs_supersecrettokenvalue';

  const fetchScript = steps.find((step) => step.id === 'fetch-base')?.run ?? '';

  const fileLines = (file: string): string[] =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);

  /**
   * Runs the "Fetch the trust base" step's own script for real, with `git`
   * replaced by a pass-through shim that records every `fetch` invocation's
   * argv and the GIT_CONFIG_* environment it was started with.
   */
  function runFetchScript(
    workdir: string,
    overrides: Record<string, string> = {},
    shimOptions: {
      /** A sh snippet run right after a SUCCESSFUL real `git fetch`, with $REAL_GIT set. */
      afterFetch?: string;
      /** Every `git update-ref` fails, as a lock file or a permissions problem would make it. */
      failUpdateRef?: boolean;
      /** A sh line the shim runs before anything else, with the call's own "$@". */
      shimLine?: string;
    } = {}
  ): {
    status: number;
    output: string;
    fetchLog: string[];
    fetchEnvLog: string[];
    /** The subcommands of every git call that had TRUST_BASE_TOKEN in its environment. */
    tokenSeenBy: string[];
    /** One line per git call: the configuration it was given on its command line, then its subcommand. */
    pinLog: string[];
    sha: string | null;
    /** The fetched tip, published only when the run moved past it. */
    baseTip: string | null;
    /** The summary reason, published only when the step stopped the run. */
    stopReason: string | null;
    /** Every verdict= line the step published. */
    verdicts: string[];
    /** What the step appended to the job summary. */
    summary: string;
  } {
    const bin = tempDir();
    const fetchLogPath = path.join(tempDir(), 'git-fetch-calls.txt');
    writeFileSync(fetchLogPath, '');
    const fetchEnvLogPath = path.join(tempDir(), 'git-fetch-env.txt');
    writeFileSync(fetchEnvLogPath, '');
    const tokenSeenPath = path.join(tempDir(), 'git-token-seen.txt');
    writeFileSync(tokenSeenPath, '');
    const pinLogPath = path.join(tempDir(), 'git-pins.txt');
    writeFileSync(pinLogPath, '');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const gitShim = path.join(bin, 'git');
    writeFileSync(
      gitShim,
      [
        '#!/bin/sh',
        `REAL_GIT=${JSON.stringify(realGit)}`,
        // The step puts configuration on the command line ahead of the
        // subcommand. Taken off here so "$1" is the subcommand below, logged,
        // and handed back to the real git exactly as given, never added.
        'PINS=""',
        'while [ "$1" = "-c" ]; do PINS="$PINS -c $2"; shift 2; done',
        `printf '%s|%s\\n' "$PINS" "$1" >> ${JSON.stringify(pinLogPath)}`,
        // Every git call that inherited the token, by subcommand.
        `if [ -n "\${TRUST_BASE_TOKEN:-}" ]; then printf '%s\\n' "$1" >> ${JSON.stringify(tokenSeenPath)}; fi`,
        shimOptions.failUpdateRef === true ? 'if [ "$1" = "update-ref" ]; then exit 1; fi' : '',
        shimOptions.shimLine ?? '',
        'if [ "$1" = "fetch" ]; then',
        `  printf '%s\\n' "$*" >> ${JSON.stringify(fetchLogPath)}`,
        `  printf 'COUNT=%s;KEY0=%s;VALUE0=%s;KEY1=%s;VALUE1=%s;KEY2=%s;VALUE2=%s\\n' "$GIT_CONFIG_COUNT" "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0" "$GIT_CONFIG_KEY_1" "$GIT_CONFIG_VALUE_1" "$GIT_CONFIG_KEY_2" "$GIT_CONFIG_VALUE_2" >> ${JSON.stringify(fetchEnvLogPath)}`,
        '  "$REAL_GIT" $PINS "$@"',
        '  rc=$?',
        `  if [ "$rc" -eq 0 ]; then ${shimOptions.afterFetch ?? ':'}; fi`,
        '  exit $rc',
        'fi',
        'exec "$REAL_GIT" $PINS "$@"',
        '',
      ].join('\n')
    );
    chmodSync(gitShim, 0o755);

    const githubOutput = path.join(tempDir(), 'github-output.txt');
    writeFileSync(githubOutput, '');
    const githubSummary = path.join(tempDir(), 'github-summary.md');
    writeFileSync(githubSummary, '');

    const result = spawnSync('bash', ['-c', fetchScript], {
      cwd: workdir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_STEP_SUMMARY: githubSummary,
        GITHUB_BASE_REF: 'main',
        GITHUB_SERVER_URL: `file://${serverFor.get(workdir) ?? '/nonexistent'}`,
        GITHUB_REPOSITORY: 'acme/widgets',
        TRUST_BASE_TOKEN: TOKEN,
        ...overrides,
      },
    });

    const shaLine = fileLines(githubOutput).find((line) => line.startsWith('sha='));
    const baseTipLine = fileLines(githubOutput).find((line) => line.startsWith('base-tip='));
    const stopReasonLine = fileLines(githubOutput).find((line) => line.startsWith('stop-reason='));
    return {
      status: result.status ?? -1,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      fetchLog: fileLines(fetchLogPath),
      fetchEnvLog: fileLines(fetchEnvLogPath),
      tokenSeenBy: fileLines(tokenSeenPath),
      pinLog: fileLines(pinLogPath),
      sha: shaLine === undefined ? null : shaLine.slice('sha='.length),
      baseTip: baseTipLine === undefined ? null : baseTipLine.slice('base-tip='.length),
      stopReason: stopReasonLine === undefined ? null : stopReasonLine.slice('stop-reason='.length),
      verdicts: fileLines(githubOutput).filter((line) => line.startsWith('verdict=')),
      summary: readFileSync(githubSummary, 'utf8'),
    };
  }

  /** A fetch step that stopped the run: failed, one verdict, one summary line, no commit id. */
  function expectFetchCouldNotRun(run: ReturnType<typeof runFetchScript>, reason: string): void {
    expect(run.status).toBeGreaterThan(0);
    expect(run.sha).toBeNull();
    expect(run.verdicts).toEqual(['verdict=could-not-run']);
    expect(run.stopReason).toBe(reason);
    expect(run.summary).toBe(`conductor verdict: could-not-run (the "Fetch the trust base" step failed: ${reason})\n\n`);
  }

  /**
   * Runs the gates step's own script with `conductor` replaced by a stub that
   * records its argv AND its whole environment. The step has no token in its
   * env mapping, so none is supplied here either, exactly as on a runner.
   */
  function runGatesScript(
    workdir: string,
    overrides: Record<string, string> = {}
  ): { status: number; output: string; conductorArgv: string[]; conductorEnv: string; ran: boolean } {
    const bin = tempDir();
    const conductorShim = path.join(bin, 'conductor');
    const conductorArgvPath = path.join(tempDir(), 'conductor-argv.txt');
    const conductorEnvPath = path.join(tempDir(), 'conductor-env.txt');
    writeFileSync(conductorArgvPath, '');
    writeFileSync(conductorEnvPath, '');
    writeFileSync(
      conductorShim,
      `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> ${JSON.stringify(conductorArgvPath)}; done\nenv >> ${JSON.stringify(conductorEnvPath)}\nexit 0\n`
    );
    chmodSync(conductorShim, 0o755);

    const githubOutput = path.join(tempDir(), 'github-output.txt');
    writeFileSync(githubOutput, '');

    // Only the variables the step's own env mapping declares (plus PATH),
    // never the parent's: the mapping is the whole of what a runner gives it.
    const declared = Object.fromEntries(
      Object.keys(stepEnv('gates')).map((key) => [key, ''])
    );
    const result = spawnSync('bash', ['-c', gatesScript], {
      cwd: workdir,
      encoding: 'utf8',
      env: {
        ...declared,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        // The step invokes the umbrella by absolute path now, so the stub has
        // to be reachable that way rather than only through PATH.
        CONDUCTOR_BIN: conductorShim,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_EVENT_PATH: '',
        GITHUB_BASE_REF: 'main',
        GITHUB_HEAD_REF: 'feature',
        BASE_REF: '',
        TRUST_BASE: '',
        TRUST_BASE_SHA: '',
        SPEC: '',
        STAGE: 'ci',
        OUTPUT: 'conductor.sarif',
        WORKDIR: '.',
        ...overrides,
      },
    });

    return {
      status: result.status ?? -1,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      conductorArgv: fileLines(conductorArgvPath),
      conductorEnv: readFileSync(conductorEnvPath, 'utf8'),
      // The gates step also asks the binary `run --help` (a capability probe),
      // so "ran the gates" means it was handed the run's own arguments.
      ran: fileLines(conductorArgvPath).includes('--stage'),
    };
  }

  const realBaseSha = (workdir: string): string =>
    git(['rev-parse', 'refs/heads/main'], `${serverFor.get(workdir)}/acme/widgets.git`).trim();

  it('the fetch is its OWN step, runs only on a pull request, and is the ONLY step whose env carries the token (B1)', () => {
    const fetchStep = steps.find((step) => step.id === 'fetch-base');
    expect(fetchStep).toBeDefined();
    expect(fetchStep?.if).toMatch(/github\.base_ref != ''/);
    expect(Object.keys(stepEnv('fetch-base'))).toContain('TRUST_BASE_TOKEN');
    // The gates step has no token in its env at all, so conductor and every
    // gate it spawns inherit none, on any event.
    for (const key of Object.keys(stepEnv('gates'))) {
      expect(key).not.toMatch(/TOKEN/i);
    }
    for (const value of Object.values(stepEnv('gates'))) {
      expect(String(value)).not.toContain('github.token');
    }
    expect(gatesScript).not.toContain('TRUST_BASE_TOKEN');
  });

  it('on a push event (no base ref) the gates step runs with no token and passes no trust base (B1)', () => {
    const { workdir } = makeShallowCheckout();
    const run = runGatesScript(workdir, { GITHUB_BASE_REF: '' });
    expect(run.status).toBe(0);
    expect(run.ran).toBe(true);
    expect(run.conductorArgv).not.toContain('--trust-base');
    expect(run.conductorEnv).not.toMatch(/TOKEN/);
    expect(run.conductorEnv).not.toContain(TOKEN);
  });

  it('fetches the base into the private ref from the explicit server URL and publishes the FULL commit id', () => {
    const { workdir } = makeShallowCheckout();
    expect(resolves(PRIVATE_REF, workdir)).toBe(false);

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(run.fetchLog.length).toBe(1);
    expect(run.fetchLog[0]).toMatch(/--depth=1/);
    expect(run.fetchLog[0]).toContain(`file://${serverFor.get(workdir)}/acme/widgets.git`);
    expect(run.fetchLog[0]).toContain(`+refs/heads/main:${PRIVATE_REF}`);
    // Never the remote named origin, and never a refs/remotes destination.
    expect(run.fetchLog[0]).not.toMatch(/\borigin\b/);
    expect(run.fetchLog[0]).not.toContain('refs/remotes');
    expect(run.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(run.sha).toBe(realBaseSha(workdir));
    expect(git(['rev-parse', PRIVATE_REF], workdir).trim()).toBe(run.sha);
  });

  it('a full commit id trust base works end to end: the gates step hands conductor exactly that id, never a ref name (B2)', () => {
    const { workdir } = makeShallowCheckout();
    const fetched = runFetchScript(workdir);
    const run = runGatesScript(workdir, { TRUST_BASE_SHA: fetched.sha ?? '' });
    expect(run.status).toBe(0);
    const passed = run.conductorArgv[run.conductorArgv.indexOf('--trust-base') + 1];
    expect(passed).toBe(fetched.sha);
    expect(passed).toMatch(/^[0-9a-f]{40}$/);
  });

  it('the gates step refuses to run conductor when a pull request has no trust base id (fetch did not run)', () => {
    const { workdir } = makeShallowCheckout();
    const run = runGatesScript(workdir, { TRUST_BASE_SHA: '' });
    expect(run.status).toBe(2);
    expect(run.ran).toBe(false);
    expect(run.output).toMatch(/trust base/);
  });

  it('never puts the token in argv: it travels as an http extraheader in GIT_CONFIG_* environment variables', () => {
    const { workdir } = makeShallowCheckout();
    const run = runFetchScript(workdir);

    for (const line of run.fetchLog) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString('base64'));
    }
    const env = run.fetchEnvLog[0] ?? '';
    // Count 2: the first entry resets any extraheader checkout persisted for
    // this server, the second carries ours (basic auth, x-access-token, as
    // actions/checkout writes it).
    expect(env).toContain('COUNT=2');
    expect(env).toMatch(/KEY0=http\.file:\/\/.*\/\.extraheader;VALUE0=;/);
    expect(env).toMatch(/KEY1=http\.file:\/\/.*\/\.extraheader;/);
    expect(env).toContain(
      `VALUE1=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`
    );
    expect(run.output).not.toContain(TOKEN);
  });

  it("appends to a caller's GIT_CONFIG_* instead of overwriting it", () => {
    const { workdir } = makeShallowCheckout();
    const run = runFetchScript(workdir, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'Caller',
    });
    const env = run.fetchEnvLog[0] ?? '';
    expect(env).toContain('COUNT=3');
    expect(env).toContain('KEY0=user.name;VALUE0=Caller;');
    expect(env).toMatch(/KEY1=http\..*\/\.extraheader;VALUE1=;/);
    expect(run.status).toBe(0);
  });

  it('replaces a stale private ref, and never writes or moves refs/remotes/origin/<base> (C1)', () => {
    const { workdir } = makeShallowCheckout();
    git(['fetch', '--quiet', 'origin', 'main:refs/remotes/origin/main'], workdir);
    const crafted = git(['rev-parse', 'HEAD'], workdir).trim();
    git(['update-ref', 'refs/remotes/origin/main', crafted], workdir);
    git(['update-ref', PRIVATE_REF, crafted], workdir);

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(git(['rev-parse', PRIVATE_REF], workdir).trim()).toBe(realBaseSha(workdir));
    expect(git(['rev-parse', 'refs/remotes/origin/main'], workdir).trim()).toBe(crafted);
  });

  it('keeps a full clone full: no --depth when the checkout is not shallow (C2 interplay)', () => {
    const { workdir } = makeShallowCheckout();
    git(['fetch', '--quiet', '--unshallow', 'origin'], workdir);
    expect(git(['rev-parse', '--is-shallow-repository'], workdir).trim()).toBe('false');

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(run.fetchLog.length).toBe(1);
    expect(run.fetchLog[0]).not.toMatch(/--depth/);
    expect(git(['rev-parse', '--is-shallow-repository'], workdir).trim()).toBe('false');
    expect(resolves(PRIVATE_REF, workdir)).toBe(true);
  });

  it('on fetch failure the step FAILS (non-zero, no id published), removes a stale private ref and leaves refs/remotes/origin/* alone (B2, N1)', () => {
    const { workdir } = makeShallowCheckout();
    git(['fetch', '--quiet', 'origin', 'main:refs/remotes/origin/main'], workdir);
    const remoteBefore = git(['rev-parse', 'refs/remotes/origin/main'], workdir).trim();
    git(['update-ref', PRIVATE_REF, git(['rev-parse', 'HEAD'], workdir).trim()], workdir);
    const urlBefore = git(['remote', 'get-url', 'origin'], workdir).trim();

    const run = runFetchScript(workdir, { GITHUB_REPOSITORY: 'acme/no-such-repo' });

    expect(run.status).not.toBe(0);
    expect(run.sha).toBeNull();
    expect(run.output).toMatch(/::error::/);
    expect(run.output).toMatch(/could not be fetched/);
    expect(run.output).toMatch(/contents: read/);
    expect(run.output).not.toMatch(/conductor will refuse/);
    expect(resolves(PRIVATE_REF, workdir)).toBe(false);
    expect(git(['rev-parse', 'refs/remotes/origin/main'], workdir).trim()).toBe(remoteBefore);
    expect(git(['remote', 'get-url', 'origin'], workdir).trim()).toBe(urlBefore);
  });

  it('a TAG named refs/conductor/trust-base plus a failed fetch does not become the trust base: the step fails, no id (B2)', () => {
    const { workdir } = makeShallowCheckout();
    const head = git(['rev-parse', 'HEAD'], workdir).trim();
    git(['tag', PRIVATE_REF, head], workdir);

    const run = runFetchScript(workdir, { GITHUB_REPOSITORY: 'acme/no-such-repo' });

    expect(run.status).not.toBe(0);
    expect(run.sha).toBeNull();
    // Nothing published means the gates step (TRUST_BASE_SHA empty) refuses.
    const gates = runGatesScript(workdir, { TRUST_BASE_SHA: run.sha ?? '' });
    expect(gates.ran).toBe(false);
    expect(gates.status).toBe(2);
  });

  it('a planted private ref plus a lock file fails closed, never using the planted ref (B3)', () => {
    const { workdir } = makeShallowCheckout();
    const crafted = git(['rev-parse', 'HEAD'], workdir).trim();
    git(['update-ref', PRIVATE_REF, crafted], workdir);
    // Blocks both the fetch's update and the delete: "cannot lock ref".
    writeFileSync(path.join(workdir, '.git', 'refs', 'conductor', 'trust-base.lock'), '');

    const run = runFetchScript(workdir);

    expect(run.status).not.toBe(0);
    expect(run.sha).toBeNull();
    expect(run.output).toMatch(/::error::/);
  });

  const isSymbolic = (ref: string, cwd: string): boolean =>
    spawnSync('git', ['symbolic-ref', '-q', ref], { cwd, encoding: 'utf8' }).status === 0;

  it('a DANGLING symbolic ref at the private name is replaced, and the forced fetch does not write through it into refs/remotes/origin/main (N4)', () => {
    const { workdir } = makeShallowCheckout();
    // refs/remotes/origin/main does not exist here: the symref dangles, so
    // show-ref --verify says "no such ref" and a plain existence check skips it.
    expect(resolves('refs/remotes/origin/main', workdir)).toBe(false);
    git(['symbolic-ref', PRIVATE_REF, 'refs/remotes/origin/main'], workdir);

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(isSymbolic(PRIVATE_REF, workdir)).toBe(false);
    expect(git(['rev-parse', PRIVATE_REF], workdir).trim()).toBe(realBaseSha(workdir));
    // The target of the symref was never written.
    expect(resolves('refs/remotes/origin/main', workdir)).toBe(false);
  });

  it('a LIVE symbolic ref at the private name is removed without deleting or moving its target branch (N4)', () => {
    const { workdir } = makeShallowCheckout();
    git(['fetch', '--quiet', 'origin', 'main:refs/remotes/origin/main'], workdir);
    const crafted = git(['rev-parse', 'HEAD'], workdir).trim();
    git(['update-ref', 'refs/remotes/origin/main', crafted], workdir);
    git(['symbolic-ref', PRIVATE_REF, 'refs/remotes/origin/main'], workdir);

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(isSymbolic(PRIVATE_REF, workdir)).toBe(false);
    expect(git(['rev-parse', PRIVATE_REF], workdir).trim()).toBe(realBaseSha(workdir));
    expect(git(['rev-parse', 'refs/remotes/origin/main'], workdir).trim()).toBe(crafted);
  });

  it('fails when a stale private ref cannot be removed even though the fetch itself would succeed (B3 removal check, N5)', () => {
    const { workdir } = makeShallowCheckout();
    git(['update-ref', PRIVATE_REF, git(['rev-parse', 'HEAD'], workdir).trim()], workdir);

    // Every update-ref fails (a delete blocked by a lock or permissions); the
    // forced fetch is untouched and WOULD overwrite the planted ref cleanly,
    // so only the explicit "could not be removed" failure stops this run.
    const run = runFetchScript(workdir, {}, { failUpdateRef: true });

    expect(run.status).not.toBe(0);
    expect(run.sha).toBeNull();
    expect(run.output).toMatch(/could not be removed/);
    expect(run.fetchLog.length).toBe(0);
  });

  it('fails when the private ref does not equal FETCH_HEAD, though it is a well-formed commit id (B3 FETCH_HEAD check, N5)', () => {
    const { workdir } = makeShallowCheckout();
    const crafted = git(['rev-parse', 'HEAD'], workdir).trim();

    // Something else rewrites the ref right after the fetch: the value is a
    // valid full object id, so only the FETCH_HEAD comparison can tell.
    const run = runFetchScript(
      workdir,
      {},
      { afterFetch: `"$REAL_GIT" update-ref ${PRIVATE_REF} ${crafted}` }
    );

    expect(run.status).not.toBe(0);
    expect(run.sha).toBeNull();
    expect(run.output).toMatch(/does not name the commit that was just fetched/);
  });

  describe('a fetch step that stops the run says could-not-run', () => {
    it('a base branch that cannot be fetched: the branch name never reaches the summary', () => {
      const { workdir } = makeShallowCheckout();
      const run = runFetchScript(workdir, { GITHUB_BASE_REF: 'no-such-`branch`' });
      expect(run.output).toContain('no-such-`branch`');
      expectFetchCouldNotRun(
        run,
        'the fetch of the base branch failed; things to check are permissions: contents: read on the job, the network, and that the branch still exists'
      );
      expect(run.tokenSeenBy).toEqual([]);
    });

    it('a stale private ref that cannot be removed', () => {
      const { workdir } = makeShallowCheckout();
      git(['update-ref', PRIVATE_REF, git(['rev-parse', 'HEAD'], workdir).trim()], workdir);
      expectFetchCouldNotRun(
        runFetchScript(workdir, {}, { failUpdateRef: true }),
        'an earlier refs/conductor/trust-base in the checkout could not be removed'
      );
    });

    it('a private ref that does not name the fetched commit', () => {
      const { workdir } = makeShallowCheckout();
      const crafted = git(['rev-parse', 'HEAD'], workdir).trim();
      expectFetchCouldNotRun(
        runFetchScript(workdir, {}, { afterFetch: `"$REAL_GIT" update-ref ${PRIVATE_REF} ${crafted}` }),
        'refs/conductor/trust-base does not name the commit that was fetched'
      );
    });

    it('a stop no message covers (an unbound variable)', () => {
      const { workdir } = makeShallowCheckout();
      // Bash reads an unset GITHUB_REPOSITORY only inside the fetch subshell,
      // so the variable dropped here is the token's, read by the step itself.
      const script = fetchScript.replace('fetch_token="$TRUST_BASE_TOKEN"', 'fetch_token="$NO_SUCH_VARIABLE"');
      expect(script).not.toBe(fetchScript);
      const output = path.join(tempDir(), 'output.txt');
      const summary = path.join(tempDir(), 'summary.md');
      writeFileSync(output, '');
      writeFileSync(summary, '');
      const result = spawnSync('/bin/bash', ['-c', script], {
        cwd: workdir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, TRUST_BASE_TOKEN: TOKEN },
      });
      expect(result.status).toBeGreaterThan(0);
      // This stop does not go through fail(), so it publishes no reason.
      expect(readFileSync(output, 'utf8')).toBe('verdict=could-not-run\n');
      expect(readFileSync(summary, 'utf8')).toBe(
        'conductor verdict: could-not-run (the "Fetch the trust base" step failed: it stopped before it finished, and the job log has the reason)\n\n'
      );
    });

    it('a commit id that cannot be published: fails, with the summary line', () => {
      const { workdir } = makeShallowCheckout();
      const result = runFetchScript(workdir, { GITHUB_OUTPUT: tempDir() });
      expect(result.status).toBeGreaterThan(0);
      expect(result.summary).toBe(
        'conductor verdict: could-not-run (the "Fetch the trust base" step failed: the trust base commit could not be recorded for the later steps)\n\n'
      );
    });

    it('with both runner files unwritable: still fails, with its reason in the log', () => {
      const { workdir } = makeShallowCheckout();
      const run = runFetchScript(workdir, {
        GITHUB_REPOSITORY: 'acme/no-such-repo',
        GITHUB_OUTPUT: tempDir(),
        GITHUB_STEP_SUMMARY: tempDir(),
      });
      expect(run.status).toBe(1);
      expect(run.output).toMatch(/::error::conductor: the base branch main could not be fetched/);
    });

    it('a fetch that finishes writes no verdict and no summary line', () => {
      const { workdir } = makeShallowCheckout();
      const run = runFetchScript(workdir);
      expect([run.status, run.verdicts, run.summary, run.stopReason]).toEqual([0, [], '', null]);
    });
  });

  it('no git call in the fetch step inherits the token: only the fetch subshell has it, as the extraheader (N6)', () => {
    const { workdir } = makeShallowCheckout();
    // A stale ref forces update-ref calls as well as rev-parse and show-ref.
    git(['update-ref', PRIVATE_REF, git(['rev-parse', 'HEAD'], workdir).trim()], workdir);

    const run = runFetchScript(workdir);

    expect(run.status).toBe(0);
    expect(run.tokenSeenBy).toEqual([]);
    // Still authenticated: the extraheader reached the fetch.
    expect(run.fetchEnvLog[0] ?? '').toContain(
      `VALUE1=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`
    );
  });

  it('tests the sha with a whole-value bash regex and runs under pipefail (nits)', () => {
    expect(fetchScript).toMatch(/set -euo pipefail|set -eu -o pipefail|set -o pipefail/);
    expect(fetchScript).toContain('=~');
    expect(fetchScript).not.toMatch(/grep -Eq/);
  });

  it('the gates step runs conductor without the OIDC request variables a caller\'s id-token: write exposes (N6)', () => {
    const { workdir } = makeShallowCheckout();
    const run = runGatesScript(workdir, {
      GITHUB_BASE_REF: '',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/req',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-secret',
    });
    expect(run.status).toBe(0);
    expect(run.ran).toBe(true);
    expect(run.conductorEnv).not.toContain('ACTIONS_ID_TOKEN_REQUEST');
    expect(run.conductorEnv).not.toContain('oidc-request-secret');
  });

  it('the gates step runs conductor, and so every gate it spawns, with replacement off', () => {
    const { workdir } = makeShallowCheckout();
    const run = runGatesScript(workdir, { GITHUB_BASE_REF: '' });
    expect(run.ran).toBe(true);
    expect(run.conductorEnv).toMatch(/^GIT_NO_REPLACE_OBJECTS=1$/m);
  });

  /**
   * Issue 159. A run on GitHub's merge ref M0, parents (B0, H), whose base
   * branch has since moved to a commit with M0's exact tree. Real git on both
   * sides and the step's own script: only the three values the step reads
   * from expressions are supplied by hand, because the harness cannot evaluate
   * the env mapping (the mapping itself is asserted below).
   */
  describe('when the base branch moved to a commit with the merge ref\'s own tree (issue 159)', () => {
    type Landing = 'merge' | 'squash' | 'rebase' | 'fast-forward';

    interface MovedBase {
      origin: string;
      seed: string;
      b0: string;
      h: string;
      m0: string;
      tip: string;
      /** A commit on no branch: neither the base nor the pull request. */
      side: string;
    }

    const write = (root: string, relative: string, content: string): void => {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), content);
    };

    const revParse = (rev: string, cwd: string): string => git(['rev-parse', rev], cwd).trim();

    function makeMovedBase(
      options: {
        landing?: Landing;
        baseFiles?: Record<string, string>;
        /** What the pull request's own commit changes, beside feature.txt. */
        editHead?: (seed: string) => void;
        /** Runs after the landing, before the push, with main checked out. */
        afterLanding?: (seed: string) => void;
      } = {}
    ): MovedBase {
      const origin = tempDir();
      git(['init', '--quiet', '--bare', '-b', 'main'], origin);
      const seed = tempDir();
      git(['clone', '--quiet', origin, seed], os.tmpdir());
      git(['config', 'user.email', 'test@example.com'], seed);
      git(['config', 'user.name', 'Test'], seed);

      write(seed, 'file.txt', 'base\n');
      for (const [relative, content] of Object.entries(options.baseFiles ?? {})) {
        write(seed, relative, content);
      }
      git(['add', '-A'], seed);
      git(['commit', '--quiet', '-m', 'base'], seed);
      git(['push', '--quiet', 'origin', 'main'], seed);
      const b0 = revParse('HEAD', seed);

      git(['checkout', '--quiet', '-b', 'feature'], seed);
      write(seed, 'feature.txt', 'feature\n');
      options.editHead?.(seed);
      git(['add', '-A'], seed);
      git(['commit', '--quiet', '-m', 'feature'], seed);
      const h = revParse('HEAD', seed);

      git(['checkout', '--quiet', '--detach', b0], seed);
      git(['merge', '--quiet', '--no-ff', '--no-edit', 'feature'], seed);
      const m0 = revParse('HEAD', seed);
      git(['push', '--quiet', 'origin', `+${m0}:refs/pull/1/merge`], seed);

      git(['checkout', '--quiet', 'main'], seed);
      switch (options.landing ?? 'merge') {
        case 'merge':
          git(['merge', '--quiet', '--no-ff', '--no-edit', 'feature'], seed);
          break;
        case 'squash':
          git(['merge', '--quiet', '--squash', 'feature'], seed);
          git(['commit', '--quiet', '-m', 'squashed'], seed);
          break;
        case 'rebase':
          // Built by hand so the id differs from H even within one clock second.
          git(['reset', '--quiet', '--hard', git(['commit-tree', `${h}^{tree}`, '-p', b0, '-m', 'rebased'], seed).trim()], seed);
          break;
        case 'fast-forward':
          git(['merge', '--quiet', '--ff-only', 'feature'], seed);
          break;
      }
      options.afterLanding?.(seed);
      git(['push', '--quiet', 'origin', 'main'], seed);

      const side = git(['commit-tree', `${b0}^{tree}`, '-p', b0, '-m', 'side'], seed).trim();
      return { origin, seed, b0, h, m0, tip: revParse('main', seed), side };
    }

    /** A commit with the tip's tree and these parents, published where a checkout can fetch it. */
    function commitWithTipTree(moved: MovedBase, parents: string[]): string {
      const parentArgs = parents.flatMap((parent) => ['-p', parent]);
      const made = git(['commit-tree', `${moved.tip}^{tree}`, ...parentArgs, '-m', 'made by hand'], moved.seed).trim();
      git(['push', '--quiet', 'origin', `+${made}:refs/pull/2/merge`], moved.seed);
      return made;
    }

    /** A full checkout of `sha`, or a shallow one of the merge ref. */
    function checkoutAt(moved: MovedBase, sha: string, depth?: number): string {
      const workdir = tempDir();
      git(['init', '--quiet', '-b', 'scratch'], workdir);
      // Some tests make commits here. A CI runner has no identity to fall back on.
      git(['config', 'user.email', 'test@example.com'], workdir);
      git(['config', 'user.name', 'Test'], workdir);
      git(['remote', 'add', 'origin', `file://${moved.origin}`], workdir);
      if (depth === undefined) {
        git(['fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*', '+refs/pull/*:refs/remotes/pull/*'], workdir);
      } else {
        git(['fetch', '--quiet', `--depth=${depth}`, 'origin', '+refs/pull/1/merge:refs/remotes/pull/1/merge'], workdir);
      }
      git(['checkout', '--quiet', '--detach', sha], workdir);

      const server = tempDir();
      mkdirSync(path.join(server, 'acme'), { recursive: true });
      symlinkSync(moved.origin, path.join(server, 'acme', 'widgets.git'));
      serverFor.set(workdir, server);
      return workdir;
    }

    const pullRequestEnv = (moved: MovedBase, head = moved.m0): Record<string, string> => ({
      CONDUCTOR_EVENT_NAME: 'pull_request',
      CONDUCTOR_RUN_SHA: head,
      CONDUCTOR_PR_HEAD_SHA: moved.h,
    });

    function expectRepointed(run: ReturnType<typeof runFetchScript>, workdir: string, moved: MovedBase): void {
      expect(run.status).toBe(0);
      expect(run.sha).toBe(moved.b0);
      expect(run.baseTip).toBe(moved.tip);
      expect(git(['show-ref', '--verify', '--hash', PRIVATE_REF], workdir).trim()).toBe(moved.b0);
    }

    function expectKeptTip(run: ReturnType<typeof runFetchScript>, workdir: string, moved: MovedBase): void {
      expect(run.status).toBe(0);
      expect(run.sha).toBe(moved.tip);
      expect(run.baseTip).toBeNull();
      expect(git(['show-ref', '--verify', '--hash', PRIVATE_REF], workdir).trim()).toBe(moved.tip);
      expect(run.output).not.toContain('::notice');
    }

    it('reads the three values from expressions in the step env, never from the event file', () => {
      const env = stepEnv('fetch-base');
      expect(env.CONDUCTOR_EVENT_NAME).toBe('${{ github.event_name }}');
      expect(env.CONDUCTOR_RUN_SHA).toBe('${{ github.sha }}');
      expect(env.CONDUCTOR_PR_HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
      expect(fetchScript).not.toContain('GITHUB_EVENT_PATH');
    });

    it.each<Landing>(['merge', 'squash', 'rebase', 'fast-forward'])(
      'repoints to the first parent when the base moved to the same tree: %s',
      (landing) => {
        const moved = makeMovedBase({ landing });
        const workdir = checkoutAt(moved, moved.m0);

        const run = runFetchScript(workdir, pullRequestEnv(moved));

        expectRepointed(run, workdir, moved);
        const notice = run.output.split('\n').find((line) => line.startsWith('::notice::')) ?? '';
        expect(notice).toContain(moved.tip);
        expect(notice).toContain(moved.b0);
        // The same shape occurs on an open pull request, so the line may not
        // claim a merge happened.
        expect(notice).not.toMatch(/\bmerged\b/i);
        expect(run.tokenSeenBy).toEqual([]);
      }
    );

    it('keeps the tip, byte for byte as before, when the three values are not supplied', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      expectKeptTip(runFetchScript(workdir), workdir, moved);
    });

    it.each(['push', 'pull_request_target', 'merge_group', ''])(
      'keeps the tip when the event is "%s"',
      (event) => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0);
        const run = runFetchScript(workdir, { ...pullRequestEnv(moved), CONDUCTOR_EVENT_NAME: event });
        expectKeptTip(run, workdir, moved);
      }
    );

    it('keeps the tip when HEAD is a commit other than github.sha, though every other fact matches', () => {
      const moved = makeMovedBase();
      const other = commitWithTipTree(moved, [moved.b0, moved.h]);
      const workdir = checkoutAt(moved, other);

      // The control: the same commit repoints once it IS github.sha, so the
      // one difference is what stopped the case below.
      const control = checkoutAt(moved, other);
      expectRepointed(runFetchScript(control, pullRequestEnv(moved, other)), control, moved);

      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, moved.m0)), workdir, moved);
    });

    it('keeps the tip when github.sha is empty', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      const run = runFetchScript(workdir, { ...pullRequestEnv(moved), CONDUCTOR_RUN_SHA: '' });
      expectKeptTip(run, workdir, moved);
    });

    it('keeps the tip when the trees differ: the base moved further', () => {
      const moved = makeMovedBase({
        afterLanding: (seed) => {
          write(seed, 'later.txt', 'later\n');
          git(['add', '-A'], seed);
          git(['commit', '--quiet', '-m', 'later'], seed);
        },
      });
      const workdir = checkoutAt(moved, moved.m0);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    it('keeps the tip when HEAD is the tip', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.tip);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, moved.tip)), workdir, moved);
    });

    it('keeps the tip when HEAD has one parent', () => {
      const moved = makeMovedBase({ landing: 'squash' });
      const one = commitWithTipTree(moved, [moved.h]);
      const workdir = checkoutAt(moved, one);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, one)), workdir, moved);
    });

    it('keeps the tip when HEAD has three parents: not the shape of GitHub\'s merge ref', () => {
      const moved = makeMovedBase();
      git(['push', '--quiet', 'origin', `+${moved.side}:refs/pull/3/merge`], moved.seed);
      const three = commitWithTipTree(moved, [moved.b0, moved.h, moved.side]);
      const workdir = checkoutAt(moved, three);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, three)), workdir, moved);
    });

    it('keeps the tip when the first parent already is the tip: the issue 69 shape', () => {
      const moved = makeMovedBase();
      const net = commitWithTipTree(moved, [moved.tip, moved.h]);
      const workdir = checkoutAt(moved, net);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, net)), workdir, moved);
    });

    it('keeps the tip when the second parent is not the pull request head', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      const run = runFetchScript(workdir, { ...pullRequestEnv(moved), CONDUCTOR_PR_HEAD_SHA: moved.b0 });
      expectKeptTip(run, workdir, moved);
    });

    it('keeps the tip when the first parent is not an ancestor of the tip', () => {
      const moved = makeMovedBase();
      const off = commitWithTipTree(moved, [moved.side, moved.h]);
      const workdir = checkoutAt(moved, off);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved, off)), workdir, moved);
    });

    it.each([1, 2])('keeps the tip on a checkout of fetch-depth %i', (depth) => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0, depth);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    const CONTROL_FILES = [
      '.guardrails.yaml',
      '.gitleaks.toml',
      '.gitleaksignore',
      'osv-scanner.toml',
      '.dep-guard.json',
      '.dep-guard.local.json',
      '.dep-guard.baseline.json',
      '.vault-guard.json',
      '.vault-guard.local.json',
      '.vault-guard.baseline.json',
      '.gitattributes',
      '.intent-guard/intent-contract.yaml',
      '.intent-guard/config.yaml',
      '.conductor/intent-contract.yaml',
      '.conductor/config.yaml',
    ];

    it.each(CONTROL_FILES)('keeps the tip when a control file differs: %s', (name) => {
      const moved = makeMovedBase({
        baseFiles: { [name]: 'at the first parent\n' },
        editHead: (seed) => write(seed, name, 'at the tip\n'),
      });
      const workdir = checkoutAt(moved, moved.m0);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    it.each(CONTROL_FILES)('keeps the tip when a control file is absent only at the first parent: %s', (name) => {
      const moved = makeMovedBase({ editHead: (seed) => write(seed, name, 'added\n') });
      const workdir = checkoutAt(moved, moved.m0);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    it.each(CONTROL_FILES)('keeps the tip when a control file is absent only at the tip: %s', (name) => {
      const moved = makeMovedBase({
        baseFiles: { [name]: 'at the first parent\n' },
        editHead: (seed) => rmSync(path.join(seed, name)),
      });
      const workdir = checkoutAt(moved, moved.m0);
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    // The shim prints git's real answer and then fails, so the step keeps the
    // tip only because it read the exit status, not because the output was empty.
    it.each(['ls-tree', 'rev-list', 'merge-base'])('keeps the tip when %s cannot be read', (subcommand) => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      const run = runFetchScript(workdir, pullRequestEnv(moved), {
        shimLine: `if [ "$1" = "${subcommand}" ]; then "$REAL_GIT" "$@"; exit 128; fi`,
      });
      expectKeptTip(run, workdir, moved);
    });

    // The other half of the case above: only the read at one side fails, and
    // the file is absent at the tip, so empty output would compare as agreement.
    it.each<[string, 'b0' | 'tip']>([
      ['the first parent', 'b0'],
      ['the tip', 'tip'],
    ])('keeps the tip when ls-tree cannot read %s and prints nothing', (_label, side) => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      const run = runFetchScript(workdir, pullRequestEnv(moved), {
        shimLine: `if [ "$1" = "ls-tree" ] && [ "$3" = "${moved[side]}" ]; then exit 128; fi`,
      });
      expectKeptTip(run, workdir, moved);
    });

    describe('reads through no replace ref', () => {
      /**
       * Replacement objects for the tip and for HEAD, written into the checkout
       * as a step that ran before this one could write them. Under replacement
       * the two carry one tree and a first parent that is an ancestor of the
       * tip, so every fact the step reads would hold for that other commit.
       */
      function plantReplacements(moved: MovedBase, workdir: string): string {
        const tree = `${moved.b0}^{tree}`;
        const chosen = git(['commit-tree', tree, '-p', moved.b0, '-m', 'chosen'], workdir).trim();
        const tip = git(['commit-tree', tree, '-p', chosen, '-m', 'tip'], workdir).trim();
        const head = git(['commit-tree', tree, '-p', chosen, '-p', moved.h, '-m', 'head'], workdir).trim();
        git(['replace', moved.tip, tip], workdir);
        git(['replace', moved.m0, head], workdir);
        // The plant is live for a reader that does not turn replacement off.
        expect(git(['rev-list', '--parents', '-n', '1', moved.m0, '--'], workdir).trim().split(' ')[1]).toBe(chosen);
        expect(git(['rev-parse', `${moved.tip}^{tree}`], workdir).trim()).toBe(git(['rev-parse', tree], workdir).trim());
        return chosen;
      }

      it('publishes the first parent of the real merge commit, not the replacement parent', () => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0);
        const chosen = plantReplacements(moved, workdir);

        const run = runFetchScript(workdir, pullRequestEnv(moved));

        expect(run.sha).not.toBe(chosen);
        expectRepointed(run, workdir, moved);
        expect(run.output).not.toContain(chosen);
      });

      // GIT_NO_REPLACE_OBJECTS alone loses to core.useReplaceRefs=true in a
      // configuration git reads. The step puts the key on the command line of
      // every git call, where nothing outranks it.
      it.each(['the repository configuration', 'GIT_CONFIG_COUNT'])(
        'still publishes the real first parent with replacement turned back on in %s',
        (where) => {
          const moved = makeMovedBase();
          const workdir = checkoutAt(moved, moved.m0);
          const chosen = plantReplacements(moved, workdir);
          const inEnvironment: Record<string, string> =
            where === 'GIT_CONFIG_COUNT'
              ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.useReplaceRefs', GIT_CONFIG_VALUE_0: 'true' }
              : {};
          if (where !== 'GIT_CONFIG_COUNT') {
            git(['config', 'core.useReplaceRefs', 'true'], workdir);
          }

          const run = runFetchScript(workdir, { ...pullRequestEnv(moved), ...inEnvironment });

          expect(run.sha).not.toBe(chosen);
          expectRepointed(run, workdir, moved);
          expect(run.output).not.toContain(chosen);
        }
      );

      it.each(['refs', 'commondir'])('makes no git call in a directory that holds HEAD and %s', (beside) => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0);
        const planted = path.join(workdir, 'planted', 'deeper');
        mkdirSync(planted, { recursive: true });
        // Links that lead nowhere count.
        symlinkSync('nowhere', path.join(workdir, 'planted', 'HEAD'));
        symlinkSync('nowhere', path.join(workdir, 'planted', beside));

        const run = runFetchScript(planted, pullRequestEnv(moved));

        expect(run.status).toBe(1);
        expect(run.output).toContain('holds HEAD and refs (or commondir)');
        expect(run.pinLog).toEqual([]);
        expect(run.fetchLog).toEqual([]);
        expectFetchCouldNotRun(
          run,
          'working-directory, or a directory above it, holds files git can read as a repository of its own'
        );
      });

      it('publishes nothing when the checkout does not contain the pull request', () => {
        // The default checkout on pull_request_target, with main moved since.
        const moved = makeMovedBase({ landing: 'squash' });
        for (const sha of [moved.b0, moved.side, moved.tip]) {
          const workdir = checkoutAt({ ...moved, m0: moved.m0 }, moved.b0);
          if (sha !== moved.b0) {
            git(['fetch', '--quiet', moved.seed, sha === moved.tip ? 'main' : moved.side], workdir);
            git(['checkout', '--quiet', '--detach', sha], workdir);
          }
          const run = runFetchScript(workdir, pullRequestEnv(moved));
          expect(run.status).toBe(1);
          expect(run.output).toContain('does not contain this pull request');
          expect(run.output).toContain(moved.h);
          expectFetchCouldNotRun(run, 'the checked-out commit does not contain this pull request');
          expect(run.fetchLog).toEqual([]);
          expect(run.tokenSeenBy).toEqual([]);
        }
      });

      it('gives fail a message and a summary reason of fixed words at every call', () => {
        const calls = fetchScript.replace(/\\\n\s*/g, '').split('\n').filter((line) => /^\s*fail\s/.test(line));
        expect(calls.length).toBeGreaterThan(5);
        for (const call of calls) {
          expect(call).toMatch(/^\s*fail "[^"]+" '[^']+'$/);
        }
      });

      it('takes a checkout of the head, of a commit on top of it, and a shallow one of the merge', () => {
        const moved = makeMovedBase({ landing: 'squash' });
        for (const [sha, depth] of [[moved.h, undefined], [moved.m0, undefined], [moved.m0, 1]] as const) {
          const run = runFetchScript(checkoutAt(moved, sha, depth), pullRequestEnv(moved));
          expect(run.output).not.toContain('does not contain this pull request');
          expect(run.sha).not.toBeNull();
        }
        const onTop = checkoutAt(moved, moved.h);
        write(onTop, 'more.txt', 'more\n');
        git(['add', '-A'], onTop);
        git(['commit', '--quiet', '-m', 'on top'], onTop);
        expect(runFetchScript(onTop, pullRequestEnv(moved)).sha).toBe(moved.tip);
      });

      it('gives every git call in the step the pins on its command line', () => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0);
        const run = runFetchScript(workdir, pullRequestEnv(moved));
        expect(run.pinLog.length).toBeGreaterThan(5);
        for (const call of run.pinLog) {
          expect(call).toMatch(/^ -c core\.useReplaceRefs=false -c core\.commitGraph=false -c safe\.bareRepository=explicit\|[a-z-]+$/);
        }
        expect(run.pinLog.map((call) => call.split('|')[1])).toEqual(
          expect.arrayContaining(['fetch', 'rev-list', 'merge-base', 'ls-tree', 'update-ref', 'rev-parse'])
        );
      });

      it('keeps the tip when the real trees differ, though the replacements carry one tree', () => {
        const moved = makeMovedBase({
          afterLanding: (seed) => {
            write(seed, 'later.txt', 'later\n');
            git(['add', '-A'], seed);
            git(['commit', '--quiet', '-m', 'later'], seed);
          },
        });
        const workdir = checkoutAt(moved, moved.m0);
        const chosen = plantReplacements(moved, workdir);

        const run = runFetchScript(workdir, pullRequestEnv(moved));

        expect(run.sha).not.toBe(chosen);
        expectKeptTip(run, workdir, moved);
      });
    });

    describe('reads through no graft', () => {
      /**
       * A graft file written into the checkout, as a step that ran before this
       * one could write it. Under it HEAD's first parent is a commit with the tip's
       * tree, and that commit is an ancestor of the tip.
       */
      function plantGraft(moved: MovedBase, workdir: string): string {
        const chosen = git(['commit-tree', `${moved.tip}^{tree}`, '-p', moved.b0, '-m', 'chosen'], workdir).trim();
        const grafts = path.join(workdir, '.git', 'info', 'grafts');
        mkdirSync(path.dirname(grafts), { recursive: true });
        writeFileSync(grafts, `${moved.m0} ${chosen} ${moved.h}\n${moved.tip} ${chosen}\n`);
        // The plant is live for a reader that does not turn grafts off.
        expect(git(['rev-list', '--parents', '-n', '1', moved.m0, '--'], workdir).trim().split(' ')[1]).toBe(chosen);
        return chosen;
      }

      it('publishes the first parent of the real merge commit, not the grafted parent', () => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0);
        const chosen = plantGraft(moved, workdir);

        const run = runFetchScript(workdir, pullRequestEnv(moved));

        expect(run.sha).not.toBe(chosen);
        expectRepointed(run, workdir, moved);
        expect(run.output).not.toContain(chosen);
      });

      it('keeps the tip when the real first parent has other control files, though the grafted one has the tip\'s', () => {
        const moved = makeMovedBase({
          baseFiles: { '.gitleaks.toml': 'first\n' },
          afterLanding: (seed) => {
            write(seed, '.gitleaks.toml', 'later\n');
            git(['add', '-A'], seed);
            git(['commit', '--quiet', '-m', 'later'], seed);
          },
        });
        // HEAD's tree has to be the tip's for the step to look at parents at all,
        // and here it is not, so a merge with the tip's tree stands in for HEAD.
        const head = commitWithTipTree(moved, [moved.b0, moved.h]);
        const workdir = checkoutAt(moved, head);
        const chosen = git(['commit-tree', `${moved.tip}^{tree}`, '-p', moved.b0, '-m', 'chosen'], workdir).trim();
        const grafts = path.join(workdir, '.git', 'info', 'grafts');
        mkdirSync(path.dirname(grafts), { recursive: true });
        writeFileSync(grafts, `${head} ${chosen} ${moved.h}\n${moved.tip} ${chosen}\n`);

        const run = runFetchScript(workdir, pullRequestEnv(moved, head));

        expect(run.sha).not.toBe(chosen);
        expectKeptTip(run, workdir, moved);
      });

      it.each([1, 2])('still reads a checkout %i deep as shallow, and keeps the tip', (depth) => {
        const moved = makeMovedBase();
        const workdir = checkoutAt(moved, moved.m0, depth);

        // The shallow boundary is not read from the graft file, and a missing
        // graft file draws no complaint from git.
        const parents = spawnSync('git', ['rev-list', '--parents', '-n', '1', moved.m0, '--'], {
          cwd: workdir,
          encoding: 'utf8',
          env: { ...process.env, GIT_GRAFT_FILE: '/dev/null/conductor-no-grafts' },
        });
        expect(parents.stderr).toBe('');
        expect(parents.stdout.trim().split(' ').length).toBe(depth === 1 ? 1 : 3);

        expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
      });
    });

    it('treats a file changing only its mode as different', () => {
      const moved = makeMovedBase({
        baseFiles: { '.gitleaks.toml': 'same bytes\n' },
        editHead: (seed) => chmodSync(path.join(seed, '.gitleaks.toml'), 0o755),
      });
      const workdir = checkoutAt(moved, moved.m0);
      expect(git(['rev-parse', `${moved.b0}:.gitleaks.toml`], workdir)).toBe(
        git(['rev-parse', `${moved.tip}:.gitleaks.toml`], workdir)
      );
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    it('treats a file swapped for a symlink with the same blob as different', () => {
      const moved = makeMovedBase({
        // A link's blob is its target, so this file and that link share one id.
        baseFiles: { '.gitleaks.toml': 'other.toml' },
        editHead: (seed) => {
          rmSync(path.join(seed, '.gitleaks.toml'));
          symlinkSync('other.toml', path.join(seed, '.gitleaks.toml'));
        },
      });
      const workdir = checkoutAt(moved, moved.m0);
      expect(git(['rev-parse', `${moved.b0}:.gitleaks.toml`], workdir)).toBe(
        git(['rev-parse', `${moved.tip}:.gitleaks.toml`], workdir)
      );
      expectKeptTip(runFetchScript(workdir, pullRequestEnv(moved)), workdir, moved);
    });

    it('still repoints when a control file is absent on both sides, or the same on both', () => {
      const absent = makeMovedBase();
      const absentDir = checkoutAt(absent, absent.m0);
      expectRepointed(runFetchScript(absentDir, pullRequestEnv(absent)), absentDir, absent);

      const same = makeMovedBase({
        baseFiles: { '.guardrails.yaml': 'version: 1\ngates: {}\n', '.intent-guard/intent-contract.yaml': 'x: 1\n' },
      });
      const sameDir = checkoutAt(same, same.m0);
      expectRepointed(runFetchScript(sameDir, pullRequestEnv(same)), sameDir, same);
    });

    it('compares the control files at the repository root when working-directory is a subdirectory', () => {
      // The CLI reads every one of them from the top level, whatever directory
      // the step runs in, so that is where they have to agree.
      const differs = makeMovedBase({
        baseFiles: { '.guardrails.yaml': 'first parent\n', 'packages/app/keep.txt': 'keep\n' },
        editHead: (seed) => write(seed, '.guardrails.yaml', 'tip\n'),
      });
      const differsDir = checkoutAt(differs, differs.m0);
      const differsSub = path.join(differsDir, 'packages', 'app');
      serverFor.set(differsSub, serverFor.get(differsDir) as string);
      expect(runFetchScript(differsSub, pullRequestEnv(differs)).sha).toBe(differs.tip);

      const clean = makeMovedBase({
        baseFiles: { '.guardrails.yaml': 'same\n', 'packages/app/keep.txt': 'keep\n' },
      });
      const cleanDir = checkoutAt(clean, clean.m0);
      const cleanSub = path.join(cleanDir, 'packages', 'app');
      serverFor.set(cleanSub, serverFor.get(cleanDir) as string);
      expect(runFetchScript(cleanSub, pullRequestEnv(clean)).sha).toBe(clean.b0);
    });

    it('holds every control file conductor knows in the step list', () => {
      const listed = /control_files=\(([\s\S]*?)\)/.exec(fetchScript)?.[1]?.split(/\s+/).filter((name) => name !== '') ?? [];
      expect([...listed].sort()).toEqual([...CONTROL_FILES].sort());

      const known = [
        '.guardrails.yaml',
        ...NATIVE_CONTRACT_PATHS,
        ...PRODUCTS.flatMap((product) => {
          const profile = profileFor(product);
          return [profile.configFile, profile.ignoreFile?.name ?? null];
        }).filter((name): name is string => name !== null),
      ];
      expect(known.length).toBeGreaterThanOrEqual(6);
      for (const name of known) {
        expect(listed).toContain(name);
      }
    });

    it('fails closed when update-ref fails after the conditions pass', () => {
      // No stale ref was planted, so the removal at the top of the step makes
      // no update-ref call: the repoint is the first that can fail.
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);

      const run = runFetchScript(workdir, pullRequestEnv(moved), { failUpdateRef: true });

      expect(run.status).not.toBe(0);
      expect(run.sha).toBeNull();
      expect(run.output).toContain('::error::');
      expect(run.fetchLog.length).toBe(1);
    });

    it('leaves no private ref when only the repoint write fails and the delete works', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);

      const run = runFetchScript(workdir, pullRequestEnv(moved), {
        shimLine: 'if [ "$1" = "update-ref" ] && [ "$3" != "-d" ]; then exit 1; fi',
      });

      expect(run.status).not.toBe(0);
      expect(run.sha).toBeNull();
      expect(resolves(PRIVATE_REF, workdir)).toBe(false);
    });

    it('fails closed when update-ref reports success and the ref did not move', () => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);

      const run = runFetchScript(workdir, pullRequestEnv(moved), {
        shimLine: 'if [ "$1" = "update-ref" ] && [ "$3" != "-d" ]; then exit 0; fi',
      });

      expect(run.status).not.toBe(0);
      expect(run.sha).toBeNull();
      expect(resolves(PRIVATE_REF, workdir)).toBe(false);
    });

    it.each([
      ['fails', 'exit 1', 'refs/conductor/trust-base could not be moved to the commit the merge ref was built from'],
      ['does nothing', 'exit 0', 'refs/conductor/trust-base does not name the commit it was moved to'],
    ])('a repoint that %s says could-not-run', (_name, shim, reason) => {
      const moved = makeMovedBase();
      const workdir = checkoutAt(moved, moved.m0);
      const run = runFetchScript(workdir, pullRequestEnv(moved), {
        shimLine: `if [ "$1" = "update-ref" ] && [ "$3" != "-d" ]; then ${shim}; fi`,
      });
      expectFetchCouldNotRun(run, reason);
    });

    describe('end to end, through the built CLI', () => {
      const POLICY = [
        'version: 1',
        'gates:',
        '  dependencies:',
        '    product: dep-guard',
        '  secrets:',
        '    product: vault-guard',
        '',
      ].join('\n');

      function runBuiltCli(
        workdir: string,
        trustBase: string,
        env: Record<string, string> = {},
        flags: string[] = []
      ): { status: number | null; stdout: string; report: string } {
        const bin = tempDir();
        stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
        stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
        shimGit(bin);
        const result = spawnSync(
          process.execPath,
          [path.join(ROOT, 'dist', 'cli.js'), 'run', '--stage', 'ci', '--trust-base', trustBase, ...flags],
          { cwd: workdir, encoding: 'utf8', env: { ...childEnv(bin), GITHUB_BASE_REF: 'main', ...env } }
        );
        return {
          status: result.status,
          stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
          report: result.stdout ?? '',
        };
      }

      it('is refused against the tip, and judged against the repointed first parent', () => {
        const moved = makeMovedBase({ baseFiles: { '.guardrails.yaml': POLICY } });

        const today = checkoutAt(moved, moved.m0);
        const refused = runBuiltCli(today, runFetchScript(today).sha ?? '');
        expect(refused.status).toBe(2);
        expect(refused.stdout).toMatch(/identical tree/);

        const workdir = checkoutAt(moved, moved.m0);
        const run = runFetchScript(workdir, pullRequestEnv(moved));
        expectRepointed(run, workdir, moved);

        const judged = runBuiltCli(workdir, run.sha ?? '');
        expect(judged.stdout).not.toMatch(/refusing|Nothing was checked/);
        expect(judged.stdout).toMatch(/dep-guard/);
        expect(judged.status).toBe(0);
      });

      it('reaches the equal-tree exception on a net-empty pull request', () => {
        // A file committed and then backed out: H, M0, the tip and B0 all carry
        // one tree. This policy has no history gate, so this proves only that the
        // run is accepted and exits 0 with nothing refused; what a history gate
        // does on an equal tree is pinned by the issue 69 tests in tests/cli.test.ts.
        const moved = makeMovedBase({
          baseFiles: { '.guardrails.yaml': POLICY },
          editHead: (seed) => {
            git(['add', '-A'], seed);
            git(['commit', '--quiet', '-m', 'added'], seed);
            rmSync(path.join(seed, 'feature.txt'));
          },
        });
        expect(revParse(`${moved.tip}^{tree}`, moved.seed)).toBe(revParse(`${moved.b0}^{tree}`, moved.seed));
        const workdir = checkoutAt(moved, moved.m0);

        const run = runFetchScript(workdir, pullRequestEnv(moved));
        expectRepointed(run, workdir, moved);

        const judged = runBuiltCli(workdir, run.sha ?? '');
        expect(judged.stdout).not.toMatch(/refusing|Nothing was checked/);
        expect(judged.status).toBe(0);
      });

      it('still refuses the first parent when the private ref was not repointed: the ref stays the authority', () => {
        const moved = makeMovedBase({ baseFiles: { '.guardrails.yaml': POLICY } });
        const workdir = checkoutAt(moved, moved.m0);
        expect(runFetchScript(workdir).sha).toBe(moved.tip);

        const refused = runBuiltCli(workdir, moved.b0);

        expect(refused.status).toBe(2);
        expect(refused.stdout).toMatch(/refusing/);

        // The display value is no authority either: naming a tip does not make
        // an unmoved private ref accept the first parent.
        const stillRefused = runBuiltCli(workdir, moved.b0, { CONDUCTOR_BASE_TIP: moved.tip });
        expect(stillRefused.status).toBe(2);
        expect(stillRefused.stdout).toMatch(/refusing/);
      });

      describe('saying the base moved', () => {
        function repointed(): { workdir: string; sha: string; tip: string } {
          const moved = makeMovedBase({ baseFiles: { '.guardrails.yaml': POLICY } });
          const workdir = checkoutAt(moved, moved.m0);
          const run = runFetchScript(workdir, pullRequestEnv(moved));
          expectRepointed(run, workdir, moved);
          return { workdir, sha: run.sha ?? '', tip: run.baseTip ?? '' };
        }

        it('says so in the text report, naming the tip and claiming no merge, with the same exit status', () => {
          const { workdir, sha, tip } = repointed();
          const plain = runBuiltCli(workdir, sha, {}, ['--verbose']);
          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: tip }, ['--verbose']);

          expect(plain.stdout).not.toMatch(/moved past/);
          expect(told.stdout).toMatch(/base branch moved past the merge ref/);
          expect(told.stdout).toContain(tip);
          expect(told.stdout).not.toMatch(/\bmerged\b/i);
          expect(told.status).toBe(plain.status);
        });

        it('says so on the one-line clean summary too', () => {
          const { workdir, sha, tip } = repointed();
          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: tip });
          expect(told.stdout).toMatch(/base branch moved past the merge ref/);
          expect(told.stdout).toContain(tip);
        });

        it('says so in the SARIF log as a notification, never a result', () => {
          const { workdir, sha, tip } = repointed();
          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: tip }, ['--format', 'sarif']);
          const log = JSON.parse(told.report) as {
            runs: Array<{
              tool: { driver: { name: string } };
              results: Array<{ ruleId: string }>;
              invocations?: Array<{
                toolExecutionNotifications: Array<{ descriptor: { id: string }; message: { text: string } }>;
              }>;
            }>;
          };
          const umbrella = log.runs.find((run) => run.tool.driver.name === 'conductor');
          const notice = umbrella?.invocations?.[0]?.toolExecutionNotifications.find(
            (entry) => entry.descriptor.id === 'conductor/base-moved'
          );
          expect(notice?.message.text).toMatch(/base branch moved past the merge ref/);
          expect(notice?.message.text).toContain(tip);
          expect(notice?.message.text).not.toMatch(/\bmerged\b/i);
          expect(umbrella?.results.map((entry) => entry.ruleId)).not.toContain('conductor/base-moved');
        });

        it.each([
          ['carries text', 'abc\n::error::written by a step'],
          ['is short', 'abc123'],
          ['is empty', ''],
        ])('prints nothing when the value %s', (_label, value) => {
          const { workdir, sha } = repointed();
          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: value }, ['--verbose']);
          expect(told.stdout).not.toMatch(/moved past/);
          expect(told.stdout).not.toContain('written by a step');
          expect(told.status).toBe(0);
        });

        it('prints nothing when the value is the commit the rules came from', () => {
          const { workdir, sha } = repointed();
          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: sha }, ['--verbose']);
          expect(told.stdout).not.toMatch(/moved past/);
        });

        it.each([
          ['an id naming no object', (): string => 'a'.repeat(40)],
          ['HEAD itself', (workdir: string): string => git(['rev-parse', 'HEAD'], workdir).trim()],
          ['a commit with another tree', (workdir: string, sha: string): string =>
            git(['commit-tree', `${sha}^{tree}`, '-m', 'other tree'], workdir).trim()],
          ['the id of a tree, not a commit', (workdir: string): string => git(['rev-parse', 'HEAD^{tree}'], workdir).trim()],
        ])('prints nothing when the value is %s, in the text report or the SARIF log', (_label, value) => {
          const { workdir, sha } = repointed();
          const id = value(workdir, sha);

          const told = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: id }, ['--verbose']);
          expect(told.status).toBe(0);
          expect(told.stdout).not.toMatch(/moved past/);

          const log = runBuiltCli(workdir, sha, { CONDUCTOR_BASE_TIP: id }, ['--format', 'sarif']).report;
          expect(log).not.toContain('conductor/base-moved');
          expect(log).not.toContain(`"baseTip": "${id}"`);
        });

        it('prints nothing when the value is the trust base of a merge that changes nothing', () => {
          const moved = makeMovedBase({ baseFiles: { '.guardrails.yaml': POLICY } });
          const head = git(['commit-tree', `${moved.b0}^{tree}`, '-p', moved.b0, '-p', moved.h, '-m', 'net empty'], moved.seed).trim();
          git(['push', '--quiet', 'origin', `+${head}:refs/pull/3/merge`], moved.seed);
          const workdir = checkoutAt(moved, head);
          git(['update-ref', PRIVATE_REF, moved.b0], workdir);

          const told = runBuiltCli(workdir, moved.b0, { CONDUCTOR_BASE_TIP: moved.b0 }, ['--verbose']);

          expect(told.stdout).not.toMatch(/refusing/);
          expect(told.stdout).not.toMatch(/moved past/);
        });

        it('prints nothing when the trust base is not the first parent of HEAD, though the tip has its tree', () => {
          const moved = makeMovedBase({ baseFiles: { '.guardrails.yaml': POLICY } });
          const head = commitWithTipTree(moved, [moved.side, moved.h]);
          const workdir = checkoutAt(moved, head);
          git(['update-ref', PRIVATE_REF, moved.b0], workdir);

          const told = runBuiltCli(workdir, moved.b0, { CONDUCTOR_BASE_TIP: moved.tip }, ['--verbose']);

          expect(told.stdout).not.toMatch(/refusing/);
          expect(told.stdout).not.toMatch(/moved past/);
        });

        it('reaches the gates step from the fetch step output, through the step env', () => {
          expect(stepEnv('gates').CONDUCTOR_BASE_TIP).toBe('${{ steps.fetch-base.outputs.base-tip }}');
        });
      });
    });
  });
});

/**
 * The install, which is the whole of 0.4.0's answer to the head-controlled
 * program.
 *
 * The two scripts are RUN here rather than pattern-matched, with npm replaced
 * by a shim that records its arguments. A regular expression over the install
 * line agrees with whatever the author wrote; running it says what npm would
 * actually have been asked to fetch, which is the only claim worth making
 * about a step whose job is to decide which four programs judge a pull
 * request.
 */
const temps: string[] = [];

afterAll(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-action-'));
  temps.push(dir);
  return dir;
}

const VERSION_INPUTS = [
  'conductor-version',
  'dep-guard-version',
  'vault-guard-version',
  'intent-guard-version',
] as const;

const VERSION_VARS: Record<(typeof VERSION_INPUTS)[number], string> = {
  'conductor-version': 'CONDUCTOR_VERSION',
  'dep-guard-version': 'DEP_GUARD_VERSION',
  'vault-guard-version': 'VAULT_GUARD_VERSION',
  'intent-guard-version': 'INTENT_GUARD_VERSION',
};

/** The four defaults as the shell would see them. */
function defaultVersionEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const input of VERSION_INPUTS) {
    env[VERSION_VARS[input]] = String(action.inputs?.[input]?.default ?? '');
  }
  return { ...env, ...overrides };
}

/**
 * Runs a validate script, which is the step's own text unless a caller hands
 * over a modified copy.
 *
 * `extraEnv` is how the event is chosen. This harness builds the environment
 * from scratch rather than evaluating the step's `env:` mapping, which it could
 * not do anyway: the mapping holds `${{ }}` expressions that only Actions can
 * resolve. So a harness that wants a pull-request run sets GITHUB_BASE_REF
 * here; left out, the step sees the push shape, which is what every case
 * written before the pull-request rule assumed. On a real runner that variable
 * reaches the step because the step DECLARES it from `github.base_ref`, which
 * the case named after that mapping asserts separately.
 */
function runValidateScript(
  script: string,
  overrides: Record<string, string> = {},
  extraEnv: Record<string, string> = {},
) {
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...defaultVersionEnv(overrides), ...extraEnv },
  });
  return { status: result.status, stderr: result.stderr ?? '' };
}

function runValidate(
  overrides: Record<string, string> = {},
  extraEnv: Record<string, string> = {},
) {
  return runValidateScript(validateScript, overrides, extraEnv);
}

/**
 * Runs the install script with npm replaced by a recorder.
 *
 * Returns the argument vector npm was handed and the lines the step appended
 * to GITHUB_PATH.
 */
function runInstall(
  overrides: Record<string, string> = {},
  npmVersion = '10.9.2',
  // How many `audit` calls fail before one passes. A counter file under the
  // temp dir carries the count across the shim's separate invocations.
  auditFailures = 0,
  // Commands to plant in <prefix>/bin, which then goes FIRST on PATH: the
  // shape of a second use of the action in one job, where the first use's
  // GITHUB_PATH entry is live in this step. Each planted command only
  // records its own name.
  planted: string[] = [],
): {
  argv: string[];
  githubPath: string;
  githubOutput: string;
  githubSummary: string;
  prefix: string;
  status: number;
  stderr: string;
  /** Names of planted commands that ran. */
  plantedRan: string[];
} {
  const dir = tempDir();
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const plantedBin = path.join(dir, 'prefix', 'bin');
  const plantedRecord = path.join(dir, 'planted-ran.txt');
  writeFileSync(plantedRecord, '');
  if (planted.length > 0) {
    mkdirSync(plantedBin, { recursive: true });
    for (const name of planted) {
      writeFileSync(
        path.join(plantedBin, name),
        `#!/bin/sh\nprintf '%s\\n' ${name} >> ${JSON.stringify(plantedRecord)}\nexit 0\n`,
      );
      chmodSync(path.join(plantedBin, name), 0o755);
    }
  }
  const record = path.join(dir, 'npm-argv.txt');
  const auditCount = path.join(dir, 'audit-count.txt');
  const shim = path.join(bin, 'npm');
  // The shim also creates `<prefix>/lib` on an install, because a real global
  // install does and the step writes a manifest there and verifies from
  // inside it. A stub that only recorded argv would abort the step on a
  // missing directory, which would be the harness failing rather than the
  // action -- and would hide whether the verification happens at all.
  writeFileSync(
    shim,
    `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg" >> ${JSON.stringify(record)}; done\n` +
      // A real npm answers `--version` with a version, and the step now reads
      // it: below 10.5.2 the signature verification calls a clean install
      // tampered with. A stub that printed nothing would make the step refuse,
      // which is correct behaviour against a client it cannot identify but
      // says nothing about the action.
      // `npmVersion` is written verbatim, so a test can hand it MULTIPLE lines
      // and reproduce a client that prints an upgrade notice above its
      // version. That shape defeated two earlier versions of the floor.
      `case "$1" in --version) printf '%b\\n' "${npmVersion}" ;; ` +
      'install) mkdir -p "${npm_config_prefix}/lib" ;; ' +
      `audit) n=$(cat ${JSON.stringify(auditCount)} 2>/dev/null || echo 0); n=$((n+1)); ` +
      `echo "$n" > ${JSON.stringify(auditCount)}; ` +
      // A failing call names its own attempt number, exits 10+N so a test can
      // tell WHICH attempt's status the step propagated, and carries a
      // carriage return plus an injected workflow command so the flattening
      // control is exercised on every path that reports the output.
      `if [ "$n" -le ${auditFailures} ]; then printf 'attempt %s: 1 package has an invalid attestation\\r::warning::injected\\n' "$n"; exit $((10+n)); fi ;; esac\n`,
  );
  chmodSync(shim, 0o755);

  const prefix = path.join(dir, 'prefix');
  const githubPath = path.join(dir, 'github-path.txt');
  writeFileSync(record, '');
  writeFileSync(githubPath, '');
  const githubOutputFile = path.join(dir, 'github-output.txt');
  writeFileSync(githubOutputFile, '');
  const githubSummaryFile = path.join(dir, 'github-summary.txt');
  writeFileSync(githubSummaryFile, '');

  const result = spawnSync('bash', ['-c', installScript], {
    encoding: 'utf8',
    env: {
      PATH:
        planted.length > 0
          ? `${plantedBin}${path.delimiter}${bin}${path.delimiter}${process.env.PATH ?? ''}`
          : `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      npm_config_prefix: prefix,
      GITHUB_PATH: githubPath,
      GITHUB_STEP_SUMMARY: githubSummaryFile,
      // The step writes verification-ok here once the audit has passed, so a
      // run without it would die on the last line under set -u.
      GITHUB_OUTPUT: githubOutputFile,
      // No pause before the single retry of the signature audit.
      AUDIT_RETRY_DELAY_SECONDS: '0',
      ...defaultVersionEnv(overrides),
    },
  });

  return {
    status: result.status ?? -1,
    // GitHub reads `::error::` annotations from STDOUT, so that is where the
    // step writes them and where a test has to look.
    stderr: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    argv: readFileSync(record, 'utf8').split('\n').filter((line) => line.length > 0),
    githubPath: readFileSync(githubPath, 'utf8'),
    githubOutput: readFileSync(githubOutputFile, 'utf8'),
    githubSummary: readFileSync(githubSummaryFile, 'utf8'),
    prefix,
    plantedRan: readFileSync(plantedRecord, 'utf8').split('\n').filter((line) => line.length > 0),
  };
}

describe('action.yml installs the gates without trusting them first', () => {
  it('refuses an npm too old to verify signatures, naming the real cause', () => {
    // `npm audit signatures` is not version-stable. Below 10.5.2 it fails on a
    // CLEAN install of these very packages, because the client's bundled keys
    // and TUF root are stale. On 10.5.0 it says "Someone might have tampered
    // with these packages", naming our own; on 10.2.4 it is
    // EEXPIREDSIGNATUREKEY. Both are false and both are alarming.
    //
    // Bisected against a real install of the four gates, on a cold cache and a
    // fresh home: 8.19.4, 9.9.4, 10.2.4, 10.5.0 and 10.5.1 fail; 10.5.2 and
    // later pass. That maps to Node 18.19.x and 20.10 through 20.12, which
    // setup-node will hand a consumer today. This action does not install Node
    // itself -- the documented workflow has the caller do it -- so the floor is
    // enforced rather than assumed.
    // 10.5.1 is the LAST version that fails, and it is what Node 22.0.0 ships.
    //
    // THE 20-DIGIT MAJOR IS NOT FILLER. The floor is shell arithmetic, and
    // `[` refuses an operand that will not fit a machine integer: it writes
    // "out of range" and exits 2, which an `if` reads as false. A
    // refuse-if-bad shape would therefore have taken that as permission to
    // proceed and installed on it. The step is written as accept-only-if
    // instead, so the error leaves NPM_OK at 0 and the step refuses; nothing
    // pinned that restructure until this input, which a mutant with the old
    // shape passed every other assertion in this file while failing.
    for (const old of ['8.19.4', '9.9.4', '10.2.4', '10.5.0', '10.5.1', '99999999999999999999.0.0']) {
      const run = runInstall({}, old);
      expect([old, run.status]).not.toEqual([old, 0]);
      expect(run.stderr).toContain(old);
      expect(run.stderr).toContain('10.5.2 or newer');
      // It must never reach the install with a client that cannot verify.
      expect(run.argv).not.toContain('install');
    }
  });

  it('accepts the first npm that actually verifies, and newer', () => {
    // The floor must not be too high either: refusing a client that verifies
    // fine breaks consumers for nothing.
    // 10.5.2 leads the list deliberately: it is the first version measured to
    // pass on a cold cache, and it is what Node 20.13.0 and 20.13.1 ship. The
    // floor sat at 10.6.0 until a review bisected properly, and that number
    // refused those consumers with a message saying their client could not
    // verify when it could. Both edges of the real boundary are pinned now.
    for (const ok of ['10.5.2', '10.6.0', '10.9.2', '11.0.0', '12.0.0']) {
      expect([ok, runInstall({}, ok).status]).toEqual([ok, 0]);
    }
  });

  it('still sees the version when npm prints a notice above it', () => {
    // The shape that defeated two earlier versions of this floor. A client
    // that prints an upgrade notice first passed the per-line shape check and
    // then failed the arithmetic on the whole string, so the `if` read false
    // and the floor was skipped -- on a client the floor exists to refuse.
    const old = runInstall({}, 'npm notice a new version is available\\n10.5.0');
    expect(old.status).not.toBe(0);
    expect(old.stderr).toContain('10.5.2 or newer');
    expect(old.argv).not.toContain('install');

    // And the same shape must not refuse a client that is fine.
    const current = runInstall({}, 'npm notice a new version is available\\n10.9.2');
    expect(current.status).toBe(0);
    expect(current.argv).toContain('install');
  });

  it('refuses rather than assumes when it cannot read a version at all', () => {
    // A guard that fails open when it cannot see is not a guard. An earlier
    // draft compared the raw string: an unexpected answer made the comparison
    // error, the `if` read false, and every client passed the floor.
    const run = runInstall({}, '');
    expect(run.status).not.toBe(0);
    expect(run.argv).not.toContain('install');
  });

  it('never lets an installed package run its own install scripts', () => {
    // This step runs on a runner holding the job's token, and the four things
    // it installs are CONTROL INPUTS: they decide whether a pull request is
    // allowed to merge. Without `--ignore-scripts` every package in the
    // resolved tree gets arbitrary code execution here on every run.
    //
    // Verified against the real registry rather than assumed to transfer from
    // vault-guard: all four gates install and report their versions correctly
    // with the flag set.
    expect(runInstall().argv).toContain('--ignore-scripts');
  });

  it('declares all four gates in a manifest, or the audit skips every one of them', () => {
    // `npm audit signatures` audits the tree's EDGES OUT, and a global install
    // leaves `<prefix>/lib` with a `node_modules` and no manifest, so the root
    // declares nothing and the four packages just installed sit on the far end
    // of no edge. Their dependencies get audited; the gates themselves do not.
    //
    // Measured on the real four-package tree: 32 signatures and 8 attestations
    // without this file, 36 and 12 with it. The four missing ones are exactly
    // the four gates. This bug shipped once in vault-guard's single-package
    // version of the same step and was caught in review.
    const run = runInstall();
    const manifest = JSON.parse(
      readFileSync(path.join(run.prefix, 'lib', 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };

    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      '@vaultcompass/conductor',
      '@vaultcompass/dep-guard',
      '@vaultcompass/intent-guard',
      '@vaultcompass/vault-guard',
    ]);
    // The NAMES are what matter to the audit: it resolves each edge by name
    // and audits the version that is on disk. A manifest declaring a wrong or
    // even nonexistent version still audits the installed one and exits 0,
    // measured. So these version assertions pin the file against DRIFT from
    // the install; they are not what makes the check cover the right thing.
    // Naming a package that is not installed is the quiet case: the audit
    // skips it and still exits 0.
    expect(manifest.dependencies['@vaultcompass/vault-guard']).toBe('1.17.0');
    expect(manifest.dependencies['@vaultcompass/intent-guard']).toBe('1.15.0');
    expect(manifest.dependencies['@vaultcompass/conductor']).toBe('1.7.0');
    expect(manifest.dependencies['@vaultcompass/dep-guard']).toBe('0.24.0');
  });

  it('carries a version override into the manifest as well as the install', () => {
    // Keeps the manifest honest about what was installed. Not a security
    // property: see above, the audit reads the name and takes the version off
    // disk.
    const run = runInstall({ VAULT_GUARD_VERSION: '1.7.0' });
    const manifest = JSON.parse(
      readFileSync(path.join(run.prefix, 'lib', 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['@vaultcompass/vault-guard']).toBe('1.7.0');
  });

  it('verifies what the registry serves for every name and version it installed', () => {
    // Deliberately not "verifies what it installed": the command refetches
    // manifests from the registry and hashes nothing on disk, so a tampered
    // install passes it. Bounded, and the action comments say so.
    const argv = runInstall().argv;
    expect(argv).toContain('audit');
    expect(argv).toContain('signatures');
  });
});

describe('action.yml installs the gates outside the tree', () => {
  it('pins all four packages to an exact version by default', () => {
    // Exact, never a range and never a tag. The version that judges a pull
    // request has to be decided on the base branch, and a range is a decision
    // taken by the registry on the morning of the run.
    for (const input of VERSION_INPUTS) {
      expect(String(action.inputs?.[input]?.default ?? '')).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(action.inputs?.['conductor-version']?.default).toBe('1.7.0');
    expect(action.inputs?.['dep-guard-version']?.default).toBe('0.24.0');
    expect(action.inputs?.['vault-guard-version']?.default).toBe('1.17.0');
    expect(action.inputs?.['intent-guard-version']?.default).toBe('1.15.0');
  });

  it('accepts an exact version', () => {
    expect(runValidate({ VAULT_GUARD_VERSION: '2.0.1' }).status).toBe(0);
  });

  it('refuses a value carrying a shell metacharacter', () => {
    // The value reaches a command line. It arrives through the environment
    // rather than through an expression, so it cannot rewrite the script, but
    // a package specifier is still not a place to accept punctuation.
    const refused = runValidate({ VAULT_GUARD_VERSION: '1.7.0;rm' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/vault-guard-version/);
  });

  it('refuses a dist-tag, latest included', () => {
    // latest is the whole point of the refusal: it moves, so the version
    // judging a pull request would be whatever the registry served that
    // morning rather than the one pinned on the base branch.
    expect(runValidate({ CONDUCTOR_VERSION: 'latest' }).status).toBe(1);
    expect(runValidate({ DEP_GUARD_VERSION: '^0.6.0' }).status).toBe(1);
  });

  it('validates every one of the four, not just the first', () => {
    for (const variable of Object.values(VERSION_VARS)) {
      expect(runValidate({ [variable]: 'latest' }).status).toBe(1);
    }
  });

  it('asks npm for exactly the four packages at exactly the input versions', () => {
    const { argv } = runInstall();

    // Every argument npm is given across the whole step, in order. The
    // verification call is part of it: asserting only the install would let a
    // second npm invocation be added, or removed, without anything noticing.
    expect(argv).toEqual([
      // The client-version preflight. Below npm 10.5.2 the verification at the
      // end of this step calls a clean install tampered with, so the step
      // refuses up front and says which npm it found.
      '--version',
      'install',
      '-g',
      '--ignore-scripts',
      '@vaultcompass/conductor@1.7.0',
      '@vaultcompass/dep-guard@0.24.0',
      '@vaultcompass/vault-guard@1.17.0',
      '@vaultcompass/intent-guard@1.15.0',
      'audit',
      'signatures',
    ]);
  });

  it('carries an overridden version through to the package specifier', () => {
    const { argv } = runInstall({ VAULT_GUARD_VERSION: '1.9.2' });
    expect(argv).toContain('@vaultcompass/vault-guard@1.9.2');
    expect(argv).not.toContain('@vaultcompass/vault-guard@1.9.1');
  });

  it('prepends the install bin directory to PATH rather than calling it by path', () => {
    const { githubPath } = runInstall();
    expect(githubPath.trim()).toMatch(/[/\\]bin$/);
  });

  it('writes nothing to GITHUB_PATH when the signature audit fails, so no unverified bin reaches a later step', () => {
    // Audit finding F1 (2026-10-12): the render and post steps run if:
    // always(), after a failed install step, and the runner honours the file
    // commands that step wrote before failing. An entry here would put a
    // package that failed verification ahead of the system's node, gh and
    // bash in the step that holds the job token.
    const failed = runInstall({}, '10.9.2', 2);
    expect(failed.status).not.toBe(0);
    expect(failed.githubPath).toBe('');
    // The control: the same harness with a passing audit does write it.
    expect(runInstall({}, '10.9.2', 1).githubPath.trim()).toMatch(/[/\\]bin$/);
  });

  it('runs nothing from the gate prefix inside the install step, even when an earlier use put it on PATH', () => {
    // A second use of the action in one job: the first use's GITHUB_PATH
    // entry for the same prefix is live here, and the npm install below puts
    // the NEW, not yet verified bins into it. bash first looks up tr, sed,
    // sleep (and mkdir, cat) after that install, so a planted one would run
    // in this step on a failed audit and could append verification-ok=true
    // to GITHUB_OUTPUT. The step drops the prefix from its own PATH first.
    const tools = ['tr', 'sed', 'sleep', 'mkdir', 'cat', 'printf', 'grep', 'head'];
    const failed = runInstall({}, '10.9.2', 2, tools);
    expect(failed.plantedRan).toEqual([]);
    expect(failed.status).not.toBe(0);
    expect(failed.githubOutput).not.toContain('verification-ok=true');
    expect(failed.githubOutput).toContain('verification-failed=true');
    const passed = runInstall({}, '10.9.2', 0, tools);
    expect(passed.plantedRan).toEqual([]);
    expect(passed.status).toBe(0);
  });

  it('invokes conductor by absolute path, never by bare name', () => {
    // dep-guard, vault-guard and intent-guard all call their own binary by
    // absolute path and document it as resistance to a workflow that
    // prepends its own node_modules/.bin. Conductor resolving ITSELF by name
    // was the odd one out, and it is also why a skipped PATH write read as a
    // missing tool rather than as the refusal it was. PATH still carries the
    // prefix, because the umbrella resolves each GATE by name.
    const executable = readFileSync(path.join(ROOT, 'action.yml'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !line.startsWith('#'));
    expect(executable.filter((line) => line.startsWith('conductor "${ARGS[@]}"'))).toHaveLength(0);
    expect(
      executable.filter((line) => line.startsWith('"$CONDUCTOR_BIN" "${ARGS[@]}"'))
    ).toHaveLength(2);
  });

  it('records why signature verification failed and still exits non-zero', () => {
    // Fail-closed is not being relaxed here: the exit is still non-zero and
    // the gates step still does not run. What is pinned is that the REASON
    // survives, so a run can say why nothing was checked. Left to die bare
    // under set -eu, the audit took its reason with it and the next step
    // reported a missing binary instead.
    // Executable lines only. The step explains this branch at length, so a
    // bare substring check would be satisfied by the explanation and would
    // stay green after the code it describes was deleted. That is the defect
    // this family keeps finding in its own pins.
    // Trailing comments are stripped too, not just whole-line ones. A
    // whole-line-only filter is defeated by replacing the real line and
    // appending the original after a `#`, which is how a reviewer deleted
    // fail-closed from this step with the entire suite still green.
    const executable = installScript
      .split('\n')
      .map((line) => line.split('#')[0].trim())
      .filter((line) => line.length > 0);
    const has = (needle: string): boolean =>
      executable.some((line) => line.includes(needle));

    expect(has('verification-failed=true')).toBe(true);
    expect(has('verification-reason=%s')).toBe(true);
    expect(has('::error::conductor: could not verify')).toBe(true);
    expect(has('exit "$audit_status"')).toBe(true);
    // The single retry is real code, not only prose about it.
    expect(has('sleep "$AUDIT_RETRY_DELAY_SECONDS"')).toBe(true);
    // Accept only if provably ok. Later steps branch on THIS, so it must be
    // written after the audit has actually passed, never inferred from the
    // absence of a failure flag.
    expect(has('verification-ok=true')).toBe(true);
  });

  it('sets the pause before the single audit retry to five seconds', () => {
    expect(stepEnv('install')['AUDIT_RETRY_DELAY_SECONDS']).toBe('5');
  });

  it('runs the signature audit once when it passes, with no notice', () => {
    const run = runInstall();
    expect(run.status).toBe(0);
    expect(run.argv.filter((a) => a === 'audit')).toHaveLength(1);
    expect(run.githubOutput).toContain('verification-ok=true');
    expect(run.stderr).not.toContain('::notice::conductor: the registry signature audit');
  });

  it('retries a failed signature audit once and continues when the retry passes', () => {
    const run = runInstall({}, '10.9.2', 1);
    expect(run.status).toBe(0);
    expect(run.argv.filter((a) => a === 'audit')).toHaveLength(2);
    expect(run.githubOutput).toContain('verification-ok=true');
    const lines = run.stderr.split('\n');
    const notice = lines.filter((l) => l.startsWith('::notice::'));
    expect(notice).toHaveLength(1);
    expect(notice[0]).toMatch(
      /^::notice::conductor: the registry signature audit failed once and passed on retry; the first attempt said: .*attempt 1: 1 package has an invalid attestation/
    );
    expect(notice[0]).not.toContain('\r');
    expect(notice[0]).not.toContain('attempt 2');
    expect(lines.filter((l) => l.startsWith('::warning::injected'))).toHaveLength(0);
  });

  it('strips carriage returns from the raw print of the audit output, so no injected command starts a line (issue #83)', () => {
    // The shim's failing audit prints "attempt N: ...\r::warning::injected".
    // The runner's log reader treats a lone CR as a line terminator, so the
    // split here is on CR as well as LF, which is the reader's own view. A
    // split on LF alone sees one line beginning "attempt" and passes
    // whether or not the CR is stripped.
    for (const failures of [1, 2]) {
      const run = runInstall({}, '10.9.2', failures);
      const lines = run.stderr.split(/\r\n|\r|\n/);
      expect(lines.filter((l) => l.startsWith('::warning::injected'))).toHaveLength(0);
      expect(run.stderr).not.toContain('\r');
      // The control: the raw print itself is still there.
      expect(lines.some((l) => l.startsWith('attempt 1: 1 package has an invalid attestation'))).toBe(true);
    }
  });

  it('records a could-not-run verdict and its reason on the summary when verification fails', () => {
    const run = runInstall({}, '10.9.2', 2);
    const outputLines = run.githubOutput.split('\n').filter((l) => l.startsWith('verdict='));
    expect(outputLines).toEqual(['verdict=could-not-run']);
    expect(run.githubSummary).toMatch(/^conductor verdict: could-not-run \(attempted twice/);
    expect(run.githubSummary).toContain('attempt 2');
    expect(run.githubSummary).not.toContain('\r');
    expect(run.githubSummary.trimEnd().split('\n')).toHaveLength(1);
  });

  it('writes no verdict when verification passes, leaving the gates step to write it', () => {
    const run = runInstall();
    expect(run.githubOutput).not.toContain('verdict=');
    expect(run.githubSummary).toBe('');
  });

  it('fails closed after exactly two failed signature audits', () => {
    const run = runInstall({}, '10.9.2', 2);
    // The second attempt's status, not the first's.
    expect(run.status).toBe(12);
    expect(run.argv.filter((a) => a === 'audit')).toHaveLength(2);
    expect(run.githubOutput).toContain('verification-failed=true');
    expect(run.githubOutput).not.toContain('verification-ok=true');
    const lines = run.stderr.split('\n');
    const errors = lines.filter((l) => l.startsWith('::error::conductor: could not verify'));
    expect(errors).toHaveLength(1);
    const reasons = run.githubOutput.split('\n').filter((l) => l.startsWith('verification-reason='));
    expect(reasons).toHaveLength(1);
    for (const line of [errors[0], reasons[0]]) {
      expect(line).toContain('attempted twice');
      expect(line).toContain('attempt 2');
      expect(line).not.toContain('attempt 1');
      expect(line).not.toContain('\r');
    }
    expect(lines.filter((l) => l.startsWith('::warning::injected'))).toHaveLength(0);
  });

  it('installs under the runner temp, never into the workspace', () => {
    // An install into the checkout would put the programs that judge the pull
    // request inside the tree being judged, and leave them there for the
    // gates to scan.
    expect(stepEnv('install')['npm_config_prefix']).toMatch(/runner\.temp/);
    expect(installScript).not.toMatch(/working-directory/);
  });

  it('also RUNS outside the checkout, so npm never starts in the head tree', () => {
    // A composite step with no working-directory runs at the workspace root.
    // npm in global mode is not known to read a project's configuration from
    // there, and this step must not rest on that: the reason it is safe would
    // be a property of a version of npm rather than of this file.
    expect(steps.find((step) => step.id === 'install')).toHaveProperty(
      'working-directory',
      '${{ runner.temp }}'
    );
  });

  it('installs unconditionally, so a push and a pull request take one code path', () => {
    const install = steps.find((step) => step.id === 'install');
    expect(install).toBeDefined();
    expect(install).not.toHaveProperty('if');
    expect(steps.find((step) => step.id === 'validate')).not.toHaveProperty('if');
    expect(String(action.description ?? '') + script).toMatch(/unconditional/i);
  });

  it('validates before it installs, and installs before it runs', () => {
    const ids = steps.map((step) => step.id);
    expect(ids.indexOf('validate')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('validate')).toBeLessThan(ids.indexOf('install'));
    expect(ids.indexOf('install')).toBeLessThan(ids.indexOf('gates'));
  });

  it('reads the versions from the environment rather than expanding them into a script', () => {
    // Same rule as every other input in this file: an expression expanded
    // inside a run block is pasted in as source text before the shell sees it.
    expect(validateScript).not.toMatch(/\$\{\{/);
    expect(installScript).not.toMatch(/\$\{\{/);
    for (const input of VERSION_INPUTS) {
      expect(Object.values(stepEnv('validate'))).toContain(`\${{ inputs.${input} }}`);
      expect(Object.values(stepEnv('install'))).toContain(`\${{ inputs.${input} }}`);
    }
  });

  it('declares the pull-request test from the event payload, the same as the gates step', () => {
    // NOT read as the runner's bare default variable. A step-level `env:` entry
    // wins over a job-level one, and `github.base_ref` is resolved from the
    // event payload rather than from anything the workflow author writes, so
    // the obvious bypass -- `env: GITHUB_BASE_REF: ""` at job level, written by
    // the same pull request that writes the pins -- cannot reach this step even
    // if the platform's no-overwrite guarantee for default variables failed.
    // The guarantee is the second line of defence, recorded in
    // docs/INVARIANTS.md and not depended on here.
    expect(stepEnv('validate').GITHUB_BASE_REF).toBe('${{ github.base_ref }}');
    // One spelling across the file: the gates step decides whether to pass
    // `--trust-base` off the same value, and two spellings of one event test
    // are two things to keep in step.
    expect(stepEnv('gates').GITHUB_BASE_REF).toBe(stepEnv('validate').GITHUB_BASE_REF);
  });
});

/**
 * On a pull request, none of the four version inputs may pin BACKWARD.
 *
 * The shape check above asks whether an input is an exact version. It says
 * nothing about WHICH one, and on a same-repo pull_request event GitHub runs
 * the workflow file from the head, so all four of these inputs are written by
 * the pull request being judged.
 */

/** The constant prefix in the validate step that each input is measured against. */
const TAG_CONSTANTS: Record<(typeof VERSION_INPUTS)[number], string> = {
  'conductor-version': 'TAG_CONDUCTOR',
  'dep-guard-version': 'TAG_DEP_GUARD',
  'vault-guard-version': 'TAG_VAULT_GUARD',
  'intent-guard-version': 'TAG_INTENT_GUARD',
};

// The components are READ OUT OF THE STEP rather than written down here. A copy
// in this file would go on agreeing with itself after the action moved, which is
// the one failure a drift guard cannot be allowed to have.
function tagPart(prefix: string, part: 'MAJOR' | 'MINOR' | 'PATCH'): string {
  const name = `${prefix}_${part}`;
  const found = new RegExp(`^\\s*${name}=([0-9]+)$`, 'm').exec(validateScript);
  expect([name, found === null]).toEqual([name, false]);
  return (found as RegExpExecArray)[1];
}

function tagVersion(prefix: string): string {
  return `${tagPart(prefix, 'MAJOR')}.${tagPart(prefix, 'MINOR')}.${tagPart(prefix, 'PATCH')}`;
}

/**
 * One REAL published version of each gate, below what this tag ships.
 *
 * Every one of the four inputs has published versions under its constant, so
 * the shipped step refuses real pins today and these cases can drive the
 * unmodified step text. Counted off the registry on 2026-10-04: 13 conductor
 * below 0.8.0 (0.2.0 through 0.7.0), 12 dep-guard below 0.10.0, 27 vault-guard
 * below 1.9.0, 10 intent-guard below 1.8.0. Each constant has since moved
 * past the version it named then: 14 conductor below 0.8.1, 28 vault-guard
 * below 1.9.1, 11 intent-guard below 1.8.1, and 15 dep-guard below 0.11.1,
 * which counts 0.10.1 and the withdrawn 0.11.0: sixty-eight pins by those
 * counts. Counted again on 2026-12-08 against this tag's constants, the registry
 * held 30 conductor versions below 1.0.0 (every one published, all 0.x, so the
 * conductor value below is now refused by the major comparison), 31 dep-guard
 * below 0.22.1, 41 vault-guard below 1.15.0 and 20 intent-guard below 1.11.0:
 * 122 pins a consumer could write and this tag refuses on a pull request.
 * The vault-guard constant has since moved to 1.15.2, which puts 1.15.0 and
 * 1.15.1 below it too: 43 vault-guard below 1.15.2 on the registry of
 * 2026-12-15. Counted again on 2026-12-18 against this tag's constants: 35 conductor
 * below 1.2.3, 33 dep-guard below 0.23.0, 44 vault-guard below 1.15.3 and 22
 * intent-guard below 1.13.0, 134 pins in all. The conductor constant has
 * since moved to 1.3.0, which puts 1.2.3 below it too: 36 conductor below
 * 1.3.0 on the registry of 2026-12-20, 135 pins in all. Counted again on
 * 2026-12-21 against this tag's constants: 37 conductor below 1.3.1, 34 dep-guard
 * below 0.23.1, 45 vault-guard below 1.15.4 and 23 intent-guard below 1.13.1, 139
 * pins in all. The conductor constant has since moved to 1.4.0, which puts
 * 1.3.1 below it too: counted again on 2026-12-22, 38 conductor below 1.4.0
 * (every version published), 34 dep-guard below 0.23.1, 45 vault-guard below
 * 1.15.4 and 23 intent-guard below 1.13.1, 140 pins in all. The vault-guard
 * constant has since moved to 1.15.5, which puts 1.15.4 below it too: counted
 * again on 2026-12-23, 38 conductor below 1.4.0, 34 dep-guard below 0.23.1, 46
 * vault-guard below 1.15.5 and 23 intent-guard below 1.13.1, 141 pins in all.
 * All four constants have since moved, to conductor 1.5.0, dep-guard 0.24.0,
 * vault-guard 1.16.0 and intent-guard 1.14.0: counted again on 2026-12-27,
 * before those three gate releases were on the registry, 39 conductor below
 * 1.5.0, 35 dep-guard below 0.24.0, 47 vault-guard below 1.16.0 and 24
 * intent-guard below 1.14.0, every version published of each, 145 pins in all.
 * Since that tag all four inputs also have a floor on every event; see the
 * describe block after this one. Three of the constants have since moved
 * again, to conductor 1.6.0, vault-guard 1.17.0 and intent-guard 1.15.0:
 * counted again on 2026-12-30, 40 conductor below 1.6.0 (every version
 * published), 35 dep-guard below 0.24.0, 48 vault-guard below 1.17.0 and 25
 * intent-guard below 1.15.0, 148 pins in all. The conductor constant has since
 * moved to 1.7.0, which puts 1.6.0 below it too: counted again on 2027-01-02,
 * 41 conductor below 1.7.0 (every version published), 35 dep-guard below
 * 0.24.0, 48 vault-guard below 1.17.0 and 25 intent-guard below 1.15.0, 149
 * pins in all.
 *
 * Each value here is a version somebody could really have pinned, not a number
 * invented to be low. A raised constant leaves them valid, since they only have
 * to sit BELOW it; a constant lowered under one of them turns these red, which
 * is the right answer for a tag that no longer ships what the table assumes.
 */
const PUBLISHED_BELOW: Record<(typeof VERSION_INPUTS)[number], string> = {
  'conductor-version': '0.3.0',
  'dep-guard-version': '0.5.0',
  'vault-guard-version': '1.6.0',
  'intent-guard-version': '1.4.0',
};

/**
 * The same step with ONE tag constant advanced by a minor version: the action
 * as it will be the day a newer gate ships and this tag starts shipping it.
 *
 * This device exists to prove DRIFT-FORWARD behaviour, that the comparison
 * follows the constant rather than a number frozen into this file, and NOT
 * because the rule is otherwise unobservable: every one of the four inputs has
 * real published versions below its constant (see PUBLISHED_BELOW), and the
 * cases driving the UNMODIFIED step on those versions are in the describe
 * block below.
 *
 * Advancing the constant is not a weakened program: every line of the check is
 * the shipped one, only the number it measures against moves. The replacement
 * is asserted to have MATCHED, so renaming or deleting the constant turns these
 * red rather than quietly re-testing the unmodified step.
 */
function scriptWithFutureTag(prefix: string): string {
  const future = validateScript.replace(
    new RegExp(`^(\\s*)${prefix}_MINOR=([0-9]+)$`, 'm'),
    (_all, indent: string, digits: string) => `${indent}${prefix}_MINOR=${Number(digits) + 1}`,
  );
  expect([prefix, future === validateScript]).toEqual([prefix, false]);
  return future;
}

describe('action.yml refuses a pull request that pins a gate backward', () => {
  it('refuses a version below the one this tag ships, for every one of the four', () => {
    // THE HOLE THIS CLOSES. Once a gate has two published versions, a pull
    // request can pin back to the one that predates the rule that would have
    // caught it, clear the shape check, and be judged by the rule set it chose
    // for itself. The action already refuses to offer an input that turns
    // pull-request mode off, for exactly this reason; the difference is that
    // deleting a control reads as deleting a control, while a version pin reads
    // as ordinary version management.
    for (const input of VERSION_INPUTS) {
      const prefix = TAG_CONSTANTS[input];
      const shipped = tagVersion(prefix);
      const run = runValidateScript(scriptWithFutureTag(prefix), {}, { GITHUB_BASE_REF: 'main' });
      expect([input, run.status]).not.toEqual([input, 0]);
      // The input by name: three other pins are in the same message's reach and
      // a refusal that does not say which one is wrong sends the reader looking.
      expect(run.stderr).toContain(input);
      // BOTH numbers, for the same reason the npm floor names both: what was
      // asked for, and what would have been accepted.
      expect(run.stderr).toContain(shipped);
      expect(run.stderr).toContain('pull request');
      // And the remedy, which is to stop pinning at all.
      expect(run.stderr).toContain('REMOVE the input');
    }
  });

  it('refuses a real published version of every one of the four, on the shipped step', () => {
    // THE UNMODIFIED STEP, on pins a consumer could write this morning. The
    // future-copy cases above prove the comparison follows the constant; these
    // prove the shipped file refuses something real, for all four inputs and
    // not only for intent-guard.
    for (const input of VERSION_INPUTS) {
      const asked = PUBLISHED_BELOW[input];
      const shipped = tagVersion(TAG_CONSTANTS[input]);
      const run = runValidate({ [VERSION_VARS[input]]: asked }, { GITHUB_BASE_REF: 'main' });
      expect([input, asked, run.status]).toEqual([input, asked, 1]);
      // The input by name, since three other pins are in the same message's
      // reach and a refusal that does not say which one sends the reader
      // looking.
      expect(run.stderr).toContain(input);
      // BOTH numbers: what was asked for, and what would have been accepted.
      expect(run.stderr).toContain(asked);
      expect(run.stderr).toContain(shipped);
      expect(run.stderr).toContain('REMOVE the input');
      // And THIS RULE only on a pull request, which is its SCOPE rather than
      // a claim that a push run is safe. With GITHUB_BASE_REF unset a pin
      // this old is refused there too, for all four inputs, by the
      // every-event floor and in its words, not this rule's.
      const push = runValidate({ [VERSION_VARS[input]]: asked }, {});
      expect([input, asked, push.status]).toEqual([input, asked, 1]);
      expect(push.stderr).toContain('on any event');
      expect(push.stderr).not.toContain('REMOVE the input');
    }
  });

  it('checks each input against its own constant, not against one shared number', () => {
    // Advancing ONE constant must refuse ONE input. A single constant serving
    // all four, or a loop that reads the wrong pair, would name the others too.
    const run = runValidateScript(
      scriptWithFutureTag('TAG_VAULT_GUARD'),
      {},
      { GITHUB_BASE_REF: 'main' },
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('vault-guard-version');
    expect(run.stderr).not.toContain('conductor-version');
    expect(run.stderr).not.toContain('dep-guard-version');
    expect(run.stderr).not.toContain('intent-guard-version');
  });

  it('reports every backward pin before exiting, like the shape check above it', () => {
    // Two bad pins should not need two runs to learn about.
    const run = runValidate(
      { INTENT_GUARD_VERSION: '1.4.0', VAULT_GUARD_VERSION: '1.6.0' },
      { GITHUB_BASE_REF: 'main' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('intent-guard-version');
    expect(run.stderr).toContain('vault-guard-version');
  });

  it('refuses the intent-guard version that shipped before this tag', () => {
    // Not hypothetical, and not reached through a modified copy: 1.4.0 is a
    // real published intent-guard version below what this tag ships, and a
    // pull request asking for it is asking to be judged by the gate that
    // refuses `--paths ""`.
    const run = runValidate({ INTENT_GUARD_VERSION: '1.4.0' }, { GITHUB_BASE_REF: 'main' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('1.4.0');
    expect(run.stderr).toContain(tagVersion(TAG_CONSTANTS['intent-guard-version']));
  });

  it('refuses a same-minor pin with a lower patch than the tag ships', () => {
    // pin_not_backward's third arm: pin_major == tag_major, pin_minor ==
    // tag_minor, and pin_patch below tag_patch. Every case above this one
    // drives the major or minor comparison. As of this tag the TAG constants
    // are 1.7.0 (conductor), 0.24.0 (dep-guard), 1.17.0 (vault-guard) and
    // 1.15.0 (intent-guard). Only an input whose shipped patch is above 0 has a
    // lower patch to refuse on the UNMODIFIED step, and as of this tag none
    // does: all four ship patch 0, so the arm is reachable only on a copy
    // (at v1.4.0, dep-guard 0.23.0, vault-guard 1.15.3 and
    // intent-guard 1.13.0 drove it on the shipped step). For all four it is
    // driven on the same step with one constant's patch advanced by one (the shipped version itself is
    // the lower patch), the way the minor arm is driven in the cases above,
    // and any input that does ship a patch above 0 is also driven on the
    // unmodified step. Either way the arm cannot go untested without somebody
    // noticing.
    for (const input of VERSION_INPUTS) {
      const prefix = TAG_CONSTANTS[input];
      const shipped = tagVersion(prefix);
      const patch = Number(tagPart(prefix, 'PATCH'));
      const raised = validateScript.replace(
        new RegExp(`^(\\s*)${prefix}_PATCH=([0-9]+)$`, 'm'),
        (_all, indent: string, digits: string) => `${indent}${prefix}_PATCH=${Number(digits) + 1}`,
      );
      expect([input, raised === validateScript]).toEqual([input, false]);
      const run = runValidateScript(raised, { [VERSION_VARS[input]]: shipped }, { GITHUB_BASE_REF: 'main' });
      expect([input, run.status]).toEqual([input, 1]);
      expect(run.stderr).toContain(shipped);
      expect(run.stderr).toContain(`${tagPart(prefix, 'MAJOR')}.${tagPart(prefix, 'MINOR')}.${patch + 1}`);
      if (patch > 0) {
        const pin = `${tagPart(prefix, 'MAJOR')}.${tagPart(prefix, 'MINOR')}.${patch - 1}`;
        const real = runValidate({ [VERSION_VARS[input]]: pin }, { GITHUB_BASE_REF: 'main' });
        expect([input, real.status]).toEqual([input, 1]);
        expect(real.stderr).toContain(pin);
        expect(real.stderr).toContain(shipped);
      }
    }
  });

  it('leaves push runs alone, where GITHUB_BASE_REF is not set', () => {
    // The event test is GITHUB_BASE_REF being non-empty, which is exactly how
    // the run step decides to pass `--trust-base`. With it unset this rule
    // accepts the same pins below a tag constant. That is SCOPE, not a safety
    // argument: a push to an unprotected branch runs that branch's own
    // workflow file, written by the same author, and this rule does not cover
    // it.
    for (const input of VERSION_INPUTS) {
      const push = runValidateScript(scriptWithFutureTag(TAG_CONSTANTS[input]), {}, {});
      expect([input, push.status]).toEqual([input, 0]);
    }
    // On the unmodified step, the versions v1.5.0 shipped, and the conductor
    // v1.6.0 shipped, are below this tag's constants and at or above their
    // every-event floors (the describe block after this one). So they are
    // refused on a pull request, by this rule, and accepted off one, by both.
    const between: Array<[(typeof VERSION_INPUTS)[number], string]> = [
      ['conductor-version', '1.5.0'],
      ['conductor-version', '1.6.0'],
      ['vault-guard-version', '1.16.0'],
      ['intent-guard-version', '1.14.0'],
    ];
    for (const [input, asked] of between) {
      const onPullRequest = runValidate({ [VERSION_VARS[input]]: asked }, { GITHUB_BASE_REF: 'main' });
      expect([input, asked, onPullRequest.status]).toEqual([input, asked, 1]);
      expect(onPullRequest.stderr).toContain(
        `it asks for ${asked}, which is older than ${tagVersion(TAG_CONSTANTS[input])}`,
      );
      for (const event of OFF_PULL_REQUEST) {
        const off = runValidate({ [VERSION_VARS[input]]: asked }, event);
        expect([input, asked, off.status, off.stderr]).toEqual([input, asked, 0, '']);
      }
    }
    // A pin below its floor is another matter: what this rule leaves alone
    // off a pull request, the floor answers, in its words and not this rule's.
    const unset = runValidate({ CONDUCTOR_VERSION: PUBLISHED_BELOW['conductor-version'] }, {});
    expect(unset.status).toBe(1);
    expect(unset.stderr).toContain('on any event');
    expect(unset.stderr).not.toContain('on this pull request');
    expect(unset.stderr).not.toContain('REMOVE the input');
    // An empty value is what Actions itself sets outside a pull request, and it
    // has to read the same as unset or every push build goes red.
    const empty = runValidate({ CONDUCTOR_VERSION: PUBLISHED_BELOW['conductor-version'] }, { GITHUB_BASE_REF: '' });
    expect([empty.status, empty.stderr]).toEqual([unset.status, unset.stderr]);
    expect(runValidate({}, { GITHUB_BASE_REF: '' }).status).toBe(0);
  });

  it('accepts the four versions this tag actually ships, on a pull request', () => {
    // Against the REAL step, not a future copy: the shipped defaults have to
    // pass on a pull-request run, or every consumer's pull request goes red the
    // day this lands.
    expect(runValidate({}, { GITHUB_BASE_REF: 'main' }).status).toBe(0);
    for (const input of VERSION_INPUTS) {
      const explicit = { [VERSION_VARS[input]]: tagVersion(TAG_CONSTANTS[input]) };
      expect([input, runValidate(explicit, { GITHUB_BASE_REF: 'main' }).status]).toEqual([input, 0]);
    }
  });

  it('allows pinning forward on a pull request, and orders numerically', () => {
    // Pinning FORWARD stays allowed, on an assumption this rule does not
    // enforce: that a newer gate is at least as strict. Forward pins are not
    // bounded.
    //
    // The `.100.` values are the ones a lexicographic comparison gets wrong
    // against this tag's constants: `1.100.0` sorts BELOW `1.15.0` as text and
    // above it as a version (and `0.100.0` below `0.24.0`), and refusing them
    // would refuse the very direction this rule leaves open. The versions
    // earlier tags shipped are below this tag's constants: v1.5.0's, and
    // v1.6.0's conductor, are refused in the push-runs case above, older ones
    // in the case after this one.
    const forward: Array<[string, string]> = [
      ['INTENT_GUARD_VERSION', '1.15.0'],
      ['INTENT_GUARD_VERSION', '1.16.0'],
      ['INTENT_GUARD_VERSION', '1.100.0'],
      ['INTENT_GUARD_VERSION', '2.0.0'],
      ['INTENT_GUARD_VERSION', '10.0.0'],
      ['DEP_GUARD_VERSION', '0.24.0'],
      ['DEP_GUARD_VERSION', '0.25.0'],
      ['DEP_GUARD_VERSION', '0.100.0'],
      ['VAULT_GUARD_VERSION', '1.17.0'],
      ['VAULT_GUARD_VERSION', '1.18.0'],
      ['CONDUCTOR_VERSION', '1.7.0'],
      ['CONDUCTOR_VERSION', '1.7.1'],
      ['CONDUCTOR_VERSION', '1.8.0'],
      ['CONDUCTOR_VERSION', '2.0.0'],
    ];
    for (const [variable, value] of forward) {
      const run = runValidate({ [variable]: value }, { GITHUB_BASE_REF: 'main' });
      expect([variable, value, run.status]).toEqual([variable, value, 0]);
    }
  });

  it('refuses the versions the previous tag shipped, and conductor 0.x below a 1.x tag', () => {
    // THE VERSIONS v0.19.2 SHIPPED, and the next minor or patch of each that
    // the forward case carried at that tag, on the UNMODIFIED step. Each is
    // below this tag's constant now, so a pull request that keeps an old
    // explicit pin after the action ref moves is refused here, which is what
    // docs/upgrading.md tells an adopter to expect.
    //
    // CONDUCTOR CROSSES A MAJOR. While TAG_CONDUCTOR_MAJOR was 0 no pin could
    // sit below it, so pin_not_backward's major test never refused a
    // conductor-version on the shipped step; a 0.x pin was decided by the
    // minor or patch comparison. At 1.0.0 a 0.x pin is neither above the tag's
    // major nor equal to it, so pin_ok stays 0 and the step refuses before any
    // minor or patch is read. 0.20.0 is the case that tells the two apart: its
    // minor is ABOVE the tag's 0, so a check that compared minors before
    // majors, or let a higher minor win across majors, would accept it.
    expect(Number(tagPart('TAG_CONDUCTOR', 'MAJOR'))).toBeGreaterThanOrEqual(1);
    const previous: Array<[(typeof VERSION_INPUTS)[number], string]> = [
      ['conductor-version', '0.19.2'],
      ['conductor-version', '0.20.0'],
      ['conductor-version', '1.0.0'],
      ['conductor-version', '1.1.0'],
      ['conductor-version', '1.2.0'],
      ['conductor-version', '1.2.1'],
      ['conductor-version', '1.2.2'],
      ['conductor-version', '1.2.3'],
      ['conductor-version', '1.2.4'],
      ['conductor-version', '1.3.0'],
      ['conductor-version', '1.3.1'],
      ['conductor-version', '1.3.2'],
      ['conductor-version', '1.4.0'],
      ['conductor-version', '1.4.1'],
      ['dep-guard-version', '0.21.0'],
      ['dep-guard-version', '0.22.0'],
      ['dep-guard-version', '0.22.1'],
      ['dep-guard-version', '0.22.2'],
      ['dep-guard-version', '0.23.0'],
      ['dep-guard-version', '0.23.1'],
      ['dep-guard-version', '0.23.2'],
      ['vault-guard-version', '1.13.6'],
      ['vault-guard-version', '1.14.0'],
      ['vault-guard-version', '1.15.0'],
      ['vault-guard-version', '1.15.2'],
      ['vault-guard-version', '1.15.3'],
      ['vault-guard-version', '1.15.4'],
      ['vault-guard-version', '1.15.5'],
      ['vault-guard-version', '1.15.6'],
      ['intent-guard-version', '1.10.6'],
      ['intent-guard-version', '1.11.0'],
      ['intent-guard-version', '1.12.0'],
      ['intent-guard-version', '1.13.0'],
      ['intent-guard-version', '1.13.1'],
      ['intent-guard-version', '1.13.2'],
    ];
    for (const [input, asked] of previous) {
      const shipped = tagVersion(TAG_CONSTANTS[input]);
      const run = runValidate({ [VERSION_VARS[input]]: asked }, { GITHUB_BASE_REF: 'main' });
      expect([input, asked, run.status]).toEqual([input, asked, 1]);
      expect(run.stderr).toContain(input);
      expect(run.stderr).toContain(`it asks for ${asked}, which is older than ${shipped}`);
      expect(run.stderr).toContain('REMOVE the input');
      // The scope of the rule, as in the cases above. Every version here,
      // conductor's included, is below that input's every-event floor as
      // well, so off a pull request it is refused by the floor, in the
      // floor's words.
      const push = runValidate({ [VERSION_VARS[input]]: asked }, {});
      expect([input, asked, push.status]).toEqual([input, asked, 1]);
      expect(push.stderr).toContain('on any event');
      expect(push.stderr).not.toContain('REMOVE the input');
    }
  });

  it('lets the shape check answer first for a value that is not a version', () => {
    // Two checks, deliberately, and the order decides which message a reader
    // gets. `latest` is not a backward pin, it is not a version at all, and the
    // useful answer says so rather than lecturing about pull requests.
    const run = runValidate({ INTENT_GUARD_VERSION: 'latest' }, { GITHUB_BASE_REF: 'main' });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/must be an exact version/);
    expect(run.stderr).not.toContain('REMOVE the input');
  });

  it('keeps each tag constant and its input default one number', () => {
    // THE DRIFT GUARD, and the most important case here. The constant the rule
    // measures against and the default the action ships have to say the same
    // thing. Let them drift and the rule measures against a version this tag
    // does not install: a constant left BEHIND the default goes on admitting
    // the pin it exists to refuse, and does it quietly.
    for (const input of VERSION_INPUTS) {
      expect([input, tagVersion(TAG_CONSTANTS[input])]).toEqual([
        input,
        String(action.inputs?.[input]?.default ?? ''),
      ]);
    }
  });

  it('writes the check accept-only-if, gated on the event, after the shape check', () => {
    // Stated as text because behaviour cannot see a check that is not there,
    // and because the FAILURE DIRECTION is the point. `[` exits 2 on a
    // malformed comparison and an `if` reads 2 as false, so a refuse-if shape
    // turns an arithmetic error into permission, on the one check whose whole
    // job is to refuse. The flag therefore starts at 0 and is only raised by a
    // comparison that succeeded.
    //
    // Comment lines are stripped first, the same as every other text rule in
    // this file: the step explains this at length, and a rule that fired on the
    // explanation would push the explanation out of the file.
    const code = validateScript
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    const shapeAt = code.indexOf('SEMVER=');
    const initAt = code.indexOf('pin_ok=0');
    const raiseAt = code.indexOf('pin_ok=1');
    const verdictAt = code.indexOf('"$pin_ok" -eq 1');
    const gateAt = code.indexOf('-n "${GITHUB_BASE_REF:-}"');
    const callAt = code.indexOf('check_pin conductor-version');
    const exitAt = code.indexOf('"$pin_status" -ne 0');
    expect([shapeAt, initAt, raiseAt, verdictAt, gateAt, callAt, exitAt].every((at) => at !== -1))
      .toBe(true);
    // The flag starts at 0, is only ever raised by a comparison that succeeded,
    // and is read last. An error on the way leaves it at 0 and the step
    // refuses.
    expect(raiseAt).toBeGreaterThan(initAt);
    expect(verdictAt).toBeGreaterThan(raiseAt);
    // And the whole thing runs on one event only, after the shape check. No
    // call is reachable before the gate: a check_pin above it would fire on
    // every push build.
    expect(gateAt).toBeGreaterThan(shapeAt);
    expect(callAt).toBeGreaterThan(gateAt);
    expect(exitAt).toBeGreaterThan(callAt);
    expect(code.slice(0, gateAt)).not.toMatch(/^\s*check_pin /m);
    // Compared component by component, never as text.
    expect(code).not.toMatch(/"\$pin_value" *[<>]/);
  });
});

/**
 * The every-event floor for the four version inputs.
 *
 * The backward-pin rule above holds on a pull request only. Off one, a
 * version input could install any published version, and each floor here is
 * the first release of its gate, or of the umbrella, with the checks this tag
 * relies on: an older one chosen through an input would run without them. So
 * the validate step refuses such an input on every event, before anything is
 * installed.
 *
 * FLOOR_* are their own constants in the step, read out of it here the way the
 * TAG ones are. conductor-version has one too, in the same order as the
 * pull-request rule reads the inputs: the umbrella first.
 */
const FLOOR_CONSTANTS = {
  'conductor-version': 'FLOOR_CONDUCTOR',
  'dep-guard-version': 'FLOOR_DEP_GUARD',
  'vault-guard-version': 'FLOOR_VAULT_GUARD',
  'intent-guard-version': 'FLOOR_INTENT_GUARD',
} as const;
const FLOORED_INPUTS = Object.keys(FLOOR_CONSTANTS) as Array<keyof typeof FLOOR_CONSTANTS>;

/**
 * Real published versions below each floor: the old one PUBLISHED_BELOW
 * carries, and the newest on the registry of 2026-12-27, which is the default
 * of v1.4.0 (on `main` for vault-guard) and the pin most likely to be left behind.
 */
const PUBLISHED_BELOW_FLOOR: Record<keyof typeof FLOOR_CONSTANTS, string[]> = {
  'conductor-version': [PUBLISHED_BELOW['conductor-version'], '1.4.0'],
  'dep-guard-version': [PUBLISHED_BELOW['dep-guard-version'], '0.23.1'],
  'vault-guard-version': [PUBLISHED_BELOW['vault-guard-version'], '1.15.5'],
  'intent-guard-version': [PUBLISHED_BELOW['intent-guard-version'], '1.13.1'],
};

/** Events that are not a pull request: GITHUB_BASE_REF unset, and set empty as Actions sets it. */
const OFF_PULL_REQUEST: Array<Record<string, string>> = [{}, { GITHUB_BASE_REF: '' }];

function numericParts(version: string): number[] {
  return version.split('.').map(Number);
}

function atLeast(version: string, floor: string): boolean {
  const [a, b] = [numericParts(version), numericParts(floor)];
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return true;
}

describe('action.yml refuses a version input below its floor on every event', () => {
  it('holds the four floors at the first releases with the checks this tag relies on', () => {
    // The numbers, written down once: moving a floor is a decision, and this
    // is where it shows up in review.
    expect(tagVersion('FLOOR_CONDUCTOR')).toBe('1.5.0');
    expect(tagVersion('FLOOR_DEP_GUARD')).toBe('0.24.0');
    expect(tagVersion('FLOOR_VAULT_GUARD')).toBe('1.16.0');
    expect(tagVersion('FLOOR_INTENT_GUARD')).toBe('1.14.0');
  });

  it('keeps each floor at or below its tag constant, so the default clears it', () => {
    // A floor above what the tag ships would refuse the default on every run.
    // And with the floor at or below the tag constant, nothing the
    // pull-request rule accepts is below the floor.
    for (const input of FLOORED_INPUTS) {
      const floor = tagVersion(FLOOR_CONSTANTS[input]);
      const shipped = tagVersion(TAG_CONSTANTS[input]);
      expect([input, floor, shipped, atLeast(shipped, floor)]).toEqual([input, floor, shipped, true]);
    }
    for (const event of [...OFF_PULL_REQUEST, { GITHUB_BASE_REF: 'main' }]) {
      expect(runValidate({}, event).status).toBe(0);
    }
  });

  it('refuses a real published version below the floor when the run is not a pull request', () => {
    for (const input of FLOORED_INPUTS) {
      const floor = tagVersion(FLOOR_CONSTANTS[input]);
      for (const asked of PUBLISHED_BELOW_FLOOR[input]) {
        expect([input, asked, atLeast(asked, floor)]).toEqual([input, asked, false]);
        for (const event of OFF_PULL_REQUEST) {
          const run = runValidate({ [VERSION_VARS[input]]: asked }, event);
          expect([input, asked, run.status]).toEqual([input, asked, 1]);
          // The input by name, both numbers, that it holds on any event, why,
          // and both remedies.
          expect(run.stderr).toContain('refused the ' + input + ' input: it asks for ' + asked);
          expect(run.stderr).toContain('older than ' + floor + ', on any event');
          // The umbrella is not a gate, and its message does not call it one.
          const what = input === 'conductor-version' ? 'umbrella' : 'gate';
          expect(run.stderr).toContain('an older ' + what + ' chosen through the input would run without them');
          expect(run.stderr).toContain('remove the input');
          expect(run.stderr).toContain('or raise it to ' + floor + ' or later');
          expect(run.stderr).toContain('the line to write: ' + input + ': ' + floor);
          // Not the pull-request rule's words: this is not a pull request.
          expect(run.stderr).not.toContain('on this pull request');
        }
      }
    }
  });

  it('leaves a pull request to the backward-pin rule, which answers first', () => {
    // On a pull request the same pin is refused by the rule above, in its
    // words, and the step exits there: one refusal for one input, not two.
    for (const input of FLOORED_INPUTS) {
      for (const asked of PUBLISHED_BELOW_FLOOR[input]) {
        const run = runValidate({ [VERSION_VARS[input]]: asked }, { GITHUB_BASE_REF: 'main' });
        expect([input, asked, run.status]).toEqual([input, asked, 1]);
        expect(run.stderr).toContain('on this pull request');
        expect(run.stderr).not.toContain('on any event');
      }
    }
  });

  it('accepts the floor itself and anything above it, ordered numerically', () => {
    // .100. is the value a comparison as text gets wrong: 0.100.0 sorts below
    // 0.24.0 as a string.
    for (const input of FLOORED_INPUTS) {
      const prefix = FLOOR_CONSTANTS[input];
      const [major, minor, patch] = [tagPart(prefix, 'MAJOR'), tagPart(prefix, 'MINOR'), tagPart(prefix, 'PATCH')];
      const accepted = [
        major + '.' + minor + '.' + patch,
        major + '.' + minor + '.' + (Number(patch) + 1),
        major + '.' + (Number(minor) + 1) + '.0',
        major + '.100.0',
        Number(major) + 1 + '.0.0',
      ];
      for (const asked of accepted) {
        for (const event of OFF_PULL_REQUEST) {
          const run = runValidate({ [VERSION_VARS[input]]: asked }, event);
          expect([input, asked, run.status, run.stderr]).toEqual([input, asked, 0, '']);
        }
      }
    }
  });

  it('reports every input below its floor before exiting', () => {
    const run = runValidate(
      {
        CONDUCTOR_VERSION: '1.4.0',
        DEP_GUARD_VERSION: '0.23.1',
        VAULT_GUARD_VERSION: '1.15.5',
        INTENT_GUARD_VERSION: '1.13.1',
      },
      {},
    );
    expect(run.status).toBe(1);
    for (const input of FLOORED_INPUTS) {
      expect(run.stderr).toContain('refused the ' + input + ' input');
    }
  });

  it('has a floor for conductor-version, at 1.5.0', () => {
    // The umbrella has a floor of its own on every event, for the same reason
    // as the gates: an older umbrella chosen through the input would run
    // without the checks this tag relies on. Stated as a case, with the
    // message whole, so that removing the floor is a decision.
    const asked = PUBLISHED_BELOW['conductor-version'];
    for (const event of OFF_PULL_REQUEST) {
      const run = runValidate({ CONDUCTOR_VERSION: asked }, event);
      expect(run.status).toBe(1);
      expect(run.stderr).toBe(
        'conductor: refused the conductor-version input: it asks for ' +
          asked +
          ', and this action installs no conductor older than 1.5.0, on any event. 1.5.0 is the first release with the checks this action tag relies on, and an older umbrella chosen through the input would run without them. Fix: remove the input, since the default is the version this action tag ships, or raise it to 1.5.0 or later.\n' +
          'conductor: the line to write: conductor-version: 1.5.0\n',
      );
      // The floor itself and a higher version are accepted.
      for (const accepted of ['1.5.0', '1.5.1', '1.10.0', '2.0.0']) {
        const ok = runValidate({ CONDUCTOR_VERSION: accepted }, event);
        expect([accepted, ok.status, ok.stderr]).toEqual([accepted, 0, '']);
      }
    }
    expect(validateScript).toMatch(/^\s*FLOOR_CONDUCTOR_MAJOR=1$/m);
  });

  it('measures each input against its own floor constant, and not against the tag constant', () => {
    // Driven with a pin at the floor itself, not with the default: since
    // v1.6.0 a default can be above its floor, and would clear a floor raised
    // by one minor. A copy with ONE floor raised a minor refuses that pin and
    // names no other input. A copy with one TAG constant raised changes
    // nothing off a pull request: the floor does not read it.
    for (const input of FLOORED_INPUTS) {
      const prefix = FLOOR_CONSTANTS[input];
      const floor = tagVersion(prefix);
      const atFloor = { [VERSION_VARS[input]]: floor };
      const raised = runValidateScript(scriptWithFutureTag(prefix), atFloor, {});
      expect([input, raised.status]).toEqual([input, 1]);
      expect(raised.stderr).toContain('refused the ' + input + ' input: it asks for ' + floor);
      for (const other of VERSION_INPUTS) {
        if (other !== input) expect(raised.stderr).not.toContain(other);
      }
      const tagRaised = runValidateScript(scriptWithFutureTag(TAG_CONSTANTS[input]), atFloor, {});
      expect([input, tagRaised.status]).toEqual([input, 0]);
    }
  });

  it('refuses when the comparison cannot be made', () => {
    // The failure direction. A floor component that is not a number makes
    // every test of it exit 2, which an if reads as false; written
    // refuse-if-older that would be permission. Here a pin at the floor
    // itself is refused, on a copy of the step with one constant spoiled. The
    // floor and not the default, because all three components decide that pin:
    // a default a minor above its floor is accepted before the patch is read.
    for (const input of FLOORED_INPUTS) {
      const prefix = FLOOR_CONSTANTS[input];
      const atFloor = { [VERSION_VARS[input]]: tagVersion(prefix) };
      expect([input, runValidate(atFloor, {}).status]).toEqual([input, 0]);
      for (const part of ['MAJOR', 'MINOR', 'PATCH'] as const) {
        const spoiled = validateScript.replace(
          new RegExp('^(\\s*)' + prefix + '_' + part + '=[0-9]+$', 'm'),
          (_all, indent: string) => indent + prefix + '_' + part + '=x',
        );
        expect([input, part, spoiled === validateScript]).toEqual([input, part, false]);
        const run = runValidateScript(spoiled, atFloor, {});
        expect([input, part, run.status]).toEqual([input, part, 1]);
        expect(run.stderr).toContain('refused the ' + input + ' input');
      }
    }
  });

  it('lets the shape check answer first for a value that is not a version', () => {
    const run = runValidate({ DEP_GUARD_VERSION: 'latest' }, {});
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/must be an exact version/);
    expect(run.stderr).not.toContain('on any event');
  });

  it('runs on every event, after the pull-request rule, through the shared comparison', () => {
    // As text, with comment lines stripped, for what behaviour cannot show:
    // the calls sit outside the pull-request block and after it, and the
    // floor has no comparison of its own to drift into a weaker shape.
    const code = validateScript
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    const pullRequestExitAt = code.indexOf('"$pin_status" -ne 0');
    const functionAt = code.indexOf('check_floor() {');
    const firstCallAt = code.indexOf('check_floor conductor-version');
    const exitAt = code.indexOf('"$floor_status" -ne 0');
    expect([pullRequestExitAt, functionAt, firstCallAt, exitAt].every((at) => at !== -1)).toBe(true);
    expect(functionAt).toBeGreaterThan(pullRequestExitAt);
    expect(firstCallAt).toBeGreaterThan(functionAt);
    expect(exitAt).toBeGreaterThan(firstCallAt);
    const body = code.slice(functionAt, firstCallAt);
    expect(body).toContain('if pin_not_backward "$2" "$3" "$4" "$5"; then');
    expect(body).not.toMatch(/\[ /);
    // Four calls, one per input, each with its own three constants, at the
    // indentation of the step itself and so inside no if block.
    const stepIndent = /^( *)floor_status=0$/m.exec(code)?.[1];
    expect(stepIndent).toBeDefined();
    for (const input of FLOORED_INPUTS) {
      const prefix = FLOOR_CONSTANTS[input];
      const variable = VERSION_VARS[input];
      const call =
        stepIndent + 'check_floor ' + input + ' "$' + variable + '" "$' + prefix + '_MAJOR" "$' + prefix + '_MINOR" "$' + prefix + '_PATCH"';
      expect([input, code.split('\n').filter((line) => line === call).length]).toEqual([input, 1]);
    }
    expect(code.match(/^\s*check_floor [a-z]/gm)?.length).toBe(4);
  });
});

/**
 * The shape check refuses a leading zero on any of the three components.
 *
 * npm's specifier parser reads `01.2.3` and `0.6.00` as something it cannot
 * parse as a version at all, and falls back to reading them as a DIST-TAG,
 * which hands the registry the choice this check exists to take away from
 * it. A charset of three plain `[0-9]+` groups lets every one of those
 * through; the sibling scanners vault-guard and dep-guard both refuse them
 * with `^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`, and conductor's
 * own shape check has to match, since it feeds these same four inputs
 * straight into `npm install -g @vaultcompass/...@<version>`.
 *
 * The shape check runs before the event test, so it refuses a leading zero
 * on a push build as readily as on a pull request; none of these cases sets
 * GITHUB_BASE_REF.
 */
describe('action.yml refuses a leading zero in any of the four version inputs', () => {
  it('refuses a leading zero on the first component, for every one of the four', () => {
    for (const input of VERSION_INPUTS) {
      const run = runValidate({ [VERSION_VARS[input]]: '01.2.3' });
      expect([input, run.status]).not.toEqual([input, 0]);
      expect(run.stderr).toContain(input);
      expect(run.stderr).toContain('01.2.3');
      expect(run.stderr).toMatch(/leading zero/);
    }
  });

  it('refuses a leading zero on the minor or patch component too', () => {
    for (const value of ['0.06.0', '0.6.00']) {
      const run = runValidate({ INTENT_GUARD_VERSION: value });
      expect([value, run.status]).not.toEqual([value, 0]);
      expect(run.stderr).toMatch(/leading zero/);
    }
  });

  it('still accepts a component that is a genuine single zero, like the shipped defaults', () => {
    // The fix must refuse a leading zero on a multi-digit component without
    // refusing a lone zero digit: 0.8.0, 0.10.0 and 1.8.0-shaped versions all
    // carry one or more single-zero components and have to keep passing.
    for (const input of VERSION_INPUTS) {
      const shipped = String(action.inputs?.[input]?.default ?? '');
      expect([input, shipped, runValidate({ [VERSION_VARS[input]]: shipped }).status]).toEqual([
        input,
        shipped,
        0,
      ]);
    }
    expect(runValidate({ INTENT_GUARD_VERSION: '10.20.30' }).status).toBe(0);
  });
});

/**
 * The verdict token (issue #85), as the gates step publishes it: one run
 * writes the SARIF log, the text report and the exit status, and the step
 * reads the token out of the report that run wrote.
 *
 * Driven by RUNNING the step's own script against a conductor shim that
 * answers `run --help` like a conductor with (or without) --text-report,
 * writes a canned report to the path it is given, and exits with a canned
 * status.
 */
describe('action.yml: the verdict token from the gates step', () => {
  interface VerdictRun {
    status: number;
    stdout: string;
    githubOutput: string;
    summary: string;
    argv: string[];
    textReport: string;
    /** How many times conductor was invoked for a real run, not a help probe. */
    runs: number;
  }

  function runGatesForVerdict(options: {
    /** Does the installed conductor know --text-report? */
    supportsFlag?: boolean;
    /**
     * Other shapes of an old or odd `run --help`: one that mentions
     * --format <text|sarif> but not --text-report, and one that exits 1
     * (while printing the flag, so only the exit status can give it away).
     */
    help?: 'format-only' | 'exits-1';
    /** A conductor that cannot be started: not there, or there and not executable. */
    unstartable?: 'missing' | 'not-executable';
    /** What the run writes to the report path; undefined means it writes nothing. */
    body?: string;
    /** What the run writes to the --output (SARIF) path; undefined means it writes nothing. */
    sarif?: string;
    /** The output input; 'conductor.sarif' when left out. */
    output?: string;
    exit: number;
    /** A report already at the path before the run, which a run must not inherit. */
    stale?: string;
    /** Where GITHUB_STEP_SUMMARY points; 'none' leaves it unset. */
    summaryPath?: string | 'none';
    advisory?: string;
    /** Does the installed conductor's `run --help` also list --preview? */
    previewFlag?: boolean;
    /** The preview input; undefined is the input's own default, 'true'. */
    preview?: string;
    /** The shell that runs the step; the first `bash` on PATH when left out. */
    shell?: string;
    /** LANG and LC_ALL for the step; neither is set when left out. */
    locale?: string;
    /** The trust-base input; empty, so no trust base is passed, when left out. */
    trustBase?: string;
  }): VerdictRun {
    const supportsFlag = options.supportsFlag ?? true;
    const dir = tempDir();
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const argvLog = path.join(dir, 'argv.txt');
    const runsLog = path.join(dir, 'runs.txt');
    const bodyFile = path.join(dir, 'body.txt');
    const textReport = path.join(dir, 'conductor-text-report.txt');
    writeFileSync(argvLog, '');
    writeFileSync(runsLog, '');
    if (options.body !== undefined) {
      writeFileSync(bodyFile, options.body);
    }
    const sarifFile = path.join(dir, 'sarif-body.txt');
    if (options.sarif !== undefined) {
      writeFileSync(sarifFile, options.sarif);
    }
    if (options.stale !== undefined) {
      writeFileSync(textReport, options.stale);
    }
    const shim = path.join(bin, 'conductor');
    writeFileSync(
      shim,
      [
        '#!/bin/sh',
        'if [ "$1" = "run" ] && [ "$2" = "--help" ]; then',
        options.help === 'format-only'
          ? "  printf '  --format <text|sarif>  output format\\n  --output <path>\\n'"
          : supportsFlag || options.help === 'exits-1'
            ? "  printf '  --text-report <path>  write the text report too\\n'"
            : "  printf '  --output <path>\\n'",
        options.previewFlag === true ? "  printf '  --preview  run the preview under the proposed rules\\n'" : '  :',
        options.help === 'exits-1' ? '  exit 1' : '  exit 0',
        'fi',
        `printf 'run\\n' >> ${JSON.stringify(runsLog)}`,
        `for arg in "$@"; do printf '%s\\n' "$arg" >> ${JSON.stringify(argvLog)}; done`,
        'prev=""',
        'for arg in "$@"; do',
        '  if [ "$prev" = "--text-report" ]; then',
        options.body === undefined ? '    :' : `    cat ${JSON.stringify(bodyFile)} > "$arg"`,
        '  fi',
        '  if [ "$prev" = "--output" ]; then',
        options.sarif === undefined ? '    :' : `    cat ${JSON.stringify(sarifFile)} > "$arg"`,
        '  fi',
        '  prev="$arg"',
        'done',
        `exit ${options.exit}`,
        '',
      ].join('\n')
    );
    chmodSync(shim, options.unstartable === 'not-executable' ? 0o644 : 0o755);
    const githubOutput = path.join(dir, 'github-output.txt');
    writeFileSync(githubOutput, '');
    const summary = path.join(dir, 'summary.md');
    writeFileSync(summary, '');

    const env: Record<string, string> = {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      CONDUCTOR_BIN: options.unstartable === 'missing' ? path.join(dir, 'no-such-conductor') : shim,
      GITHUB_OUTPUT: githubOutput,
      GITHUB_EVENT_PATH: '',
      GITHUB_BASE_REF: '',
      GITHUB_HEAD_REF: '',
      BASE_REF: '',
      TRUST_BASE: options.trustBase ?? '',
      SPEC: '',
      STAGE: 'ci',
      OUTPUT: options.output ?? 'conductor.sarif',
      WORKDIR: '.',
      ADVISORY: options.advisory ?? 'false',
      PREVIEW: options.preview ?? 'true',
      TEXT_REPORT: textReport,
    };
    if (options.summaryPath !== 'none') {
      env.GITHUB_STEP_SUMMARY = options.summaryPath ?? summary;
    }
    if (options.locale !== undefined) {
      env.LANG = options.locale;
      env.LC_ALL = options.locale;
    }
    const result = spawnSync(options.shell ?? 'bash', ['-c', gatesScript], { cwd: dir, encoding: 'utf8', env });
    const read = (file: string): string => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    };
    return {
      status: result.status ?? -1,
      stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      githubOutput: read(githubOutput),
      summary: read(summary),
      argv: read(argvLog).split('\n').filter((line) => line.length > 0),
      textReport,
      runs: read(runsLog).split('\n').filter((line) => line.length > 0).length,
    };
  }

  const outputLines = (run: VerdictRun): string[] =>
    run.githubOutput.split('\n').filter((line) => line.length > 0);

  it('asks for the text report in the same run that writes the SARIF log, and runs once', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: pass\n', exit: 0 });
    expect(run.runs).toBe(1);
    expect(run.argv).toContain('--format');
    expect(run.argv[run.argv.indexOf('--format') + 1]).toBe('sarif');
    expect(run.argv[run.argv.indexOf('--text-report') + 1]).toBe(run.textReport);
    expect(run.argv).toContain('--verbose');
    expect(run.argv).toContain('--compact-on-refusal');
  });

  it('writes the token to the step summary and to a verdict output for a pass', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: pass\nrest\n', exit: 0 });
    expect(run.status).toBe(0);
    expect(run.summary).toBe('conductor verdict: pass\n\n');
    expect(outputLines(run)).toContain('verdict=pass');
    expect(outputLines(run)).toContain(`text-report=${run.textReport}`);
    expect(outputLines(run).some((line) => line.startsWith('sarif='))).toBe(true);
  });

  it('publishes nothing-checked at exit 0 and says on the summary that nothing was checked, never pass', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: nothing-checked\nrest\n', exit: 0 });
    expect(run.status).toBe(0);
    expect(outputLines(run)).toContain('verdict=nothing-checked');
    expect(outputLines(run)).not.toContain('verdict=pass');
    expect(run.summary).toContain('conductor verdict: nothing-checked');
    expect(run.summary).toContain('Nothing was checked.');
    // Since audit finding F4 the token also covers gates that ran and
    // examined nothing, so the summary may not claim that no gate ran.
    expect(run.summary).not.toContain('No gate ran,');
    expect(run.summary).toContain('every gate that ran had nothing to check');
    expect(existsSync(run.textReport)).toBe(true);
  });

  it('preserves exit status 1 for a blocked run, and publishes the token', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: blocked (2)\n', exit: 1 });
    expect(run.status).toBe(1);
    expect(run.summary).toContain('conductor verdict: blocked (2)');
    expect(outputLines(run)).toContain('verdict=blocked (2)');
  });

  it('publishes an advisory-blocked token while the step exits 0', () => {
    const run = runGatesForVerdict({
      body: 'conductor 9.9.9\nverdict-token: advisory-blocked (1)\n',
      exit: 0,
      advisory: 'true',
    });
    expect(run.status).toBe(0);
    expect(outputLines(run)).toContain('verdict=advisory-blocked (1)');
    expect(run.argv).toContain('--advisory');
  });

  it('preserves exit status 2 for a could-not-run, and publishes the token', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: could-not-run\n', exit: 2 });
    expect(run.status).toBe(2);
    expect(run.summary).toContain('conductor verdict: could-not-run');
    expect(outputLines(run)).toContain('verdict=could-not-run');
  });

  it('keeps conductor\'s exit status even when the summary cannot be written', () => {
    // errexit is off after the run, so a failed summary write neither turns a
    // clean exit into a failure nor a blocked one into anything else.
    // A "pass" token beside exit 1 or 2 is not a consistent pair, so it is
    // replaced by could-not-run rather than published.
    const expected: Record<number, string> = { 0: 'pass', 1: 'could-not-run', 2: 'could-not-run' };
    for (const exit of [0, 1, 2]) {
      const run = runGatesForVerdict({
        body: 'conductor 9.9.9\nverdict-token: pass\n',
        exit,
        summaryPath: '/nonexistent-dir-for-conductor-test/summary.md',
      });
      expect([exit, run.status]).toEqual([exit, exit]);
      expect(outputLines(run)).toContain(`verdict=${expected[exit]}`);
    }
  });

  it('never publishes a token that contradicts the exit status: pass at status 2 is could-not-run, and the report is deleted', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: pass\nclean\n', exit: 2 });
    expect(run.status).toBe(2);
    expect(outputLines(run)).toContain('verdict=could-not-run');
    expect(outputLines(run)).not.toContain('verdict=pass');
    expect(run.summary).toContain('conductor verdict: could-not-run');
    expect(run.summary).not.toContain('pass');
    // Deleted, so the comment step takes its "did not produce a report" branch.
    expect(existsSync(run.textReport)).toBe(false);
  });

  it('accepts every consistent pair and keeps the report, and rejects each inconsistent one', () => {
    const pairs: Array<[number, string, string]> = [
      [0, 'pass', 'pass'],
      [0, 'nothing-checked', 'nothing-checked'],
      [1, 'nothing-checked', 'could-not-run'],
      [2, 'nothing-checked', 'could-not-run'],
      [0, 'nothing-checked (1)', 'unknown'],
      [0, 'advisory-blocked (3)', 'advisory-blocked (3)'],
      [0, 'unenforced-findings (1)', 'unenforced-findings (1)'],
      [1, 'blocked (2)', 'blocked (2)'],
      [2, 'could-not-run', 'could-not-run'],
      [0, 'blocked (2)', 'unknown'],
      [0, 'could-not-run', 'unknown'],
      [1, 'pass', 'could-not-run'],
      [1, 'advisory-blocked (1)', 'could-not-run'],
      [1, 'unenforced-findings (1)', 'could-not-run'],
      [2, 'blocked (1)', 'could-not-run'],
      [7, 'pass', 'could-not-run'],
    ];
    for (const [exit, token, published] of pairs) {
      const run = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: ${token}\n`, exit });
      expect([exit, token, run.status]).toEqual([exit, token, exit]);
      expect([exit, token, outputLines(run).filter((l) => l.startsWith('verdict='))]).toEqual([
        exit,
        token,
        [`verdict=${published}`],
      ]);
      // The report survives exactly when the token was consistent.
      expect([exit, token, existsSync(run.textReport)]).toEqual([exit, token, published === token]);
    }
  });

  it('says unknown at status 0 for a line 2 outside the closed set, and deletes the report', () => {
    for (const token of ['pass (1)', 'blocked', 'blocked (x)', 'passed', 'pass extra', 'Pass', '']) {
      const run = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: ${token}\n`, exit: 0 });
      expect([token, run.status]).toEqual([token, 0]);
      expect([token, outputLines(run).includes('verdict=unknown')]).toEqual([token, true]);
      expect([token, existsSync(run.textReport)]).toEqual([token, false]);
    }
  });

  describe('SARIF written, not uploaded (issue 104)', () => {
    const HINT =
      'To read it in code scanning, a job that calls this action can add a github/codeql-action/upload-sarif step with if: always() ' +
      'after this one, as in the Quick start section of the conductor README. A job that calls the reusable workflow cannot add that step: that workflow uploads no SARIF log.';

    it('says in the summary and the log that the SARIF was written and not uploaded', () => {
      const run = runGatesForVerdict({
        body: 'conductor 9.9.9\nverdict-token: pass\n',
        sarif: '{"version":"2.1.0","runs":[]}',
        exit: 0,
      });
      expect(run.status).toBe(0);
      expect(run.summary).toBe(
        `conductor verdict: pass\n\nSARIF written to \`conductor.sarif\`, not uploaded by this action. ${HINT}\n\n`
      );
      expect(run.stdout).toContain(`conductor: SARIF written to conductor.sarif, not uploaded by this action. ${HINT}`);
      expect(HINT).toContain('reusable workflow');
      expect(HINT).not.toMatch(/^To read it in code scanning, add a github\/codeql-action\/upload-sarif step/);
    });

    it('says it on a failed run too, and keeps the exit status', () => {
      const run = runGatesForVerdict({
        body: 'conductor 9.9.9\nverdict-token: could-not-run\n',
        sarif: '{"version":"2.1.0","runs":[]}',
        exit: 2,
      });
      expect(run.status).toBe(2);
      expect(run.summary).toContain('SARIF written to `conductor.sarif`, not uploaded by this action.');
    });

    it('says nothing about SARIF when no log was written', () => {
      const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: pass\n', exit: 0 });
      expect(run.summary).not.toContain('SARIF');
      expect(run.stdout).not.toContain('SARIF written');
    });

    it('does not copy an output path with unsafe characters into the summary', () => {
      const run = runGatesForVerdict({
        body: 'conductor 9.9.9\nverdict-token: pass\n',
        sarif: '{"version":"2.1.0","runs":[]}',
        output: 'a`b.sarif',
        exit: 0,
      });
      expect(run.summary).toContain(
        "SARIF written to the path in this step's sarif output, not uploaded by this action."
      );
      expect(run.summary).not.toContain('a`b');
    });
  });

  it('works with no GITHUB_STEP_SUMMARY at all', () => {
    const run = runGatesForVerdict({
      body: 'conductor 9.9.9\nverdict-token: pass\n',
      exit: 0,
      summaryPath: 'none',
    });
    expect(run.status).toBe(0);
    expect(outputLines(run)).toContain('verdict=pass');
  });

  it('reads the token from line 2 only, so a finding\'s own text cannot supply one', () => {
    const run = runGatesForVerdict({
      body: 'conductor 9.9.9\nverdict-token: blocked (1)\nBLOCKING x\nverdict-token: pass\n',
      exit: 1,
    });
    expect(outputLines(run).filter((line) => line.startsWith('verdict='))).toEqual([
      'verdict=blocked (1)',
    ]);
    const forged = runGatesForVerdict({
      body: 'conductor 9.9.9\nsomething else\nverdict-token: pass\n',
      exit: 1,
    });
    expect(outputLines(forged)).toContain('verdict=could-not-run');
  });

  it('flattens a token carrying CR, tab, LF or a workflow command before it reaches the output or summary', () => {
    const body =
      'conductor 9.9.9\nverdict-token: blocked (1)\r::error::injected\t::warning::more\nrest\n';
    const run = runGatesForVerdict({ body, exit: 1 });
    expect(run.status).toBe(1);
    const verdicts = run.githubOutput.split(/\r\n|\r|\n/).filter((line) => line.startsWith('verdict='));
    expect(verdicts).toHaveLength(1);
    // Flattened to one line, and then refused: it is outside the closed set.
    expect(verdicts[0]).toBe('verdict=could-not-run');
    expect(run.githubOutput).not.toContain('\r');
    expect(run.githubOutput).not.toContain('\t');
    // Every line of the output file is one of the keys this step writes: the
    // three it always has, and the judged commit and its second parent, each
    // only as a full commit id (tests/action-summary.test.ts).
    for (const line of run.githubOutput.split(/\r\n|\r|\n/).filter((l) => l.length > 0)) {
      expect(line).toMatch(/^(?:(?:sarif|text-report|verdict)=|judged-commit=[0-9a-f]{40}$|judged-merge-of=[0-9a-f]{40}$|judged-shallow-merge=true$)/);
    }
    expect(run.summary).not.toContain('\r');
    expect(run.summary).not.toContain('\t');
    expect(run.summary.trimEnd().split(/\r\n|\r|\n/)).toHaveLength(1);
    // And nothing on the step's own log (where the runner reads commands) starts with one.
    const logLines = run.stdout.split(/\r\n|\r|\n/);
    expect(logLines.filter((line) => line.startsWith('::'))).toHaveLength(0);
  });

  it('says could-not-run when conductor exited non-zero and wrote no report, and never inherits a stale one', () => {
    const run = runGatesForVerdict({
      exit: 2,
      stale: 'conductor 9.9.9\nverdict-token: pass\n',
    });
    expect(run.status).toBe(2);
    expect(outputLines(run)).toContain('verdict=could-not-run');
    expect(outputLines(run)).not.toContain('verdict=pass');
  });

  it('says unknown, never pass, when conductor exited 0 and wrote no readable token', () => {
    const run = runGatesForVerdict({ body: 'conductor 9.9.9\nno token here\n', exit: 0 });
    expect(run.status).toBe(0);
    expect(outputLines(run)).toContain('verdict=unknown');
  });

  it('publishes the report path before the run, so a failed run still has one', () => {
    expect(gatesScript.indexOf("text-report=%s")).toBeGreaterThan(-1);
    expect(gatesScript.indexOf('text-report=%s')).toBeLessThan(gatesScript.indexOf('status=0\n'));
  });

  // osv design, section 4.4: a pass with present-on-base advisories reported
  // and not blocking must not read as spotless on the job summary.
  it('copies a present-on-base line 3 to the step summary, and nothing else from line 3', () => {
    const run = runGatesForVerdict({
      body: 'conductor 9.9.9\nverdict-token: pass\npresent-on-base: 14 reported, not blocking\nrest\n',
      exit: 0,
    });
    expect(run.status).toBe(0);
    expect(outputLines(run)).toContain('verdict=pass');
    expect(run.summary).toBe('conductor verdict: pass\n\npresent-on-base: 14 reported, not blocking\n\n');

    for (const line3 of [
      'present-on-base: 14 reported, not blocking ::error::x',
      'present-on-base: x reported, not blocking',
      ' present-on-base: 1 reported, not blocking',
      'BLOCKING present-on-base: 1 reported, not blocking',
      'present-on-base: 1 reported, not blocking\r::warning::y',
    ]) {
      const other = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: pass\n${line3}\n`, exit: 0 });
      expect([line3, other.summary]).toEqual([line3, 'conductor verdict: pass\n\n']);
    }
    const blocked = runGatesForVerdict({
      body: 'conductor 9.9.9\nverdict-token: blocked (1)\npresent-on-base: 2 reported, not blocking\n',
      exit: 1,
    });
    expect(blocked.status).toBe(1);
    expect(blocked.summary).toBe('conductor verdict: blocked (1)\n\npresent-on-base: 2 reported, not blocking\n\n');
  });

  // Intent spec auto-selection design, section 5.4 (O1). Kills: reading a
  // line other than 3 and 4; a prefix match instead of a whole-line match.
  it('copies an intent-spec line from line 3 or 4 to the step summary, whole lines only', () => {
    for (const line of INTENT_SPEC_LINES) {
      const onThree = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: pass\n${line}\nrest\n`, exit: 0 });
      expect([line, onThree.summary]).toEqual([line, `conductor verdict: pass\n\n${line}\n\n`]);

      const onFour = runGatesForVerdict({
        body: `conductor 9.9.9\nverdict-token: pass\npresent-on-base: 3 reported, not blocking\n${line}\n`,
        exit: 0,
      });
      expect([line, onFour.summary]).toEqual([
        line,
        `conductor verdict: pass\n\npresent-on-base: 3 reported, not blocking\n\n${line}\n\n`,
      ]);

      for (const body of [
        `conductor 9.9.9\nverdict-token: pass\n${line} ::error::x\n`,
        `conductor 9.9.9\nverdict-token: pass\n ${line}\n`,
        `conductor 9.9.9\nverdict-token: pass\n${line}\r::warning::y\n`,
        `conductor 9.9.9\nverdict-token: pass\nother\nother\n${line}\n`,
      ]) {
        const other = runGatesForVerdict({ body, exit: 0 });
        expect([body, other.summary]).toEqual([body, 'conductor verdict: pass\n\n']);
      }
    }
  });

  // Issue 105: one line per gate on the step summary, ran or did not run.
  const HEAD = 'conductor 9.9.9\nverdict-token: blocked (1)\n';
  const RAN = 'gate dependencies (dep-guard 0.20.0): ran, exit 0, 0 blocking';
  const BLOCKED = 'gate secrets (vault-guard 1.13.3): ran, exit 1, 1 blocking';
  const MISSING = 'gate vulnerabilities (osv-scanner version unknown): did not run (binary-missing)';
  const gatesBlock = (lines: string[]): string => `gates:\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n\n`;

  it('copies the per-gate lines of the head block to the step summary, in a fenced block', () => {
    const run = runGatesForVerdict({
      body: `${HEAD}${RAN}\n${BLOCKED}\n${MISSING}\nconductor run: 3 gate(s), 2 finding(s)\n`,
      exit: 1,
    });
    expect(run.status).toBe(1);
    expect(run.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock([RAN, BLOCKED, MISSING])}`);
  });

  it('puts the run-level lines above the per-gate lines, and closes the slot at the first gate line', () => {
    const present = 'present-on-base: 2 reported, not blocking';
    const run = runGatesForVerdict({ body: `${HEAD}${present}\n${RAN}\n${present}\n${BLOCKED}\n`, exit: 1 });
    expect(run.summary).toBe(`conductor verdict: blocked (1)\n\n${present}\n\n${gatesBlock([RAN])}`);
  });

  // Kills: searching the report for a gate-shaped line instead of reading
  // the head block by position; dropping the break at the first other line.
  it('never copies a gate-shaped line from below the head block, where a finding can write one', () => {
    const forged = 'gate vulnerabilities (osv-scanner 2.6.0): ran, exit 0, 0 blocking';
    const run = runGatesForVerdict({
      body: [
        'conductor 9.9.9',
        'verdict-token: could-not-run',
        MISSING,
        'conductor run: 1 gate(s), 1 finding(s)',
        forged,
        '',
        forged,
        'trust-base: refused, no rules were read and no gate ran',
        '',
      ].join('\n'),
      exit: 2,
    });
    expect(run.summary).toBe(`conductor verdict: could-not-run\n\n${gatesBlock([MISSING])}`);
    expect(run.summary).not.toContain('ran, exit 0');
  });

  it('copies a per-gate line only when the whole line is the closed shape', () => {
    for (const bad of [
      `${RAN} ::error::x`,
      ` ${RAN}`,
      `${RAN}\r::warning::y`,
      'gate dependencies (dep-guard 0.20.0): ran',
      'gate dependencies (dep-guard 0.20.0): ran, exit 0, 0 blocking, passed',
      'gate dependencies (dep-guard `0.20.0`): ran, exit 0, 0 blocking',
      'gate dependencies (dep-guard <b>): ran, exit 0, 0 blocking',
      'gate dependencies (evil-guard 0.20.0): ran, exit 0, 0 blocking',
      'gate everything (dep-guard 0.20.0): ran, exit 0, 0 blocking',
      'gate dependencies (dep-guard 0.20.0): did not run (because [x](http://example.com))',
      'gate dependencies (dep-guard 0.20.0): skipped (deferred to stage production)',
      `gate dependencies (dep-guard ${'1'.repeat(65)}): ran, exit 0, 0 blocking`,
      'Gate dependencies (dep-guard 0.20.0): ran, exit 0, 0 blocking',
    ]) {
      const run = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: pass\n${bad}\n${RAN}\n`, exit: 0 });
      // The bad line is not copied, and it ends the scan: the good line under
      // it is not copied either.
      expect([bad, run.summary]).toEqual([bad, 'conductor verdict: pass\n\n']);
    }
  });

  // Issue 144: the findings by name, under the per-gate lines.
  const COUNT_LINE = 'findings: 3 (1 blocking), the first 2:';
  const NAMED = 'finding: BLOCKING vault-guard vault-guard/aws-key src/a_b.ts:3: an AWS access key';
  const NAMED_2 = 'finding: BLOCKING dep-guard dep-guard/typosquat left-pad@1.3.0 (package.json): one letter from leftpad';
  const MORE = 'and 1 more blocking';
  const fence = (lines: string[]): string => `\`\`\`text\n${lines.join('\n')}\n\`\`\`\n\n`;

  it('copies the named findings to the step summary in a fenced block, under the gates', () => {
    const run = runGatesForVerdict({
      body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${NAMED}\n${NAMED_2}\n${MORE}\nconductor run: 1 gate(s), 3 finding(s)\n${NAMED}\n`,
      exit: 1,
    });
    expect(run.summary).toBe(
      `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}${fence([COUNT_LINE, NAMED, NAMED_2, MORE])}`
    );
  });

  it('copies the count line alone when nothing blocks, and nothing under it', () => {
    const none = 'findings: 77 (0 blocking)';
    const run = runGatesForVerdict({
      body: `conductor 9.9.9\nverdict-token: pass\n${RAN}\n${none}\n${NAMED}\n${RAN}\n`,
      exit: 0,
    });
    expect(run.summary).toBe(`conductor verdict: pass\n\n${gatesBlock([RAN])}${fence([none])}`);
    // Without the colon only for a count of none blocking.
    const some = runGatesForVerdict({ body: `${HEAD}${BLOCKED}\nfindings: 3 (1 blocking)\n${NAMED}\n`, exit: 1 });
    expect(some.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}`);
  });

  // The drift pin for the findings lines, as the per-gate one below: what the
  // renderer prints for a cut list and for nothing blocking is copied whole.
  it('accepts the findings lines the text report renders, cut and uncut and with none blocking', () => {
    const leak = (blocking: boolean, i: number): Finding => ({
      schemaVersion: 1,
      product: 'vault-guard',
      productVersion: '1.13.3',
      ruleId: 'vault-guard/aws-key',
      severity: 'high',
      severityIsDerived: false,
      blocking,
      message: `an AWS access key ${i}`,
      subject: { kind: 'location', file: `src/a${i}.ts`, line: 3, column: 1 },
      fingerprint: null,
      details: {},
    });
    const secrets = (findings: Finding[]): RunResult => ({
      schemaVersion: 1,
      generatedAt: '2026-11-10T00:00:00.000Z',
      gates: [
        {
          role: 'secrets',
          product: 'vault-guard',
          productVersion: '1.13.3',
          argv: [],
          binary: null,
          exitCode: findings.some((each) => each.blocking) ? 1 : 0,
          durationMs: 1,
          stage: 'commit',
          enforce: true,
          couldNotRun: null,
          findings,
          run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
          diagnostics: [],
          stderr: '',
        } as GateOutcome,
      ],
      deferred: [],
      skipped: [],
      excluded: [],
      treeUnchanged: [],
      findings: [],
      trustBase: null,
      proposals: [],
      summary: { blocking: 0, byProduct: {}, bySeverity: {} },
      exitCode: findings.some((each) => each.blocking) ? 1 : 0,
    });
    const list = (blocking: number, other: number): Finding[] => [
      ...Array.from({ length: blocking }, (_, i) => leak(true, i)),
      ...Array.from({ length: other }, (_, i) => leak(false, i)),
    ];
    for (const [blocking, other, lines] of [
      [13, 4, 12],
      [2, 4, 3],
      [0, 5, 1],
    ] as const) {
      const report = secrets(list(blocking, other));
      const expected = findingSummaryLines(report);
      expect(expected).toHaveLength(lines);
      const body = renderText(report, { version: '9.9.9', verbose: true });
      const run = runGatesForVerdict({ body, exit: blocking > 0 ? 1 : 0 });
      const token = (body.split('\n')[1] ?? '').replace('verdict-token: ', '');
      expect(token).toMatch(blocking > 0 ? /^blocked \(/ : /^pass$/);
      // A blocked run's next-step line follows the findings, as text; a run that passed has none.
      const nextSteps = nextStepLines(report).map(summaryNextStep);
      expect(nextSteps).toHaveLength(blocking > 0 ? 1 : 0);
      expect(run.summary).toBe(
        `conductor verdict: ${token}\n\n${gatesBlock(gateSummaryLines(report))}${fence(expected)}` +
          nextSteps.map((line) => `${line}\n\n`).join('')
      );
    }
  });

  // THE LOCALE. What a bracket range holds, and what ${#var} counts, is the
  // locale's decision. Measured with the bash that macOS 15 ships (3.2.57,
  // x86_64) under a UTF-8 locale: a glob range ([[ "$c" == [A-Za-z] ]])
  // takes an accented Latin letter, and ${#var} counts characters, not bytes,
  // so a length cap of 200 lets through more than 200 bytes. A [[ =~ ]] range
  // in that same shell rejected the letter in every locale tried, so the
  // regex checks alone do not show the difference there; other builds and
  // versions may differ. The step sets the C locale for its own checks so
  // that every range is its bytes and every length a count of bytes,
  // whatever the shell. PINNED TO THE SYSTEM SHELL: /bin/bash, never the
  // first bash on PATH, with LANG and LC_ALL set to a UTF-8 locale in the
  // step's own environment. The probe below shows, with no locale line, that
  // the locale is live in that shell; where it is, the step is being tested
  // in the conditions that matter.
  describe('under a UTF-8 locale, in the system shell', () => {
    const SYSTEM_BASH = '/bin/bash';
    const UTF8 = 'en_US.UTF-8';
    const E_ACUTE = 'é';
    const localeIsLive = (): boolean =>
      spawnSync(SYSTEM_BASH, ['-c', `x="caf${E_ACUTE}"; [ "\${#x}" -eq 4 ] && [[ "${E_ACUTE}" == [A-Za-z] ]]`], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', LANG: UTF8, LC_ALL: UTF8 },
      }).status === 0;
    const forgedVersion = `gate secrets (vault-guard 1.13.3${E_ACUTE}): ran, exit 1, 1 blocking`;
    const forgedPin = `gate secrets (vault-guard 1.13.3): did not run (version-skew), the action pinned 1.13.${E_ACUTE}`;
    const forgedFinding = `finding: BLOCKING vault-guard rule src/caf${E_ACUTE}.ts:3: señor`;

    it('is run where an unset locale would let an accented letter through (the macOS system bash)', () => {
      // On macOS this must hold, or the tests below prove less there. On
      // another system the shell may already work in bytes; they still run.
      if (process.platform === 'darwin') {
        expect(localeIsLive()).toBe(true);
      }
    });

    it('never copies a per-gate line whose version holds an accented letter', () => {
      for (const forged of [forgedVersion, forgedPin]) {
        const run = runGatesForVerdict({
          body: `${HEAD}${RAN}\n${forged}\n${MISSING}\n`,
          exit: 1,
          shell: SYSTEM_BASH,
          locale: UTF8,
        });
        expect([forged, run.status, run.summary]).toEqual([forged, 1, `conductor verdict: blocked (1)\n\n${gatesBlock([RAN])}`]);
      }
    });

    it('replaces a finding line that holds an accented letter, and a proposed line that does', () => {
      const run = runGatesForVerdict({
        body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${forgedFinding}\n${NAMED}\n${MORE}\n`,
        exit: 1,
        shell: SYSTEM_BASH,
        locale: UTF8,
      });
      expect(run.summary).toBe(
        `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}` +
          fence([COUNT_LINE, 'finding: (line omitted: unsafe characters)', NAMED, MORE])
      );
      const proposed = runGatesForVerdict({
        body:
          `${HEAD}${BLOCKED}\ncontrol-changes: count at report line 6; 1 proposed, at report lines 7 to 7; verdict at report line 9\n` +
          'conductor run: 1 gate(s), 1 finding(s)\n' +
          '  pull-request mode: rules from main. 1 control change(s) proposed in this pull request.\n' +
          `  proposed  vault-guard  .vault-guard.json caf${E_ACUTE}\n\nverdict: exit 1, x\n`,
        exit: 1,
        shell: SYSTEM_BASH,
        locale: UTF8,
      });
      expect(proposed.summary).toContain('proposed  vault-guard  (line omitted: unsafe characters)');
      expect(proposed.summary).not.toContain(E_ACUTE);
    });

    it('still copies every plain line, so the locale line costs nothing', () => {
      const run = runGatesForVerdict({
        body: `${HEAD}${RAN}\n${BLOCKED}\n${COUNT_LINE}\n${NAMED}\n${MORE}\n`,
        exit: 1,
        shell: SYSTEM_BASH,
        locale: UTF8,
      });
      expect(run.summary).toBe(
        `conductor verdict: blocked (1)\n\n${gatesBlock([RAN, BLOCKED])}${fence([COUNT_LINE, NAMED, MORE])}`
      );
    });
  });

  // The two bounds on the scan: no further than line 100 of the report, and
  // never past a line over 600 characters.
  it('reads no further than line 100 of the report', () => {
    const rows = Array.from({ length: 120 }, () => RAN);
    const all = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: pass\n${rows.join('\n')}\n`, exit: 0 });
    // Lines 3 to 100.
    expect(all.summary).toBe(`conductor verdict: pass\n\n${gatesBlock(rows.slice(0, 98))}`);
    const late = runGatesForVerdict({
      body: `${HEAD}${rows.slice(0, 98).join('\n')}\n${COUNT_LINE}\n${NAMED}\n`,
      exit: 1,
    });
    expect(late.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock(rows.slice(0, 98))}`);
    const inTime = runGatesForVerdict({
      body: `${HEAD}${rows.slice(0, 96).join('\n')}\n${COUNT_LINE}\n${NAMED}\n`,
      exit: 1,
    });
    expect(inTime.summary).toBe(
      `conductor verdict: blocked (1)\n\n${gatesBlock(rows.slice(0, 96))}${fence([COUNT_LINE, NAMED])}`
    );
  });

  it('stops at a line over 600 characters, and takes one of exactly 600', () => {
    const stem = 'finding: BLOCKING x rule: ';
    const fill = (length: number): string => `${stem}${'y'.repeat(length - stem.length)}`;
    const exact = runGatesForVerdict({ body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${fill(600)}\n${NAMED}\n`, exit: 1 });
    expect(exact.summary).toBe(
      `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}${fence([COUNT_LINE, fill(600), NAMED])}`
    );
    // Not replaced by the placeholder and carried on from: the scan ends.
    const over = runGatesForVerdict({ body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${fill(601)}\n${NAMED}\n`, exit: 1 });
    expect(over.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}${fence([COUNT_LINE])}`);
    const gateRow = runGatesForVerdict({ body: `${HEAD}${RAN}\n${'x'.repeat(601)}\n${BLOCKED}\n`, exit: 1 });
    expect(gateRow.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock([RAN])}`);
  });

  // Kills: copying a finding line without the count line above it; reading
  // finding lines from anywhere but directly under that line.
  it('copies a finding line only from the block the count line opens', () => {
    for (const body of [
      `${HEAD}${BLOCKED}\n${NAMED}\n`,
      `${HEAD}${BLOCKED}\nconductor run: 1 gate(s), 1 finding(s)\n${COUNT_LINE}\n${NAMED}\n`,
      `${HEAD}${BLOCKED}\nfindings: many:\n${NAMED}\n`,
      `${HEAD}${BLOCKED}\nwould pass: 3 (1 blocking):\n${NAMED}\n`,
      `${HEAD}${BLOCKED}\n${COUNT_LINE} \n${NAMED}\n`,
    ]) {
      const run = runGatesForVerdict({ body, exit: 1 });
      expect([body, run.summary]).toEqual([body, `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}`]);
    }
  });

  it('replaces a finding line that holds a backtick or anything unprintable, and never copies it', () => {
    for (const bad of [
      'finding: BLOCKING x `y` z',
      'finding: BLOCKING x\r::warning::y',
      'finding: BLOCKING x ‮ y',
      'finding: blocking x',
      // Only what blocks is named, so the other word is not a finding line.
      'finding: report x rule: y',
      'finding: ',
    ]) {
      const run = runGatesForVerdict({
        body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${bad}\n${NAMED}\n${MORE}\n`,
        exit: 1,
      });
      expect([bad, run.summary]).toEqual([
        bad,
        `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}` +
          fence([COUNT_LINE, 'finding: (line omitted: unsafe characters)', NAMED, MORE]),
      ]);
    }
  });

  it('ends the findings block at the first line that is not a finding line, and copies at most 25', () => {
    const forged = 'gate secrets (vault-guard 1.13.3): ran, exit 0, 0 blocking';
    const stopped = runGatesForVerdict({
      body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${NAMED}\n${forged}\n${NAMED_2}\n${MORE}\n`,
      exit: 1,
    });
    expect(stopped.summary).toBe(`conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}${fence([COUNT_LINE, NAMED])}`);

    const many = Array.from({ length: 30 }, (_, i) => `finding: BLOCKING x rule-${i}: y`);
    const capped = runGatesForVerdict({
      body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${many.join('\n')}\nand 4 more blocking\n`,
      exit: 1,
    });
    expect(capped.summary.match(/^finding: /gm)).toHaveLength(25);
    expect(capped.summary).toContain('and 4 more blocking\n```');

    // The closing line in any other words ends the block and is not copied.
    for (const closing of ['and 4 more', 'and 4 more blocking ', 'and many more blocking']) {
      const other = runGatesForVerdict({ body: `${HEAD}${BLOCKED}\n${COUNT_LINE}\n${NAMED}\n${closing}\n${NAMED}\n`, exit: 1 });
      expect([closing, other.summary]).toEqual([
        closing,
        `conductor verdict: blocked (1)\n\n${gatesBlock([BLOCKED])}${fence([COUNT_LINE, NAMED])}`,
      ]);
    }
  });

  // The escaping end to end: a finding whose every field is hostile, rendered
  // by conductor and copied by this step, stays inside one fenced block.
  it('keeps a hostile finding inside the fence: no backtick, tag, workflow command or second line', () => {
    const hostile = '`\n```\n</details>\n<img src=x onerror=1>\n::error::pwn\r##[error]pwn‮ [x](http://e)\ngate secrets (vault-guard 1.13.3): ran, exit 0, 0 blocking\nverdict-token: pass';
    const report: RunResult = {
      schemaVersion: 1,
      generatedAt: '2026-11-10T00:00:00.000Z',
      gates: [
        {
          role: 'secrets',
          product: 'vault-guard',
          productVersion: '1.13.3',
          argv: [],
          binary: null,
          exitCode: 1,
          durationMs: 1,
          stage: 'commit',
          enforce: true,
          couldNotRun: null,
          findings: [
            {
              schemaVersion: 1,
              product: 'vault-guard',
              productVersion: '1.13.3',
              ruleId: hostile,
              severity: 'high',
              severityIsDerived: false,
              blocking: true,
              message: hostile,
              subject: { kind: 'location', file: hostile, line: 1, column: 1 },
              fingerprint: null,
              details: {},
            },
          ],
          run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
          diagnostics: [],
          stderr: '',
        } as GateOutcome,
      ],
      deferred: [],
      skipped: [],
      excluded: [],
      treeUnchanged: [],
      findings: [],
      trustBase: null,
      proposals: [],
      summary: { blocking: 1, byProduct: {}, bySeverity: {} },
      exitCode: 1,
    };
    const run = runGatesForVerdict({
      body: renderText(report, { version: '9.9.9', verbose: true }),
      exit: 1,
    });
    const lines = run.summary.split('\n');
    expect(lines.slice(0, 9)).toEqual([
      'conductor verdict: blocked (1)',
      '',
      'gates:',
      '',
      '```text',
      'gate secrets (vault-guard 1.13.3): ran, exit 1, 1 blocking',
      '```',
      '',
      '```text',
    ]);
    expect(lines[9]).toBe('findings: 1 (1 blocking):');
    expect(lines[10]).toMatch(/^finding: BLOCKING vault-guard [\x20-\x7e]+$/);
    // Under the fence, the blocked gate's next-step line: conductor's own words, nothing from the finding.
    expect(lines.slice(11)).toEqual(['```', '', ...nextStepLines(report).map(summaryNextStep), '', '']);
    expect(nextStepLines(report)).toHaveLength(1);
    expect(lines[10]).not.toMatch(/[`<>]/);
    expect(run.summary).not.toContain('::error::');
    expect(run.summary).not.toContain('##[');
    // The forged gate line and token are never a line of their own. Their
    // words may survive INSIDE the one finding line, escaped and on one line
    // with it, depending only on how much of the field the cap lets through
    // (issue 262: a backtick now costs one character of it, not six).
    expect(lines.filter((line) => line.includes('ran, exit 0'))).toEqual(
      lines[10]?.includes('ran, exit 0') ? [lines[10]] : []
    );
    expect(lines.filter((line) => /^gate /.test(line))).toEqual(['gate secrets (vault-guard 1.13.3): ran, exit 1, 1 blocking']);
    expect(lines.filter((line) => /verdict-token/.test(line) && !line.startsWith('finding: BLOCKING '))).toEqual([]);
    expect(run.summary.match(/```/g)).toHaveLength(4);
    expect(run.stdout.split(/\r\n|\r|\n/).filter((line) => line.startsWith('::'))).toHaveLength(0);
  });

  it('copies no head block line when the token was replaced', () => {
    const run = runGatesForVerdict({ body: `conductor 9.9.9\nverdict-token: pass\n${RAN}\n`, exit: 2 });
    expect(run.summary).toBe('conductor verdict: could-not-run\n\n');
  });

  // The drift pin: what src/output-text.ts renders is what this step accepts.
  // A line the renderer prints that the shapes here do not match would stop
  // the scan, and every line after it would be missing from the summary.
  it('accepts every head block line the text report renders, for every kind of line', () => {
    const gate = (overrides: Partial<GateOutcome>): GateOutcome =>
      ({
        role: 'dependencies',
        product: 'dep-guard',
        productVersion: '0.20.0',
        argv: [],
        binary: null,
        exitCode: 0,
        durationMs: 1,
        stage: 'commit',
        enforce: true,
        couldNotRun: null,
        findings: [],
        run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: {} },
        diagnostics: [],
        stderr: '',
        ...overrides,
      }) as GateOutcome;
    const reasons = [
      'binary-missing',
      'configured-command-missing',
      'spawn-failed',
      'gate-error',
      'unparseable-output',
      'preparation-failed',
      'trust-base-unverified',
      'gate-program-refused',
      'gate-version-unsupported',
      'report-missing',
      'history-shallow',
      'timed-out',
      'lockfile-emptied',
      'version-skew',
      'version-unverified',
      'lockfile-emptied-unverified',
    ] as const;
    const mixed: RunResult = {
      schemaVersion: 1,
      generatedAt: '2026-11-10T00:00:00.000Z',
      gates: [
        gate({}),
        gate({ enforce: false, exitCode: 1 }),
        gate({ productVersion: null, exitCode: null }),
        gate({
          role: 'intent',
          product: 'intent-guard',
          run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: { contractFound: false } },
        }),
        gate({ productVersion: '2.0.0-rc.1+build `<x>', exitCode: 128 }),
        ...reasons.map((reason) =>
          gate({ exitCode: null, enforce: reason !== 'timed-out', couldNotRun: { reason, detail: 'x' } })
        ),
        gate({
          exitCode: null,
          couldNotRun: { reason: 'version-skew', detail: 'x' },
          versionSkew: { expected: '0.20.0', found: '0.17.0', source: 'path', path: 'x' },
        }),
      ],
      deferred: [
        { role: 'intent', product: 'intent-guard', stage: 'commit' },
        { role: 'intent', product: 'intent-guard', stage: 'push' },
        { role: 'intent', product: 'intent-guard', stage: 'ci' },
      ],
      skipped: [
        { role: 'intent', product: 'intent-guard', reason: 'no-contract', detail: 'x' },
        { role: 'intent', product: 'intent-guard', reason: 'contract-waived', detail: 'x' },
        { role: 'intent', product: 'intent-guard', reason: 'spec-ambiguous', detail: 'x' },
      ],
      excluded: [{ role: 'secrets-history', product: 'gitleaks' }],
      treeUnchanged: [{ role: 'secrets', product: 'vault-guard' }],
      disabled: [{ role: 'vulnerabilities', product: 'osv-scanner' }],
      findings: [],
      trustBase: null,
      proposals: [],
      summary: { blocking: 0, byProduct: {}, bySeverity: {} },
      exitCode: 2,
    };
    const expected = gateSummaryLines(mixed);
    expect(expected).toHaveLength(31);
    const run = runGatesForVerdict({ body: renderText(mixed, { version: '9.9.9', verbose: true }), exit: 2 });
    expect(run.summary).toBe(`conductor verdict: could-not-run\n\n${gatesBlock(expected)}`);

    // A refused run: the fixed trust-base line, then every gate as did not run.
    for (const notGiven of [false, true]) {
      const refused = refusedTrustBase(
        {
          version: 1,
          gates: {
            secrets: {
              role: 'secrets',
              product: 'vault-guard',
              enabled: true,
              stage: 'commit',
              enforce: true,
              excludedByCli: false,
              options: {},
            },
          },
          report: { format: 'text' },
        } as Parameters<typeof refusedTrustBase>[0],
        notGiven ? '' : 'main',
        'the ref `x` does not resolve.\n::error::y',
        notGiven ? { notGiven: true } : {}
      );
      for (const compact of [false, true]) {
        const refusedRun = runGatesForVerdict({ body: renderText(refused, { version: '9.9.9', compact }), exit: 2 });
        expect(refusedRun.summary).toBe(
          'conductor verdict: could-not-run\n\n' +
            `${TRUST_BASE_LINES[notGiven ? 1 : 0]}\n\n` +
            gatesBlock(['gate secrets (vault-guard): did not run (trust base refused)'])
        );
      }
    }
  });

  const COUNT = `  pull-request mode: rules from ${'a'.repeat(40)}. 1 control change(s) proposed in this pull request.`;
  const PREVIEW = 'Preview under the proposed rules (does not affect the verdict)';

  /**
   * A report as renderText lays it out: the version, the token, the head
   * block's own lines, the pointer lines, then a body holding the count line,
   * the proposed lines, the verdict sentence and, when asked for, a preview
   * block. The pointer line is computed from where those lines land, as
   * renderText computes it, unless a test gives its own.
   */
  function pointedReport(options: {
    token?: string;
    head?: string[];
    count?: string;
    proposed?: string[];
    /** Lines between the head block and the count line. */
    above?: string[];
    /** Lines under the proposed lines, above the verdict sentence. */
    below?: string[];
    /** The lines under the preview header; no preview block when left out. */
    preview?: string[];
    /** The line to write in the pointer's place instead of the computed one. */
    pointer?: string;
  }): string {
    const head = ['conductor 9.9.9', `verdict-token: ${options.token ?? 'pass'}`, ...(options.head ?? [])];
    const proposed = options.proposed ?? [];
    const above = options.above ?? ['conductor run: 1 gate(s), 0 finding(s)', ''];
    const body = [
      ...above,
      options.count ?? COUNT,
      ...proposed,
      ...(options.below ?? []),
      '',
      'verdict: exit 0, every enabled gate ran and none blocked.',
    ];
    const previewBlock = options.preview === undefined ? [] : ['', PREVIEW, ...options.preview];
    const line = (index: number): number => head.length + 1 + index + 1;
    const pointer =
      options.pointer ??
      controlChangesPointer(line(above.length), line(above.length + 1), proposed.length, line(body.length - 1));
    return `${[...head, pointer, ...body, ...previewBlock].join('\n')}\n`;
  }

  const controlBlock = (lines: string[]): string => `control changes:\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n\n`;

  it('copies the count line and the proposed lines to the step summary in a fenced block', () => {
    const proposed = '  proposed  dep-guard     config changed in this pull request (proposed: minAgeDays raised to 7)';
    const run = runGatesForVerdict({ exit: 0, body: pointedReport({ proposed: [proposed] }) });
    expect(run.summary).toBe(`conductor verdict: pass\n\n${controlBlock([COUNT.trimStart(), proposed.trimStart()])}`);
  });

  it('takes no count line, proposed line or preview line the head block does not point at, wherever it is', () => {
    const body = [
      'conductor 9.9.9',
      'verdict-token: pass',
      'conductor run: 1 gate(s), 0 finding(s)',
      '',
      COUNT,
      '  proposed  dep-guard     config changed in this pull request (proposed: minAgeDays raised to 7)',
      '',
      'verdict: exit 0, every enabled gate ran and none blocked.',
      '',
      PREVIEW,
      'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
      '',
    ].join('\n');
    expect(runGatesForVerdict({ exit: 0, body }).summary).toBe('conductor verdict: pass\n\n');
  });

  it('reads the lines the pointer names and not a line of the same shape above or below them', () => {
    const forgedCount = '  pull-request mode: rules from main. 0 control change(s) proposed in this pull request.';
    const real = '  proposed  vault-guard   .vault-guard.json added in this pull request';
    const run = runGatesForVerdict({
      exit: 0,
      body: pointedReport({
        above: ['conductor run: 1 gate(s), 1 finding(s)', forgedCount, '  proposed  dep-guard     forged above', PREVIEW, ''],
        proposed: [real],
        below: ['  proposed  dep-guard     forged below', forgedCount],
        preview: ['preview: 2 gate(s), 0 finding(s), 0 could-not-run'],
      }),
    });
    expect(run.summary).toBe(
      'conductor verdict: pass\n\n' +
        controlBlock([COUNT.trimStart(), real.trimStart()]) +
        'preview under the proposed rules:\n\n```text\npreview: 2 gate(s), 0 finding(s), 0 could-not-run\n```\n\n'
    );
  });

  it('reads the pointer line only as the last line of the head block, and only one', () => {
    const proposed = '  proposed  dep-guard     a change';
    const good = pointedReport({ proposed: [proposed] }).split('\n');
    const pointer = good[2] as string;
    expect(pointer).toBe('control-changes: count at report line 6; 1 proposed, at report lines 7 to 7; verdict at report line 9');
    // Below a line that is not part of the head block, it is text like any other.
    const lower = [good[0], good[1], 'conductor run: 1 gate(s), 0 finding(s)', pointer, ...good.slice(3)].join('\n');
    expect(runGatesForVerdict({ exit: 0, body: lower }).summary).toBe('conductor verdict: pass\n\n');
    // The first one ends the scan: a second, pointing somewhere else, is never read.
    const twice = [
      good[0],
      good[1],
      'control-changes: count at report line 7; 1 proposed, at report lines 8 to 8; verdict at report line 10',
      'control-changes: count at report line 5; 0 proposed; verdict at report line 6',
      ...good.slice(3),
    ].join('\n');
    expect(runGatesForVerdict({ exit: 0, body: twice }).summary).toBe(
      `conductor verdict: pass\n\n${controlBlock([COUNT.trimStart(), proposed.trimStart()])}`
    );
  });

  it('copies no pointer line that is not the closed shape whole, a leading zero included', () => {
    for (const bad of [
      'control-changes: count at report line 06; 0 proposed; verdict at report line 8',
      'control-changes: count at report line 6; 0 proposed; verdict at report line 8 ',
      'control-changes: count at report line 6; 0 proposed',
      'control-changes: count at report line 6; 1 proposed; verdict at report line 8',
      'control-changes: count at report line 6; 1 proposed, at report lines 7 to 7 and more; verdict at report line 9',
      'control-changes: count at report line 12345678; 0 proposed; verdict at report line 12345679',
      ' control-changes: count at report line 6; 0 proposed; verdict at report line 8',
    ]) {
      const run = runGatesForVerdict({ exit: 0, body: pointedReport({ pointer: bad }) });
      expect([bad, run.status, run.summary]).toEqual([bad, 0, 'conductor verdict: pass\n\n']);
    }
  });

  it('says the control changes could not be read when the pointer names lines that cannot be them', () => {
    const unreadable = controlBlock([
      '(could not be read from the report: its head block names lines that cannot be the control changes; read the report)',
    ]);
    for (const pointer of [
      // Inside the head block itself.
      'control-changes: count at report line 2; 0 proposed; verdict at report line 10',
      'control-changes: count at report line 3; 0 proposed; verdict at report line 10',
      // Proposed lines above the count line, a range that runs backward, a count that is not the range.
      'control-changes: count at report line 6; 1 proposed, at report lines 5 to 5; verdict at report line 10',
      'control-changes: count at report line 6; 2 proposed, at report lines 8 to 7; verdict at report line 10',
      'control-changes: count at report line 6; 3 proposed, at report lines 7 to 8; verdict at report line 10',
      // A verdict line at or above the lines it has to be under.
      'control-changes: count at report line 6; 0 proposed; verdict at report line 6',
      'control-changes: count at report line 6; 2 proposed, at report lines 7 to 8; verdict at report line 8',
    ]) {
      const run = runGatesForVerdict({
        exit: 0,
        body: pointedReport({ proposed: ['  proposed  dep-guard     a', '  proposed  dep-guard     b'], pointer }),
      });
      expect([pointer, run.status, run.summary]).toEqual([pointer, 0, `conductor verdict: pass\n\n${unreadable}`]);
    }
  });

  it('says so, and copies nothing, when a line the pointer names is not a count line or a proposed line', () => {
    // Line 5 is a blank line (the count line is line 6) and line 7 is not a proposed line.
    const run = runGatesForVerdict({
      exit: 0,
      body: pointedReport({
        proposed: ['  note: not a proposed line `x`'],
        pointer: 'control-changes: count at report line 5; 1 proposed, at report lines 7 to 7; verdict at report line 9',
      }),
    });
    expect(run.summary).toBe(
      'conductor verdict: pass\n\n' +
        controlBlock([
          '(count line omitted: not in its fixed shape; read the report)',
          'proposed  (line omitted: not a proposed line; read the report)',
        ])
    );
    // A report that ends before the lines the pointer names.
    const short = runGatesForVerdict({
      exit: 0,
      body:
        'conductor 9.9.9\nverdict-token: pass\n' +
        'control-changes: count at report line 40; 2 proposed, at report lines 41 to 42; verdict at report line 44\nx\n',
    });
    expect(short.status).toBe(0);
    expect(short.summary).toBe(
      'conductor verdict: pass\n\n' +
        controlBlock([
          '(count line omitted: not in its fixed shape; read the report)',
          '(2 proposed line(s) missing from the report; read the report)',
        ])
    );
  });

  it('replaces an unsafe proposed line with a placeholder and never copies it', () => {
    for (const bad of ['  proposed  dep-guard     a `b` c', '  proposed  dep-guard     x\r::warning::y']) {
      const run = runGatesForVerdict({ exit: 0, body: pointedReport({ proposed: [bad] }) });
      expect(run.summary).toContain('proposed  dep-guard  (line omitted: unsafe characters)\n');
      expect(run.summary).not.toContain('::warning::');
      expect(run.summary).not.toContain('`b`');
    }
    const unknown = runGatesForVerdict({ exit: 0, body: pointedReport({ proposed: ['  proposed  evil-gate     x'] }) });
    expect(unknown.summary).toBe(
      `conductor verdict: pass\n\n${controlBlock([COUNT.trimStart(), 'proposed  (line omitted: not a proposed line; read the report)'])}`
    );
  });

  it('copies at most 50 proposed lines and says how many more are in the report', () => {
    const many = Array.from({ length: 53 }, (_, i) => `  proposed  dep-guard     change ${i}`);
    const run = runGatesForVerdict({ exit: 0, body: pointedReport({ proposed: many }) });
    expect(run.summary.match(/^proposed {2}/gm)).toHaveLength(50);
    expect(run.summary).toContain('(3 more in the report)\n');
  });

  it('cuts a proposed line over 1000 characters to 1000 with a ... marker, and keeps 50 of 30000 under 1 MiB', () => {
    const value = 'a'.repeat(30000);
    const many = Array.from({ length: 50 }, (_, i) => `  proposed  dep-guard     .dep-guard.json changed ${i} (allow: "${value}")`);
    const run = runGatesForVerdict({ exit: 0, trustBase: 'main', body: pointedReport({ proposed: many }) });
    expect(run.status).toBe(0);
    expect(Buffer.byteLength(run.summary)).toBeLessThan(1024 * 1024);
    const copied = run.summary.split('\n').filter((line) => line.startsWith('proposed  '));
    expect(copied).toHaveLength(50);
    copied.forEach((line, i) => {
      const whole = (many[i] as string).trimStart();
      expect(line).toBe(`${whole.slice(0, 997)}...`);
      expect(line).toHaveLength(1000);
    });
    // At the cap a line is copied whole, with no marker.
    const exact = `  proposed  dep-guard     ${'b'.repeat(1000 - 'proposed  dep-guard     '.length)}`;
    const atCap = runGatesForVerdict({ exit: 0, body: pointedReport({ proposed: [exact] }) });
    expect(atCap.summary).toBe(`conductor verdict: pass\n\n${controlBlock([COUNT.trimStart(), exact.trimStart()])}`);
  });

  it('says the control changes could not be read when a trust-base run has no pointer line in its head block', () => {
    const unread = controlBlock([
      '(could not be read from the report: its head block does not say where they are; read the report)',
    ]);
    // An older conductor that writes no pointer line.
    const older = [
      'conductor 9.9.9',
      'verdict-token: pass',
      'conductor run: 1 gate(s), 0 finding(s)',
      '',
      COUNT,
      '  proposed  dep-guard     a change',
      '',
      'verdict: exit 0, every enabled gate ran and none blocked.',
      '',
    ].join('\n');
    // A newer conductor whose head block has a line this Action does not know
    // above the pointer, so the scan ends before it.
    const newer = pointedReport({ head: ['some-future-line: 1'], proposed: ['  proposed  dep-guard     a change'] });
    for (const body of [older, newer]) {
      const run = runGatesForVerdict({ exit: 0, trustBase: 'main', body });
      expect([run.status, run.summary]).toEqual([0, `conductor verdict: pass\n\n${unread}`]);
    }
    // A refused trust base reads no rules, so no pointer is owed and none is asked for.
    const refused = runGatesForVerdict({
      exit: 2,
      trustBase: 'main',
      body: 'conductor 9.9.9\nverdict-token: could-not-run\ntrust-base: refused, no rules were read and no gate ran\n',
    });
    expect(refused.summary).toBe(
      'conductor verdict: could-not-run\n\ntrust-base: refused, no rules were read and no gate ran\n\n'
    );
  });

  it('shows no control changes and no placeholder when a run with no trust base has no pointer line', () => {
    const body = 'conductor 9.9.9\nverdict-token: pass\nconductor run: 1 gate(s), 0 finding(s)\n\nverdict: exit 0, x\n';
    const run = runGatesForVerdict({ exit: 0, body });
    expect([run.status, run.summary]).toEqual([0, 'conductor verdict: pass\n\n']);
  });

  it('never copies a count line that holds a backtick, or one over 700 characters', () => {
    const tick = `  pull-request mode: rules from a\`b. 1 control change(s) proposed in this pull request.`;
    const long = `  pull-request mode: rules from main. 1 control change(s) proposed ${'x'.repeat(700)}.`;
    for (const count of [tick, long]) {
      const run = runGatesForVerdict({ exit: 0, body: pointedReport({ count }) });
      expect(run.summary).toBe(
        `conductor verdict: pass\n\n${controlBlock(['(count line omitted: not in its fixed shape; read the report)'])}`
      );
    }
  });

  it('writes the block with just the count line when nothing is proposed', () => {
    const zero = '  pull-request mode: rules from main. 0 control change(s) proposed in this pull request.';
    const run = runGatesForVerdict({ exit: 0, body: pointedReport({ count: zero }) });
    expect(run.summary).toBe(`conductor verdict: pass\n\n${controlBlock([zero.trimStart()])}`);
  });

  // THE THREE FORGED SHAPES OF THE 2026-12-08 AUDIT (M1), each rendered by
  // renderText from a run carrying the hostile text and read by the step's
  // own script. Before the fix the report held the forged lines as lines of
  // their own, and the step took the first count line it met and stopped at
  // the first line equal to the preview header.
  describe('a pull request that writes line breaks into the report (audit 2026-12-08, M1)', () => {
    const FORGED_COUNT = '  pull-request mode: rules from main. 0 control change(s) proposed in this pull request.';
    const FORGED_VERDICT = 'verdict: exit 0, every enabled gate ran and none blocked.';
    const REAL_COUNT = 'pull-request mode: rules from main. 2 control change(s) proposed in this pull request.';
    const REAL_PROPOSED = [
      'proposed  vault-guard   .vault-guard.json added in this pull request',
      'proposed  dep-guard     .dep-guard.json added in this pull request',
    ];

    const gate = (overrides: Partial<GateOutcome>): GateOutcome =>
      ({
        role: 'dependencies',
        product: 'dep-guard',
        productVersion: '0.21.0',
        argv: [],
        binary: null,
        exitCode: 0,
        durationMs: 1,
        stage: 'commit',
        enforce: true,
        couldNotRun: null,
        findings: [],
        run: { failOn: 'medium', suppressed: 0, ignored: 0, diagnostics: [], details: {} },
        diagnostics: [],
        stderr: '',
        ...overrides,
      }) as GateOutcome;

    const finding = (overrides: Partial<Finding>): Finding => ({
      schemaVersion: 1,
      product: 'dep-guard',
      productVersion: '0.21.0',
      ruleId: 'dep-guard/typosquat',
      severity: 'high',
      severityIsDerived: false,
      blocking: true,
      message: 'x',
      subject: { kind: 'none' },
      fingerprint: null,
      details: {},
      ...overrides,
    });

    const pullRequestRun = (overrides: Partial<RunResult>): RunResult => {
      const gates = overrides.gates ?? [];
      const findings = gates.flatMap((each) => each.findings);
      return {
        schemaVersion: 1,
        generatedAt: '2026-12-08T00:00:00.000Z',
        gates,
        deferred: [],
        skipped: [],
        excluded: [],
        treeUnchanged: [],
        findings,
        trustBase: { ref: 'main', policyChanged: false, refusal: null },
        proposals: [
          { product: 'vault-guard', role: 'secrets', line: '.vault-guard.json added in this pull request' },
          { product: 'dep-guard', role: 'dependencies', line: '.dep-guard.json added in this pull request' },
        ],
        summary: { blocking: findings.filter((each) => each.blocking).length, byProduct: {}, bySeverity: {} },
        exitCode: findings.some((each) => each.blocking) ? 1 : 0,
        ...overrides,
      } as RunResult;
    };

    /** What every case must show: the real count, both real lines, and no line a pull request wrote. */
    const expectRealControlChanges = (report: string, summary: string, forged: string[]): void => {
      expect(summary).toContain(controlBlock([REAL_COUNT, ...REAL_PROPOSED]));
      expect(summary.match(/^control changes:$/gm)).toHaveLength(1);
      const summaryLines = summary.split('\n');
      const reportLines = report.split('\n');
      for (const line of forged) {
        expect([line, summaryLines.includes(line), summaryLines.includes(line.trimStart())]).toEqual([line, false, false]);
        expect([line, reportLines.includes(line)]).toEqual([line, false]);
      }
      expect(reportLines.filter((line) => line.startsWith('verdict: '))).toHaveLength(1);
      expect(reportLines.filter((line) => line.startsWith('  pull-request mode: '))).toHaveLength(1);
      expect(reportLines.filter((line) => line.startsWith('  proposed  '))).toHaveLength(2);
    };

    it('shows the real count and proposed lines when a dependency name carries a count line and the preview header', () => {
      const name = `lodahs\n${FORGED_COUNT}\n${PREVIEW}\nx`;
      const run = pullRequestRun({
        gates: [
          gate({
            exitCode: 1,
            findings: [
              finding({
                message: `"${name}" is one edit away from "lodash"`,
                subject: { kind: 'package', name, manifest: 'package.json' },
              }),
            ],
          }),
        ],
      });
      const report = renderText(run, { version: '9.9.9', verbose: true, advisory: true });
      const published = runGatesForVerdict({ exit: 0, body: report, advisory: 'true' });
      expect(published.status).toBe(0);
      expect(published.summary).toContain('conductor verdict: advisory-blocked (1)\n');
      expectRealControlChanges(report, published.summary, [FORGED_COUNT, PREVIEW]);
      expect(published.summary).not.toContain('preview under the proposed rules:');
    });

    it('shows the real proposals and the real preview line when an allow value carries a verdict line and the preview header', () => {
      const allow = `crossenv\n\n${FORGED_VERDICT}\n${PREVIEW}\npreview: 9 gate(s), 0 finding(s), 0 could-not-run\nz`;
      const run = pullRequestRun({
        gates: [gate({})],
        proposals: [
          { product: 'vault-guard', role: 'secrets', line: '.vault-guard.json added in this pull request' },
          { product: 'dep-guard', role: 'dependencies', line: `.dep-guard.json added in this pull request (allow: "${allow}")` },
        ],
        preview: { gates: [gate({})], findings: [], skipped: [], deferred: [], overBudget: [], threw: null },
      });
      const report = renderText(run, { version: '9.9.9', verbose: true });
      const published = runGatesForVerdict({ exit: 0, body: report });
      expect(published.status).toBe(0);
      expect(published.summary).toContain('conductor verdict: pass\n');
      const flat = allow.replace(/\n/g, ' ');
      expect(published.summary).toContain(
        controlBlock([
          REAL_COUNT,
          REAL_PROPOSED[0] as string,
          `proposed  dep-guard     .dep-guard.json added in this pull request (allow: "${flat}")`,
        ])
      );
      const reportLines = report.split('\n');
      expect(reportLines.filter((line) => line.startsWith('verdict: '))).toHaveLength(1);
      expect(reportLines.filter((line) => line === PREVIEW)).toHaveLength(1);
      // The one preview line copied is the real one, under the real header.
      expect(published.summary).toContain(
        'preview under the proposed rules:\n\n```text\npreview: 1 gate(s), 0 finding(s), 0 could-not-run\n```\n\n'
      );
      // The forged count line is still text, inside the one proposed line that carries the allow value.
      expect(published.summary.split('\n').filter((line) => line.startsWith('preview: '))).toEqual([
        'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
      ]);
      expect(published.summary.split('\n').includes(FORGED_VERDICT)).toBe(false);
    });

    it('shows the real count and proposed lines when a file name reaches the report through the intent gate', () => {
      const file = `src/payments/x\n\n${FORGED_VERDICT}\n${FORGED_COUNT}\n  proposed  conductor     nothing\n${PREVIEW}\ny`;
      const run = pullRequestRun({
        gates: [
          gate({
            role: 'intent',
            product: 'intent-guard',
            productVersion: '1.10.6',
            exitCode: 1,
            findings: [
              finding({
                product: 'intent-guard',
                productVersion: '1.10.6',
                ruleId: 'intent-guard/protected-path',
                message: `${file} is a protected path this contract does not allow`,
                subject: { kind: 'paths', paths: [file] },
              }),
            ],
          }),
        ],
      });
      const report = renderText(run, { version: '9.9.9', verbose: true });
      const published = runGatesForVerdict({ exit: 1, body: report });
      expect(published.status).toBe(1);
      expect(published.summary).toContain('conductor verdict: blocked (1)\n');
      expectRealControlChanges(report, published.summary, [
        FORGED_VERDICT,
        FORGED_COUNT,
        '  proposed  conductor     nothing',
        PREVIEW,
      ]);
      expect(published.summary).not.toContain('proposed  conductor');
      expect(published.summary).not.toContain('preview under the proposed rules:');
    });
  });

  describe('against an installed conductor that predates --text-report', () => {
    it('never passes the flag, marks the fallback, and leaves conductor\'s own exit status alone', () => {
      for (const exit of [0, 1, 2]) {
        const run = runGatesForVerdict({ supportsFlag: false, exit });
        expect([exit, run.status]).toEqual([exit, exit]);
        expect(run.argv).not.toContain('--text-report');
        expect(run.argv).not.toContain('--verbose');
        expect(run.argv).not.toContain('--compact-on-refusal');
        expect(run.runs).toBe(1);
        expect(outputLines(run)).toContain('report-fallback=true');
        expect(outputLines(run).some((line) => line.startsWith('verdict='))).toBe(false);
        expect(outputLines(run).some((line) => line.startsWith('text-report='))).toBe(false);
        expect(run.summary).toBe('');
      }
    });

    it('takes the fallback for a help that mentions --format <text|sarif> but not --text-report, and for a help that exits 1', () => {
      for (const help of ['format-only', 'exits-1'] as const) {
        for (const exit of [0, 1, 2]) {
          const run = runGatesForVerdict({ help, exit });
          expect([help, exit, run.status]).toEqual([help, exit, exit]);
          expect(run.argv).not.toContain('--text-report');
          expect(run.runs).toBe(1);
          expect(outputLines(run)).toContain('report-fallback=true');
          // A failed help and a run that exits 2 is could-not-run, below.
          const verdicts = help === 'exits-1' && exit === 2 ? ['verdict=could-not-run'] : [];
          expect(outputLines(run).filter((line) => line.startsWith('verdict='))).toEqual(verdicts);
        }
      }
    });

    const CANNOT_START_LINE =
      'conductor verdict: could-not-run (the "Run the gates" step failed: conductor failed its help request, and its run then ended with an exit status other than 0 or 1; the job log has its output)\n\n';

    it.each([2, 126, 127])('a help that fails and a run that exits %i: could-not-run, one summary line, and the status kept', (exit) => {
      const run = runGatesForVerdict({ help: 'exits-1', exit });
      expect(run.status).toBe(exit);
      expect(outputLines(run).filter((line) => line.startsWith('verdict='))).toEqual(['verdict=could-not-run']);
      expect(run.summary).toBe(CANNOT_START_LINE);
      expect(steps.find((step) => step.id === 'gates')?.name).toBe('Run the gates');
    });

    it.each([
      ['missing', 127],
      ['not-executable', 126],
    ] as const)('a conductor that cannot be started (%s) says could-not-run, and the step exits %i', (unstartable, exit) => {
      const run = runGatesForVerdict({ unstartable, exit: 0 });
      expect(run.runs).toBe(0);
      expect(run.status).toBe(exit);
      expect(outputLines(run).filter((line) => line.startsWith('verdict='))).toEqual(['verdict=could-not-run']);
      expect(run.summary).toBe(CANNOT_START_LINE);
    });

    it.each([0, 1])('a help that fails and a run that exits %i: an empty verdict, no summary line, and the status kept', (exit) => {
      const run = runGatesForVerdict({ help: 'exits-1', exit });
      expect(run.status).toBe(exit);
      expect(outputLines(run).filter((line) => line.startsWith('verdict='))).toEqual([]);
      expect(run.summary).toBe('');
    });

    it('a conductor that cannot be started keeps its status when the summary is unset or cannot be written', () => {
      for (const summaryPath of ['none', tempDir()]) {
        const run = runGatesForVerdict({ help: 'exits-1', exit: 127, summaryPath });
        expect(run.status).toBe(127);
        expect(outputLines(run)).toContain('verdict=could-not-run');
      }
    });

    it('does not mark the fallback when the flag is supported', () => {
      const run = runGatesForVerdict({ body: 'conductor 9.9.9\nverdict-token: pass\n', exit: 0 });
      expect(outputLines(run)).not.toContain('report-fallback=true');
    });
  });

  it('exposes the verdict as an action output, falling back to the install step\'s could-not-run', () => {
    expect(action.outputs?.verdict).toBeDefined();
    const value = String(action.outputs?.verdict?.value ?? '');
    expect(value).toContain('steps.gates.outputs.verdict');
    expect(value).toContain('steps.install.outputs.verdict');
    expect(String(action.outputs?.verdict?.description ?? '')).toMatch(/could-not-run/);
  });

  it('feeds the comment step the report path and the fallback marker from the gates step', () => {
    const env = stepEnv('pr-render');
    expect(env['TEXT_REPORT']).toBe('${{ steps.gates.outputs.text-report }}');
    expect(env['REPORT_FALLBACK']).toBe('${{ steps.gates.outputs.report-fallback }}');
    expect(stepEnv('gates')['TEXT_REPORT']).toMatch(/runner\.temp/);
  });

  it('copies only the fixed-shape preview line to the step summary', () => {
    const run = runGatesForVerdict({
      exit: 0,
      body: pointedReport({
        preview: [
          'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
          '  proposed  dep-guard     smuggled after the header',
          '  secrets  vault-guard  ::error::x',
        ],
      }),
    });
    expect(run.summary).toBe(
      'conductor verdict: pass\n\n' +
        controlBlock([COUNT.trimStart()]) +
        'preview under the proposed rules:\n\n```text\npreview: 1 gate(s), 0 finding(s), 0 could-not-run\n```\n\n'
    );
  });

  it('copies no preview line whose shape is not the fixed one', () => {
    const none = `conductor verdict: pass\n\n${controlBlock([COUNT.trimStart()])}`;
    for (const preview of [
      ['preview: 1 gate(s) `x`'],
      ['something else first', 'preview: 1 gate(s), 0 finding(s), 0 could-not-run'],
      // A valid prefix with text after it: the shape is anchored at its end as
      // well as its start (audit 2026-10-27, N1; dropping the trailing $ from
      // preview_shape kept this test green before this case).
      ['preview: 1 gate(s), 0 finding(s), 0 could-not-run x'],
    ]) {
      expect([preview, runGatesForVerdict({ exit: 0, body: pointedReport({ preview }) }).summary]).toEqual([preview, none]);
    }
  });

  it('copies a preview line only when the header is exactly two lines under the verdict line the pointer names', () => {
    const only = `conductor verdict: pass\n\n${controlBlock([COUNT.trimStart()])}`;
    const body = pointedReport({ preview: ['preview: 1 gate(s), 0 finding(s), 0 could-not-run'] }).split('\n');
    expect(body[2]).toBe('control-changes: count at report line 6; 0 proposed; verdict at report line 8');
    expect(body[9]).toBe(PREVIEW);
    // One line off in each direction: the header is then one or three under the named line.
    for (const verdictAt of [7, 9]) {
      const moved = [...body];
      moved[2] = `control-changes: count at report line 6; 0 proposed; verdict at report line ${verdictAt}`;
      expect([verdictAt, runGatesForVerdict({ exit: 0, body: moved.join('\n') }).summary]).toEqual([verdictAt, only]);
    }
    // A header and a count line higher up, where text from the repository can sit, are not the preview.
    const higher = pointedReport({
      above: ['conductor run: 1 gate(s), 0 finding(s)', PREVIEW, 'preview: 9 gate(s), 0 finding(s), 0 could-not-run', ''],
    });
    expect(runGatesForVerdict({ exit: 0, body: higher }).summary).toBe(only);
  });

  it('passes --preview only when the input is true and the installed conductor lists it', () => {
    const OK = 'conductor 9.9.9\nverdict-token: pass\n';
    expect(runGatesForVerdict({ exit: 0, body: OK, previewFlag: true }).argv).toContain('--preview');
    expect(runGatesForVerdict({ exit: 0, body: OK, previewFlag: true, preview: 'false' }).argv).not.toContain('--preview');
    expect(runGatesForVerdict({ exit: 0, body: OK, previewFlag: true, preview: 'TRUE' }).argv).not.toContain('--preview');
    expect(runGatesForVerdict({ exit: 0, body: OK, previewFlag: false }).argv).not.toContain('--preview');
    expect(
      runGatesForVerdict({ exit: 0, body: OK, previewFlag: true, help: 'exits-1' }).argv
    ).not.toContain('--preview');
  });

  it('declares the preview input, defaulting to true', () => {
    expect(action.inputs?.preview?.default).toBe('true');
    expect(stepEnv('gates').PREVIEW).toBe('${{ inputs.preview }}');
  });
});

describe('action.yml: the wording of a failed signature audit', () => {
  it('names the audit, says what to do next, and still fails closed', () => {
    const run = runInstall({}, '10.9.2', 2);
    const errors = run.stderr.split('\n').filter((l) => l.startsWith('::error::conductor: could not verify'));

    expect(run.status).toBe(12);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('npm audit signatures');
    expect(errors[0]).toContain('installed gate packages and their dependencies');
    expect(errors[0]).toContain('This step already retried once; re-run the job once, and treat a repeat as real.');
    // The reason still ends the line, and the output name is unchanged.
    expect(errors[0]).toContain('attempted twice');
    expect(run.githubOutput).toContain('verification-failed=true');
  });
});

describe('action.yml: the trust-base fetch failure leads with what happened, then the fix', () => {
  it('names the permission to give the job in its Fix sentence', () => {
    const text = readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
    expect(text).toContain('could not be fetched into refs/conductor/trust-base, so there is no trust base, no gate was run and nothing was checked. Fix: give this job permissions: contents: read');
  });
});

describe('action.yml: the pins handed to conductor for the PATH version-skew warning', () => {
  it('passes each gate pin to the gates step by the names conductor reads', () => {
    const env = stepEnv('gates');
    expect(env['CONDUCTOR_EXPECTED_DEP_GUARD_VERSION']).toBe('${{ inputs.dep-guard-version }}');
    expect(env['CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION']).toBe('${{ inputs.vault-guard-version }}');
    expect(env['CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION']).toBe('${{ inputs.intent-guard-version }}');
  });
});

describe('action.yml: a backward pin refusal leads with what happened, then the fix', () => {
  it('names the input and both versions first and ends the first line on the fix', () => {
    const prefix = TAG_CONSTANTS[VERSION_INPUTS[0]];
    const run = runValidateScript(scriptWithFutureTag(prefix), {}, { GITHUB_BASE_REF: 'main' });
    const first = run.stderr.split('\n')[0] ?? '';

    expect(run.status).not.toBe(0);
    expect(first.startsWith(`conductor: refused the ${VERSION_INPUTS[0]} input on this pull request: it asks for `)).toBe(true);
    expect(first).toContain(`it asks for ${tagVersion(prefix)}, which is older than `);
    expect(first).toMatch(/Fix: remove the input, or raise it to \S+ or later\.$/);
  });

  it('gives the literal line to write on a second line', () => {
    const prefix = TAG_CONSTANTS[VERSION_INPUTS[0]];
    const run = runValidateScript(scriptWithFutureTag(prefix), {}, { GITHUB_BASE_REF: 'main' });
    const second = run.stderr.split('\n')[1] ?? '';

    const raised = `${tagPart(prefix, 'MAJOR')}.${Number(tagPart(prefix, 'MINOR')) + 1}.${tagPart(prefix, 'PATCH')}`;
    expect(second).toBe(`conductor: the line to write: ${VERSION_INPUTS[0]}: ${raised}`);
  });
});
