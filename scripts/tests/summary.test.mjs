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
} from '../lib/summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures', 'summary');
const demo = (name) => readFileSync(path.join(FIXTURES, name), 'utf8');

const COMMIT = '4f769cb0'.padEnd(40, '1');
const HEAD_SHA = '9d0e5a7c'.padEnd(40, '2');
const CONTEXT = { commit: COMMIT, mergeOf: HEAD_SHA, prHead: HEAD_SHA };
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
      "Judged commit 4f769cb, the merge of this pull request's head 9d0e5a7 into its base. Rules read from the base branch (commit f9c2072).",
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
      `- secrets (vault-guard) blocked. Full report: add \`--gate secrets --verbose\` to the same command. Where to record a reviewed finding: ${RUNBOOK}`,
      `- secrets-history (gitleaks) blocked. Full report: add \`--gate secrets-history --verbose\` to the same command. Where to record a reviewed finding: ${RUNBOOK}`,
      '',
      'Limits of this run:',
      '',
      '- vulnerabilities (osv-scanner), note conductor/manifests-not-handed: `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`',
      '',
    ]);
  });

  it('demo 16: four advisories on one gate, the cell capped with the count of the rest', () => {
    const summary = buildSummary(demo('demo-pr-16.txt'), { commit: COMMIT, prHead: COMMIT });
    expect(summary.built).toBe(true);
    expect(summary.lines.slice(0, 11)).toEqual([
      '### Conductor: blocked, 4 blocking findings in 1 of 5 gates',
      '',
      'Judged commit 4f769cb, the head of this pull request. Rules read from the base branch (commit f9c2072).',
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
    ['demo-pr-7.txt', '### Conductor: blocked, 1 blocking finding in 1 of 5 gates', 'dependencies'],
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
    expect(summary.lines[2]).toBe("Judged commit 4f769cb, the merge of this pull request's head 9d0e5a7 into its base.");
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
    expect(summary.lines).toContain('Limits of this run: none.');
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
    expect(summary.lines[0]).toBe('### Conductor: nothing checked, so exit 0 here is not a clean result');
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
    ['a note that could not produce a report (the Action could not run)', 'Conductor did not produce a report on this run, so there is nothing to show here.\n'],
    ['an empty report', ''],
    ['a one-line clean summary', 'conductor: clean, nothing blocked. 2 gate(s) ran.\n'],
  ])('%s: no summary, one line saying so', (_name, text) => {
    const summary = buildSummary(text, CONTEXT);
    expect(summary.built).toBe(false);
    expect(summary.lines).toEqual([SUMMARY_UNBUILT]);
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
    [{ commit: COMMIT, prHead: COMMIT }, 'Judged commit 4f769cb, the head of this pull request.'],
    [CONTEXT, "Judged commit 4f769cb, the merge of this pull request's head 9d0e5a7 into its base."],
    [{ commit: COMMIT, mergeOf: COMMIT, prHead: HEAD_SHA }, 'Judged commit 4f769cb.'],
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

  it('a report it cannot read: the marker, one line, then today\'s body unchanged', () => {
    const text = 'Conductor did not produce a report on this run, so there is nothing to show here.\n';
    const body = composeCommentBody(text, MARKER, CONTEXT, buildCommentBody);
    expect(body).toBe([MARKER, SUMMARY_UNBUILT, '', buildCommentBody(text, MARKER).slice(MARKER.length + 1)].join('\n'));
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
    const result = run(['--report', file, '--commit', COMMIT, '--merge-of', HEAD_SHA, '--pr-head', HEAD_SHA]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${buildSummary(demo('demo-pr-8.txt'), CONTEXT).lines.join('\n')}\n`);
  });

  it('prints the one unbuilt line, and exits 0, for a report that is not there', () => {
    const result = run(['--report', path.join(os.tmpdir(), 'conductor-no-such-report.txt')]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${SUMMARY_UNBUILT}\n`);
  });
});
