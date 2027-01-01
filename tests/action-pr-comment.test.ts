// The opt-in, fork-safe pull-request-comment surface on the composite
// Action: a `pr-comment` input, off by default, that -- only on a
// pull_request/pull_request_target event -- posts conductor's own text
// report as a sticky pull request comment.
//
// Sibling to tests/action.test.ts, which already owns the gates/install/
// validate steps; this file owns the one new step and the one new input,
// using the same device that file does: action.yml is parsed and the
// composite step's own script is asserted on and driven, never trusted as
// prose, because nothing in CI type-checks a workflow file.

import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ActionFile {
  inputs?: Record<string, { default?: string; description?: string; required?: boolean }>;
  runs?: {
    steps?: Array<{
      name?: string;
      id?: string;
      shell?: string;
      if?: string;
      run?: string;
      env?: Record<string, string>;
      'working-directory'?: string;
    }>;
  };
}

const actionYmlText = readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
const action = parseYaml(actionYmlText) as ActionFile;
const steps = action.runs?.steps ?? [];
// The comment is TWO steps: a tokenless render step (everything up to and
// including the fallback conductor run, which writes the comment body to a
// file under RUNNER_TEMP) and a post step that holds the token and runs only
// the node poster on that file. `prCommentStep` is the render step, where the
// branching and the conditions live; `postStep` is the poster.
const prCommentStep = steps.find((step) => step.id === 'pr-render');
const prCommentScript = prCommentStep?.run ?? '';
const postStep = steps.find((step) => step.id === 'pr-post');
const postScript = postStep?.run ?? '';

function stepEnv(id: string): Record<string, string> {
  return steps.find((step) => step.id === id)?.env ?? {};
}

const POST_TOKEN = 'ghs_posttokenvalue';

/**
 * Runs the real `pr-comment` step script under bash, with `node` and
 * `conductor` replaced by recording/no-op shims on PATH, so the WIRING
 * (which env vars the step reads, which flags it passes on) is proven by
 * actually executing the script rather than by pattern-matching its text.
 *
 * `mktempFails: true` swaps in a `mktemp` shim that always exits 1, for the
 * "the temp file could not be created" case: the fail-safe guard around
 * `REPORT_FILE="$(mktemp)"` has to be proven by making mktemp actually fail,
 * not by reading the script and trusting the guard is reachable.
 */
