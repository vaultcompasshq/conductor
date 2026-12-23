// The stated reason a gate that could not run gives: which stderr line is
// quoted as "gate said". Built from captured real bytes (colour codes kept,
// tests/fixtures/stated-reason-captures.json) and a few constructed cases,
// each named so. Reporting only: the second half proves the rule decides
// nothing.

import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GATE_SAID_MAX_CHARS, gateStatedReason, runGate } from '../src/gate-runner.js';
import { normalizeFailedGate } from '../src/normalize.js';
import { gateLogLines, renderText, verdictToken } from '../src/output-text.js';
import type { GatePolicy, Policy } from '../src/policy.js';
import { runAll, type RunResult } from '../src/run.js';
import { stubGate } from './helpers/stub-gate.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAPTURES = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'stated-reason-captures.json'), 'utf8')) as Record<
  string,
  { stderr: string }
>;
const captured = (name: string): string => {
  const entry = CAPTURES[name];
  if (entry === undefined) {
    throw new Error(`no capture ${name}`);
  }
  return entry.stderr;
};

const VAULT_INCOMPLETE = captured('vault-guard-1.10.0-incomplete');
const VAULT_NOTE_INCOMPLETE = captured('vault-guard-1.10.0-note-then-incomplete');
const GITLEAKS_OWN_TIMEOUT = captured('gitleaks-8.30.1-own-timeout');
const GITLEAKS_RENAMES = captured('gitleaks-8.30.1-rename-limit');
const OSV_TRUNCATED = captured('osv-scanner-2.4.0-truncated-lockfile');
const OSV_UNREACHABLE = captured('osv-scanner-2.6.0-database-unreachable');
const OSV_UNREACHABLE_WITH_CONFIG = captured('osv-scanner-2.6.0-database-unreachable-with-config');
/** The two rename warnings alone, cut from the capture. */
const RENAME_LINES_ONLY = GITLEAKS_RENAMES.split('\n').slice(0, 2).join('\n') + '\n';
/** vault-guard's upgrade note, its three captured lines, colour codes kept. */
const VAULT_NOTE_ONLY = VAULT_NOTE_INCOMPLETE.split('\n').slice(0, 3).join('\n') + '\n';

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-stated-'));
  temps.push(dir);
  return dir;
}

