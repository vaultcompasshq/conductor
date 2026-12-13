// A stub gate binary: prints a canned payload on stdout, optionally records
// the argv it was given, and exits with a canned code. Real subprocess, real
// argv, real exit code, no real scanner.
//
// The payloads go in sibling files and are cat-ed rather than embedded in
// the script. Embedding them means the shell's own quoting rules get a vote
// on what the gate "printed", and a JSON payload is exactly the kind of
// string that loses that argument.

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// An absolute path to cat, resolved once. The stub is deliberately run with
// a PATH containing only the stub directory in some tests -- that is how a
// missing gate binary is simulated -- and a bare "cat" in the script would
// then not resolve either, so every stub would print nothing and every test
// would exercise the unparseable-output path by accident.
const CAT = execFileSync('sh', ['-c', 'command -v cat'], { encoding: 'utf8' }).trim();

export interface StubOptions {
  stdout?: string;
  stderr?: string;
  exit?: number;
  /** File to append each non-version invocation's arguments to. */
  argvLog?: string;
  /** Version string printed for --version. */
  version?: string;
  /** Answer `<name> version` (a subcommand) as well as --version, the way gitleaks does. */
  versionSubcommand?: boolean;
  /** Print this line for the version probe instead of the bare version. */
  versionLine?: string;
  /** When the argv contains this flag, write `reportBody` to the path that follows it. */
  reportFlag?: string;
  reportBody?: string;
  /** File to append each non-version invocation's working directory to. */
  cwdLog?: string;
  /** File to append <envVar>=<value> to for each non-version invocation. */
  envLog?: string;
  /** The variable `envLog` records. Defaults to GIT_NO_REPLACE_OBJECTS. */
  envVar?: string;
}

export function stubGate(binDir: string, name: string, options: StubOptions = {}): string {
  mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, name);
  const outFile = `${file}.stdout`;
  const errFile = `${file}.stderr`;
  const reportFile = `${file}.report`;
  writeFileSync(outFile, options.stdout ?? '');
  writeFileSync(errFile, options.stderr ?? '');

  const versionTest =
    options.versionSubcommand === true
      ? '[ "$1" = "--version" ] || [ "$1" = "version" ]'
      : '[ "$1" = "--version" ]';
  const lines = ['#!/bin/sh'];
  if (options.argvLog !== undefined) {
    lines.push(`if ! { ${versionTest}; }; then printf '%s\\n' "$*" >> ${options.argvLog}; fi`);
  }
  if (options.cwdLog !== undefined) {
    lines.push(`if ! { ${versionTest}; }; then pwd -P >> ${JSON.stringify(options.cwdLog)}; fi`);
  }
  if (options.envLog !== undefined) {
    const envVar = options.envVar ?? 'GIT_NO_REPLACE_OBJECTS';
    if (!/^[A-Z_][A-Z0-9_]*$/.test(envVar)) {
      throw new Error(`stubGate: ${envVar} is not an environment variable name`);
    }
    lines.push(
      `if ! { ${versionTest}; }; then printf '${envVar}=%s\\n' "$${envVar}" >> ${JSON.stringify(options.envLog)}; fi`
    );
  }
  const versionLine = options.versionLine ?? options.version ?? '9.9.9';
  lines.push(`if ${versionTest}; then echo ${JSON.stringify(versionLine)}; exit 0; fi`);
  if (options.reportFlag !== undefined) {
    // The report body is a sibling file for the same reason stdout is. The
    // loop copies it to whatever path follows the flag, which is how the
    // real tool is told where to write.
    writeFileSync(reportFile, options.reportBody ?? '');
    lines.push('prev=""');
    lines.push('for a in "$@"; do');
    lines.push(
      `  if [ "$prev" = ${JSON.stringify(options.reportFlag)} ]; then ${CAT} ${JSON.stringify(reportFile)} > "$a"; fi`
    );
    lines.push('  prev="$a"');
    lines.push('done');
  }
  lines.push(`${CAT} ${JSON.stringify(errFile)} >&2`);
  lines.push(`${CAT} ${JSON.stringify(outFile)}`);
  lines.push(`exit ${options.exit ?? 0}`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  chmodSync(file, 0o755);
  return file;
}

export interface StubIntentGuardOptions {
  /** stdout for each subcommand, and the code it exits with. */
  importSpec?: { stdout?: string; stderr?: string; exit?: number };
  freeze?: { stdout?: string; stderr?: string; exit?: number };
  check?: { stdout?: string; stderr?: string; exit?: number };
  /** File to append each non-version invocation's arguments to. */
  argvLog?: string;
  /** File to append the GIT_CONFIG_* pair the child actually received. */
  envLog?: string;
  version?: string;
  /**
   * Arguments this stub refuses the way the real CLI refuses an unknown
   * option: `error: unknown option '<arg>'` on stderr and exit 1 (measured
   * against intent-guard 1.10.3 `check --require-frozen`).
   */
  unknownOptions?: string[];
}

