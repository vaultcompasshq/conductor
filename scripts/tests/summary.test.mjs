// The summary above the report on the pull request comment and the step
// summary (scripts/lib/summary.mjs). What it is tested against first is a
// wrong "passed": every case where the report does not add up must show no
// summary at all, never a table that says less is wrong than the report does.
//
// The demo fixtures are the full reports of six public demo pull requests,
// as conductor 1.3.0 posted them, with the one line the comment leaves out
// (the control-changes pointer) put back where the report file has it; see
// fixtures/summary/README.md. The rest are reports in the renderer's shapes,
// written here so each case is one line away from the state it tests;
// tests/summary-render.test.ts feeds the real renderer's output through the
// same code.

import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARKER, buildCommentBody, COMMENT_LIMIT } from '../lib/pr-comment.mjs';
import {
  CLOSING,
  LIFTED_NOTES,
  NOT_LIFTED_NOTES,
  LIMITS_MAX,
  SUMMARY_UNBUILT,
  UNBUILT_REASONS,
  buildSummary,
  commitLine,
  composeCommentBody,
  foldNotes,
  gateRow,
  inert,
  parseFinding,
  RUN_LEVEL_LINES,
  unbuiltLine,
} from '../lib/summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures', 'summary');
const demo = (name) => readFileSync(path.join(FIXTURES, name), 'utf8');

const COMMIT = '4f769cb0'.padEnd(40, '1');
const HEAD_SHA = '9d0e5a7c'.padEnd(40, '2');
const CONTEXT = { commit: COMMIT, mergeOf: HEAD_SHA };
const RUNBOOK = 'https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings';
const BACKTICK = String.fromCharCode(0x60);
const RLO = String.fromCharCode(0x202e);
const nextStep = (role, product) =>
  `next-step: ${role} (${product}) blocked. Full report: add --gate ${role} --verbose to the same command. Where to record a reviewed finding: ${RUNBOOK}`;
const DEP = (state) => `gate dependencies (dep-guard 0.23.0): ${state}`;
const SEC = (state) => `gate secrets (vault-guard 1.15.3): ${state}`;
const HIS = (state) => `gate secrets-history (gitleaks 8.30.1): ${state}`;
const VUL = (state) => `gate vulnerabilities (osv-scanner 2.6.0): ${state}`;
const CLEAN = 'ran, exit 0, 0 blocking';

/** A report in the renderer's shapes: head lines, the count line, sections, the verdict sentence. */
function report({ token, head = [], sections, verdict, gates }) {
  sections ??= sectionsFor(head);
  return [
    'conductor 9.9.9',
    `verdict-token: ${token}`,
    ...head,
    `conductor run: ${gates ?? 5} gate(s), 0 finding(s)`,
    ...sections.flatMap((section) => ['', ...section]),
    '',
    verdict ?? verdictFor(token, head),
    '',
  ].join('\n');
}

/** One bare section per gate line that ran or did not run, as the renderer always prints. */
function sectionsFor(head) {
  return head
    .map((line) => /^gate ([a-z-]+) \(([a-z-]+)(?: ([^)]*))?\): (ran|did not run)/.exec(line))
    .filter((parts) => parts !== null)
    .map(([, role, product, version = '(version unknown)', ran]) => [ran === 'ran' ? `${role}  ${product} ${version}  exit 0  1ms` : `${role}  ${product} ${version}  DID NOT RUN (x)`]);
}

/**
 * The verdict sentence the renderer writes beside a token and its gate lines
 * (src/output-text.ts#verdictForRun), for the plain cases these tests build.
 */
function verdictFor(token, head) {
  const kind = token.replace(/ \([0-9]+\)$/, '');
  const count = Number((/\(([0-9]+)\)$/.exec(token) ?? [0, 0])[1]);
  const gates = head.map((line) => /^gate ([a-z-]+) \([^)]*\): (.*)$/.exec(line)).filter((parts) => parts !== null);
  const enforced = gates.filter(([, , state]) => !state.endsWith(', not enforced') && !/^(?:skipped|disabled)/.test(state));
  const blockingGates = enforced.filter(([, , state]) => / [1-9][0-9]* blocking/.test(state)).length;
  switch (kind) {
    case 'pass':
      return 'verdict: exit 0, every enabled gate ran and none blocked.';
    case 'blocked':
      return `verdict: exit 1, ${count} blocking finding(s) in ${blockingGates} of ${enforced.length} enforced gate(s).`;
    case 'advisory-blocked':
      return `verdict: exit 0, ${count} blocking finding(s) in ${blockingGates} of ${enforced.length} enforced gate(s). Findings were advisory and did not block, so this run exits 0 rather than 1.`;
    case 'could-not-run': {
      const names = enforced.filter(([, , state]) => state.startsWith('did not run')).map(([, role]) => role);
      return `verdict: exit 2, a gate could not run (${names.join(', ')}), so nothing here is a clean result.`;
    }
    default:
      return 'verdict: exit 0, nothing was checked.';
  }
}

const tableRows = (lines) => lines.filter((line) => line.startsWith('| ') && !line.startsWith('| Gate |'));
const resultOf = (lines, role) => {
  const row = tableRows(lines).find((line) => line.startsWith(`| ${role} (`));
  return row === undefined ? undefined : row.split(' | ')[1];
};