describe('gateStatedReason names the cause, not the first line', () => {
  it('captured vault-guard 1.10.0 INCOMPLETE: joins the file lines across the colour-only blank line', () => {
    const said = gateStatedReason(VAULT_INCOMPLETE, null, true) ?? '';
    expect(said.startsWith(
      'INCOMPLETE: 1 file(s) or target(s) could not be read and were not scanned sub/locked.txt ' +
        "Error: EACCES: permission denied, open '<repo>/sub/locked.txt'"
    )).toBe(true);
    expect(said.length).toBe(GATE_SAID_MAX_CHARS);
    expect(said.endsWith('...')).toBe(true);
  });

  it('captured vault-guard 1.10.0 upgrade note before INCOMPLETE: the note block is skipped', () => {
    const said = gateStatedReason(VAULT_NOTE_INCOMPLETE, null, true) ?? '';
    expect(said.startsWith('INCOMPLETE: 1 file(s) or target(s) could not be read')).toBe(true);
    expect(said).not.toContain('note:');
    expect(said).not.toContain('would have failed before');
  });

  it('the captured note block then a plain reason (constructed): the continuation lines are skipped too', () => {
    const said = gateStatedReason(`${VAULT_NOTE_ONLY}error: the baseline file could not be read\n`, null, true);
    expect(said).toBe('error: the baseline file could not be read');
  });

  it('a note block, a blank line, then an indented real reason (constructed): the reason is chosen', () => {
    expect(gateStatedReason('note: something informational\n\n   the real reason is here\n', null, false)).toBe(
      'the real reason is here'
    );
  });

  it('the same with CRLF line ends (constructed): a carriage-return-only line is blank', () => {
    expect(gateStatedReason('note: something informational\r\n\r\n   the real reason is here\r\n', null, false)).toBe(
      'the real reason is here'
    );
  });

  it('captured gitleaks rename warnings then an INF line: the INF line, never the warning', () => {
    expect(gateStatedReason(GITLEAKS_RENAMES, null, false)).toBe('10:19AM INF 2 commits scanned.');
  });

  it('the captured rename warnings then another WRN line (constructed): only the rename warnings are skipped', () => {
    expect(gateStatedReason(`${RENAME_LINES_ONLY}10:19AM WRN the git log could not be read\n`, null, false)).toBe(
      '10:19AM WRN the git log could not be read'
    );
  });

  it("captured gitleaks own --timeout: the ERR line, after the INF line before it", () => {
    expect(gateStatedReason(GITLEAKS_OWN_TIMEOUT, null, false)).toBe(
      "10:19AM ERR failed to scan Git repository error='context deadline exceeded'"
    );
  });

  it('an ERR line after an INF line (constructed): the ERR line', () => {
    expect(
      gateStatedReason("10:00AM INF 3 commits scanned.\n10:00AM ERR [git] fatal: bad revision 'x'\n", null, false)
    ).toBe("10:00AM ERR [git] fatal: bad revision 'x'");
  });

  it('only informational lines, with a JSON reason on stdout: the stdout reason', () => {
    expect(gateStatedReason(RENAME_LINES_ONLY, JSON.stringify({ reason: 'from stdout' }), true)).toBe('from stdout');
    expect(gateStatedReason(VAULT_NOTE_ONLY, JSON.stringify({ run: { reason: 'nested' } }), true)).toBe('nested');
  });

  it('only informational lines and no stdout: no excerpt at all', () => {
    expect(gateStatedReason(RENAME_LINES_ONLY, null, false)).toBeNull();
    expect(gateStatedReason(VAULT_NOTE_ONLY, '', true)).toBeNull();
  });

  // Audit 2026-10-18 N4: osv-scanner 2.4.0's first stderr line is always
  // its walk banner, so "gate said" quoted that on every could-not-run.
  it('captured osv-scanner 2.4.0 truncated lockfile: the extraction error, never the progress lines', () => {
    expect(gateStatedReason(OSV_TRUNCATED, null, false)).toBe(
      'Error during extraction: (extracting as javascript/packagelockjson) <repo>/package-lock.json: ' +
        'could not extract: unexpected end of JSON input'
    );
  });

  it('osv-scanner progress lines then a plain failure line (constructed from the capture): the failure line', () => {
    const progress = OSV_TRUNCATED.split('\n').slice(0, 3).join('\n');
    expect(gateStatedReason(`${progress}\nextraction failed on specified lockfile\n`, null, false)).toBe(
      'extraction failed on specified lockfile'
    );
  });

  it('osv-scanner progress lines alone (cut from the capture): no excerpt at all', () => {
    const progress = OSV_TRUNCATED.split('\n').slice(0, 3).join('\n') + '\n';
    expect(gateStatedReason(progress, null, false)).toBeNull();
  });

  it('a plain first line: unchanged from the first-line rule', () => {
    expect(
      gateStatedReason("error: unknown option '--timeout'\nUsage: intent-guard check [options]\n", null, true)
    ).toBe("error: unknown option '--timeout'");
  });
});

