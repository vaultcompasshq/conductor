#!/usr/bin/env node
// The CLI wrapper `action.yml`'s pull-request-comment step invokes:
//
//   "$NODE_BIN" "$ACTION_PATH/scripts/pr-comment.mjs" \
//     --report <file> --pr <number> --repo <owner/repo> --gh "$GH_BIN" \
//     [--commit <sha>] [--merge-of <sha>] [--shallow-merge]
//
// NODE_BIN and GH_BIN are absolute paths the action resolved in its first
// step, before any gate package was installed.
//
// It reads conductor's own text report off disk and hands it to
// `postReport` (scripts/lib/pr-comment.mjs) to post or update as a sticky
// pull request comment, with the summary above it (scripts/lib/summary.mjs,
// the same code the step summary is rendered by). The two commit ids, and
// --shallow-merge (the judged commit is the merge GitHub made for the pull
// request, with no second parent to read), are for the summary's one line
// about which commit was judged; each id is used only when it is a full
// commit id.
//
// NOTHING HERE MAY EXIT NON-ZERO OR THROW UNCAUGHT. This step is opt-in and
// advisory: a comment that fails to post -- a fork pull_request's read-only
// GITHUB_TOKEN is the expected case, but a missing flag or an unreadable
// report file are treated the same way -- prints a `::warning::` line and
// exits 0. The gate's own pass/fail is decided entirely by the "Run the
// gates" step earlier in action.yml; this file cannot see that verdict and
// must not be able to affect it either.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildCommentBody, postReport } from './lib/pr-comment.mjs';
import { composeCommentBody } from './lib/summary.mjs';

/**
 * `--report <file> --pr <number> --repo <owner/repo> [--marker <text>] [--gh <path>]
 * [--commit <sha>] [--merge-of <sha>] [--shallow-merge]`.
 */
export function parseArgs(argv) {
  const opts = {
    report: null,
    pr: null,
    repo: null,
    marker: undefined,
    gh: undefined,
    commit: undefined,
    mergeOf: undefined,
    shallowMerge: false,
  };
  const ids = { '--commit': 'commit', '--merge-of': 'mergeOf' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--report') {
      opts.report = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--pr') {
      opts.pr = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--repo') {
      opts.repo = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--marker') {
      opts.marker = argv[i + 1];
      i += 1;
    } else if (arg === '--gh') {
      opts.gh = argv[i + 1];
      i += 1;
    } else if (arg === '--shallow-merge') {
      opts.shallowMerge = true;
    } else if (ids[arg] !== undefined) {
      opts[ids[arg]] = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

/**
 * The one seam that reaches the network: a `gh` argument vector in,
 * `{ stdout }` out, or a throw carrying `gh`'s own stderr. `gh` reads its
 * token from the `GH_TOKEN` (or `GITHUB_TOKEN`) environment variable itself,
 * so nothing here has to pass it on the command line.
 *
 * Exported so scripts/tests/pr-comment-smoke.test.mjs can drive a real `gh`
 * binary through this exact seam. The unit test suite (pr-comment.test.mjs,
 * pr-comment-cli.test.mjs) replaces `gh` with a shim that cannot tell
 * `-f` from `-F`: both take a `key=value` string and neither shim reads the
 * `@file` form, so a regression from -F back to -f would pass every offline
 * test while breaking against a real `gh`. The smoke test is what actually
 * exercises the real binary's own file-read behavior.
 *
 * `ghBin` is the program to run. The action always passes an absolute path,
 * resolved in its first step before any gate package was installed (audit
 * finding F1), so a package that failed verification but linked a bin named
 * gh is never the one run with the token. Run by hand without --gh, it is
 * resolved by name as before.
 */
export function ghRun(argv, ghBin = 'gh') {
  const result = spawnSync(ghBin, argv, { encoding: 'utf8' });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim() || `gh exited with status ${result.status}`;
    throw new Error(detail);
  }
  return { stdout: result.stdout ?? '' };
}

function warn(message) {
  // GitHub Actions reads `::warning::` annotations from stdout, the same
  // convention every other diagnostic in this action's steps follows.
  process.stdout.write(`::warning::${message}\n`);
}

function main() {
  const { report, pr, repo, marker, gh, commit, mergeOf, shallowMerge } = parseArgs(process.argv.slice(2));

  if (!report || !pr || !repo) {
    warn(
      'conductor: the pr-comment step is missing --report, --pr or --repo; skipping the pull ' +
        'request comment. The gate\'s own verdict is unaffected.',
    );
    return;
  }

  let reportText;
  try {
    reportText = readFileSync(report, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    warn(
      'conductor: could not read the report file to post as a pull request comment ' +
        `(${detail}). The gate's own verdict is unaffected.`,
    );
    return;
  }

  // An empty report is never posted as if it were a result. This is how the
  // 2026-09-22 incident reached the pull request: the step's render run had
  // failed, nothing was written, and an empty file was posted as though it
  // were a verdict.
  //
  // The action writes a note of its own for the failures it branches on
  // before this point. This is still reached: when the installed conductor
  // fails its help request, the render step takes its fallback run, and a
  // conductor that cannot start, or dies before writing, leaves the report
  // file empty under that run's `|| true`.
  if (reportText.trim() === '') {
    reportText =
      'conductor: the gate could not produce a report for this pull request, so ' +
      'nothing here is a verdict. The reason is in the job log.';
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'conductor-pr-comment-'));
  const writeBodyFile = (body) => {
    const file = path.join(tmpDir, 'comment-body.md');
    writeFileSync(file, body, 'utf8');
    return file;
  };

  const run = (argv) => ghRun(argv, gh === undefined || gh === '' ? 'gh' : gh);
  const buildBody = (text, bodyMarker) =>
    composeCommentBody(text, bodyMarker, { commit, mergeOf, shallowMerge }, buildCommentBody);
  const result = postReport({ run, repo, pr, reportText, marker, writeBodyFile, buildBody });
  if (!result.posted) {
    warn(result.warning);
  }
}

// realpath both sides before comparing: on macOS the OS temp dir (and other
// mount points) resolve through a symlink, so a naive string comparison
// between import.meta.url and process.argv[1] can disagree and skip main()
// on a machine where nothing is actually wrong. The same device
// check-public-hygiene.mjs uses.
function isMainModule() {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return pathToFileURL(process.argv[1]).href === new URL(import.meta.url).href
      || fileURLToPath(import.meta.url) === process.argv[1];
  } catch {
    return false;
  }
}

if (isMainModule()) {
  // The outermost safety net: whatever went wrong, this process exits 0.
  // A posting failure is handled inside main() itself and already prints its
  // own warning; this only catches something main() did not anticipate.
  try {
    main();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    warn(
      `conductor: the pull request comment step failed unexpectedly (${detail}). The gate's ` +
        "own verdict is unaffected.",
    );
  }
}
