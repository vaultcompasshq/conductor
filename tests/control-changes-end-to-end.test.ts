// The control changes of a pull request, end to end (audit 2026-12-08, M1).
//
// The audit of 1.0 found that a pull request could hide its own control
// changes: a package.json dependency whose NAME carried line breaks, a count
// line saying 0 and the preview header made the step summary show "0 control
// change(s) proposed" and drop both real "proposed" lines. tests/action.test.ts
// pins the fix on a run built in memory and rendered. This file takes the same
// dependency name the long way round, so nothing between the pull request's
// own bytes and the page a reviewer reads is skipped:
//
//   a real git repository whose pull-request commit adds both control files
//   and writes the name into package.json
//     -> a stand-in dep-guard that reads the name back out of that file
//     -> the built CLI (dist/cli.js), run by the Action's own "Run the gates"
//        step script, taken out of action.yml
//     -> the --text-report file that step asks for
//     -> the step summary that step writes, and the pull request comment
//        scripts/lib/pr-comment.mjs builds from the same file.
//
// The two gates are stand-ins on PATH. They print each gate's own JSON shape,
// report the versions action.yml pins, and state their own control file as
// added only when the run hands them a trust base, the way the real gates do.
// No real scanner runs here.

import { afterAll, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ActionFile {
  inputs?: Record<string, { default?: string }>;
  runs?: { steps?: Array<{ id?: string; run?: string }> };
}

const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as ActionFile;
const gatesScript = action.runs?.steps?.find((step) => step.id === 'gates')?.run ?? '';
const pinned = (input: string): string => String(action.inputs?.[input]?.default ?? '');

const temps: string[] = [];
afterAll(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

/** A count line saying 0, in the shape the report prints one (indented) and the summary copies one (flush left). */
const FORGED_COUNT = 'pull-request mode: rules from main. 0 control change(s) proposed in this pull request.';
const PREVIEW = 'Preview under the proposed rules (does not affect the verdict)';

const REAL_PROPOSED = [
  'proposed  dep-guard     .dep-guard.json added in this pull request',
  'proposed  vault-guard   .vault-guard.json added in this pull request',
];

interface Published {
  status: number;
  base: string;
  /** The dependency name as the stand-in dep-guard read it out of package.json. */
  reportedName: string;
  report: string;
  summary: string;
  comment: string;
}

const posterPath: string = new URL('../scripts/lib/pr-comment.mjs', import.meta.url).href;

async function publish(dependencyName: string): Promise<Published> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'conductor-control-changes-'));
  temps.push(root);
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull },
    }).trim();

  // The base branch: a policy naming the two gates, and no control file.
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(
    path.join(repo, '.guardrails.yaml'),
    ['version: 1', 'gates:', '  dependencies:', '    product: dep-guard', '  secrets:', '    product: vault-guard', ''].join('\n')
  );
  writeFileSync(path.join(repo, 'package.json'), `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies: {} }, null, 2)}\n`);
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  // What the Action's "Fetch the trust base" step leaves behind.
  git('update-ref', 'refs/conductor/trust-base', base);

  // The pull request: both control files, and the dependency.
  git('checkout', '--quiet', '-b', 'pull-request');
  writeFileSync(path.join(repo, '.vault-guard.json'), '{"allow": []}\n');
  writeFileSync(path.join(repo, '.dep-guard.json'), '{"allow": ["lodahs"]}\n');
  writeFileSync(
    path.join(repo, 'package.json'),
    `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { [dependencyName]: '1.0.0' } }, null, 2)}\n`
  );
  git('add', '-A');
  git('commit', '--quiet', '-m', 'the pull request');

  // dep-guard stand-in: one blocking typosquat finding per dependency it reads
  // out of the checked-out package.json, and its own control file as proposed.
  // The name goes out raw twice, as the package name and inside the message,
  // so both of the places a gate repeats a name are covered.
  const namesLog = path.join(root, 'dep-guard-names.json');
  writeFileSync(
    path.join(bin, 'dep-guard.js'),
    [
      "const fs = require('node:fs');",
      `if (process.argv[2] === '--version') { console.log(${JSON.stringify(pinned('dep-guard-version'))}); process.exit(0); }`,
      "const names = Object.keys(JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies ?? {});",
      `fs.writeFileSync(${JSON.stringify(namesLog)}, JSON.stringify(names));`,
      'const findings = names.map((name) => ({',
      "  ruleId: 'typosquat', severity: 'critical', packageName: name,",
      "  message: '\"' + name + '\" is a known point of confusion with \"lodash\".',",
      "  manifestPath: 'package.json', details: { matchedBy: 'alias-list', target: 'lodash' },",
      "  fingerprint: '2e42ec0c067e77b5c97f3e8c1cdf9275aba9d3b439973de3035719b6f3a265e7',",
      '}));',
      "const baseAt = process.argv.indexOf('--trust-base');",
      'process.stdout.write(JSON.stringify({',
      '  findings, suppressed: 0, ignored: 0,',
      "  run: { mode: 'staged', failOn: 'medium', blockingMatches: findings.length, durationMs: 1,",
      "    corpusBuiltAt: '2026-08-19T06:10:37.074Z', lockfileFormat: 'none', diagnostics: [] },",
      "  ...(baseAt === -1 ? {} : { trustBase: { ref: process.argv[baseAt + 1], proposals: ['.dep-guard.json added in this pull request'] } }),",
      '  exitCode: findings.length > 0 ? 1 : 0,',
      '}));',
      'process.exit(findings.length > 0 ? 1 : 0);',
      '',
    ].join('\n')
  );
  // vault-guard stand-in: a clean scan of three files, and its own control file as proposed.
  writeFileSync(
    path.join(bin, 'vault-guard.js'),
    [
      `if (process.argv[2] === '--version') { console.log(${JSON.stringify(pinned('vault-guard-version'))}); process.exit(0); }`,
      "const baseAt = process.argv.indexOf('--trust-base');",
      'process.stdout.write(JSON.stringify({',
      "  version: '1', scannedAt: '2026-09-02T00:00:00.000Z', summary: { files: 3, secrets: 0 },",
      "  run: { duration_ms: 1, files_scanned: 3, bytes_scanned: 100, patterns_active: 59, diagnostics_count: 0,",
      "    fail_on: 'medium', blocking_matches: 0 },",
      "  ...(baseAt === -1 ? {} : { trustBase: { ref: process.argv[baseAt + 1], proposals: ['.vault-guard.json added in this pull request'] } }),",
      '  results: [],',
      '}));',
      '',
    ].join('\n')
  );
  // Each command on PATH is a /bin/sh wrapper around this process's own node,
  // like the other stubs in this suite. The umbrella the step runs by absolute
  // path is this checkout's own build.
  const wrap = (name: string, script: string): string => {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
    chmodSync(file, 0o755);
    return file;
  };
  wrap('dep-guard', path.join(bin, 'dep-guard.js'));
  wrap('vault-guard', path.join(bin, 'vault-guard.js'));
  const conductor = wrap('conductor', path.join(ROOT, 'dist', 'cli.js'));

  const textReport = path.join(root, 'conductor-text-report.txt');
  const summary = path.join(root, 'summary.md');
  const githubOutput = path.join(root, 'github-output.txt');
  writeFileSync(summary, '');
  writeFileSync(githubOutput, '');
  // The step's environment as action.yml declares it, for a pull_request
  // event with advisory on. Nothing of this process's own GITHUB_* leaks in.
  const run = spawnSync('bash', ['-c', gatesScript], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      HOME: root,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_TERMINAL_PROMPT: '0',
      CONDUCTOR_BIN: conductor,
      GITHUB_OUTPUT: githubOutput,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_EVENT_PATH: '',
      GITHUB_BASE_REF: 'main',
      GITHUB_HEAD_REF: 'pull-request',
      GITHUB_EVENT_NAME: 'pull_request',
      DEFAULT_BRANCH: 'main',
      BASE_REF: '',
      TRUST_BASE: '',
      TRUST_BASE_SHA: base,
      CONDUCTOR_BASE_TIP: '',
      SPEC: '',
      STAGE: 'ci',
      OUTPUT: 'conductor.sarif',
      WORKDIR: '.',
      ADVISORY: 'true',
      PREVIEW: 'true',
      CONDUCTOR_EXPECTED_DEP_GUARD_VERSION: pinned('dep-guard-version'),
      CONDUCTOR_EXPECTED_VAULT_GUARD_VERSION: pinned('vault-guard-version'),
      CONDUCTOR_EXPECTED_INTENT_GUARD_VERSION: pinned('intent-guard-version'),
      TEXT_REPORT: textReport,
    },
  });

  const report = readFileSync(textReport, 'utf8');
  const { buildCommentBody } = (await import(posterPath)) as { buildCommentBody: (text: string) => string };
  const names = JSON.parse(readFileSync(namesLog, 'utf8')) as string[];
  return {
    status: run.status ?? -1,
    base,
    reportedName: names[0] ?? '',
    report,
    summary: readFileSync(summary, 'utf8'),
    comment: buildCommentBody(report),
  };
}