describe('the stated reason decides nothing', () => {
  const SRC = path.join(HERE, '..', 'src');

  it('gateSaid is read nowhere in the exit code, the run composition or the verdict token', () => {
    for (const file of ['exit-codes.ts', 'run.ts']) {
      expect({ file, reads: readFileSync(path.join(SRC, file), 'utf8').includes('gateSaid') }).toEqual({
        file,
        reads: false,
      });
    }
    const text = readFileSync(path.join(SRC, 'output-text.ts'), 'utf8');
    const start = text.indexOf('export function verdictToken(');
    const end = text.indexOf('\n}\n', start);
    expect(start).toBeGreaterThan(-1);
    expect(text.slice(start, end).includes('gateSaid')).toBe(false);
  });

  it('a gate-error outcome over every captured input is the first-line rule outcome, gateSaid aside', () => {
    const inputs = [
      VAULT_INCOMPLETE,
      VAULT_NOTE_INCOMPLETE,
      GITLEAKS_OWN_TIMEOUT,
      GITLEAKS_RENAMES,
      RENAME_LINES_ONLY,
      `${VAULT_NOTE_ONLY}error: the baseline file could not be read\n`,
    ];
    for (const stderr of inputs) {
      const bin = tempDir();
      stubGate(bin, 'vault-guard', { stdout: '', stderr, exit: 2, version: '1.10.0' });
      const outcome = runGate(
        { role: 'secrets', product: 'vault-guard', enabled: true, stage: 'commit', enforce: true, excludedByCli: false, options: {} },
        { repoRoot: tempDir(), staged: true, pathValue: bin }
      );
      const stripped = stderr.replace(/\u001b\[[0-9;]*m/g, '');
      const detail = 'the gate exited 2, which it uses for "could not run".';
      // What the first-line rule produced, field for field, with gateSaid left out.
      expect({
        exitCode: outcome.exitCode,
        couldNotRun: { reason: outcome.couldNotRun?.reason, detail: outcome.couldNotRun?.detail },
        findings: outcome.findings,
        run: outcome.run,
        diagnostics: outcome.diagnostics,
        stderr: outcome.stderr,
        enforce: outcome.enforce,
      }).toEqual({
        exitCode: 2,
        couldNotRun: { reason: 'gate-error', detail },
        findings: [normalizeFailedGate('secrets', 'vault-guard', detail, stripped)],
        run: { failOn: null, suppressed: 0, ignored: 0, diagnostics: [], details: {} },
        diagnostics: [],
        stderr: stripped,
        enforce: true,
      });
      expect(Object.keys(outcome.couldNotRun ?? {}).filter((key) => key !== 'gateSaid').sort()).toEqual([
        'detail',
        'reason',
      ]);
    }
  });
});

describe('a dep-guard could-not-run quotes the stated cause', () => {
  it('a stderr with notes first and the error last quotes the error', () => {
    const stderr =
      'note (lockfile-format-manifest-only): yarn.lock is the only lockfile\n' +
      'warning (deny-review-overdue): the deny list review is overdue\n' +
      'dep-guard: the deny list cannot say what these install (deny-lockfile-unread)\n';
    expect(gateStatedReason(stderr, null, false)).toBe(
      'dep-guard: the deny list cannot say what these install (deny-lockfile-unread)'
    );
  });

  it('a gate with JSON couldNotRun quotes that', () => {
    const stdout = JSON.stringify({
      reason: 'not this',
      run: {
        couldNotRun: {
          code: 'deny-lockfile-unread',
          message: 'the deny list cannot say what these install',
        },
      },
    });
    const stderr =
      'note (lockfile-format-manifest-only): yarn.lock is the only lockfile\n' +
      'dep-guard: a different stderr line\n';
    expect(gateStatedReason(stderr, stdout, true)).toBe(
      'the deny list cannot say what these install (deny-lockfile-unread)'
    );
  });

  it('a stderr with only one line is unchanged', () => {
    expect(gateStatedReason('error: the corpus file is missing\n', null, false)).toBe(
      'error: the corpus file is missing'
    );
  });
});

// osv-scanner prints lines the first-line rule does not know as progress
// ("Loaded filter from: ...") before the error, and the error line itself is
// longer than the excerpt before it gets to the cause.
describe('osv-scanner that could not reach its database', () => {
  const GENERIC = 'the gate exited 127, which it uses for "could not run".';
  const UNREACHABLE = 'osv-scanner could not reach its vulnerability database (api.osv.dev), so nothing was checked by it.';
  const REFUSED =
    "request failed: Post 'https://api.osv.dev/v1/querybatch': proxyconnect tcp: dial tcp 127.0.0.1:9: " +
    'connect: connection refused';

  function run(stderr: string, writeStub?: (bin: string) => void): RunResult {
    const repo = tempDir();
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', ...args], {
        cwd: repo,
        encoding: 'utf8',
      });
    git('init', '--quiet', '-b', 'main');
    writeFileSync(path.join(repo, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    git('add', '-A');
    git('commit', '--quiet', '-m', 'fixture');
    const bin = tempDir();
    // The stdout the real binary printed beside every one of these: valid
    // JSON with no results, which must never read as a clean scan.
    if (writeStub === undefined) {
      stubGate(bin, 'osv-scanner', { stdout: '{"results":[]}', stderr, exit: 127, version: '2.6.0' });
    } else {
      writeStub(bin);
    }
    const gate: GatePolicy = {
      role: 'vulnerabilities',
      product: 'osv-scanner',
      enabled: true,
      stage: 'ci',
      enforce: true,
      excludedByCli: false,
      options: {},
    };
    const policy: Policy = { version: 1, gates: { vulnerabilities: gate }, report: { format: 'text' } };
    return runAll(policy, { repoRoot: repo, staged: false, pathValue: bin, tempRoot: tempDir() });
  }

  const captures: Array<[string, string]> = [
    ['one lockfile', OSV_UNREACHABLE],
    ['two lockfiles and an osv-scanner.toml', OSV_UNREACHABLE_WITH_CONFIG],
  ];

  it.each(captures)('captured osv-scanner 2.6.0, %s: the report says the database was not reached', (_label, stderr) => {
    const result = run(stderr);
    const report = renderText(result, { verbose: true });

    expect(report).toContain(`    ${GENERIC} ${UNREACHABLE}\n    gate said: "${REFUSED}"\n`);
    expect(gateLogLines(result)).toContain(
      `conductor: gate vulnerabilities (osv-scanner 2.6.0): could-not-run (gate-error), exit 127, gate said: "${REFUSED}"`
    );
  });

  it.each(captures)('captured osv-scanner 2.6.0, %s: still could-not-run, exit 2, with the same finding', (_label, stderr) => {
    const result = run(stderr);
    const gate = result.gates[0]!;

    expect(result.exitCode).toBe(2);
    expect(verdictToken(result, false)).toBe('could-not-run');
    expect(gate.exitCode).toBe(127);
    expect(gate.couldNotRun?.reason).toBe('gate-error');
    expect(gate.findings).toEqual([normalizeFailedGate('vulnerabilities', 'osv-scanner', GENERIC, stderr)]);
  });

  it('a deadline on the request (constructed from the capture): not reached either', () => {
    const stderr = OSV_UNREACHABLE.replace(
      /max retries exceeded: attempt 4: request failed: (Post "[^"]+"): .*/,
      '$1: context deadline exceeded'
    );
    const gate = run(stderr).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(`${GENERIC} ${UNREACHABLE}`);
    expect(gate.couldNotRun?.gateSaid).toBe("Post 'https://api.osv.dev/v1/querybatch': context deadline exceeded");
  });

  // Every other osv-scanner failure reads exactly as it did.
  const progress = OSV_UNREACHABLE.split('\n').slice(0, 3).join('\n');
  const osvdev = 'Error during extraction: (extracting as vulnmatch/osvdev) ';
  it.each([
    [
      'captured 2.4.0 truncated lockfile',
      OSV_TRUNCATED,
      'Error during extraction: (extracting as javascript/packagelockjson) <repo>/package-lock.json: ' +
        'could not extract: unexpected end of JSON input',
    ],
    [
      'another host could not be reached (constructed)',
      `${progress}\nrequest failed: Post "https://example.invalid/v1": dial tcp: connection refused\n`,
      "request failed: Post 'https://example.invalid/v1': dial tcp: connection refused",
    ],
    ['a config that could not be read (constructed)', 'Failed to read config file: bad\n', 'Failed to read config file: bad'],
    ['progress lines alone (cut from the capture)', `${progress}\n`, undefined],
  ])('unchanged: %s', (_label, stderr, said) => {
    const gate = run(stderr).gates[0]!;

    expect(gate.couldNotRun).toEqual({
      reason: 'gate-error',
      detail: GENERIC,
      ...(said === undefined ? {} : { gateSaid: said }),
    });
  });

  // Which lines say the batch query got no answer. Every cause but the
  // captured refused proxy is constructed, in the words Go's net and net/http
  // use for it, on the captured line's shape.
  const QUERY = 'https://api.osv.dev/v1/querybatch';
  const line = (cause: string, url = QUERY, prefix = osvdev): string =>
    `${prefix}max retries exceeded: attempt 4: request failed: Post "${url}": ${cause}`;
  const withLine = (text: string): string => `${progress}\n${text}\n`;
  const said = (cause: string, url = QUERY): string => `request failed: Post '${url}': ${cause}`;

  it.each([
    ['connection refused (constructed)', 'dial tcp 34.149.80.19:443: connect: connection refused'],
    ['the proxy refused (the captured cause)', 'proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused'],
    ['no such host (constructed)', 'dial tcp: lookup api.osv.dev on 127.0.0.53:53: no such host'],
    ['no such host, no resolver named (constructed)', 'dial tcp: lookup api.osv.dev: no such host'],
    ['the resolver misbehaved (constructed)', 'dial tcp: lookup api.osv.dev on 10.0.0.2:53: server misbehaving'],
    ['the resolver timed out (constructed)', 'dial tcp: lookup api.osv.dev on 10.0.0.2:53: i/o timeout'],
    ['the proxy name did not resolve (constructed)', 'proxyconnect tcp: dial tcp: lookup proxy.example.invalid: no such host'],
    ['the dial timed out (constructed)', 'dial tcp 34.149.80.19:443: i/o timeout'],
    ['the read timed out (constructed)', 'read tcp 10.0.0.5:50312->34.149.80.19:443: i/o timeout'],
    ['the client deadline (constructed)', 'context deadline exceeded (Client.Timeout exceeded while awaiting headers)'],
    ['the network is unreachable (constructed)', 'dial tcp 34.149.80.19:443: connect: network is unreachable'],
    ['the connection was reset (constructed)', 'read tcp 10.0.0.5:50312->34.149.80.19:443: read: connection reset by peer'],
    ['the proxy answered 403 (constructed, the form the PR run saw)', 'Forbidden'],
    ['the proxy wanted credentials (constructed)', 'Proxy Authentication Required'],
    ['the proxy answered 403 with its own note (captured from osv-scanner 2.6.0 behind a local proxy)', 'Forbidden - access to this host is blocked by policy'],
    ['the proxy wanted credentials, with its own note (constructed)', 'Proxy Authentication Required (login to the gateway first)'],
    ['the proxy answered 403 with a note not starting with a dash (constructed)', 'Forbidden by corporate policy'],
  ])('not reached: %s', (_label, cause) => {
    const gate = run(withLine(line(cause))).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(`${GENERIC} ${UNREACHABLE}`);
    expect(gate.couldNotRun?.gateSaid).toBe(said(cause));
  });

  const REFUSED_CAUSE = 'dial tcp 34.149.80.19:443: connect: connection refused';
  it.each([
    [
      'a TLS failure (constructed)',
      line('tls: failed to verify certificate: x509: certificate signed by unknown authority'),
    ],
    [
      'a request for advisory details, sent after the batch query was answered (constructed)',
      line(REFUSED_CAUSE, 'https://api.osv.dev/v1/vulns/GHSA-xxxx-xxxx-xxxx').replace('Post "', 'Get "'),
    ],
    ['a Get of the batch query url (constructed)', line(REFUSED_CAUSE).replace('Post "', 'Get "')],
    ['a cause that only starts with Forbidden (constructed)', line('ForbiddenX')],
    ['a cause that only starts with Proxy Authentication Required (constructed)', line('Proxy Authentication RequiredX')],
    ['a database answer from another extractor (constructed)', 'Error during extraction: (extracting as javascript/packagelockjson) client error: status="403 Forbidden" body=Forbidden'],
    ['a status that is not an error (constructed)', `${osvdev}client error: status="302 Found" body=`],
    [
      "2.4.0's bare repeat of the unreachable line, without its prefix (cut from the capture)",
      'max retries exceeded: attempt 4: request failed: Post "https://api.osv.dev/v1/querybatch": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused',
    ],
    [
      "2.4.0's bare repeat of a database answer, without its prefix (constructed)",
      'max retries exceeded: server error: status="500 Internal Server Error" body=internal error',
    ],
    ['a TLS failure after a proxy note (constructed)', line('tls: Forbidden certificate')],
    ['text before the line (constructed)', `warning: ${line(REFUSED_CAUSE)}`],
    ['text after the cause (constructed)', `${line(REFUSED_CAUSE)} then tls: handshake failure`],
    ['a host spelt without its dots (constructed)', line(REFUSED_CAUSE, 'https://apixosvxdev/v1/querybatch')],
    ['a host that only starts with api.osv.dev (constructed)', line(REFUSED_CAUSE, 'https://api.osv.dev.example.invalid/v1/querybatch')],
    ['another host with the same path (constructed)', line(REFUSED_CAUSE, 'https://example.invalid/v1/querybatch')],
    ['no slash after the host (constructed)', line(REFUSED_CAUSE, 'https://api.osv.devv1/querybatch')],
    ['the request without the extraction prefix (constructed)', `request failed: Post "${QUERY}": ${REFUSED_CAUSE}`],
    [
      'another extractor (constructed)',
      line(REFUSED_CAUSE, QUERY, 'Error during extraction: (extracting as javascript/packagelockjson) '),
    ],
  ])('the first-line rule: %s', (_label, text) => {
    const stderr = withLine(text);
    const gate = run(stderr).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(GENERIC);
    expect(gate.couldNotRun?.gateSaid).toBe(gateStatedReason(stderr, '{"results":[]}', false));
  });

  it('a CRLF line end and colour codes (constructed): still matched, quoted clean', () => {
    const cause = 'dial tcp 34.149.80.19:443: connect: connection refused';
    for (const text of [`${line(cause)}\r`, `\x1b[31m${line(cause)}\x1b[0m`]) {
      const gate = run(withLine(text)).gates[0]!;

      expect(gate.couldNotRun?.detail).toBe(`${GENERIC} ${UNREACHABLE}`);
      expect(gate.couldNotRun?.gateSaid).toBe(said(cause));
    }
  });

  it('killed by a signal after printing the line (constructed): the signal reason, no sentence', () => {
    const stderr = OSV_UNREACHABLE;
    const result = run(stderr, (bin) => {
      writeFileSync(path.join(bin, 'osv-scanner.stderr'), stderr);
      const script = [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 2.6.0; exit 0; fi',
        `cat ${JSON.stringify(path.join(bin, 'osv-scanner.stderr'))} >&2`,
        'kill -9 $$',
      ];
      writeFileSync(path.join(bin, 'osv-scanner'), `${script.join('\n')}\n`, { mode: 0o755 });
    });
    const gate = result.gates[0]!;

    expect(gate.exitCode).toBeNull();
    expect(gate.couldNotRun).toEqual({
      reason: 'gate-error',
      detail: 'the gate was killed by signal SIGKILL before it exited.',
    });
  });

  it('another gate printing the same line (constructed): no sentence', () => {
    const bin = tempDir();
    stubGate(bin, 'vault-guard', { stdout: '', stderr: OSV_UNREACHABLE, exit: 2, version: '1.10.0' });
    const outcome = runGate(
      { role: 'secrets', product: 'vault-guard', enabled: true, stage: 'commit', enforce: true, excludedByCli: false, options: {} },
      { repoRoot: tempDir(), staged: true, pathValue: bin }
    );

    expect(outcome.couldNotRun?.detail).toBe('the gate exited 2, which it uses for "could not run".');
    expect(outcome.couldNotRun?.gateSaid).not.toMatch(/^request failed/);
  });

  // Issue 298 and the osv-scanner 2.4.0 wording. Every capture here is real
  // stderr from the release binaries osv-scanner_darwin_amd64 2.4.0 and 2.6.0
  // (checked against each release's SHA256SUMS), captured on 2026-12-23 over
  // one pnpm-lock.yaml, with and without an osv-scanner.toml; how each was
  // made is in tests/fixtures/stated-reason-captures.json. Only the scratch
  // directory's path is replaced, with <repo>.
  const DATABASE_ERROR =
    "osv-scanner's query to its vulnerability database (api.osv.dev) was answered with an error, by the database or by a proxy in front of it, so nothing was checked by it.";
  const PROXY_NOTE =
    "request failed: Post 'https://api.osv.dev/v1/querybatch': Forbidden - access to this host is blocked by policy";
  const SERVER_500 = "server error: status='500 Internal Server Error' body=internal error";
  const CLIENT_403 = "client error: status='403 Forbidden' body=Forbidden";
  const PROBE_SAID = "client error: status='403 Forbidden' body=<html>";
  const cap = (version: string, name: string, config: boolean): string =>
    captured(`osv-scanner-${version}-${name}-${config ? 'with' : 'no'}-config`);
  // 2.4.0 printed nothing on stdout in these runs; 2.6.0 printed its empty JSON.
  const runCaptured = (version: string, stderr: string, exit = 127): RunResult =>
    run(stderr, (bin) =>
      stubGate(bin, 'osv-scanner', { stdout: version === '2.4.0' ? '' : '{"results":[]}', stderr, exit, version })
    );
  const configLabel = (config: boolean): string => (config ? 'with an osv-scanner.toml' : 'no osv-scanner.toml');
  const each = <T extends unknown[]>(rows: (version: string, config: boolean) => T[]): T[] =>
    ['2.4.0', '2.6.0'].flatMap((version) => [false, true].flatMap((config) => rows(version, config)));

  it.each(
    each((version, config) => [
      [version, configLabel(config), cap(version, 'unreachable', config), REFUSED],
      [version, `${configLabel(config)}, a proxy that refused with its note`, cap(version, 'proxy-403-note', config), PROXY_NOTE],
    ])
  )('captured osv-scanner %s, %s: could not reach its database', (version, _label, stderr, said) => {
    const result = runCaptured(version, stderr);
    const gate = result.gates[0]!;

    expect(gate.couldNotRun).toEqual({ reason: 'gate-error', detail: `${GENERIC} ${UNREACHABLE}`, gateSaid: said });
    expect(result.exitCode).toBe(2);
    expect(gate.exitCode).toBe(127);
    expect(gate.findings).toEqual([normalizeFailedGate('vulnerabilities', 'osv-scanner', GENERIC, stderr)]);
  });

  // osv-scanner 2.4.0 on macOS did not accept the test certificate that 2.6.0
  // accepted, so its database answers are its captured line shape ("error
  // when retrieving vulns: ...", then the same error bare) with the answer
  // 2.6.0 captured in place of the cause.
  const as240 = (config: boolean, answer: string): string =>
    cap('2.4.0', 'unreachable', config)
      .split('attempt 4: request failed: Post "https://api.osv.dev/v1/querybatch": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused')
      .join(answer);

  it.each([
    ...[false, true].flatMap((config) => [
      ['2.6.0', `${configLabel(config)}, a 500 answer`, cap('2.6.0', 'database-500', config), SERVER_500],
      ['2.6.0', `${configLabel(config)}, a 403 answer`, cap('2.6.0', 'database-403', config), CLIENT_403],
      [
        '2.4.0',
        `${configLabel(config)}, a 500 answer (constructed: the 2.4.0 capture's shape, the 2.6.0 captured answer)`,
        as240(config, 'server error: status="500 Internal Server Error" body=internal error'),
        SERVER_500,
      ],
      [
        '2.4.0',
        `${configLabel(config)}, a 403 answer (constructed: the 2.4.0 capture's shape, the 2.6.0 captured answer)`,
        as240(config, 'client error: status="403 Forbidden" body=Forbidden'),
        CLIENT_403,
      ],
    ]),
    [
      '2.6.0',
      'a 503 answer (constructed)',
      `${progress}\n${osvdev}max retries exceeded: server error: status="503 Service Unavailable" body=\n`,
      "server error: status='503 Service Unavailable' body=",
    ],
    ['2.6.0', 'a 400 answer (constructed)', `${progress}\n${osvdev}client error: status="400 Bad Request" body=\n`, "client error: status='400 Bad Request' body="],
  ])('osv-scanner %s, %s: the database answered with an error, never osv-scanner.toml', (version, _label, stderr, said) => {
    const result = runCaptured(version, stderr);
    const gate = result.gates[0]!;
    const report = renderText(result, { verbose: true });

    expect(gate.couldNotRun).toEqual({ reason: 'gate-error', detail: `${GENERIC} ${DATABASE_ERROR}`, gateSaid: said });
    expect(report).toContain(`    ${GENERIC} ${DATABASE_ERROR}\n    gate said: "${said}"\n`);
    expect(JSON.stringify(gate.couldNotRun)).not.toContain('osv-scanner.toml');
    expect(result.exitCode).toBe(2);
    expect(gate.exitCode).toBe(127);
    expect(gate.findings).toEqual([normalizeFailedGate('vulnerabilities', 'osv-scanner', GENERIC, stderr)]);
  });

  it.each([false, true])('captured osv-scanner 2.4.0 TLS failure, osv-scanner.toml present %s: the error line, no sentence', (config) => {
    const gate = runCaptured('2.4.0', cap('2.4.0', 'tls-unverified', config)).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(GENERIC);
    expect(gate.couldNotRun?.gateSaid).toMatch(
      /^error when retrieving vulns: max retries exceeded: attempt 4: request failed: Post 'https:\/\/api\.osv\.dev\/v1\/querybatch': tls: /
    );
    expect(gate.couldNotRun?.gateSaid).not.toContain('osv-scanner.toml');
  });

  // osv-scanner.toml is named when the failure is about that file: an
  // invalid one is ignored with its own line, and the run exits 130.
  it.each(
    ['2.4.0', '2.6.0'].flatMap((version) => [
      [version, 'not valid TOML', captured(`osv-scanner-${version}-invalid-config-syntax-unreachable`)],
      [version, 'a misspelt key', captured(`osv-scanner-${version}-invalid-config-unknown-key-unreachable`)],
    ])
  )('captured osv-scanner %s, an osv-scanner.toml that is %s, unreachable: the file is named', (version, _label, stderr) => {
    const result = runCaptured(version, stderr, 130);
    const gate = result.gates[0]!;
    const generic = 'the gate exited 130, which it uses for "could not run".';

    expect(gate.couldNotRun?.detail).toBe(`${generic} ${UNREACHABLE}`);
    expect(gate.couldNotRun?.gateSaid).toMatch(/^Ignored invalid config file at <repo>\/osv-scanner\.toml because: /);
    expect(result.exitCode).toBe(2);
    expect(gate.exitCode).toBe(130);
    expect(gate.findings).toEqual([normalizeFailedGate('vulnerabilities', 'osv-scanner', generic, stderr)]);
  });

  it('the 2.4.0 misspelt-key capture is quoted whole', () => {
    const gate = runCaptured('2.4.0', captured('osv-scanner-2.4.0-invalid-config-unknown-key-unreachable'), 130).gates[0]!;

    expect(gate.couldNotRun?.gateSaid).toBe(
      'Ignored invalid config file at <repo>/osv-scanner.toml because: unknown keys in config file: IgnoredVulns.reasn'
    );
  });

  it("osv-scanner's filter and unused-ignore lines alone (cut from the 2.6.0 capture): no excerpt at all", () => {
    const lines = cap('2.6.0', 'database-500', true).split('\n');
    const informational = [lines[3], lines[5], lines[6], ''].join('\n');
    expect(informational).toContain('Loaded filter from: ');
    expect(informational).toContain('has unused ignores:');
    expect(gateStatedReason(informational, null, false)).toBeNull();
  });

  // Review of pull request 301: each test below fails under one widened or
  // reordered pattern in osvDatabaseReason and the informational lines.
  it('a TLS-intercepting proxy answering 403 with its HTML page (captured, 2.6.0): the same sentence, which does not say who answered', () => {
    const stderr = captured('osv-scanner-2.6.0-proxy-html-403-no-config');
    const gate = runCaptured('2.6.0', stderr).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(`${GENERIC} ${DATABASE_ERROR}`);
    expect(gate.couldNotRun?.gateSaid).toBe(PROBE_SAID);
    expect(gate.findings).toEqual([normalizeFailedGate('vulnerabilities', 'osv-scanner', GENERIC, stderr)]);
  });

  it('"Loaded filter" in the middle of a line (constructed): not informational', () => {
    expect(gateStatedReason('error: Loaded filter from: <repo>/osv-scanner.toml could not be applied\n', null, false)).toBe(
      'error: Loaded filter from: <repo>/osv-scanner.toml could not be applied'
    );
  });

  it('a line that only says "unused" (constructed): not informational', () => {
    expect(gateStatedReason('error: 2 unused lockfiles could not be read\n', null, false)).toBe(
      'error: 2 unused lockfiles could not be read'
    );
  });

  it('an indented error after the unused-ignores entries (constructed from the 2.6.0 capture): the error is read', () => {
    const lines = cap('2.6.0', 'database-500', true).split('\n');
    const stderr = [lines[5], lines[6], '   error: the report could not be written', ''].join('\n');
    expect(lines[5]).toContain('has unused ignores:');
    expect(gateStatedReason(stderr, null, false)).toBe('error: the report could not be written');
  });

  it("text before 2.4.0's line (constructed from the capture): the first-line rule", () => {
    const stderr = cap('2.4.0', 'unreachable', false).replace('error when retrieving vulns: ', 'warning: error when retrieving vulns: ');
    const gate = runCaptured('2.4.0', stderr).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(GENERIC);
    expect(gate.couldNotRun?.gateSaid).toBe(gateStatedReason(stderr, '', false));
  });

  it('a status with no body= after it (constructed): the first-line rule', () => {
    const stderr = withLine(`${osvdev}client error: status="403 Forbidden" then tls: handshake failure`);
    const gate = run(stderr).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(GENERIC);
    expect(gate.couldNotRun?.gateSaid).toBe(gateStatedReason(stderr, '{"results":[]}', false));
  });

  it('a lockfile under a config directory (constructed from the 2.6.0 capture): only the Ignored line names a config', () => {
    const stderr = cap('2.6.0', 'unreachable', false).replace('<repo>/pnpm-lock.yaml', '<repo>/config/pnpm-lock.yaml');
    expect(stderr).toContain('<repo>/config/pnpm-lock.yaml');
    expect(runCaptured('2.6.0', stderr).gates[0]!.couldNotRun?.gateSaid).toBe(REFUSED);
  });

  it('the Ignored line with text before it (constructed): not read as osv-scanner\'s own line', () => {
    const stderr = cap('2.6.0', 'unreachable', false).replace(
      'Error during extraction:',
      'warning: Ignored invalid config file at <repo>/osv-scanner.toml because: bad\nError during extraction:'
    );
    expect(runCaptured('2.6.0', stderr).gates[0]!.couldNotRun?.gateSaid).toBe(REFUSED);
  });

  it.each(['2.4.0', '2.6.0'])('captured osv-scanner %s, two invalid osv-scanner.toml files: the first is quoted', (version) => {
    const gate = runCaptured(version, captured(`osv-scanner-${version}-two-invalid-configs-unreachable`), 130).gates[0]!;

    expect(gate.couldNotRun?.detail).toBe(`the gate exited 130, which it uses for "could not run". ${UNREACHABLE}`);
    expect(gate.couldNotRun?.gateSaid).toMatch(/^Ignored invalid config file at <repo>\/a\/osv-scanner\.toml because: toml: /);
  });

  it('an unreachable line and a database answer (constructed): the first one decides', () => {
    const unreachable = line('proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused');
    const answer = `${osvdev}client error: status="403 Forbidden" body=Forbidden`;
    const first = run(withLine(`${unreachable}\n${answer}`)).gates[0]!;
    const second = run(withLine(`${answer}\n${unreachable}`)).gates[0]!;

    expect(first.couldNotRun).toEqual({ reason: 'gate-error', detail: `${GENERIC} ${UNREACHABLE}`, gateSaid: REFUSED });
    expect(second.couldNotRun).toEqual({ reason: 'gate-error', detail: `${GENERIC} ${DATABASE_ERROR}`, gateSaid: CLIENT_403 });
  });

  it('the Ignored line without a database line (constructed from the 2.4.0 TLS capture): the first-line rule, no sentence', () => {
    const tlsCapture = cap('2.4.0', 'tls-unverified', false);
    const stderr = tlsCapture.replace(
      'error when retrieving vulns:',
      'warning: a line before the config line\nIgnored invalid config file at <repo>/osv-scanner.toml because: bad\nerror when retrieving vulns:'
    );
    const gate = runCaptured('2.4.0', stderr, 130).gates[0]!;

    expect(gate.couldNotRun).toEqual({
      reason: 'gate-error',
      detail: 'the gate exited 130, which it uses for "could not run".',
      gateSaid: 'warning: a line before the config line',
    });
  });
});
