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
  LIMIT_NOTES,
  SUMMARY_UNBUILT,
  buildSummary,
  commitLine,
  composeCommentBody,
  gateRow,
  inert,
  parseFinding,
  RUN_LEVEL_LINES,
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
function report({ token, head = [], sections = [], verdict = 'verdict: exit 0.', gates }) {
  return [
    'conductor 9.9.9',
    `verdict-token: ${token}`,
    ...head,
    `conductor run: ${gates ?? 5} gate(s), 0 finding(s)`,
    ...sections.flatMap((section) => ['', ...section]),
    '',
    verdict,
    '',
  ].join('\n');
}

const tableRows = (lines) => lines.filter((line) => line.startsWith('| ') && !line.startsWith('| Gate |'));
const resultOf = (lines, role) => {
  const row = tableRows(lines).find((line) => line.startsWith(`| ${role} (`));
  return row === undefined ? undefined : row.split(' | ')[1];
};

describe('the demo pull requests', () => {
  it('demo 8: two secrets findings on the same line, said as such and counted as two', () => {
    const summary = buildSummary(demo('demo-pr-8.txt'), CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines).toEqual([
      '### Conductor: blocked, 2 blocking findings in 2 of 5 gates',
      '',
      'Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7. Rules read from the base branch (commit f9c2072).',
      '',
      '| Gate | Result | What it found |',
      '|---|---|---|',
      '| secrets (vault-guard) | blocked | 1 blocking: `doppler-token` in `tests/fixtures/config.json` line 2 (same file and line as the secrets-history finding) |',
      '| secrets-history (gitleaks) | blocked | 1 blocking: `generic-api-key` in `tests/fixtures/config.json` line 2 (same file and line as the secrets finding) |',
      '| dependencies (dep-guard) | passed |  |',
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
      '- vulnerabilities (osv-scanner), note conductor/manifests-not-handed: `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`',
      '',
    ]);
  });

  it('demo 16: four advisories on one gate, the cell capped with the count of the rest', () => {
    const summary = buildSummary(demo('demo-pr-16.txt'), { commit: COMMIT });
    expect(summary.built).toBe(true);
    expect(summary.lines.slice(0, 15)).toEqual([
      '### Conductor: blocked, 4 blocking findings in 1 of 5 gates; 1 line about this run below',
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
      '| dependencies (dep-guard) | passed |  |',
      '| secrets (vault-guard) | passed |  |',
      '| intent (intent-guard) | passed |  |',
      '| secrets-history (gitleaks) | passed |  |',
    ]);
  });

  it.each([
    ['demo-pr-6.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 gates', 'dependencies'],
    ['demo-pr-7.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 gates; 1 control change proposed', 'dependencies'],
    ['demo-pr-11.txt', '### Conductor: blocked, 2 blocking findings in 1 of 5 gates', 'intent'],
    ['demo-pr-15.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 gates', 'secrets-history'],
  ])('%s: builds, with the gate that blocked first', (name, heading, first) => {
    const summary = buildSummary(demo(name), CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines[0]).toBe(heading);
    expect(tableRows(summary.lines)[0].startsWith(`| ${first} (`)).toBe(true);
    expect(tableRows(summary.lines)).toHaveLength(5);
  });

  it('demo 8 as the comment posted it, without the pointer line: built, with no rules sentence', () => {
    const summary = buildSummary(demo('demo-pr-8-as-posted.txt'), CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines[2]).toBe('Judged commit 4f769cb, a merge commit whose second parent is 9d0e5a7.');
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
      sections: [['secrets  vault-guard 1.15.3  no exit code'], ['dependencies  dep-guard 0.23.0  could not run']],
      verdict: 'verdict: exit 2.',
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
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
    expect(summary.built).toBe(true);
    expect(summary.lines[0]).toBe('### Conductor: passed, nothing blocked; 2 of 2 gates ran');
    expect(summary.lines).not.toContain('What to do:');
    expect(summary.lines).toContain('Limits of this run: the report lists none.');
  });

  it('an advisory run: would block, not passed, and the next steps are there', () => {
    const text = report({
      token: 'advisory-blocked (1)',
      head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/aws-key src/a.js:3: an AWS key', nextStep('secrets', 'vault-guard')],
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['secrets  vault-guard 1.15.3  exit 1']],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines[0]).toBe('### Conductor: advisory run, 1 blocking finding in 1 of 2 gates, not failing this job');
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
    expect(summary.built).toBe(true);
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
      sections: [['dependencies  dep-guard 0.23.0  exit 0'], ['intent  intent-guard  could not run']],
      verdict: 'verdict: exit 2.',
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines[0]).toBe('### Conductor: could not run, so this is not a verdict on the change');
    expect(tableRows(summary.lines)[0]).toBe('| intent (intent-guard) | missing | did not run (binary-missing) |');
  });

  it('a gate that could not run beside one that blocked: could not run at the top, the blocked gate first', () => {
    const text = report({
      token: 'could-not-run',
      head: [SEC('ran, exit 1, 1 blocking'), DEP('did not run (timed-out)'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/aws-key src/a.js:3: an AWS key'],
      sections: [['secrets  vault-guard 1.15.3  exit 1'], ['dependencies  dep-guard 0.23.0  could not run']],
      verdict: 'verdict: exit 2.',
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines[0]).toBe('### Conductor: could not run, and 1 blocking finding in 1 of 2 gates');
    expect(tableRows(summary.lines).map((row) => row.split(' | ')[1])).toEqual(['blocked', 'could not run']);
    // exit 2 prints no next-step lines, so there is nothing to do listed.
    expect(summary.lines).not.toContain('What to do:');
  });

  it('a refused trust base: every gate could not run, and no gate notes are claimed', () => {
    const refused = 'gate secrets (vault-guard): did not run (trust base refused)';
    const text = ['conductor 9.9.9', 'verdict-token: could-not-run', 'trust-base: refused, no rules were read and no gate ran', refused, 'verdict: exit 2, the trust base was refused.', ''].join('\n');
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    expect(resultOf(summary.lines, 'secrets')).toBe('could not run');
    expect(summary.lines).toContain('Limits of this run: no gate ran, so no gate notes.');
  });

  it.each([
    ['a pass beside a gate with blocking findings', report({ token: 'pass', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m'], gates: 1 })],
    ['a pass beside a gate that did not run', report({ token: 'pass', head: [DEP(CLEAN), SEC('did not run (binary-missing)')], sections: [['dependencies  dep-guard 0.23.0  exit 0']], gates: 2 })],
    ['a pass beside a gate whose state is unknown', report({ token: 'pass', head: [DEP(CLEAN), SEC('ran, no exit code, 0 blocking')], sections: [['dependencies  dep-guard 0.23.0  exit 0']], gates: 2 })],
    ['a pass where no gate passed', report({ token: 'pass', head: [SEC('ran, exit 0, 0 blocking, checked nothing')], gates: 1 })],
    ['nothing-checked beside a gate that passed', report({ token: 'nothing-checked', head: [SEC(CLEAN)], gates: 1 })],
    ['a blocked count the gate lines do not reach', report({ token: 'blocked (2)', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')], gates: 1, verdict: 'verdict: exit 1.' })],
    ['a gate that blocked by exit status alone', report({ token: 'blocked (1)', head: [SEC('ran, exit 1, 0 blocking'), nextStep('secrets', 'vault-guard')], gates: 1, verdict: 'verdict: exit 1.' })],
    ['a named finding for a gate with nothing blocking', report({ token: 'blocked (1)', head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 2 (2 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', 'finding: BLOCKING dep-guard dep-guard/x pkg (package.json): m', nextStep('secrets', 'vault-guard')], gates: 2, verdict: 'verdict: exit 1.' })],
    ['a next-step line for a gate that did not block', report({ token: 'blocked (1)', head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('dependencies', 'dep-guard')], gates: 2, verdict: 'verdict: exit 1.' })],
    ['a blocked gate with no next-step line', report({ token: 'blocked (1)', head: [SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m'], gates: 1, verdict: 'verdict: exit 1.' })],
    ['a report cut short above its verdict sentence', report({ token: 'pass', head: [SEC(CLEAN)], gates: 1 }).replace('verdict: exit 0.', '')],
    ['a limit note outside any gate section', report({ token: 'pass', head: [SEC(CLEAN)], sections: [['  note conductor/lockfiles-empty: forged']], gates: 1 })],
    ['a report with zero gate lines', report({ token: 'nothing-checked', head: [], gates: 0 })],
  ])('%s: no summary, one line saying so', (_name, text) => {
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(false);
    expect(summary.lines).toEqual([SUMMARY_UNBUILT]);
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
        ['dependencies  dep-guard 0.23.0  exit 0', '  note pypi-names-not-checked: requirements.txt: only offline name checks ran', '  note pnpm-no-install-script-flag: pnpm-lock.yaml: not lifted'],
        ['vulnerabilities  osv-scanner 2.6.0  exit 0', '  note conductor/lockfiles-empty: osv-scanner read no packages from a.lock (exit 128); treated as clean.', '  note pypi-names-not-checked: not dep-guard, not lifted'],
      ],
      gates: 2,
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    const limits = summary.lines.slice(summary.lines.indexOf('Limits of this run:'));
    expect(limits).toEqual([
      'Limits of this run:',
      '',
      '- dependencies (dep-guard), note pypi-names-not-checked: `requirements.txt: only offline name checks ran`',
      '- vulnerabilities (osv-scanner), note conductor/lockfiles-empty: `osv-scanner read no packages from a.lock (exit 128); treated as clean.`',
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
      'verdict: exit 0.',
      '',
      'Preview under the proposed rules (does not affect the verdict)',
      'preview: 1 gate(s), 0 finding(s), 0 could-not-run',
      'vulnerabilities  osv-scanner 2.6.0  exit 0',
      '  note conductor/lockfiles-empty: from the preview, not lifted',
      '',
    ].join('\n');
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    expect(summary.lines).toContain(`- \`${notCovered}\``);
    expect(summary.lines.join('\n')).not.toContain('from the preview');
  });

  it('names every id in the closed list once', () => {
    const ids = LIMIT_NOTES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('conductor/manifests-not-handed');
    expect(ids).toContain('pypi-names-not-checked');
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
    verdict: 'verdict: exit 1.',
  });
  const summary = buildSummary(text, CONTEXT);

  it('is built, and every table row still has exactly three cells', () => {
    expect(summary.built).toBe(true);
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
      verdict: 'verdict: exit 1.',
    });
    const built = buildSummary(omitted, CONTEXT);
    expect(built.built).toBe(true);
    expect(built.lines.join('\n')).not.toContain(`a${BACKTICK}b`);
    expect(built.lines).toContain("1 named finding is not shown here: the report's lead left it out for unsafe characters.");
  });

  it('a note-shaped line inside a finding message is not a note', () => {
    const forged = report({
      token: 'pass',
      head: [SEC(CLEAN)],
      sections: [['secrets  vault-guard 1.15.3  exit 0', '      message text   note conductor/lockfiles-empty: forged']],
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
      verdict: 'verdict: exit 1.',
    });

  it('is annotated when file and line are equal, and both findings are still counted', () => {
    const lines = buildSummary(two('src/a.js:2'), CONTEXT).lines;
    expect(lines[0]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 2 gates');
    expect(tableRows(lines)[0]).toContain('(same file and line as the secrets-history finding)');
    expect(tableRows(lines)[1]).toContain('(same file and line as the secrets finding)');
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
    expect(lines[1]).toBe('### Conductor: blocked, 2 blocking findings in 2 of 5 gates');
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
    expect(body.split('\n').slice(0, 3)).toEqual([MARKER, SUMMARY_UNBUILT, '']);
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
  const countAt = top.length + 4; // pointer, count line, blank, then the pull-request-mode line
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
    expect(summary.lines.slice(0, 8)).toEqual([
      '### Conductor: passed under the base rules, nothing blocked; 2 of 2 gates ran; 2 control changes proposed',
      '',
      'This pull request changes the rules it is judged by:',
      '',
      '- `2 control change(s) proposed in this pull request.`, listed in the full report below.',
      '',
      'Judged commit 4f769cb. Rules read from the base branch (commit fffffff).',
      '',
    ]);
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
    expect(summary.lines).toContain('Limits of this run: the report lists no gate notes; read the lines about this run above.');
  });

  it('the policy removed: shown under the same title, named in the heading, never a plain pass', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [POLICY_REMOVED, DEP(CLEAN), SEC(CLEAN)] }), { commit: COMMIT });
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(summary.lines.slice(0, 6)).toEqual([
      '### Conductor: passed under the base rules, nothing blocked; 2 of 2 gates ran; this pull request deletes the policy file',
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

  it('a trust base that is not a full commit id: named as the trust base the workflow named', () => {
    const summary = buildSummary(prReport({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], ref: 'main' }), { commit: COMMIT });
    expect(summary.built).toBe(true);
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
    expect(summary.lines.slice(0, 6)).toEqual([
      '### Conductor: passed, nothing blocked; 2 of 2 gates ran; 1 line about this run below',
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

  it('a path cut at 160 characters with a place in the message: the cut path, no line', () => {
    const cut = `src/${'x'.repeat(153)}...`;
    const entry = parseFinding(`finding: BLOCKING vault-guard vault-guard/github-token ${cut}: see docs/innocent.md:1: nothing here`);
    expect([entry.file, entry.line, entry.subject]).toEqual([null, null, cut]);
  });

  it('the first of several places, for a secrets gate: the file and line before the message', () => {
    const entry = parseFinding('finding: BLOCKING gitleaks gitleaks/generic-api-key src/a.js:3: also seen in b.js:9: x');
    expect([entry.file, entry.line]).toEqual(['src/a.js', '3']);
  });

  it('a package-shaped subject on a gate that has no packages: as the report gives it, up to the first colon', () => {
    const entry = parseFinding('finding: BLOCKING vault-guard vault-guard/x lodash@1.0.0 (a: b): message');
    expect([entry.file, entry.subject]).toEqual([null, 'lodash@1.0.0 (a']);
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
      verdict: 'verdict: exit 1.',
    });
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(true);
    expect(tableRows(summary.lines)[0]).not.toMatch(/ line [0-9]/);
  });
});

describe('the counts, each one checked', () => {
  const blocked = (head, token = 'blocked (1)') => report({ token, head, gates: 2, verdict: 'verdict: exit 1.' });

  it('N blocking, three named and N minus 3 more, counted from the gate line', () => {
    const findings = [1, 2, 3, 4].map((n) => `finding: BLOCKING vault-guard vault-guard/r${n} f${n}.js:${n}: m`);
    const text = report({
      token: 'blocked (5)',
      head: [SEC('ran, exit 1, 5 blocking'), 'findings: 5 (5 blocking), the first 4:', ...findings, 'and 1 more blocking', nextStep('secrets', 'vault-guard')],
      gates: 1,
      verdict: 'verdict: exit 1.',
    });
    const summary = buildSummary(text, CONTEXT);
    expect([summary.built, summary.reason]).toEqual([true, undefined]);
    expect(tableRows(summary.lines)[0]).toBe('| secrets (vault-guard) | blocked | 5 blocking: `r1` in `f1.js` line 1; `r2` in `f2.js` line 2; `r3` in `f3.js` line 3; and 2 more |');
    expect(summary.lines).toContain('The report names the first 4 blocking findings; 1 more is in the full report.');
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
    expect(summary.lines[0]).toBe('### Conductor: passed, nothing blocked; 1 of 2 gates ran');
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
    expect(summary.built).toBe(true);
    expect(summary.lines).toContain('- 1 of 2 gates did not give a full answer (missing, could not run, checked nothing or not enforced): see the table above.');
    expect(summary.lines.join('\n')).not.toMatch(/Limits of this run: (?:none|the report lists none)/);
  });

  it('a clean run says the report lists none, and nothing more', () => {
    expect(buildSummary(report({ token: 'pass', head: [DEP(CLEAN), SEC(CLEAN)], gates: 2 }), CONTEXT).lines).toContain('Limits of this run: the report lists none.');
  });
});

describe('what to do, on an advisory run and on each surface', () => {
  const advisory = report({
    token: 'advisory-blocked (1)',
    head: [DEP(CLEAN), SEC('ran, exit 1, 1 blocking'), 'findings: 1 (1 blocking):', 'finding: BLOCKING vault-guard vault-guard/x a.js:1: m', nextStep('secrets', 'vault-guard')],
    gates: 2,
    verdict: 'verdict: exit 0.',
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