function runPrCommentScript(
  /** A value of undefined leaves that variable unset. */
  extraEnv: Record<string, string | undefined>,
  {
    mktempFails = false,
    textReportBody,
    emptyTextReport = false,
    nodeBin,
    ghBin,
  }: {
    /** The post step's NODE_BIN; defaults to the recording shim. '' is "not resolved". */
    nodeBin?: string;
    /** The post step's GH_BIN; defaults to a fixed absolute path. '' is "not resolved". */
    ghBin?: string;
    mktempFails?: boolean;
    /** Body of the report the gates step is said to have written; sets TEXT_REPORT to it. */
    textReportBody?: string;
    /** TEXT_REPORT names a file, but conductor died before writing anything to it. */
    emptyTextReport?: boolean;
  } = {},
): {
  status: number | null;
  stdout: string;
  stderr: string;
  nodeArgv: string[];
  conductorRan: boolean;
  conductorArgv: string[];
  reportBody: string;
  /** The render step's exit status. `status` is the post step's (0 when it never ran). */
  renderStatus: number | null;
  /** Everything conductor's process saw (the fallback render run), '' when it never ran. */
  conductorEnv: string;
  /** The environment the poster (node) was started with, '' when the post step never ran. */
  postEnv: string;
  /** Whether the post step ran at all (it is skipped when the render step published no file). */
  posted: boolean;
  /** Names of the PATH-resolved node or gh stand-ins that ran: always empty when the steps are right. */
  hijacked: string[];
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-pr-comment-step-'));
  try {
    const runnerTemp = path.join(dir, 'runner-temp');
    mkdirSync(runnerTemp, { recursive: true });
    const githubOutput = path.join(dir, 'github-output.txt');
    writeFileSync(githubOutput, '');
    const nodeEnvFile = path.join(dir, 'node-env.txt');
    writeFileSync(nodeEnvFile, '');
    const conductorEnvFile = path.join(dir, 'conductor-env.txt');
    writeFileSync(conductorEnvFile, '');
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const record = path.join(dir, 'node-argv.jsonl');
    writeFileSync(record, '');

    // Records the argv `node` was invoked with, one argument per line
    // (there is only one `node` call in the script, so the whole file is
    // that one call's argv), and exits 0 -- standing in for the real
    // scripts/pr-comment.mjs, which never exits non-zero by its own
    // contract. A plain POSIX shell script, deliberately: naming it `node`
    // and having it shell out to the real `node` to do the recording would
    // resolve through this same overridden PATH and shim itself.
    //
    // OFF PATH, in a directory of its own, and reached only through the
    // NODE_BIN the post step is given: the post step runs node by the
    // absolute path the tools step resolved before anything was installed
    // (audit finding F1). A `node` and a `gh` that ARE on PATH, in `bin`,
    // stand for bins linked by a gate package that failed verification; they
    // only leave a marker, so a test can prove they never ran.
    const tools = path.join(dir, 'tools');
    mkdirSync(tools, { recursive: true });
    const nodeShim = path.join(tools, 'node');
    const hijackMarker = path.join(dir, 'hijacked');
    for (const name of ['node', 'gh']) {
      writeFileSync(
        path.join(bin, name),
        `#!/bin/sh\nprintf '%s\\n' ${name} >> ${JSON.stringify(hijackMarker)}\nexit 0\n`,
      );
      chmodSync(path.join(bin, name), 0o755);
    }
    writeFileSync(
      nodeShim,
      '#!/bin/sh\n' +
        'for arg in "$@"; do\n' +
        `  printf '%s\\n' "$arg" >> ${JSON.stringify(record)}\n` +
        'done\n' +
        `env >> ${JSON.stringify(nodeEnvFile)}\n` +
        'exit 0\n',
    );
    chmodSync(nodeShim, 0o755);

    // A no-op stand-in for the real conductor CLI, so the second gates run
    // this step performs succeeds without needing a real scan. It leaves a
    // marker so a test can prove the render run was SKIPPED rather than only
    // that the script mentions skipping it, and records its own argv so a
    // test can prove which flags actually reached it.
    const conductorRanMarker = path.join(dir, 'conductor-ran');
    const conductorArgvFile = path.join(dir, 'conductor-argv.txt');
    writeFileSync(conductorArgvFile, '');
    const conductorShim = path.join(bin, 'conductor');
    writeFileSync(
      conductorShim,
      `#!/bin/sh\nprintf 'ran\\n' >> ${JSON.stringify(conductorRanMarker)}\n` +
        `for arg in "$@"; do printf '%s\\n' "$arg" >> ${JSON.stringify(conductorArgvFile)}; done\n` +
        `env >> ${JSON.stringify(conductorEnvFile)}\n` +
        // Writes the rendered text where it was told (--output), the way the
        // real fallback render run does.
        'prev=""\n' +
        'for arg in "$@"; do\n' +
        '  if [ "$prev" = "--output" ]; then printf \'FALLBACK-RENDER\\n\' > "$arg"; fi\n' +
        '  prev="$arg"\n' +
        'done\n' +
        'exit 0\n',
    );
    chmodSync(conductorShim, 0o755);

    if (mktempFails) {
      const mktempShim = path.join(bin, 'mktemp');
      writeFileSync(mktempShim, '#!/bin/sh\nexit 1\n');
      chmodSync(mktempShim, 0o755);
    }

    const textReportPath = path.join(dir, 'conductor-text-report.txt');
    if (textReportBody !== undefined) {
      writeFileSync(textReportPath, textReportBody);
    } else if (emptyTextReport) {
      writeFileSync(textReportPath, '');
    }
    const textReportEnv =
      textReportBody !== undefined || emptyTextReport ? { TEXT_REPORT: textReportPath } : {};

    // Only what each step's own env mapping declares (plus PATH and the
    // runner-provided variables), never the parent's: the mapping is the whole
    // of what a runner gives a step. The render step's mapping carries no
    // token, so none is supplied to it; the post step's carries GH_TOKEN.
    const declared = (id: string): Record<string, string> =>
      Object.fromEntries(Object.keys(stepEnv(id)).map((key) => [key, '']));
    const pathEnv = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;

    const renderResult = spawnSync('bash', ['-c', prCommentScript], {
      encoding: 'utf8',
      env: {
        ...declared('pr-render'),
        ...textReportEnv,
        PATH: pathEnv,
        RUNNER_TEMP: runnerTemp,
        GITHUB_OUTPUT: githubOutput,
        // The step invokes the umbrella by absolute path now, so the stub has
        // to be reachable that way rather than only through PATH.
        CONDUCTOR_BIN: conductorShim,
        STAGE: 'ci',
        BASE_REF: '',
        TRUST_BASE: '',
        SPEC: '',
        GITHUB_BASE_REF: '',
        ADVISORY: 'false',
        ...extraEnv,
      },
    });

    // The post step runs only when the render step published a report path,
    // exactly as its `if:` says; the harness reads the output the way the
    // runner would.
    const reportLine = readFileSync(githubOutput, 'utf8')
      .split('\n')
      .find((line) => line.startsWith('report='));
    const publishedReport = reportLine === undefined ? '' : reportLine.slice('report='.length);
    const posted = publishedReport !== '';
    const result = posted
      ? spawnSync('bash', ['-c', postScript], {
          encoding: 'utf8',
          env: {
            ...declared('pr-post'),
            PATH: pathEnv,
            REPORT_FILE: publishedReport,
            GH_TOKEN: POST_TOKEN,
            NODE_BIN: nodeBin ?? nodeShim,
            GH_BIN: ghBin ?? '/resolved/before/install/gh',
            ACTION_PATH: '/action',
            PR_NUMBER: '42',
            GITHUB_REPOSITORY: 'acme/widgets',
            PR_COMMENT_MARKER: '',
            ...(extraEnv.PR_COMMENT_MARKER === undefined
              ? {}
              : { PR_COMMENT_MARKER: extraEnv.PR_COMMENT_MARKER }),
          },
        })
      : { status: renderResult.status, stdout: '', stderr: '' };

    const nodeArgv = readFileSync(record, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);
    const conductorArgv = readFileSync(conductorArgvFile, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);

    // What actually landed in the report the poster was handed. Asserting on
    // the step's text proves only that it MENTIONS writing a note; this is
    // the note.
    const reportFlag = nodeArgv.indexOf('--report');
    const reportPath = reportFlag === -1 ? '' : (nodeArgv[reportFlag + 1] ?? '');
    const reportBody =
      reportPath !== '' && existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';

    return {
      // Both steps must succeed for the pair to count as 0.
      status: renderResult.status !== 0 ? renderResult.status : result.status,
      stdout: `${renderResult.stdout ?? ''}${result.stdout ?? ''}`,
      stderr: `${renderResult.stderr ?? ''}${result.stderr ?? ''}`,
      nodeArgv,
      conductorRan: existsSync(conductorRanMarker),
      conductorArgv,
      reportBody,
      renderStatus: renderResult.status,
      conductorEnv: readFileSync(conductorEnvFile, 'utf8'),
      postEnv: readFileSync(nodeEnvFile, 'utf8'),
      posted,
      hijacked: existsSync(hijackMarker)
        ? readFileSync(hijackMarker, 'utf8').split('\n').filter((line) => line.length > 0)
        : [],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('action.yml: pr-comment input', () => {
  it('exists, defaults to "false", so an existing consumer is unaffected', () => {
    expect(action.inputs?.['pr-comment']).toBeDefined();
    expect(action.inputs?.['pr-comment']?.default).toBe('false');
  });

  it('documents that it needs pull-requests: write, is opt-in, and no-ops on a fork', () => {
    const description = String(action.inputs?.['pr-comment']?.description ?? '');
    expect(description).toMatch(/pull-requests:\s*write/);
    expect(description.toLowerCase()).toMatch(/fork/);
    // "off by default" / "on" wording, whatever it says exactly, has to be
    // present so a reader does not have to infer opt-in from the default
    // alone.
    expect(description.toLowerCase()).toMatch(/default/);
  });
});

describe('action.yml: the pr-comment step', () => {
  it('exists, runs after the gates step, and declares bash explicitly', () => {
    expect(prCommentStep).toBeDefined();
    expect(prCommentStep?.shell).toBe('bash');
    const ids = steps.map((step) => step.id);
    expect(ids.indexOf('gates')).toBeLessThan(ids.indexOf('pr-render'));
    expect(ids.indexOf('pr-render')).toBeLessThan(ids.indexOf('pr-post'));
    expect(postStep).toBeDefined();
    expect(postStep?.shell).toBe('bash');
  });

  it('only runs when pr-comment is exactly "true"', () => {
    expect(String(prCommentStep?.if ?? '')).toMatch(/inputs\.pr-comment == 'true'/);
    expect(String(postStep?.if ?? '')).toMatch(/inputs\.pr-comment == 'true'/);
  });

  it('only runs on a pull_request or pull_request_target event', () => {
    for (const step of [prCommentStep, postStep]) {
      const condition = String(step?.if ?? '');
      expect(condition).toMatch(/github\.event_name == 'pull_request'/);
      expect(condition).toMatch(/github\.event_name == 'pull_request_target'/);
    }
  });

  it('runs even when the gates step already failed, so a blocking run still gets a comment', () => {
    // Composite-action steps stop after a failing prior step unless a later
    // one opts back in with always(). This is what the gates step's exit
    // code being "the pull request's advisory report" -- not "whether a
    // developer gets to see it" -- actually rests on.
    expect(String(prCommentStep?.if ?? '')).toMatch(/always\(\)/);
    expect(String(postStep?.if ?? '')).toMatch(/always\(\)/);
  });

  it('the post step runs only when the render step published a report file', () => {
    expect(String(postStep?.if ?? '')).toMatch(/steps\.pr-render\.outputs\.report != ''/);
    expect(stepEnv('pr-post').REPORT_FILE).toBe('${{ steps.pr-render.outputs.report }}');
  });

  it('reads the four report-shaping inputs from the environment, not by expanding them into the script', () => {
    // Same rule as every other input in this file: an expression expanded
    // inside a run block is pasted in as source text before the shell sees
    // it.
    expect(prCommentScript).not.toMatch(/\$\{\{/);
    const env = stepEnv('pr-render');
    expect(env.STAGE).toBe('${{ inputs.stage }}');
    expect(env.BASE_REF).toBe('${{ inputs.base-ref }}');
    expect(env.TRUST_BASE).toBe('${{ inputs.trust-base }}');
    expect(env.SPEC).toBe('${{ inputs.spec }}');
  });

  it('mirrors the gates step\'s own pull-request-mode derivation exactly', () => {
    // "Mirror whatever you gave the Action", the same rule the README's
    // manual recipe already states: a comment step that derived trust-base
    // differently from the gates step would report a different contract from
    // the one the SARIF log used.
    const gatesScript = steps.find((step) => step.id === 'gates')?.run ?? '';
    for (const line of [
      'if [ -n "$BASE_REF" ]',
      'if [ -n "$TRUST_BASE" ]',
      'elif [ -n "${GITHUB_BASE_REF:-}" ]',
      '--trust-base "$TRUST_BASE_SHA"',
      'if [ -n "$SPEC" ]',
    ]) {
      expect(gatesScript).toContain(line);
      expect(prCommentScript).toContain(line);
    }
  });

  it('asks conductor for the TEXT report, verbose, reusing the format the README documents', () => {
    expect(prCommentScript).toMatch(/--format text/);
    expect(prCommentScript).toMatch(/--verbose/);
  });

  it('pins the compact-on-refusal flag to the pr-comment step alone, spelled exactly', () => {
    // The spelling matters: --compact-on-refresh is not a flag conductor
    // understands, and a typo here would silently fall through to the full
    // per-gate report on every refusal instead of erroring loudly.
    expect(prCommentScript).not.toMatch(/--compact-on-refresh\b/);
    expect(prCommentScript).toMatch(/--compact-on-refusal\b/);

    // The gates step passes it too, now that its run writes the comment's
    // text report (--text-report), and ONLY together with that flag: it is a
    // text-only option, so the SARIF log a developer without pr-comment
    // reads is unaffected, and an installed conductor without --text-report
    // is never handed a flag it might not know either.
    const gatesScript = steps.find((step) => step.id === 'gates')?.run ?? '';
    expect(gatesScript).toMatch(
      /ARGS\+=\(--verbose --compact-on-refusal --text-report "\$TEXT_REPORT"\)/
    );
    expect(gatesScript).not.toMatch(/--compact-on-refresh\b/);
  });

  it('posts a could-not-run note instead of rendering with an unverified binary', () => {
    // When the install step could not verify the packages, the umbrella is
    // precisely the thing that failed verification, so running it to render a
    // comment would trust what was just refused. The comment step runs
    // `if: always()`, so without this branch it reached for a binary the
    // failed install had left unusable and posted the empty file it got.
    expect(prCommentScript).toContain('VERIFICATION_OK');
    expect(prCommentScript).toContain('Conductor could not run.');
    expect(prCommentScript).toContain('nothing was checked');
    // A reader seeing "signature verification failed" on their own pull
    // request will fear the worst. The common cause has to be named, or the
    // comment escalates a transient outage into a suspected compromise.
    expect(prCommentScript).toMatch(/registry or sigstore outage/i);
  });

  it('actually skips the render run when verification failed, proven by running it', () => {
    // The assertions above only prove the script MENTIONS the branch. This
    // one runs the step and checks the umbrella was never invoked, which is
    // the property that matters: an unverified binary must not be executed.
    // ACCEPT ONLY IF PROVABLY OK. The branch keys on a positive
    // verification-ok, so the ABSENT flag is the unsafe-by-default case: an
    // install step that died before the audit, or after it but before the ok
    // was written, leaves this empty and must not execute the umbrella.
    const unverified = runPrCommentScript({
      VERIFICATION_REASON: 'one bad sig',
      VERIFICATION_FAILED: 'true',
      INSTALL_OUTCOME: 'failure',
      VALIDATE_OUTCOME: 'success',
    });
    expect(unverified.conductorRan).toBe(false);
    // And it says so, carrying the reason. Without this the note could be
    // empty and the whole branch would still look correct.
    expect(unverified.reportBody).toContain('Conductor could not run.');
    expect(unverified.reportBody).toContain('nothing was checked');
    expect(unverified.reportBody).toContain('one bad sig');
    expect(unverified.reportBody).toMatch(/registry or sigstore outage/i);

    // The control. With the positive flag AND the fallback marker (an
    // installed conductor too old to write the report itself) the render run
    // does happen, so the assertion above is measuring the branch rather
    // than a stub that never runs in either case.
    const verified = runPrCommentScript({ VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' });
    expect(verified.conductorRan).toBe(true);
  });

  describe('says what actually happened when the install did not verify (C5)', () => {
    const outage = /registry or sigstore outage/i;

    it('a validate-step refusal is a configuration problem, with no outage claim and no claim that packages were unverified', () => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'failure',
        INSTALL_OUTCOME: 'skipped',
        VERIFICATION_REASON: '',
      });
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain('Conductor could not run.');
      expect(run.reportBody).toContain('nothing was checked');
      expect(run.reportBody).toMatch(/refused .*before installing anything/i);
      expect(run.reportBody).not.toMatch(outage);
      expect(run.reportBody).not.toMatch(/were not verified/i);
    });

    it('an install-step failure before the audit (npm floor, npm install) makes no outage claim either', () => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'success',
        INSTALL_OUTCOME: 'failure',
        VERIFICATION_REASON: '',
      });
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain('Conductor could not run.');
      expect(run.reportBody).toMatch(/install step failed before/i);
      expect(run.reportBody).toContain('nothing was checked');
      expect(run.reportBody).not.toMatch(outage);
    });

    it('only an audit that actually failed carries the reason and the outage sentence', () => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'success',
        INSTALL_OUTCOME: 'failure',
        VERIFICATION_FAILED: 'true',
        VERIFICATION_REASON: 'attempted twice. bad sig',
      });
      expect(run.reportBody).toContain('attempted twice. bad sig');
      expect(run.reportBody).toMatch(outage);
    });

    it('a trust-base fetch failure says could not run, runs nothing, and does not blame the registry', () => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'success',
        INSTALL_OUTCOME: 'success',
        VERIFICATION_OK: 'true',
        FETCH_OUTCOME: 'failure',
      });
      expect(run.status).toBe(0);
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain('Conductor could not run.');
      expect(run.reportBody).toContain(
        'The "Fetch the trust base" step failed, so no gate ran and nothing was checked on this pull request.'
      );
      expect(run.reportBody).toContain('This is not a finding about this repository.');
      expect(run.reportBody).toContain('The output of the "Fetch the trust base" step in the job log says why.');
      expect(run.reportBody).not.toContain('contents: read');
      expect(run.reportBody).not.toMatch(outage);
      expect(steps.find((step) => step.id === 'pr-render')?.env?.['FETCH_OUTCOME']).toBe('${{ steps.fetch-base.outcome }}');
    });

    it.each([
      'the checked-out commit does not contain this pull request',
      'working-directory, or a directory above it, holds files git can read as a repository of its own',
    ])('a fetch stop whose summary reason is %s puts that reason in the comment', (reason) => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'success',
        INSTALL_OUTCOME: 'success',
        VERIFICATION_OK: 'true',
        FETCH_OUTCOME: 'failure',
        FETCH_STOP_REASON: reason,
      });
      expect(run.status).toBe(0);
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain(reason);
      expect(run.reportBody).not.toContain('could not be prepared');
      expect(run.reportBody).toContain('no gate ran and nothing was checked on this pull request');
      expect(run.reportBody).toContain('The output of the "Fetch the trust base" step in the job log says why.');
      expect(run.reportBody).not.toContain('contents: read');
      expect(steps.find((step) => step.id === 'pr-render')?.env?.['FETCH_STOP_REASON']).toBe(
        '${{ steps.fetch-base.outputs.stop-reason }}'
      );
    });

    it.each([
      ['a backtick', 'the checked-out commit does not contain `this` pull request'],
      ['a newline', 'the checked-out commit does not contain this pull request\nand more'],
      ['a non-ASCII character', 'the checked-out commit does not contain this pull request\u00e9'],
      ['more than 200 characters', `the checked-out commit does not contain this pull request ${'x'.repeat(200)}`],
    ])('a fetch stop reason with %s is dropped and the comment uses the generic sentence', (_kind, reason) => {
      const run = runPrCommentScript({
        VALIDATE_OUTCOME: 'success',
        INSTALL_OUTCOME: 'success',
        VERIFICATION_OK: 'true',
        FETCH_OUTCOME: 'failure',
        FETCH_STOP_REASON: reason,
      });
      expect(run.status).toBe(0);
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain(
        'The "Fetch the trust base" step failed, so no gate ran and nothing was checked on this pull request.'
      );
      expect(run.reportBody).not.toContain(reason);
    });

    const notFailed: Array<[string, string | undefined]> = [
      ['success', 'success'],
      ['skipped', 'skipped'],
      ['cancelled', 'cancelled'],
      ['empty', ''],
      ['unset', undefined],
    ];
    it.each(notFailed)('only a failed fetch says so: with the fetch outcome %s the comment is the report', (_, outcome) => {
      const body = 'conductor 9.9.9\nverdict-token: pass\n';
      const run = runPrCommentScript(
        { VERIFICATION_OK: 'true', FETCH_OUTCOME: outcome },
        { textReportBody: body },
      );
      expect(run.status).toBe(0);
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toBe(body);
      expect(run.reportBody).not.toContain('Conductor could not run');
    });

    it('an unknown state still runs nothing and does not blame the registry', () => {
      const run = runPrCommentScript({});
      expect(run.conductorRan).toBe(false);
      expect(run.reportBody).toContain('Conductor could not run.');
      expect(run.reportBody).toContain('nothing was checked');
      expect(run.reportBody).not.toMatch(outage);
    });
  });

  it('does not run conductor at all when the gates step wrote the report, and posts that file (issue #85)', () => {
    // The comment is the same run's answer as the job's exit code and the
    // verdict token, because it IS the file that run wrote. Zero invocations
    // is the property: a second run is exactly what could disagree.
    const body = 'conductor 9.9.9\nverdict-token: advisory-blocked (1)\nconductor run: 3 gate(s), 1 finding(s)\n';
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' }, { textReportBody: body });

    expect(run.status).toBe(0);
    expect(run.conductorRan).toBe(false);
    expect(run.conductorArgv).toEqual([]);
    expect(run.reportBody).toBe(body);
    expect(run.nodeArgv).toContain('--report');
  });

  it('prefers the written report over the fallback marker, so the fallback cannot shadow a real report', () => {
    const body = 'conductor 9.9.9\nverdict-token: pass\n';
    const run = runPrCommentScript(
      { VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' },
      { textReportBody: body }
    );
    expect(run.conductorRan).toBe(false);
    expect(run.reportBody).toBe(body);
  });

  it('still posts the could-not-run note, and runs nothing, when unverified even if a report file exists', () => {
    const run = runPrCommentScript(
      { VERIFICATION_REASON: 'one bad sig', VERIFICATION_FAILED: 'true' },
      { textReportBody: 'conductor 9.9.9\nverdict-token: pass\n' }
    );
    expect(run.conductorRan).toBe(false);
    expect(run.reportBody).toContain('Conductor could not run.');
    expect(run.reportBody).toContain('one bad sig');
    expect(run.reportBody).not.toContain('verdict-token: pass');
  });

  it('says so, and runs nothing, when the gates step left an empty report behind', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' }, { emptyTextReport: true });
    expect(run.status).toBe(0);
    expect(run.conductorRan).toBe(false);
    expect(run.reportBody).toContain('Conductor did not produce a report');
    expect(run.reportBody).toContain('not a finding about this repository');
    expect(run.nodeArgv).toContain('--report');
  });

  it('says so, and runs nothing, when the gates step deleted the report because its token contradicted the exit status', () => {
    // TEXT_REPORT still names the path (it is published before the run), but
    // the file is gone: no clean report may be posted on a red job.
    const run = runPrCommentScript({
      VERIFICATION_OK: 'true',
      TEXT_REPORT: '/nonexistent-dir-for-conductor-test/report.txt',
    });
    expect(run.conductorRan).toBe(false);
    expect(run.reportBody).toContain('Conductor did not produce a report');
    expect(run.reportBody).not.toContain('verdict-token');
  });

  it('says so, and runs nothing, when the gates step never ran and there is no fallback marker', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' });
    expect(run.conductorRan).toBe(false);
    expect(run.reportBody).toContain('Conductor did not produce a report');
  });

  it('never fails the job on a blocking verdict: the gates step alone owns that exit code', () => {
    // The property is the `|| true`: the render run never owns the verdict.
    // See also the verification branch above it, which skips this line
    // entirely when the install could not be verified.
    // The invocation is by absolute path now, for the reasons in the gates
    // step's own CONDUCTOR_BIN comment.
    expect(prCommentScript).toMatch(/"\$CONDUCTOR_BIN" "\$\{ARGS\[@\]\}" \|\| true/);
  });

  it('invokes the bundled script by github.action_path, never by a path inside the checkout', () => {
    // The consumer's own tree is what this action scans; its script lives in
    // THIS action's own tree instead, which github.action_path names
    // regardless of where the caller checked out.
    expect(stepEnv('pr-post').ACTION_PATH).toBe('${{ github.action_path }}');
    expect(postScript).toMatch(/"\$NODE_BIN" "\$ACTION_PATH\/scripts\/pr-comment\.mjs"/);
  });

  it('passes the report by file path, never by interpolating its content into the command', () => {
    expect(postScript).toMatch(/--report "\$REPORT_FILE"/);
    // No `cat`, `$(<file)`, or similar substitution feeding the report's
    // bytes back into a shell command.
    expect(postScript).not.toMatch(/cat "\$REPORT_FILE"/);
    expect(postScript).not.toMatch(/\$\(<\s*"\$REPORT_FILE"\)/);
    expect(prCommentScript).not.toMatch(/cat "\$REPORT_FILE"/);
    expect(prCommentScript).not.toMatch(/\$\(<\s*"\$REPORT_FILE"\)/);
  });

  it('passes the pull request number and repository the node script needs', () => {
    expect(postScript).toMatch(/--pr "\$PR_NUMBER"/);
    expect(postScript).toMatch(/--repo "\$GITHUB_REPOSITORY"/);
    expect(stepEnv('pr-post').PR_NUMBER).toBe('${{ github.event.pull_request.number }}');
    expect(stepEnv('pr-post').GITHUB_REPOSITORY).toBe('${{ github.repository }}');
  });

  it('gives gh a write-capable token by declaring GH_TOKEN from github.token, on the POST step only', () => {
    expect(stepEnv('pr-post').GH_TOKEN).toBe('${{ github.token }}');
  });
});

