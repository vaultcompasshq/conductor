#!/usr/bin/env node
// The CLI the gates step in action.yml runs to put the summary at the top of
// the step summary:
//
//   "$NODE_BIN" "$ACTION_PATH/scripts/step-summary.mjs" --report <file> \
//     [--commit <sha>] [--merge-of <sha>] [--shallow-merge]
//
// It prints the lines buildSummary (scripts/lib/summary.mjs) renders, the
// same lines the pull request comment carries, to stdout, and the gates step
// appends them to GITHUB_STEP_SUMMARY above the text it has always written.
// A report it cannot read into a summary prints the one line that says no
// summary was built. A report with no head block (the Action's own
// could-not-run notes), or none at all (the gates step deletes a report
// whose token line fails its check), prints nothing: the step summary is
// then what it was before the summary existed. It exits 0 whatever happens: the gates step's
// exit status is conductor's own, and nothing here can change it.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SUMMARY_UNBUILT, buildSummary } from './lib/summary.mjs';

/** `--report <file> [--commit <sha>] [--merge-of <sha>] [--shallow-merge]`. */
export function parseArgs(argv) {
  const opts = { report: null, commit: undefined, mergeOf: undefined, shallowMerge: false };
  const names = { '--report': 'report', '--commit': 'commit', '--merge-of': 'mergeOf' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--shallow-merge') {
      opts.shallowMerge = true;
      continue;
    }
    const name = names[argv[i]];
    if (name !== undefined) {
      opts[name] = argv[i + 1] ?? null;
      i += 1;
    }
  }
  return opts;
}

function main() {
  const { report, commit, mergeOf, shallowMerge } = parseArgs(process.argv.slice(2));
  let text = null;
  try {
    text = report === null ? null : readFileSync(report, 'utf8');
  } catch {
    text = null;
  }
  const lines = text === null ? [] : buildSummary(text, { commit, mergeOf, shallowMerge, surface: 'step-summary' }).lines;
  if (lines.length > 0) {
    process.stdout.write(`${lines.join('\n')}\n`);
  }
}

function isMainModule() {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return (
      pathToFileURL(process.argv[1]).href === new URL(import.meta.url).href ||
      fileURLToPath(import.meta.url) === process.argv[1]
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    main();
  } catch {
    process.stdout.write(`${SUMMARY_UNBUILT}\n`);
  }
}