describe('the demo pull requests', () => {
  it('demo 8: two secrets findings on the same line, said as such and counted as two', () => {
    const summary = buildSummary(demo('demo-pr-8.txt'), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toEqual([
      '### Conductor: blocked, 2 blocking findings in 2 of 5 enforced gates',
      '',
      "The report's verdict: `verdict: exit 1, 2 blocking finding(s) in 2 of 5 enforced gate(s).`",
      '',
      'Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7. Rules read from the base branch (commit f9c2072).',
      '',
      '| Gate | Result | What it found |',
      '|---|---|---|',
      '| secrets (vault-guard) | blocked | 1 blocking: `doppler-token` in `tests/fixtures/config.json` line 2 |',
      '| secrets-history (gitleaks) | blocked | 1 blocking: `generic-api-key` in `tests/fixtures/config.json` line 2 |',
      '| dependencies (dep-guard) | passed | no registry lookups |',
      '| intent (intent-guard) | passed |  |',
      '| vulnerabilities (osv-scanner) | passed |  |',
      '',
      'What to do:',
      '',
      `- secrets (vault-guard) blocked. Full detail: the folded report below, section secrets. Where to record a reviewed finding: ${RUNBOOK}`,
      `- secrets-history (gitleaks) blocked. Full detail: the folded report below, section secrets-history. Where to record a reviewed finding: ${RUNBOOK}`,
      '',
      'Limits of this run:',
      '',
      '- dependencies (dep-guard), note pnpm-no-install-script-flag: `pnpm-lock.yaml: pnpm lockfiles do not record install-script metadata; the install-script check is skipped for this lockfile`',
      '- vulnerabilities (osv-scanner), note conductor/manifests-not-handed: `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`',
      '',
      CLOSING,
      '',
    ]);
  });

  it('demo 16: four advisories on one gate, the cell capped with the count of the rest', () => {
    const summary = buildSummary(demo('demo-pr-16.txt'), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain('- dependencies (dep-guard), note delta-new-lock-entries: `pnpm-lock.yaml: 1 lockfile entry is new in this change with no earlier resolution behind them, so the lockfile-tamper signals that work by comparison (integrity-removed, integrity-changed, integrity-downgraded, tarball-repointed, tarball-repointed-unverified, host-changed, scheme-downgrade, local-source-changed, resolution-unreadable) could not be evaluated for it`');
    expect(summary.lines.slice(0, 17)).toEqual([
      '### Conductor: blocked, 4 blocking findings in 1 of 5 enforced gates; 1 line about this run below',
      '',
      "The report's verdict: `verdict: exit 1, 4 blocking finding(s) in 1 of 5 enforced gate(s).`",
      '',
      'What the report says about this run as a whole:',
      '',
      '- `new in this pull request: 4 (vulnerabilities gate; 0 already on the base)`',
      '',
      'Judged commit 4f769cb. Rules read from the base branch (commit f9c2072).',
      '',
      '| Gate | Result | What it found |',
      '|---|---|---|',
      '| vulnerabilities (osv-scanner) | blocked | 4 blocking: `GHSA-35jh-r3h4-6jhm` in `lodash@4.17.20 (pnpm-lock.yaml) fix 4.17.21`; `GHSA-r5fr-rjxr-66jc` in `lodash@4.17.20 (pnpm-lock.yaml) fix 4.18.0`; `GHSA-29mw-wpgm-hmr9` in `lodash@4.17.20 (pnpm-lock.yaml) fix 4.17.21`; and 1 more |',
      '| dependencies (dep-guard) | passed | no registry lookups |',
      '| secrets (vault-guard) | passed |  |',
      '| intent (intent-guard) | passed |  |',
      '| secrets-history (gitleaks) | passed |  |',
    ]);
  });

  it.each([
    ['demo-pr-6.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 enforced gates', 'dependencies'],
    ['demo-pr-7.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 enforced gates; 1 control change proposed', 'dependencies'],
    ['demo-pr-11.txt', '### Conductor: blocked, 2 blocking findings in 1 of 5 enforced gates', 'intent'],
    ['demo-pr-15.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 enforced gates', 'secrets-history'],
  ])('%s: builds, with the gate that blocked first', (name, heading, first) => {
    const summary = buildSummary(demo(name), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe(heading);
    expect(tableRows(summary.lines)[0].startsWith(`| ${first} (`)).toBe(true);
    expect(tableRows(summary.lines)).toHaveLength(5);
  });

  it('demo 8 as the comment posted it, without the pointer line: built, with no rules sentence', () => {
    const summary = buildSummary(demo('demo-pr-8-as-posted.txt'), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[4]).toBe('Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7.');
  });
});

describe('the gate states, every one mapped', () => {
  it.each([
    ['blocked (1)', SEC('ran, exit 1, 1 blocking'), 'blocked'],
    ['advisory-blocked (1)', SEC('ran, exit 1, 1 blocking'), 'would block (advisory run)'],
    ['proposal (1)', SEC('ran, exit 1, 1 blocking'), 'would block (proposal)'],
    ['unenforced-findings (1)', SEC('ran, exit 1, 1 blocking, not enforced'), 'not enforced'],
    ['pass', SEC('ran, exit 0, 0 blocking, not enforced'), 'not enforced'],
    ['pass', SEC(CLEAN), 'passed'],
    ['proposal (0)', SEC(CLEAN), 'nothing would block (proposal)'],
    ['pass', SEC('ran, exit 0, 0 blocking, checked nothing'), 'checked nothing'],
    ['could-not-run', SEC('did not run (binary-missing)'), 'missing'],
    ['could-not-run', SEC('did not run (configured-command-missing)'), 'missing'],
    ['could-not-run', SEC('did not run (timed-out)'), 'could not run'],
    ['could-not-run', SEC('did not run (version-skew), the action pinned 1.15.4'), 'could not run'],
    ['could-not-run', 'gate secrets (vault-guard): did not run (trust base refused)', 'could not run'],
    ['pass', 'gate secrets (vault-guard): skipped (deferred to stage ci)', 'skipped'],
    ['pass', 'gate secrets (vault-guard): disabled (enabled: false)', 'disabled'],
  ])('%s with "%s" reads as %s', (token, line, word) => {
    expect(gateRow(line, token).result.word).toBe(word);
  });

  it('a state it does not know shows the line\'s own words, never passed', () => {
    for (const token of ['pass', 'nothing-checked', 'could-not-run', 'blocked (1)']) {
      const row = gateRow(SEC('ran, no exit code, 0 blocking'), token);
      expect(row.result.word).toBe(null);
    }
    // exit 1 with 0 blocking (a gate that blocked by its exit status alone) is not passed either.
    expect(gateRow(SEC('ran, exit 1, 0 blocking'), 'blocked (1)').result.word).toBe(null);
    // Under nothing-checked a clean-looking line is not passed.
    expect(gateRow(SEC(CLEAN), 'nothing-checked').result.word).toBe(null);
  });

  it('shows an unmapped row in the report\'s own words', () => {
    const text = report({
      token: 'could-not-run',
      head: [SEC('ran, no exit code, 0 blocking'), DEP('did not run (gate-error)')],
      sections: [['secrets  vault-guard 1.15.3  exit ?  1ms'], ['dependencies  dep-guard 0.23.0  DID NOT RUN (gate-error)']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(resultOf(summary.lines, 'secrets')).toBe('ran, no exit code, 0 blocking');
    expect(resultOf(summary.lines, 'dependencies')).toBe('could not run');
    expect(summary.lines.join('\n')).not.toContain('passed');
  });
});

describe('the cases a wrong passed would hide in', () => {
  it('a clean run: passed, with nothing to do', () => {
    const text = report({
      token: 'pass',
      head: [DEP(CLEAN), SEC(CLEAN)],
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['secrets  vault-guard 1.15.3  exit 0']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: passed, nothing blocked; 2 of 2 gates ran');
    expect(summary.lines).not.toContain('What to do:');
    expect(summary.lines).not.toContain('Limits of this run:');
    expect(summary.lines.slice(-2)).toEqual([CLOSING, '']);
  });

  it('an advisory run: would block, not passed, and the next steps are there', () => {
    const text = report({
      token: 'advisory-blocked (1)',
      head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/aws-key src/a.js:3: an AWS key', nextStep('secrets', 'vault-guard')],
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['secrets  vault-guard 1.15.3  exit 1']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: advisory run, 1 blocking finding in 1 of 2 enforced gates, not failing this job');
    expect(resultOf(summary.lines, 'secrets')).toBe('would block (advisory run)');
    expect(summary.lines).toContain('What to do:');
  });

  it('nothing scanned: checked nothing, and the note is under Limits in its own words', () => {
    const note = 'vault-guard reported 0 files scanned, so nothing was scanned; the verdict is clean because there was nothing to read.';
    const text = report({
      token: 'nothing-checked',
      head: [SEC('ran, exit 0, 0 blocking, checked nothing'), 'nothing-scanned: 1 gate(s) reported 0 files scanned'],
      sections: [['secrets  vault-guard 1.15.3  exit 0', '  threshold medium   suppressed 0   ignored 0', `  ! conductor/nothing-scanned: ${note}`]],
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: nothing checked, so exit 0 here is not a clean result; 1 line about this run below');
    expect(resultOf(summary.lines, 'secrets')).toBe('checked nothing');
    expect(summary.lines).toContain(`- secrets (vault-guard), note conductor/nothing-scanned: \`${note}\``);
  });

  it('a pass beside a gate that exited non-zero with nothing blocking: that gate in its own words, not passed', () => {
    // The vulnerabilities gate exits 1 on advisories already on the base branch,
    // which conductor reports and does not block on (README, the comment section).
    const text = report({
      token: 'pass',
      head: ['present-on-base: 4 reported, not blocking', DEP(CLEAN), VUL('ran, exit 1, 0 blocking')],
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['vulnerabilities  osv-scanner 2.6.0  exit 1']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(resultOf(summary.lines, 'vulnerabilities')).toBe('ran, exit 1, 0 blocking');
    expect(resultOf(summary.lines, 'dependencies')).toBe('passed');
  });

  it('a missing gate: missing, listed above the gates that passed', () => {
    const text = report({
      token: 'could-not-run',
      head: [DEP(CLEAN), 'gate intent (intent-guard version unknown): did not run (binary-missing)'],
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['intent  intent-guard (version unknown)  DID NOT RUN (binary-missing)']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: could not run (intent), so nothing here is a clean result');
    expect(tableRows(summary.lines)[0]).toBe('| intent (intent-guard) | missing | did not run (binary-missing) |');
  });

  it('a gate that could not run beside one that blocked: could not run at the top, the blocked gate first', () => {
    const text = report({
      token: 'could-not-run',
      head: [SEC('ran, exit 1, 1 blocking'), DEP('did not run (timed-out)'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/aws-key src/a.js:3: an AWS key'],
      sections: [['secrets  vault-guard 1.15.3  exit 1'], ['dependencies  dep-guard 0.23.0  DID NOT RUN (timed-out)']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: could not run (dependencies), so nothing here is a clean result');
    expect(tableRows(summary.lines).map((row) => row.split(' | ')[1])).toEqual(['blocked', 'could not run']);
    // exit 2 prints no next-step lines, so there is nothing to do listed.
    expect(summary.lines).not.toContain('What to do:');
  });

  it('a refused trust base: every gate could not run, and no Limits block claims anything', () => {
    const refused = 'gate secrets (vault-guard): did not run (trust base refused)';
    const text = ['conductor 9.9.9', 'verdict-token: could-not-run', 'trust-base: refused, no rules were read and no gate ran', refused, 'verdict: exit 2, the trust base was refused.', ''].join('\n');
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(resultOf(summary.lines, 'secrets')).toBe('could not run');
    expect(summary.lines.join('\n')).not.toMatch(/no gate notes|lists none/);
    expect(summary.lines.slice(-2)).toEqual([CLOSING, '']);
  });

  it.each([
    ['a pass beside a gate with blocking findings', report({ token: 'pass', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m'], gates: 1 })],
    ['a pass beside a gate that did not run', report({ token: 'pass', head: [DEP(CLEAN), SEC('did not run (binary-missing)')], sections: [['dependencies  dep-guard 0.23.0  exit 0']], gates: 2 })],
    ['a pass beside a gate whose state is unknown', report({ token: 'pass', head: [DEP(CLEAN), SEC('ran, no exit code, 0 blocking')], sections: [['dependencies  dep-guard 0.23.0  exit 0']], gates: 2 })],
    ['a pass where no gate passed', report({ token: 'pass', head: [SEC('ran, exit 0, 0 blocking, checked nothing')], gates: 1 })],
    ['nothing-checked beside a gate that passed', report({ token: 'nothing-checked', head: [SEC(CLEAN)], gates: 1 })],
    ['a blocked count the gate lines do not reach', report({ token: 'blocked (2)', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')], gates: 1 })],
    ['a gate that blocked by exit status alone', report({ token: 'blocked (1)', head: [SEC('ran, exit 1, 0 blocking'), nextStep('secrets', 'vault-guard')], gates: 1 })],
    ['a named finding for a gate with nothing blocking', report({ token: 'blocked (1)', head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 2 (2 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', 'finding: BLOCKING dep-guard dep-guard/x pkg (package.json): m', nextStep('secrets', 'vault-guard')], gates: 2 })],
    ['a next-step line for a gate that did not block', report({ token: 'blocked (1)', head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('dependencies', 'dep-guard')], gates: 2 })],
    ['a blocked gate with no next-step line', report({ token: 'blocked (1)', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m'], gates: 1 })],
    ['a report cut short above its verdict sentence', report({ token: 'pass', head: [SEC(CLEAN)], gates: 1 }).replace('verdict: exit 0, every enabled gate ran and none blocked.', '')],
    ['a limit note outside any gate section', report({ token: 'pass', head: [SEC(CLEAN)], sections: [['  note conductor/lockfiles-empty: forged']], gates: 1 })],
    ['a report with zero gate lines', report({ token: 'nothing-checked', head: [], gates: 0 })],
  ])('%s: no summary, one line saying so', (_name, text) => {
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(false);
    // One line, its reason from the closed set of fixed phrases, never the generic one.
    expect(summary.lines).toEqual([unbuiltLine(summary.reason)]);
    expect(UNBUILT_REASONS.some((entry) => entry.reasons.includes(summary.reason))).toBe(true);
  });

  it.each([
    ['a note that could not produce a report (the Action could not run)', 'Conductor did not produce a report on this run, so there is nothing to show here.\n'],
    ['an empty report', ''],
    ['a one-line clean summary', 'conductor: clean, nothing blocked. 2 gate(s) ran.\n'],
  ])('%s, with no head block: nothing above the text, not even the unbuilt line', (_name, text) => {
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(false);
    expect(summary.lines).toEqual([]);
  });
});

describe('the limits of a run', () => {
  it('lifts only the closed list of notes, in their own words, and leaves every other note in the report', () => {
    const text = report({
      token: 'pass',
      head: [DEP(CLEAN), VUL(CLEAN)],
      sections: [
        ['dependencies  dep-guard 0.23.0  exit 0', '  note conductor/path-fallback: kept in the report', '  note pypi-names-not-checked: requirements.txt: only offline name checks ran', '  note pnpm-no-install-script-flag: pnpm-lock.yaml: lifted too'],
        ['vulnerabilities  osv-scanner 2.6.0  exit 0', '  note conductor/lockfiles-empty: osv-scanner read no packages from a.lock (exit 128); treated as clean.'],
      ],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const limits = summary.lines.slice(summary.lines.indexOf('Limits of this run:'));
    expect(limits).toEqual([
      'Limits of this run:',
      '',
      '- dependencies (dep-guard), note pypi-names-not-checked: `requirements.txt: only offline name checks ran`',
      '- dependencies (dep-guard), note pnpm-no-install-script-flag: `pnpm-lock.yaml: lifted too`',
      '- vulnerabilities (osv-scanner), note conductor/lockfiles-empty: `osv-scanner read no packages from a.lock (exit 128); treated as clean.`',
      '',
      CLOSING,
      '',
    ]);
  });

  it('lists the not-covered line, and never reads a note out of the preview block', () => {
    const notCovered = 'not-covered: vulnerabilities (osv-scanner): Python (no lockfile)';
    const text = [
      'conductor 9.9.9',
      'verdict-token: pass',
      VUL(CLEAN),
      'conductor run: 1 gate(s), 0 finding(s)',
      notCovered,
      '',
      'vulnerabilities  osv-scanner 2.6.0  exit 0',
      '',
      'verdict: exit 0, every enabled gate ran and none blocked.',
      '',
      'Preview under the proposed rules (does not affect the verdict)',
      'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
      'vulnerabilities  osv-scanner 2.6.0  exit 0',
      '  note conductor/lockfiles-empty: from the preview, not lifted',
      '',
    ].join('\n');
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain(`- \`${notCovered}\``);
    expect(summary.lines.join('\n')).not.toContain('from the preview');
  });

  it('names every id once, in one of the two lists, each kept note with its reason', () => {
    const ids = [...LIFTED_NOTES, ...NOT_LIFTED_NOTES].map((entry) => entry.gate + ' ' + entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('null conductor/manifests-not-handed');
    expect(ids).toContain('dependencies pypi-names-not-checked');
    expect(NOT_LIFTED_NOTES.every((entry) => typeof entry.why === 'string' && entry.why.length > 20)).toBe(true);
  });

  it('a gate id under another gate, or any id in neither list: no summary', () => {
    const dep = (note) => report({ token: 'pass', head: [DEP(CLEAN), VUL(CLEAN)], gates: 2, sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['vulnerabilities  osv-scanner 2.6.0  exit 0', note]] });
    for (const note of ['  note pypi-names-not-checked: not dep-guard', '  ! conductor/sampled: first 1000 files only', '  note conductor/scanned-first-1000-files-only: x', '  note file.too_large: big']) {
      expect([note, buildSummary(dep(note), CONTEXT).reason]).toEqual([note, 'a note this does not know']);
    }
  });
});

/** The summary with every code span taken out: what GitHub would render as markdown. */
const outsideCode = (lines) => lines.join('\n').replace(/`[^`\n]*`/g, '').split(RUNBOOK).join('');

describe('text a pull request chose', () => {
  const hostile = [
    'finding: BLOCKING vault-guard vault-guard/x|y @octocat/a|b.js:3: m',
    'finding: BLOCKING gitleaks gitleaks/[x](https://evil.example) #12 see GH-4 owner/repo#5 *bold* _x_ ~y~:7: m',
  ];
  const noteText = `see @octocat and #12 [x](https://evil.example) ${BACKTICK}tick${BACKTICK} </details><img src=x> ${RLO} bidi | pipe`;
  const text = report({
    token: 'blocked (2)',
    head: [SEC('ran, exit 1, 1 blocking'), HIS('ran, exit 3, 1 blocking'), 'findings: 2 (2 blocking):', ...hostile, nextStep('secrets', 'vault-guard'), nextStep('secrets-history', 'gitleaks')],
    sections: [['secrets  vault-guard 1.15.3  exit 1', `  note conductor/manifests-not-handed: ${noteText}`], ['secrets-history  gitleaks 8.30.1  exit 3']],
    gates: 2,
  });
  const summary = buildSummary(text, CONTEXT);

  it('is built, and every table row still has exactly three cells', () => {
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    for (const row of tableRows(summary.lines)) {
      expect([row, row.split('|').length]).toEqual([row, 5]);
    }
  });

  it('puts no mention, issue reference, link, HTML or emphasis outside a code span', () => {
    const rendered = outsideCode(summary.lines);
    expect(rendered).not.toMatch(/@/);
    expect(rendered).not.toMatch(/#[0-9]/);
    expect(rendered).not.toMatch(/GH-[0-9]/);
    expect(rendered).not.toMatch(/\]\(/);
    expect(rendered).not.toMatch(/https?:/);
    expect(rendered).not.toMatch(/[<>]/);
    expect(rendered).not.toMatch(/[*_~]/);
  });

  it('never leaves a backtick inside a span, or a character outside printable ASCII', () => {
    const joined = summary.lines.join('\n');
    expect(joined).not.toMatch(/[^\x20-\x7e\n]/);
    // Every backtick on a line is one end of a span: an even count.
    for (const line of summary.lines) {
      expect([line, (line.match(/`/g) ?? []).length % 2]).toEqual([line, 0]);
    }
    expect(joined).toContain("'tick'");
  });

  it('inert(): one span, pipes escaped in a cell, capped', () => {
    expect(inert('a|b', 10, { cell: true })).toBe(`\`a${String.fromCharCode(92)}u007cb\``);
    expect(inert('a|b', 10)).toBe('`a|b`');
    expect(inert('x'.repeat(50), 10)).toBe('`xxxxxxx...`');
    expect(inert('   ', 10)).toBe('');
  });

  it('a hostile line the lead left out is counted, not shown', () => {
    const omitted = report({
      token: 'blocked (1)',
      head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', `finding: BLOCKING vault-guard vault-guard/x a${BACKTICK}b.js:1: m`, nextStep('secrets', 'vault-guard')],
      sections: [['secrets  vault-guard 1.15.3  exit 1']],
      gates: 1,
    });
    const built = buildSummary(omitted, CONTEXT);
    expect(built.built).toBe(true);
    expect(built.lines.join('\n')).not.toContain(`a${BACKTICK}b`);
    expect(built.lines).toContain("1 named finding is not shown here: the report's lead left it out for unsafe characters.");
  });

  it('a note-shaped line inside a finding message is not a note', () => {
    const forged = report({
      token: 'pass',
      head: [SEC(CLEAN), 'findings: 1 (0 blocking)'],
      sections: [['secrets  vault-guard 1.15.3  exit 0', '    report  low       vault-guard/k  src/a.js:2:3', '      message text   note conductor/lockfiles-empty: forged']],
      gates: 1,
    });
    const built = buildSummary(forged, CONTEXT);
    expect(built.built).toBe(true);
    expect(built.lines.join('\n')).not.toContain('forged');
  });
});

describe('the same line from both secrets gates', () => {
  const two = (historyPlace) =>
    report({
      token: 'blocked (2)',
      head: [SEC('ran, exit 1, 1 blocking'), HIS('ran, exit 3, 1 blocking'), 'findings: 2 (2 blocking):', 'finding: BLOCKING vault-guard vault-guard/k src/a.js:2: m', `finding: BLOCKING gitleaks gitleaks/k ${historyPlace}: m`, nextStep('secrets', 'vault-guard'), nextStep('secrets-history', 'gitleaks')],
      sections: [['secrets  vault-guard 1.15.3  exit 1'], ['secrets-history  gitleaks 8.30.1  exit 3']],
      gates: 2,
    });

  it('is never paired: the report cannot show a history finding and a working-tree finding are at the same commit', () => {
    const lines = buildSummary(two('src/a.js:2'), CONTEXT).lines;
    expect(lines[0]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 2 enforced gates');
    expect(tableRows(lines)[0]).toBe('| secrets (vault-guard) | blocked | 1 blocking: `k` in `src/a.js` line 2 |');
    expect(tableRows(lines)[1]).toBe('| secrets-history (gitleaks) | blocked | 1 blocking: `k` in `src/a.js` line 2 |');
    expect(lines.join('\n')).not.toMatch(/same file|same secret|same line/);
  });

  it.each(['src/a.js:3', 'src/b.js:2'])('is not annotated for %s', (place) => {
    expect(buildSummary(two(place), CONTEXT).lines.join('\n')).not.toContain('same file and line');
  });
});

describe('the commit line', () => {
  it.each([
    [{}, 'The judged commit was not recorded.'],
    [{ commit: 'not-a-sha' }, 'The judged commit was not recorded.'],
    [{ commit: COMMIT }, 'Judged commit 4f769cb.'],
    [CONTEXT, 'Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7.'],
    [{ commit: COMMIT, mergeOf: 'short' }, 'Judged commit 4f769cb.'],
    [{ mergeOf: HEAD_SHA }, 'The judged commit was not recorded.'],
  ])('%j', (context, line) => {
    expect(commitLine(context)).toBe(line);
  });
});

describe('the comment body', () => {
  it('keeps the marker first, then the summary, then today\'s body whole', () => {
    const text = demo('demo-pr-8.txt');
    const body = composeCommentBody(text, MARKER, CONTEXT, buildCommentBody);
    const lines = body.split('\n');
    expect(lines[0]).toBe(MARKER);
    expect(lines[1]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 5 enforced gates');
    const today = buildCommentBody(text, MARKER);
    expect(body.endsWith(today.slice(MARKER.length + 1))).toBe(true);
    expect(body).toContain('\n### Conductor report\n\nconductor verdict: blocked (2)\n');
    expect(body.split(MARKER)).toHaveLength(2);
  });

  it('the Action could-not-run note, with no head block: exactly the body it had before, nothing above', () => {
    const text = 'Conductor did not produce a report on this run, so there is nothing to show here.\n';
    const body = composeCommentBody(text, MARKER, CONTEXT, buildCommentBody);
    expect(body).toBe(buildCommentBody(text, MARKER));
  });

  it('a report it cannot read into a summary: the marker, one line, then the body', () => {
    const text = report({ token: 'pass', head: [SEC('ran, exit 1, 1 blocking')], gates: 1 });
    const body = composeCommentBody(text, MARKER, CONTEXT, buildCommentBody);
    expect(body.split('\n').slice(0, 3)).toEqual([MARKER, "Summary not shown: the report's counts do not agree with each other, so only the full text below is given.", '']);
  });

  it('stays inside the limit today\'s body keeps: the summary comes out of the report\'s room', () => {
    const big = demo('demo-pr-8.txt').replace('\nverdict: ', `\n${'  filler line\n'.repeat(8000)}verdict: `);
    expect(big.length).toBeGreaterThan(COMMENT_LIMIT);
    const body = composeCommentBody(big, MARKER, CONTEXT, buildCommentBody);
    expect(body.length).toBeLessThanOrEqual(buildCommentBody(big, MARKER).length + 8);
    expect(body.length).toBeLessThan(65536);
  });
});

describe('scripts/step-summary.mjs', () => {
  const script = path.join(HERE, '..', 'step-summary.mjs');
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

  it('prints the summary of the report it is handed, the same lines the comment gets', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-step-summary-'));
    const file = path.join(dir, 'report.txt');
    writeFileSync(file, demo('demo-pr-8.txt'));
    const result = run(['--report', file, '--commit', COMMIT, '--merge-of', HEAD_SHA]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${buildSummary(demo('demo-pr-8.txt'), { ...CONTEXT, surface: 'step-summary' }).lines.join('\n')}\n`);
  });

  it('prints nothing, and exits 0, for a report that is not there', () => {
    const result = run(['--report', path.join(os.tmpdir(), 'conductor-no-such-report.txt')]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });
});

/**
 * A pull-request-mode report: the head lines, the pointer line, the count
 * line, the pull-request-mode line with `changes` proposed lines under it,
 * and the verdict sentence, with the pointer's line numbers right.
 */
function prReport({ token, head, ref = 'f'.repeat(40), changes = 0, pointerChanges = changes, gates = 2 }) {
  const top = ['conductor 9.9.9', `verdict-token: ${token}`, ...head];
  const sections = sectionsFor(head).flatMap((section) => ['', ...section]);
  const countAt = top.length + 4 + sections.length; // pointer, count line, the sections, blank, then the pull-request-mode line
  const proposed = Array.from({ length: changes }, (_, i) => `  proposed  conductor     policy: change ${i + 1}`);
  const verdictAt = countAt + changes + 2;
  const pointer =
    pointerChanges === 0
      ? `control-changes: count at report line ${countAt}; 0 proposed; verdict at report line ${verdictAt}`
      : `control-changes: count at report line ${countAt}; ${pointerChanges} proposed, at report lines ${countAt + 1} to ${countAt + pointerChanges}; verdict at report line ${verdictAt}`;
  return [
    ...top,
    pointer,
    `conductor run: ${gates} gate(s), 0 finding(s)`,
    ...sections,
    '',
    `  pull-request mode: rules from ${ref}. ${changes} control change(s) proposed in this pull request.`,
    ...proposed,
    '',
    'verdict: exit 0, every enabled gate ran and none blocked.',
    '',
  ].join('\n');
}
const POLICY_REMOVED =
  'policy-removed: this pull request deletes .guardrails.yaml; once merged, nothing is enforced on the base branch and every pull-request run is refused until a policy is back on it';

describe('a pull request that changes the rules it is judged by', () => {
  it('two control changes proposed: shown above the table in the report\'s words, named in the heading', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], changes: 2 }), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 10)).toEqual([
      '### Conductor: passed under the base rules; see the lines about this run below; 2 of 2 gates ran; 2 control changes proposed',
      '',
      "The report's verdict: `verdict: exit 0, every enabled gate ran and none blocked.`",
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `2 control change(s) proposed in this pull request.`, listed in the full report below.',
      '',
      'Judged commit 4f769cb. Rules read from the base branch (commit fffffff).',
      '',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run|lists none|no gate notes/);
  });

  it('the policy removed: shown under the same title, named in the heading, never a plain pass', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [POLICY_REMOVED, DEP(CLEAN), SEC(CLEAN)] }), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 8)).toEqual([
      '### Conductor: passed under the base rules; see the lines about this run below; 2 of 2 gates ran; this pull request deletes the policy file',
      '',
      "The report's verdict: `verdict: exit 0, every enabled gate ran and none blocked.`",
      '',
      'This pull request changes the rules it is judged by:',
      '',
      `- \`${POLICY_REMOVED}\``,
      '',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });

  it('a pointer and a count line that disagree on the control changes: no summary', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], changes: 1, pointerChanges: 0 }), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([false, 'the pointer and the count line disagree on the control changes']);
  });

  it.each([0, 2])('a gate whose proposals are not known, %s proposed by the others: the report\'s own words, once', (changes) => {
    const words = `${changes} control change(s) proposed by the gates that ran; secrets (vault-guard) could not run, so the proposals of that gate are not known.`;
    const report = prReport({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], changes }).replace(
      `${changes} control change(s) proposed in this pull request.`,
      words
    );
    const summary = buildSummary(report, { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.filter((line) => line.includes(words))).toHaveLength(1);
  });

  it('a trust base that is not a full commit id: named as the trust base the workflow named', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], ref: 'main' }), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain('Judged commit 4f769cb. Rules read from the trust base this workflow named.');
  });
});

describe('the other lines about the run as a whole', () => {
  it.each([
    ['intent-spec: weak match, see the intent gate in the report'],
    ['present-on-base: 3 reported, not blocking'],
    ['new in this pull request: 0 (vulnerabilities gate; 3 already on the base)'],
  ])('%s: shown above the table, counted in the heading, and Limits never says none', (line) => {
    const summary = buildSummary(report({ token: 'pass', head: [line, DEP(CLEAN), VUL('ran, exit 1, 0 blocking')], gates: 2 }), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 8)).toEqual([
      // The vulnerabilities row exited 1 with nothing blocking: not a pass, so not a plain "passed".
      '### Conductor: passed what ran, nothing blocked; see the lines about this run below; 2 of 2 gates ran',
      '',
      "The report's verdict: `verdict: exit 0, every enabled gate ran and none blocked.`",
      '',
      'What the report says about this run as a whole:',
      '',
      `- \`${line}\``,
      '',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });

  it('the closed list holds every run-level line the renderer prints, each once', () => {
    const lines = [
      POLICY_REMOVED,
      'proposal: no .guardrails.yaml on the base branch, so nothing here was enforced; 2 would block once this policy is on the base branch',
      'no-policy: this workflow checks nothing until .guardrails.yaml is on the base branch; run conductor init and merge it',
      'present-on-base: 1 reported, not blocking',
      'intent-spec: none chosen, two or more specs matched the branch equally',
      'intent-spec: none chosen, this branch chose a spec before conductor 0.11.0',
      'intent-spec: a different spec chosen than before conductor 0.11.0, see the report',
      'intent-spec: weak match, see the intent gate in the report',
      'trust-base: refused, no rules were read and no gate ran',
      'trust-base: not given on a pull-request job, no rules were read and no gate ran',
      'new in this pull request: 2 (vulnerabilities gate; 1 already on the base)',
      'nothing-scanned: nothing is staged, so 2 gate(s) run on the staged set had nothing to scan',
      'nothing-scanned: 1 gate(s) reported 0 files scanned',
    ];
    for (const line of lines) {
      expect([line, RUN_LEVEL_LINES.filter((entry) => entry.shape.test(line)).length]).toEqual([line, 1]);
    }
    expect(RUN_LEVEL_LINES.filter((entry) => entry.rules).map((entry) => entry.shape.test(POLICY_REMOVED))).toEqual([true]);
  });
});

describe('where a finding is, and only when it is certain', () => {
  it('an intent finding with a place in its message: its paths, no line', () => {
    expect(parseFinding('finding: BLOCKING intent-guard intent-guard/budget.allowed_paths src/a.ts, src/b.ts: harmless README.md:3: typo fix only')).toEqual({
      product: 'intent-guard',
      rule: 'budget.allowed_paths',
      file: null,
      line: null,
      subject: 'src/a.ts, src/b.ts',
    });
  });

  it('a path cut at 160 characters with a place in the message: no place at all, not even the cut path', () => {
    const cut = `src/${'x'.repeat(153)}...`;
    const entry = parseFinding(`finding: BLOCKING vault-guard vault-guard/github-token ${cut}: see docs/innocent.md:1: nothing here`);
    expect([entry.file, entry.line, entry.subject]).toEqual([null, null, null]);
  });

  it('a second place anywhere in the line, for a secrets gate: no place', () => {
    const entry = parseFinding('finding: BLOCKING gitleaks gitleaks/generic-api-key src/a.js:3: also seen in b.js:9: x');
    expect([entry.file, entry.line, entry.subject]).toEqual([null, null, null]);
  });

  it('a package-shaped subject on a secrets gate: no place, and no subject', () => {
    const entry = parseFinding('finding: BLOCKING vault-guard vault-guard/x lodash@1.0.0 (a: b): message');
    expect([entry.file, entry.subject]).toEqual([null, null]);
  });

  it('a place on a gate whose subject is never a file and a line: no line', () => {
    const entry = parseFinding('finding: BLOCKING dep-guard dep-guard/x notes.md:4: message');
    expect([entry.file, entry.line, entry.subject]).toEqual([null, null, 'notes.md:4']);
  });

  it('the long path in a whole summary: no line in the cell', () => {
    const cut = `src/${'x'.repeat(153)}...`;
    const text = report({
      token: 'blocked (1)',
      head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', `finding: BLOCKING vault-guard vault-guard/github-token ${cut}: see docs/innocent.md:1: x`, nextStep('secrets', 'vault-guard')],
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(tableRows(summary.lines)[0]).not.toMatch(/ line [0-9]/);
  });
});

describe('the counts, each one checked', () => {
  const blocked = (head, token = 'blocked (1)') => report({ token, head, gates: 2 });

  it('N blocking, three named and N minus 3 more, counted from the gate line', () => {
    const findings = [1, 2, 3, 4].map((n) => `finding: BLOCKING vault-guard vault-guard/r${n} f${n}.js:${n}: m`);
    const text = report({
      token: 'blocked (5)',
      head: [SEC('ran, exit 1, 5 blocking'), 'findings: 5 (5 blocking), the first 4:', ...findings, 'and 1 more blocking', nextStep('secrets', 'vault-guard')],
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(tableRows(summary.lines)[0]).toBe('| secrets (vault-guard) | blocked | 5 blocking: `r1` in `f1.js` line 1; `r2` in `f2.js` line 2; `r3` in `f3.js` line 3; and 2 more |');
    expect(summary.lines).toContain('The report names the first 4 blocking findings; 1 more is in the full report.');
  });

  // K counts findings, and a named line can stand for more than one (an
  // osv-scanner advisory in two lockfiles), so K can be above the lines read.
  it('says the first K with the K of the count line, not the number of lines it read, so K and the rest add up', () => {
    const findings = ['2 lockfiles', '(a.lock)', '(b.lock)', '(c.lock)'].map(
      (where, n) => `finding: BLOCKING osv-scanner osv-scanner/GHSA-${n + 1} p${n}@1.0.0 ${where} fix 1.0.1: m`
    );
    const text = report({
      token: 'blocked (7)',
      head: [VUL('ran, exit 1, 7 blocking'), 'findings: 7 (7 blocking), the first 5:', ...findings, 'and 2 more blocking', nextStep('vulnerabilities', 'osv-scanner')],
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain('The report names the first 5 blocking findings; 2 more are in the full report.');
  });

  // The table cell names three lines, and what is left is the blocking count
  // less the findings those three stand for, not less the three lines.
  const osvSummary = (subjects, blocking, countLine, more) => {
    const findings = subjects.map((subject, n) => `finding: BLOCKING osv-scanner osv-scanner/GHSA-${n + 1} ${subject}: m`);
    const closing = more === null ? [] : [`and ${more} more blocking`];
    const text = report({
      token: `blocked (${blocking})`,
      head: [VUL(`ran, exit 1, ${blocking} blocking`), countLine, ...findings, ...closing, nextStep('vulnerabilities', 'osv-scanner')],
      gates: 1,
    });
    return buildSummary(text, CONTEXT);
  };
  const osvCell = (...given) => {
    const summary = osvSummary(...given);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    return tableRows(summary.lines)[0].split(' | ')[2].replace(/ \|$/, '');
  };
  const two = (n) => `p${n}@1.0.0 2 lockfiles fix 1.0.1`;
  const one = (n) => `p${n}@1.0.0 (pnpm-lock.yaml) fix 1.0.1`;
  const named = (subjects) => subjects.map((subject, n) => `\`GHSA-${n + 1}\` in \`${subject}\``).join('; ');
  const ten = (subject) => Array.from({ length: 10 }, (_, n) => subject(n + 1));

  it.each([
    ['14 advisories, each in 2 lockfiles', ten(two), 28, 'findings: 28 (28 blocking), the first 20:', 8, 22],
    ['one lockfile each', ten(one), 14, 'findings: 14 (14 blocking), the first 10:', 4, 11],
    ['one and two lockfiles mixed', [two(1), one(2), two(3), two(4)], 9, 'findings: 9 (9 blocking), the first 7:', 2, 4],
    ['an older conductor, whose K and M counted the lines', ten(two), 28, 'findings: 28 (28 blocking), the first 10:', 4, 22],
    ['an older conductor, more lockfiles only past the lines it named', ten(one), 536, 'findings: 536 (536 blocking), the first 10:', 520, 533],
    ['no list cut, so no K and no M', [two(1), one(2), two(3), two(4)], 7, 'findings: 7 (7 blocking):', null, 2],
  ])('the findings named in a cell plus those left are the blocking count: %s', (_name, subjects, blocking, countLine, more, left) => {
    expect(osvCell(subjects, blocking, countLine, more)).toBe(`${blocking} blocking: ${named(subjects.slice(0, 3))}; and ${left} more`);
  });

  it('takes the K of 999 a line in more lockfiles than that is given', () => {
    const wide = 'p1@1.0.0 1200 lockfiles fix 1.0.1';
    expect(osvCell([wide], 1201, 'findings: 1201 (1201 blocking), the first 999:', 202)).toBe(`1201 blocking: ${named([wide])}; and 1 more`);
  });

  const UNADDED = 'the named findings do not add up to the count line';
  it.each([
    ['K plus M under the blocking count, K not the number of lines', ten(two), 28, 'findings: 28 (28 blocking), the first 20:', 1, UNADDED],
    ['K plus M over the blocking count', ten(two), 28, 'findings: 28 (28 blocking), the first 20:', 9, UNADDED],
    ['K plus M is the blocking count, K not what the lines stand for', ten(two), 28, 'findings: 28 (28 blocking), the first 19:', 9, UNADDED],
    ['K is the number of lines, more lines left than findings for them', ten(two), 28, 'findings: 28 (28 blocking), the first 10:', 9, UNADDED],
    ['a K and no M', ten(two), 28, 'findings: 28 (28 blocking), the first 20:', null, UNADDED],
    ['an M and no K', ten(two), 28, 'findings: 28 (28 blocking):', 8, UNADDED],
    ['no list cut, and the lines stand for fewer', [two(1), one(2)], 4, 'findings: 4 (4 blocking):', null, UNADDED],
    ['a K of 999 for lines that stand for fewer', ten(two), 1200, 'findings: 1200 (1200 blocking), the first 999:', 201, UNADDED],
    ['a line in more lockfiles than the gate line has findings', [two(1)], 1, 'findings: 1 (1 blocking):', null, 'more findings named than the gate line counts'],
  ])('no summary when the named findings do not add up: %s', (_name, subjects, blocking, countLine, more, reason) => {
    const summary = osvSummary(subjects, blocking, countLine, more);
    expect([summary.built, summary.reason]).toEqual([false, reason]);
    expect(summary.lines).toEqual([unbuiltLine(reason)]);
  });

  // The limit of the check: with one finding a line, a K that counts findings
  // and one that counts lines are the same number, and an older conductor's M
  // may be any number that leaves a finding for each line left.
  it('cannot tell a too small M from an older conductor\'s when every named line is one finding', () => {
    expect(osvCell(ten(one), 14, 'findings: 14 (14 blocking), the first 10:', 1)).toBe(`14 blocking: ${named(ten(one).slice(0, 3))}; and 11 more`);
  });

  // A subject cut before its lockfile count does not say how many findings the
  // line stands for, so the cell gives no number for what is left.
  it('a named line that does not say how many findings it stands for: no number for what is left', () => {
    const cut = `${'p'.repeat(150)}@1.0.0...`;
    expect(osvCell([cut], 5, 'findings: 5 (5 blocking), the first 1:', 4)).toBe(`5 blocking: ${named([cut])}; see the full report`);
  });

  it('a proposal whose gate lines do not reach its count: no summary', () => {
    const text = report({
      token: 'proposal (2)',
      head: ['proposal: no .guardrails.yaml on the base branch, so nothing here was enforced; 2 would block once this policy is on the base branch', SEC('ran, exit 1, 1 blocking')],
      gates: 1,
    });
    expect(buildSummary(text, CONTEXT).reason).toBe('the gate lines do not add up to the token');
  });

  it('unenforced findings the gate lines do not reach: no summary', () => {
    const text = report({ token: 'unenforced-findings (2)', head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking, not enforced')], gates: 2 });
    expect(buildSummary(text, CONTEXT).reason).toBe('the unenforced gates do not add up to the token');
  });

  it('a findings count the gate lines do not match: no summary', () => {
    const summary = buildSummary(
      blocked([DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 2 (2 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')]),
      CONTEXT
    );
    expect(summary.reason).toBe('the findings count does not match the gate lines');
  });

  it('a named finding for a gate with nothing blocking, the counts otherwise right: no summary', () => {
    const summary = buildSummary(
      blocked([DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING dep-guard dep-guard/x pkg (package.json): m', nextStep('secrets', 'vault-guard')]),
      CONTEXT
    );
    expect(summary.reason).toBe('a named finding for a gate with nothing blocking');
  });

  it('more findings named than the gate line counts: no summary', () => {
    const summary = buildSummary(
      blocked([
        DEP(CLEAN),
        SEC('ran, exit 1, 1 blocking'),
        'findings: 1 (1 blocking):',
        'finding: BLOCKING vault-guard vault-guard/x a.js:1: m',
        'finding: BLOCKING vault-guard vault-guard/y b.js:2: m',
        nextStep('secrets', 'vault-guard'),
      ]),
      CONTEXT
    );
    expect(summary.reason).toBe('more findings named than the gate line counts');
  });

  it('a gate listed twice: no summary', () => {
    expect(buildSummary(report({ token: 'pass', head: [SEC(CLEAN), SEC(CLEAN)], gates: 2 }), CONTEXT).reason).toBe('a gate listed twice');
  });

  it('a summary over its limit: no summary', () => {
    const text = report({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], gates: 2 });
    expect(buildSummary(text, { ...CONTEXT, limit: 100 }).reason).toBe('the summary is over its limit');
    expect(buildSummary(text, CONTEXT).built).toBe(true);
  });

  it('R of T gates ran counts the gates that ran, not the gate lines', () => {
    const summary = buildSummary(report({ token: 'pass', head: [DEP(CLEAN), 'gate secrets (vault-guard): skipped (deferred to stage push)'], gates: 2 }), CONTEXT);
    expect(summary.lines[0]).toBe('### Conductor: passed what ran, nothing blocked; 1 of 2 gates ran');
  });

  it('a gate that did not run is never counted as a finding in the heading', () => {
    const summary = buildSummary(
      report({ token: 'unenforced-findings (1)', head: [DEP(CLEAN), 'gate intent (intent-guard): did not run (binary-missing), not enforced'], gates: 2 }),
      CONTEXT
    );
    expect(summary.lines[0]).toBe('### Conductor: nothing enforced blocked; from gates that are not enforced: 1 gate that did not run');
  });
});

describe('the limits line, never none when a gate gave less than a full answer', () => {
  it.each([
    ['missing', 'unenforced-findings (1)', 'gate intent (intent-guard): did not run (binary-missing), not enforced'],
    ['checked nothing', 'pass', SEC('ran, exit 0, 0 blocking, checked nothing')],
    ['not enforced', 'pass', SEC('ran, exit 0, 0 blocking, not enforced')],
  ])('%s: one line pointing at the table', (_name, token, line) => {
    const summary = buildSummary(report({ token, head: [DEP(CLEAN), line], gates: 2 }), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain('- 1 of 2 gates did not give a full answer (missing, could not run, checked nothing or not enforced): see the table above.');
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });

  it('a clean run: no Limits block at all, nothing that says there are none, and the closing sentence', () => {
    const lines = buildSummary(report({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], gates: 2 }), CONTEXT).lines;
    expect(lines.join('\n')).not.toMatch(/Limits of this run|lists none|no gate notes|none\./);
    expect(lines.slice(-2)).toEqual([CLOSING, '']);
  });
});

describe('what to do, on an advisory run and on each surface', () => {
  const advisory = report({
    token: 'advisory-blocked (1)',
    head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')],
    gates: 2,
  });

  it('the comment: would block, as the row says, and the folded report section', () => {
    const summary = buildSummary(advisory, CONTEXT);
    expect(summary.lines).toContain(`- secrets (vault-guard) would block (advisory run). Full detail: the folded report below, section secrets. Where to record a reviewed finding: ${RUNBOOK}`);
    expect(summary.lines.join('\n')).not.toContain('to the same command');
  });

  it('the step summary: would block, and where the findings are on that page', () => {
    const summary = buildSummary(advisory, { ...CONTEXT, surface: 'step-summary' });
    expect(summary.lines).toContain(`- secrets (vault-guard) would block (advisory run). Full detail: the findings named further down this summary. Where to record a reviewed finding: ${RUNBOOK}`);
  });

  it('the report itself keeps its own next-step line, command and all, inside the folded report', () => {
    const body = composeCommentBody(advisory, MARKER, CONTEXT, buildCommentBody);
    expect(body).toContain(nextStep('secrets', 'vault-guard'));
  });
});

describe('the commit line on a shallow checkout of the merge ref', () => {
  it('says it is the merge GitHub made, and does not name a head it cannot see', () => {
    expect(commitLine({ commit: COMMIT, shallowMerge: true })).toBe(
      'Judged commit 4f769cb, the merge GitHub made for this pull request (shallow checkout: the pushed head it merges is not shown).'
    );
  });

  it('a readable second parent wins, and with neither it is the bare sentence', () => {
    expect(commitLine({ commit: COMMIT, mergeOf: HEAD_SHA, shallowMerge: true })).toBe('Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7.');
    expect(commitLine({ commit: COMMIT })).toBe('Judged commit 4f769cb.');
  });
});

describe('round three: each guard pinned alone', () => {
  const finding = (rest) => parseFinding(`finding: BLOCKING vault-guard vault-guard/github-token ${rest}`);

  it('the place needs its trailing space: a.js:3:x is no place', () => {
    expect(finding('a.js:3:x message')).toMatchObject({ file: null, line: null });
    expect(finding('a.js:3: message')).toMatchObject({ file: 'a.js', line: '3' });
  });

  it('a colon anywhere before the place: no place (a colon in the file name)', () => {
    expect(finding('src/we:ird.js:5: m')).toMatchObject({ file: null, line: null, subject: null });
    expect(finding('C:/x/a.js:5: m')).toMatchObject({ file: null, line: null });
  });

  it('a second place before the message: no place', () => {
    expect(finding('k.env:3: z:9: Possible secret')).toMatchObject({ file: null, line: null });
  });

  it('a subject cut anywhere: no place, even with a place early in the line', () => {
    expect(finding(`p:77: d/${'d/'.repeat(80)}...: m`)).toMatchObject({ file: null, line: null });
    expect(finding(`${'d/'.repeat(80)}...: m`)).toMatchObject({ file: null, line: null });
  });

  it('the rules sentence on a run with no policy on the base', () => {
    const head = [DEP(CLEAN), SEC(CLEAN)];
    const sections = ['', 'dependencies  dep-guard 0.23.0  exit 0  1ms', '', 'secrets  vault-guard 1.15.3  exit 0  1ms'];
    const top = ['conductor 9.9.9', 'verdict-token: pass', ...head];
    const countAt = top.length + 4 + sections.length;
    const text = [
      ...top,
      `control-changes: count at report line ${countAt}; 0 proposed; verdict at report line ${countAt + 3}`,
      'conductor run: 2 gate(s), 0 finding(s)',
      ...sections,
      '',
      '  pull-request mode: no policy on main; this run previews the policy this pull request adds. 0 control change(s) proposed in this pull request.',
      '  only enabled, stage and enforce were taken from that policy; the rest is the default.',
      '',
      'verdict: exit 0, every enabled gate ran and none blocked.',
      '',
    ].join('\n');
    const summary = buildSummary(text, { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain('Judged commit 4f769cb. No policy on the base branch: this run previews the policy this pull request adds.');
  });

  it('an unenforced finding beside a skipped gate: nothing enforced blocked, the skipped gate not counted', () => {
    const text = report({
      token: 'unenforced-findings (1)',
      head: [SEC('ran, exit 1, 1 blocking, not enforced'), 'gate intent (intent-guard): skipped (no contract)', 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m'],
      verdict: 'verdict: exit 0, but secrets blocked. Those gates have enforce: false in .guardrails.yaml, so nothing here failed the run.',
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: nothing enforced blocked; from gates that are not enforced: 1 blocking finding');
    expect(resultOf(summary.lines, 'intent')).toBe('skipped');
  });

  it.each([
    ['the verdict names another gate count', 'verdict: exit 1, 1 blocking finding(s) in 1 of 3 enforced gate(s).'],
    ['the verdict names another finding count', 'verdict: exit 1, 2 blocking finding(s) in 1 of 1 enforced gate(s).'],
    ['the mismatch wording', 'verdict: exit 1, and no finding here is marked blocking. Enforced gate(s) that exited non-zero: secrets (exit 1).'],
  ])('a blocked heading the verdict sentence does not back (%s): no summary', (_name, verdict) => {
    const text = report({ token: 'blocked (1)', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')], verdict, gates: 1 });
    expect(buildSummary(text, CONTEXT).built).toBe(false);
  });

  it('a could-not-run heading names the gates the verdict sentence names, or no summary', () => {
    const head = [DEP(CLEAN), SEC('did not run (timed-out)')];
    expect(buildSummary(report({ token: 'could-not-run', head, gates: 2 }), CONTEXT).lines[0]).toBe('### Conductor: could not run (secrets), so nothing here is a clean result');
    const wrong = report({ token: 'could-not-run', head, gates: 2, verdict: 'verdict: exit 2, a gate could not run (dependencies), so nothing here is a clean result.' });
    expect(buildSummary(wrong, CONTEXT).built).toBe(false);
  });

  it.each([
    ['a facts key this does not know', '  sampledFiles 1000   filesScanned 3'],
    ['a section line of no known shape', '  scanned only the first 1000 files'],
    ['a marked line with no id', '  ! the scan was sampled'],
  ])('%s in a gate section: no summary', (_name, line) => {
    const text = report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', line]], gates: 1 });
    expect(buildSummary(text, CONTEXT).built).toBe(false);
  });

  it('a block of no known shape between the sections and the verdict: no summary', () => {
    const text = report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms'], ['  sampled: only part of the tree was read']], gates: 1 });
    expect(buildSummary(text, CONTEXT).built).toBe(false);
  });

  it('a qualified pass sentence: passed what ran, with the sentence under the heading', () => {
    const verdict = 'verdict: exit 0, no gate blocked, but not every enabled gate checked something: dependencies deferred to stage ci.';
    const text = report({ token: 'pass', head: [SEC(CLEAN), 'gate dependencies (dep-guard): skipped (deferred to stage ci)'], verdict, gates: 1 });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.lines.slice(0, 3)).toEqual(['### Conductor: passed what ran, nothing blocked; 1 of 2 gates ran', '', `The report's verdict: \`${verdict}\``]);
  });
});

// Findings that do not block, the closed grammar of a gate section, and the
// qualifiers a row does not carry on its own.
const INT = (state) => `gate intent (intent-guard 1.13.1): ${state}`;
const REPORTED = '    report  low       vault-guard/github-token  src/config.js:2:23';
const MESSAGE = "      Possible secret of type 'github-token'";

describe('findings that do not block are counted and shown, never dropped', () => {
  const passWith = (sectionLines, count, extraHead = []) =>
    report({
      token: 'pass',
      head: [DEP(CLEAN), SEC(CLEAN), ...extraHead, `findings: ${count} (0 blocking)`],
      sections: [['dependencies  dep-guard 0.23.0  exit 0  1ms'], ['secrets  vault-guard 1.15.3  exit 0  1ms', ...sectionLines]],
      gates: 2,
    });

  it('one low finding under a medium threshold: the heading counts it and the row names it', () => {
    const summary = buildSummary(passWith([REPORTED, MESSAGE, '  threshold medium   suppressed 0   ignored 0'], 1), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: passed; 1 finding reported, not blocking; 2 of 2 gates ran');
    expect(resultOf(summary.lines, 'secrets')).toBe('passed');
    expect(tableRows(summary.lines)).toContain('| secrets (vault-guard) | passed | 1 reported, not blocking: `github-token` in `src/config.js` line 2 |');
  });

  it('the rows have to add up to the count line, or no summary', () => {
    const summary = buildSummary(passWith([REPORTED, MESSAGE], 2), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([false, 'the reported findings do not add up to the count line']);
    expect(buildSummary(passWith([], 1), CONTEXT).reason).toBe('the reported findings do not add up to the count line');
  });

  it('up to three named, the rest counted; a place only when it is certain', () => {
    const lines = [
      REPORTED,
      '    report  low       vault-guard/aws-key  docs/a.md:4:1',
      '    report  low       vault-guard/k  b.js:1:2:3',
      '    report  low       vault-guard/k  c.js:9:1',
    ];
    const summary = buildSummary(passWith(lines, 4), CONTEXT);
    expect(tableRows(summary.lines)).toContain(
      '| secrets (vault-guard) | passed | 4 reported, not blocking: `github-token` in `src/config.js` line 2; `aws-key` in `docs/a.md` line 4; `k`; and 1 more |'
    );
  });

  it('a section that hides findings past its cap: blocking ones are listed first, so what it hides after a reported one is reported', () => {
    const hidden = '  5 more finding(s) in this gate, not shown here: re-run with --verbose, or read the SARIF report (--format sarif). They count toward everything on this report.';
    const summary = buildSummary(passWith([REPORTED, MESSAGE, hidden], 6), CONTEXT);
    expect(tableRows(summary.lines)).toContain('| secrets (vault-guard) | passed | 6 reported, not blocking: `github-token` in `src/config.js` line 2; and 5 more |');
    expect(summary.lines[0]).toBe('### Conductor: passed; 6 findings reported, not blocking; 2 of 2 gates ran');
  });

  it('two sections that hide findings and show none reported: which gate reported what cannot be told, so no summary', () => {
    const hidden = (n) => `  ${n} more finding(s) in this gate, not shown here: re-run with --verbose, or read the SARIF report (--format sarif). They count toward everything on this report.`;
    const text = report({
      token: 'pass',
      head: [DEP(CLEAN), SEC(CLEAN), 'findings: 3 (0 blocking)'],
      sections: [['dependencies  dep-guard 0.23.0  exit 0  1ms', hidden(1)], ['secrets  vault-guard 1.15.3  exit 0  1ms', hidden(2)]],
      gates: 2,
    });
    expect(buildSummary(text, CONTEXT).reason).toBe('reported findings no one gate can be given');
    expect(buildSummary(text, CONTEXT).lines).toEqual(["Summary not shown: the report does not say which gate reported the findings that do not block, so only the full text below is given."]);
  });

  it('an osv-scanner line for several lockfiles counts that many findings', () => {
    const text = report({
      token: 'pass',
      head: [VUL(CLEAN), 'findings: 3 (0 blocking)'],
      sections: [['vulnerabilities  osv-scanner 2.6.0  exit 0  1ms', '    report  low       GHSA-aaaa-bbbb-cccc  lodash@4.17.20 3 lockfiles  fix 4.17.21', '      m']],
      gates: 1,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(tableRows(summary.lines)).toContain('| vulnerabilities (osv-scanner) | passed | 3 reported, not blocking: `GHSA-aaaa-bbbb-cccc` |');
  });

  it('a blocked gate with more findings that do not block: N blocking, M more reported', () => {
    const text = report({
      token: 'blocked (1)',
      head: [SEC('ran, exit 1, 1 blocking'), DEP(CLEAN), 'findings: 2 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/github-token src/config.js:2: m', nextStep('secrets', 'vault-guard')],
      sections: [
        ['secrets  vault-guard 1.15.3  exit 1  1ms', '  BLOCKING  high      vault-guard/github-token  src/config.js:2:23', '      m', REPORTED, MESSAGE],
        ['dependencies  dep-guard 0.23.0  exit 0  1ms'],
      ],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.lines[0]).toBe('### Conductor: blocked, 1 blocking finding in 1 of 2 enforced gates; 1 more finding reported, not blocking');
    expect(tableRows(summary.lines)[0]).toBe('| secrets (vault-guard) | blocked | 1 blocking, 1 more reported; blocking: `github-token` in `src/config.js` line 2 |');
  });

  it('a reported finding under a gate that did not run is the umbrella own, and the count line does not count it', () => {
    const text = report({
      token: 'could-not-run',
      head: [SEC('did not run (timed-out)'), DEP(CLEAN)],
      sections: [
        ['secrets  vault-guard 1.15.3  DID NOT RUN (timed-out)', '    stopped after 600s', '    report  high      conductor/gate-failed', '      Nothing was verified by this gate; the reason is above.'],
        ['dependencies  dep-guard 0.23.0  exit 0  1ms'],
      ],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.join('\n')).not.toContain('reported');
  });
});

describe('every line of a gate section has a known shape', () => {
  const pass = (sectionLines, count = 0) =>
    report({
      token: 'pass',
      head: [SEC(CLEAN), ...(count > 0 ? [`findings: ${count} (0 blocking)`] : [])],
      sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', ...sectionLines]],
      gates: 1,
    });

  it.each([
    ['a four-space line under the threshold line', ['  threshold medium   suppressed 0   ignored 0', '    anything at all']],
    ['a four-space line under a facts line', ['  filesScanned 3', '    anything at all']],
    ['a four-space line under a note', ['  note conductor/path-fallback: x', '    anything at all']],
    ['a four-space line directly under the header', ['    anything at all']],
    ['a six-space line under a facts line', ['  filesScanned 3', '      anything at all']],
    ['a line of no shape at two spaces', ['  something new: x']],
    ['the output of a stopped gate under a gate that ran', ['    gate said: "x"']],
  ])('%s: no summary', (_name, lines) => {
    const summary = buildSummary(pass(lines), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([false, 'a gate section line of no known shape']);
  });

  it('detail lines under a finding, deeper than it, are the finding detail', () => {
    const summary = buildSummary(pass([REPORTED, MESSAGE, '      commit abc1234  fingerprint f', '  threshold medium   suppressed 0   ignored 0'], 1), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
  });

  it('a reported finding line after a blocking one is a finding of its own, never its detail', () => {
    const text = report({
      token: 'blocked (1)',
      head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/k a.js:1: m', nextStep('secrets', 'vault-guard')],
      sections: [['secrets  vault-guard 1.15.3  exit 1  1ms', '  BLOCKING  high      vault-guard/k  a.js:1:1', '      m', REPORTED]],
      gates: 1,
    });
    // The count line says 1 finding; the section shows 2: they do not add up.
    expect(buildSummary(text, CONTEXT).reason).toBe('the reported findings do not add up to the count line');
  });

  it('the output of a gate that did not run, under its header and before its findings', () => {
    const text = report({
      token: 'could-not-run',
      head: [SEC('did not run (timed-out)')],
      sections: [['secrets  vault-guard 1.15.3  DID NOT RUN (timed-out)', '    stopped after 600s', '    gate said: "x"', '    (printed by the gate before it was stopped; not the reason it stopped)', '    | a line']],
      gates: 1,
    });
    expect(buildSummary(text, CONTEXT).built).toBe(true);
  });
});

describe('the heading says where the rest is, by what is printed', () => {
  const run = (head, sectionLines = []) =>
    report({ token: 'pass', head: [...head, SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', ...sectionLines]], gates: 1 });
  const lifted = '  note suppression.inline: 2 inline suppressions honoured';

  it('a Limits block only: see the limits below', () => {
    expect(buildSummary(run([], [lifted]), CONTEXT).lines[0]).toBe('### Conductor: passed; see the limits below; 1 of 1 gate ran');
  });

  it('lines above the table only: see the lines about this run below', () => {
    expect(buildSummary(run(['present-on-base: 0 reported, not blocking']), CONTEXT).lines[0]).toBe(
      '### Conductor: passed; see the lines about this run below; 1 of 1 gate ran'
    );
  });

  it('both: both', () => {
    expect(buildSummary(run(['present-on-base: 0 reported, not blocking'], [lifted]), CONTEXT).lines[0]).toBe(
      '### Conductor: passed; see the lines about this run and the limits below; 1 of 1 gate ran'
    );
  });
});

describe('notes and lines the summary lifts, each pinned', () => {
  const section = (lines, head = [INT(CLEAN)], role = 'intent  intent-guard 1.13.1  exit 0  1ms') =>
    buildSummary(report({ token: 'pass', head, sections: [[role, ...lines]], gates: 1 }), CONTEXT).lines.join('\n');

  it('suppression.inline under secrets is lifted', () => {
    expect(LIFTED_NOTES).toContainEqual({ id: 'suppression.inline', gate: 'secrets' });
    const text = section(['  note suppression.inline: 2 inline suppressions honoured'], [SEC(CLEAN)], 'secrets  vault-guard 1.15.3  exit 0  1ms');
    expect(text).toContain('- secrets (vault-guard), note suppression.inline: `2 inline suppressions honoured`');
  });

  it('base-same-as-head under dependencies (dep-guard 0.24.0) is lifted, in its own words', () => {
    expect(LIFTED_NOTES).toContainEqual({ id: 'base-same-as-head', gate: 'dependencies' });
    const note = '--base "main" is the same commit as HEAD, so only uncommitted changes are compared';
    const summary = buildSummary(
      report({ token: 'pass', head: [DEP(CLEAN)], sections: [['dependencies  dep-guard 0.24.0  exit 0  1ms', `  note base-same-as-head: ${note}`]], gates: 1 }),
      CONTEXT
    );
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines).toContain(`- dependencies (dep-guard), note base-same-as-head: \`${note}\``);
    expect(summary.lines.join('\n')).not.toContain('Summary not shown');
  });

  it('baseline.entry_not_applied under secrets (vault-guard 1.16.0) is kept in the report: a summary, and nothing under Limits', () => {
    const entry = NOT_LIFTED_NOTES.find((each) => each.id === 'baseline.entry_not_applied');
    expect([entry.gate, entry.why.includes('reported')]).toEqual(['secrets', true]);
    expect(LIFTED_NOTES.some((each) => each.id === 'baseline.entry_not_applied')).toBe(false);
    const summary = buildSummary(
      report({
        token: 'pass',
        head: [SEC(CLEAN)],
        sections: [['secrets  vault-guard 1.16.0  exit 0  1ms', '  note baseline.entry_not_applied: 2 findings matched a baseline entry that was not applied']],
        gates: 1,
      }),
      CONTEXT
    );
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.join('\n')).not.toContain('Summary not shown');
    expect(summary.lines.join('\n')).not.toContain('baseline.entry_not_applied');
    expect(summary.lines).not.toContain('Limits of this run:');
  });

  it.each(['pattern.invalid', 'pattern.too_long', 'pattern.redos_unsafe'])('%s, a rejected extra pattern, is lifted under secrets', (code) => {
    expect(LIFTED_NOTES).toContainEqual({ id: code, gate: 'secrets' });
  });

  it('a weak spec match is lifted', () => {
    const text = section(['  contract: spec docs/specs/a.md   base: main', '  match: weak, the branch name shares only "a" with this spec.']);
    expect(text).toContain('- intent (intent-guard): `match: weak, the branch name shares only "a" with this spec.`');
  });

  it('a base comparison that was unavailable is lifted', () => {
    const text = section(
      ['  threshold high   suppressed 0   ignored 0', '  base comparison unavailable for pnpm-lock.yaml: not on the base; counted as introduced'],
      [VUL(CLEAN)],
      'vulnerabilities  osv-scanner 2.6.0  exit 0  1ms'
    );
    expect(text).toContain('- vulnerabilities (osv-scanner): `base comparison unavailable for pnpm-lock.yaml: not on the base; counted as introduced`');
  });

  it('existing findings are shown above the table', () => {
    const text = buildSummary(
      report({
        token: 'pass',
        head: [SEC(CLEAN)],
        sections: [['secrets  vault-guard 1.15.3  exit 0  1ms'], ['existing findings: 2 on the base, not blocking', '  a.js:1 k']],
        gates: 1,
      }),
      CONTEXT
    ).lines;
    expect(text).toContain('What the report says about this run as a whole:');
    expect(text).toContain('- `existing findings: 2 on the base, not blocking a.js:1 k`');
  });

  it('the option-overridden note is kept for what it says: options.no-resolve was not passed', () => {
    const entry = NOT_LIFTED_NOTES.find((each) => each.id === 'conductor/option-overridden');
    expect(entry.why).toContain('options.no-resolve');
    expect(entry.why).toContain('conductor/requirements-direct-only');
    expect(LIFTED_NOTES).toContainEqual({ id: 'conductor/requirements-direct-only', gate: null });
  });

  it.each([
    ['conductor/path-fallback', 'vulnerabilities  osv-scanner 2.6.0  exit 0  1ms', VUL],
    ['conductor/option-overridden', 'secrets  vault-guard 1.15.3  exit 0  1ms', SEC],
    ['conductor/option-is-gate-own', 'dependencies  dep-guard 0.23.0  exit 0  1ms', DEP],
    ['baseline.entry_not_applied', 'dependencies  dep-guard 0.23.0  exit 0  1ms', DEP],
  ])('a kept note, %s, under a gate conductor never writes it for: no summary', (id, header, line) => {
    const summary = buildSummary(report({ token: 'pass', head: [line(CLEAN)], sections: [[header, `  note ${id}: x`]], gates: 1 }), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([false, 'a note this does not know']);
  });

  it('no dep-guard entry carries a dep-guard/ prefix: the gate codes carry none', () => {
    expect(LIFTED_NOTES.filter((entry) => entry.id.startsWith('dep-guard/'))).toEqual([]);
  });
});

/** The lines of the Limits block. */
const limitsOf = (text, surface) => {
  const { built, lines, reason } = buildSummary(text, { ...CONTEXT, surface });
  expect([built, reason]).toEqual([true, undefined]);
  const at = lines.indexOf('Limits of this run:');
  return at < 0 ? [] : lines.slice(at + 2, lines.indexOf('', at + 2));
};

describe('a note id that repeats is one line under Limits', () => {
  const DEP_HEADER = 'dependencies  dep-guard 0.23.0  exit 0  1ms';
  const SEC_HEADER = 'secrets  vault-guard 1.15.3  exit 0  1ms';
  const dep = (notes) => report({ token: 'pass', head: [DEP(CLEAN)], sections: [[DEP_HEADER, ...notes]], gates: 1 });

  it('a singular note is what it always was, byte for byte', () => {
    expect(limitsOf(dep(['  note lockfile-missing: no lockfile in a']))).toEqual([
      '- dependencies (dep-guard), note lockfile-missing: `no lockfile in a`',
    ]);
  });

  it('two ids interleaved: one line each, in the order each first appears, with its count and its first message', () => {
    expect(
      limitsOf(
        dep([
          '  note symlink-cycle: s1',
          '  note lockfile-missing: m1',
          '  note symlink-cycle: s2',
          '  note audit-limits: only one',
          '  note lockfile-missing: m2',
          '  note symlink-cycle: s3',
        ])
      )
    ).toEqual([
      '- dependencies (dep-guard), note symlink-cycle, 3 times, the first: `s1`',
      '- dependencies (dep-guard), note lockfile-missing, 2 times, the first: `m1`',
      '- dependencies (dep-guard), note audit-limits: `only one`',
    ]);
  });

  it('the same id with the same message is counted too, never dropped', () => {
    expect(limitsOf(dep(['  note lockfile-missing: same', '  note lockfile-missing: same']))).toEqual([
      '- dependencies (dep-guard), note lockfile-missing, 2 times: `same`',
    ]);
  });

  it('two notes about two packages say that the message shown is the first', () => {
    expect(
      limitsOf(dep(['  note lockfile-missing: package left has no lockfile', '  note lockfile-missing: package right has no lockfile']))
    ).toEqual(['- dependencies (dep-guard), note lockfile-missing, 2 times, the first: `package left has no lockfile`']);
  });

  it('one later message that differs is enough to say the first, wherever it comes', () => {
    expect(limitsOf(dep(['  note audit-limits: a', '  note audit-limits: b', '  note audit-limits: a']))).toEqual([
      '- dependencies (dep-guard), note audit-limits, 3 times, the first: `a`',
    ]);
  });

  it('messages that differ only past the length bound are still different messages', () => {
    const long = 'x'.repeat(500);
    const [line] = limitsOf(dep([`  note audit-limits: ${long}a`, `  note audit-limits: ${long}b`]));
    expect(line).toContain('note audit-limits, 2 times, the first: ');
  });

  it('one id under two gates is two lines, each with its own gate, count and first message', () => {
    const text = report({
      token: 'pass',
      head: [DEP(CLEAN), SEC(CLEAN)],
      sections: [
        [DEP_HEADER, '  ! conductor/blocking-count-mismatch: from dep', '  ! conductor/blocking-count-mismatch: from dep again'],
        [
          SEC_HEADER,
          '  ! conductor/blocking-count-mismatch: from sec',
          '  ! conductor/blocking-count-mismatch: from sec',
          '  ! conductor/blocking-count-mismatch: from sec',
        ],
      ],
      gates: 2,
    });
    expect(limitsOf(text)).toEqual([
      '- dependencies (dep-guard), note conductor/blocking-count-mismatch, 2 times, the first: `from dep`',
      '- secrets (vault-guard), note conductor/blocking-count-mismatch, 3 times: `from sec`',
    ]);
  });

  it('more than ten groups: ten lines, and the last line counts the notes left out, not the groups', () => {
    const ids = LIFTED_NOTES.filter((entry) => entry.gate === 'dependencies').slice(0, 12).map((entry) => entry.id);
    // Every id twice, so the two groups left out stand for four notes.
    const lines = limitsOf(dep([...ids, ...ids].map((id, i) => `  note ${id}: m${i}`)));
    expect(lines).toHaveLength(LIMITS_MAX + 1);
    expect(lines.slice(0, LIMITS_MAX)).toEqual(
      ids.slice(0, LIMITS_MAX).map((id, i) => `- dependencies (dep-guard), note ${id}, 2 times, the first: \`m${i}\``)
    );
    expect(lines[LIMITS_MAX]).toBe('- and 4 more in the full report: 4 about dependencies (dep-guard)');
  });

  it('an id two gates give takes a line under each, and the notes left out are counted under their own gate', () => {
    const own = LIFTED_NOTES.filter((entry) => entry.gate === 'dependencies').slice(0, LIMITS_MAX).map((entry) => entry.id);
    const shared = LIFTED_NOTES.filter((entry) => entry.gate === null).map((entry) => entry.id);
    // dependencies: ten lines of its own. secrets: six lines of two notes each,
    // under ids dependencies gives once too.
    const lines = limitsOf(
      report({
        token: 'pass',
        head: [DEP(CLEAN), SEC(CLEAN)],
        sections: [
          [DEP_HEADER, ...own.map((id) => `  note ${id}: x`), ...shared.slice(0, 6).map((id) => `  ! ${id}: a`)],
          [SEC_HEADER, ...shared.slice(0, 6).flatMap((id) => [`  ! ${id}: b`, `  ! ${id}: b`])],
        ],
        gates: 2,
      })
    );
    // Five lines of each are kept. Left out: eleven dependencies notes, and
    // one secrets line that stands for two.
    expect(lines).toEqual([
      ...own.slice(0, 5).map((id) => `- dependencies (dep-guard), note ${id}: \`x\``),
      ...shared.slice(0, 5).map((id) => `- secrets (vault-guard), note ${id}, 2 times: \`b\``),
      '- and 13 more in the full report: 11 about dependencies (dep-guard), 2 about secrets (vault-guard)',
    ]);
  });

  it('a first message over the length bound is cut as a singular one is, and hostile text stays inert', () => {
    const long = '`@someone` <b>|' + 'x'.repeat(500);
    const [alone] = limitsOf(dep([`  note audit-limits: ${long}`]));
    const [folded] = limitsOf(dep([`  note audit-limits: ${long}`, '  note audit-limits: short']));
    expect(folded).toBe(alone.replace('note audit-limits: ', 'note audit-limits, 2 times, the first: '));
    expect(folded).toContain(inert(long, 400));
  });

  it('ids that differ only by case are different ids', () => {
    const note = (id, message) => ({ group: 'g', text: `- g, note ${id}: ${message}`, note: { id, message, raw: message } });
    const limits = [note('Same', '`a`'), note('same', '`b`'), note('Same', '`c`')];
    expect(foldNotes(limits).map((entry) => entry.text)).toEqual(['- g, note Same, 2 times, the first: `a`', '- g, note same: `b`']);
    // And the closed lists match an id's case too: the other case is unknown.
    expect(buildSummary(dep(['  note Audit-Limits: x']), CONTEXT).reason).toBe('a note this does not know');
  });

  it('the comment and the step summary show the same lines, and the comment keeps every note in its full report', () => {
    const notes = ['  note audit-limits: first', '  note audit-limits: second', '  note lockfile-missing: third'];
    const text = dep(notes);
    expect(limitsOf(text, 'comment')).toEqual(limitsOf(text, 'step-summary'));
    const body = composeCommentBody(text, MARKER, CONTEXT, buildCommentBody);
    expect(body).toContain('- dependencies (dep-guard), note audit-limits, 2 times, the first: `first`');
    for (const line of notes) {
      expect(body).toContain(line);
    }
  });
});

describe('the Limits cap keeps every gate in view', () => {
  // Distinct ids, so none folds: the cap counts lines.
  const ids = LIFTED_NOTES.filter((entry) => entry.gate === 'dependencies').map((entry) => entry.id);
  const notes = (n) => ids.slice(0, n).map((id, i) => `  note ${id}: p${i}`);

  it('every gate with a lifted note keeps one line before any gate gets a second, and the rest are named by gate', () => {
    const text = report({
      token: 'pass',
      head: [DEP(CLEAN), INT(CLEAN)],
      sections: [['dependencies  dep-guard 0.23.0  exit 0  1ms', ...notes(12)], ['intent  intent-guard 1.13.1  exit 0  1ms', '  note intent-guard/warning: not frozen']],
      gates: 2,
    });
    const lines = buildSummary(text, CONTEXT).lines;
    const at = lines.indexOf('Limits of this run:');
    const block = lines.slice(at + 2, lines.indexOf('', at + 2));
    expect(block).toHaveLength(LIMITS_MAX + 1);
    expect(block).toContain('- intent (intent-guard), note intent-guard/warning: `not frozen`');
    expect(block[block.length - 1]).toBe('- and 3 more in the full report: 3 about dependencies (dep-guard)');
  });

  it('exactly LIMITS_MAX: all shown, no line about more', () => {
    const text = report({ token: 'pass', head: [DEP(CLEAN)], sections: [['dependencies  dep-guard 0.23.0  exit 0  1ms', ...notes(LIMITS_MAX)]], gates: 1 });
    expect(buildSummary(text, CONTEXT).lines.join('\n')).not.toContain('more in the full report');
  });
});

describe('qualifiers the verdict does not carry, in the row', () => {
  const dep = (lines) =>
    buildSummary(report({ token: 'pass', head: [DEP(CLEAN)], sections: [['dependencies  dep-guard 0.23.0  exit 0  1ms', ...lines]], gates: 1 }), CONTEXT).lines;

  it.each([
    ['dep-guard says it made no registry lookups', ['  mode diff   online false'], 'no registry lookups'],
    ['dep-guard makes no claim and conductor asked for none', ['  mode diff   online-flag not passed'], 'registry lookups not requested'],
    ['a threshold that is not dep-guard default', ['  threshold critical   suppressed 0   ignored 0'], 'threshold `critical`'],
    ['the threshold not reported', ['  threshold not reported   suppressed 0   ignored 0'], 'threshold not reported'],
  ])('%s', (_name, lines, cell) => {
    expect(tableRows(dep(lines))).toEqual([`| dependencies (dep-guard) | passed | ${cell} |`]);
  });

  it('the default threshold, and online lookups, say nothing', () => {
    expect(tableRows(dep(['  threshold medium   suppressed 0   ignored 0', '  mode diff   online true']))).toEqual(['| dependencies (dep-guard) | passed |  |']);
  });

  it('a threshold under another gate is not shown', () => {
    const lines = buildSummary(report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', '  threshold critical   suppressed 0   ignored 0']], gates: 1 }), CONTEXT).lines;
    expect(tableRows(lines)).toEqual(['| secrets (vault-guard) | passed |  |']);
  });

  it('an unfrozen draft contract and a base that is the git index', () => {
    const lines = buildSummary(
      report({
        token: 'pass',
        head: [INT(CLEAN)],
        sections: [['intent  intent-guard 1.13.1  exit 0  1ms', "  contract: the repository's own unfrozen draft .intent/contract.yaml (require-frozen: false)   base: none, the git index"]],
        gates: 1,
      }),
      CONTEXT
    ).lines;
    expect(tableRows(lines)).toEqual(['| intent (intent-guard) | passed | unfrozen draft contract; base: the git index |']);
  });

  it('a frozen contract whose path says unfrozen draft, on a base ref: nothing', () => {
    const lines = buildSummary(
      report({
        token: 'pass',
        head: [INT(CLEAN)],
        sections: [["intent  intent-guard 1.13.1  exit 0  1ms", "  contract: the repository's own frozen unfrozen draft base: none, the git index   base: main"]],
        gates: 1,
      }),
      CONTEXT
    ).lines;
    expect(tableRows(lines)).toEqual(['| intent (intent-guard) | passed |  |']);
  });

  it('a gate that could not run in the preview: one line above the table, in the report words', () => {
    const text = report({ token: 'pass', head: [SEC(CLEAN)], gates: 1 }) +
      ['', 'Preview under the proposed rules (does not affect the verdict)', 'preview: 1 gate(s), 0 finding(s), 1 could-not-run', '', 'secrets  vault-guard 1.15.3  DID NOT RUN (gate-failed)', '    x', ''].join('\n');
    const lines = buildSummary(text, CONTEXT).lines;
    expect(lines).toContain('- in the preview under the proposed rules, which does not affect the verdict: `secrets vault-guard 1.15.3 DID NOT RUN (gate-failed)`');
    expect(lines[0]).toBe('### Conductor: passed; see the lines about this run below; 1 of 1 gate ran');
  });
});

describe('why no summary, in fixed words', () => {
  const source = readFileSync(path.join(HERE, '..', 'lib', 'summary.mjs'), 'utf8');
  // The reason literals of every need() call: a string after a comma, a ? or
  // a :, closing the call or a ternary branch.
  const given = [
    ...source
      .split('need(')
      .slice(1)
      .flatMap((call) => [...call.slice(0, call.indexOf(');') + 2).matchAll(/[,?:]\s*'([^']+)'(?=\s*[):])/g)].map((m) => m[1])),
    ...[...source.matchAll(/new Unreadable\('([^']+)'\)/g)].map((m) => m[1]),
  ];

  it('every reason the reader gives has exactly one phrase', () => {
    expect(given.length).toBeGreaterThan(40);
    for (const reason of new Set([...given, 'unexpected error'])) {
      expect([reason, UNBUILT_REASONS.filter((entry) => entry.reasons.includes(reason)).length]).toEqual([reason, 1]);
    }
  });

  it('the line is the phrase for the reason, and never text from the report', () => {
    const forged = report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', '  note forged-id: forged words']], gates: 1 });
    const summary = buildSummary(forged, CONTEXT);
    expect(summary.lines).toEqual(['Summary not shown: the report has a note this version does not know, so only the full text below is given.']);
    expect(summary.lines[0]).not.toContain('forged');
    expect(unbuiltLine('a reason no one gives')).toBe(SUMMARY_UNBUILT);
  });
});

describe('the verdict sentence is never cut', () => {
  it('a long verdict whose escapes make it longer than the cap is shown whole', () => {
    const long = 'verdict: exit 0, every enabled gate ran and none blocked.' + RLO.repeat(300);
    const summary = buildSummary(report({ token: 'pass', head: [SEC(CLEAN)], verdict: long, gates: 1 }), CONTEXT);
    // Only the plain sentence is the plain pass: this one passes what ran.
    expect(summary.built).toBe(true);
    const shown = summary.lines.find((line) => line.startsWith("The report's verdict: "));
    expect(shown.endsWith('202e`')).toBe(true);
    expect(shown).not.toContain('...');
  });

  it('a verdict over the cap means no summary, never a cut one', () => {
    const long = 'verdict: exit 0, every enabled gate ran and none blocked.' + ' x'.repeat(800);
    expect(buildSummary(report({ token: 'pass', head: [SEC(CLEAN)], verdict: long, gates: 1 }), CONTEXT).reason).toBe(
      'a verdict sentence too long to show whole'
    );
  });
});

// Round five: a path a pull request chose never makes its summary vanish,
// the compact refusal, the existing-findings block, and the last gaps.
describe('a path with spaces in it, on the facts line', () => {
  it('a lockfile under a directory with three spaces in its name: the text belongs to the value before it', () => {
    const summary = buildSummary(demo('spaced-directory.txt'), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
  });

  it('inside the parentheses of a listed value, an unknown key is part of the value', () => {
    const text = report({ token: 'pass', head: [VUL(CLEAN)], sections: [['vulnerabilities  osv-scanner 2.6.0  exit 0  1ms', '  lockfiles 1 (a   sampledFiles 9/package-lock.json)   sources-with-findings 0']], gates: 1 });
    expect(buildSummary(text, CONTEXT).built).toBe(true);
  });

  it('a lifted fact after a value with spaces is still read', () => {
    const text = report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', '  filesScanned 5   patternsActive 59   placeholderSkips 2']], gates: 1 });
    expect(buildSummary(text, CONTEXT).lines).toContain('- secrets (vault-guard): `placeholderSkips 2`');
  });

  it('an unknown key at the start of the line is still no summary', () => {
    const text = report({ token: 'pass', head: [SEC(CLEAN)], sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', '  sampledFiles 1000   filesScanned 3']], gates: 1 });
    expect(buildSummary(text, CONTEXT).reason).toBe('a gate section line of no known shape');
  });
});

describe('a refused run with no gate lines', () => {
  it('the compact refusal the renderer prints: the refused heading and the verdict sentence, no table', () => {
    const summary = buildSummary(demo('refused-invalid-policy.txt'), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: could not run, so this is not a verdict on the change');
    expect(summary.lines[2]).toMatch(/^The report's verdict: `verdict: exit 2, the trust base ".*" could not be used, so no gate ran and nothing here is a result of any kind\.`$/);
    expect(summary.lines.some((line) => line.startsWith('| '))).toBe(false);
    expect(summary.lines).toContain(CLOSING);
  });

  it.each([
    ['a line of another shape under the refusal', (text) => text.replace('Nothing was checked.\n', 'Nothing was checked.\nsomething else\n')],
    ['a verdict sentence of another shape', (text) => text.replace('so no gate ran and nothing here is a result of any kind.', 'so all is well.')],
    ['a token other than could-not-run', (text) => text.replace('verdict-token: could-not-run', 'verdict-token: pass')],
    ['a version line of another shape', (text) => text.replace(/^conductor [^\n]*/, 'conductor 1.3.1 and more')],
    ['a lead line of another shape', (text) => text.replace(/\nconductor: refused the trust base [^\n]*/, '\nconductor: something else happened.')],
    ['no body under the lead line', (text) => text.split('\n').slice(0, 5).join('\n') + '\n'],
    ['a second run-level line', (text) => text.replace('no gate ran\n', 'no gate ran\nnew in this pull request: 1 (vulnerabilities gate; 0 already on the base)\n')],
  ])('%s: no summary', (_name, change) => {
    expect(buildSummary(change(demo('refused-invalid-policy.txt')), CONTEXT).built).toBe(false);
  });
});

describe('a refused run with a verdict sentence too long to show whole', () => {
  it('no summary, and the reason says why', () => {
    const text = demo('refused-invalid-policy.txt').replaceAll('27d3fe4e957be28533b14f4e09dac5c513d76528', 'r'.repeat(1500));
    expect(buildSummary(text, CONTEXT).reason).toBe('a verdict sentence too long to show whole');
  });
});

describe('the existing-findings block is one line about the run', () => {
  it('a block longer than a note is shown whole, not cut at the note length', () => {
    const words = Array.from({ length: 60 }, (_, n) => 'word' + n).join(' ');
    const text = report({
      token: 'pass',
      head: [SEC(CLEAN)],
      sections: [['secrets  vault-guard 1.15.3  exit 0  1ms'], ['existing findings: 2 on the base, not blocking.', '  ' + words]],
      gates: 1,
    });
    const lines = buildSummary(text, CONTEXT).lines;
    expect(lines).toContain('- `existing findings: 2 on the base, not blocking. ' + words + '`');
  });

  it('its wrapped lines are joined, and it is counted once', () => {
    const text = report({
      token: 'pass',
      head: [SEC(CLEAN)],
      sections: [['secrets  vault-guard 1.15.3  exit 0  1ms'], ['existing findings: 2 on the base, not blocking.', '  first: read them. A key that was ever', '  live must be rotated.']],
      gates: 1,
    });
    const lines = buildSummary(text, CONTEXT).lines;
    expect(lines).toContain('- `existing findings: 2 on the base, not blocking. first: read them. A key that was ever live must be rotated.`');
    expect(lines.filter((line) => line.startsWith('- '))).toHaveLength(1);
    const blocked = buildSummary(
      report({
        token: 'blocked (1)',
        head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/k a.js:1: m', nextStep('secrets', 'vault-guard')],
        sections: [['secrets  vault-guard 1.15.3  exit 1  1ms', '  BLOCKING  high      vault-guard/k  a.js:1:1', '      m'], ['existing findings: 1 blocking finding(s) in secrets.', '  a', '  b']],
        gates: 1,
      }),
      CONTEXT
    ).lines;
    expect(blocked[0]).toBe('### Conductor: blocked, 1 blocking finding in 1 of 1 enforced gate; 1 line about this run below');
  });
});

describe('the last gaps the mutations found', () => {
  const pass = (sectionLines, count = 0) =>
    report({
      token: 'pass',
      head: [SEC(CLEAN), ...(count > 0 ? [`findings: ${count} (0 blocking)`] : [])],
      sections: [['secrets  vault-guard 1.15.3  exit 0  1ms', ...sectionLines]],
      gates: 1,
    });

  it('a line at the same indent as the finding above it is no detail: no summary', () => {
    expect(buildSummary(pass([REPORTED, '    anything at all'], 1), CONTEXT).reason).toBe('a gate section line of no known shape');
  });

  it('an ignored count above 0 is shown in the row', () => {
    expect(tableRows(buildSummary(pass(['  threshold medium   suppressed 0   ignored 4']), CONTEXT).lines)).toEqual(['| secrets (vault-guard) | passed | ignored 4 |']);
  });

  it('the intent note line is listed under Limits', () => {
    const lines = buildSummary(
      report({ token: 'pass', head: [INT(CLEAN)], sections: [['intent  intent-guard 1.13.1  exit 0  1ms', '  contract: spec docs/specs/a.md   base: main', '  note: the spec changed since it was chosen']], gates: 1 }),
      CONTEXT
    ).lines;
    expect(lines).toContain('- intent (intent-guard): `note: the spec changed since it was chosen`');
  });

  it.each([
    ['a run of two spaces in the subject', '    report  low       vault-guard/k  a  b.js:2:3'],
    ['a cut subject', '    report  low       vault-guard/k  a...b.js:2:3'],
    ['a subject over the longest', `    report  low       vault-guard/k  ${'d/'.repeat(80)}a.js:2:3`],
  ])('a reported secrets finding with %s: its rule and no place', (_name, line) => {
    expect(tableRows(buildSummary(pass([line], 1), CONTEXT).lines)).toEqual(['| secrets (vault-guard) | passed | 1 reported, not blocking: `k` |']);
  });
});

describe('the README sample', () => {
  it('is demo 8 as rendered, whole, so it cannot drift', () => {
    const readme = readFileSync(path.join(HERE, '..', '..', 'README.md'), 'utf8');
    const start = readme.indexOf('```markdown\n### Conductor: blocked, 2 blocking');
    expect(start).toBeGreaterThan(0);
    const block = readme.slice(start + '```markdown\n'.length, readme.indexOf('```\n', start + 10));
    const rendered = buildSummary(demo('demo-pr-8.txt'), { commit: 'a1b2c3d'.padEnd(40, '0'), mergeOf: 'e4f5a6b'.padEnd(40, '0') }).lines;
    expect(block).toBe(rendered.join('\n').trimEnd() + '\n');
  });
});

describe('only a listed value may hold the separator, and only inside its parentheses', () => {
  const facts = (line, head = VUL(CLEAN), header = 'vulnerabilities  osv-scanner 2.6.0  exit 0  1ms') =>
    buildSummary(report({ token: 'pass', head: [head], sections: [[header, line]], gates: 1 }), CONTEXT);

  it('an unknown key after a scalar one means no summary, as before', () => {
    const sec = (line) => facts(line, SEC(CLEAN), 'secrets  vault-guard 1.15.3  exit 0  1ms');
    expect(sec('  filesScanned 0   sampled 10').reason).toBe('a gate section line of no known shape');
    expect(sec('  suppressed 0   sampled 10').reason).toBe('a gate section line of no known shape');
  });

  it('a scalar value outside its own shape means no summary', () => {
    expect(facts('  lockfiles 1 (a.lock)   sources-with-findings many').reason).toBe('a gate section line of no known shape');
  });

  const TAIL = '; counted by osv-scanner once per advisory per lockfile; expiry not reported by osv-scanner';
  const THRESHOLD = (n) => '  threshold any   suppressed ' + n + '   ignored 0';
  const osvToml = (line, suppressed = 2, header = 'vulnerabilities  osv-scanner 2.6.0  exit 0  1ms', head = VUL(CLEAN)) =>
    buildSummary(report({ token: 'pass', head: [head], sections: [[header, line, THRESHOLD(suppressed)]], gates: 1 }), CONTEXT);
  const IGNORED = '  lockfiles 1 (a.lock)   sources-with-findings 0   suppressed-by-osv-scanner.toml GHSA-x (accepted   for now)' + TAIL;

  const bullet = (ids, list, extra = '') =>
    '- vulnerabilities (osv-scanner): ' + ids.length + (ids.length === 1 ? ' advisory' : ' advisories') + ' ignored by osv-scanner.toml: ' +
    ids.map((id) => '`' + id + '`').join(', ') + extra + '. Reasons, as written in that file: `' + list + '`. ' +
    'Counted by osv-scanner once per advisory per lockfile; expiry not reported by osv-scanner.';

  it('the advisories osv-scanner.toml ignored: the row counts them and Limits names them', () => {
    const summary = osvToml(IGNORED, 1);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(tableRows(summary.lines)).toContain('| vulnerabilities (osv-scanner) | passed | 1 suppressed by osv-scanner.toml |');
    expect(summary.lines).toContain(bullet(['GHSA-x'], 'GHSA-x (accepted for now)'));
  });

  it('the not-scanned list the umbrella adds may follow the suppressions', () => {
    expect(osvToml(IGNORED + '   not-scanned 1 (b/requirements.txt)', 1).built).toBe(true);
  });

  it('every id is listed before the reasons, which are cut at the note length and marked; over 20, the rest are counted', () => {
    const ids = Array.from({ length: 23 }, (_, n) => 'GHSA-' + n);
    const many = ids.map((id) => id + ' (' + 'r'.repeat(70) + ')').join(', ');
    const summary = osvToml('  lockfiles 1 (a.lock)   sources-with-findings 0   suppressed-by-osv-scanner.toml ' + many + TAIL, 23);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const line = summary.lines.find((entry) => entry.includes('ignored by osv-scanner.toml'));
    expect(line.startsWith(bullet(ids.slice(0, 20), '').split('. Reasons')[0].replace('20 advisories', '23 advisories') + ', and 3 more ids in the full report. Reasons, as written in that file: `GHSA-0 (rrr')).toBe(true);
    expect(line).toContain("...`. Counted by osv-scanner");
  });

  it.each([
    ['more ids than the suppressed count', IGNORED.replace('GHSA-x (accepted', 'GHSA-y (b), GHSA-x (accepted'), 1],
    ['a count above the ids times the lockfiles', IGNORED, 2],
    ['the same id twice', IGNORED.replace('GHSA-x (accepted', 'GHSA-x (b), GHSA-x (accepted'), 2],
    ['an id of another shape', IGNORED.replace('GHSA-x (accepted', 'GHSA x (accepted'), 1],
    ['an entry with no parentheses', IGNORED.replace('GHSA-x (accepted   for now)', 'GHSA-x accepted'), 1],
  ])('the osv-scanner.toml ids with %s: no summary', (_name, line, suppressed) => {
    expect(osvToml(line, suppressed).reason).toBe('a gate section line of no known shape');
  });

  it('a real report whose long reasons come first still lists every id', () => {
    const summary = buildSummary(demo('osv-toml-long-reasons.txt'), CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    const line = summary.lines.find((entry) => entry.includes('ignored by osv-scanner.toml'));
    for (const id of ['GHSA-29mw-wpgm-hmr9', 'GHSA-35jh-r3h4-6jhm', 'GHSA-r5fr-rjxr-66jc', 'GHSA-xxjr-mmjv-4gpg']) {
      expect(line.split('. Reasons')[0]).toContain('`' + id + '`');
    }
  });

  it.each([
    ['a lockfiles value that is no count and list', '  lockfiles many   sources-with-findings 0', false],
    ['no lockfiles', '  lockfiles 0   sources-with-findings 0', true],
    ['the same key twice in a row', '  lockfiles 1 (a)   lockfiles 1 (b)   sources-with-findings 0', false],
    ['a packages-read that is no number', '  lockfiles 1 (a)   packages-read none', false],
    ['the suppressions with a space before the value', '  lockfiles 1 (a.lock)   sources-with-findings 0   suppressed-by-osv-scanner.toml  GHSA-x (a)' + TAIL, false],
  ])('the vulnerabilities facts with %s', (_name, line, built) => {
    expect(osvToml(line, 1).built).toBe(built);
  });

  it.each([
    ['the fixed tail missing', '  lockfiles 1 (a.lock)   sources-with-findings 0   suppressed-by-osv-scanner.toml GHSA-x (accepted)'],
    ['text after the fixed tail', IGNORED + '; and more'],
    ['an unknown key after the fixed tail', IGNORED + '   sampled 10'],
    ['not after sources-with-findings', '  lockfiles 1 (a.lock)   suppressed-by-osv-scanner.toml GHSA-x (accepted)' + TAIL],
    ['a key of its own gate after it, out of order', IGNORED + '   sources-with-findings 0'],
    ['a reason that holds a key of its own gate', '  lockfiles 1 (a.lock)   sources-with-findings 0   suppressed-by-osv-scanner.toml GHSA-x (x)   sources-with-findings 0)' + TAIL],
  ])('the osv-scanner.toml suppressions with %s: no summary', (_name, line) => {
    expect(osvToml(line).reason).toBe('a gate section line of no known shape');
  });

  it('the osv-scanner.toml suppressions with a suppressed count of 0: no summary', () => {
    expect(osvToml(IGNORED, 0).reason).toBe('a gate section line of no known shape');
  });

  it('the osv-scanner.toml suppressions in another gate section: no summary', () => {
    const line = '  filesScanned 3   suppressed-by-osv-scanner.toml GHSA-x (accepted)' + TAIL;
    expect(osvToml(line, 2, 'secrets  vault-guard 1.15.3  exit 0  1ms', SEC(CLEAN)).reason).toBe('a gate section line of no known shape');
  });

  it('a directory whose name holds a closing parenthesis and a fact of its own gate: no summary', () => {
    expect(facts('  lockfiles 1 (x)   not-scanned 1 (y/package-lock.json)   sources-with-findings 0').reason).toBe('a gate section line of no known shape');
  });

  it('the spaced directory still builds', () => {
    expect(buildSummary(demo('spaced-directory.txt'), CONTEXT).built).toBe(true);
  });

  it('a directory whose name holds a closing parenthesis and a fact of another gate cannot forge that fact: it is text in the list', () => {
    const summary = facts('  lockfiles 1 (x)   placeholderSkips 7/package-lock.json)   sources-with-findings 0');
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.join('\n')).not.toContain('placeholderSkips');
  });
});

describe('the drift score as intent-guard prints it', () => {
  const intent = (overall) =>
    buildSummary(
      report({
        token: 'pass',
        head: [INT(CLEAN)],
        sections: [['intent  intent-guard 1.13.1  exit 0  1ms', '  contractFound true   contractFrozen true   driftOverall ' + overall + '   driftAction proceed   budgetAction proceed']],
        gates: 1,
      }),
      CONTEXT
    );

  it.each(['0', '100', '42', '33.333333333333336', '0.000001', '1e-7', '2.5e-7'])('a score of %s: built', (overall) => {
    expect([intent(overall).built, intent(overall).reason]).toEqual([true, undefined]);
  });

  it.each(['101', '-1', '100.5', 'NaN', 'Infinity', '1e+21'])('a score of %s, which intent-guard cannot print: no summary', (overall) => {
    expect(intent(overall).reason).toBe('a gate section line of no known shape');
  });
});