/**
 * Audit finding F1 (2026-10-12): the render and post steps run if: always(),
 * so they run after a failed install step. The install step now writes the
 * gate prefix to GITHUB_PATH only once the signature audit has passed (pinned
 * in tests/action-hardening-drift.test.ts), and the post step, which holds
 * the job token, runs node and gh by absolute paths the first step resolved
 * before anything was installed. See
 * docs/superpowers/specs/2026-10-13-action-path-after-signature-audit.md.
 */
describe('action.yml: the comment steps never run a node or gh found on PATH (F1)', () => {
  const toolsStep = steps.find((step) => step.id === 'tools');
  const toolsScript = toolsStep?.run ?? '';

  /** The script's lines with whole-line and trailing comments removed. */
  function executableLines(script: string): string[] {
    return script
      .split('\n')
      .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
      .filter((line) => line.length > 0);
  }

  /** A bare node or gh in command position, or handed to a command runner. */
  const BARE_TOOL =
    /(^|[;&|(!]\s*|\b(then|do|else|exec|command|env|time|xargs)\s+(-\S+(\s+[A-Z_][A-Z0-9_]*)?\s+)*)(node|gh)(\s|$|;|\))/;

  it('the pattern catches the shapes it exists for, and not the absolute form', () => {
    expect(BARE_TOOL.test('node "$ACTION_PATH/scripts/pr-comment.mjs"')).toBe(true);
    expect(BARE_TOOL.test('gh api repos/x')).toBe(true);
    expect(BARE_TOOL.test('if true; then node x; fi')).toBe(true);
    expect(BARE_TOOL.test('env -u X node x')).toBe(true);
    expect(BARE_TOOL.test('"$NODE_BIN" "$ACTION_PATH/scripts/pr-comment.mjs"')).toBe(false);
    expect(BARE_TOOL.test('NODE_ARGS+=(--gh "$GH_BIN")')).toBe(false);
  });

  it('neither the render nor the post script invokes a bare node or gh', () => {
    expect(prCommentScript.length).toBeGreaterThan(0);
    expect(postScript.length).toBeGreaterThan(0);
    for (const line of [...executableLines(prCommentScript), ...executableLines(postScript)]) {
      expect(line).not.toMatch(BARE_TOOL);
    }
  });

  it('the post step reads NODE_BIN and GH_BIN from the tools step, and passes --gh to the poster', () => {
    expect(stepEnv('pr-post').NODE_BIN).toBe('${{ steps.tools.outputs.node }}');
    expect(stepEnv('pr-post').GH_BIN).toBe('${{ steps.tools.outputs.gh }}');
    expect(postScript).toMatch(/--gh "\$GH_BIN"/);
  });

  it('runs the poster by NODE_BIN and hands it GH_BIN, and never runs the node or gh on PATH', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' }, { textReportBody: 'conductor 0.8.1\nverdict-token: pass\n' });
    expect(run.status).toBe(0);
    expect(run.posted).toBe(true);
    expect(run.hijacked).toEqual([]);
    expect(run.nodeArgv[0]).toBe('/action/scripts/pr-comment.mjs');
    const ghFlag = run.nodeArgv.indexOf('--gh');
    expect(ghFlag).toBeGreaterThan(-1);
    expect(run.nodeArgv[ghFlag + 1]).toBe('/resolved/before/install/gh');
  });

  it('runs nothing and warns, exit 0, when node or gh was not resolved', () => {
    for (const missing of [{ nodeBin: '' }, { ghBin: '' }]) {
      const run = runPrCommentScript(
        { VERIFICATION_OK: 'true' },
        { textReportBody: 'conductor 0.8.1\nverdict-token: pass\n', ...missing }
      );
      expect(run.status).toBe(0);
      expect(run.hijacked).toEqual([]);
      expect(run.nodeArgv).toEqual([]);
      expect(run.stdout).toMatch(/::warning::conductor: .*skipping the pull request comment/);
    }
  });

  it('the tools step is the first step, has no condition and holds no token', () => {
    expect(steps[0]?.id).toBe('tools');
    expect(toolsStep?.if).toBeUndefined();
    expect(Object.keys(toolsStep?.env ?? {}).some((key) => /TOKEN/i.test(key))).toBe(false);
    expect(toolsStep?.env?.GATE_PREFIX).toBe('${{ runner.temp }}/conductor-gates');
  });

  function runToolsStep(
    pathDirs: string[],
    prefix: string,
    cwd?: string
  ): { status: number | null; outputs: string } {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-tools-step-'));
    try {
      const githubOutput = path.join(dir, 'github-output.txt');
      writeFileSync(githubOutput, '');
      // bash by absolute path: the PATH handed to the script below holds only
      // the test's own tool directories.
      const result = spawnSync('/bin/bash', ['-c', toolsScript], {
        encoding: 'utf8',
        ...(cwd === undefined ? {} : { cwd }),
        env: { PATH: pathDirs.join(path.delimiter), GATE_PREFIX: prefix, GITHUB_OUTPUT: githubOutput },
      });
      return { status: result.status, outputs: readFileSync(githubOutput, 'utf8') };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function makeTools(dir: string, names: string[]): string {
    mkdirSync(dir, { recursive: true });
    for (const name of names) {
      writeFileSync(path.join(dir, name), '#!/bin/sh\nexit 0\n');
      chmodSync(path.join(dir, name), 0o755);
    }
    return dir;
  }

  it('resolves node and gh to absolute paths, skipping any under the gate prefix', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-tools-'));
    try {
      const prefix = path.join(dir, 'conductor-gates');
      const prefixBin = makeTools(path.join(prefix, 'bin'), ['node', 'gh']);
      const system = makeTools(path.join(dir, 'system'), ['node', 'gh']);
      // Only these two directories: the script uses shell builtins alone,
      // and a runner image with its own gh in /usr/bin must not decide this.
      const run = runToolsStep([prefixBin, system], prefix);
      expect(run.status).toBe(0);
      expect(run.outputs).toContain(`node=${path.join(system, 'node')}\n`);
      expect(run.outputs).toContain(`gh=${path.join(system, 'gh')}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('publishes an empty value, and still exits 0, when a tool is not found outside the prefix', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-tools-'));
    try {
      const prefix = path.join(dir, 'conductor-gates');
      const prefixBin = makeTools(path.join(prefix, 'bin'), ['node', 'gh']);
      const system = makeTools(path.join(dir, 'system'), ['node']);
      const run = runToolsStep([prefixBin, system], prefix);
      expect(run.status).toBe(0);
      expect(run.outputs).toContain(`node=${path.join(system, 'node')}\n`);
      expect(run.outputs).toContain('gh=\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never publishes a relative path, which the post step would resolve against its own directory', () => {
    // A relative PATH entry makes `type -P` answer with a relative path. The
    // post step runs from the runner temp, so "rel/node" there would name
    // whatever sits at that spot, not what was found here. Only an absolute
    // hit is taken; the first absolute one wins.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-tools-'));
    try {
      const prefix = path.join(dir, 'conductor-gates');
      makeTools(path.join(dir, 'rel'), ['node', 'gh']);
      const system = makeTools(path.join(dir, 'system'), ['node']);
      const run = runToolsStep(['rel', system], prefix, dir);
      expect(run.status).toBe(0);
      expect(run.outputs).toContain(`node=${path.join(system, 'node')}\n`);
      expect(run.outputs).toContain('gh=\n');
      expect(run.outputs).not.toMatch(/=rel\//);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * MB1: the step that runs conductor must not hold a token. Before the split
 * the comment step carried GH_TOKEN for its whole run and, on the fallback
 * path, ran conductor (and so every gate) with it in the environment.
 */
describe('action.yml: the render step is tokenless and the post step is the only other token holder (MB1)', () => {
  const holdsToken = (step: (typeof steps)[number]): boolean =>
    Object.entries(step.env ?? {}).some(
      ([key, value]) =>
        /TOKEN/i.test(key) || /github\.token|secrets\./.test(String(value))
    );

  it('exactly two steps have a token in their env: fetch-base and pr-post', () => {
    expect(steps.filter(holdsToken).map((step) => step.id)).toEqual(['fetch-base', 'pr-post']);
  });

  it('a token expression is detected whatever the env key is called', () => {
    expect(holdsToken({ env: { INNOCENT: '${{ secrets.ANYTHING }}' } } as (typeof steps)[number])).toBe(true);
    expect(holdsToken({ env: { X: '${{ github.token }}' } } as (typeof steps)[number])).toBe(true);
    expect(holdsToken({ env: { X: 'plain' } } as (typeof steps)[number])).toBe(false);
  });

  it('the caller caveat is stated where the absolute claim is made', () => {
    const caveat = /job-level GH_TOKEN or GITHUB_TOKEN/;
    expect(actionYmlText.match(new RegExp(caveat.source, 'g'))?.length).toBeGreaterThanOrEqual(2);
    expect(readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8')).toMatch(/job-level `GH_TOKEN`/);
  });

  it('every update-ref delete in the fetch step uses --no-deref', () => {
    const deletes = actionYmlText.match(/git update-ref [^\n]*-d refs\/conductor\/trust-base/g) ?? [];
    expect(deletes.length).toBeGreaterThanOrEqual(3);
    for (const line of deletes) {
      expect(line).toContain('--no-deref');
    }
  });

  it('the post step runs from the runner temp, so gh never runs inside the checkout', () => {
    const post = steps.find((step) => step.id === 'pr-post');
    expect(post?.['working-directory']).toBe('${{ runner.temp }}');
  });

  it('the render step has no token-like key, no github.token or secrets expression, and no GH_TOKEN in its script', () => {
    expect(prCommentStep).toBeDefined();
    for (const [key, value] of Object.entries(prCommentStep?.env ?? {})) {
      expect(key).not.toMatch(/TOKEN/i);
      expect(String(value)).not.toMatch(/github\.token|secrets\./);
    }
    expect(prCommentScript).not.toMatch(/GH_TOKEN|GITHUB_TOKEN/);
  });

  it('the post step runs nothing but the poster: no conductor, no render', () => {
    expect(postScript).not.toContain('CONDUCTOR_BIN');
    expect(postScript).not.toMatch(/conductor-gates/);
    expect(Object.keys(stepEnv('pr-post'))).not.toContain('CONDUCTOR_BIN');
  });

  it('on the fallback path conductor runs with NO GH_TOKEN and no token of any kind in its environment', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' });
    expect(run.status).toBe(0);
    expect(run.conductorRan).toBe(true);
    expect(run.conductorEnv).not.toMatch(/TOKEN/);
    expect(run.conductorEnv).not.toContain(POST_TOKEN);
    expect(run.conductorEnv).not.toMatch(/GH_TOKEN/);
  });

  it('the post step gets the token, and the poster is the process that sees it', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' }, { textReportBody: 'conductor 9.9.9\nverdict-token: pass\n' });
    expect(run.posted).toBe(true);
    expect(run.postEnv).toContain(`GH_TOKEN=${POST_TOKEN}`);
  });

  it('the posted comment body is unchanged on the fallback path: the render run\'s own output, by file path', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' });
    expect(run.reportBody).toBe('FALLBACK-RENDER\n');
    expect(run.nodeArgv).toEqual([
      '/action/scripts/pr-comment.mjs',
      '--report',
      expect.any(String),
      '--pr',
      '42',
      '--repo',
      'acme/widgets',
      '--gh',
      '/resolved/before/install/gh',
    ]);
  });

  it('the posted comment body is unchanged on the normal path: the gates step\'s report, byte for byte', () => {
    const body = 'conductor 9.9.9\nverdict-token: blocked (2)\nrest\n';
    const run = runPrCommentScript({ VERIFICATION_OK: 'true' }, { textReportBody: body });
    expect(run.reportBody).toBe(body);
    expect(run.conductorRan).toBe(false);
  });

  it('the caller\'s OIDC request variables never reach conductor on the fallback path (N6)', () => {
    const conductorEnvDump = (run: ReturnType<typeof runPrCommentScript>): string => run.conductorEnv;
    const run = runPrCommentScript({
      VERIFICATION_OK: 'true',
      REPORT_FALLBACK: 'true',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/req',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-secret',
    });
    expect(run.conductorRan).toBe(true);
    expect(conductorEnvDump(run)).not.toContain('ACTIONS_ID_TOKEN_REQUEST');
    expect(conductorEnvDump(run)).not.toContain('oidc-request-secret');
  });
});

describe('action.yml: the render step and the preview', () => {
  it('never passes --preview from the render step, so the fallback run has the preview off', () => {
    expect(prCommentScript).not.toContain('--preview');
    expect(stepEnv('pr-render').PREVIEW).toBeUndefined();
  });
});

describe('action.yml: the pr-comment step mirrors --advisory', () => {
  // The comment step re-runs the umbrella purely to render text, so its
  // rendered verdict has to say the same thing the gates step's own exit
  // code says. Without this, --advisory would map the job's exit code to 0
  // while the sticky comment still read "exit 1", the same class of
  // contract this file's "mirrors the gates step's own pull-request-mode
  // derivation exactly" test already guards for --base/--trust-base/--spec.

  it('reads the advisory input from the environment, not by expanding it into the script', () => {
    expect(stepEnv('pr-render').ADVISORY).toBe('${{ inputs.advisory }}');
    expect(prCommentScript).not.toMatch(/\$\{\{\s*inputs\.advisory/);
  });

  it('mirrors the gates step\'s own advisory wiring, spelled the same way', () => {
    const gatesScript = steps.find((step) => step.id === 'gates')?.run ?? '';
    expect(gatesScript).toContain('if [ "${ADVISORY:-}" = "true" ]');
    expect(prCommentScript).toContain('if [ "${ADVISORY:-}" = "true" ]');
  });

  it(
    'adds --advisory to the render run only when the input is exactly "true", proven by running the step',
    () => {
      // Mutation proof: dropping the guard around `ARGS+=(--advisory)` in the
      // pr-comment step (always appending it, or never appending it) turns
      // one of these two red without touching the other. Changing the
      // comparison to `!= "false"`, or to an alternation like
      // `= "true" || = "yes"`, would pass both of these unchanged; see the
      // near-miss test below for what actually catches that.
      // VERIFICATION_OK is set so the render run actually happens; see the
      // verification-branch tests above, which prove the render is skipped
      // otherwise.
      // REPORT_FALLBACK: this is the render run an old conductor still gets;
      // when the gates step wrote the report there is no render run to pass
      // --advisory to (the gates step's own copy of the flag decided it).
      const on = runPrCommentScript({
        VERIFICATION_OK: 'true',
        REPORT_FALLBACK: 'true',
        ADVISORY: 'true',
      });
      expect(on.status).toBe(0);
      expect(on.conductorRan).toBe(true);
      expect(on.conductorArgv).toContain('--advisory');

      const off = runPrCommentScript({
        VERIFICATION_OK: 'true',
        REPORT_FALLBACK: 'true',
        ADVISORY: 'false',
      });
      expect(off.status).toBe(0);
      expect(off.conductorRan).toBe(true);
      expect(off.conductorArgv).not.toContain('--advisory');
    }
  );

  it(
    'never adds --advisory to the render run for a near-miss value: wrong case, a truthy-looking word, "1", or empty',
    () => {
      // The actual mutation this exercise caught in review: changing the
      // pr-comment step's guard from `[ "${ADVISORY:-}" = "true" ]` to
      // `[ "${ADVISORY:-}" != "false" ]` (or to `= "true" || = "yes"`) left
      // the test above fully green, because it only ever drove 'true' and
      // 'false'.
      for (const value of ['TRUE', 'yes', '1', '']) {
        const result = runPrCommentScript({
          VERIFICATION_OK: 'true',
          REPORT_FALLBACK: 'true',
          ADVISORY: value,
        });
        expect([value, result.status]).toEqual([value, 0]);
        expect([value, result.conductorRan]).toEqual([value, true]);
        expect([value, result.conductorArgv.includes('--advisory')]).toEqual([value, false]);
      }
    }
  );
});

describe('action.yml: pr-comment-marker input', () => {
  it('exists and defaults to empty, so an existing consumer sees no behaviour change', () => {
    expect(action.inputs?.['pr-comment-marker']).toBeDefined();
    expect(action.inputs?.['pr-comment-marker']?.default).toBe('');
  });

  it('is read into the pr-comment step as PR_COMMENT_MARKER, not expanded into the script', () => {
    expect(stepEnv('pr-post').PR_COMMENT_MARKER).toBe('${{ inputs.pr-comment-marker }}');
    expect(postScript).not.toMatch(/\$\{\{\s*inputs\.pr-comment-marker/);
  });

  it('flows through to the CLI as --marker when the input is set, proven by actually running the step', () => {
    // Two runs of the real step's own bash script rather than assertions
    // about its text: this is what proves the input reaches the CLI's argv
    // rather than sitting in an env var nothing reads.
    const withMarker = runPrCommentScript({ PR_COMMENT_MARKER: 'conductor-report: subdir-a' });
    expect(withMarker.status).toBe(0);
    const markerIndex = withMarker.nodeArgv.indexOf('--marker');
    expect(markerIndex).toBeGreaterThan(-1);
    expect(withMarker.nodeArgv[markerIndex + 1]).toBe('conductor-report: subdir-a');
  });

  it('adds no --marker flag when the input is left empty, so the CLI keeps its own built-in default', () => {
    const withoutMarker = runPrCommentScript({ PR_COMMENT_MARKER: '' });
    expect(withoutMarker.status).toBe(0);
    expect(withoutMarker.nodeArgv).not.toContain('--marker');
  });
});

describe('action.yml: the pr-comment step is fail-safe around mktemp', () => {
  it('warns and exits 0, never failing the job, when the temp file cannot be created', () => {
    // REPORT_FILE="$(mktemp)" runs under `set -eu` before any `|| true` in
    // this step. Left unguarded, a mktemp failure aborts the whole step
    // non-zero -- and since the gates step above may already have passed,
    // that would flip an otherwise-passing job to failed over a step that
    // exists purely to post an advisory comment. Proven by making mktemp
    // actually fail, not by reading the guard and trusting it is reachable.
    const result = runPrCommentScript({}, { mktempFails: true });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/::warning::/);
    expect(result.stdout.toLowerCase()).toMatch(/temporary file|mktemp/);
    // The gates verdict is independent of this step either way, but a
    // mktemp failure should also mean the comment step never reaches the
    // point of invoking node at all.
    expect(result.nodeArgv).toEqual([]);
  });
});

describe('README documents the pr-comment input', () => {
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  it('names the input, the required permission, and the fork no-op', () => {
    expect(readme).toMatch(/pr-comment/);
    expect(readme).toMatch(/pull-requests:\s*write/);
    expect(readme.toLowerCase()).toMatch(/fork/);
  });
});

describe('README documents the advisory recipe without continue-on-error', () => {
  // The section's own two headings bound the whole section, which is where
  // the sticky-comment and permissions guidance lives. The recipe itself,
  // the thing a reader actually copy-pastes, is the narrower span between
  // the fenced code block's own start and end markers, ```yaml and the
  // matching closing ```: the prose around it explains, in the two required
  // sentences, why an EARLIER recipe carried continue-on-error and this one
  // does not, and that explanation necessarily names the term it is
  // contrasting against. The recipe's own YAML is where the term must
  // actually be absent.
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const sectionStart = readme.indexOf('### Running the gates as an advisory check');
  const sectionEnd = readme.indexOf('### Adopting conductor');
  const section = readme.slice(sectionStart, sectionEnd);
  const recipeStart = section.indexOf('```yaml');
  const recipeEnd = section.indexOf('```', recipeStart + '```yaml'.length) + '```'.length;
  const recipe = section.slice(recipeStart, recipeEnd);

  it('finds the section and the recipe inside it', () => {
    expect(sectionStart).toBeGreaterThan(-1);
    expect(sectionEnd).toBeGreaterThan(sectionStart);
    expect(recipeStart).toBeGreaterThan(-1);
    expect(recipeEnd).toBeGreaterThan(recipeStart);
  });

  it('explains why in two sentences naming both the flag and the failure it replaces', () => {
    // The two required sentences: findings never fail the job under
    // advisory: true, but a gate that could not run still does, so a
    // crashed install or a missing policy still shows red. This is the one
    // place in the section prose (outside the recipe itself) that is allowed
    // to name continue-on-error, because it is explaining what the recipe no
    // longer uses and why.
    const prose = section.slice(0, recipeStart);
    expect(prose).toMatch(/advisory:\s*true/);
    expect(prose.toLowerCase()).toMatch(/never fail/);
    expect(prose.toLowerCase()).toMatch(/could not run/);
    expect(prose).toMatch(/continue-on-error/);
  });

  it('uses advisory: true, keeps timeout-minutes, and never continue-on-error in the recipe itself', () => {
    // Mutation proof: restoring any one `continue-on-error: true` line inside
    // the fenced recipe (as the pre-advisory recipe had on every step) turns
    // the negative assertion red on its own; removing `advisory: true` or
    // `timeout-minutes` from the recipe turns the matching positive
    // assertion red without touching the others.
    expect(recipe).toMatch(/advisory:\s*true/);
    expect(recipe).toMatch(/timeout-minutes/);
    expect(recipe).not.toMatch(/continue-on-error/);
  });

  it('keeps the sticky-comment and permissions guidance the old recipe carried', () => {
    expect(section).toMatch(/pr-comment:\s*true/);
    expect(section).toMatch(/pull-requests:\s*write/);
  });
});

describe('action.yml: the fallback render run and --adoption-proposal (issue 101)', () => {
  // The render step's second run follows the gates step: it passes the flag
  // exactly when that step published that it did, and decides nothing itself.
  const FALLBACK = { VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' };
  // Everything the gates step's own rule reads, all of it saying yes.
  const LOOKS_LIKE_AN_ADOPTION = {
    GITHUB_BASE_REF: 'main',
    DEFAULT_BRANCH: 'main',
    GITHUB_EVENT_NAME: 'pull_request',
    TRUST_BASE: '',
  };

  it('passes the flag when the gates step published that it did', () => {
    const run = runPrCommentScript({ ...FALLBACK, ADOPTION_PROPOSAL: 'true' });
    expect(run.conductorRan).toBe(true);
    expect(run.conductorArgv).toContain('--adoption-proposal');
  });

  it('does not pass it when the gates step did not, whatever else is true of the run', () => {
    const notPublished: Array<Record<string, string>> = [
      {},
      { ADOPTION_PROPOSAL: '' },
      { ADOPTION_PROPOSAL: 'false' },
      { ADOPTION_PROPOSAL: '1' },
    ];
    for (const published of notPublished) {
      const run = runPrCommentScript({ ...FALLBACK, ...LOOKS_LIKE_AN_ADOPTION, ...published });
      expect(run.conductorRan).toBe(true);
      expect(run.conductorArgv).not.toContain('--adoption-proposal');
      // And it never asks conductor for its help to decide for itself.
      expect(run.conductorArgv).not.toContain('--help');
    }
  });

  it('never runs conductor for the flag when the gates step wrote the report itself', () => {
    const run = runPrCommentScript(
      { VERIFICATION_OK: 'true', ADOPTION_PROPOSAL: 'true' },
      { textReportBody: 'conductor 9.9.9\nverdict-token: pass\n' }
    );
    expect(run.conductorRan).toBe(false);
  });
});

describe('action.yml: the fallback render run reads no replace ref', () => {
  it('on the fallback path conductor runs with replacement off, as in the gates step', () => {
    const run = runPrCommentScript({ VERIFICATION_OK: 'true', REPORT_FALLBACK: 'true' });
    expect(run.conductorRan).toBe(true);
    expect(run.conductorEnv).toMatch(/^GIT_NO_REPLACE_OBJECTS=1$/m);
  });
});