/**
 * A stub intent-guard that answers three different subcommands.
 *
 * The plain stubGate above prints one canned payload whatever it is asked,
 * which is exactly wrong for the pull-request flow: that flow runs
 * import-spec, then freeze, then check, and a test that cannot tell them
 * apart cannot show that the chain stopped at the right step. Each
 * subcommand's payload goes in its own sibling file and is cat-ed, for the
 * same reason the simple stub does it: the shell's quoting rules do not get
 * a vote on what the gate "printed".
 */
export function stubIntentGuard(binDir: string, options: StubIntentGuardOptions = {}): string {
  mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, 'intent-guard');

  const lines = ['#!/bin/sh'];
  if (options.argvLog !== undefined) {
    lines.push(`if [ "$1" != "--version" ]; then printf '%s\\n' "$*" >> ${options.argvLog}; fi`);
  }
  if (options.envLog !== undefined) {
    lines.push(
      `if [ "$1" != "--version" ]; then printf 'COUNT=%s;KEY0=%s;VALUE0=%s;KEY1=%s;VALUE1=%s\\n' "$GIT_CONFIG_COUNT" "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0" "$GIT_CONFIG_KEY_1" "$GIT_CONFIG_VALUE_1" >> ${JSON.stringify(options.envLog)}; fi`
    );
  }
  lines.push(`if [ "$1" = "--version" ]; then echo "${options.version ?? '1.2.1'}"; exit 0; fi`);
  for (const refused of options.unknownOptions ?? []) {
    lines.push(
      `for a in "$@"; do if [ "$a" = ${JSON.stringify(refused)} ]; then echo "error: unknown option '$a'" >&2; exit 1; fi; done`
    );
  }
  lines.push('case "$1" in');

  for (const [subcommand, payload] of [
    ['import-spec', options.importSpec],
    ['freeze', options.freeze],
    ['check', options.check],
  ] as const) {
    const outFile = `${file}.${subcommand}.stdout`;
    const errFile = `${file}.${subcommand}.stderr`;
    writeFileSync(outFile, payload?.stdout ?? '');
    writeFileSync(errFile, payload?.stderr ?? '');
    lines.push(
      `  ${subcommand}) ${CAT} ${JSON.stringify(errFile)} >&2; ${CAT} ${JSON.stringify(outFile)}; exit ${payload?.exit ?? 0} ;;`
    );
  }

  // Anything else is a subcommand this stub was not told about. Exiting 2
  // rather than 0 keeps an unexpected invocation from reading as success.
  lines.push('  *) echo "stub intent-guard: unexpected subcommand $1" >&2; exit 2 ;;');
  lines.push('esac');

  writeFileSync(file, `${lines.join('\n')}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** Minimal well-formed output for each gate, for the gates a test is not testing. */
export const CLEAN_DEP_GUARD = JSON.stringify({
  findings: [],
  suppressed: 0,
  ignored: 0,
  run: {
    mode: 'staged',
    failOn: 'medium',
    blockingMatches: 0,
    durationMs: 1,
    corpusBuiltAt: '2026-08-19T06:10:37.074Z',
    lockfileFormat: 'none',
    diagnostics: [],
  },
  exitCode: 0,
});

export const CLEAN_VAULT_GUARD = JSON.stringify({
  version: '1',
  scannedAt: '2026-09-02T00:00:00.000Z',
  summary: { files: 1, secrets: 0 },
  run: {
    duration_ms: 1,
    // One file, not none: a clean scan of 0 files is reported as a run that
    // scanned nothing (conductor/nothing-scanned), which is not this payload.
    files_scanned: 1,
    bytes_scanned: 16,
    patterns_active: 59,
    diagnostics_count: 0,
    fail_on: 'medium',
    blocking_matches: 0,
  },
  results: [],
});

/** gitleaks' report for a clean scan: an empty array, in the report file. */
export const CLEAN_GITLEAKS = '[]';

/** osv-scanner's stdout for a clean scan. */
export const CLEAN_OSV_SCANNER = JSON.stringify({ results: [] });

export const CLEAN_INTENT_GUARD = JSON.stringify({
  status: 'ok',
  exitCode: 0,
  reasons: [],
  contractFound: true,
  contractFrozen: true,
});