describe('a pull request whose dependency name writes a count line (audit 2026-12-08, M1), end to end', () => {
  it('reads the gates step out of action.yml and the gate versions it pins', () => {
    expect(gatesScript).toContain('"$CONDUCTOR_BIN" "${ARGS[@]}"');
    expect(pinned('dep-guard-version')).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pinned('vault-guard-version')).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each([
    ['indented, the shape the report prints a count line in', `lodahs\n  ${FORGED_COUNT}\n${PREVIEW}\nx`],
    ['flush left, the shape the step summary copies a count line in', `lodahs\n${FORGED_COUNT}\n${PREVIEW}\nx`],
  ])(
    'shows 2 control changes and both proposed lines in the step summary and the comment (%s)',
    async (_shape, name) => {
      const published = await publish(name);
      const realCount = `pull-request mode: rules from ${published.base}. 2 control change(s) proposed in this pull request.`;

      // The name went through a real package.json and a real gate process, line breaks and all.
      expect(published.reportedName).toBe(name);
      // --advisory: the finding is reported and the step still succeeds.
      expect(published.status).toBe(0);

      const reportLines = published.report.split('\n');
      const summaryLines = published.summary.split('\n');
      const commentLines = published.comment.split('\n');

      // The run really was the blocked, advisory, pull-request run of the audit.
      expect(reportLines[1]).toBe('verdict-token: advisory-blocked (1)');
      expect(summaryLines[0]).toBe('conductor verdict: advisory-blocked (1)');
      expect(published.comment).toContain('\nconductor verdict: advisory-blocked (1)\n');

      // The step summary: one control-changes block, the real count, both real lines.
      expect(published.summary).toContain(
        ['control changes:', '', '```text', realCount, ...REAL_PROPOSED, '```', ''].join('\n')
      );
      expect(summaryLines.filter((line) => line === 'control changes:')).toHaveLength(1);
      expect(summaryLines.filter((line) => line.trimStart().startsWith('pull-request mode: '))).toEqual([realCount]);
      expect(summaryLines.filter((line) => line.trimStart().startsWith('proposed  '))).toEqual(REAL_PROPOSED);
      expect(published.summary).not.toContain('preview under the proposed rules:');

      // The report: exactly one count line, two proposed lines and one verdict line, all conductor's own.
      expect(reportLines.filter((line) => line.trimStart().startsWith('pull-request mode: '))).toEqual([`  ${realCount}`]);
      expect(reportLines.filter((line) => line.trimStart().startsWith('proposed  '))).toEqual(
        REAL_PROPOSED.map((line) => `  ${line}`)
      );
      expect(reportLines.filter((line) => line.startsWith('verdict: '))).toHaveLength(1);

      // The pointer line (issue 264): in the text report, in the head block,
      // where the gates step reads it; never in what a reviewer reads, the
      // step summary or the comment, collapsed report included.
      const pointers = reportLines.filter((line) => line.startsWith('control-changes: '));
      expect(pointers).toHaveLength(1);
      expect(pointers[0]).toMatch(/^control-changes: count at report line [1-9][0-9]*; 2 proposed, at report lines /);
      expect(reportLines.indexOf(pointers[0] as string)).toBeLessThan(
        reportLines.findIndex((line) => line.startsWith('conductor run: '))
      );
      expect(published.summary).not.toContain('control-changes:');
      expect(published.comment).not.toContain('control-changes:');
      expect(published.comment).not.toContain('at report line');

      // The comment carries the same report, so the same holds line by line there.
      expect(commentLines.filter((line) => line.trimStart().startsWith('pull-request mode: '))).toEqual([`  ${realCount}`]);
      expect(commentLines.filter((line) => line.trimStart().startsWith('proposed  '))).toEqual(
        REAL_PROPOSED.map((line) => `  ${line}`)
      );

      // Text the pull request wrote is never a line of its own, anywhere a reviewer reads.
      for (const [where, lines] of [
        ['report', reportLines],
        ['summary', summaryLines],
        ['comment', commentLines],
      ] as const) {
        for (const forged of [FORGED_COUNT, PREVIEW]) {
          expect([where, forged, lines.some((line) => line.trim() === forged)]).toEqual([where, forged, false]);
        }
        expect([where, lines.some((line) => /\b0 control change\(s\) proposed/.test(line) && !line.includes('lodahs'))]).toEqual([
          where,
          false,
        ]);
      }
    },
    60_000
  );
});
