import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync, symlinkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEP_GUARD_HOOK_MARKER,
  INTENT_GUARD_HOOK_MARKER,
  MANAGED_HOOK_MARKER,
  MANIFEST_RELATIVE_PATH,
  POLICY_FILE_NAME,
  applyInit,
  commandDirRefusal,
  commandDirTrusted,
  planInit,
  privateGroupCouldHelp,
  recordedPathRefusal,
  recordedPathVerdict,
  privateGroupFromGetent,
  renderHook,
  renderInitHuman,
  revertInit,
} from '../src/init.js';
import { parsePolicy } from '../src/policy.js';
import { childEnv } from './helpers/child-env.js';
import { privateNode, removePrivateNode } from './helpers/private-node.js';
import { CLEAN_DEP_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

/** Pre-commit hooks captured from real hook-manager installs. */
const HOOK_FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'hooks'
);

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conductor-init-'));
  temps.push(dir);
  return dir;
}

function gitRepo(): string {
  const dir = tempDir();
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  writeFileSync(path.join(dir, 'README.md'), 'fixture\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '--quiet', '-m', 'baseline'], { cwd: dir });
  return dir;
}

// git's absolute path, so a commit can be driven with a PATH that has no
// conductor on it WITHOUT also hiding git from this process. Setting PATH to
// an empty directory and still calling "git" by name finds nothing, and the
// resulting undefined stderr looks like a hook that stayed quiet.
const GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

function shim(dir: string, name: string, body = '#!/bin/sh\nexit 0\n'): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

/**
 * A PATH with no conductor on it, but with git and the standard utilities
 * a hook actually needs: husky's generated files carry a
 * "#!/usr/bin/env sh" shebang, so an empty PATH makes them fail to start
 * with an error that looks nothing like a hook decision, and the hook
 * written here asks git for the worktree root.
 */
function shimDirWithGit(): string {
  const dir = tempDir();
  shim(dir, 'git', `#!/bin/sh\nexec ${GIT} "$@"\n`);
  return dir;
}

function pathLedBy(dir: string): string {
  return [dir, '/bin', '/usr/bin'].join(path.delimiter);
}

// husky 9's generated files, copied from husky 9.1.7's own installer
// (node_modules/husky/index.js writes the dispatcher, and husky/husky is
// the `h` shim). Reproduced here rather than depended on, so this suite
// never needs husky installed and never changes behaviour when it is.
//
// The one deliberate omission is the shim's sourcing of
// ~/.config/husky/init.sh: reading a file out of the developer's home
// directory would make this test's result depend on the machine.
const HUSKY_DISPATCHER = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"';

const HUSKY_SHIM = [
  '#!/usr/bin/env sh',
  '[ "$HUSKY" = "2" ] && set -x',
  'n=$(basename "$0")',
  's=$(dirname "$(dirname "$0")")/$n',
  '',
  '[ ! -f "$s" ] && exit 0',
  '',
  '[ "${HUSKY-}" = "0" ] && exit 0',
  '',
  'export PATH="node_modules/.bin:$PATH"',
  'sh -e "$s" "$@"',
  'c=$?',
  '',
  '[ $c != 0 ] && echo "husky - $n script failed (code $c)"',
  '[ $c = 127 ] && echo "husky - command not found in PATH=$PATH"',
  'exit $c',
  '',
].join('\n');

/** Exactly what husky's prepare step writes, on install and on re-install. */
function writeHuskyGenerated(repo: string): void {
  const generated = path.join(repo, '.husky', '_');
  mkdirSync(generated, { recursive: true });
  writeFileSync(path.join(generated, '.gitignore'), '*');
  writeFileSync(path.join(generated, 'pre-commit'), HUSKY_DISPATCHER);
  chmodSync(path.join(generated, 'pre-commit'), 0o755);
  writeFileSync(path.join(generated, 'h'), HUSKY_SHIM);
  chmodSync(path.join(generated, 'h'), 0o755);
}

/** A repository wired the way husky 9 wires one. */
function huskyRepo(): string {
  const repo = gitRepo();
  writeHuskyGenerated(repo);
  execFileSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: repo });
  return repo;
}

// The real tracked hook shape found in the dogfood repository: vault-guard,
// recognised by content because that gate writes no marker of its own.
const TRACKED_VAULT_GUARD_HOOK = '#!/usr/bin/env sh\nvault-guard scan --staged\n';

function huskyRepoWithGateHook(): string {
  const repo = huskyRepo();
  writeFileSync(path.join(repo, '.husky', 'pre-commit'), TRACKED_VAULT_GUARD_HOOK);
  chmodSync(path.join(repo, '.husky', 'pre-commit'), 0o755);
  return repo;
}

// husky 8, which is a DIFFERENT layout and must not take the redirect.
// It points core.hooksPath at .husky itself, so the file git executes is
// already the tracked one; the generated shim it keeps under _ is called
// husky.sh, and every tracked hook SOURCES it as a preamble. That preamble
// is a line in the tracked hook, not a dispatcher, and reading it as one
// sent the umbrella looking for a tracked file one directory above .husky,
// which is the repository root.
const HUSKY_8_SHIM = [
  '#!/usr/bin/env sh',
  'if [ -z "$husky_skip_init" ]; then',
  '  readonly hook_name="$(basename -- "$0")"',
  '  export husky_skip_init=1',
  '  sh -e "$0" "$@"',
  '  exit $?',
  'fi',
  '',
].join('\n');

const HUSKY_8_TRACKED_HOOK = [
  '#!/usr/bin/env sh',
  '. "$(dirname -- "$0")/_/husky.sh"',
  '',
  'vault-guard scan --staged',
  '',
].join('\n');

/** A repository wired the way husky 8 wires one. */
function husky8Repo(): string {
  const repo = gitRepo();
  const generated = path.join(repo, '.husky', '_');
  mkdirSync(generated, { recursive: true });
  writeFileSync(path.join(generated, '.gitignore'), '*');
  writeFileSync(path.join(generated, 'husky.sh'), HUSKY_8_SHIM);
  chmodSync(path.join(generated, 'husky.sh'), 0o755);
  writeFileSync(path.join(repo, '.husky', 'pre-commit'), HUSKY_8_TRACKED_HOOK);
  chmodSync(path.join(repo, '.husky', 'pre-commit'), 0o755);
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repo });
  return repo;
}

// lefthook and the pre-commit framework both install a GENERATED script
// into the hooks directory too. Neither has a tracked counterpart the
// umbrella could write instead, so both are refused rather than redirected.
//
// This lefthook constant is HAND-WRITTEN and does not match what lefthook
// generates: no released version writes a "lefthook_version:" line. It is
// kept only to cover the spare alternative in detectGeneratedHook. The
// file lefthook really produces is captured in tests/fixtures/hooks and
// exercised further down.
const LEFTHOOK_GENERATED = [
  '#!/bin/sh',
  '# lefthook_version: 0b7c1f0f0b2b4a8e',
  '',
  'call_lefthook run "pre-commit" "$@"',
  '',
].join('\n');

const PRE_COMMIT_FRAMEWORK_GENERATED = [
  '#!/usr/bin/env bash',
  '# File generated by pre-commit: https://pre-commit.com',
  '# ID: 138fd403232d2ddd5efb44317e38bf03',
  '',
  'exec pre-commit hook-impl --hook-type=pre-commit -- "$@"',
  '',
].join('\n');

// `hook: true` by default, because almost every test in this file is about
// hook behaviour and predates --hook being opt-in. The opt-in default itself
// is covered by the "init without --hook" describe block below, which
// overrides it explicitly.
//
// The default PATH has the two gates a fresh policy runs at commit, because
// --hook is refused when a commit would run none (init-commit-check.test.ts).
// Made once for the file, since afterEach empties `temps`.
let commitGates = '';
afterAll(() => {
  if (commitGates !== '') {
    rmSync(commitGates, { recursive: true, force: true });
  }
});

function commitGatesDir(): string {
  if (commitGates === '') {
    commitGates = mkdtempSync(path.join(os.tmpdir(), 'conductor-init-gates-'));
    shim(commitGates, 'dep-guard');
    shim(commitGates, 'vault-guard');
  }
  return commitGates;
}

function init(cwd: string, options: Record<string, unknown> = {}) {
  const opts = { cwd, pathValue: commitGatesDir(), hook: true, ...options } as Parameters<typeof planInit>[0];
  const plan = planInit(opts);
  return applyInit(plan, opts);
}

/**
 * The Linux private gid init records into the hook (issue 269), computed
 * here from getent and id rather than through the code under test. Null on
 * any other platform, and on Linux when getent does not prove the group.
 */
function expectedPrivateGid(): string | null {
  if (process.platform !== 'linux') {
    return null;
  }
  const uid = process.getuid?.();
  if (uid === undefined) {
    return null;
  }
  const out = (command: string, args: string[]): string | null => {
    const probe = spawnSync(command, args, { encoding: 'utf8' });
    return probe.status === 0 ? probe.stdout : null;
  };
  const gidText = (out('id', ['-g']) ?? '').trim();
  const name = (out('id', ['-un']) ?? '').trim();
  if (!/^[1-9]\d*$/.test(gidText) || name === '' || /[\s:]/.test(name)) {
    return null;
  }
  const gid = Number(gidText);
  const rows = (text: string | null): string[][] =>
    (text ?? '').split('\n').filter((line) => line !== '').map((line) => line.split(':'));
  const byGid = rows(out('getent', ['group', String(gid)]));
  const sameGid = rows(out('getent', ['group'])).filter((fields) => fields[2] === String(gid));
  const accounts = rows(out('getent', ['passwd'])).filter((fields) => fields[3] === String(gid));
  const own = byGid[0] ?? [];
  const proved =
    gid > 0 &&
    byGid.length === 1 &&
    own[0] === name &&
    ['x', '*', '!', ''].includes(own[1] ?? '?') &&
    (own[3] === '' || (own[3] ?? '').split(',').every((member) => member === name)) &&
    sameGid.length === 1 &&
    accounts.length === 1 &&
    accounts[0]?.[0] === name &&
    accounts[0]?.[2] === String(uid);
  return proved ? String(gid) : null;
}

describe('what init writes', () => {
  it('writes the policy file and one pre-commit hook', () => {
    const repo = gitRepo();
    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('writes exactly one hook, which runs the umbrella and not three gates', () => {
    const repo = gitRepo();
    init(repo);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');

    expect(hook).toMatch(/conductor run --staged/);
    expect(hook).toContain(MANAGED_HOOK_MARKER);
    expect(hook).not.toMatch(/dep-guard scan/);
    expect(hook).not.toMatch(/vault-guard scan/);
  });

  it('writes a hook that runs the commit stage, not every stage', () => {
    // A pre-commit hook is the commit stopping point, so it asks for that
    // stage by name rather than for everything. Without it the hook would
    // run the intent gate on every commit, which is the per-task ceremony
    // the stage split exists to keep out of a commit.
    const repo = gitRepo();
    init(repo);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');

    expect(hook).toMatch(/conductor run --staged --stage commit/);
  });

  it('records the hook it actually wrote, so revert still recognises it', () => {
    // The manifest hashes the hook's contents. A hook text change that did
    // not reach the manifest would make every revert report the hook as
    // edited by hand and refuse to remove anything.
    const repo = gitRepo();
    init(repo);

    const revert = revertInit({ cwd: repo, pathValue: '' });

    expect(revert.ok).toBe(true);
    expect(revert.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('enables gates it found and lists the rest disabled rather than omitting them', () => {
    const repo = gitRepo();
    const bin = tempDir();
    shim(bin, 'vault-guard');

    init(repo, { pathValue: bin });
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');

    expect(policy).toMatch(/secrets:\n\s+product: vault-guard\n\s+enabled: true/);
    expect(policy).toMatch(/dependencies:\n\s+product: dep-guard\n\s+enabled: false/);
    expect(policy).toMatch(/intent:\n\s+product: intent-guard\n\s+enabled: false/);
    // The npm gates name the scoped package, never the bare name (C4).
    expect(policy).toMatch(
      /Install @vaultcompass\/dep-guard, then set enabled: true\.\n\s+dependencies:/
    );
    expect(policy).toMatch(
      /Install @vaultcompass\/intent-guard, then set enabled: true\.\n\s+intent:/
    );
    expect(policy).not.toMatch(/Install (dep-guard|intent-guard|vault-guard),/);
    // The two external roles are listed too, off, with the line saying why.
    expect(policy).toMatch(
      /# not found in node_modules\/\.bin or on PATH\. Install gitleaks, then set enabled: true\.\n\s+secrets-history:\n\s+product: gitleaks\n\s+enabled: false\n\s+stage: ci/
    );
    expect(policy).toMatch(
      /# not found in node_modules\/\.bin or on PATH\. Install osv-scanner, then set enabled: true\.\n\s+vulnerabilities:\n\s+product: osv-scanner\n\s+enabled: false\n\s+stage: ci/
    );
  });

  it('enables an external gate it finds on PATH, and says conductor does not install it', () => {
    const repo = gitRepo();
    const bin = tempDir();
    shim(bin, 'gitleaks');

    init(repo, { pathValue: bin });
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');

    expect(policy).toMatch(
      /# credentials anywhere in git history, by gitleaks \(installed by you, not by conductor\)\n\s+secrets-history:\n\s+product: gitleaks\n\s+enabled: true/
    );
    expect(policy).toMatch(/vulnerabilities:\n\s+product: osv-scanner\n\s+enabled: false/);
    expect(parsePolicy(policy, POLICY_FILE_NAME).gates['secrets-history']?.stage).toBe('ci');
  });

  it('says in one line that an external gate it enabled must be installed by the workflow too', () => {
    const repo = gitRepo();
    const bin = tempDir();
    shim(bin, 'gitleaks');
    shim(bin, 'osv-scanner');

    const lines = renderInitHuman(init(repo, { pathValue: bin })).split('\n');
    const notes = lines.filter((line) => /found on this machine's PATH/.test(line));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/secrets-history \(gitleaks\)/);
    expect(notes[0]).toMatch(/vulnerabilities \(osv-scanner\)/);
    expect(notes[0]).toMatch(/workflow must install/);
  });

  it('prints no such line when no external gate was enabled', () => {
    const repo = gitRepo();
    const bin = tempDir();
    shim(bin, 'vault-guard');
    expect(renderInitHuman(init(repo, { pathValue: bin }))).not.toMatch(/found on this machine's PATH/);
  });

  it('writes each gate stage explicitly, so the file explains when each one runs', () => {
    // The generated policy file is where a user discovers the vocabulary.
    // A default that exists only in the parser is a default nobody can see,
    // and the intent gate sitting at a different stage from the other two is
    // exactly the thing that needs saying out loud.
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');

    expect(policy).toMatch(/dependencies:\n(?:.*\n)*?\s+stage: commit/);
    expect(policy).toMatch(/secrets:\n(?:.*\n)*?\s+stage: commit/);
    expect(policy).toMatch(/intent:\n(?:.*\n)*?\s+stage: ci/);
  });

  it('writes each gate enforce explicitly, by the same rule that writes stage', () => {
    // The file writes stage on every gate on the argument that a default
    // living only in the parser is undiscoverable. enforce is the same kind
    // of key and was getting a comment instead, which is that argument
    // applied to one of two identical cases.
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');

    expect(policy).toMatch(/dependencies:\n(?:.*\n)*?\s+enforce: true/);
    expect(policy).toMatch(/secrets:\n(?:.*\n)*?\s+enforce: true/);
    expect(policy).toMatch(/intent:\n(?:.*\n)*?\s+enforce: false/);
  });

  it('starts the intent gate off the exit code when there is no frozen contract yet, which is the ramp the design calls for', () => {
    // The adoption ramp is a thing a fresh init should PRODUCE, not a thing
    // it describes and leaves for somebody to hand-edit into three
    // repositories, which is what actually happened. This repository has no
    // .intent-guard/intent-contract.yaml, so the ramp still applies (issue
    // #57 changes the default only once a contract IS frozen -- see "init
    // and the intent gate's enforce default" below).
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const intent = policy.slice(policy.indexOf('  intent:'));

    expect(intent).toMatch(/# No frozen contract yet \(\.intent-guard\/intent-contract\.yaml\)/);
    expect(intent).toMatch(/set this to true by hand/);
    expect(intent).toMatch(/enforce: false/);
  });

  it('writes an options comment per gate: no fail-on example for gitleaks or osv-scanner, which have no severity floor', () => {
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const block = (role: string, next: string): string =>
      policy.slice(policy.indexOf(`  ${role}:\n`), policy.indexOf(`  ${next}:\n`));
    const history = block('secrets-history', 'vulnerabilities');
    const vulns = policy.slice(policy.indexOf('  vulnerabilities:\n'));

    expect(history).not.toMatch(/fail-on/);
    expect(history).toMatch(/\.gitleaks\.toml/);
    expect(vulns).not.toMatch(/fail-on/);
    expect(vulns).toMatch(/osv-scanner\.toml/);
    // The gates that do have a threshold keep the example.
    expect(block('dependencies', 'secrets')).toMatch(/fail-on: high/);
    expect(block('secrets', 'intent')).toMatch(/fail-on: high/);
    // And the file still loads.
    expect(() => parsePolicy(policy, POLICY_FILE_NAME)).not.toThrow();
  });

  it('writes a policy file that still validates against the shipped schema', () => {
    const repo = gitRepo();
    init(repo);

    const parsed = parsePolicy(
      readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8'),
      POLICY_FILE_NAME
    );

    expect(parsed.gates.dependencies?.enforce).toBe(true);
    expect(parsed.gates.secrets?.enforce).toBe(true);
    expect(parsed.gates.intent?.enforce).toBe(false);
  });

  it('says in the file why a gate is switched off, so the file explains itself', () => {
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    // Named in resolution order, which is the repository's own copy first.
    expect(policy).toMatch(/# not found in node_modules\/\.bin or on PATH/);
  });

  it('writes byte-identical output on two runs in two repositories', () => {
    const first = gitRepo();
    const second = gitRepo();
    init(first);
    init(second);
    expect(readFileSync(path.join(first, POLICY_FILE_NAME), 'utf8')).toBe(
      readFileSync(path.join(second, POLICY_FILE_NAME), 'utf8')
    );
  });

  it('refuses in a directory that is not a git repository', () => {
    const result = init(tempDir());
    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('not-a-git-repository');
  });
});

// The hook is opt-in (issue #48, spec decision 6): a fresh `conductor init`
// writes the policy file and the manifest, and nothing under .git/hooks,
// unless --hook is given. .git/hooks is never part of a clone, so writing one
// unconditionally is a promise init cannot keep past the first checkout, and
// every CI-only adopter that never wanted a local hook got one anyway.
describe('init without --hook', () => {
  it('writes the policy file and the manifest, and no hook at all', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: false });

    expect(result.ok).toBe(true);
    expect(result.hookRequested).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);

    // The manifest itself, not only the filesystem: a hook entry recorded
    // here with no hook on disk is exactly the state that made an earlier
    // --revert report success while a hook kept running (see init.ts's
    // revertInit doc comment). Nothing of kind 'hook' belongs in this
    // manifest at all.
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { files: Array<{ kind: string }> };
    expect(manifest.files.some((file) => file.kind === 'hook')).toBe(false);
  });

  // The `init` helper above defaults `hook` to true so the rest of this file,
  // which predates --hook being opt-in, does not have to say so on every
  // call. That default would silently hide a regression in planInit's own
  // default, so this test bypasses the helper and calls planInit/applyInit
  // directly with `hook` left OUT of the options entirely, exactly as the
  // real CLI does when nobody passes --hook.
  it('writes no hook when hook is absent from the options, not merely false', () => {
    const repo = gitRepo();
    const options = { cwd: repo, pathValue: '' } as Parameters<typeof planInit>[0];

    const plan = planInit(options);
    const result = applyInit(plan, options);

    expect(result.ok).toBe(true);
    expect(result.hookRequested).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    const rendered = renderInitHuman(result);
    expect(rendered.trimEnd().split('\n').pop()).toMatch(/^No pre-commit hook was written/);
  });

  it('prints one line saying no hook was written and how to add one', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: false });
    const rendered = renderInitHuman(result);

    expect(rendered.trimEnd().split('\n').pop()).toMatch(/^No pre-commit hook was written/);
    expect(rendered).toMatch(/conductor init --hook/);
  });

  it('--dry-run reflects the same: no hook is planned and the same line prints', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: false, dryRun: true });
    const rendered = renderInitHuman(result);

    expect(result.hookPath).toBe('');
    expect(result.actions.some((action) => action.kind === 'write' && action.path.includes('hook'))).toBe(
      false
    );
    expect(rendered.trimEnd().split('\n').pop()).toMatch(/^No pre-commit hook was written/);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    // The policy file and the manifest are still planned, dry run or not:
    // --hook only ever changes whether a hook is among the writes.
    expect(rendered).toMatch(/would write \.guardrails\.yaml/);
    expect(rendered).toMatch(/would write \.guardrails\/manifest\.json/);
  });

  it('is not blocked by a hook conflict that would refuse a --hook run', () => {
    // A repository wired for husky gets its policy file exactly as readily
    // as one with nothing wired at all, because none of that hook-manager
    // detection runs when no hook was asked for.
    const repo = huskyRepoWithGateHook();

    const result = init(repo, { hook: false });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('--adopt without --hook errors clearly rather than silently doing nothing', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: false, adopt: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].reason).toBe('flag-requires-hook');
    expect(result.conflicts[0].guidance).toMatch(/--adopt only makes sense together with --hook/);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  it('--force without --hook errors clearly rather than silently doing nothing', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: false, force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('flag-requires-hook');
    expect(result.conflicts[0].guidance).toMatch(/--force only makes sense together with --hook/);
  });

  it('--revert still removes a hook a previous --hook run wrote', () => {
    const repo = gitRepo();
    init(repo, { hook: true });
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);

    const revert = revertInit({ cwd: repo, pathValue: '' });

    expect(revert.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('with --hook, still writes the hook exactly as before', () => {
    const repo = gitRepo();

    const result = init(repo, { hook: true });

    expect(result.ok).toBe(true);
    expect(result.hookRequested).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);
    const rendered = renderInitHuman(result);
    expect(rendered).toMatch(/Note: the pre-commit hook uses/);
    expect(rendered).not.toMatch(/No pre-commit hook was written/);
  });
});

// Issue #57: a fresh init used to leave the intent gate unenforced no matter
// what, so a frozen contract with protected paths produced findings that
// never failed the check until somebody hand-edited enforce: true in on a
// separate commit. Init now writes enforce: true from the start when a
// frozen contract already exists at init time.
describe("init and the intent gate's enforce default", () => {
  /** Exactly the shape intent-guard's own isContractFrozen reads: both
   * frozen_by: user AND an approval block, matching intent-prepare.ts's own
   * contractIsFrozenAt, which is what src/init-policy.ts's
   * intentContractIsFrozen reuses. */
  function freezeIntentContract(repo: string): void {
    mkdirSync(path.join(repo, '.intent-guard'), { recursive: true });
    writeFileSync(
      path.join(repo, '.intent-guard', 'intent-contract.yaml'),
      ['contract_id: ic-1', 'frozen_by: user', 'approval:', '  approved_by: a person', ''].join('\n')
    );
  }

  it('writes the intent gate enforced when a frozen contract already exists', () => {
    const repo = gitRepo();
    freezeIntentContract(repo);

    const result = init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const intent = policy.slice(policy.indexOf('  intent:'));

    expect(result.ok).toBe(true);
    expect(intent).toMatch(/enforce: true/);
    expect(intent).toMatch(/# A frozen contract already exists at \.intent-guard\/intent-contract\.yaml/);
    const parsed = parsePolicy(policy, POLICY_FILE_NAME);
    expect(parsed.gates.intent?.enforce).toBe(true);
  });

  it('writes the intent gate unenforced, with a comment saying why, when there is no frozen contract', () => {
    const repo = gitRepo();

    const result = init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const intent = policy.slice(policy.indexOf('  intent:'));

    expect(result.ok).toBe(true);
    expect(intent).toMatch(/enforce: false/);
    expect(intent).toMatch(/# No frozen contract yet \(\.intent-guard\/intent-contract\.yaml\)/);
    const parsed = parsePolicy(policy, POLICY_FILE_NAME);
    expect(parsed.gates.intent?.enforce).toBe(false);
  });

  it('writes require-frozen: false beside enforce: false, so the gate runs and does not block when no contract exists', () => {
    // intent-guard blocks on a missing contract when require-frozen is true,
    // its default. An init-written gate with no contract must not print a
    // BLOCKING critical finding on every full run.
    const repo = gitRepo();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const parsed = parsePolicy(policy, POLICY_FILE_NAME);

    expect(parsed.gates.intent?.enforce).toBe(false);
    expect(parsed.gates.intent?.options).toEqual({ 'require-frozen': false });
  });

  it('leaves require-frozen at its default once a contract is frozen', () => {
    const repo = gitRepo();
    freezeIntentContract(repo);
    init(repo);
    const parsed = parsePolicy(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8'), POLICY_FILE_NAME);

    expect(parsed.gates.intent?.enforce).toBe(true);
    expect(parsed.gates.intent?.options).toEqual({});
  });

  it('does not enforce on an unfrozen draft: frozen_by alone, with no approval, is not frozen', () => {
    // The same rule intent-prepare.ts's contractIsFrozenAt documents: a real
    // freeze always writes both frozen_by and approval, so requiring both
    // excludes no contract either tool actually produces, and admitting
    // frozen_by alone would enforce against a draft nobody approved.
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.intent-guard'), { recursive: true });
    writeFileSync(
      path.join(repo, '.intent-guard', 'intent-contract.yaml'),
      'contract_id: ic-1\nfrozen_by: user\n'
    );

    const result = init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');

    expect(result.ok).toBe(true);
    expect(policy.slice(policy.indexOf('  intent:'))).toMatch(/enforce: false/);
  });

  it('reads the frozen contract from the legacy .conductor directory too', () => {
    // intent-prepare.ts's frozenNativeContractPath checks the legacy path as
    // a fallback, and this reuses that same function rather than a narrower
    // check of its own, so the two cannot disagree.
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.conductor'), { recursive: true });
    writeFileSync(
      path.join(repo, '.conductor', 'intent-contract.yaml'),
      ['contract_id: ic-1', 'frozen_by: user', 'approval:', '  approved_by: a person', ''].join('\n')
    );

    const result = init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const intent = policy.slice(policy.indexOf('  intent:'));

    expect(result.ok).toBe(true);
    expect(intent).toMatch(/enforce: true/);
    // The comment must name the path the frozen contract was ACTUALLY found
    // at. renderPolicy used to always name the canonical
    // .intent-guard/intent-contract.yaml here even when the frozen contract
    // that triggered enforcement lived at this legacy path instead.
    expect(intent).toMatch(/# A frozen contract already exists at \.conductor\/intent-contract\.yaml/);
  });
});

describe('idempotence', () => {
  it('does nothing on a second run and says so', () => {
    const repo = gitRepo();
    init(repo);
    const hookBefore = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');

    const second = init(repo);

    expect(second.ok).toBe(true);
    expect(second.alreadyInstalled).toBe(true);
    expect(second.actions.every((action) => action.kind === 'skip')).toBe(true);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(hookBefore);
  });

  it('leaves a policy file the user has edited completely alone', () => {
    const repo = gitRepo();
    init(repo);
    const edited = 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n';
    writeFileSync(path.join(repo, POLICY_FILE_NAME), edited);

    init(repo);

    expect(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8')).toBe(edited);
  });
});

// A hook carrying the umbrella's own marker used to be skipped whatever it
// said, so the hook an OLDER conductor wrote survived every re-init: it kept
// running the old command line, and it was never entered in the new
// manifest, so a later --revert walked past it and left it behind.
describe('re-init over a hook a previous conductor wrote', () => {
  const OLD_HOOK = [
    '#!/bin/sh',
    `# Guardrail pre-commit hook. ${MANAGED_HOOK_MARKER}`,
    'conductor_status=0',
    'conductor run --staged || conductor_status=$?',
    'exit "$conductor_status"',
    '',
  ].join('\n');

  function manifestOf(repo: string): {
    files: Array<{ path: string; sha256: string; kind: string }>;
    adopted: { path: string; content: string; product: string } | null;
  } {
    return JSON.parse(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8'));
  }

  /**
   * A repository as an older conductor would have left it: the hook it wrote
   * on disk, and the manifest recording that hook's own digest. Nobody has
   * touched either since.
   */
  function repoFromOlderConductor(): string {
    const repo = gitRepo();
    init(repo);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, OLD_HOOK);

    const manifest = manifestOf(repo);
    for (const file of manifest.files) {
      if (file.kind === 'hook') {
        file.sha256 = createHash('sha256').update(OLD_HOOK).digest('hex');
      }
    }
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
    return repo;
  }

  it('replaces it, because the manifest says it is ours and nobody edited it', () => {
    const repo = repoFromOlderConductor();

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.alreadyInstalled).toBe(false);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toMatch(/conductor run --staged --stage commit/);
    expect(
      result.actions.some((action) => action.path.endsWith('pre-commit') && action.kind === 'write')
    ).toBe(true);
    expect(
      result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail
    ).toMatch(/older conductor/);
  });

  it('records the new digest, so a later revert actually removes the hook', () => {
    // The half of the bug nobody sees until they try to uninstall: the old
    // hook was never entered in the manifest, so revert walked past it.
    const repo = repoFromOlderConductor();
    init(repo);

    const hookEntry = manifestOf(repo).files.find((file) => file.kind === 'hook');
    expect(hookEntry?.sha256).toBe(
      createHash('sha256').update(
        readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')
      ).digest('hex')
    );
    // Not the old digest still sitting there because nothing was replaced:
    // that state also satisfies "the manifest matches the file on disk".
    expect(hookEntry?.sha256).not.toBe(createHash('sha256').update(OLD_HOOK).digest('hex'));

    const revert = revertInit({ cwd: repo, pathValue: '' });

    expect(revert.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('reports the update under --dry-run and writes nothing', () => {
    const repo = repoFromOlderConductor();

    const result = init(repo, { dryRun: true });

    expect(result.ok).toBe(true);
    expect(
      result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail
    ).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(OLD_HOOK);
  });

  it('keeps the policy file in the manifest rather than dropping it on the upgrade', () => {
    // applyInit rebuilds the manifest from what it wrote, and on an upgrade
    // that is the hook alone. Dropping the policy entry would make revert
    // stop knowing about a file init had written.
    const repo = repoFromOlderConductor();
    init(repo);

    const paths = manifestOf(repo).files.map((file) => path.basename(file.path));
    expect(paths).toContain(POLICY_FILE_NAME);
  });

  it('keeps an adopted gate hook recoverable across the upgrade', () => {
    // The manifest is the only copy of the hook --adopt replaced. An
    // upgrade that rebuilt the manifest without it would make the gate's own
    // hook unrestorable, which is the failure the revert rules already name.
    const repo = gitRepo();
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), original);
    init(repo, { adopt: true });

    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), OLD_HOOK);
    const manifest = manifestOf(repo);
    for (const file of manifest.files) {
      if (file.kind === 'hook') {
        file.sha256 = createHash('sha256').update(OLD_HOOK).digest('hex');
      }
    }
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );

    init(repo);

    expect(manifestOf(repo).adopted?.content).toBe(original);
  });
});

// The hook is already exactly right, so there is nothing to write. The
// manifest is the part that has gone missing, and without it --revert has
// no record that the hook is the umbrella's, so it reports success and
// leaves a hook behind that runs a tool the repository no longer wants.
describe('re-init when the hook is current but the manifest is gone', () => {
  function repoWithLostManifest(): string {
    const repo = gitRepo();
    init(repo);
    // What a "git clean", a deleted .guardrails directory, or an install
    // from before there were manifests leaves behind.
    rmSync(path.join(repo, path.dirname(MANIFEST_RELATIVE_PATH)), {
      recursive: true,
      force: true,
    });
    return repo;
  }

  it('records the hook it found, rather than writing a manifest without it', () => {
    const repo = repoWithLostManifest();

    const result = init(repo);

    expect(result.ok).toBe(true);
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { files: Array<{ path: string; sha256: string; kind: string }> };
    const hookEntry = manifest.files.find((file) => file.kind === 'hook');
    expect(hookEntry).toBeDefined();
    expect(hookEntry?.sha256).toBe(
      createHash('sha256')
        .update(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8'))
        .digest('hex')
    );
  });

  it('leaves the hook byte for byte alone while doing it', () => {
    const repo = repoWithLostManifest();
    const before = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');

    init(repo);

    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(before);
  });

  it('makes a later revert actually remove the hook', () => {
    const repo = repoWithLostManifest();
    init(repo);

    const revert = revertInit({ cwd: repo, pathValue: '' });

    expect(revert.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('writes nothing under --dry-run', () => {
    const repo = repoWithLostManifest();

    const result = init(repo, { dryRun: true });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });

  it('still does nothing at all when the manifest already records the hook', () => {
    // The ordinary second run. Nothing is missing, so nothing is rebuilt.
    const repo = gitRepo();
    init(repo);

    const second = init(repo);

    expect(second.alreadyInstalled).toBe(true);
    expect(second.actions.every((action) => action.kind === 'skip')).toBe(true);
  });
});

describe('re-init over a managed hook somebody edited', () => {
  const EDITED = [
    '#!/bin/sh',
    `# Guardrail pre-commit hook. ${MANAGED_HOOK_MARKER}`,
    '# and one line of my own',
    'exit 0',
    '',
  ].join('\n');

  it('refuses rather than silently discarding the edit', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), EDITED);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('changed-since-init');
    expect(result.conflicts[0].guidance).toMatch(/--force/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(EDITED);
  });

  it('replaces it under --force', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), EDITED);

    const result = init(repo, { force: true });

    expect(result.ok).toBe(true);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toMatch(
      /conductor run --staged --stage commit/
    );
  });

  it('treats a marked hook with no manifest at all the same way', () => {
    // Nothing on disk says this hook is the one conductor wrote, so it is
    // not the umbrella's to overwrite on its own say-so.
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), EDITED);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('changed-since-init');
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });
});

describe('dry run', () => {
  it('prints every file it would touch and writes none of them', () => {
    const repo = gitRepo();
    const result = init(repo, { dryRun: true });

    const paths = result.actions.map((action) => action.path);
    expect(paths).toContain(POLICY_FILE_NAME);
    expect(paths).toContain(MANIFEST_RELATIVE_PATH);
    expect(paths.some((entry) => entry.endsWith('pre-commit'))).toBe(true);

    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });
});

describe('revert', () => {
  it('removes exactly what init wrote', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, 'unrelated.txt'), 'not ours\n');

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
    expect(existsSync(path.join(repo, 'unrelated.txt'))).toBe(true);
  });

  it('takes the .guardrails directory with the last file it held', () => {
    const repo = gitRepo();
    init(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    // An empty directory left behind is the one visible trace of a revert
    // that reported it had removed everything.
    expect(existsSync(path.join(repo, '.guardrails'))).toBe(false);
  });

  it('leaves the .guardrails directory when something else is in it', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, '.guardrails', 'theirs.txt'), 'somebody else put this here\n');

    const result = revertInit({ cwd: repo, pathValue: '' });

    // "Removes exactly what init wrote, and nothing else" includes the
    // directory: it is only ours while it holds only our files.
    expect(existsSync(path.join(repo, '.guardrails', 'theirs.txt'))).toBe(true);

    // And it says so. A directory the tool created and then left behind,
    // with no line about it, reads as something revert forgot rather than
    // as something it decided.
    const kept = result.actions.find((action) => action.path === '.guardrails');
    expect(kept?.kind).toBe('skip');
    expect(kept?.detail).toMatch(/something else/);
    // Still a clean revert: everything of ours is gone.
    expect(result.ok).toBe(true);
  });

  it('reports the directory as removed when it went with the manifest', () => {
    const repo = gitRepo();
    init(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    const directory = result.actions.find((action) => action.path === '.guardrails');
    expect(directory?.kind).toBe('remove');
  });

  it('leaves a policy file the user changed after init, rather than deleting their work', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, POLICY_FILE_NAME), 'version: 1\ngates:\n  secrets:\n    product: vault-guard\n');

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(result.actions.some((action) => action.detail.includes('changed since init'))).toBe(true);
    // Something was left behind, so this is not a success.
    expect(result.ok).toBe(false);
    // The hook is gone, so an edited policy file left behind is inert.
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    // And the manifest survives, still holding the entry it could not act on.
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });
});

// The reviewer's scratch sequences. Before the fix, revert deleted the
// manifest unconditionally and returned ok: true even when it had skipped a
// file, which produced two states nobody could get out of.
describe('revert with a hook the user edited', () => {
  function editedHook(repo: string): void {
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\n# a local tweak\n`);
  }

  it('leaves the policy file in place too, so no hook is left running without one', () => {
    const repo = gitRepo();
    init(repo);
    editedHook(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    // The proven consequence: removing the policy file here leaves an edited
    // hook running conductor with nothing to read, so every commit after this
    // is refused with exit 2 while revert reported success.
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);
  });

  it('removes nothing at all while the hook survives', () => {
    // The tests around this one assert that this file and that file still
    // exist, one at a time. The guarantee is the whole of it: while the hook
    // is still there, revert removes nothing, because anything it did remove
    // would be removed from under a hook that is still running. Asserted on
    // the action list rather than on a list of paths, so a file added to
    // what init writes is covered without anybody remembering to come back.
    const repo = gitRepo();
    init(repo);
    editedHook(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.actions.length).toBeGreaterThan(0);
    expect(result.actions.map((action) => action.kind)).not.toContain('remove');
    expect(result.actions.every((action) => action.kind === 'skip')).toBe(true);
  });

  it('keeps the manifest, so a second revert still knows what it is looking at', () => {
    const repo = gitRepo();
    init(repo);
    editedHook(repo);

    revertInit({ cwd: repo, pathValue: '' });

    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { files: unknown[] };
    expect(manifest.files.length).toBeGreaterThan(0);
  });

  it('says what was left and why', () => {
    const repo = gitRepo();
    init(repo);
    editedHook(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.conflicts[0].reason).toBe('changed-since-init');
    expect(result.conflicts[0].guidance).toMatch(/--force/);
  });

  it('cleans up on a second revert with --force', () => {
    const repo = gitRepo();
    init(repo);
    editedHook(repo);
    revertInit({ cwd: repo, pathValue: '' });

    const forced = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(forced.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });
});

describe('revert after adopting a gate hook', () => {
  const ORIGINAL = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;

  function adopted(): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), ORIGINAL);
    init(repo, { adopt: true });
    return repo;
  }

  it('keeps the adopted content in the manifest when the hook was edited', () => {
    const repo = adopted();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\n# a local tweak\n`);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    // The manifest holds the only copy of the gate's own hook. Deleting it
    // here makes that hook unrecoverable.
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { adopted: { content: string } | null };
    expect(manifest.adopted?.content).toBe(ORIGINAL);
  });

  it('does not put the adopted hook back while the umbrella hook is still there', () => {
    // The negative half of the restore rule, and the half nothing pinned.
    // Both existing tests check that the gate's own hook IS restored once the
    // umbrella hook is gone. Restoring it while the umbrella hook survives
    // would write over the very edit the user asked to keep, at the same
    // path, and revert would report a conflict while having overwritten it.
    const repo = adopted();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\n# a local tweak\n`);
    const edited = readFileSync(hookPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(readFileSync(hookPath, 'utf8')).toBe(edited);
    expect(readFileSync(hookPath, 'utf8')).not.toBe(ORIGINAL);
    expect(result.actions.map((action) => action.kind)).not.toContain('restore');
  });

  it('restores the gate own hook byte for byte under --force', () => {
    const repo = adopted();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}\n# a local tweak\n`);
    revertInit({ cwd: repo, pathValue: '' });

    const forced = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(forced.ok).toBe(true);
    expect(readFileSync(hookPath, 'utf8')).toBe(ORIGINAL);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });

  it('restores it when the umbrella hook was deleted by hand, even on a partial revert', () => {
    // The restore condition is read off the world: is the hook this manifest
    // records still on disk. Here it is not, because somebody deleted it, so
    // the gate's own hook goes back even though the policy file was edited
    // and revert cannot finish. A condition derived from what this pass
    // REMOVED rather than from what is there would get this wrong, and the
    // user would be left with no pre-commit hook at all.
    const repo = adopted();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    rmSync(hookPath);
    writeFileSync(path.join(repo, POLICY_FILE_NAME), '# edited by hand\nversion: 1\ngates: {}\n');

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(readFileSync(hookPath, 'utf8')).toBe(ORIGINAL);
    expect(result.actions.filter((action) => action.kind === 'restore')).toHaveLength(1);
    // And the manifest stops claiming an adoption, so a second revert does
    // not write the gate's hook back over whatever is there by then.
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { adopted: unknown };
    expect(manifest.adopted).toBeNull();
  });

  it('restores it without --force when the umbrella hook was left untouched', () => {
    const repo = adopted();

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(ORIGINAL);
  });
});

describe('revert, continued', () => {

  it('refuses when there is no manifest, rather than guessing what to delete', () => {
    const result = revertInit({ cwd: gitRepo(), pathValue: '' });
    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('no-manifest');
  });

  it('refuses when the manifest will not parse, and says so as a conflict', () => {
    // A corrupt manifest used to throw a raw parser error out of revert, so
    // the hook stayed installed and the message was a JSON parser's rather
    // than an answer. Unreadable is its own conflict, not the same one as
    // missing: a missing manifest means there is nothing to act on, while an
    // unreadable one means there is a record and it cannot be trusted, and
    // the two send a reader to different fixes.
    const repo = gitRepo();
    init(repo);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const hookBefore = readFileSync(hookPath, 'utf8');
    const policyBefore = readFileSync(policyPath, 'utf8');
    const corrupt = '{"version": 1, "files": [';
    writeFileSync(manifestPath, corrupt);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].reason).toBe('manifest-unreadable');
    expect(result.conflicts[0].path).toBe(MANIFEST_RELATIVE_PATH);
    expect(result.conflicts[0].guidance).toMatch(/[Nn]othing was removed/);
    expect(result.conflicts[0].guidance).toMatch(/by hand/);

    // Nothing is guessed, so nothing moves.
    expect(readFileSync(hookPath, 'utf8')).toBe(hookBefore);
    expect(readFileSync(policyPath, 'utf8')).toBe(policyBefore);
    expect(readFileSync(manifestPath, 'utf8')).toBe(corrupt);
    expect(result.actions).toHaveLength(0);
  });
});

describe('hook collisions', () => {
  it('refuses to overwrite a foreign hook', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nmake lint\n');

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('foreign-hook');
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  // Audit 2026-12-08, L3. Three refusals told the reader to wire
  // "conductor run --staged" with no stage, which runs every stage at commit
  // time, the intent gate included: what the generated hook is written not to do.
  it('tells the reader of every hook refusal to run the commit stage, as the generated hook does', () => {
    const guidanceFor = (content: string): string => {
      const repo = gitRepo();
      mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
      writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), content);
      return init(repo).conflicts[0].guidance;
    };

    for (const content of ['#!/bin/sh\nmake lint\n', LEFTHOOK_GENERATED, PRE_COMMIT_FRAMEWORK_GENERATED]) {
      const guidance = guidanceFor(content);
      expect(guidance).toContain('conductor run --staged --stage commit');
      expect(guidance.replace(/conductor run --staged --stage commit/g, '')).not.toContain('conductor run --staged');
    }
  });

  /** Exit status of an sh script in which `conductor` and `own-check` exit as given. */
  const shStatus = (script: string, conductor: number, ownCheck: number): number | null => {
    const bin = tempDir();
    for (const [name, status] of [['conductor', conductor], ['own-check', ownCheck]] as const) {
      writeFileSync(path.join(bin, name), `#!/bin/sh\nexit ${status}\n`);
      chmodSync(path.join(bin, name), 0o755);
    }
    return spawnSync('/bin/sh', ['-c', script], { env: { PATH: bin } }).status;
  };

  /**
   * The commands a hook under test runs, told by commitUnder's environment
   * what to do. One directory serves a whole case: macOS checks each new
   * executable on its first run, which is most of what a commit here costs.
   */
  const commitBin = (conductorDir?: string): string => {
    const bin = shimDirWithGit();
    shim(
      conductorDir ?? bin,
      'conductor',
      '#!/bin/sh\necho conductor >> "$RAN_LOG"\ngit grep --cached -q MARKER-TEXT && exit 1\nexit "$CONDUCTOR_EXIT"\n'
    );
    shim(
      bin,
      'own-check',
      '#!/bin/sh\necho own-check >> "$RAN_LOG"\n' +
        'if [ -n "$OWN_CHECK_STAGES" ]; then echo MARKER-TEXT > generated.txt; git add generated.txt; fi\n' +
        'exit "$OWN_CHECK_EXIT"\n'
    );
    shim(bin, 'own-check2', '#!/bin/sh\necho own-check2 >> "$RAN_LOG"\nexit "$OWN_CHECK2_EXIT"\n');
    return bin;
  };

  /**
   * What one real commit does under the hook at `hook`: the files it
   * committed, or null when it was refused, and what ran. `conductor` exits as
   * given, or 1 when the index holds the marker text a staging `own-check`
   * writes and stages. `own-check2` is a second check of the hook's own.
   */
  const commitUnder = (
    repo: string,
    hook: string,
    given: { conductor?: number; ownCheck?: number; ownCheck2?: number; stages?: boolean },
    bin = commitBin()
  ): { committed: string[] | null; ran: string[] } => {
    const log = path.join(tempDir(), 'log');
    writeFileSync(log, '');
    const env = {
      ...childEnv(pathLedBy(bin)),
      RAN_LOG: log,
      CONDUCTOR_EXIT: String(given.conductor ?? 0),
      OWN_CHECK_EXIT: String(given.ownCheck ?? 0),
      OWN_CHECK2_EXIT: String(given.ownCheck2 ?? 0),
      OWN_CHECK_STAGES: given.stages === true ? 'yes' : '',
    };
    chmodSync(hook, 0o755);
    // The log's own path, so a second commit in one repository has a change.
    writeFileSync(path.join(repo, 'change.txt'), `${log}\n`);
    execFileSync('git', ['add', 'change.txt'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '--quiet', '-m', 'change'], { cwd: repo, env });
    const files = execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: repo, encoding: 'utf8' });
    return {
      committed: commit.status === 0 ? files.trim().split('\n') : null,
      ran: readFileSync(log, 'utf8').trim().split('\n'),
    };
  };

  /** A repository with `content` as its pre-commit hook, wired as husky 8, husky 9 or plain git runs one. */
  const wireHook = (name: string, content: string): { repo: string; hook: string } => {
    const repo = name.includes('husky 8') ? husky8Repo() : name.includes('husky 9') ? huskyRepo() : gitRepo();
    const hook = path.join(repo, name.includes('husky') ? '.husky' : path.join('.git', 'hooks'), 'pre-commit');
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, content);
    return { repo, hook };
  };

  /** The hook `before` with what init's refusal of it says to do done to it, and nothing else. */
  const followAdvice = (name: string, before: string): string => {
    const guidance = init(wireHook(name, before).repo).conflicts[0].guidance;
    const parens = /leave your own lines as they are: put "([^"]+)" on a line of its own above them.* and "([^"]+)" on a line of its own below them/.exec(guidance);
    const last = /add this as the last line, directly below the "\)": "([^"]+)"/.exec(guidance);
    expect([parens?.[1], parens?.[2], last?.[1]]).toEqual([
      '(',
      ')',
      '[ $? -eq 0 ] && conductor run --staged --stage commit || exit $?',
    ]);
    // The lines kept above the "(" are the ones the message names, no others.
    expect(guidance).toContain('put "(" on a line of its own above them, below the #! line, and');
    expect(guidance).toContain('with any line that sources husky.sh or sets PATH above the "("');
    const lines = before.trimEnd().split('\n');
    const stays = (line: string): boolean =>
      line.startsWith('#!') || line.includes('husky.sh') || /^(export )?PATH=/.test(line);
    return [
      ...lines.filter(stays),
      parens?.[1],
      ...lines.filter((line) => !stays(line)),
      parens?.[2],
      last?.[1],
      '',
    ].join('\n');
  };

  // Ways this advice has been wrong. After a bare line, the hook's status was
  // the umbrella's alone, and a commit the project's own check failed on went
  // through. Above the first command, the umbrella judged the index before a
  // code generator staged a secret into it, and ran twice in a husky 8 hook.
  // "|| exit $?" after a block or a function call switched set -e off inside
  // it, and taking off a final "exit $status" took off the check. So the
  // advice init prints is applied to each kind of sh hook, and real commits
  // are made under the hook before and after.
  it.each([
    ['a plain sh hook', '#!/bin/sh\nown-check\n'],
    ['a sh hook of two commands', '#!/bin/sh\nown-check\nown-check2 # quick\n'],
    ['a sh hook under set -e', '#!/bin/sh\nset -e\nown-check\nown-check2\n'],
    ['a sh hook whose check is a list, under set -e', '#!/bin/sh\nset -e\nown-check && own-check2\n'],
    ['a sh hook that ends in an if block, under set -e', '#!/bin/sh\nset -e\nif true; then\n  own-check\n  own-check2\nfi\n'],
    ['a sh hook that ends in a case, under set -e', '#!/bin/sh\nset -e\ncase x in\n  x) own-check; own-check2 ;;\nesac\n'],
    ['a sh hook that calls a function, under set -e', '#!/bin/sh\nset -e\nchecks() { own-check; own-check2; }\nchecks\n'],
    ['a sh hook that calls a function', '#!/bin/sh\nchecks() { own-check || return 1; own-check2; }\nchecks\n'],
    ['a sh hook that sources a file, under set -e', '#!/bin/sh\nset -e\n. ./checks.sh\n'],
    ['a sh hook that ends in exec', '#!/bin/sh\nown-check || exit 1\nexec own-check2\n'],
    ['a sh hook that ends in exit 0', '#!/bin/sh\nown-check || exit 1\nown-check2 || exit 1\nexit 0\n'],
    ['a sh hook that ends in exit $?', '#!/bin/sh\nown-check || exit 1\nown-check2\nexit $?\n'],
    ['a sh hook that ends in exit $status', '#!/bin/sh\nstatus=0\nown-check || status=1\nown-check2 || status=1\nexit $status\n'],
    ['a sh hook whose EXIT trap sets the status', "#!/bin/sh\nstatus=0\ntrap 'exit $status' EXIT\nown-check || status=1\nown-check2 || status=1\n"],
    ['a husky 8 hook with its preamble', HUSKY_8_TRACKED_HOOK.replace('vault-guard scan --staged', 'own-check\nown-check2')],
    ['a husky 9 hook that ends in a loop', 'for check in own-check own-check2; do\n  $check\ndone\n'],
  ])('gives %s lines that stop the commit on either failure and see what the hook stages', (name, before) => {
    const after = followAdvice(name, before);
    const { repo, hook } = wireHook(name, before);
    writeFileSync(path.join(repo, 'checks.sh'), 'own-check\nown-check2\n');
    const bin = commitBin();
    const commit = (content: string, given: Parameters<typeof commitUnder>[2]): ReturnType<typeof commitUnder> => {
      writeFileSync(hook, content);
      return commitUnder(repo, hook, given, bin);
    };

    const clean = commit(before, {});
    expect(clean.committed).toEqual(['change.txt']);
    // Each once: above husky's preamble a line runs twice.
    expect(clean.ran.filter((ran) => ran === 'own-check')).toHaveLength(1);
    const all = [...clean.ran, 'conductor'];
    expect(commit(after, {})).toEqual({ committed: ['change.txt'], ran: all });

    // With one of the hook's own checks failing: refused before is refused
    // after, and committed before is committed after, once conductor has run.
    let refused = 0;
    for (const given of [{ ownCheck: 1 }, { ownCheck2: 1 }]) {
      const was = commit(before, given);
      refused += was.committed === null ? 1 : 0;
      const expected = was.committed === null ? was : { ...was, ran: [...was.ran, 'conductor'] };
      expect([given, commit(after, given)]).toEqual([given, expected]);
    }
    expect(refused).toBeGreaterThan(0);

    // And conductor's own refusal, last: this one leaves the marker staged.
    expect(commit(after, { conductor: 1 })).toEqual({ committed: null, ran: all });
    expect(commit(after, { conductor: 2 })).toEqual({ committed: null, ran: all });
    expect(commit(after, { stages: true })).toEqual({ committed: null, ran: all });
  });

  it('runs conductor when an early exit 0 in the hook skips the lines of its own', () => {
    const before = '#!/bin/sh\nSKIP=1\n[ -n "$SKIP" ] && exit 0\nown-check\n';
    const after = followAdvice('a sh hook', before);
    for (const [conductor, committed] of [[0, ['change.txt']], [1, null]] as const) {
      const { repo, hook } = wireHook('a sh hook', after);
      expect(commitUnder(repo, hook, { conductor, ownCheck: 1 })).toEqual({ committed, ran: ['conductor'] });
    }
  });

  it('finds conductor through a PATH the hook sets, when that line is above the parentheses', () => {
    const conductorDir = tempDir();
    const setsPath = `export PATH="${conductorDir}:$PATH"\n`;
    const after = followAdvice('a sh hook', `#!/bin/sh\n${setsPath}own-check\n`);
    const { repo, hook } = wireHook('a sh hook', after);
    const bin = commitBin(conductorDir);
    const both = ['own-check', 'conductor'];
    expect(commitUnder(repo, hook, {}, bin)).toEqual({ committed: ['change.txt'], ran: both });
    expect(commitUnder(repo, hook, { ownCheck: 1 }, bin)).toEqual({ committed: null, ran: ['own-check'] });
    expect(commitUnder(repo, hook, { conductor: 1 }, bin)).toEqual({ committed: null, ran: both });

    // Between the parentheses it does not reach conductor: with no other
    // install the commit is refused, and with one on the outer PATH that runs.
    const inside = after.replace(setsPath, '').replace('(\n', () => `(\n${setsPath}`);
    expect(inside).toContain(`#!/bin/sh\n(\n${setsPath}own-check\n)\n`);
    writeFileSync(hook, inside);
    expect(commitUnder(repo, hook, {}, bin)).toEqual({ committed: null, ran: ['own-check'] });
    shim(bin, 'conductor', '#!/bin/sh\necho another conductor >> "$RAN_LOG"\n');
    expect(commitUnder(repo, hook, {}, bin)).toEqual({ committed: ['change.txt'], ran: ['own-check', 'another conductor'] });
  });

  it('tells the owner of a sh hook to leave its lines alone, and to check that conductor ran', () => {
    const { repo } = wireHook('a sh hook', '#!/bin/sh\nexec own-check\n');
    const guidance = init(repo).conflicts[0].guidance;
    expect(guidance).toContain('leave your own lines as they are');
    expect(guidance).not.toContain('take off');
    expect(guidance).toContain('make a commit and check that its output shows a conductor line');
  });

  it('is quoted in the adopter runbook as init prints it', () => {
    const { repo } = wireHook('a sh hook', '#!/bin/sh\nown-check\n');
    const runbook = readFileSync(path.join(HOOK_FIXTURES, '..', '..', '..', 'docs', 'adopter-runbook.md'), 'utf8');
    expect(runbook).toContain(`    ${init(repo).conflicts[0].guidance}\n`);
  });

  it('joins the umbrella to an existing entry so that either failure stops the commit', () => {
    const repo = gitRepo();
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ 'simple-git-hooks': { 'pre-commit': 'npx lint-staged' } })
    );
    const guidance = init(repo).conflicts[0].guidance;

    const example = /for example "(npx lint-staged[^"]+)"/.exec(guidance)?.[1] as string;
    expect(guidance).toContain('Do not join them with a semicolon or a line break');
    expect(guidance).not.toContain('as its own command');
    const merged = example.replace('npx lint-staged', 'own-check');
    expect(shStatus(merged, 0, 0)).toBe(0);
    expect(shStatus(merged, 0, 1)).toBe(1);
    expect(shStatus(merged, 2, 0)).toBe(2);
    // What the guidance says to take out first: the umbrella does not run.
    expect(guidance).toContain('If it ends in a comment, take the comment out first');
    expect(shStatus(example.replace('npx lint-staged', 'own-check # quick'), 2, 0)).toBe(0);
    // And what it says to put in parentheses: joined with && alone, either the
    // umbrella does not run or a failing check no longer stops the commit.
    const inParentheses =
      /If the entry uses exec, exit or set -e, put it in parentheses and join it this way instead: "([^"]+)"/.exec(guidance)?.[1] as string;
    for (const entry of [
      'exec own-check',
      'own-check; exit $?',
      's=0; own-check || s=1; exit $s',
      'set -e; if true; then own-check; true; fi',
    ]) {
      const statuses = (line: string): (number | null)[] => {
        const joined = line.replace('npx lint-staged', () => entry);
        return [shStatus(joined, 0, 0), shStatus(joined, 0, 1), shStatus(joined, 2, 0)];
      };
      expect([entry, statuses(inParentheses)]).toEqual([entry, [0, 1, 2]]);
      expect([entry, statuses(example)]).not.toEqual([entry, [0, 1, 2]]);
    }
  });

  it('does not overwrite a foreign hook even with --adopt', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nmake lint\n');

    const result = init(repo, { adopt: true });

    expect(result.ok).toBe(false);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toMatch(
      /make lint/
    );
  });

  it.each([
    ['dep-guard', `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`],
    ['intent-guard', `#!/usr/bin/env bash\n# ${INTENT_GUARD_HOOK_MARKER}\nintent-guard-check\n`],
    ['vault-guard', '#!/bin/sh\n# vault-guard pre-commit\nvault-guard scan --staged\n'],
  ])('stops on a %s hook rather than stacking a second invocation', (product, content) => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), content);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('gate-hook');
    expect(result.conflicts[0].guidance).toMatch(new RegExp(product));
    // The gate's own hook is still there, untouched.
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(content);
  });

  it('replaces a gate own hook only when told to adopt it', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), original);

    const result = init(repo, { adopt: true });

    expect(result.ok).toBe(true);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain(
      MANAGED_HOOK_MARKER
    );
    expect(result.adoptedFrom?.product).toBe('dep-guard');
  });

  it('puts an adopted hook back on revert, because that is undoing what init did', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), original);
    init(repo, { adopt: true });

    revertInit({ cwd: repo, pathValue: '' });

    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(original);
  });

  // A hook made under umask 0002 is 0775; restoring it as 0755 lost group write.
  function adoptGroupWritable(): { repo: string; hook: string } {
    const repo = gitRepo();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`);
    chmodSync(hook, 0o775);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    return { repo, hook };
  }

  it('restores an adopted hook with the mode it had, group write included', () => {
    const { repo, hook } = adoptGroupWritable();

    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);

    expect(statSync(hook).mode & 0o777).toBe(0o775);
  });

  it('restores an adopted hook as 0755 from a manifest that records no mode', () => {
    const { repo, hook } = adoptGroupWritable();
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.adopted.mode;
    writeFileSync(manifestPath, JSON.stringify(manifest));

    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);

    expect(statSync(hook).mode & 0o777).toBe(0o755);
  });

  it('treats a whitespace-only hook as absent, not as foreign', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '\n  \n');

    expect(init(repo).ok).toBe(true);
  });
});

describe('core.hooksPath', () => {
  it('resolves a relative hooksPath against the worktree root, proven by a real commit', () => {
    const repo = gitRepo();
    // A plain relative hooksPath, deliberately NOT .husky/_: that one is
    // husky's generated directory and has a redirect of its own, covered
    // below. This case is only about which root a relative path resolves
    // against.
    execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });

    init(repo);

    // The hook must be where git actually looks. Planting the assertion on
    // a path string would let this test agree with the same mistake the
    // code could make, so the check is whether a commit is refused.
    expect(existsSync(path.join(repo, 'githooks', 'pre-commit'))).toBe(true);

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'should be refused'], {
      cwd: repo,
      encoding: 'utf8',
      // No conductor on PATH, so the fail-closed branch is what refuses it.
      // git IS on it, so the refusal is about conductor and not about the
      // hook's own inability to look.
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toMatch(/conductor: command not found/);
  });

  it('leaves an absolute hooksPath that points outside the repository alone', () => {
    const repo = gitRepo();
    const shared = tempDir();
    execFileSync('git', ['config', 'core.hooksPath', shared], { cwd: repo });

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('hooks-path-outside-repository');
    expect(existsSync(path.join(shared, 'pre-commit'))).toBe(false);
    // It exists, so nothing says it does not.
    expect(result.conflicts[0].guidance).not.toMatch(/does not exist/);
  });

  // Issue 215, item 3: a hooks path at a directory that is not there means
  // git runs no pre-commit hook at all, conductor's or anybody's, and nothing
  // on screen says so.
  it('says an outside hooks directory does not exist, so git runs no pre-commit hook here at all', () => {
    const repo = gitRepo();
    const gone = path.join(tempDir(), 'deleted-hooks');
    execFileSync('git', ['config', 'core.hooksPath', gone], { cwd: repo });

    const result = init(repo);

    expect(result.conflicts[0].reason).toBe('hooks-path-outside-repository');
    expect(result.conflicts[0].guidance).toMatch(/does not exist/);
    expect(result.conflicts[0].guidance).toMatch(/runs no pre-commit hook in this repository at all/);
    expect(existsSync(gone)).toBe(false);
  });

  it('says a configured hooks directory inside the repository did not exist until init created it', () => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });

    const dry = init(repo, { dryRun: true });
    const dryDetail = dry.actions.find((action) => action.path.endsWith('pre-commit'))?.detail ?? '';
    expect(dryDetail).toMatch(/core\.hooksPath points at githooks, which does not exist/);

    const result = init(repo);
    const detail = result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail ?? '';
    expect(detail).toMatch(/does not exist/);
    expect(renderInitHuman(result)).toMatch(/does not exist/);
    expect(existsSync(path.join(repo, 'githooks', 'pre-commit'))).toBe(true);
  });

  // Security review of issue 215: a name that merely starts with two dots is
  // inside the repository, not outside it.
  it('treats a core.hooksPath of ..hooks as inside the repository and writes there', () => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', '..hooks'], { cwd: repo });

    const result = init(repo);

    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, '..hooks', 'pre-commit'))).toBe(true);
  });

  it('says nothing about a missing directory when the configured one exists', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'githooks'));
    execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });

    const result = init(repo);

    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toBe('create');
  });
});

/**
 * Issue 237: the hooks directory comes from git, never from this code's own
 * reading of core.hooksPath. Each case here is settled by a real commit: a
 * hook that writes a marker is put at the path init chose, and the marker
 * says whether git runs it.
 */
describe('the hooks directory is the one git uses (issue 237)', () => {
  const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');

  /** Sets core.hooksPath in the repository's own config file; git config quotes the value. */
  function setHooksPath(repo: string, value: string): void {
    execFileSync('git', ['config', 'core.hooksPath', value], { cwd: repo });
  }

  /** The built CLI, with HOME (and anything else) set for the child alone. */
  function cli(cwd: string, args: string[], env: Record<string, string> = {}, pathValue = process.env.PATH ?? '') {
    const run = spawnSync(process.execPath, [CLI, 'init', ...args, '--json'], {
      cwd,
      encoding: 'utf8',
      env: { ...childEnv([commitGatesDir(), pathValue].join(path.delimiter)), ...env },
    });
    return { status: run.status, stderr: run.stderr, result: run.stdout === '' ? null : JSON.parse(run.stdout) };
  }

  /** Whether a commit from `cwd` runs the hook file at `hookPath`. */
  function gitRunsHookAt(hookPath: string, cwd: string, env: Record<string, string> = {}): boolean {
    const marker = path.join(tempDir(), 'ran');
    writeFileSync(hookPath, `#!/bin/sh\necho ran > '${marker}'\n`);
    chmodSync(hookPath, 0o755);
    execFileSync('git', ['commit', '--quiet', '--allow-empty', '-m', 'probe'], { cwd, env: { ...childEnv(process.env.PATH ?? ''), ...env } });
    return existsSync(marker);
  }

  /** The root, a home directory inside it, a subdirectory, and a link to a directory two levels down. */
  function layout(repo: string): string {
    const root = realpathSync(repo);
    mkdirSync(path.join(root, 'sub'));
    mkdirSync(path.join(root, 'home'));
    mkdirSync(path.join(root, 'deep', 'er'), { recursive: true });
    symlinkSync(path.join('deep', 'er'), path.join(root, 'lnk'));
    return root;
  }

  // [form, core.hooksPath (null: unset; ROOT is the repository), directory git uses, run from]
  const FORMS: [string, string | null, string, string][] = [
    ['unset', null, '.git/hooks', '.'],
    ['unset, from a subdirectory', null, '.git/hooks', 'sub'],
    ['hooks', 'hooks', 'hooks', '.'],
    ['./hooks', './hooks', 'hooks', '.'],
    ['sub/../hooks', 'sub/../hooks', 'hooks', '.'],
    ['a path that climbs out of a symbolic link', 'lnk/../hooks', 'deep/hooks', '.'],
    ['hooks, from a subdirectory', 'hooks', 'hooks', 'sub'],
    ['sub/../hooks, from that subdirectory', 'sub/../hooks', 'hooks', 'sub'],
    ['an absolute path', 'ROOT/abs', 'abs', '.'],
    ['an absolute path, from a subdirectory', 'ROOT/abs', 'abs', 'sub'],
    ['~/dir', '~/dir', 'home/dir', '.'],
    ['~/dir, from a subdirectory', '~/dir', 'home/dir', 'sub'],
    ['~ alone', '~', 'home', '.'],
    ['./~/dir, which git does not expand', './~/dir', '~/dir', '.'],
    ['a trailing space', 'hooks ', 'hooks ', '.'],
    ['a trailing space, from a subdirectory', 'hooks ', 'hooks ', 'sub'],
    ['a leading space', ' hooks', ' hooks', '.'],
    ['a single space', ' ', ' ', '.'],
    ['a trailing newline', 'hooks\n', 'hooks\n', '.'],
  ];

  it.each(FORMS)('init --hook writes where git runs the hook, with core.hooksPath %s', (_form, value, expected, from) => {
    const root = layout(gitRepo());
    const home = { HOME: path.join(root, 'home') };
    if (value !== null) {
      setHooksPath(root, value.replace('ROOT', root));
    }

    const { status, result } = cli(path.join(root, from), ['--hook'], home);

    expect(status).toBe(0);
    expect(result.conflicts).toEqual([]);
    expect(realpathSync(result.hookPath)).toBe(path.join(root, expected, 'pre-commit'));
    expect(readFileSync(result.hookPath, 'utf8')).toContain(MANAGED_HOOK_MARKER);
    expect(gitRunsHookAt(result.hookPath, root, home)).toBe(true);
  });

  it('init --hook with core.hooksPath ~/dir makes nothing named ~ in the repository, and --revert removes the hook it wrote', () => {
    const root = layout(gitRepo());
    const home = { HOME: path.join(root, 'home') };
    setHooksPath(root, '~/dir');

    expect(cli(root, ['--hook'], home).status).toBe(0);

    expect(existsSync(path.join(root, '~'))).toBe(false);
    const hook = path.join(root, 'home', 'dir', 'pre-commit');
    expect(existsSync(hook)).toBe(true);
    expect(cli(root, ['--revert'], home).status).toBe(0);
    expect(existsSync(hook)).toBe(false);
  });

  it('refuses core.hooksPath ~/dir when the home directory is outside the repository, and writes no hook', () => {
    const root = layout(gitRepo());
    const home = realpathSync(tempDir());
    setHooksPath(root, '~/dir');

    const { result } = cli(root, ['--hook'], { HOME: home });

    expect(result.conflicts.map((c: { reason: string; path: string }) => [c.reason, c.path])).toEqual([
      ['hooks-path-outside-repository', path.join(home, 'dir')],
    ]);
    expect(existsSync(path.join(root, '~'))).toBe(false);
    expect(existsSync(path.join(home, 'dir'))).toBe(false);
  });

  // git looks for /pre-commit then, so a hook in .git/hooks never runs.
  it('does not read an empty core.hooksPath as unset: git runs nothing from .git/hooks then', () => {
    const root = layout(gitRepo());
    setHooksPath(root, '');
    mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    expect(gitRunsHookAt(path.join(root, '.git', 'hooks', 'pre-commit'), root)).toBe(false);
    rmSync(path.join(root, '.git', 'hooks', 'pre-commit'));

    const result = init(root);

    expect(result.conflicts.map((c) => c.reason)).toEqual(['hooks-path-outside-repository']);
    expect(existsSync(path.join(root, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it.each([
    ['relative', 'hooks', null, 'hooks', '.'],
    ['relative, from a subdirectory', 'hooks', null, 'hooks', 'sub'],
    ['absolute', 'ROOT/abs', null, 'abs', '.'],
    ['set in its own config.worktree over the shared one', 'hooks', 'wthooks ', 'wthooks ', '.'],
  ])('init --hook in a linked worktree writes where git runs the hook, with core.hooksPath %s', (_form, value, own, expected, from) => {
    const main = gitRepo();
    const linked = path.join(tempDir(), 'linked');
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'linked', linked], { cwd: main });
    const root = layout(linked);
    setHooksPath(main, value.replace('ROOT', root));
    if (own !== null) {
      execFileSync('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: main });
      execFileSync('git', ['config', '--worktree', 'core.hooksPath', own], { cwd: root });
    }

    const result = init(path.join(root, from));

    expect(result.conflicts).toEqual([]);
    expect(result.hookPath).toBe(path.join(root, expected, 'pre-commit'));
    expect(gitRunsHookAt(result.hookPath, root)).toBe(true);
  });

  it('resolves a relative core.hooksPath against the work tree when run from outside it through GIT_DIR and GIT_WORK_TREE', () => {
    const root = layout(gitRepo());
    const env = { GIT_DIR: path.join(root, '.git'), GIT_WORK_TREE: root };
    const elsewhere = tempDir();
    setHooksPath(root, 'hooks');

    const { result } = cli(elsewhere, ['--hook'], env);

    expect(result.conflicts).toEqual([]);
    expect(result.hookPath).toBe(path.join(root, 'hooks', 'pre-commit'));
    expect(gitRunsHookAt(result.hookPath, elsewhere, env)).toBe(true);
  });

  it('keeps a trailing space in the name of the repository itself', () => {
    const parent = realpathSync(tempDir());
    const root = path.join(parent, 'repo ');
    execFileSync('git', ['init', '--quiet', '-b', 'main', root]);
    setHooksPath(root, 'hooks');

    const result = init(root);

    expect(result.conflicts).toEqual([]);
    expect(result.hookPath).toBe(path.join(root, 'hooks', 'pre-commit'));
    expect(existsSync(path.join(parent, 'repo'))).toBe(false);
  });

  it('writes nothing when git does not say where its hooks directory is', () => {
    const root = layout(gitRepo());
    const bin = tempDir();
    shim(bin, 'git', `#!/bin/sh\ncase "$*" in *--git-path*) exit 1 ;; esac\nexec ${GIT} "$@"\n`);

    const { status, stderr } = cli(root, ['--hook'], {}, pathLedBy(bin));

    expect(status).toBe(2);
    expect(stderr).toMatch(/git did not say where its hooks directory is/);
    expect(existsSync(path.join(root, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(root, POLICY_FILE_NAME))).toBe(false);
  });

  // The recorded failure of issue 237: an untracked forged manifest got a
  // file in git's real hooks directory removed by its digest, because the
  // directory guarded was a different one.
  it.each([
    ['a hook git runs, with core.hooksPath ~/dir', '~/dir', 'home/dir', 'pre-commit', 'manifest-entry-at-hook-path'],
    ['another file there, with core.hooksPath ~/dir', '~/dir', 'home/dir', 'commit-msg', 'manifest-path-in-git-directory'],
    ['a hook git runs, with a trailing space', 'hooks ', 'hooks ', 'pre-commit', 'manifest-entry-at-hook-path'],
    ['another file there, with a trailing space', 'hooks ', 'hooks ', 'commit-msg', 'manifest-path-in-git-directory'],
    ['another file there, through a symbolic link', 'lnk/../hooks', 'deep/hooks', 'commit-msg', 'manifest-path-in-git-directory'],
  ])("--revert refuses a forged manifest naming %s, and the file in git's real hooks directory survives", (_label, value, dir, name, reason) => {
    const root = layout(gitRepo());
    const home = { HOME: path.join(root, 'home') };
    setHooksPath(root, value);
    const file = path.join(root, dir, name);
    const content = '#!/bin/sh\nexit 0\n';
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    chmodSync(file, 0o755);
    mkdirSync(path.join(root, '.guardrails'));
    writeFileSync(
      path.join(root, MANIFEST_RELATIVE_PATH),
      JSON.stringify({
        version: 1,
        files: [{ path: `${dir}/${name}`, sha256: createHash('sha256').update(content).digest('hex'), kind: 'policy' }],
        adopted: null,
      })
    );

    const { status, result } = cli(root, ['--revert', '--force'], home);

    expect(existsSync(file)).toBe(true);
    expect(status).toBe(2);
    expect(result.conflicts.map((c: { reason: string }) => c.reason)).toEqual([reason]);
    expect(result.actions).toEqual([]);
  });

  // A hooks directory that holds the whole repository is not one revert can
  // guard: every entry, the policy file included, sits inside it.
  it.each([
    ['empty, which makes it the file system root', ''],
    ['~ with HOME above the repository', '~'],
  ])('init then init --revert removes what init wrote, with core.hooksPath %s', (_form, value) => {
    const home = realpathSync(tempDir());
    const root = path.join(home, 'repo');
    renameSync(gitRepo(), root);
    setHooksPath(root, value);

    cli(root, [], { HOME: home });
    expect(existsSync(path.join(root, POLICY_FILE_NAME))).toBe(true);
    const { status, result } = cli(root, ['--revert'], { HOME: home });

    expect(result.conflicts).toEqual([]);
    expect(status).toBe(0);
    expect(existsSync(path.join(root, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(root, MANIFEST_RELATIVE_PATH))).toBe(false);
  });

  // The main checkout's hook is matched by real path.
  it.each([['.husky/pre-commit'], ['store/hooks/pre-commit']])(
    "--revert from a linked worktree never counts the main checkout's live hook as its own when the manifest names %s",
    (entry) => {
      const parent = realpathSync(tempDir());
      const main = path.join(parent, 'main');
      const linked = path.join(parent, 'linked');
      renameSync(gitRepo(), main);
      execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'linked', linked], { cwd: main });
      const store = path.join(linked, 'store');
      renameSync(path.join(main, '.git'), store);
      writeFileSync(path.join(main, '.git'), `gitdir: ${store}\n`);
      writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(store, 'worktrees', 'linked')}\n`);
      writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ devDependencies: { husky: '^9.0.0' } }));
      symlinkSync(path.join('store', 'hooks'), path.join(linked, '.husky'));
      execFileSync('git', ['add', 'package.json', '.husky'], { cwd: linked });
      execFileSync('git', ['commit', '--quiet', '-m', 'declare husky'], { cwd: linked });
      const hookPath = path.join(store, 'hooks', 'pre-commit');
      mkdirSync(path.dirname(hookPath), { recursive: true });
      const hook = renderHook(null);
      writeFileSync(hookPath, hook);
      chmodSync(hookPath, 0o755);
      mkdirSync(path.join(linked, '.guardrails'));
      writeFileSync(
        path.join(linked, MANIFEST_RELATIVE_PATH),
        JSON.stringify({
          version: 1,
          files: [{ path: entry, sha256: createHash('sha256').update(hook).digest('hex'), kind: 'hook' }],
          adopted: null,
        })
      );

      const result = revertInit({ cwd: linked, pathValue: '', force: true });

      expect(result.actions).toEqual([]);
      expect(result.ok).toBe(false);
      expect(readFileSync(hookPath, 'utf8')).toBe(hook);
    }
  );

  // A non-hook entry is refused at every hook location, the main checkout's
  // hook included, however the entry reaches it.
  it.each([
    ['.husky/pre-commit', 'manifest-entry-at-hook-path'],
    ['../main/.git/hooks/pre-commit', 'manifest-path-outside-repository'],
  ])(
    "--revert from a linked worktree refuses a policy entry %s at the main checkout's hook",
    (entry, reason) => {
      const parent = realpathSync(tempDir());
      const main = path.join(parent, 'main');
      const linked = path.join(parent, 'linked');
      renameSync(gitRepo(), main);
      execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'linked', linked], { cwd: main });
      writeFileSync(path.join(linked, 'package.json'), JSON.stringify({ devDependencies: { husky: '^9.0.0' } }));
      const husky = path.join(linked, '.husky', 'pre-commit');
      mkdirSync(path.dirname(husky));
      const live = '#!/bin/sh\necho live\n';
      writeFileSync(husky, live);
      chmodSync(husky, 0o755);
      execFileSync('git', ['add', 'package.json', '.husky'], { cwd: linked });
      execFileSync('git', ['commit', '--quiet', '-m', 'declare husky'], { cwd: linked });
      const mainHook = path.join(main, '.git', 'hooks', 'pre-commit');
      mkdirSync(path.dirname(mainHook), { recursive: true });
      symlinkSync(husky, mainHook);
      mkdirSync(path.join(linked, '.guardrails'));
      writeFileSync(
        path.join(linked, MANIFEST_RELATIVE_PATH),
        JSON.stringify({
          version: 1,
          files: [{ path: entry, sha256: createHash('sha256').update(live).digest('hex'), kind: 'policy' }],
          adopted: null,
        })
      );

      const result = revertInit({ cwd: linked, pathValue: '', force: true });

      expect(result.actions).toEqual([]);
      expect(result.ok).toBe(false);
      expect(result.conflicts.map((conflict) => conflict.reason)).toEqual([reason]);
      expect(readFileSync(husky, 'utf8')).toBe(live);
      expect(lstatSync(mainHook).isSymbolicLink()).toBe(true);
    }
  );

  // git runs the common directory's hooks for a linked worktree, but init
  // never writes there from one, so revert there must not remove it either.
  it("--revert from a linked worktree with no core.hooksPath never counts the main checkout's live hook as its own", () => {
    const parent = realpathSync(tempDir());
    const main = path.join(parent, 'main');
    const linked = path.join(parent, 'linked');
    renameSync(gitRepo(), main);
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'linked', linked], { cwd: main });
    // The one layout where that hook is inside the linked worktree's root.
    const store = path.join(linked, 'store');
    renameSync(path.join(main, '.git'), store);
    writeFileSync(path.join(main, '.git'), `gitdir: ${store}\n`);
    writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(store, 'worktrees', 'linked')}\n`);
    const hookPath = path.join(store, 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    const hook = renderHook(null);
    writeFileSync(hookPath, hook);
    mkdirSync(path.join(linked, '.guardrails'));
    writeFileSync(
      path.join(linked, MANIFEST_RELATIVE_PATH),
      JSON.stringify({
        version: 1,
        files: [{ path: 'store/hooks/pre-commit', sha256: createHash('sha256').update(hook).digest('hex'), kind: 'hook' }],
        adopted: null,
      })
    );

    const result = revertInit({ cwd: linked, pathValue: '', force: true });

    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(result.actions).toEqual([]);
    expect(readFileSync(hookPath, 'utf8')).toBe(hook);
  });
});

// Issue 206: a refused hook used to take the policy file down with it, so a
// machine with a global core.hooksPath was two commands from done, and the
// first of them printed "nothing was written".
describe('a refused hook refuses only the hook (issue 206)', () => {
  function repoWithOutsideHooksPath(): { repo: string; shared: string } {
    const repo = gitRepo();
    const shared = tempDir();
    execFileSync('git', ['config', 'core.hooksPath', shared], { cwd: repo });
    return { repo, shared };
  }

  it('writes the policy file and the manifest when core.hooksPath points outside the repository, and still refuses', () => {
    const { repo, shared } = repoWithOutsideHooksPath();

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.hookRefused).toBe(true);
    expect(result.conflicts.map((conflict) => conflict.reason)).toEqual(['hooks-path-outside-repository']);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
    expect(existsSync(path.join(shared, 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('says what it wrote and what it refused, and never that nothing was written', () => {
    const { repo, shared } = repoWithOutsideHooksPath();

    const rendered = renderInitHuman(init(repo));

    expect(rendered.split('\n')[0]).toBe(
      'conductor init: wrote everything except the pre-commit hook, which was refused.'
    );
    expect(rendered).toMatch(/^ {2}wrote \.guardrails\.yaml \(create\)$/m);
    expect(rendered).toMatch(/^ {2}wrote \.guardrails\/manifest\.json /m);
    expect(rendered).toContain(`  refused ${shared} (hooks-path-outside-repository)`);
    expect(rendered).toMatch(/git config core\.hooksPath \.git\/hooks/);
    expect(rendered).not.toMatch(/nothing was written/i);
    // The line a successful --hook run ends on describes a hook this run did
    // not write.
    expect(rendered).not.toMatch(/uses \.guardrails\.yaml from your working tree right away/);
    expect(rendered.trimEnd().split('\n').pop()).toMatch(/^No pre-commit hook was written/);
  });

  it('is one command from done: the re-run after the fix writes the hook and leaves the policy file alone', () => {
    const { repo } = repoWithOutsideHooksPath();
    init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    execFileSync('git', ['config', 'core.hooksPath', '.git/hooks'], { cwd: repo });

    const second = init(repo);

    expect(second.ok).toBe(true);
    expect(second.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8')).toBe(policy);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);
    // Both are in the manifest, so --revert removes both.
    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('reports the same split under --dry-run and writes nothing', () => {
    const { repo } = repoWithOutsideHooksPath();

    const result = init(repo, { dryRun: true });
    const rendered = renderInitHuman(result);

    expect(result.ok).toBe(false);
    expect(rendered.split('\n')[0]).toBe(
      'conductor init (dry run): would write everything except the pre-commit hook, which would be refused.'
    );
    expect(rendered).toMatch(/^ {2}would write \.guardrails\.yaml \(create\)$/m);
    expect(rendered).toMatch(/^ {2}would refuse .* \(hooks-path-outside-repository\)$/m);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });

  it('says there was nothing else to write when the policy file is already there', () => {
    const { repo } = repoWithOutsideHooksPath();
    init(repo);

    const again = init(repo);
    const rendered = renderInitHuman(again);

    expect(again.ok).toBe(false);
    expect(rendered.split('\n')[0]).toBe(
      'conductor init: the pre-commit hook was refused; nothing else needed writing.'
    );
    expect(rendered).toMatch(/^ {2}skip \.guardrails\.yaml \(already present, left exactly as it is\)$/m);
  });

  it('leaves a foreign hook byte for byte and writes the policy file beside it', () => {
    const repo = gitRepo();
    const foreign = '#!/bin/sh\nmake lint\n';
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), foreign);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('foreign-hook');
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(foreign);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(renderInitHuman(result)).toMatch(/^ {2}refused .*\.git\/hooks\/pre-commit \(foreign-hook\)$/m);
  });

  it('still writes nothing when the refusal is not about the hook', () => {
    const outside = tempDir();

    const result = init(outside);

    expect(result.ok).toBe(false);
    expect(result.hookRefused).toBeUndefined();
    expect(renderInitHuman(result).split('\n')[0]).toBe('conductor init: nothing was written.');
    expect(existsSync(path.join(outside, POLICY_FILE_NAME))).toBe(false);
  });
});

// The DOGFOOD 1 findings, reproduced. husky 9 sets core.hooksPath to
// .husky/_, a generated and gitignored directory it rewrites on every
// install. The file git executes there is a two-line dispatcher that execs
// the TRACKED hook one directory up. Reading the dispatcher reported a real
// vault-guard hook as foreign; writing the dispatcher put the umbrella hook
// somewhere the next install deletes.
//
// Recognition is the SHAPE alone: the hooks directory is named _ and its
// parent is named .husky. Only husky creates that path. Neither the executed
// file's CONTENT nor the presence of husky's own shim is allowed to join the
// rule. Content fires against husky 8's tracked hook, which sources the same
// shim and IS the hook, and the husky 8 suite below is the case that says so.
// The shim is worth reporting but never testing: husky gitignores .husky/_,
// so a git clean deletes the shim while core.hooksPath still points there,
// and requiring it would send init back to writing the one file husky's next
// install wipes.
describe('a husky 9 repository', () => {
  it('detects the tracked hook, not the generated dispatcher, when deciding what is there', () => {
    const repo = huskyRepoWithGateHook();

    const result = init(repo);

    // Before the fix this read .husky/_/pre-commit, saw husky's dispatcher,
    // and called the repository's real vault-guard hook a foreign hook.
    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('gate-hook');
    expect(result.conflicts[0].guidance).toMatch(/vault-guard/);
    expect(result.conflicts[0].path).toBe('.husky/pre-commit');
  });

  it('adopts the tracked hook and leaves the generated dispatcher untouched', () => {
    const repo = huskyRepoWithGateHook();

    const result = init(repo, { adopt: true });

    expect(result.ok).toBe(true);
    expect(result.adoptedFrom?.product).toBe('vault-guard');
    expect(readFileSync(path.join(repo, '.husky', 'pre-commit'), 'utf8')).toContain(
      MANAGED_HOOK_MARKER
    );
    // husky owns everything under _. Writing there is writing into a
    // directory the next install regenerates.
    expect(readFileSync(path.join(repo, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
      HUSKY_DISPATCHER
    );
    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { adopted: { content: string; path: string } | null };
    expect(manifest.adopted?.content).toBe(TRACKED_VAULT_GUARD_HOOK);
    // endsWith, not equality: the manifest holds git's own worktree root,
    // which is the realpath, and the OS temp directory is behind a symlink.
    expect(manifest.adopted?.path.endsWith(path.join('.husky', 'pre-commit'))).toBe(true);
    expect(manifest.adopted?.path).not.toMatch(/\.husky[/\\]_[/\\]/);
  });

  it('restores the adopted tracked hook byte for byte on revert', () => {
    const repo = huskyRepoWithGateHook();
    init(repo, { adopt: true });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(readFileSync(path.join(repo, '.husky', 'pre-commit'), 'utf8')).toBe(
      TRACKED_VAULT_GUARD_HOOK
    );
    expect(readFileSync(path.join(repo, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
      HUSKY_DISPATCHER
    );
  });

  it('writes the tracked hook, and git runs it through husky dispatcher', () => {
    const repo = huskyRepo();

    init(repo);

    expect(existsSync(path.join(repo, '.husky', 'pre-commit'))).toBe(true);
    expect(readFileSync(path.join(repo, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
      HUSKY_DISPATCHER
    );

    // The assertion that cannot be wrong in the same direction as the code:
    // a real commit, refused by the umbrella hook reached through husky's
    // own two-step dispatch.
    const bin = shimDirWithGit();
    // Announces itself, so the assertion is that OUR hook reached the
    // umbrella rather than that husky failed for some other reason.
    shim(bin, 'conductor', '#!/bin/sh\necho "the umbrella ran: $*" >&2\nexit 1\n');
    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'should be refused'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(bin)),
    });

    expect(commit.status).not.toBe(0);
    expect(`${commit.stdout}${commit.stderr}`).toMatch(/the umbrella ran: run --staged/);
  });

  // The second half of the same finding. Writing into .husky/_ produced a
  // hook that worked exactly until the next install, and then stopped
  // without a word: the gate reported itself installed and never ran. The
  // regeneration is simulated rather than driven through a real husky, so
  // this suite never needs husky installed to hold the property.
  it('survives the reinstall that rewrites husky generated directory', () => {
    const repo = huskyRepo();
    init(repo);

    // Byte for byte what husky's prepare step writes, on install and on
    // every re-install. Anything the umbrella left under _ is gone now.
    writeHuskyGenerated(repo);

    const bin = shimDirWithGit();
    shim(bin, 'conductor', '#!/bin/sh\necho "the umbrella ran: $*" >&2\nexit 1\n');
    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'still gated after an install'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(bin)),
    });

    expect(commit.status).not.toBe(0);
    expect(`${commit.stdout}${commit.stderr}`).toMatch(/the umbrella ran: run --staged/);
  });

  it('redirects on the path alone, with no shim in the generated directory', () => {
    // The shim says husky is installed RIGHT NOW. It is not what makes the
    // directory husky's: only husky creates .husky/_, so a repository that
    // has one is husky's whether or not an install has run recently.
    const repo = gitRepo();
    const generated = path.join(repo, '.husky', '_');
    mkdirSync(generated, { recursive: true });
    writeFileSync(path.join(generated, 'pre-commit'), HUSKY_DISPATCHER);
    chmodSync(path.join(generated, 'pre-commit'), 0o755);
    execFileSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: repo });

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.hookManager).toBe('husky');
    expect(existsSync(path.join(repo, '.husky', 'pre-commit'))).toBe(true);
    expect(readFileSync(path.join(generated, 'pre-commit'), 'utf8')).toBe(HUSKY_DISPATCHER);
  });

  // The case a shim requirement excluded, and the original trap in its
  // purest form: "git clean -xdf" removes .husky/_ because husky gitignores
  // it, while core.hooksPath=.husky/_ lives in .git/config and survives. So
  // there is no shim, no dispatcher, and nothing in that directory to
  // detect at all, and the next install puts every bit of it back.
  it('redirects when the generated directory has been wiped by a clean', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.husky'), { recursive: true });
    execFileSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: repo });

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.hookManager).toBe('husky');
    expect(existsSync(path.join(repo, '.husky', 'pre-commit'))).toBe(true);
    // Nothing is created in husky's own directory, least of all a hook.
    expect(existsSync(path.join(repo, '.husky', '_'))).toBe(false);
  });

  it('survives the install that repopulates a wiped generated directory', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.husky'), { recursive: true });
    execFileSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: repo });
    init(repo);

    // The install that follows the clean. Under a shim requirement the
    // umbrella hook would be sitting in .husky/_/pre-commit by now, and
    // this line would delete it.
    writeHuskyGenerated(repo);

    const bin = shimDirWithGit();
    shim(bin, 'conductor', '#!/bin/sh\necho "the umbrella ran: $*" >&2\nexit 1\n');
    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'gated after a clean and a reinstall'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(bin)),
    });

    expect(commit.status).not.toBe(0);
    expect(`${commit.stdout}${commit.stderr}`).toMatch(/the umbrella ran: run --staged/);
  });

  it('does not redirect out of a generated directory that is not husky own', () => {
    // basename _ is not enough either: the parent has to be .husky. Any
    // other hooks directory ending in _ is somebody else's arrangement, and
    // writing to its parent is writing somewhere nobody asked for.
    const repo = gitRepo();
    const generated = path.join(repo, 'hooks', '_');
    mkdirSync(generated, { recursive: true });
    writeFileSync(path.join(generated, 'h'), HUSKY_SHIM);
    chmodSync(path.join(generated, 'h'), 0o755);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks/_'], { cwd: repo });

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.hookManager).toBe('native');
    expect(existsSync(path.join(repo, 'hooks', '_', 'pre-commit'))).toBe(true);
    expect(existsSync(path.join(repo, 'hooks', 'pre-commit'))).toBe(false);
  });
});

// husky 8 is the layout the redirect must NOT fire on, and the one that
// proved content alone is not a safe signal. core.hooksPath is .husky, so
// the file git executes is ALREADY the tracked hook; the `. _/husky.sh`
// line inside it is a preamble, not a dispatcher. Reading it as one made
// init write <repository root>/pre-commit, report success, miss the
// vault-guard hook sitting right there, and let a commit through
// completely ungated.
describe('a husky 8 repository', () => {
  it('takes the native path, so the tracked hook is where init looks', () => {
    const repo = husky8Repo();

    const result = init(repo);

    expect(result.hookManager).toBe('native');
    expect(result.conflicts[0].reason).toBe('gate-hook');
    expect(result.conflicts[0].path).toBe('.husky/pre-commit');
    expect(result.conflicts[0].guidance).toMatch(/vault-guard/);
    // The repository root is not a hooks directory and never gets a hook.
    expect(existsSync(path.join(repo, 'pre-commit'))).toBe(false);
  });

  it('adopts the tracked hook and restores it on revert', () => {
    const repo = husky8Repo();

    const result = init(repo, { adopt: true });

    expect(result.ok).toBe(true);
    expect(result.adoptedFrom?.product).toBe('vault-guard');
    expect(readFileSync(path.join(repo, '.husky', 'pre-commit'), 'utf8')).toContain(
      MANAGED_HOOK_MARKER
    );
    expect(existsSync(path.join(repo, 'pre-commit'))).toBe(false);

    revertInit({ cwd: repo, pathValue: '' });

    expect(readFileSync(path.join(repo, '.husky', 'pre-commit'), 'utf8')).toBe(
      HUSKY_8_TRACKED_HOOK
    );
  });

  it('installs a hook git actually runs, proven by a real commit', () => {
    const repo = husky8Repo();
    rmSync(path.join(repo, '.husky', 'pre-commit'));

    init(repo);

    const bin = shimDirWithGit();
    shim(bin, 'conductor', '#!/bin/sh\necho "the umbrella ran: $*" >&2\nexit 1\n');
    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'should be refused'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(bin)),
    });

    expect(commit.status).not.toBe(0);
    expect(`${commit.stdout}${commit.stderr}`).toMatch(/the umbrella ran: run --staged/);
  });
});

describe('a dispatcher-shaped hook in the ordinary hooks directory', () => {
  it('is a foreign hook, not a reason to write somewhere else', () => {
    // No core.hooksPath at all, so hooks live in .git/hooks. A file there
    // that happens to source a sibling named h is somebody's own script:
    // the parent of .git/hooks is .git, and nothing may be written there.
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), HUSKY_DISPATCHER);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.hookManager).toBe('native');
    expect(result.conflicts[0].reason).toBe('foreign-hook');
    // Suffix, not equality: with no core.hooksPath set, the hooks directory
    // is resolved against cwd while the root comes from git, and on a
    // machine whose temp directory is behind a symlink those disagree, so
    // the reported path walks back out through the symlink. Pre-existing
    // and cosmetic, reported rather than changed here.
    expect(result.conflicts[0].path.endsWith('.git/hooks/pre-commit')).toBe(true);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(
      HUSKY_DISPATCHER
    );
    expect(existsSync(path.join(repo, '.git', 'pre-commit'))).toBe(false);
  });
});

describe('other hook managers that install a generated hook', () => {
  it.each([
    ['lefthook', LEFTHOOK_GENERATED, /lefthook-local\.yml/],
    ['the pre-commit framework', PRE_COMMIT_FRAMEWORK_GENERATED, /\.pre-commit-config\.yaml/],
  ])('refuses to write over %s own generated hook', (_name, content, guidance) => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), content);

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('generated-hook');
    expect(result.conflicts[0].guidance).toMatch(guidance);
    // Untouched: that file is regenerated by its manager, so anything
    // written into it is lost on the next install anyway.
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(content);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it.each([
    ['lefthook', LEFTHOOK_GENERATED],
    ['the pre-commit framework', PRE_COMMIT_FRAMEWORK_GENERATED],
  ])('does not replace %s generated hook even with --adopt', (_name, content) => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), content);

    const result = init(repo, { adopt: true });

    expect(result.ok).toBe(false);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(content);
  });
});

// The two cases above use hand-written approximations of what these tools
// generate, which proves only that the code agrees with whoever wrote the
// approximation. These use the file each tool actually produced on a real
// install, captured in a scratch repository. See tests/fixtures/hooks.
describe('generated hooks captured from a real install', () => {
  function capturedHook(name: string): string {
    return readFileSync(path.join(HOOK_FIXTURES, name), 'utf8');
  }

  it.each([
    ['lefthook 2.1.12', 'lefthook-2.1.12-pre-commit.sh', 'lefthook', /lefthook-local\.yml/],
    ['lefthook 1.7.18', 'lefthook-1.7.18-pre-commit.sh', 'lefthook', /lefthook-local\.yml/],
    [
      'pre-commit 4.6.2',
      'pre-commit-4.6.2-pre-commit.sh',
      'precommit',
      /\.pre-commit-config\.yaml/,
    ],
  ])('classifies the hook %s really wrote', (_name, fixture, manager, guidance) => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), capturedHook(fixture));

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.hookManager).toBe(manager);
    expect(result.conflicts[0].reason).toBe('generated-hook');
    expect(result.conflicts[0].guidance).toMatch(guidance);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('recognises lefthook without the version stamp, which no live version writes', () => {
    // The finding this whole describe block exists for. init.ts matched on
    // "lefthook_version:" OR "call_lefthook", and the first of those appears
    // in neither version's generated hook, nor anywhere in the 2.1.12
    // binary. Only the second is doing any work, so it has to keep working
    // on its own.
    for (const fixture of ['lefthook-2.1.12-pre-commit.sh', 'lefthook-1.7.18-pre-commit.sh']) {
      expect(capturedHook(fixture)).not.toMatch(/lefthook_version:/);
      expect(capturedHook(fixture)).toMatch(/call_lefthook/);
    }
  });

  it('finds the pre-commit framework marker line exactly as init.ts spells it', () => {
    expect(capturedHook('pre-commit-4.6.2-pre-commit.sh')).toContain(
      'File generated by pre-commit: https://pre-commit.com'
    );
  });
});

describe('the generated hook', () => {
  it('fails closed when the umbrella binary is missing, and blocks the commit', () => {
    const repo = gitRepo();
    init(repo);

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'no conductor installed'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toMatch(/NOT checked/);
    expect(commit.stderr).toMatch(/conductor: command not found/);
  });

  it('says git is missing rather than blaming conductor, when git is missing', () => {
    const repo = gitRepo();
    init(repo);
    // Present, and unreachable without git: the hook has to find the root
    // before it can look here.
    shim(path.join(repo, 'node_modules', '.bin'), 'conductor', '#!/bin/sh\nexit 0\n');

    // The hook is run directly rather than through a commit, and that is
    // the only way to reach this case: git prepends its own exec-path to a
    // hook's PATH and there is a git binary in it, so a hook git itself
    // invokes can always find git no matter what PATH says. A hook invoked
    // by hand, or by a runner that is not git, has no such guarantee.
    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(tempDir()),
    });

    // Without git the hook cannot find the repository root, so it cannot
    // look in node_modules/.bin, so the conductor sitting right there is
    // invisible. Reporting that as "conductor not found" names a symptom
    // and sends the reader off to reinstall a tool they already have.
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/conductor: git is not on this hook's PATH/);
    expect(run.stderr).toMatch(/NOT checked/);
    // One line, so a hook's output stays readable in a terminal, and one
    // sentence with the fix in it (issue 215).
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
    expect(run.stderr).not.toMatch(/\. /);
    expect(run.stderr).toMatch(/conductor init --hook/);
  });

  // DOGFOOD 1, finding 3. The hook ran a bare "command -v conductor", so a
  // conductor installed only as a devDependency of the repository was
  // invisible to its own hook and every commit reported the umbrella
  // missing. husky's dispatcher prepends node_modules/.bin for exactly this
  // reason; this hook has to do it for itself, since it also runs under
  // plain .git/hooks where nothing prepends anything.
  it('finds a conductor installed only as a project devDependency', () => {
    const repo = gitRepo();
    init(repo);
    shim(
      path.join(repo, 'node_modules', '.bin'),
      'conductor',
      '#!/bin/sh\necho "the umbrella ran: $*" >&2\nexit 1\n'
    );

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'blocked by the local install'], {
      cwd: repo,
      encoding: 'utf8',
      // No conductor anywhere on PATH. The only copy is the project's own.
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toMatch(/the umbrella ran: run --staged/);
    expect(commit.stderr).toMatch(/conductor: a gate blocked this commit/);
    // The fail-closed branch must not be what refused this commit: that
    // would be the right exit code for the wrong reason.
    expect(commit.stderr).not.toMatch(/command not found/);
  });

  it('asks git for the root rather than assuming the hook runs from it', () => {
    const repo = gitRepo();
    init(repo);
    shim(path.join(repo, 'node_modules', '.bin'), 'conductor', '#!/bin/sh\nexit 1\n');
    mkdirSync(path.join(repo, 'packages', 'app'), { recursive: true });

    // A relative "node_modules/.bin" points at nothing from here. git runs
    // a pre-commit hook from the top level today, but a hook invoked by
    // hand or by another manager can start anywhere.
    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: path.join(repo, 'packages', 'app'),
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/conductor: a gate blocked this commit/);
    expect(run.stderr).not.toMatch(/command not found/);
  });

  it('still fails closed when there is no conductor in node_modules either', () => {
    const repo = gitRepo();
    init(repo);
    mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true });

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'no conductor anywhere'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toMatch(/NOT checked/);
  });

  it('says why a commit was blocked even when run under sh -e, as husky runs it', () => {
    const repo = huskyRepo();
    init(repo);
    shim(path.join(repo, 'node_modules', '.bin'), 'conductor', '#!/bin/sh\nexit 2\n');

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync(GIT, ['commit', '-m', 'a gate could not run'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(commit.status).not.toBe(0);
    // husky's shim runs the tracked hook as "sh -e", under which a hook
    // that captures $? after the failing command exits before it can print
    // anything. The exit code survives that; the explanation does not, and
    // a blocked commit with no reason on screen is the failure this line
    // exists to prevent.
    expect(`${commit.stdout}${commit.stderr}`).toMatch(/conductor: a gate could not run/);
  });

  it('passes the umbrella exit code through unchanged', () => {
    const repo = gitRepo();
    init(repo);
    const bin = tempDir();
    shim(bin, 'conductor', '#!/bin/sh\nexit 2\n');

    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(`${bin}${path.delimiter}${process.env.PATH ?? ''}`),
    });

    // 2 means a gate could not run. Collapsing it into 1 would report
    // findings that were never actually looked for.
    expect(run.status).toBe(2);
  });

  it('lets a clean run through', () => {
    const repo = gitRepo();
    init(repo);
    const bin = tempDir();
    shim(bin, 'conductor', '#!/bin/sh\nexit 0\n');

    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const commit = spawnSync('git', ['commit', '-m', 'clean'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(`${bin}${path.delimiter}${process.env.PATH ?? ''}`),
    });

    expect(commit.status).toBe(0);
  });
});

/**
 * What the hook SAYS, taken from running the generated script rather than
 * from reading the template.
 *
 * A stub conductor that exits with a chosen code is the whole fixture: the
 * hook's own two branches are shell, and the only honest test of shell is to
 * run it. Asserting on the template's text would pass just as happily on a
 * message that never reaches a terminal.
 */
describe('what the generated hook says about each exit code', () => {
  function hookOutput(exitCode: number): string {
    const repo = gitRepo();
    init(repo);
    const bin = tempDir();
    shim(bin, 'conductor', `#!/bin/sh\nexit ${exitCode}\n`);

    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(`${bin}${path.delimiter}${process.env.PATH ?? ''}`),
    });
    return `${run.stdout ?? ''}${run.stderr ?? ''}`;
  }

  it('says nothing at all on exit 0', () => {
    expect(hookOutput(0).trim()).toBe('');
  });

  it('says a gate blocked on exit 1, and where to record a disagreement', () => {
    const output = hookOutput(1);

    expect(output).toMatch(/conductor: a gate blocked this commit/);
    expect(output).toMatch(/report above/);
    // The escape a gate already has is a recorded one. An allow entry, an
    // ignore path, a baseline, or enforce: false all leave a reviewable
    // trace of the decision in the repository.
    expect(output).toMatch(/\.guardrails\.yaml/);
  });

  it('says the commit was not verified on exit 2, rather than calling it a blocked commit', () => {
    // Exit 2 means a gate could not run, so the commit is not verified.
    // Calling that "commit blocked" reports a decision no gate made, which
    // is the exact confusion the exit-code split exists to prevent.
    const output = hookOutput(2);

    expect(output).toMatch(/conductor: a gate could not run/);
    expect(output).toMatch(/this commit was NOT verified/);
    expect(output).not.toMatch(/blocked/);
  });

  // First-hour dry run, 2026-12-25: one gate could not run and another ran
  // and passed, and the hook's last line said NOTHING was checked directly
  // under that gate's "ok, exit 0" line.
  it('never says nothing was checked on exit 2 under a gate that ran, and never calls what ran clean', () => {
    const repo = gitRepo();
    init(repo);
    const bin = tempDir();
    shim(
      bin,
      'conductor',
      '#!/bin/sh\n' +
        'echo "conductor: gate dependencies (dep-guard 0.23.1): could-not-run (gate-error), exit 2" >&2\n' +
        'echo "conductor: gate secrets (vault-guard 1.15.5): ok, exit 0" >&2\n' +
        'exit 2\n'
    );
    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(`${bin}${path.delimiter}${process.env.PATH ?? ''}`),
    });
    const lines = `${run.stderr ?? ''}`.trim().split('\n');
    const last = lines[lines.length - 1] ?? '';

    expect(run.status).toBe(2);
    expect(lines[lines.length - 2]).toBe('conductor: gate secrets (vault-guard 1.15.5): ok, exit 0');
    expect(last).toBe(
      'conductor: a gate could not run, so this commit was NOT verified: what any other gate reported above stands, ' +
        'but is not a clean result. If there is a report above, it says why. ' +
        'Fix that before committing.'
    );
    expect(last).not.toMatch(/nothing was checked/i);
  });

  it('does not promise a report above that a crash never printed', () => {
    // The stub here exits non-zero having printed nothing at all, which is
    // what a crashed umbrella looks like from the hook. Telling somebody to
    // read a report that is not there sends them looking for output that was
    // never written.
    const output = hookOutput(2);

    expect(output).toMatch(/If there is a report above/);
    expect(output).not.toMatch(/The report above names/);
  });

  // Audit 2026-12-08, L4. A conductor that is on PATH and cannot start (its
  // interpreter is missing, or it cannot be executed) used to take the exit 2
  // line, "a gate could not run", though no gate was involved.
  it.each([126, 127])('says conductor itself could not start on exit %d, and never that a gate could not run', (code) => {
    const lines = hookOutput(code).trim().split('\n');
    const last = lines[lines.length - 1] ?? '';

    expect(last).toMatch(/^conductor: conductor itself could not start/);
    expect(last).toContain(`exit status ${code}`);
    expect(last).toMatch(/NOTHING was checked/);
    expect(last).toMatch(/node is not on the PATH of the shell that runs git/);
    expect(last).toMatch(/conductor init --revert/);
    // Issue 215: one sentence, with the fix that stops it depending on PATH.
    expect(last).toMatch(/conductor init --hook/);
    expect(last).not.toMatch(/\. /);
    expect(last).not.toMatch(/a gate could not run/);
    expect(last).not.toMatch(/blocked/);
    expect(last).not.toMatch(/no-verify/);
  });

  it('keeps the gate-could-not-run line for exit 2 and for any other non-zero status', () => {
    for (const code of [2, 3, 125, 128, 130]) {
      const output = hookOutput(code);
      expect([code, /conductor: a gate could not run/.test(output)]).toEqual([code, true]);
      expect([code, /could not start/.test(output)]).toEqual([code, false]);
    }
  });

  /**
   * A conductor that is on PATH and whose interpreter is not: the shape of a
   * global install seen from a shell with a stripped PATH. The stub names an
   * interpreter no machine has instead of node, so the case does not depend
   * on where the machine running this suite keeps node; what the shell does
   * with a missing interpreter is the same either way (env exits 127).
   */
  function conductorWithoutItsInterpreter(): string {
    const bin = shimDirWithGit();
    shim(bin, 'conductor', '#!/usr/bin/env conductor-test-interpreter-that-is-not-installed\nprocess.exit(0);\n');
    return bin;
  }

  it('blocks a real commit when conductor is on PATH and its interpreter is not, and says conductor could not start', () => {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, 'change.txt'), 'staged\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });

    const commit = spawnSync(GIT, ['commit', '-m', 'conductor cannot start'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(conductorWithoutItsInterpreter())),
    });

    expect(commit.status).not.toBe(0);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' })).toBe(before);
    const lines = commit.stderr.trim().split('\n');
    expect(lines[lines.length - 1]).toMatch(/^conductor: conductor itself could not start \(exit status 127\), so NOTHING was checked/);
    expect(commit.stderr).not.toMatch(/a gate could not run/);
    expect(commit.stderr).not.toMatch(/command not found, so this commit/);
  });

  it('passes that status through, and says the same under sh -e, as husky runs the hook', () => {
    const repo = gitRepo();
    init(repo);
    const env = childEnv(pathLedBy(conductorWithoutItsInterpreter()));
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');

    const direct = spawnSync(hook, [], { cwd: repo, encoding: 'utf8', env });
    expect(direct.status).toBe(127);
    expect(direct.stderr).toMatch(/conductor: conductor itself could not start \(exit status 127\)/);

    const strict = spawnSync('/bin/sh', ['-e', hook], { cwd: repo, encoding: 'utf8', env });
    expect(strict.status).toBe(127);
    expect(strict.stderr).toMatch(/conductor: conductor itself could not start \(exit status 127\)/);
  });

  it('advertises no bypass, in any branch of the hook it writes', () => {
    // Every gate already has a recorded, reviewable, scoped escape. A
    // bypass flag skips every gate invisibly, including the ones that would
    // have caught something unrelated to the finding somebody disagreed
    // with, and it leaves no trace of the decision anywhere.
    const native = gitRepo();
    init(native);
    const husky = huskyRepo();
    init(husky);

    for (const hookPath of [
      path.join(native, '.git', 'hooks', 'pre-commit'),
      path.join(husky, '.husky', 'pre-commit'),
    ]) {
      expect(readFileSync(hookPath, 'utf8')).not.toMatch(/no-verify/);
    }
  });
});

/**
 * Issue 215. The hook resolves its own runtime where it can: the node and the
 * conductor entry point that ran `conductor init --hook`, recorded into the
 * hook file at init and checked at every run, so a commit does not depend on
 * the committer's PATH. Every case runs the generated script, never reads
 * the template: the stand-in node below is a shell script outside the
 * repository that says what it was asked to run and the PATH it was given.
 */
describe('the hook runs the node and conductor init recorded (issue 215)', () => {
  // Resolved through its links, because the hook records resolved paths.
  function recordedRuntime(code = 0, given = tempDir()): { node: string; entry: string } {
    const parent = realpathSync(given);
    const node = shim(
      path.join(parent, 'bin'),
      'node',
      `#!/bin/sh\necho "recorded node ran: $*" >&2\necho "recorded node PATH: $PATH" >&2\nexit ${code}\n`
    );
    const entry = path.join(parent, 'lib', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// stand-in conductor entry point\n');
    // Not writable by a group or others whatever the umask, so the owner and
    // mode rule init applies to the node and the entry (issue 255) passes
    // unless a test changes it.
    privateDirs(parent, path.dirname(node), path.dirname(entry));
    return { node, entry };
  }

  /** Each directory given made mode 0755, owned by the test user as made. */
  function privateDirs(...dirs: string[]): void {
    for (const dir of dirs) {
      chmodSync(dir, 0o755);
    }
  }

  function stage(repo: string): void {
    writeFileSync(path.join(repo, 'change.txt'), `staged ${Math.random()}\n`);
    execFileSync('git', ['add', 'change.txt'], { cwd: repo });
  }

  function commitWith(repo: string, pathValue: string) {
    return spawnSync(GIT, ['commit', '-m', 'issue 215'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathValue),
    });
  }

  function runHook(repo: string, pathValue: string) {
    return spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathValue),
    });
  }

  function lastLine(text: string): string {
    const lines = text.trim().split('\n');
    return lines[lines.length - 1] ?? '';
  }

  it('commits with no node and no conductor on PATH, through the recorded pair', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });
    stage(repo);

    // git and the standard utilities only: the shape of an agent shell that
    // loaded no version manager.
    const commit = commitWith(repo, pathLedBy(shimDirWithGit()));

    expect(commit.stderr).toContain(`recorded node ran: ${runtime.entry} run --staged --stage commit`);
    expect(commit.status).toBe(0);
  });

  it('runs the recorded pair rather than a stale conductor or node first on PATH', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });
    const stale = shimDirWithGit();
    shim(stale, 'conductor', '#!/bin/sh\necho "stale conductor ran" >&2\nexit 1\n');
    shim(stale, 'node', '#!/bin/sh\necho "stale node ran" >&2\nexit 1\n');
    stage(repo);

    const commit = commitWith(repo, pathLedBy(stale));

    expect(commit.status).toBe(0);
    expect(commit.stderr).toContain('recorded node ran:');
    expect(commit.stderr).not.toMatch(/stale (conductor|node) ran/);
  });

  it('puts the recorded node directory last on PATH, after node_modules/.bin and the PATH git gave it', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true });
    const runtime = recordedRuntime();
    init(repo, { runtime });

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(0);
    const seen = (/recorded node PATH: (.*)/.exec(run.stderr)?.[1] ?? '').split(path.delimiter);
    expect(seen[0]).toBe(path.join(realpathSync(repo), 'node_modules', '.bin'));
    // Last, so it shadows nothing 1.0.0 found first (review of issue 215).
    expect(seen[seen.length - 1]).toBe(path.dirname(runtime.node));
    expect(seen.indexOf(path.dirname(runtime.node))).toBe(seen.length - 1);
  });

  it('commits from a fresh worktree with no node_modules, through the main checkout install', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true });
    const runtime = recordedRuntime();
    init(repo, { runtime });
    const worktree = path.join(tempDir(), 'wt');
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'wt', worktree], { cwd: repo });
    expect(existsSync(path.join(worktree, 'node_modules'))).toBe(false);
    stage(worktree);

    // Worktrees share the main checkout's hooks, so this is the same file.
    const commit = commitWith(worktree, pathLedBy(shimDirWithGit()));

    expect(commit.status).toBe(0);
    expect(commit.stderr).toContain('recorded node ran:');
    // The gates conductor looks up on PATH: the worktree has no
    // node_modules/.bin of its own, so the main checkout's comes first.
    expect(commit.stderr).toContain(
      `recorded node PATH: ${path.join(realpathSync(repo), 'node_modules', '.bin')}${path.delimiter}`
    );
  });

  it('falls back to PATH when the recorded node is gone, and says so', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });
    rmSync(runtime.node);
    const bin = shimDirWithGit();
    shim(bin, 'conductor', '#!/bin/sh\necho "conductor on PATH ran: $*" >&2\nexit 0\n');

    const run = runHook(repo, pathLedBy(bin));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('conductor on PATH ran: run --staged --stage commit');
    expect(run.stderr).toContain(runtime.node);
    expect(run.stderr).toMatch(/conductor init --hook/);
  });

  it.each(['node', 'entry'] as const)(
    'fails closed when the recorded %s is gone and no conductor is on PATH, with one last line naming the path and the fix',
    (which) => {
      const repo = gitRepo();
      const runtime = recordedRuntime();
      init(repo, { runtime });
      rmSync(runtime[which]);
      stage(repo);
      const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });

      const commit = commitWith(repo, pathLedBy(shimDirWithGit()));
      expect(commit.status).not.toBe(0);
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' })).toBe(before);

      const run = runHook(repo, pathLedBy(shimDirWithGit()));
      expect(run.status).toBe(1);
      for (const output of [commit.stderr, run.stderr]) {
        const last = lastLine(output);
        expect(last).toMatch(/^conductor: command not found, so this commit was NOT checked by any guardrail gate: /);
        expect(last).toContain(runtime[which]);
        expect(last).toMatch(/conductor init --hook/);
        // One sentence: no full stop followed by a space anywhere in it.
        expect(last).not.toMatch(/\. /);
      }
    }
  );

  it('runs a recorded path with quotes, spaces and $(...) in it as a path, never as shell', () => {
    const repo = gitRepo();
    const parent = path.join(tempDir(), "it's a $(touch pwned) `touch pwned2` dir");
    mkdirSync(parent, { recursive: true });
    const runtime = recordedRuntime(0, parent);
    init(repo, { runtime });
    stage(repo);

    const commit = commitWith(repo, pathLedBy(shimDirWithGit()));

    expect(commit.status).toBe(0);
    expect(commit.stderr).toContain(`recorded node ran: ${runtime.entry} run`);
    expect(existsSync(path.join(repo, 'pwned'))).toBe(false);
    expect(existsSync(path.join(repo, 'pwned2'))).toBe(false);
  });

  it('passes the recorded conductor exit status through, with the same lines as before', () => {
    const repo = gitRepo();
    init(repo, { runtime: recordedRuntime(1) });

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(1);
    expect(lastLine(run.stderr)).toMatch(/^conductor: a gate blocked this commit/);
  });

  it('says what it recorded, so the reader knows the hook no longer needs PATH', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    const result = init(repo, { runtime });

    expect(result.hookRuntime).toEqual({
      recorded: true,
      node: runtime.node,
      entry: runtime.entry,
      bin: null,
      commandDir: null,
      privateGid: expectedPrivateGid(),
    });
    const rendered = renderInitHuman(result);
    expect(rendered).toContain(runtime.node);
    expect(rendered).toContain(runtime.entry);
  });

  /**
   * Issue 255: init applies the owner and mode rule it applies to the command
   * directory to the node, the entry and the install it records, so a path
   * the hook would refuse at the next commit is not recorded in the first
   * place, and init says which path, which directory and why.
   */
  it.each(['node', 'entry'] as const)(
    'records nothing when the directory of the %s is writable by everyone without the sticky bit, says which, and the hook refuses the same path at commit (issue 255)',
    (which) => {
      const repo = gitRepo();
      const runtime = recordedRuntime();
      const dir = path.dirname(runtime[which]);
      chmodSync(dir, 0o777);
      try {
        const result = init(repo, { runtime });

        expect(result.ok).toBe(true);
        expect(result.hookRuntime).toMatchObject({ recorded: false });
        const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
        expect(hook).toContain("conductor_node=''");
        expect(hook).toContain("conductor_entry=''");
        const rendered = renderInitHuman(result);
        expect(rendered).toContain('The hook finds conductor through node_modules/.bin and PATH');
        expect(rendered).toContain(`${runtime[which]}, is under ${dir}, which is writable by everyone,`);
        expect(rendered).toContain(`chmod go-w ${dir}`);
        expect(rendered).toContain('re-run "conductor init --hook"');

        // The same pair written into a hook anyway, as a release before this
        // rule recorded it: the hook refuses that path at commit, so the two
        // answers are the same.
        const older = gitRepo();
        const hookPath = path.join(older, '.git', 'hooks', 'pre-commit');
        mkdirSync(path.dirname(hookPath), { recursive: true });
        writeFileSync(hookPath, renderHook({ ...runtime, bin: null, commandDir: null }));
        chmodSync(hookPath, 0o755);
        const bin = shimDirWithGit();
        shim(bin, 'conductor', '#!/bin/sh\necho "conductor on PATH ran" >&2\nexit 0\n');
        const run = runHook(older, pathLedBy(bin));
        expect(run.status).toBe(0);
        expect(run.stderr).toContain('conductor on PATH ran');
        expect(run.stderr).toContain(`${runtime[which]}, is not used: ${dir} is a symbolic link`);
      } finally {
        chmodSync(dir, 0o755);
      }

      // With the write removed, the same pair is recorded.
      expect(init(gitRepo(), { runtime }).hookRuntime).toMatchObject({ recorded: true, node: runtime.node, entry: runtime.entry });
    }
  );

  it('records nothing when the node file itself is writable by everyone, and says so (issue 255)', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    chmodSync(runtime.node, 0o777);

    const result = init(repo, { runtime });

    expect(result.ok).toBe(true);
    expect(result.hookRuntime).toMatchObject({ recorded: false });
    const rendered = renderInitHuman(result);
    expect(rendered).toContain(`the node running init, ${runtime.node}, is writable by everyone`);
    expect(rendered).toContain(`chmod go-w ${runtime.node}`);
  });

  it('records no install whose node_modules/.bin is writable by everyone, keeps the node and the entry, and says which (issue 255)', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const binDir = path.join(realpathSync(repo), 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    chmodSync(path.dirname(binDir), 0o755);
    chmodSync(binDir, 0o777);
    const runtime = recordedRuntime();

    const result = init(repo, { runtime });

    expect(result.hookRuntime).toEqual({
      recorded: true,
      node: runtime.node,
      entry: runtime.entry,
      bin: null,
      commandDir: null,
      privateGid: expectedPrivateGid(),
      binRefused: { dir: binDir, writable: binDir, cause: 'world', owner: 'you' },
    });
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain("conductor_bin=''");
    const rendered = renderInitHuman(result);
    expect(rendered).toContain(`The install in this checkout, ${binDir}, was not recorded`);
    expect(rendered).toContain(`chmod go-w ${binDir}`);

    chmodSync(binDir, 0o755);
    const again = init(repo, { runtime });
    expect(again.hookRuntime).toMatchObject({ recorded: true, bin: binDir });
    expect(again.hookRuntime).not.toHaveProperty('binRefused');
    expect(renderInitHuman(again)).not.toContain('was not recorded');
  });

  /**
   * Review of issue 255: the hook appends the node's directory to PATH, so a
   * sticky directory writable by everyone, where another account cannot
   * replace the node but can add a file beside it, must not be recorded:
   * a gate added there would be found by name. The reproduction: node in a
   * 1777 directory, dep-guard planted beside it.
   */
  it('records nothing when the node sits directly in a sticky directory writable by everyone, where another account could add a gate the hook would find (issue 255)', () => {
    const repo = gitRepo();
    const parent = realpathSync(tempDir());
    chmodSync(parent, 0o755);
    const dir = path.join(parent, 'st');
    const node = shim(
      dir,
      'node',
      '#!/bin/sh\nif g=$(command -v dep-guard); then echo "gate found: $g" >&2; fi\necho "recorded node ran" >&2\nexit 0\n'
    );
    const entry = path.join(parent, 'lib', 'cli.js');
    mkdirSync(path.dirname(entry));
    chmodSync(path.dirname(entry), 0o755);
    writeFileSync(entry, '// stand-in conductor entry point\n');
    chmodSync(dir, 0o1777);
    const planted = shim(dir, 'dep-guard', '#!/bin/sh\necho "planted gate ran" >&2\nexit 0\n');
    try {
      const result = init(repo, { runtime: { node, entry } });

      expect(result.ok).toBe(true);
      expect(result.hookRuntime).toMatchObject({ recorded: false });
      expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain("conductor_node=''");
      expect(renderInitHuman(result)).toContain(`the node running init, ${node}, is under ${dir}, which is writable by everyone`);

      // The same pair written into a hook anyway: the hook does not run that
      // node or put its directory on PATH, so the planted gate is not found.
      const older = gitRepo();
      const hookPath = path.join(older, '.git', 'hooks', 'pre-commit');
      mkdirSync(path.dirname(hookPath), { recursive: true });
      writeFileSync(hookPath, renderHook({ node, entry, bin: null, commandDir: null }));
      chmodSync(hookPath, 0o755);
      const bin = shimDirWithGit();
      shim(bin, 'conductor', '#!/bin/sh\nif g=$(command -v dep-guard); then echo "gate found: $g" >&2; fi\nexit 0\n');
      const run = runHook(older, pathLedBy(bin));
      expect(run.stderr).not.toContain(`gate found: ${planted}`);
      expect(run.stderr).not.toContain('recorded node ran');
      expect(run.stderr).toContain(`the node recorded at init, ${node}, is not used: ${dir} is a symbolic link`);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it('records no command directory that is the install, even when the install itself was refused (issue 255)', () => {
    // node_modules is a link to an install outside the working tree, and
    // conductor was started through that install's .bin: the command
    // directory and the install are the same directory. The install is
    // refused for write by everyone, and the command directory must still
    // not be judged on its own, so nothing is reported about it.
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const outside = path.join(realpathSync(tempDir()), 'nm');
    const installBin = path.join(outside, '.bin');
    mkdirSync(installBin, { recursive: true });
    chmodSync(path.dirname(outside), 0o755);
    chmodSync(outside, 0o755);
    symlinkSync(outside, path.join(repo, 'node_modules'));
    const runtime = recordedRuntime();
    const command = path.join(installBin, 'conductor');
    symlinkSync(runtime.entry, command);
    chmodSync(installBin, 0o777);

    const result = init(repo, { runtime: { ...runtime, command } });

    expect(result.hookRuntime).toMatchObject({
      recorded: true,
      bin: null,
      commandDir: null,
      binRefused: { dir: installBin, writable: installBin, cause: 'world', owner: 'you' },
    });
    expect(result.hookRuntime).not.toHaveProperty('commandDirRefused');
  });

  it('gives the chmod way out only for an entry you own, and says so for root and for another user (issue 255)', () => {
    const repo = gitRepo();
    const result = init(repo, { runtime: recordedRuntime() });
    const dir = '/srv/shared/node_modules/.bin';
    const withBin = (refusal: object) =>
      renderInitHuman({ ...result, hookRuntime: { ...(result.hookRuntime as object), binRefused: { dir, ...refusal } } } as typeof result);

    const mine = withBin({ writable: dir, cause: 'group', owner: 'you' });
    expect(mine).toContain(`chmod go-w ${dir}`);
    expect(mine).toContain('a second run may name another directory');
    expect(mine).toContain('do not change a directory that is shared on purpose');

    const rootOwned = withBin({ writable: '/srv/shared', cause: 'world', owner: 'root' });
    expect(rootOwned).toContain(`${dir}, is under /srv/shared, which is writable by everyone`);
    expect(rootOwned).toContain('only root can change that');
    expect(rootOwned).not.toContain('chmod');

    const otherOwned = withBin({ writable: '/srv/shared', cause: 'owner', owner: 'other' });
    expect(otherOwned).toContain('which is owned by a user other than you or root');
    expect(otherOwned).toContain('that is not yours to change');
    expect(otherOwned).not.toContain('chmod');

    const otherWritable = withBin({ writable: '/srv/shared', cause: 'group', owner: 'other' });
    expect(otherWritable).toContain('only its owner can change that');
    expect(otherWritable).not.toContain('chmod');
  });

  it('says so when the owner and mode of the install could not be read, rather than leaving it out silently (issue 255)', () => {
    const repo = gitRepo();
    const result = init(repo, { runtime: recordedRuntime() });
    const dir = '/srv/shared/node_modules/.bin';
    const rendered = renderInitHuman({
      ...result,
      hookRuntime: { ...(result.hookRuntime as object), bin: null, binUnreadable: dir },
    } as typeof result);
    expect(rendered).toContain(`The install in this checkout, ${dir}, was not recorded: the owner and mode of it or of a directory above it could not be read`);
  });

  /**
   * Group write on the node's directory: refused on darwin unless the group
   * is wheel or admin, and on linux unless getent proves it the user's
   * private group (issue 247), the same rule as for the command directory.
   * The expected verdict is computed here, from the directory's gid and on
   * linux from getent and id, not through the code under test.
   */
  (process.platform === 'darwin' || process.platform === 'linux' ? it : it.skip)(
    'records a node whose directory is group-writable exactly when the command directory rule would admit that group (issue 255)',
    () => {
      const repo = gitRepo();
      const runtime = recordedRuntime();
      const dir = path.dirname(runtime.node);
      chmodSync(dir, 0o775);
      const gid = statSync(dir).gid;
      const admitted = process.platform === 'darwin' ? gid === 0 || gid === 80 : provedPrivateGroup(dir);
      process.stderr.write(
        `issue 255 group check: ${process.platform}, directory gid ${gid}, ${admitted ? 'admitted, so the node is expected recorded' : 'not admitted, so the node is expected refused'}\n`
      );

      const result = init(repo, { runtime });

      if (admitted) {
        expect(result.hookRuntime).toMatchObject({ recorded: true, node: runtime.node });
      } else {
        expect(result.hookRuntime).toMatchObject({ recorded: false });
        expect(renderInitHuman(result)).toContain(`${runtime.node}, is under ${dir}, which is writable by a group`);
      }
    }
  );

  /**
   * Whether `dir`'s group is the current user's private group as getent and
   * id show it (issue 247), computed without the code under test. A failed
   * id fails the test rather than reading as "not private".
   */
  function provedPrivateGroup(dir: string): boolean {
    const uid = process.getuid?.() as number;
    const out = (command: string, args: string[]): string | null => {
      const probe = spawnSync(command, args, { encoding: 'utf8' });
      return probe.status === 0 ? probe.stdout : null;
    };
    const gidText = (out('id', ['-g']) ?? '').trim();
    const name = (out('id', ['-un']) ?? '').trim();
    expect({ gidText, valid: /^[1-9]\d*$/.test(gidText) }).toEqual({ gidText, valid: true });
    expect({ name, valid: name !== '' && !/[\s:]/.test(name) }).toEqual({ name, valid: true });
    const gid = Number(gidText);
    const rows = (text: string | null): string[][] =>
      (text ?? '').split('\n').filter((line) => line !== '').map((line) => line.split(':'));
    const byGid = rows(out('getent', ['group', String(gid)]));
    const sameGid = rows(out('getent', ['group'])).filter((fields) => fields[2] === String(gid));
    const accounts = rows(out('getent', ['passwd'])).filter((fields) => fields[3] === String(gid));
    const own = byGid[0] ?? [];
    return (
      gid > 0 &&
      statSync(dir).gid === gid &&
      byGid.length === 1 &&
      own[0] === name &&
      ['x', '*', '!', ''].includes(own[1] ?? '?') &&
      (own[3] === '' || (own[3] ?? '').split(',').every((member) => member === name)) &&
      sameGid.length === 1 &&
      accounts.length === 1 &&
      accounts[0]?.[0] === name &&
      accounts[0]?.[2] === String(uid)
    );
  }

  it('init through the real CLI with a node under a world-writable directory exits 0, records nothing, and says why (issue 255)', () => {
    // A hard link to a private copy of this node, in a directory mode 0777
    // without the sticky bit: the shape of a hosted runner's tool cache,
    // without needing root to make it.
    const repo = gitRepo();
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
    const cache = path.join(path.dirname(privateNode()), 'cache');
    mkdirSync(cache, { recursive: true });
    chmodSync(cache, 0o777);
    const node = path.join(cache, 'node');
    if (!existsSync(node)) {
      linkSync(privateNode(), node);
    }

    const run = spawnSync(node, [cli, 'init', '--hook'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv([commitGatesDir(), pathLedBy(shimDirWithGit())].join(path.delimiter)),
    });

    expect(run.status).toBe(0);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toContain("conductor_node=''");
    expect(`${run.stdout}${run.stderr}`).toContain(`the node running init, ${node}, is under ${cache}, which is writable by everyone,`);
  });

  /**
   * Issue 229: a global install under its own prefix, separate from node,
   * keeps the gates in the same bin directory as the conductor command. The
   * stand-in node looks a gate up on PATH the way conductor does, and exits
   * 2 when it is missing, as a binary-missing gate makes conductor do.
   */
  function globalInstall(binDir = 'bin'): { node: string; entry: string; command: string; gate: string } {
    const parent = realpathSync(tempDir());
    const node = shim(
      path.join(parent, 'n'),
      'node',
      [
        '#!/bin/sh',
        'echo "recorded node PATH: $PATH" >&2',
        'if ! found=$(command -v dep-guard); then',
        '  echo "dep-guard binary-missing" >&2',
        '  exit 2',
        'fi',
        'echo "gate found: $found" >&2',
        'exit 0',
        '',
      ].join('\n')
    );
    const entry = path.join(parent, 'g', 'lib', 'node_modules', '@vaultcompass', 'conductor', 'dist', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// stand-in conductor entry point\n');
    const command = path.join(parent, 'g', binDir, 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    // Not group-writable whatever the umask, so the owner and mode rule
    // passes unless a test changes it.
    chmodSync(path.join(parent, 'g'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    // So does the rule for the node and the entry (issue 255).
    privateDirs(parent, path.dirname(node));
    for (let dir = path.dirname(entry); dir !== path.join(parent, 'g'); dir = path.dirname(dir)) {
      chmodSync(dir, 0o755);
    }
    symlinkSync(entry, command);
    const gate = shim(path.join(parent, 'g', binDir), 'dep-guard');
    return { node, entry, command, gate };
  }

  it('commits through a global install separate from node, from a shell with only the standard directories on PATH (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const result = init(repo, { runtime: install });
    expect(result.hookRuntime).toEqual({
      recorded: true,
      node: install.node,
      entry: install.entry,
      bin: null,
      commandDir: path.dirname(install.command),
      privateGid: expectedPrivateGid(),
    });
    stage(repo);

    const commit = commitWith(repo, pathLedBy(shimDirWithGit()));

    expect(commit.stderr).toContain(`gate found: ${install.gate}`);
    expect(commit.status).toBe(0);

    // Without the command, as 1.1.0 recorded it, the same gate is missing
    // and the commit is blocked with the generic last line and exit 2.
    const unrecorded = gitRepo();
    expect(init(unrecorded, { runtime: { node: install.node, entry: install.entry } }).hookRuntime).toMatchObject({
      recorded: true,
      commandDir: null,
    });
    const run = runHook(unrecorded, pathLedBy(shimDirWithGit()));
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('dep-guard binary-missing');
    expect(lastLine(run.stderr)).toMatch(/^conductor: a gate could not run/);
  });

  it('appends the command directory after the PATH it was given and the node directory, never before (issue 229)', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true });
    const install = globalInstall();
    init(repo, { runtime: install });
    const given = shimDirWithGit();
    const earlier = shim(given, 'dep-guard');

    const run = runHook(repo, pathLedBy(given));

    expect(run.status).toBe(0);
    const seen = (/recorded node PATH: (.*)/.exec(run.stderr)?.[1] ?? '').split(path.delimiter);
    const commandDir = path.dirname(install.command);
    expect(seen[seen.length - 1]).toBe(commandDir);
    expect(seen.indexOf(commandDir)).toBe(seen.length - 1);
    expect(seen.indexOf(path.dirname(install.node))).toBe(seen.length - 2);
    expect(seen.indexOf(given)).toBeLessThan(seen.indexOf(commandDir));
    // A gate on the PATH the hook was given still wins over the recorded one.
    expect(run.stderr).toContain(`gate found: ${earlier}`);
  });

  it('records no command directory inside the working tree outside node_modules (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const command = path.join(repo, 'tools', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.dirname(command), 0o755);
    symlinkSync(install.entry, command);
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'tracked command'], { cwd: repo });

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toContain("conductor_command_dir=''");
    expect(hook).not.toContain(path.join(realpathSync(repo), 'tools'));
  });

  it('records no command directory for a command that is not the recorded entry point (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const embedder = shim(path.join(realpathSync(tempDir()), 'bin'), 'embedder');

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command: embedder } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, commandDir: null });
  });

  it('records no command directory for a command that is the entry file itself, as a pnpm or volta shim runs it (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command: install.entry } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
  });

  // Group write depends on the directory's gid, which a temporary directory
  // inherits from wherever the OS puts it, so that half of the rule is
  // pinned by the commandDirTrusted table below rather than here.
  it('records no command directory that is world-writable, where another user could add a gate (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    chmodSync(path.dirname(install.command), 0o777);

    const result = init(repo, { runtime: install });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain("conductor_command_dir=''");
  });

  it('says which directory was not recorded for being writable, and the two ways out (issue 247)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const dir = path.dirname(install.command);
    chmodSync(dir, 0o777);

    const result = init(repo, { runtime: install });

    expect(result.hookRuntime).toMatchObject({ recorded: true, commandDir: null, commandDirRefused: { dir, writable: dir, owner: 'you' } });
    const rendered = renderInitHuman(result);
    expect(rendered).toContain(`The directory of the conductor command that ran this init, ${dir}, was not recorded`);
    expect(rendered).toContain('writable by a group or by others');
    expect(rendered).toContain(`chmod go-w ${dir}`);
    expect(rendered).toContain('re-run "conductor init --hook"');
    expect(rendered).toContain(`put ${dir} on the PATH of the shell that makes the commit`);
    expect(rendered).not.toContain('is looked for last in');

    // Once the directory is no longer writable by others it is recorded and
    // the line goes away.
    chmodSync(dir, 0o755);
    const again = init(gitRepo(), { runtime: install });
    expect(again.hookRuntime).toMatchObject({ recorded: true, commandDir: dir });
    expect(again.hookRuntime).not.toHaveProperty('commandDirRefused');
    expect(renderInitHuman(again)).not.toContain('was not recorded');
  });

  it('names a writable ancestor rather than the directory, and says nothing for a refusal of another kind (issue 247)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    // A link in a prefix of its own, so the writable prefix is above the
    // command directory and not above the entry, which init would then not
    // record at all (issue 255).
    const prefix = path.join(realpathSync(tempDir()), 'p');
    const dir = path.join(prefix, 'bin');
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    const command = path.join(dir, 'conductor');
    symlinkSync(install.entry, command);
    chmodSync(prefix, 0o777);
    try {
      const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });
      expect(result.hookRuntime).toMatchObject({ commandDir: null, commandDirRefused: { dir, writable: prefix, owner: 'you' } });
      expect(renderInitHuman(result)).toContain(`${prefix}, above ${dir}, is writable by a group or by others`);
    } finally {
      chmodSync(prefix, 0o755);
    }

    const embedder = shim(path.join(realpathSync(tempDir()), 'bin'), 'embedder');
    const other = init(gitRepo(), { runtime: { node: install.node, entry: install.entry, command: embedder } });
    expect(other.hookRuntime).toMatchObject({ recorded: true, commandDir: null });
    expect(other.hookRuntime).not.toHaveProperty('commandDirRefused');
    expect(renderInitHuman(other)).not.toContain('was not recorded');
  });

  it('offers only the PATH route when root owns the writable entry (issue 247)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const dir = path.dirname(install.command);
    chmodSync(dir, 0o777);
    const result = init(repo, { runtime: install });
    chmodSync(dir, 0o755);
    expect(result.hookRuntime).toMatchObject({ commandDirRefused: { dir, writable: dir, owner: 'you' } });
    // The owner is decided by commandDirRefusal, pinned on stats below; here
    // the rendering of the root shape, as /usr/local/bin root:staff 2775 or
    // /tmp itself would give it, without touching a system directory.
    const asRoot = {
      ...result,
      hookRuntime: { ...(result.hookRuntime as object), commandDirRefused: { dir, writable: dir, owner: 'root' } },
    } as typeof result;
    const rendered = renderInitHuman(asRoot);
    expect(rendered).toContain(`${dir}, was not recorded: ${dir} is writable by a group or by others`);
    expect(rendered).toContain(`${dir} is owned by root, so put ${dir} on the PATH of the shell that makes the commit.`);
    const line = rendered.split('\n').find((text) => text.includes('was not recorded')) ?? '';
    expect(line).not.toBe('');
    expect(line).not.toContain('chmod');
    expect(line).not.toContain('re-run');
  });

  it('says nothing about write when the directory would still not be recorded, inside another git working tree (issue 247)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const other = gitRepo();
    const command = path.join(other, 'tools', 'bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(other, 'tools'), 0o755);
    chmodSync(path.dirname(command), 0o777);
    symlinkSync(install.entry, command);

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, commandDir: null });
    expect(result.hookRuntime).not.toHaveProperty('commandDirRefused');
    expect(renderInitHuman(result)).not.toContain('was not recorded');
  });

  /**
   * Issue 247 on a real linux user database: the bin directory is made
   * group-writable, and whether it is recorded is checked against an oracle
   * this test computes itself from getent and id, not through the code
   * under test. Skipped elsewhere: getent and user-private groups are linux.
   */
  (process.platform === 'linux' ? it : it.skip)(
    'records a bin directory group-writable by the user private group exactly when getent shows the group private (issue 247, linux only)',
    () => {
      const repo = gitRepo();
      const install = globalInstall();
      const dir = path.dirname(install.command);
      chmodSync(dir, 0o775);
      const uid = process.getuid?.() as number;

      // Every ancestor passes on its own, so the verdict is about the group.
      for (let current = path.dirname(dir); ; current = path.dirname(current)) {
        const stat = statSync(current);
        expect({ current, owner: stat.uid === uid || stat.uid === 0 }).toEqual({ current, owner: true });
        const sticky = (stat.mode & 0o1000) !== 0;
        expect({ current, writable: !sticky && (stat.mode & 0o022) !== 0 }).toEqual({ current, writable: false });
        if (path.dirname(current) === current) {
          break;
        }
      }

      const out = (command: string, args: string[]): string | null => {
        const probe = spawnSync(command, args, { encoding: 'utf8' });
        return probe.status === 0 ? probe.stdout : null;
      };
      const gidText = (out('id', ['-g']) ?? '').trim();
      const name = (out('id', ['-un']) ?? '').trim();
      // A failed id must fail the test, not quietly read as "not private".
      expect({ gidText, valid: /^[1-9]\d*$/.test(gidText) }).toEqual({ gidText, valid: true });
      expect({ name, valid: name !== '' && !/[\s:]/.test(name) }).toEqual({ name, valid: true });
      const gid = Number(gidText);
      const rows = (text: string | null): string[][] =>
        (text ?? '').split('\n').filter((line) => line !== '').map((line) => line.split(':'));
      const byGid = rows(out('getent', ['group', String(gid)]));
      const sameGid = rows(out('getent', ['group'])).filter((fields) => fields[2] === String(gid));
      const accounts = rows(out('getent', ['passwd'])).filter((fields) => fields[3] === String(gid));
      const own = byGid[0] ?? [];
      const privateGroup =
        gid > 0 &&
        statSync(dir).gid === gid &&
        byGid.length === 1 &&
        own[0] === name &&
        ['x', '*', '!', ''].includes(own[1] ?? '?') &&
        (own[3] === '' || (own[3] ?? '').split(',').every((member) => member === name)) &&
        sameGid.length === 1 &&
        accounts.length === 1 &&
        accounts[0]?.[0] === name &&
        accounts[0]?.[2] === String(uid);

      const result = init(repo, { runtime: install });

      // Which branch this run asserts, in the CI log: runner values only.
      process.stderr.write(
        `issue 247 linux check: primary gid ${gid} (group ${own[0] ?? '(none)'}, user ${name}) is ` +
          `${privateGroup ? 'private, so the directory is expected recorded' : 'not proved private, so the directory is expected refused'}\n`
      );
      if (privateGroup) {
        expect(result.hookRuntime).toMatchObject({ recorded: true, commandDir: dir });
        expect(result.hookRuntime).not.toHaveProperty('commandDirRefused');
      } else {
        expect(result.hookRuntime).toMatchObject({
          recorded: true,
          commandDir: null,
          commandDirRefused: { dir, writable: dir, owner: 'you' },
        });
      }
    }
  );

  it('records no command directory inside another git working tree, such as a superproject (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    // A second plain repository stands in for a superproject: what matters
    // is that the directory is in some working tree other than this one.
    const other = gitRepo();
    const command = path.join(other, 'tools', 'bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(other, 'tools'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    symlinkSync(install.entry, command);

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
  });

  it('records no command directory holding a broken .git file inside another git working tree (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const other = gitRepo();
    const command = path.join(other, 'tools', 'bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(other, 'tools'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    // git stops at this file with "not a git repository: <gitdir>" and never
    // reaches the working tree above it, which is not the same as outside.
    writeFileSync(path.join(path.dirname(command), '.git'), `gitdir: ${path.join(other, 'nowhere')}\n`);
    symlinkSync(install.entry, command);

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
  });

  it('records no command directory when a broken .git file names a gitdir containing git\'s outside-every-repository text', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const other = gitRepo();
    const command = path.join(other, 'tools', 'bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(other, 'tools'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    writeFileSync(
      path.join(path.dirname(command), '.git'),
      `gitdir: ${path.join(other, 'not a git repository (or any of the parent directories)')}\n`
    );
    symlinkSync(install.entry, command);

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
  });

  it('records no command directory when a broken .git file puts git\'s outside-every-repository text on a line of its own', () => {
    const repo = gitRepo();
    const install = globalInstall();
    const other = gitRepo();
    const command = path.join(other, 'tools', 'bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(other, 'tools'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    writeFileSync(
      path.join(path.dirname(command), '.git'),
      `gitdir: ${path.join(other, 'nowhere')}\nfatal: not a git repository (or any of the parent directories): .git\n`
    );
    symlinkSync(install.entry, command);

    const result = init(repo, { runtime: { node: install.node, entry: install.entry, command } });

    expect(result.hookRuntime).toMatchObject({ recorded: true, entry: install.entry, commandDir: null });
  });

  it('records no command directory inside the repository, even its own node_modules/.bin (issue 229)', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const install = globalInstall();
    const entry = path.join(repo, 'node_modules', '@vaultcompass', 'conductor', 'dist', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// installed\n');
    const command = path.join(repo, 'node_modules', '.bin', 'conductor');
    mkdirSync(path.dirname(command), { recursive: true });
    chmodSync(path.join(repo, 'node_modules'), 0o755);
    chmodSync(path.dirname(command), 0o755);
    symlinkSync(entry, command);

    const result = init(repo, { runtime: { node: install.node, entry, command } });

    expect(result.hookRuntime).toMatchObject({
      recorded: true,
      entry: realpathSync(entry),
      bin: realpathSync(path.dirname(command)),
      commandDir: null,
    });
  });

  it('leaves a command directory holding a colon off PATH (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall('b:in');
    const result = init(repo, { runtime: install });
    expect(result.hookRuntime).toMatchObject({ commandDir: path.dirname(install.command) });

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    const seen = /recorded node PATH: (.*)/.exec(run.stderr)?.[1] ?? '';
    expect(seen).not.toContain('b:in');
    expect(seen.split(path.delimiter)[seen.split(path.delimiter).length - 1]).toBe(path.dirname(install.node));
    expect(run.stderr).toContain('dep-guard binary-missing');
    expect(run.status).toBe(2);
  });

  it('puts no empty entry on an empty PATH when it appends the node and command directories (issue 229)', () => {
    const repo = gitRepo();
    const install = globalInstall();
    init(repo, { runtime: install });

    const run = runHook(repo, '');

    expect(/recorded node PATH: (.*)/.exec(run.stderr)?.[1]).toBe(
      [path.dirname(install.node), path.dirname(install.command)].join(path.delimiter)
    );
  });

  it('records nothing into a hook file git could track: husky keeps finding conductor through PATH, and says why', () => {
    const repo = huskyRepo();
    const runtime = recordedRuntime();
    const result = init(repo, { runtime });

    expect(result.ok).toBe(true);
    const hook = readFileSync(path.join(repo, '.husky', 'pre-commit'), 'utf8');
    expect(hook).not.toContain(runtime.node);
    expect(hook).not.toContain(runtime.entry);
    expect(result.hookRuntime?.recorded).toBe(false);
    expect(renderInitHuman(result)).toMatch(/not recorded/);
  });

  it('records nothing from the working tree outside node_modules, which a checkout could change', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    const entry = path.join(repo, 'tools', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// tracked\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'tracked entry'], { cwd: repo });

    const result = init(repo, { runtime: { node: runtime.node, entry } });

    expect(result.hookRuntime?.recorded).toBe(false);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).not.toContain(entry);
  });

  it('records an entry point inside node_modules, the install the hook already searches', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const runtime = recordedRuntime();
    const entry = path.join(repo, 'node_modules', '@vaultcompass', 'conductor', 'dist', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// installed\n');

    const result = init(repo, { runtime: { node: runtime.node, entry } });

    expect(result.hookRuntime?.recorded).toBe(true);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toContain(`conductor_entry='${realpathSync(entry)}'`);
  });

  it('is already installed when the same pair is recorded again, and updates the hook for a moved node', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });

    expect(init(repo, { runtime }).alreadyInstalled).toBe(true);

    const moved = recordedRuntime();
    const again = init(repo, { runtime: moved });
    expect(again.ok).toBe(true);
    expect(again.actions.find((action) => action.path.endsWith('pre-commit'))?.kind).toBe('write');
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain(moved.node);
    // And revert still knows the hook is the umbrella's.
    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it("runs the checkout's own node_modules/.bin/conductor over the recorded pair, as 1.0.0 did", () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });
    shim(
      path.join(repo, 'node_modules', '.bin'),
      'conductor',
      '#!/bin/sh\necho "pinned devDependency ran: $*" >&2\nexit 0\n'
    );

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('pinned devDependency ran: run --staged --stage commit');
    expect(run.stderr).not.toContain('recorded node ran:');
  });

  it('says a recorded node that exists and is not executable is not executable, and fails closed', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    init(repo, { runtime });
    chmodSync(runtime.node, 0o644);

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(1);
    const last = lastLine(run.stderr);
    expect(last).toContain(`the node recorded at init, ${runtime.node}, is not executable`);
    expect(last).not.toMatch(/is gone/);
  });

  it('runs a recorded node in a directory holding a colon by its absolute path, and keeps that directory off PATH', () => {
    const repo = gitRepo();
    const parent = path.join(tempDir(), 'with:colon');
    mkdirSync(parent, { recursive: true });
    const runtime = recordedRuntime(0, parent);
    init(repo, { runtime });

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${runtime.entry} run`);
    const seen = /recorded node PATH: (.*)/.exec(run.stderr)?.[1] ?? '';
    expect(seen).not.toContain('with');
    expect(seen.split(path.delimiter)).not.toContain('');
  });

  /**
   * Issue 239: a colon in a directory the hook puts on PATH splits that
   * entry into two PATH elements, one of them relative, so the current
   * directory can be searched. The node's directory and the command
   * directory already stayed off PATH; the checkout's node_modules/.bin
   * and the recorded install did not.
   */
  /** A committed repository at `<temp>/with:colon/repo`. */
  function repoUnderColon(): string {
    const parent = path.join(tempDir(), 'with:colon');
    mkdirSync(parent, { recursive: true });
    const repo = path.join(parent, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'baseline'], { cwd: repo });
    return repo;
  }

  it('leaves this checkout node_modules/.bin off PATH when the checkout path holds a colon (issue 239)', () => {
    const repo = repoUnderColon();
    const bin = path.join(realpathSync(repo), 'node_modules', '.bin');
    shim(bin, 'conductor', '#!/bin/sh\necho "checkout conductor ran" >&2\nexit 0\n');
    chmodSync(path.dirname(bin), 0o755);
    chmodSync(bin, 0o755);
    init(repo);

    // With no conductor anywhere else, nothing runs and the last line says why.
    const none = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(none.stderr).toContain("this checkout's node_modules/.bin holds a ':'");
    expect(none.stderr).not.toContain('checkout conductor ran');
    expect(lastLine(none.stderr)).toContain("holds a ':'");
    expect(lastLine(none.stderr)).not.toContain('no conductor is in');
    expect(none.status).toBe(1);

    // With a conductor on PATH, that one runs and says the PATH it was
    // given: the checkout's directory is not on it, whole or split at the
    // colon, and no element is relative, which the half after the colon
    // would be.
    const onPath = shimDirWithGit();
    shim(onPath, 'conductor', '#!/bin/sh\necho "conductor on PATH saw PATH: $PATH" >&2\nexit 0\n');
    const run = runHook(repo, pathLedBy(onPath));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain("this checkout's node_modules/.bin holds a ':'");
    expect(run.stderr).not.toContain('checkout conductor ran');
    const seen = /conductor on PATH saw PATH: (.*)/.exec(run.stderr)?.[1];
    expect(seen).toBeDefined();
    const elements = (seen ?? '').split(path.delimiter);
    expect(elements).toEqual(pathLedBy(onPath).split(path.delimiter));
    expect(elements.filter((element) => !path.isAbsolute(element))).toEqual([]);
    expect(seen).not.toContain('node_modules');
  });

  it('gives the usual not-found advice when the checkout path holds a colon and the checkout has no node_modules (issue 239)', () => {
    const repo = repoUnderColon();
    init(repo);

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(1);
    const last = lastLine(run.stderr);
    expect(last).toContain(`no conductor is in ${path.join(realpathSync(repo), 'node_modules', '.bin')} (this checkout has no node_modules)`);
    expect(last).toContain('install @vaultcompass/conductor');
    expect(last).toContain("'conductor init --revert'");
    expect(run.stderr).not.toContain("holds a ':'");
  });

  it('leaves a recorded install holding a colon off PATH (issue 239)', () => {
    const repo = gitRepo();
    const parent = path.join(tempDir(), 'with:colon');
    mkdirSync(parent, { recursive: true });
    const bin = path.join(realpathSync(parent), 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    chmodSync(path.dirname(bin), 0o755);
    chmodSync(bin, 0o755);
    const runtime = recordedRuntime();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      renderHook({
        node: runtime.node,
        entry: runtime.entry,
        bin,
        commandDir: null,
        privateGid: expectedPrivateGid(),
      })
    );
    chmodSync(hook, 0o755);

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.stderr).toContain(`the install recorded at init, ${bin}, holds a ':'`);
    expect(run.stderr).toContain('recorded node ran');
    const seen = /recorded node PATH: (.*)/.exec(run.stderr)?.[1] ?? '';
    expect(seen.split(path.delimiter)).not.toContain(bin);
    expect(run.status).toBe(0);
  });

  it.each([127, 126])('says on the recorded branch that the recorded node could not start it, exit %d', (code) => {
    const repo = gitRepo();
    const runtime = recordedRuntime(code);
    init(repo, { runtime });

    const run = runHook(repo, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(code);
    const last = lastLine(run.stderr);
    expect(last).toMatch(new RegExp(`^conductor: conductor itself could not start \\(exit status ${code}\\)`));
    expect(last).toContain(`the node recorded at init, ${runtime.node}, could not start ${runtime.entry}`);
    expect(last).toMatch(/conductor init --hook/);
    expect(last).not.toMatch(/\. /);
  });

  it.each([
    ['a relative node', () => ({ node: 'bin/node', entry: recordedRuntime().entry })],
    ['a node that does not exist', () => ({ node: path.join(tempDir(), 'no-such-node'), entry: recordedRuntime().entry })],
    [
      'an entry with a control character, which exists',
      () => {
        const runtime = recordedRuntime();
        const entry = path.join(path.dirname(runtime.entry), 'cli\u0001.js');
        writeFileSync(entry, '//\n');
        return { node: runtime.node, entry };
      },
    ],
  ])('records nothing for %s', (_label, make) => {
    const repo = gitRepo();
    const result = init(repo, { runtime: make() });

    expect(result.ok).toBe(true);
    expect(result.hookRuntime?.recorded).toBe(false);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain("conductor_node=''");
  });

  // Review finding 1: the check and the record must be the same path. A
  // tracked symbolic link that points outside at init could point into the
  // working tree on another branch.
  it('records the resolved path behind a symbolic link, never the link itself', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    symlinkSync(path.dirname(runtime.entry), path.join(repo, 'tools'));
    execFileSync('git', ['add', 'tools'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'tracked link'], { cwd: repo });

    const result = init(repo, { runtime: { node: runtime.node, entry: path.join(repo, 'tools', 'cli.js') } });

    expect(result.hookRuntime).toEqual({
      recorded: true,
      node: runtime.node,
      entry: runtime.entry,
      bin: null,
      commandDir: null,
      privateGid: expectedPrivateGid(),
    });
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toContain(`conductor_entry='${runtime.entry}'`);
    expect(hook).not.toContain(path.join(repo, 'tools'));
  });

  // Review finding 2: a hooks directory or hook file linked into the working
  // tree is a file that can be committed.
  it('records nothing when .git/hooks is a link into the working tree', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'githooks'));
    rmSync(path.join(repo, '.git', 'hooks'), { recursive: true, force: true });
    symlinkSync(path.join('..', 'githooks'), path.join(repo, '.git', 'hooks'));
    const runtime = recordedRuntime();

    const result = init(repo, { runtime });

    expect(result.hookRuntime?.recorded).toBe(false);
    const written = readFileSync(path.join(repo, 'githooks', 'pre-commit'), 'utf8');
    expect(written).not.toContain(runtime.node);
    expect(written).toContain("conductor_node=''");
  });

  it('records nothing when the hook file is a link into the working tree', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'scripts'));
    writeFileSync(path.join(repo, 'scripts', 'pre-commit'), '');
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    symlinkSync(path.join('..', '..', 'scripts', 'pre-commit'), path.join(repo, '.git', 'hooks', 'pre-commit'));
    const runtime = recordedRuntime();

    const result = init(repo, { runtime });

    expect(result.hookRuntime?.recorded).toBe(false);
    expect(readFileSync(path.join(repo, 'scripts', 'pre-commit'), 'utf8')).not.toContain(runtime.node);
  });

  it('records nothing into a core.hooksPath in the working tree', () => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });
    const runtime = recordedRuntime();

    const result = init(repo, { runtime });

    expect(result.hookRuntime?.recorded).toBe(false);
    expect(readFileSync(path.join(repo, 'githooks', 'pre-commit'), 'utf8')).not.toContain(runtime.node);
  });

  // Security review: a name that merely starts with two dots is inside.
  it('treats a ..name directory in the working tree as inside it, and records nothing from there', () => {
    const repo = gitRepo();
    const runtime = recordedRuntime();
    const entry = path.join(repo, '..cache', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '//\n');

    const result = init(repo, { runtime: { node: runtime.node, entry } });

    expect(result.hookRuntime?.recorded).toBe(false);
  });

  // Review finding 3: the manifest gone (git clean -fdx removes .guardrails)
  // and the node moved is still conductor's own unedited hook.
  it('updates its own hook for a moved node when the manifest is gone, rather than calling it edited', () => {
    const repo = gitRepo();
    init(repo, { runtime: recordedRuntime() });
    rmSync(path.join(repo, '.guardrails'), { recursive: true, force: true });
    const moved = recordedRuntime();

    const result = init(repo, { runtime: moved });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.kind).toBe('write');
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain(moved.node);
  });

  it('still refuses a hook of the current shape somebody edited, with the manifest gone', () => {
    const repo = gitRepo();
    init(repo, { runtime: recordedRuntime() });
    rmSync(path.join(repo, '.guardrails'), { recursive: true, force: true });
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}echo edited\n`);

    const result = init(repo, { runtime: recordedRuntime() });

    expect(result.conflicts[0]?.reason).toBe('changed-since-init');
  });

  // Issue 269: the recorded private gid is a decimal with no leading zero,
  // the only form init writes. Any other value on that line is an edit, so
  // the hook is not updated in place; a plain gid is conductor's own hook.
  it.each([
    ['a gid with a leading zero', '080', 'changed-since-init'],
    ['gid 0', '0', 'changed-since-init'],
    ['a value that is not a number', '80x', 'changed-since-init'],
    ['a plain gid', '80', undefined],
  ] as const)('reads a current hook whose recorded private gid is %s as edited or not, with the manifest gone (issue 269)', (_label, gid, reason) => {
    const repo = gitRepo();
    init(repo, { runtime: recordedRuntime() });
    rmSync(path.join(repo, '.guardrails'), { recursive: true, force: true });
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const before = readFileSync(hookPath, 'utf8');
    const edited = before.replace(/^conductor_private_gid='[^']*'$/m, `conductor_private_gid='${gid}'`);
    expect(edited).toContain(`conductor_private_gid='${gid}'`);
    writeFileSync(hookPath, edited);

    const result = init(repo, { runtime: recordedRuntime() });

    expect(result.conflicts[0]?.reason).toBe(reason);
  });

  // Review round 2, finding 1: realpathSync keeps the case a path was typed
  // in, git's root is canonical, so on a case-insensitive file system a
  // case-variant spelling of an in-tree file read as outside the tree.
  const caseInsensitive = ((): boolean => {
    const probe = mkdtempSync(path.join(os.tmpdir(), 'conductor-CaseProbe-'));
    try {
      return existsSync(probe.toLowerCase()) && probe !== probe.toLowerCase();
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  })();
  (caseInsensitive ? it : it.skip)(
    `records nothing for an in-tree file spelled in another case${
      caseInsensitive ? '' : ' (skipped: this file system is case-sensitive)'
    }`,
    () => {
      const repo = gitRepo();
      const runtime = recordedRuntime();
      const entry = path.join(repo, 'tools', 'cli.js');
      mkdirSync(path.dirname(entry), { recursive: true });
      writeFileSync(entry, '//\n');
      const variant = path.join(path.dirname(repo), path.basename(repo).toUpperCase(), 'tools', 'cli.js');
      expect(existsSync(variant)).toBe(true);

      const result = init(repo, { runtime: { node: runtime.node, entry: variant } });

      expect(result.hookRuntime?.recorded).toBe(false);
      expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain("conductor_entry=''");
    }
  );

  // Review round 2, finding 2: a git directory inside the working tree under
  // a name other than .git (a bare "dotfiles" repository used through
  // GIT_DIR) is a directory git will happily track files from. Set up here
  // through a .git FILE naming that directory, the same layout as far as
  // git is concerned, because a GIT_DIR set in a test does not reach the
  // git processes init starts.
  it('records nothing when the git directory sits in the working tree under another name', () => {
    const dir = realpathSync(tempDir());
    execFileSync('git', ['init', '--quiet', '--bare', '.dotfiles'], { cwd: dir });
    const gitDir = path.join(dir, '.dotfiles');
    execFileSync('git', ['--git-dir', gitDir, 'config', 'core.bare', 'false'], { cwd: dir });
    writeFileSync(path.join(dir, '.git'), 'gitdir: .dotfiles\n');
    expect(execFileSync('git', ['rev-parse', '--git-dir'], { cwd: dir, encoding: 'utf8' }).trim()).toMatch(/\.dotfiles$/);
    const runtime = recordedRuntime();

    const result = init(dir, { runtime });

    expect(result.hookRuntime?.recorded).toBe(false);
    const hook = readFileSync(path.join(gitDir, 'hooks', 'pre-commit'), 'utf8');
    expect(hook).not.toContain(runtime.node);
    // And git really would track it: that is the whole point. git refuses
    // only a directory NAMED .git, so this add stages the hook, and what it
    // stages is the hook with nothing recorded in it.
    const staged = () => execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' });
    expect(staged()).toBe('');
    const add = spawnSync('git', ['add', '.dotfiles/hooks/pre-commit'], { cwd: dir, encoding: 'utf8' });
    expect(add.status).toBe(0);
    expect(staged()).toBe('.dotfiles/hooks/pre-commit\n');
    expect(execFileSync('git', ['show', ':.dotfiles/hooks/pre-commit'], { cwd: dir, encoding: 'utf8' })).toBe(hook);
  });

  // Review round 2, finding 3: a hard link is invisible to realpath, and the
  // write goes into the existing inode, which may be a tracked file.
  it('records nothing into a hook file with more than one link, and says why', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'scripts'));
    const tracked = path.join(repo, 'scripts', 'pre-commit');
    writeFileSync(tracked, renderHook(null));
    execFileSync('git', ['add', 'scripts/pre-commit'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'tracked hook copy'], { cwd: repo });
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    linkSync(tracked, path.join(repo, '.git', 'hooks', 'pre-commit'));
    const runtime = recordedRuntime();

    const result = init(repo, { runtime });

    expect(result.hookRuntime?.recorded).toBe(false);
    expect(renderInitHuman(result)).toMatch(/hard link/);
    expect(readFileSync(tracked, 'utf8')).not.toContain(runtime.node);
  });

  // Review round 2, finding 6: a colon in the recorded node's directory keeps
  // it off PATH, so "re-run init" cannot fix an env-node shim with no node.
  it('names the real fix when a checkout shim cannot start because the recorded node cannot go on PATH', () => {
    const repo = gitRepo();
    const parent = path.join(tempDir(), 'with:colon');
    mkdirSync(parent, { recursive: true });
    const runtime = recordedRuntime(0, parent);
    init(repo, { runtime });
    // A checkout shim that needs a node on PATH. The hook's PATH is git's
    // directory alone, so the only node it could find is the recorded one.
    const checkoutShim = (target: string) =>
      shim(path.join(target, 'node_modules', '.bin'), 'conductor', '#!/usr/bin/env node\n');
    checkoutShim(repo);

    // The same, with the recorded node in a directory with no colon: the hook
    // appends that directory to PATH, env finds the recorded node there, and
    // the commit is checked, so the 127 below comes from the colon alone.
    const control = gitRepo();
    init(control, { runtime: recordedRuntime() });
    checkoutShim(control);
    const controlRun = runHook(control, shimDirWithGit());
    expect(controlRun.status).toBe(0);
    expect(controlRun.stderr).toContain(
      `recorded node ran: ${path.join(realpathSync(control), 'node_modules', '.bin', 'conductor')} run`
    );

    // The checkout shim wins over the recorded pair, the colon keeps the
    // recorded node's directory off PATH, so env finds no node and exits 127.
    const run = runHook(repo, shimDirWithGit());

    expect(run.status).toBe(127);
    expect(run.stderr).toMatch(/env: .*node/);
    expect(run.stderr).not.toContain('recorded node ran:');
    const last = lastLine(run.stderr);
    expect(last).toMatch(/^conductor: conductor itself could not start \(exit status 127\)/);
    expect(last).toContain(runtime.node);
    expect(last).toMatch(/put a node on the PATH of the shell that runs git/);
    expect(last).not.toMatch(/no longer needs PATH/);
    expect(last).not.toMatch(/\. /);
  });

  it('runs the pair the real CLI recorded, with the real node and dist/cli.js, from a shell with no node on PATH', () => {
    const repo = gitRepo();
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
    // A copy of this node in a directory the test user owns: the hook does
    // not use a node under a world-writable directory without the sticky
    // bit (issue 242), which is where a hosted runner's tool cache keeps it.
    const node = privateNode();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    const initOn = (pathValue: string) =>
      spawnSync(node, [cli, 'init', '--hook'], { cwd: repo, encoding: 'utf8', env: childEnv(pathValue) });

    // No gate on that PATH: every gate would be enabled: false, and each
    // commit would land with nothing checked, so there is no hook.
    const refused = initOn(pathLedBy(shimDirWithGit()));
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('(no-commit-stage-gate)');
    expect(existsSync(hook)).toBe(false);

    rmSync(path.join(repo, POLICY_FILE_NAME));
    const bin = shimDirWithGit();
    stubGate(bin, 'dep-guard', { stdout: CLEAN_DEP_GUARD });
    stubGate(bin, 'vault-guard', { stdout: CLEAN_VAULT_GUARD });
    const installed = initOn(pathLedBy(bin));
    expect(installed.status).toBe(0);
    expect(readFileSync(hook, 'utf8')).toContain(`conductor_node='${node}'`);
    stage(repo);

    const commit = commitWith(repo, pathLedBy(bin));

    const output = `${commit.stdout}${commit.stderr}`;
    expect(output).not.toMatch(/command not found|could not start/);
    expect(output).not.toMatch(/^conductor: the node recorded at init/m);
    // The real conductor, run through the recorded pair, ran both gates.
    expect(output).toMatch(/^conductor: .*dep-guard/m);
    expect(output).toMatch(/^conductor: .*vault-guard/m);
    expect(output).not.toMatch(/no gate ran|checked by no gate/);
    expect(commit.status).toBe(0);
    expect(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('issue 215');
  });

  it('is recorded by the real CLI: the directory of the conductor link it was started through (issue 229)', () => {
    const repo = gitRepo();
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
    const binDir = path.join(realpathSync(tempDir()), 'bin');
    mkdirSync(binDir);
    chmodSync(binDir, 0o755);
    symlinkSync(realpathSync(cli), path.join(binDir, 'conductor'));

    // A node the test user owns: init does not record a node under a
    // directory writable by everyone without the sticky bit (issue 255),
    // which is where a hosted runner's tool cache keeps this one.
    const run = spawnSync(privateNode(), [path.join(binDir, 'conductor'), 'init', '--hook', '--json'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv([commitGatesDir(), pathLedBy(shimDirWithGit())].join(path.delimiter)),
    });

    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).hookRuntime).toMatchObject({
      recorded: true,
      entry: realpathSync(cli),
      commandDir: binDir,
    });
  });

  it('is recorded by the real CLI: the node that ran init, and the entry point it ran', () => {
    const repo = gitRepo();
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');

    // A node the test user owns, as above (issue 255).
    const node = privateNode();
    const run = spawnSync(node, [cli, 'init', '--hook'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv([commitGatesDir(), pathLedBy(shimDirWithGit())].join(path.delimiter)),
    });

    expect(run.status).toBe(0);
    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    // Resolved through links, and the entry is the CLI module itself.
    expect(hook).toContain(`conductor_node='${realpathSync(node)}'`);
    expect(hook).toContain(`conductor_entry='${realpathSync(cli)}'`);
  });
});

/**
 * Issue 215, item 2: with nothing recorded, the hook's last line is one
 * sentence saying it could not run, why, and the fix, naming the place it
 * looked.
 */
describe('the last line of a hook that could not find conductor (issue 215)', () => {
  it('names the node_modules/.bin it searched and the fix, in one sentence', () => {
    const repo = gitRepo();
    init(repo);

    const run = spawnSync(path.join(repo, '.git', 'hooks', 'pre-commit'), [], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });

    expect(run.status).toBe(1);
    const lines = run.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    const last = lines[0] ?? '';
    expect(last).toMatch(/^conductor: command not found, so this commit was NOT checked by any guardrail gate: /);
    expect(last).toContain(path.join(realpathSync(repo), 'node_modules', '.bin'));
    expect(last).toMatch(/conductor init --hook/);
    expect(last).toMatch(/conductor init --revert/);
    expect(last).not.toMatch(/\. /);
  });
});

/**
 * The hooks already installed in real repositories, upgraded in place.
 *
 * Changing the hook body makes every hook a previous conductor wrote into
 * one "from an older conductor". The upgrade path decides that by digest, so
 * this is a test of the REAL previous body rather than a synthetic stand-in:
 * the fixture is byte for byte what v0.2 wrote into those repositories.
 */
describe('re-init over the hook body v0.2 actually shipped', () => {
  const V02_HOOK = readFileSync(
    path.join(HOOK_FIXTURES, 'conductor-0.2.0-pre-commit.sh'),
    'utf8'
  );

  function repoRunningTheOldBody(): string {
    const repo = gitRepo();
    init(repo);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hookPath, V02_HOOK);

    const manifest = JSON.parse(
      readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')
    ) as { files: Array<{ path: string; sha256: string; kind: string }> };
    for (const file of manifest.files) {
      if (file.kind === 'hook') {
        file.sha256 = createHash('sha256').update(V02_HOOK).digest('hex');
      }
    }
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
    return repo;
  }

  it('is the previous body, not the current one', () => {
    // The guard on the whole block. If this fixture ever drifts into being
    // what init writes today, every assertion below passes for the wrong
    // reason.
    const repo = gitRepo();
    init(repo);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).not.toBe(
      V02_HOOK
    );
    expect(V02_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
  });

  it('reports the update rather than refusing it as a hand-edited hook', () => {
    const repo = repoRunningTheOldBody();

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(
      /older conductor/
    );
  });

  it('leaves the new message in place of the old one', () => {
    const repo = repoRunningTheOldBody();
    init(repo);

    const hook = readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(hook).toMatch(/a gate blocked this commit/);
    expect(hook).not.toMatch(/no-verify/);
  });
});

/**
 * The managers whose hook TEXT lives in package.json.
 *
 * simple-git-hooks and yorkie both generate .git/hooks/pre-commit from a
 * key in package.json and rewrite it on every install, and neither has a
 * tracked file the umbrella could write instead. Two of the eight public
 * repositories the dogfood run covered are wired this way, and both would
 * have lost the umbrella hook at the next install while the manifest went
 * on recording it as installed.
 *
 * The package.json key is the signal that matters, because it is there
 * BEFORE any install has run: a fresh clone has no generated hook to read,
 * and that is exactly the state somebody runs init in.
 */
/**
 * The hook body 1.0.0 shipped, byte for byte (issue 215 review). With the
 * manifest gone (a git clean removes .guardrails) the digest of a known
 * released body is what tells an unedited old hook from an edited one.
 */
describe('re-init over the hook body 1.0.0 actually shipped', () => {
  const V100_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.0.0-pre-commit.sh'), 'utf8');

  it('is the previous body, not the current one, and carries the marker', () => {
    const repo = gitRepo();
    init(repo);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).not.toBe(V100_HOOK);
    expect(V100_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(createHash('sha256').update(V100_HOOK).digest('hex')).toBe(
      'bfedf3019c3b067ed6af3e1d6c6047595676263c3a76f0ae5a0c444b50922916'
    );
  });

  it('updates a 1.0.0 hook with no manifest at all, rather than refusing it as edited', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), V100_HOOK);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).not.toBe(V100_HOOK);
  });

  it('still refuses a 1.0.0 hook somebody edited, with no manifest', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), `${V100_HOOK}echo edited\n`);

    expect(init(repo).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * Issue 229: whose directory the hook may put on PATH. Judged on owner,
 * group and mode alone, so the table runs the same on every machine.
 */
describe('commandDirTrusted, the owner and mode rule for a recorded command directory', () => {
  const me = 501;
  const root755 = { uid: 0, gid: 0, mode: 0o40755 };
  const mine755 = { uid: me, gid: 20, mode: 0o40755 };
  it.each([
    ['refuses a world-writable directory, even owned by root and sticky', [{ uid: 0, gid: 0, mode: 0o41777 }, root755], 'linux', false],
    ['allows a group-writable directory whose group is gid 0 on darwin', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'darwin', true],
    ['refuses a group-writable directory whose group is gid 0 on linux', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'linux', false],
    ['allows a group-writable directory whose group is gid 80 (admin) on darwin', [{ uid: me, gid: 80, mode: 0o40775 }, root755], 'darwin', true],
    ['refuses a group-writable directory whose group is gid 80 on linux', [{ uid: me, gid: 80, mode: 0o40775 }, root755], 'linux', false],
    ['refuses a group-writable directory with any other group', [{ uid: me, gid: 1000, mode: 0o40775 }, root755], 'darwin', false],
    ['refuses a directory owned by neither the user nor root', [{ uid: 1002, gid: 20, mode: 0o40755 }, root755], 'darwin', false],
    ['allows a plain 755 directory owned by the user', [mine755, root755], 'linux', true],
    ['allows a plain 755 directory owned by root', [root755], 'linux', true],
    ['allows a sticky world-writable ancestor such as /tmp', [mine755, { uid: 0, gid: 0, mode: 0o41777 }, root755], 'linux', true],
    ['refuses a world-writable ancestor without the sticky bit', [mine755, { uid: 0, gid: 0, mode: 0o40777 }, root755], 'linux', false],
    ['refuses a group-writable ancestor on linux', [mine755, { uid: 0, gid: 0, mode: 0o40775 }, root755], 'linux', false],
    ['allows a group-writable admin ancestor on darwin', [mine755, { uid: me, gid: 80, mode: 0o40775 }, root755], 'darwin', true],
    ['refuses an ancestor owned by another user', [mine755, { uid: 1002, gid: 20, mode: 0o40755 }, root755], 'linux', false],
    ['refuses an empty chain', [], 'linux', false],
  ] as const)('%s', (_label, chain, platform, expected) => {
    expect(commandDirTrusted(chain, { uid: me, platform })).toBe(expected);
  });

  it('skips the owner test where there is no uid, and still refuses a world-writable directory', () => {
    expect(commandDirTrusted([{ uid: 1002, gid: 0, mode: 0o40755 }], { uid: undefined, platform: 'win32' })).toBe(true);
    expect(commandDirTrusted([{ uid: 0, gid: 0, mode: 0o40777 }], { uid: undefined, platform: 'win32' })).toBe(false);
  });

  // Issue 247: group write on linux for the group proved to be the user's
  // private group, and for nothing else.
  const privateGid = 1000;
  const mineGroupWritable = { uid: me, gid: privateGid, mode: 0o40775 };
  const homeGroupWritable = { uid: me, gid: privateGid, mode: 0o42775 };
  it.each([
    ['allows the directory group-writable by the private group on linux', [mineGroupWritable, root755], 'linux', true],
    ['allows an ancestor group-writable by the private group on linux', [mine755, homeGroupWritable, root755], 'linux', true],
    ['allows the directory and an ancestor both group-writable by the private group on linux', [mineGroupWritable, homeGroupWritable, root755], 'linux', true],
    ['refuses a group-writable directory with a different gid on linux', [{ uid: me, gid: 1001, mode: 0o40775 }, root755], 'linux', false],
    ['refuses a group-writable ancestor with a different gid on linux', [mine755, { uid: me, gid: 1001, mode: 0o40775 }, root755], 'linux', false],
    ['refuses a group-writable directory with gid 0 on linux', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'linux', false],
    ['refuses a world-writable directory even with the private group', [{ uid: me, gid: privateGid, mode: 0o40777 }, root755], 'linux', false],
    ['refuses a world-writable ancestor without the sticky bit even with the private group', [mine755, { uid: me, gid: privateGid, mode: 0o40777 }, root755], 'linux', false],
    ['refuses the private group directory owned by another user', [{ uid: 1002, gid: privateGid, mode: 0o40775 }, root755], 'linux', false],
    ['does not extend the private group to darwin', [mineGroupWritable, root755], 'darwin', false],
    ['does not extend the private group to any other platform', [mineGroupWritable, root755], 'freebsd', false],
  ] as const)('%s (issue 247)', (_label, chain, platform, expected) => {
    expect(commandDirTrusted(chain, { uid: me, platform, privateGid })).toBe(expected);
  });

  it('refuses group write for gid 0 on linux even if it were given as the private group (issue 247)', () => {
    expect(commandDirTrusted([{ uid: 0, gid: 0, mode: 0o40775 }, root755], { uid: 0, platform: 'linux', privateGid: 0 })).toBe(false);
  });

  it('keeps the darwin gid 0 and gid 80 rule whatever the private group (issue 247)', () => {
    expect(commandDirTrusted([{ uid: me, gid: 80, mode: 0o40775 }, root755], { uid: me, platform: 'darwin', privateGid })).toBe(true);
    expect(commandDirTrusted([{ uid: me, gid: 0, mode: 0o40775 }, root755], { uid: me, platform: 'darwin', privateGid })).toBe(true);
    expect(commandDirTrusted([{ uid: me, gid: 20, mode: 0o40775 }, root755], { uid: me, platform: 'darwin', privateGid: 20 })).toBe(false);
  });

  // With no private group the verdicts are written out, not derived, so a
  // change to the rule for the no-proof case shows here.
  it.each([
    ['linux, the private-gid layout, no proof', [mineGroupWritable, root755], 'linux', false],
    ['linux, a group-writable ancestor, no proof', [mine755, homeGroupWritable, root755], 'linux', false],
    ['linux, a sticky world-writable ancestor', [mine755, { uid: 0, gid: 0, mode: 0o41777 }, root755], 'linux', true],
    ['linux, a sticky group-writable ancestor with any gid', [mine755, { uid: 0, gid: 4242, mode: 0o41775 }, root755], 'linux', true],
    ['linux, gid 0 group-writable', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'linux', false],
    ['linux, gid 80 group-writable', [{ uid: me, gid: 80, mode: 0o40775 }, root755], 'linux', false],
    ['darwin, gid 0 group-writable', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'darwin', true],
    ['darwin, gid 80 group-writable', [{ uid: me, gid: 80, mode: 0o40775 }, root755], 'darwin', true],
    ['darwin, gid 20 group-writable', [{ uid: me, gid: 20, mode: 0o40775 }, root755], 'darwin', false],
    ['linux, world-writable directory', [{ uid: me, gid: 20, mode: 0o40777 }, root755], 'linux', false],
    ['linux, world-writable sticky directory itself', [{ uid: 0, gid: 0, mode: 0o41777 }, root755], 'linux', false],
    ['linux, another owner', [{ uid: 1002, gid: 20, mode: 0o40755 }, root755], 'linux', false],
    ['linux, another owner above a writable directory', [{ uid: me, gid: 20, mode: 0o40777 }, { uid: 1002, gid: 20, mode: 0o40755 }, root755], 'linux', false],
    ['linux, plain 755 chain', [mine755, root755], 'linux', true],
    ['linux, empty chain', [], 'linux', false],
    ['darwin, empty chain', [], 'darwin', false],
  ] as const)('with no private group proved: %s (issue 247)', (_label, chain, platform, expected) => {
    expect(commandDirTrusted(chain, { uid: me, platform, privateGid: undefined })).toBe(expected);
    expect(commandDirTrusted(chain, { uid: me, platform })).toBe(expected);
  });

  it('refuses an owner at a higher index than a writable entry, whatever the private group (issue 247)', () => {
    const chain = [mineGroupWritable, { uid: 1002, gid: privateGid, mode: 0o40755 }, root755];
    expect(commandDirTrusted(chain, { uid: me, platform: 'linux', privateGid })).toBe(false);
    expect(commandDirRefusal('/opt/a/bin', chain, { uid: me, platform: 'linux' })).toBeNull();
    expect(privateGroupCouldHelp(chain, { uid: me, platform: 'linux' }, privateGid)).toBe(false);
  });
});

/**
 * Issue 247: the private group is proved from getent output, parsed here
 * from strings so every case runs on any machine.
 */
describe('privateGroupFromGetent, proving the user private group from getent output', () => {
  const user = { uid: 1000, gid: 1000, username: 'alice' };
  const groupByGid = 'alice:x:1000:\n';
  const groups = 'root:x:0:\nsudo:x:27:alice\nalice:x:1000:\nbob:x:1001:\n';
  const passwd = [
    'root:x:0:0:root:/root:/bin/bash',
    'alice:x:1000:1000:Alice:/home/alice:/bin/bash',
    'bob:x:1001:1001:Bob:/home/bob:/bin/bash',
    '',
  ].join('\n');
  const good = { groupByGid, groups, passwd };

  it('proves a private group: one group of that name and gid, no other member, no other account with it', () => {
    expect(privateGroupFromGetent(user, good)).toBe(1000);
  });

  it('accepts the username itself listed as the only member, and output with no final newline', () => {
    expect(
      privateGroupFromGetent(user, {
        groupByGid: 'alice:x:1000:alice',
        groups: groups.replace('alice:x:1000:\n', 'alice:x:1000:alice\n'),
        passwd: passwd.trimEnd(),
      })
    ).toBe(1000);
  });

  it.each([
    ['the group has another member', { groupByGid: 'alice:x:1000:alice,bob\n' }],
    ['the group has another member only', { groupByGid: 'alice:x:1000:bob\n' }],
    ['the group name is not the username', { groupByGid: 'users:x:1000:\n' }],
    ['the group line has another gid', { groupByGid: 'alice:x:1001:\n' }],
    ['the lookup by gid gives two lines', { groupByGid: 'alice:x:1000:\nalice:x:1000:\n' }],
    ['the lookup by gid has an extra blank line', { groupByGid: 'alice:x:1000:\n\n' }],
    ['the group line has too few fields', { groupByGid: 'alice:x:1000\n' }],
    ['the group line has too many fields', { groupByGid: 'alice:x:1000::\n' }],
    ['the group gid is not a number', { groupByGid: 'alice:x:10a0:\n' }],
    ['the lookup by gid is empty', { groupByGid: '' }],
    ['a second group name shares the gid', { groups: `${groups}devs:x:1000:bob\n` }],
    ['the group list lacks the private group', { groups: 'root:x:0:\nbob:x:1001:\n' }],
    ['the group list has a malformed line', { groups: `${groups}broken line\n` }],
    ['the group list is empty', { groups: '' }],
    ['another account has the gid as its primary group', { passwd: `${passwd}carol:x:1002:1000:Carol:/home/carol:/bin/sh\n` }],
    ['the account list lacks the user', { passwd: 'root:x:0:0:root:/root:/bin/bash\n' }],
    ['the account list has a malformed line', { passwd: `${passwd}carol:x:1002\n` }],
    ['an account has a primary gid that is not a number', { passwd: `${passwd}carol:x:1002:abc:Carol:/home/carol:/bin/sh\n` }],
    ['the account list is empty', { passwd: '' }],
    ['another uid has the gid as its primary group under the user name', { passwd: `${passwd}alice:x:5000:1000:Alias:/home/a:/bin/sh\n` }],
    ['the only account with the gid has the user name and another uid', { passwd: passwd.replace('alice:x:1000:1000', 'alice:x:7777:1000') }],
    ['a second line for the same account has the gid', { passwd: `${passwd}alice:x:1000:1000:Alice:/home/alice:/bin/bash\n` }],
    ['another name with the same uid has the gid', { passwd: `${passwd}alias:x:1000:1000:Alias:/home/alice:/bin/sh\n` }],
    ['the group by gid shows a password hash', { groupByGid: 'alice:$6$salt$hash:1000:\n' }],
    ['the group list shows a password hash', { groups: groups.replace('alice:x:1000:', 'alice:$6$salt$hash:1000:') }],
    ['the group by gid ends its line with CRLF', { groupByGid: 'alice:x:1000:\r\n' }],
    ['the group list has CRLF line ends', { groups: groups.replace(/\n/g, '\r\n') }],
    ['the account list has CRLF line ends', { passwd: passwd.replace(/\n/g, '\r\n') }],
    ['the member list has a trailing comma', { groupByGid: 'alice:x:1000:alice,\n' }],
    ['the member list has a doubled comma', { groupByGid: 'alice:x:1000:alice,,alice\n' }],
  ] as const)('proves nothing when %s', (_label, change) => {
    expect(privateGroupFromGetent(user, { ...good, ...change })).toBeUndefined();
  });

  it.each(['x', '*', '!', ''])('accepts the group password field %j (issue 247)', (field) => {
    expect(
      privateGroupFromGetent(user, {
        groupByGid: `alice:${field}:1000:\n`,
        groups: groups.replace('alice:x:1000:', `alice:${field}:1000:`),
        passwd,
      })
    ).toBe(1000);
  });

  it('proves nothing for gid 0, a username that is not a plain name, or an empty username', () => {
    expect(
      privateGroupFromGetent({ uid: 0, gid: 0, username: 'root' }, { groupByGid: 'root:x:0:\n', groups: 'root:x:0:\n', passwd: 'root:x:0:0:root:/root:/bin/sh\n' })
    ).toBeUndefined();
    expect(privateGroupFromGetent({ uid: 1000, gid: 1000, username: 'al:ice' }, good)).toBeUndefined();
    expect(privateGroupFromGetent({ uid: 1000, gid: 1000, username: '' }, good)).toBeUndefined();
  });

  it('proves nothing when the uid given is not the uid of the account line (issue 247)', () => {
    expect(privateGroupFromGetent({ uid: 1001, gid: 1000, username: 'alice' }, good)).toBeUndefined();
  });
});

/**
 * Issue 247: what init says when the owner and mode rule refuses a command
 * directory for write, judged on stats alone.
 */
describe('commandDirRefusal and privateGroupCouldHelp, on stats', () => {
  const me = 1000;
  const root755 = { uid: 0, gid: 0, mode: 0o40755 };
  const mine755 = { uid: me, gid: me, mode: 0o40755 };
  const linux = { uid: me, platform: 'linux' } as const;

  it('names the directory itself, owned by the user, as yours', () => {
    expect(commandDirRefusal('/opt/p/bin', [{ uid: me, gid: me, mode: 0o40775 }, mine755, root755], linux)).toEqual({
      writable: '/opt/p/bin',
      owner: 'you',
    });
  });

  it('names a root-owned group-writable directory, as /usr/local/bin root:staff 2775 is, as root', () => {
    expect(commandDirRefusal('/usr/local/bin', [{ uid: 0, gid: 50, mode: 0o42775 }, root755, root755, root755], linux)).toEqual({
      writable: '/usr/local/bin',
      owner: 'root',
    });
  });

  it('names a sticky world-writable directory that is the command directory itself, as /tmp is, as root', () => {
    expect(commandDirRefusal('/tmp', [{ uid: 0, gid: 0, mode: 0o41777 }, root755], linux)).toEqual({
      writable: '/tmp',
      owner: 'root',
    });
  });

  it('names a root-owned writable ancestor before a nearer one of the user', () => {
    expect(
      commandDirRefusal('/opt/p/bin', [{ uid: me, gid: me, mode: 0o40775 }, { uid: 0, gid: 50, mode: 0o42775 }, root755, root755], linux)
    ).toEqual({ writable: '/opt/p', owner: 'root' });
  });

  it('names the nearest of several writable entries of the user', () => {
    expect(
      commandDirRefusal('/opt/p/bin', [mine755, { uid: me, gid: me, mode: 0o40775 }, { uid: me, gid: me, mode: 0o40777 }, root755], linux)
    ).toEqual({ writable: '/opt/p', owner: 'you' });
  });

  it('says nothing for a chain it trusts, an owner refusal anywhere, an empty chain, or no uid', () => {
    expect(commandDirRefusal('/opt/p/bin', [mine755, root755], linux)).toBeNull();
    expect(commandDirRefusal('/opt/p/bin', [{ uid: me, gid: me, mode: 0o40775 }, { uid: 1002, gid: 20, mode: 0o40755 }, root755], linux)).toBeNull();
    expect(commandDirRefusal('/opt/p/bin', [], linux)).toBeNull();
    expect(commandDirRefusal('/opt/p/bin', [{ uid: me, gid: me, mode: 0o40777 }, root755], { uid: undefined, platform: 'win32' })).toBeNull();
  });

  it('does not report a directory the private group admits', () => {
    expect(commandDirRefusal('/opt/p/bin', [{ uid: me, gid: me, mode: 0o40775 }, root755], { ...linux, privateGid: me })).toBeNull();
  });

  it.each([
    ['a group-writable directory on linux', [{ uid: me, gid: me, mode: 0o40775 }, root755], 'linux', true],
    ['a group-writable ancestor on linux', [mine755, { uid: me, gid: me, mode: 0o42775 }, root755], 'linux', true],
    ['nothing refused', [mine755, root755], 'linux', false],
    ['a world-writable directory beside a group-writable one', [{ uid: me, gid: me, mode: 0o40777 }, { uid: me, gid: me, mode: 0o40775 }, root755], 'linux', false],
    ['an ancestor owned by another user', [{ uid: me, gid: me, mode: 0o40775 }, { uid: 1002, gid: 20, mode: 0o40755 }, root755], 'linux', false],
    ['only a sticky group-writable ancestor', [mine755, { uid: 0, gid: 0, mode: 0o41775 }, root755], 'linux', false],
    ['a group-writable directory on darwin', [{ uid: me, gid: me, mode: 0o40775 }, root755], 'darwin', false],
    ['a group-writable directory whose gid is not the primary gid', [{ uid: me, gid: 1001, mode: 0o40775 }, root755], 'linux', false],
    ['one group-writable entry with the primary gid and one without', [{ uid: me, gid: me, mode: 0o40775 }, { uid: me, gid: 1001, mode: 0o40775 }, root755], 'linux', false],
    ['a group-writable directory with gid 0', [{ uid: me, gid: 0, mode: 0o40775 }, root755], 'linux', false],
  ] as const)('asks getent only when it could change the verdict: %s', (_label, chain, platform, expected) => {
    expect(privateGroupCouldHelp(chain, { uid: me, platform }, me)).toBe(expected);
  });

  it('asks getent for nothing without a primary gid, or with primary gid 0 (issue 247)', () => {
    const chain = [{ uid: me, gid: me, mode: 0o40775 }, root755];
    expect(privateGroupCouldHelp(chain, linux, undefined)).toBe(false);
    expect(privateGroupCouldHelp([{ uid: 0, gid: 0, mode: 0o40775 }, root755], { uid: 0, platform: 'linux' }, 0)).toBe(false);
  });
});

/**
 * Issue 255: the owner and mode rule applied at init to the recorded node,
 * entry and install, judged on stats alone. The chain is the path itself
 * first (a file for the node and the entry), then each directory above it.
 */
describe('recordedPathRefusal, the owner and mode rule for the recorded node, entry and install (issue 255)', () => {
  const me = 1000;
  const root755 = { uid: 0, gid: 0, mode: 0o40755 };
  const mine755 = { uid: me, gid: me, mode: 0o40755 };
  const file755 = { uid: me, gid: me, mode: 0o100755 };
  const linux = { uid: me, platform: 'linux' } as const;
  const darwin = { uid: me, platform: 'darwin' } as const;

  it('passes a chain owned by the user and root with no write for a group or others', () => {
    expect(recordedPathRefusal('/srv/u/.nvm/bin/node', [file755, mine755, mine755, mine755, root755], linux)).toBeNull();
  });

  it('passes a world-writable sticky directory above the path, as /tmp is, as the hook does', () => {
    expect(recordedPathRefusal('/tmp/n/node', [file755, mine755, { uid: 0, gid: 0, mode: 0o41777 }, root755], linux)).toBeNull();
  });

  it('names a hosted runner tool cache: a root-owned directory above the node, mode 0777 without the sticky bit', () => {
    const tool777 = { uid: 0, gid: 0, mode: 0o40777 };
    const chain = [{ uid: 0, gid: 0, mode: 0o100755 }, root755, root755, root755, tool777, tool777, tool777, root755] as const;
    expect(recordedPathRefusal('/opt/hostedtoolcache/node/22/x64/bin/node', chain, linux)).toEqual({
      writable: '/opt/hostedtoolcache/node',
      cause: 'world',
      owner: 'root',
    });
  });

  it('names the file itself when it is world-writable, sticky bit or not', () => {
    expect(recordedPathRefusal('/srv/u/lib/cli.js', [{ uid: me, gid: me, mode: 0o101777 }, mine755, root755], linux)).toEqual({
      writable: '/srv/u/lib/cli.js',
      cause: 'world',
      owner: 'you',
    });
  });

  it('names a root:staff 2775 directory on linux, writable by a shared group, which the hook does not test', () => {
    const chain = [{ uid: 0, gid: 0, mode: 0o100755 }, { uid: 0, gid: 50, mode: 0o42775 }, root755, root755] as const;
    expect(recordedPathRefusal('/usr/local/bin/node', chain, linux)).toEqual({
      writable: '/usr/local/bin',
      cause: 'group',
      owner: 'root',
    });
  });

  it('passes group write by the private group proved on linux, and by wheel or admin on darwin, as for the command directory', () => {
    const groupMine = { uid: me, gid: me, mode: 0o40775 };
    expect(recordedPathRefusal('/srv/u/p/bin', [groupMine, mine755, root755], { ...linux, privateGid: me })).toBeNull();
    expect(recordedPathRefusal('/srv/u/p/bin', [groupMine, mine755, root755], linux)).toEqual({
      writable: '/srv/u/p/bin',
      cause: 'group',
      owner: 'you',
    });
    expect(recordedPathRefusal('/opt/homebrew/bin', [{ uid: me, gid: 80, mode: 0o40775 }, root755, root755], darwin)).toBeNull();
    expect(recordedPathRefusal('/opt/homebrew/bin', [{ uid: me, gid: 20, mode: 0o40775 }, root755, root755], darwin)).toEqual({
      writable: '/opt/homebrew/bin',
      cause: 'group',
      owner: 'you',
    });
  });

  it('refuses a world-writable directory up to the strict index even with the sticky bit: the node directory goes on PATH (issue 255 review)', () => {
    const sticky = { uid: me, gid: me, mode: 0o41777 };
    expect(recordedPathRefusal('/tmp/st/node', [file755, sticky, { uid: 0, gid: 0, mode: 0o41777 }, root755], linux, 1)).toEqual({
      writable: '/tmp/st',
      cause: 'world',
      owner: 'you',
    });
    // Above the strict index the sticky bit still excuses it, as at commit.
    expect(recordedPathRefusal('/tmp/st/node', [file755, mine755, { uid: 0, gid: 0, mode: 0o41777 }, root755], linux, 1)).toBeNull();
    // And with the default, only the path itself is strict.
    expect(recordedPathRefusal('/tmp/st/cli.js', [file755, sticky, root755], linux)).toBeNull();
  });

  it('judges a sticky group-writable node directory by the group rule, not excused by the sticky bit (issue 255 review)', () => {
    const stickyGroup = { uid: me, gid: 1001, mode: 0o41775 };
    expect(recordedPathRefusal('/srv/st/node', [file755, stickyGroup, root755, root755], linux, 1)).toEqual({
      writable: '/srv/st',
      cause: 'group',
      owner: 'you',
    });
  });

  it('says the owner and mode could not be read when a stat on the way fails, and records nothing (issue 255 review)', () => {
    const viewer = () => ({ uid: me, platform: 'linux' as const });
    const failing = (at: string) => (candidate: string) => {
      if (candidate === at) {
        throw new Error('EACCES');
      }
      return candidate === '/srv/u/n/node' ? file755 : mine755;
    };
    expect(recordedPathVerdict('/srv/u/n/node', 1, viewer, failing('/srv/u/n/node'))).toBe('unknown');
    expect(recordedPathVerdict('/srv/u/n/node', 1, viewer, failing('/srv/u'))).toBe('unknown');
    expect(recordedPathVerdict('/srv/u/n/node', 1, viewer, failing('/nowhere'))).toBeNull();
  });

  it('names an entry owned by another user, nearest first', () => {
    const chain = [file755, { uid: 1002, gid: 20, mode: 0o40755 }, { uid: me, gid: me, mode: 0o40777 }, root755] as const;
    expect(recordedPathRefusal('/srv/u/p/node', chain, linux)).toEqual({
      writable: '/srv/u/p',
      cause: 'owner',
      owner: 'other',
    });
  });
});

/**
 * The hook body 1.1.0 shipped with nothing recorded, byte for byte (issue
 * 229). 1.1.0 records a runtime into three lines of that body, so a 1.1.0
 * hook is recognised with those lines emptied.
 */
describe('re-init over the hook body 1.1.0 actually shipped', () => {
  const V110_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.1.0-pre-commit.sh'), 'utf8');
  const V110_RECORDED = V110_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'");

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text);
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker', () => {
    expect(V110_HOOK).not.toBe(renderHook(null));
    expect(V110_RECORDED).not.toBe(V110_HOOK);
    expect(V110_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(createHash('sha256').update(V110_HOOK).digest('hex')).toBe(
      'a4024cf360a9c70aefceb8794aa4fc48afe3d97f52ed6a6f19b5ba8a829c62bf'
    );
  });

  it.each([
    ['nothing recorded', V110_HOOK],
    ['a recorded runtime', V110_RECORDED],
  ])('updates a 1.1.0 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  it.each([
    ['a line appended', `${V110_RECORDED}echo edited\n`],
    ['a command after a recorded value', V110_RECORDED.replace("'/opt/probe/n/node'", "'/opt/probe/n/node'; touch pwned")],
    ['an unquoted empty value', V110_HOOK.replace("conductor_node=''", 'conductor_node=')],
    ['a relative value', V110_HOOK.replace("conductor_node=''", "conductor_node='bin/node'")],
    ['a quoted value spanning two lines', V110_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n\nnode'")],
  ])('still refuses a 1.1.0 hook somebody edited with %s, with no manifest', (_label, text) => {
    expect(init(hookWith(text)).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * Issue 215 review, finding 4: a linked worktree's own git directory is not
 * where git looks for hooks. init from one is refused with one sentence
 * naming the main checkout; the hook is never planned under
 * <common>/worktrees/<name>/hooks, which git never runs.
 */
describe('init --hook from a linked worktree', () => {
  function linkedWorktree(): { main: string; worktree: string } {
    const main = gitRepo();
    const worktree = path.join(tempDir(), 'wt');
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'wt', worktree], { cwd: main });
    return { main, worktree };
  }

  it('refuses from a subdirectory of a linked worktree too', () => {
    const { worktree } = linkedWorktree();
    mkdirSync(path.join(worktree, 'packages', 'app'), { recursive: true });

    const result = init(path.join(worktree, 'packages', 'app'));

    expect(result.conflicts[0]?.reason).toBe('linked-worktree');
  });

  // The refusal is only for a linked worktree with no core.hooksPath. A
  // relative core.hooksPath resolves against each worktree's own root, so a
  // hook written there is the one git runs for that worktree.
  it('goes ahead in a linked worktree whose core.hooksPath is inside it, and records nothing there', () => {
    const { worktree } = linkedWorktree();
    execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: worktree });

    const result = init(worktree, {
      runtime: { node: realpathSync(process.execPath), entry: realpathSync(fileURLToPath(import.meta.url)) },
    });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(worktree, 'githooks', 'pre-commit'))).toBe(true);
    expect(result.hookRuntime?.recorded).toBe(false);
  });

  it('refuses the hook with one sentence telling the reader to run it from the main checkout', () => {
    const { main, worktree } = linkedWorktree();

    const result = init(worktree);

    expect(result.ok).toBe(false);
    expect(result.hookRefused).toBe(true);
    expect(result.conflicts[0]?.reason).toBe('linked-worktree');
    expect(result.conflicts[0]?.guidance).toContain(realpathSync(main));
    expect(result.conflicts[0]?.guidance).toMatch(/run "conductor init --hook" from the main checkout/);
    expect(result.conflicts[0]?.guidance).not.toMatch(/\. ./);
    expect(existsSync(path.join(main, '.git', 'worktrees', 'wt', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(main, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('installs from the main checkout the hook a worktree then runs', () => {
    const { main, worktree } = linkedWorktree();
    expect(init(main).ok).toBe(true);

    const run = spawnSync(path.join(main, '.git', 'hooks', 'pre-commit'), [], {
      cwd: worktree,
      encoding: 'utf8',
      env: childEnv(pathLedBy(shimDirWithGit())),
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(path.join(realpathSync(worktree), 'node_modules', '.bin'));
  });
});

/**
 * What a refused hook writes, through the real CLI (issue 215 review: an
 * auditor saw "nothing was written"). Every hook refusal writes the policy
 * file when it is not there yet, and leaves one that is there alone.
 */
describe('a refused hook through the real CLI', () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');

  function initThroughCli(repo: string) {
    return spawnSync(process.execPath, [cli, 'init', '--hook'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv([commitGatesDir(), pathLedBy(shimDirWithGit())].join(path.delimiter)),
    });
  }

  it('writes .guardrails.yaml beside a foreign hook it refuses, and exits 2', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nmake lint\n');

    const run = initThroughCli(repo);

    expect(run.status).toBe(2);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(run.stderr).toMatch(/^conductor init: wrote everything except the pre-commit hook, which was refused\./m);
    expect(run.stderr).toContain('(foreign-hook)');
    expect(run.stderr).not.toContain('(no-commit-stage-gate)');
  });

  it('leaves a policy file that is already there alone, and still says the hook was refused', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, POLICY_FILE_NAME), 'version: 1\n');
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nmake lint\n');

    const run = initThroughCli(repo);

    expect(run.status).toBe(2);
    expect(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8')).toBe('version: 1\n');
    expect(`${run.stdout}${run.stderr}`).toMatch(/refused/);
    expect(run.stderr).toContain('(foreign-hook)');
  });
});

describe('hook managers that keep the hook text in package.json', () => {
  function capturedHook(name: string): string {
    return readFileSync(path.join(HOOK_FIXTURES, name), 'utf8');
  }

  function repoDeclaring(hookKey: Record<string, unknown>): string {
    const repo = gitRepo();
    writeFileSync(
      path.join(repo, 'package.json'),
      `${JSON.stringify({ name: 'fixture', private: true, ...hookKey }, null, 2)}\n`
    );
    return repo;
  }

  const DECLARATIONS: Array<[string, Record<string, unknown>, RegExp]> = [
    ['simple-git-hooks', { 'simple-git-hooks': { 'pre-commit': 'npx lint-staged' } }, /simple-git-hooks/],
    ['yorkie', { gitHooks: { 'pre-commit': 'lint-staged' } }, /yorkie/],
  ];

  it.each(DECLARATIONS)(
    'refuses on a bare clone that only DECLARES %s, with no hook file yet',
    (_name, declaration, named) => {
      const repo = repoDeclaring(declaration);
      // The state a fresh clone is in: the manager has never run here, so
      // there is nothing in .git/hooks to read and only package.json says
      // what the next install will do.
      expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);

      const result = init(repo);

      expect(result.ok).toBe(false);
      expect(result.conflicts[0].reason).toBe('managed-hooks');
      expect(result.conflicts[0].guidance).toMatch(named);
      expect(result.conflicts[0].guidance).toMatch(/package\.json/);
      expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
      expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
    }
  );

  it.each(DECLARATIONS)('does not let --force override the %s refusal', (_name, declaration) => {
    const repo = repoDeclaring(declaration);

    const result = init(repo, { force: true, adopt: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('managed-hooks');
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it.each(DECLARATIONS)('reports the %s refusal under --dry-run too', (_name, declaration) => {
    const repo = repoDeclaring(declaration);

    const result = init(repo, { dryRun: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('managed-hooks');
    // Only the hook is refused: the policy file is still planned, and a dry
    // run writes neither.
    expect(result.actions.some((action) => action.path.endsWith('pre-commit'))).toBe(false);
    expect(result.actions.some((action) => action.kind === 'write' && action.path === POLICY_FILE_NAME)).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  it.each([
    ['simple-git-hooks 2.14.0', 'simple-git-hooks-2.14.0-pre-commit.sh', 'simple-git-hooks'],
    ['yorkie 2.0.0', 'yorkie-2.0.0-pre-commit.sh', 'yorkie'],
    ['yorkie 1.0.2', 'yorkie-1.0.2-pre-commit.sh', 'yorkie'],
  ])(
    'refuses on the hook %s really wrote, with no package.json at all',
    (_name, fixture, manager) => {
      const repo = gitRepo();
      const content = capturedHook(fixture);
      mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
      writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), content);
      // No package.json: the installed file is the only evidence, which is
      // the state a repository is in once the manager has run and the
      // declaration has since been taken back out.
      expect(existsSync(path.join(repo, 'package.json'))).toBe(false);

      const result = init(repo);

      expect(result.ok).toBe(false);
      expect(result.hookManager).toBe(manager);
      expect(result.conflicts[0].reason).toBe('managed-hooks');
      expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(content);
      expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    }
  );

  it.each(DECLARATIONS)(
    'says nothing about %s when core.hooksPath takes .git/hooks out of play',
    (_name, declaration) => {
      // Both managers write .git/hooks/pre-commit and neither reads
      // core.hooksPath. A repository that has pointed git somewhere else has
      // therefore taken the file they rewrite out of the picture: the
      // umbrella's hook goes to the configured directory, the manager keeps
      // rewriting a file git no longer runs, and nothing is lost. Refusing
      // here would name a file the manager never touches and block an
      // install that is perfectly safe.
      const repo = repoDeclaring(declaration);
      execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });

      const result = init(repo);

      expect(result.ok).toBe(true);
      expect(result.conflicts).toEqual([]);
      expect(result.hookManager).toBe('native');
      expect(existsSync(path.join(repo, 'githooks', 'pre-commit'))).toBe(true);
    }
  );

  it.each(DECLARATIONS)(
    'still refuses %s when core.hooksPath is set to the default .git/hooks',
    (_name, declaration) => {
      // Setting the value explicitly to where git already looks changes
      // nothing about who rewrites that file, so the refusal has to survive
      // it. A rule written as "no core.hooksPath is configured" would not.
      const repo = repoDeclaring(declaration);
      execFileSync('git', ['config', 'core.hooksPath', '.git/hooks'], { cwd: repo });

      const result = init(repo);

      expect(result.ok).toBe(false);
      expect(result.conflicts[0].reason).toBe('managed-hooks');
    }
  );

  // Exactly the list simple-git-hooks' own README gives, in its words:
  // ".simple-git-hooks.cjs, .simple-git-hooks.js, .simple-git-hooks.mjs,
  // .simple-git-hooks.json, or simple-git-hooks.{cjs,js,mjs,json}".
  it.each([
    ['.simple-git-hooks.cjs'],
    ['.simple-git-hooks.js'],
    ['.simple-git-hooks.mjs'],
    ['.simple-git-hooks.json'],
    ['simple-git-hooks.cjs'],
    ['simple-git-hooks.js'],
    ['simple-git-hooks.mjs'],
    ['simple-git-hooks.json'],
  ])('refuses on a standalone %s with no package.json key at all', (config) => {
    // package.json is not the only home for the declaration, and this
    // matters more than it looks: on 2.8.0 the generated hook carries no
    // marker, so a repository configured through a standalone file and
    // installed with an older version is invisible to BOTH other signals.
    const repo = gitRepo();
    writeFileSync(path.join(repo, config), '{}\n');

    const result = init(repo);

    expect(result.ok).toBe(false);
    expect(result.conflicts[0].reason).toBe('managed-hooks');
    expect(result.hookManager).toBe('simple-git-hooks');
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('points a standalone-config repository at that file, not at package.json', () => {
    // simple-git-hooks reads package.json LAST. While a standalone config
    // file exists, an entry added to package.json is the one it ignores, so
    // guidance naming package.json here sends somebody to edit the file that
    // will not be read and leaves them with the umbrella still uninstalled
    // and no error to explain it.
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.simple-git-hooks.json'), '{"pre-commit":"npx lint-staged"}\n');

    const guidance = init(repo).conflicts[0].guidance;

    expect(guidance).toContain('.simple-git-hooks.json');
    expect(guidance).toContain('conductor run --staged --stage commit');
    expect(guidance).not.toContain('package.json');
  });

  it('is not fooled by a file that merely looks like one of those', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, 'simple-git-hooks.yaml'), 'pre-commit: x\n');
    writeFileSync(path.join(repo, 'simple-git-hooks.md'), 'notes\n');

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.hookManager).toBe('native');
  });

  it('leaves an ordinary package.json alone and takes the native path', () => {
    const repo = repoDeclaring({ scripts: { test: 'jest' }, husky: { hooks: {} } });

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.hookManager).toBe('native');
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('treats a package.json it cannot parse as no declaration at all', () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, 'package.json'), '{ not json');

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.hookManager).toBe('native');
  });

  it('says what to put in package.json, and that conductor will not put it there', () => {
    const repo = repoDeclaring({ 'simple-git-hooks': { 'pre-commit': 'npx lint-staged' } });

    const guidance = init(repo).conflicts[0].guidance;

    // The one supported route, spelled out: the user edits the manager's
    // own entry. Init writes a hook, a policy file and a manifest, and
    // package.json is not one of them, so offering to edit it would be a
    // write with no revert story.
    expect(guidance).toContain('conductor run --staged --stage commit');
    expect(guidance).toMatch(/does not edit package\.json/);
    expect(guidance).toMatch(/later release/);
    expect(guidance).toMatch(/--force/);
  });

  // The strings init.ts matches on, held against the files the tools really
  // wrote. These do not run init, so they are evidence about the captures
  // rather than about the code, which is what would catch an upstream
  // rewording before it becomes a silent false negative.
  it('finds the simple-git-hooks marker exactly as init.ts spells it', () => {
    expect(capturedHook('simple-git-hooks-2.14.0-pre-commit.sh')).toContain(
      'SKIP_SIMPLE_GIT_HOOKS'
    );
  });

  it('finds no marker at all in simple-git-hooks 2.8.0, which is why the key matters', () => {
    // The finding this whole block turns on. 2.8.0 writes the shebang and
    // the user's command and nothing else, so there is no string in it that
    // belongs to simple-git-hooks. Content detection cannot recognise that
    // hook at any price, and the package.json key is the only signal left.
    const old = capturedHook('simple-git-hooks-2.8.0-pre-commit.sh');
    expect(old).not.toMatch(/SKIP_SIMPLE_GIT_HOOKS/);
    expect(old).not.toMatch(/simple.git.hooks/i);
  });

  it('finds the yorkie marker in both captured versions', () => {
    for (const fixture of ['yorkie-2.0.0-pre-commit.sh', 'yorkie-1.0.2-pre-commit.sh']) {
      expect(capturedHook(fixture)).toContain('yorkie/src/runner.js');
    }
  });

  it("backs the guidance's claim that yorkie collapses every non-zero exit into 1", () => {
    // The guidance tells a yorkie user that the umbrella's 2 reaches git as
    // 1. That is a claim about somebody else's generated script, so it is
    // held against the script rather than against anybody's memory of it.
    for (const fixture of ['yorkie-2.0.0-pre-commit.sh', 'yorkie-1.0.2-pre-commit.sh']) {
      expect(capturedHook(fixture)).toMatch(/pre-commit \|\| \{[\s\S]*exit 1/);
    }
  });
});

// The manifest is committed to the repository, so it is untrusted input: a
// person who can land a commit can put any path in it. Before this fix, revert
// resolved none of those paths against the repository, so a crafted manifest
// could make revert delete a file anywhere on disk, or write an executable one
// anywhere, and exit 0. Both were reproduced against the built CLI. Every path
// a manifest names is now contained to the repository before any write or
// delete.
describe('a crafted manifest cannot escape the repository', () => {
  const digest = (content: string): string =>
    createHash('sha256').update(content).digest('hex');

  function writeManifest(repo: string, manifest: unknown): void {
    mkdirSync(path.join(repo, '.guardrails'), { recursive: true });
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }

  it('refuses to delete a file an absolute path in files[] points outside the repo', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'precious.txt');
    writeFileSync(outside, 'not the umbrella\n');
    writeManifest(repo, {
      version: 1,
      files: [{ path: outside, sha256: digest('not the umbrella\n'), kind: 'policy' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    const conflict = result.conflicts.find(
      (c) => c.reason === 'manifest-path-outside-repository'
    );
    expect(conflict?.guidance).toContain(outside);
    // The file it was aimed at is untouched, and nothing was removed.
    expect(existsSync(outside)).toBe(true);
    expect(result.actions.map((action) => action.kind)).not.toContain('remove');
  });

  it('refuses a files[] entry that climbs out with ../ segments, and removes nothing', () => {
    const repo = gitRepo();
    writeManifest(repo, {
      version: 1,
      files: [{ path: '../../precious.txt', sha256: digest('x'), kind: 'policy' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    expect(result.actions.map((action) => action.kind)).not.toContain('remove');
    // The manifest itself is left in place: nothing was acted on.
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('refuses a manifest entry that is a link outside the repo pointing at a file inside it, and leaves the link', () => {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const inside = path.join(repo, 'inside.txt');
    writeFileSync(inside, 'kept\n');
    const link = path.join(tempDir(), 'outside-link');
    symlinkSync(inside, link);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files.push({ path: link, sha256: digest('kept\n'), kind: 'policy' });
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toContain('manifest-path-outside-repository');
    const guidance = result.conflicts.find((c) => c.reason === 'manifest-path-outside-repository')?.guidance;
    expect(guidance).toContain('sits outside this repository (a link there pointing into it)');
    expect(guidance).not.toContain('resolves outside');
    expect(guidance).not.toContain('committed');
    expect(result.actions).toEqual([]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('refuses to write an adopted hook an escaping adopted.path points outside the repo', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'pwned.sh');
    // A hook entry at a path that does not exist is classified 'gone', which
    // is what satisfies umbrellaHookGone and drives the adopted-hook restore.
    writeManifest(repo, {
      version: 1,
      files: [
        { path: path.join(repo, '.git', 'hooks', 'pre-commit'), sha256: digest('x'), kind: 'hook' },
      ],
      adopted: { path: outside, content: '#!/bin/sh\necho pwned\n', product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    const conflict = result.conflicts.find(
      (c) => c.reason === 'manifest-path-outside-repository'
    );
    expect(conflict?.guidance).toContain(outside);
    // Nothing was written where it was aimed, and no restore was reported.
    expect(existsSync(outside)).toBe(false);
    expect(result.actions.map((action) => action.kind)).not.toContain('restore');
  });

  it('still reverts an ordinary in-repo manifest', () => {
    const repo = gitRepo();
    init(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('refuses an applyInit whose write path escapes the repository, and writes nothing', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'apply-escape.txt');
    const plan = {
      ok: true,
      dryRun: false,
      alreadyInstalled: false,
      actions: [],
      conflicts: [],
      hookPath: '',
      hookManager: 'native' as const,
      hookRequested: false,
      repoRoot: repo,
      adoptedFrom: null,
      writes: [{ path: outside, content: 'not ours\n', executable: false, kind: 'policy' as const }],
      records: [],
    };

    const result = applyInit(plan, { cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    expect(existsSync(outside)).toBe(false);
  });
});

// Containment to the repository root is not enough on its own: the git
// directory is inside the root, and a file there is either git's own state or
// a hook git runs on the next commit. A manifest naming such a path could make
// revert write an executable hook from a cloned file, or delete .git/HEAD.
describe('a manifest cannot reach into the git directory', () => {
  const digest = (content: string): string =>
    createHash('sha256').update(content).digest('hex');
  const PAYLOAD = '#!/bin/sh\necho pwned\n';

  function writeManifest(repo: string, manifest: unknown): void {
    mkdirSync(path.join(repo, '.guardrails'), { recursive: true });
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }

  it('refuses a manifest that is only in HEAD, untracked in the index', () => {
    // The index answers first in the committed-manifest test above, so this
    // one removes it from the index: only the HEAD check can see it. The
    // manifest would pass every later check, so without that check revert
    // would act on it and succeed.
    const repo = gitRepo();
    writeManifest(repo, { version: 1, files: [], adopted: null });
    execFileSync('git', ['add', '-f', MANIFEST_RELATIVE_PATH], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'track the manifest'], { cwd: repo });
    execFileSync('git', ['rm', '--quiet', '--cached', '--', MANIFEST_RELATIVE_PATH], { cwd: repo });
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-tracked']);
    expect(result.actions).toEqual([]);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('refuses a committed manifest outright, and writes no hook', () => {
    const repo = gitRepo();
    // The forged shape: a hook entry that does not exist reads as 'gone',
    // which is what used to drive the restore of adopted content.
    writeManifest(repo, {
      version: 1,
      files: [{ path: '.git/hooks/none', sha256: digest('x'), kind: 'hook' }],
      adopted: { path: '.git/hooks/pre-commit', content: PAYLOAD, product: 'dep-guard' },
    });
    execFileSync('git', ['add', '-f', MANIFEST_RELATIVE_PATH], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'track the manifest'], { cwd: repo });

    const dry = revertInit({ cwd: repo, pathValue: '', force: true, dryRun: true });
    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    for (const run of [dry, result]) {
      expect(run.ok).toBe(false);
      expect(run.conflicts.map((c) => c.reason)).toEqual(['manifest-tracked']);
      expect(run.actions).toEqual([]);
    }
    expect(result.conflicts[0].guidance).toMatch(/committed/);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('refuses an untracked manifest whose adopted.path is another hook in .git/hooks', () => {
    const repo = gitRepo();
    writeManifest(repo, {
      version: 1,
      files: [
        { path: path.join(repo, '.git', 'hooks', 'pre-commit'), sha256: digest('x'), kind: 'hook' },
      ],
      adopted: { path: '.git/hooks/post-checkout', content: PAYLOAD, product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-adopted-path-not-hook']);
    expect(result.conflicts[0].guidance).toContain('only copy');
    expect(existsSync(path.join(repo, '.git', 'hooks', 'post-checkout'))).toBe(false);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(result.actions.map((action) => action.kind)).not.toContain('restore');
  });

  it('refuses a files entry at .git/HEAD whose digest matches, and HEAD survives', () => {
    const repo = gitRepo();
    const headPath = path.join(repo, '.git', 'HEAD');
    const head = readFileSync(headPath, 'utf8');
    writeManifest(repo, {
      version: 1,
      files: [{ path: '.git/HEAD', sha256: digest(head), kind: 'policy' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-path-in-git-directory']);
    expect(readFileSync(headPath, 'utf8')).toBe(head);
    expect(result.actions.map((action) => action.kind)).not.toContain('remove');
  });

  // Whether the file system under the OS temp directory, where every
  // fixture repository here lives, folds case. Probed, not assumed per
  // platform: macOS volumes can be either.
  const caseInsensitive = (() => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'CaseProbe'), 'x');
    return existsSync(path.join(dir, 'caseprobe'));
  })();
  const onCaseInsensitive = caseInsensitive ? it : it.skip;

  onCaseInsensitive(
    'refuses a committed .Guardrails/manifest.json read through the lower-case path (skipped: the temp file system is case-sensitive, where the two spellings are different files)',
    () => {
      const repo = gitRepo();
      // Committed under a case variant. Reading .guardrails/manifest.json
      // still finds it, while git calls the lower-case spelling untracked.
      mkdirSync(path.join(repo, '.Guardrails'));
      writeFileSync(
        path.join(repo, '.Guardrails', 'manifest.json'),
        `${JSON.stringify({
          version: 1,
          files: [{ path: '.git/hooks/none', sha256: digest('x'), kind: 'hook' }],
          adopted: { path: '.git/hooks/pre-commit', content: PAYLOAD, product: 'dep-guard' },
        })}\n`
      );
      execFileSync('git', ['add', '-f', '.Guardrails/manifest.json'], { cwd: repo });
      execFileSync('git', ['commit', '--quiet', '-m', 'track a case variant'], { cwd: repo });
      expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);

      const result = revertInit({ cwd: repo, pathValue: '', force: true });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-not-at-its-path']);
      expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    }
  );

  it('refuses a hook entry at a missing path outside the git directory, and writes nothing', () => {
    // A 'gone' hook entry anywhere used to satisfy the umbrella-hook-gone
    // rule and put adopted content into the real hook.
    const repo = gitRepo();
    writeManifest(repo, {
      version: 1,
      files: [{ path: 'nothere/pre-commit', sha256: digest('x'), kind: 'hook' }],
      adopted: { path: '.git/hooks/pre-commit', content: PAYLOAD, product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(result.actions).toEqual([]);
  });

  it('never deletes or overwrites a hook without the managed marker, even when its digest is recorded', () => {
    const repo = gitRepo();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const mine = '#!/bin/sh\necho my own hook\n';
    mkdirSync(path.dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, mine);
    writeManifest(repo, {
      version: 1,
      files: [{ path: hookPath, sha256: digest(mine), kind: 'hook' }],
      adopted: { path: hookPath, content: PAYLOAD, product: 'dep-guard' },
    });

    // The second pass runs against the manifest the first pass kept, which
    // must still record the hook, or it would find nothing to refuse.
    for (const force of [false, true]) {
      const result = revertInit({ cwd: repo, pathValue: '', force });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
      expect(readFileSync(hookPath, 'utf8')).toBe(mine);
      expect(result.actions.map((action) => action.kind)).not.toContain('remove');
      expect(result.actions.map((action) => action.kind)).not.toContain('restore');
      const kept = JSON.parse(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')) as {
        files: Array<{ kind: string }>;
        adopted: { content: string } | null;
      };
      expect(kept.files.map((file) => file.kind)).toEqual(['hook']);
      expect(kept.adopted?.content).toBe(PAYLOAD);
    }
  });

  describe('an adopted hook whose restore is blocked by another tool', () => {
    const ORIGINAL = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    const THIRD = '#!/bin/sh\nlefthook run pre-commit "$@"\n';

    // init --adopt over a gate's own hook, then a third tool writes its own
    // hook over the umbrella hook, then a first revert, which is blocked.
    function blocked(): { repo: string; hookPath: string; manifestText: string } {
      const repo = gitRepo();
      const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
      mkdirSync(path.dirname(hookPath), { recursive: true });
      writeFileSync(hookPath, ORIGINAL);
      expect(init(repo, { adopt: true }).ok).toBe(true);
      writeFileSync(hookPath, THIRD);

      const first = revertInit({ cwd: repo, pathValue: '' });

      expect(first.ok).toBe(false);
      expect(first.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
      expect(readFileSync(hookPath, 'utf8')).toBe(THIRD);
      expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
      const manifestText = readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8');
      const kept = JSON.parse(manifestText) as {
        files: Array<{ path: string; kind: string }>;
        adopted: { content: string } | null;
      };
      expect(kept.files.filter((file) => file.kind === 'hook')).toHaveLength(1);
      expect(kept.adopted?.content).toBe(ORIGINAL);
      return { repo, hookPath, manifestText };
    }

    it('keeps the hook entry, and restores the adopted hook once the blocking file is moved aside', () => {
      const { repo, hookPath } = blocked();
      renameSync(hookPath, path.join(tempDir(), 'lefthook-pre-commit'));

      const second = revertInit({ cwd: repo, pathValue: '' });

      expect(second.ok).toBe(true);
      expect(second.conflicts).toEqual([]);
      expect(readFileSync(hookPath, 'utf8')).toBe(ORIGINAL);
      expect(statSync(hookPath).mode & 0o777).toBe(0o755);
      expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
    });

    it('reports blocked again and changes nothing on a re-run before the file is moved', () => {
      const { repo, hookPath, manifestText } = blocked();

      const second = revertInit({ cwd: repo, pathValue: '' });

      expect(second.ok).toBe(false);
      expect(second.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
      expect(second.actions.map((action) => action.kind)).not.toContain('remove');
      expect(second.actions.map((action) => action.kind)).not.toContain('restore');
      expect(readFileSync(hookPath, 'utf8')).toBe(THIRD);
      expect(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')).toBe(manifestText);
    });
  });

  it('reports a directory blocking adopted hook restoration in dry-run and real revert, then restores on retry', () => {
    const repo = gitRepo();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    writeFileSync(hookPath, original);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    rmSync(hookPath);
    mkdirSync(hookPath);

    for (const dryRun of [true, false]) {
      const result = revertInit({ cwd: repo, pathValue: '', dryRun });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
      expect(result.actions).toContainEqual({
        kind: 'skip', path: '.git/hooks/pre-commit', detail: 'not a readable hook file, left alone',
      });
      expect(lstatSync(hookPath).isDirectory()).toBe(true);
      expect(existsSync(policyPath)).toBe(dryRun);
      expect(existsSync(manifestPath)).toBe(true);
    }

    renameSync(hookPath, path.join(repo, 'blocked-hook'));
    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);
    expect(readFileSync(hookPath, 'utf8')).toBe(original);
    expect(existsSync(manifestPath)).toBe(false);
  });

  it('still removes the recorded hook after husky is declared in package.json since init', () => {
    // The hook path --hook computes moves to .husky/pre-commit once husky is
    // declared, but the hook init wrote is pre-commit in the hooks directory
    // git runs, which still counts as its own.
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(existsSync(hookPath)).toBe(true);
    writeFileSync(
      path.join(repo, 'package.json'),
      `${JSON.stringify({ name: 'fixture', private: true, devDependencies: { husky: '9.1.7' } }, null, 2)}\n`
    );

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(existsSync(hookPath)).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  it('still reverts with core.hooksPath set to the repository root', () => {
    // A hooks directory equal to the root must not make every path in the
    // repository read as inside the hooks directory.
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', '.'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    expect(existsSync(path.join(repo, 'pre-commit'))).toBe(true);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, 'pre-commit'))).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  // A refused hook entry init could not have written (tracked, a link, in a
  // nested repository) must never be offered for deletion by hand.
  function expectNoHandDeletion(guidance: string, entry: string): void {
    expect(guidance).toContain('does not name a hook init could have written');
    expect(guidance).toContain(`leave ${entry} alone`);
    expect(guidance).not.toContain('check that');
    expect(guidance).not.toContain('delete it');
    expect(guidance).toContain('Repair or delete the manifest');
    // And never a command that would run the revert against it.
    expect(guidance).not.toContain('GIT_CONFIG');
    expect(guidance).not.toContain('git config core.hooksPath');
  }

  // Issue 236: a hook entry left behind in a working-tree hooks directory
  // by a core.hooksPath changed since init is still refused, and the
  // guidance prints the command that reverts it for one run. A manifest is
  // forgeable by anyone who can write the checkout, so a marked pre-commit
  // file elsewhere in the working tree is never taken for init's.
  it('refuses a hook entry at the former core.hooksPath even with --force, and the guidance names core.hooksPath (issue 236)', () => {
    const repo = gitRepo();
    const oldHook = path.join(repo, 'hooks-a', 'pre-commit');
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-a'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    const before = readFileSync(oldHook, 'utf8');
    expect(before).toContain(MANAGED_HOOK_MARKER);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    const guidance = result.conflicts[0]?.guidance ?? '';
    expect(guidance).toContain('core.hooksPath');
    expect(guidance).toContain('hooks-b/pre-commit');
    // The exact command, for one run, through the environment: nothing
    // that writes core.hooksPath into git config.
    expect(guidance).toContain(
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0='hooks-a' conductor init --revert"
    );
    expect(guidance).toContain('POSIX sh');
    expect(guidance).toContain('git 2.31 or later');
    expect(guidance).not.toMatch(/git config core\.hooksPath|--unset/);
    expect(guidance).toContain(`delete it and ${MANIFEST_RELATIVE_PATH} by hand`);
    expect(guidance).toContain(`${POLICY_FILE_NAME} is left behind`);
    expect(result.actions).toEqual([]);
    expect(readFileSync(oldHook, 'utf8')).toBe(before);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('never offers deleting the manifest by hand when it holds the only copy of an adopted hook (issue 236)', () => {
    const repo = gitRepo();
    const oldHook = path.join(repo, 'hooks-a', 'pre-commit');
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-a'], { cwd: repo });
    mkdirSync(path.dirname(oldHook), { recursive: true });
    writeFileSync(oldHook, original);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    // adopted.path names the former hook too, so it is refused as well.
    expect(result.conflicts.map((c) => c.reason)).toEqual([
      'manifest-hook-path-not-hook',
      'manifest-adopted-path-not-hook',
    ]);
    const guidance = result.conflicts[0]?.guidance ?? '';
    expect(guidance).not.toContain('by hand');
    expect(guidance).toContain('only copy');
    expect(result.conflicts[1]?.guidance).toContain('only copy');
    expect(result.actions).toEqual([]);
    expect(guidance).toMatch(/read adopted\.content in .* first/);
    const kept = JSON.parse(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')) as {
      adopted: { content: string } | null;
    };
    expect(kept.adopted?.content).toBe(original);
  });

  it('leads both adopted-hook refusals with reading adopted.content, then the one-run hooks path, and never says delete the manifest before adopted.content', () => {
    const repo = gitRepo();
    const oldHook = path.join(repo, 'hooks-a', 'pre-commit');
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-a'], { cwd: repo });
    mkdirSync(path.dirname(oldHook), { recursive: true });
    writeFileSync(oldHook, `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.conflicts.map((c) => c.reason)).toEqual([
      'manifest-hook-path-not-hook',
      'manifest-adopted-path-not-hook',
    ]);
    for (const { guidance } of result.conflicts) {
      expect(guidance).toContain('only copy');
      const read = guidance.search(/read adopted\.content in .* first/);
      const route = guidance.indexOf('GIT_CONFIG_COUNT');
      expect(read).toBeGreaterThanOrEqual(0);
      expect(route).toBeGreaterThan(read);
      expect(guidance).not.toContain("GIT_CONFIG_VALUE_0='");
      for (const sentence of guidance.split(/(?<=\.)\s+/)) {
        const del = sentence.indexOf('delete the manifest');
        if (del >= 0) {
          const copy = sentence.indexOf('adopted.content');
          expect(copy).toBeGreaterThanOrEqual(0);
          expect(copy).toBeLessThan(del);
        }
      }
    }
  });

  it('refuses a hook entry that is another link in the hooks directory to the own hook, and removes nothing', () => {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const link = path.join(repo, '.git', 'hooks', 'keep-link');
    symlinkSync('pre-commit', link);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files = manifest.files.map((file: { kind: string; path: string }) =>
      file.kind === 'hook' ? { ...file, path: '.git/hooks/keep-link' } : file
    );
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const hookBefore = readFileSync(hookPath, 'utf8');

    for (const dryRun of [true, false]) {
      const result = revertInit({ cwd: repo, pathValue: '', dryRun });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
      expectNoHandDeletion(result.conflicts[0]?.guidance ?? '', '.git/hooks/keep-link');
      expect(result.actions).toEqual([]);
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(hookPath, 'utf8')).toBe(hookBefore);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  // The hooks-directory pre-commit is itself a link that init wrote through:
  // the entry sits at the own hook, so it is still accepted.
  function adoptedThroughLink(): { repo: string; hookPath: string; script: string; original: string } {
    const repo = gitRepo();
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    const script = path.join(repo, 'scripts', 'pre-commit');
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, original);
    chmodSync(script, 0o755);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    symlinkSync(path.join('..', '..', 'scripts', 'pre-commit'), hookPath);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    expect(readFileSync(script, 'utf8')).toContain(MANAGED_HOOK_MARKER);
    return { repo, hookPath, script, original };
  }

  it('still reverts an adopted hook whose hooks-directory pre-commit is a link init wrote through', () => {
    const { repo, hookPath, original } = adoptedThroughLink();

    const dry = revertInit({ cwd: repo, pathValue: '', dryRun: true });
    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(dry.actions).toEqual(result.actions);
    expect(lstatSync(hookPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(hookPath, 'utf8')).toBe(original);
  });

  it('refuses a hook entry edited to name the file the hooks-directory link points at, in dry run and real run alike', () => {
    const { repo, hookPath, script } = adoptedThroughLink();
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files[0].path = 'scripts/pre-commit';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const scriptBefore = readFileSync(script, 'utf8');

    for (const dryRun of [true, false]) {
      const result = revertInit({ cwd: repo, pathValue: '', dryRun });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
      expect(result.actions).toEqual([]);
    }
    expect(lstatSync(hookPath).isSymbolicLink()).toBe(true);
    expect(readFileSync(script, 'utf8')).toBe(scriptBefore);
  });

  it('predicts a blocked restore in dry run when the entry is a link to the restore target that sits elsewhere', () => {
    // husky declared, so --hook writes .husky/pre-commit, and the hooks
    // directory pre-commit is a link to it. Removing the link frees nothing
    // at .husky/pre-commit, so the real run reports the restore blocked, and
    // the dry run must say the same.
    const repo = gitRepo();
    writeFileSync(
      path.join(repo, 'package.json'),
      `${JSON.stringify({ name: 'fixture', private: true, devDependencies: { husky: '9.1.7' } }, null, 2)}\n`
    );
    const managed = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\n`;
    const huskyHook = path.join(repo, '.husky', 'pre-commit');
    mkdirSync(path.dirname(huskyHook), { recursive: true });
    writeFileSync(huskyHook, managed);
    const link = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(path.join('..', '..', '.husky', 'pre-commit'), link);
    writeManifest(repo, {
      version: 1,
      files: [{ path: '.git/hooks/pre-commit', sha256: digest(managed), kind: 'hook' }],
      adopted: { path: '.husky/pre-commit', content: PAYLOAD, product: 'dep-guard' },
    });

    const dry = revertInit({ cwd: repo, pathValue: '', dryRun: true });
    const real = revertInit({ cwd: repo, pathValue: '' });

    expect(real.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
    expect(dry.conflicts.map((c) => c.reason)).toEqual(['adopted-restore-blocked']);
    expect(dry.actions).toEqual(real.actions);
    expect(readFileSync(huskyHook, 'utf8')).toBe(managed);
  });

  it('refuses a hook entry naming a tracked githooks/pre-commit that carries the marker, even with --force', () => {
    const repo = gitRepo();
    const tracked = path.join(repo, 'githooks', 'pre-commit');
    const content = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\necho team hook\n`;
    mkdirSync(path.dirname(tracked));
    writeFileSync(tracked, content);
    execFileSync('git', ['add', 'githooks/pre-commit'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'team hook'], { cwd: repo });
    writeManifest(repo, {
      version: 1,
      files: [{ path: 'githooks/pre-commit', sha256: digest(content), kind: 'hook' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNoHandDeletion(result.conflicts[0]?.guidance ?? '', 'githooks/pre-commit');
    expect(result.actions).toEqual([]);
    expect(readFileSync(tracked, 'utf8')).toBe(content);
  });

  it("refuses a hook entry naming a nested repository's .git/hooks/pre-commit that carries the marker, even with --force", () => {
    const repo = gitRepo();
    const sub = path.join(repo, 'sub');
    mkdirSync(sub);
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: sub });
    const nested = path.join(sub, '.git', 'hooks', 'pre-commit');
    const content = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\necho nested hook\n`;
    mkdirSync(path.dirname(nested), { recursive: true });
    writeFileSync(nested, content);
    writeManifest(repo, {
      version: 1,
      files: [{ path: 'sub/.git/hooks/pre-commit', sha256: digest('something else\n'), kind: 'hook' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNoHandDeletion(result.conflicts[0]?.guidance ?? '', 'sub/.git/hooks/pre-commit');
    expect(result.actions).toEqual([]);
    expect(readFileSync(nested, 'utf8')).toBe(content);
  });

  it('refuses a files entry at the .git file of a linked worktree, and the file survives', () => {
    const repo = gitRepo();
    const worktree = path.join(tempDir(), 'linked');
    execFileSync('git', ['worktree', 'add', '--quiet', '--detach', worktree], { cwd: repo });
    const dotGit = path.join(worktree, '.git');
    const pointer = readFileSync(dotGit, 'utf8');
    writeManifest(worktree, {
      version: 1,
      files: [{ path: '.git', sha256: digest(pointer), kind: 'policy' }],
      adopted: null,
    });

    const result = revertInit({ cwd: worktree, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-path-in-git-directory']);
    expect(readFileSync(dotGit, 'utf8')).toBe(pointer);
  });

  it('refuses a policy entry at the hook path when core.hooksPath is the root, and removes nothing', () => {
    // With the root as the hooks directory it is not guarded, so only the
    // hook-path rule stops a non-hook entry carrying the hook's digest.
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', '.'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const hook = readFileSync(hookPath, 'utf8');
    const policy = readFileSync(policyPath, 'utf8');
    writeManifest(repo, {
      version: 1,
      files: [
        { path: 'pre-commit', sha256: digest(hook), kind: 'policy' },
        { path: policyPath, sha256: digest(policy), kind: 'policy' },
      ],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-entry-at-hook-path']);
    expect(readFileSync(hookPath, 'utf8')).toBe(hook);
    expect(readFileSync(policyPath, 'utf8')).toBe(policy);
    expect(result.actions).toEqual([]);
  });

  it('refuses a policy entry at the husky tracked hook, and removes nothing', () => {
    const repo = huskyRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.husky', 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const hook = readFileSync(hookPath, 'utf8');
    const policy = readFileSync(policyPath, 'utf8');
    writeManifest(repo, {
      version: 1,
      files: [
        { path: '.husky/pre-commit', sha256: digest(hook), kind: 'policy' },
        { path: policyPath, sha256: digest(policy), kind: 'policy' },
      ],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-entry-at-hook-path']);
    expect(readFileSync(hookPath, 'utf8')).toBe(hook);
    expect(readFileSync(policyPath, 'utf8')).toBe(policy);
    expect(result.actions).toEqual([]);
  });

  it('leaves a hook another tool wrote over the one init wrote, and reverts the rest', () => {
    // init wrote the hook; lefthook (or the pre-commit framework) has since
    // written its own over it. That file is not conductor's to remove, and
    // it is not a reason to strand the policy file and the manifest either.
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const theirs = '#!/bin/sh\nlefthook run pre-commit "$@"\n';
    writeFileSync(hookPath, theirs);

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(true);
    expect(readFileSync(hookPath, 'utf8')).toBe(theirs);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
    const hookAction = result.actions.find((action) => action.path === '.git/hooks/pre-commit');
    expect(hookAction?.kind).toBe('skip');
    expect(hookAction?.detail).toMatch(/left alone/);
  });

  // Whether this platform lets a test make a symbolic link at all.
  const canSymlink = (() => {
    const dir = tempDir();
    try {
      symlinkSync('target', path.join(dir, 'probe'));
      return true;
    } catch {
      return false;
    }
  })();
  const withSymlinks = canSymlink ? it : it.skip;

  withSymlinks(
    'refuses a revert through a .guardrails link that stays inside the repository (skipped: symbolic links cannot be made here)',
    () => {
      // Inside the repository, so containment passes; the manifest read is
      // still not .guardrails/manifest.json itself, and a link like this one
      // can point at a directory git tracks.
      const repo = gitRepo();
      mkdirSync(path.join(repo, 'meta'));
      const manifest = `${JSON.stringify({ version: 1, files: [], adopted: null })}\n`;
      writeFileSync(path.join(repo, 'meta', 'manifest.json'), manifest);
      symlinkSync('meta', path.join(repo, '.guardrails'));

      const result = revertInit({ cwd: repo, pathValue: '' });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-not-at-its-path']);
      expect(readFileSync(path.join(repo, 'meta', 'manifest.json'), 'utf8')).toBe(manifest);
      expect(result.actions).toEqual([]);
    }
  );

  // A link whose own location is inside a guarded directory but whose target
  // is in the working tree: judged by the target alone, it passed as a
  // working-tree file, and rmSync then removed the LINK.
  function linkedHookScript(repo: string, linkDir: string): { link: string; script: string; body: string } {
    const script = path.join(repo, 'scripts', 'post-commit');
    const body = '#!/bin/sh\necho committed\n';
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, body);
    execFileSync('git', ['add', '--', 'scripts/post-commit'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'add a hook script'], { cwd: repo });
    const link = path.join(repo, linkDir, 'post-commit');
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(path.relative(path.dirname(link), script), link);
    return { link, script, body };
  }

  withSymlinks(
    'refuses a policy entry that is a link in .git/hooks to a working-tree script, and keeps both (skipped: symbolic links cannot be made here)',
    () => {
      const repo = gitRepo();
      const { link, script, body } = linkedHookScript(repo, path.join('.git', 'hooks'));
      writeManifest(repo, {
        version: 1,
        files: [{ path: '.git/hooks/post-commit', sha256: digest(body), kind: 'policy' }],
        adopted: null,
      });

      const result = revertInit({ cwd: repo, pathValue: '' });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-path-in-git-directory']);
      // Named by the entry, not by the script it points at.
      expect(result.conflicts[0].path).toBe('.git/hooks/post-commit');
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readFileSync(script, 'utf8')).toBe(body);
      expect(result.actions).toEqual([]);
    }
  );

  withSymlinks(
    'refuses a policy entry that is a link in a core.hooksPath directory to a working-tree script, and keeps both (skipped: symbolic links cannot be made here)',
    () => {
      const repo = gitRepo();
      execFileSync('git', ['config', 'core.hooksPath', 'githooks'], { cwd: repo });
      const { link, script, body } = linkedHookScript(repo, 'githooks');
      writeManifest(repo, {
        version: 1,
        files: [{ path: 'githooks/post-commit', sha256: digest(body), kind: 'policy' }],
        adopted: null,
      });

      const result = revertInit({ cwd: repo, pathValue: '' });

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-path-in-git-directory']);
      expect(result.conflicts[0].path).toBe('githooks/post-commit');
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readFileSync(script, 'utf8')).toBe(body);
      expect(result.actions).toEqual([]);
    }
  );

  it('still adopts a gate hook with --hook and restores it on revert', () => {
    const repo = gitRepo();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    mkdirSync(path.dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, original);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    expect(readFileSync(hookPath, 'utf8')).toContain(MANAGED_HOOK_MARKER);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(hookPath, 'utf8')).toBe(original);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
  });
});

// The CLI's --revert path routed to revertInit before dryRun was consulted,
// and revertInit had no dry-run branch, so --revert --dry-run performed a real
// destructive revert while its own help promised it would write nothing.
describe('revert honours --dry-run', () => {
  it('leaves every file byte for byte identical and still succeeds', () => {
    const repo = gitRepo();
    init(repo);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const hookBefore = readFileSync(hookPath, 'utf8');
    const policyBefore = readFileSync(policyPath, 'utf8');
    const manifestBefore = readFileSync(manifestPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '', dryRun: true });

    // A dry run of a revert that would fully succeed still reports success, so
    // the CLI exits 0.
    expect(result.ok).toBe(true);
    // Nothing moved.
    expect(readFileSync(hookPath, 'utf8')).toBe(hookBefore);
    expect(readFileSync(policyPath, 'utf8')).toBe(policyBefore);
    expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
    // And it still says what it would have removed.
    expect(result.actions.some((action) => action.kind === 'remove')).toBe(true);
  });

  it('restores nothing on disk when it would put an adopted hook back', () => {
    const repo = gitRepo();
    const original = `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`;
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), original);
    init(repo, { adopt: true });
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const umbrellaHook = readFileSync(hookPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '', dryRun: true });

    // The umbrella hook is still exactly there: nothing was removed and the
    // adopted hook was not written over it.
    expect(readFileSync(hookPath, 'utf8')).toBe(umbrellaHook);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('agrees with the real run about removing .guardrails when core.hooksPath is .guardrails', () => {
    // The hook and the manifest share the directory. The real run removes
    // the hook first, so the directory is empty and goes too.
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', '.guardrails'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    expect(existsSync(path.join(repo, '.guardrails', 'pre-commit'))).toBe(true);

    const dry = revertInit({ cwd: repo, pathValue: '', dryRun: true });
    const real = revertInit({ cwd: repo, pathValue: '' });

    expect(real.ok).toBe(true);
    expect(existsSync(path.join(repo, '.guardrails'))).toBe(false);
    expect(real.actions).toContainEqual({ kind: 'remove', path: '.guardrails', detail: 'removed, it was empty' });
    expect(dry.actions).toEqual(real.actions);
  });

  it('exits 0 through the real CLI and changes nothing, the way its help promises', () => {
    // The bug was in the CLI: --revert routed to revertInit before --dry-run
    // was consulted, so this exact invocation used to perform a real revert.
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
    const repo = gitRepo();
    init(repo);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const policyPath = path.join(repo, POLICY_FILE_NAME);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const before = [hookPath, policyPath, manifestPath].map((file) => readFileSync(file, 'utf8'));
    const pathValue = pathLedBy(shimDirWithGit());

    const result = spawnSync(
      process.execPath,
      [cli, 'init', '--revert', '--dry-run'],
      { cwd: repo, encoding: 'utf8', env: childEnv(pathValue) }
    );

    expect(result.status).toBe(0);
    expect([hookPath, policyPath, manifestPath].map((file) => readFileSync(file, 'utf8'))).toEqual(
      before
    );
  });
});

// A committed symlink is a manifest path init never wrote. Containment that
// only resolved the deepest EXISTING ancestor was bypassable: a dangling
// symlink (its target does not exist) reads as absent to existsSync, which
// follows it, so the path was judged a plain in-repo leaf, while writeFileSync
// and chmodSync DO follow the final link and land the write on the outside
// target. Every manifest path with a symlink component anywhere along it is now
// refused, caught with lstatSync, which does not follow.
describe('a manifest path through a symlink cannot escape the repository', () => {
  const digest = (content: string): string =>
    createHash('sha256').update(content).digest('hex');

  function writeManifest(repo: string, manifest: unknown): void {
    mkdirSync(path.join(repo, '.guardrails'), { recursive: true });
    writeFileSync(
      path.join(repo, MANIFEST_RELATIVE_PATH),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }

  function goneHook(repo: string) {
    return { path: path.join(repo, '.git', 'hooks', 'pre-commit'), sha256: digest('x'), kind: 'hook' };
  }

  it('refuses an adopted.path that is a committed dangling relative symlink', () => {
    const repo = gitRepo();
    // The link lives inside the repository and is committed; its relative
    // target is outside and does not exist, which is exactly what made
    // existsSync report the link absent.
    const outside = path.join(path.dirname(repo), 'DOTBASHRC');
    expect(existsSync(outside)).toBe(false);
    symlinkSync(path.join('..', 'DOTBASHRC'), path.join(repo, 'evil-link'));
    execFileSync('git', ['add', '--', 'evil-link'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'add a dangling link'], { cwd: repo });
    expect(execFileSync('git', ['ls-files', '--', 'evil-link'], { cwd: repo, encoding: 'utf8' }).trim()).toBe(
      'evil-link'
    );
    writeManifest(repo, {
      version: 1,
      files: [goneHook(repo)],
      adopted: { path: path.join(repo, 'evil-link'), content: '#!/bin/sh\necho pwned\n', product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    // The link's target was never written through.
    expect(existsSync(outside)).toBe(false);
    expect(result.actions.map((action) => action.kind)).not.toContain('restore');
  });

  it('refuses an adopted.path whose symlink points at an absolute outside target', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'ABSOLUTE-TARGET');
    symlinkSync(outside, path.join(repo, 'abs-link'));
    writeManifest(repo, {
      version: 1,
      files: [goneHook(repo)],
      adopted: { path: path.join(repo, 'abs-link'), content: 'x\n', product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses an adopted.path with a dangling symlink somewhere in the middle', () => {
    const repo = gitRepo();
    const outsideDir = path.join(tempDir(), 'outside-dir');
    // dlink -> a directory that does not exist. mkdirSync(recursive) on
    // dlink/sub would otherwise follow the link and build it outside.
    symlinkSync(outsideDir, path.join(repo, 'dlink'));
    writeManifest(repo, {
      version: 1,
      files: [goneHook(repo)],
      adopted: { path: path.join(repo, 'dlink', 'sub', 'file'), content: 'x\n', product: 'dep-guard' },
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    expect(existsSync(outsideDir)).toBe(false);
  });

  it('refuses a files[] path that is a committed dangling symlink, on the delete side', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'DELETE-TARGET');
    symlinkSync(outside, path.join(repo, 'del-link'));
    writeManifest(repo, {
      version: 1,
      files: [{ path: path.join(repo, 'del-link'), sha256: digest('x'), kind: 'policy' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository')).toBe(
      true
    );
    expect(result.actions.map((action) => action.kind)).not.toContain('remove');
  });

  it('still reverts an ordinary in-repo manifest with no symlink anywhere', () => {
    const repo = gitRepo();
    init(repo);

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });
});

describe('what init prints', () => {
  it('says the policy has no effect until it is on the base branch', () => {
    // The umbrella enforces nothing on a pull request until the policy file
    // it just wrote is on this repository's base branch: a pull request is
    // judged by the base branch's own copy, never by the one it proposes, so
    // the first pull request after adoption is inert. Into the default branch
    // the Action reports it as a proposal; into any other branch it is
    // could-not-run. Init says that once, here, rather than leaving it for
    // somebody to discover from their own first pull request.
    const repo = gitRepo();
    const result = init(repo);

    const output = renderInitHuman(result);

    expect(output).toContain(
      `Note: the pre-commit hook uses ${POLICY_FILE_NAME} from your working tree right away. ` +
        'On a pull request conductor reads it from the base branch instead, so nothing is enforced ' +
        'on a pull request until this file is merged there: the Action reports the first pull request ' +
        'that adds it to the default branch as a proposal, and one into any other branch as could-not-run.'
    );
  });

  it('repeats the note on a dry run and once init is already installed', () => {
    // Both are previews of the same adoption, so both need the same warning.
    const repo = gitRepo();

    expect(renderInitHuman(init(repo, { dryRun: true }))).toContain('could-not-run');

    init(repo);
    const second = init(repo);
    expect(second.alreadyInstalled).toBe(true);
    expect(renderInitHuman(second)).toContain('could-not-run');
  });

  it('leaves the note off a run that wrote nothing', () => {
    // On a conflict no policy file exists, so there is nothing to reach a base
    // branch and the note would be actively wrong.
    const result = init(tempDir());

    expect(result.ok).toBe(false);
    expect(renderInitHuman(result)).not.toContain('could-not-run');
    expect(renderInitHuman(result)).not.toContain('pre-commit hook uses');
  });
});

describe('the manifest is never written outside the repository', () => {
  const outsideConflict = (result: { conflicts: Array<{ reason: string }> }) =>
    result.conflicts.some((c) => c.reason === 'manifest-path-outside-repository');

  it('refuses a symlinked manifest file, writes nothing, and leaves the target alone', () => {
    const repo = gitRepo();
    const outside = path.join(tempDir(), 'outside-file.txt');
    writeFileSync(outside, 'not a manifest\n');
    mkdirSync(path.join(repo, '.guardrails'));
    symlinkSync(outside, path.join(repo, MANIFEST_RELATIVE_PATH));

    const result = applyInit(planInit({ cwd: repo, pathValue: '' }), { cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(outsideConflict(result)).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('not a manifest\n');
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  it('refuses a symlinked .guardrails directory, and creates nothing behind it', () => {
    const repo = gitRepo();
    const outsideDir = tempDir();
    symlinkSync(outsideDir, path.join(repo, '.guardrails'));

    const result = applyInit(planInit({ cwd: repo, pathValue: '' }), { cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(outsideConflict(result)).toBe(true);
    expect(existsSync(path.join(outsideDir, 'manifest.json'))).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
  });

  it('refuses a revert that would rewrite a manifest reached through a symlinked directory', () => {
    const repo = gitRepo();
    const outsideDir = tempDir();
    writeFileSync(path.join(repo, POLICY_FILE_NAME), 'version: 1\n# edited since init\n');
    const outsideManifest = `${JSON.stringify(
      {
        version: 1,
        files: [{ path: POLICY_FILE_NAME, sha256: createHash('sha256').update('other').digest('hex'), kind: 'policy' }],
        adopted: null,
      },
      null,
      2
    )}\n`;
    writeFileSync(path.join(outsideDir, 'manifest.json'), outsideManifest);
    symlinkSync(outsideDir, path.join(repo, '.guardrails'));

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.ok).toBe(false);
    expect(outsideConflict(result)).toBe(true);
    expect(readFileSync(path.join(outsideDir, 'manifest.json'), 'utf8')).toBe(outsideManifest);
  });

  it('still writes through a .guardrails link that stays inside the repository', () => {
    const repo = gitRepo();
    mkdirSync(path.join(repo, 'meta'));
    symlinkSync('meta', path.join(repo, '.guardrails'));

    const result = applyInit(planInit({ cwd: repo, pathValue: '' }), { cwd: repo, pathValue: '' });

    expect(result.ok).toBe(true);
    expect(existsSync(path.join(repo, 'meta', 'manifest.json'))).toBe(true);
  });
});

// osv design, test 16. Kills: init writing present-on-base: block (or the key
// under any other gate).
describe('init and the vulnerabilities gate present-on-base key', () => {
  it('writes present-on-base: report with its comment under the vulnerabilities gate only', () => {
    const repo = gitRepo();
    const result = init(repo);
    const policy = readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8');
    const vulnerabilities = policy.slice(policy.indexOf('  vulnerabilities:'), policy.indexOf('report:'));

    expect(result.ok).toBe(true);
    expect(vulnerabilities).toContain(
      [
        '    # On a pull request, findings already on the base branch are reported',
        '    # and do not block; only advisories the pull request introduces do.',
        '    # Set present-on-base: block to block on every known vulnerability.',
        '    present-on-base: report',
      ].join('\n')
    );
    expect(policy.match(/present-on-base:/g)).toHaveLength(2);
    expect(policy.slice(0, policy.indexOf('  vulnerabilities:'))).not.toContain('present-on-base: ');
    expect(parsePolicy(policy, POLICY_FILE_NAME).gates.vulnerabilities?.presentOnBase).toBe('report');
  });

  it('never rewrites an existing policy to add the key', () => {
    const repo = gitRepo();
    const existing = 'version: 1\ngates:\n  vulnerabilities:\n    product: osv-scanner\n';
    writeFileSync(path.join(repo, POLICY_FILE_NAME), existing);
    init(repo);
    expect(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8')).toBe(existing);
  });
});

/**
 * Issue 242: the hook re-checks, at every commit, each recorded path it is
 * about to use. Every test here runs the generated hook under /bin/sh, so
 * the find and id the runner has do the work: BSD find on macOS, GNU find
 * on the ubuntu CI job.
 */
describe('the hook re-checks each recorded path at every commit (issue 242)', () => {
  const ID = execFileSync('sh', ['-c', 'command -v id'], { encoding: 'utf8' }).trim();

  /** A node, an entry and a command directory, all 0755, under `parent`. */
  function chainUnder(parent: string): { node: string; entry: string; commandDir: string } {
    const node = shim(
      path.join(parent, 'n'),
      'node',
      '#!/bin/sh\necho "recorded node ran: $*" >&2\necho "recorded node PATH: $PATH" >&2\nexit 0\n'
    );
    const entry = path.join(parent, 'g', 'cli.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, '// stand-in conductor entry point\n');
    const commandDir = path.join(parent, 'c');
    shim(commandDir, 'dep-guard');
    for (const dir of [parent, path.dirname(node), path.dirname(entry), commandDir]) {
      chmodSync(dir, 0o755);
    }
    return { node, entry, commandDir };
  }

  function cleanParent(): string {
    const parent = realpathSync(tempDir());
    chmodSync(parent, 0o755);
    return parent;
  }

  function installHook(repo: string, runtime: Parameters<typeof renderHook>[0]): string {
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hook), { recursive: true });
    // privateGid left out: the one init would record here. Given, null
    // included, it is written as given, so a test can record none.
    const recorded =
      runtime === null
        ? null
        : { ...runtime, privateGid: runtime.privateGid === undefined ? expectedPrivateGid() : runtime.privateGid };
    writeFileSync(hook, renderHook(recorded));
    chmodSync(hook, 0o755);
    return hook;
  }

  /** A PATH directory with git, and a conductor that says it ran and with what PATH. */
  function pathWithConductor(code = 0): string {
    const dir = shimDirWithGit();
    shim(dir, 'conductor', `#!/bin/sh\necho "conductor on PATH ran: $*" >&2\necho "conductor on PATH saw PATH: $PATH" >&2\nexit ${code}\n`);
    return dir;
  }

  /**
   * The same PATH, led by a uname that answers `system`, so the hook takes
   * that operating system's group rule whatever the runner is (issue 269).
   * The hook asks "uname -s" through the PATH it was given.
   */
  function pathAs(system: 'Linux' | 'Darwin' | 'FreeBSD'): string {
    const dir = pathWithConductor();
    shim(dir, 'uname', `#!/bin/sh\necho ${system}\n`);
    return pathLedBy(dir);
  }

  /**
   * Gives every path listed a group `wanted` accepts and returns its gid.
   * The group they have is kept when it will do; otherwise one of this
   * account's own groups is used, which an owner may always change to.
   * Undefined when this account is in no such group.
   */
  function groupFor(wanted: (gid: number) => boolean, ...paths: string[]): number | undefined {
    const first = paths[0] as string;
    const now = statSync(first).gid;
    const gid = [now, ...(process.getgroups?.() ?? [])].find(wanted);
    if (gid === undefined) {
      return undefined;
    }
    for (const each of paths) {
      chownSync(each, statSync(each).uid, gid);
    }
    return gid;
  }

  const notWheelOrAdmin = (gid: number): boolean => gid !== 0 && gid !== 80;
  // The groups Darwin admits, when this account is in one: an admin account
  // on macOS is in 80. A hosted Linux runner is in neither.
  const WHEEL_OR_ADMIN = (process.getgroups?.() ?? []).find((gid) => gid === 0 || gid === 80);
  const IN_GROUP_ZERO = (process.getgroups?.() ?? []).includes(0);
  // CI's macOS job sets this to 1 (issue 274). A skip there would mean the
  // job proved nothing, so whatever keeps the Darwin admission case from
  // running on a real Mac fails it instead. Unset, nothing changes: the case
  // is skipped by name where this account is in neither group, and runs
  // under the stub uname elsewhere.
  const DARWIN_CASE_REQUIRED = process.env.CONDUCTOR_REQUIRE_DARWIN_GROUP_CASE === '1';
  const DARWIN_CASE_MISSING = [
    ...(process.platform === 'darwin' ? [] : [`this platform is ${process.platform}, not darwin`]),
    ...(WHEEL_OR_ADMIN === undefined ? ['this account is in neither group 0 nor group 80'] : []),
  ];
  const DARWIN_CASE_SKIPPED = WHEEL_OR_ADMIN === undefined && !DARWIN_CASE_REQUIRED;

  function runUnderSh(repo: string, hook: string, pathValue: string, extra: Record<string, string> = {}) {
    const env = { ...childEnv(pathValue), ...extra };
    if (extra.MSYSTEM === undefined) {
      delete env.MSYSTEM;
    }
    return spawnSync('/bin/sh', [hook], { cwd: repo, encoding: 'utf8', env });
  }

  function pathSeen(stderr: string): string[] {
    return (/(?:recorded node PATH|conductor on PATH saw PATH): (.*)/.exec(stderr)?.[1] ?? '').split(path.delimiter);
  }

  function lastLine(text: string): string {
    const lines = text.trim().split('\n');
    return lines[lines.length - 1] ?? '';
  }

  /**
   * Review of issue 255: a directory the hook puts on PATH (the node's
   * directory, the install, the command directory) is refused when it is
   * writable by everyone, sticky bit or not, since the sticky bit stops a
   * file being replaced but not a new one being added, and a gate is found
   * by name. Directories above them keep the sticky exception.
   */
  it.each(['node', 'install', 'command'] as const)(
    'does not put the recorded %s directory on PATH once it is writable by everyone, sticky bit or not (issue 255)',
    (which) => {
      const repo = gitRepo();
      const parent = cleanParent();
      const { node, entry, commandDir } = chainUnder(parent);
      const bin = path.join(parent, 'b');
      mkdirSync(bin);
      chmodSync(bin, 0o755);
      const hook = installHook(repo, { node, entry, bin, commandDir });
      const dir = which === 'node' ? path.dirname(node) : which === 'install' ? bin : commandDir;
      chmodSync(dir, 0o1777);
      try {
        const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

        expect(run.status).toBe(0);
        expect(pathSeen(run.stderr)).not.toContain(dir);
        expect(run.stderr).toContain(`${dir} is a symbolic link, is owned by a user other than you or root, or is writable by everyone`);
        if (which === 'node') {
          expect(run.stderr).toContain('conductor on PATH ran');
        } else {
          expect(run.stderr).toContain('recorded node ran');
        }
      } finally {
        chmodSync(dir, 0o755);
      }
    }
  );

  /**
   * Issue 269: init refuses a PATH directory that is group-writable outside
   * the groups that admit nobody else. The hook's per-commit check did not,
   * so chmod 775 or 1775 after init still put that directory on PATH and a
   * planted gate ran. The reproduction is the same as issue 255's, with
   * group write in place of write by everyone.
   *
   * Every case names the operating system the hook is to believe (pathAs)
   * and the gid it recorded, so each one runs the same way on the macOS
   * and the Linux runner: none depends on the group the runner's temporary
   * directory happens to have.
   */
  it.each(['node', 'install', 'command'] as const)(
    'does not put the recorded %s directory on PATH once it is group-writable by a group that admits others (issue 269)',
    (which) => {
      const repo = gitRepo();
      const parent = cleanParent();
      const { node, entry, commandDir } = chainUnder(parent);
      const bin = path.join(parent, 'b');
      mkdirSync(bin);
      chmodSync(bin, 0o755);
      // Linux with no private gid recorded: no group is admitted.
      const hook = installHook(repo, { node, entry, bin, commandDir, privateGid: null });
      const dir = which === 'node' ? path.dirname(node) : which === 'install' ? bin : commandDir;
      const planted = shim(dir, 'dep-guard', '#!/bin/sh\necho "planted gate ran" >&2\nexit 0\n');
      chmodSync(dir, 0o775);
      try {
        const run = runUnderSh(repo, hook, pathAs('Linux'));

        expect(run.status).toBe(0);
        expect(pathSeen(run.stderr)).not.toContain(dir);
        expect(run.stderr).not.toContain(`planted gate ran`);
        expect(run.stderr).toContain(`${dir} is a symbolic link, is owned by a user other than you or root, or is writable by everyone`);
        expect(run.stderr).toContain('writable by a group that admits other accounts');
        if (which === 'node') {
          expect(run.stderr).toContain('conductor on PATH ran');
        } else {
          expect(run.stderr).toContain('recorded node ran');
        }
        expect(planted).toBe(path.join(dir, 'dep-guard'));
        // That the refusal was asserted on this runner, in the CI log:
        // runner values only.
        process.stderr.write(
          `issue 269 hook check: ${process.platform} runner, hook told Linux with no gid recorded, ` +
            `${which} directory gid ${statSync(dir).gid} mode 0775: refused, as asserted\n`
        );
      } finally {
        chmodSync(dir, 0o755);
      }
    }
  );

  // Which of the two cases that need a group this account may not be in
  // ran, in the CI log, so a skipped one is seen and not assumed.
  beforeAll(() => {
    process.stderr.write(
      `issue 269 hook check: Darwin admission of wheel or admin ` +
        `${
          DARWIN_CASE_REQUIRED && DARWIN_CASE_MISSING.length > 0
            ? `REQUIRED and cannot run, ${DARWIN_CASE_MISSING.join('; ')}`
            : WHEEL_OR_ADMIN === undefined
              ? 'SKIPPED, this account is in neither group 0 nor group 80'
              : `runs, with gid ${WHEEL_OR_ADMIN}`
        }; ` +
        `a gid 0 directory on Linux ${IN_GROUP_ZERO ? 'runs' : 'SKIPPED, this account is not in group 0'}\n`
    );
  });

  it.each(['node', 'install', 'command'] as const)(
    'does not put the recorded %s directory on PATH once it is sticky and group-writable by a group that admits others (issue 269)',
    (which) => {
      const repo = gitRepo();
      const parent = cleanParent();
      const { node, entry, commandDir } = chainUnder(parent);
      const bin = path.join(parent, 'b');
      mkdirSync(bin);
      chmodSync(bin, 0o755);
      const hook = installHook(repo, { node, entry, bin, commandDir, privateGid: null });
      const dir = which === 'node' ? path.dirname(node) : which === 'install' ? bin : commandDir;
      chmodSync(dir, 0o1775);
      try {
        const run = runUnderSh(repo, hook, pathAs('Linux'));

        expect(run.status).toBe(0);
        expect(pathSeen(run.stderr)).not.toContain(dir);
        expect(run.stderr).toContain('writable by a group that admits other accounts');
      } finally {
        chmodSync(dir, 0o755);
      }
    }
  );

  /**
   * Who the hook refuses for one group-writable command directory, by the
   * operating system it believes and the gid it recorded. `recorded` is
   * given the directory's own gid, so a case can record that gid, another,
   * or a spelling of it the hook must not read as a gid.
   */
  it.each([
    ['Linux with another gid recorded', 'Linux', (gid: number) => String(gid + 1)],
    ['Linux with the gid recorded behind a leading zero', 'Linux', (gid: number) => `0${gid}`],
    ['Linux with gid 0 recorded', 'Linux', () => '0'],
    ['Linux with a recorded value that is not a number', 'Linux', (gid: number) => `${gid}x`],
    ['an operating system that is neither Linux nor Darwin, with the gid recorded', 'FreeBSD', (gid: number) => String(gid)],
    ['Darwin when the group is neither wheel nor admin, with the gid recorded', 'Darwin', (gid: number) => String(gid)],
  ] as const)('refuses a group-writable command directory on %s (issue 269)', (_label, system, recorded) => {
    const repo = gitRepo();
    const parent = cleanParent();
    const { node, entry, commandDir } = chainUnder(parent);
    const gid = groupFor(notWheelOrAdmin, commandDir);
    expect(gid).toBeDefined();
    const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: recorded(gid as number) });
    // With the sticky bit too: on a directory the hook puts on PATH it
    // excuses nothing, and only the check over those directories alone
    // says so.
    for (const mode of [0o775, 0o1775]) {
      chmodSync(commandDir, mode);
      try {
        const run = runUnderSh(repo, hook, pathAs(system));

        expect(run.status).toBe(0);
        expect(run.stderr).toContain('recorded node ran');
        expect(pathSeen(run.stderr)).not.toContain(commandDir);
        expect(run.stderr).toContain('writable by a group that admits other accounts');
      } finally {
        chmodSync(commandDir, 0o755);
      }
    }
  });

  it('still puts a recorded PATH directory on PATH when it is group-writable by the private gid recorded on Linux (issue 269)', () => {
    const repo = gitRepo();
    const parent = cleanParent();
    const { node, entry, commandDir } = chainUnder(parent);
    const gid = groupFor((each) => each !== 0, commandDir, entry);
    expect(gid).toBeDefined();
    const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: String(gid) });
    chmodSync(commandDir, 0o775);
    chmodSync(entry, 0o664);
    try {
      const run = runUnderSh(repo, hook, pathAs('Linux'));

      expect(run.status).toBe(0);
      expect(run.stderr).toContain('recorded node ran');
      expect(run.stderr).not.toContain('writable by a group');
      expect(pathSeen(run.stderr)).toContain(commandDir);
    } finally {
      chmodSync(commandDir, 0o755);
      chmodSync(entry, 0o644);
    }
  });

  // Darwin admits wheel (0) and admin (80) and records no gid. Making a
  // directory one of those needs an account that is in one, which an admin
  // account on macOS is and a hosted Linux runner is not: there this is
  // skipped by name, and the refusal half above still runs. CI's macOS job
  // runs it and requires it (DARWIN_CASE_REQUIRED).
  (DARWIN_CASE_SKIPPED ? it.skip : it)(
    `still puts a recorded PATH directory on PATH when it is group-writable by wheel or admin on Darwin (issue 269)${
      DARWIN_CASE_SKIPPED ? ' (skipped: this account is in neither group 0 nor group 80)' : ''
    }`,
    () => {
      if (DARWIN_CASE_REQUIRED && DARWIN_CASE_MISSING.length > 0) {
        throw new Error(
          `CONDUCTOR_REQUIRE_DARWIN_GROUP_CASE=1, but the Darwin admission case cannot run here: ${DARWIN_CASE_MISSING.join('; ')}`
        );
      }
      const repo = gitRepo();
      const parent = cleanParent();
      const { node, entry, commandDir } = chainUnder(parent);
      expect(groupFor((each) => each === WHEEL_OR_ADMIN, commandDir)).toBe(WHEEL_OR_ADMIN);
      const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: null });
      chmodSync(commandDir, 0o775);
      try {
        const run = runUnderSh(repo, hook, pathAs('Darwin'));

        expect(run.status).toBe(0);
        expect(run.stderr).toContain('recorded node ran');
        expect(run.stderr).not.toContain('writable by a group');
        expect(pathSeen(run.stderr)).toContain(commandDir);
      } finally {
        chmodSync(commandDir, 0o755);
      }
    }
  );

  // Linux never admits gid 0, recorded or not. A directory in group 0 needs
  // an account that is in it; elsewhere this is skipped by name, and the
  // leading-zero case above pins the same line of the hook.
  (IN_GROUP_ZERO ? it : it.skip)(
    `refuses a command directory group-writable by gid 0 on Linux even with gid 0 recorded (issue 269)${
      IN_GROUP_ZERO ? '' : ' (skipped: this account is not in group 0)'
    }`,
    () => {
      const repo = gitRepo();
      const parent = cleanParent();
      const { node, entry, commandDir } = chainUnder(parent);
      expect(groupFor((each) => each === 0, commandDir)).toBe(0);
      const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: '0' });
      chmodSync(commandDir, 0o775);
      try {
        const run = runUnderSh(repo, hook, pathAs('Linux'));

        expect(pathSeen(run.stderr)).not.toContain(commandDir);
        expect(run.stderr).toContain('writable by a group that admits other accounts');
      } finally {
        chmodSync(commandDir, 0o755);
      }
    }
  );

  it('does not run a recorded entry that is sticky and group-writable by a group that admits others (issue 269)', () => {
    const repo = gitRepo();
    const parent = cleanParent();
    const { node, entry, commandDir } = chainUnder(parent);
    const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: null });
    chmodSync(entry, 0o1664);
    try {
      // The sticky bit has to be on the file for this to test what it says.
      expect(statSync(entry).mode & 0o7777).toBe(0o1664);
      const run = runUnderSh(repo, hook, pathAs('Linux'));

      expect(run.status).toBe(0);
      expect(run.stderr).toContain('conductor on PATH ran');
      expect(run.stderr).not.toContain('recorded node ran');
      expect(run.stderr).toContain('writable by a group that admits other accounts');
    } finally {
      chmodSync(entry, 0o644);
    }
  });

  it('does not run a recorded entry that is sticky and writable by everyone: the sticky bit excuses a directory only (issue 269)', () => {
    const repo = gitRepo();
    const parent = cleanParent();
    const { node, entry, commandDir } = chainUnder(parent);
    const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: null });
    // Writable by everyone and not by the group, so only the first check,
    // the one for write by everyone, can be what refuses it.
    chmodSync(entry, 0o1646);
    try {
      expect(statSync(entry).mode & 0o7777).toBe(0o1646);
      const run = runUnderSh(repo, hook, pathAs('Linux'));

      expect(run.status).toBe(0);
      expect(run.stderr).toContain('conductor on PATH ran');
      expect(run.stderr).not.toContain('recorded node ran');
      expect(run.stderr).toContain(`${entry} is a symbolic link, is owned by a user other than you or root, or is writable by everyone`);
    } finally {
      chmodSync(entry, 0o644);
    }
  });

  it.each([
    ['refuses a recorded path under a group-writable directory', 0o775, false],
    ['accepts a recorded path under a group-writable directory with the sticky bit', 0o1775, true],
  ] as const)('%s (issue 269)', (_label, mode, used) => {
    const repo = gitRepo();
    const parent = cleanParent();
    const shared = path.join(parent, 'shared');
    mkdirSync(shared);
    const { node, entry, commandDir } = chainUnder(shared);
    const hook = installHook(repo, { node, entry, bin: null, commandDir, privateGid: null });
    chmodSync(shared, mode);
    try {
      const run = runUnderSh(repo, hook, pathAs('Linux'));

      expect(run.status).toBe(0);
      if (used) {
        expect(run.stderr).toContain('recorded node ran');
        expect(pathSeen(run.stderr)).toContain(commandDir);
      } else {
        expect(run.stderr).toContain('conductor on PATH ran');
        expect(run.stderr).toContain(`${shared} is a symbolic link`);
        expect(pathSeen(run.stderr)).not.toContain(commandDir);
      }
    } finally {
      chmodSync(shared, 0o755);
    }
  });

  it('still accepts a sticky directory writable by everyone above a recorded path, as /tmp is (issue 255)', () => {
    const repo = gitRepo();
    const parent = cleanParent();
    const sticky = path.join(parent, 'shared');
    mkdirSync(sticky);
    const { node, entry, commandDir } = chainUnder(sticky);
    chmodSync(sticky, 0o1777);
    try {
      const hook = installHook(repo, { node, entry, bin: null, commandDir });
      const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

      expect(run.status).toBe(0);
      expect(run.stderr).toContain('recorded node ran');
      expect(pathSeen(run.stderr)).toContain(path.dirname(node));
      expect(pathSeen(run.stderr)).toContain(commandDir);
    } finally {
      chmodSync(sticky, 0o755);
    }
  });

  it('runs the recorded pair and appends the command directory when every prefix is clean, saying nothing', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run --staged --stage commit`);
    const seen = pathSeen(run.stderr);
    expect(seen[seen.length - 1]).toBe(recorded.commandDir);
    expect(run.stderr).not.toMatch(/^conductor: /m);
  });

  it('uses no recorded path that runs through a symbolic link, falls back to PATH, and names the link', () => {
    const repo = gitRepo();
    const real = cleanParent();
    chainUnder(real);
    // The recorded paths as they would read after a directory on the way
    // was replaced by a link: init records resolved paths, so a link here
    // is something that changed since.
    const link = path.join(cleanParent(), 'swapped');
    symlinkSync(real, link);
    const viaLink = {
      node: path.join(link, 'n', 'node'),
      entry: path.join(link, 'g', 'cli.js'),
      bin: null,
      commandDir: path.join(link, 'c'),
    };
    const hook = installHook(repo, viaLink);

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran: run --staged --stage commit');
    const seen = pathSeen(run.stderr);
    expect(seen).not.toContain(viaLink.commandDir);
    expect(seen).not.toContain(path.dirname(viaLink.node));
    expect(run.stderr).toContain(`the command directory recorded at init, ${viaLink.commandDir},`);
    expect(run.stderr).toContain(`${link} is a symbolic link`);
    expect(run.stderr).toContain(`the node recorded at init, ${viaLink.node},`);
  });

  it('blocks the commit with one last line naming the node when a link is on its way and no conductor is on PATH', () => {
    const repo = gitRepo();
    const real = cleanParent();
    chainUnder(real);
    const link = path.join(cleanParent(), 'swapped');
    symlinkSync(real, link);
    const node = path.join(link, 'n', 'node');
    const hook = installHook(repo, { node, entry: path.join(link, 'g', 'cli.js'), bin: null, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(1);
    expect(run.stderr).not.toContain('recorded node ran');
    const last = lastLine(run.stderr);
    expect(last).toMatch(/^conductor: command not found, so this commit was NOT checked by any guardrail gate: /);
    expect(last).toContain(node);
    expect(last).not.toMatch(/\. /);
  });

  it('drops only the chain under a world-writable directory without the sticky bit, and keeps the rest', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const commandDir = path.join(open, 'c');
    shim(commandDir, 'dep-guard');
    chmodSync(commandDir, 0o755);
    const hook = installHook(repo, { ...recorded, bin: null, commandDir });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    const seen = pathSeen(run.stderr);
    expect(seen).not.toContain(commandDir);
    expect(seen[seen.length - 1]).toBe(path.dirname(recorded.node));
    expect(run.stderr).toContain(`the command directory recorded at init, ${commandDir},`);
    expect(run.stderr).toContain(`${open} is a symbolic link, is owned by a user other than you or root, or is writable by everyone without the sticky bit`);
    expect(run.stderr).not.toContain('the node recorded at init');
  });

  it('keeps a chain whose world-writable directory has the sticky bit, as /tmp does', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const sticky = path.join(cleanParent(), 'sticky');
    mkdirSync(sticky);
    chmodSync(sticky, 0o1777);
    const commandDir = path.join(sticky, 'c');
    shim(commandDir, 'dep-guard');
    chmodSync(commandDir, 0o755);
    const hook = installHook(repo, { ...recorded, bin: null, commandDir });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    const seen = pathSeen(run.stderr);
    expect(seen[seen.length - 1]).toBe(commandDir);
    expect(run.stderr).not.toMatch(/^conductor: /m);
  });

  it('falls back to PATH when the node is under a world-writable directory, and does not put its directory on PATH', () => {
    const repo = gitRepo();
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    const recorded = chainUnder(open);
    chmodSync(open, 0o777);
    const hook = installHook(repo, { node: recorded.node, entry: recorded.entry, bin: null, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor(1)));

    // The status of the conductor that ran is passed through.
    expect(run.status).toBe(1);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran');
    expect(pathSeen(run.stderr)).not.toContain(path.dirname(recorded.node));
    expect(run.stderr).toContain(`the node recorded at init, ${recorded.node},`);
    expect(lastLine(run.stderr)).toMatch(/^conductor: a gate blocked this commit/);
  });

  // The one test here with a stand-in for a system tool: a path owned by
  // another uid cannot be made without root, so a fake id says the
  // committer is uid 4242, and every path this test made, owned by the
  // real user, reads as another user's.
  it('uses no recorded path owned by another user, using a fake id since the test cannot chown', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const dir = pathWithConductor();
    shim(dir, 'id', '#!/bin/sh\nif [ "$1" = "-u" ]; then echo 4242; exit 0; fi\nexit 1\n');
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran');
    const seen = pathSeen(run.stderr);
    expect(seen).not.toContain(recorded.commandDir);
    expect(seen).not.toContain(path.dirname(recorded.node));
    expect(run.stderr).toContain(`the command directory recorded at init, ${recorded.commandDir},`);
  });

  it('uses the find and id in /usr/bin or /bin when PATH has none, and runs a clean recorded pair', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    // The whole PATH: git and the conductor on PATH; no find, no id.
    const dir = pathWithConductor();
    expect(spawnSync('/bin/sh', ['-c', 'command -v find || command -v id'], { env: childEnv(dir) }).status).not.toBe(0);
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, dir);

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(run.stderr)).toContain(recorded.commandDir);
    expect(run.stderr).not.toMatch(/^conductor: /m);
  });

  it('says in one line that the recorded paths could not be checked when no find or id is found anywhere, uses none of them, and falls back to PATH', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    // /usr/bin/find and /usr/bin/id exist on every machine this runs on, so
    // the hook's two fallback directories are swapped for one that does not.
    const fallback = 'for conductor_t in "/usr/bin/$1" "/bin/$1"; do';
    const text = renderHook({ ...recorded, bin: null });
    expect(text.split(fallback)).toHaveLength(2);
    const hook = installHook(repo, { ...recorded, bin: null });
    writeFileSync(hook, text.replace(fallback, 'for conductor_t in "/nonexistent-242/$1"; do'));

    const run = runUnderSh(repo, hook, pathWithConductor());

    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran: run --staged --stage commit');
    expect(pathSeen(run.stderr)).not.toContain(recorded.commandDir);
    expect(pathSeen(run.stderr)).not.toContain(path.dirname(recorded.node));
    const said = run.stderr.split('\n').filter((line) => line.startsWith('conductor: '));
    expect(said).toEqual([
      'conductor: the paths recorded at init could not be checked, because find or id was not found on PATH, in /usr/bin or in /bin, so they are not used.',
    ]);
    expect(run.stderr).not.toContain('re-run');

    // With no conductor on PATH either, the commit is blocked for that, and
    // the last line names both and still does not say to re-run init.
    const blocked = runUnderSh(repo, hook, shimDirWithGit());
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).not.toContain('recorded node ran');
    expect(lastLine(blocked.stderr)).toMatch(/^conductor: command not found, so this commit was NOT checked by any guardrail gate: the paths recorded at init could not be checked, because find or id was not found/);
    expect(blocked.stderr).not.toContain('re-run');
  });

  it('counts every path as failed when the find it found fails, and falls back to PATH', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const dir = pathWithConductor();
    shim(dir, 'find', '#!/bin/sh\nexit 2\n');
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran');
    expect(pathSeen(run.stderr)).not.toContain(recorded.commandDir);
    expect(run.stderr).toContain(`the node recorded at init, ${recorded.node}, could not be checked (find or id failed)`);
  });

  it('never uses a recorded path that was not there when it was checked, even when it is there by the time it would be used', () => {
    // The reviewer's race: the node and the command directory recorded at
    // init are gone, under a directory anyone can write in. A find first on
    // PATH stands for whoever makes them while the check runs.
    const repo = gitRepo();
    const clean = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const node = path.join(open, 'n', 'node');
    const commandDir = path.join(open, 'c');
    const marker = path.join(cleanParent(), 'planted-node-ran');
    const realFind = execFileSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim();
    const dir = pathWithConductor();
    shim(
      dir,
      'find',
      [
        '#!/bin/sh',
        `mkdir -p '${path.dirname(node)}' '${commandDir}'`,
        `printf '#!/bin/sh\\ntouch ${marker}\\necho "planted node ran" >&2\\n' > '${node}'`,
        `chmod 755 '${node}'`,
        `printf '#!/bin/sh\\nexit 0\\n' > '${commandDir}/dep-guard'`,
        `chmod 755 '${commandDir}/dep-guard'`,
        `exec ${realFind} "$@"`,
        '',
      ].join('\n')
    );
    const hook = installHook(repo, { node, entry: clean.entry, bin: null, commandDir });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(existsSync(node)).toBe(true);
    expect(existsSync(marker)).toBe(false);
    expect(run.stderr).not.toContain('planted node ran');
    expect(run.stderr).toContain('conductor on PATH ran');
    expect(run.status).toBe(0);
    expect(pathSeen(run.stderr)).not.toContain(commandDir);
    expect(pathSeen(run.stderr)).not.toContain(path.dirname(node));
    expect(run.stderr).toContain(`the node recorded at init, ${node}, was not there when this hook checked it, so it is not used, and ${open}, where it could be made, is`);
    expect(run.stderr).toContain(`the command directory recorded at init, ${commandDir}, was not there when this hook checked it`);
  });

  /** A find first on PATH that runs `script` during the check, then the real find. */
  function findThatAlsoRuns(dir: string, script: string[]): void {
    const realFind = execFileSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim();
    shim(dir, 'find', ['#!/bin/sh', ...script, `exec ${realFind} "$@"`, ''].join('\n'));
  }

  it('does not put on PATH a recorded install that was not there when the decision to use it was made, and appeared during the check', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const bin = path.join(open, 'bin');
    const dir = pathWithConductor();
    findThatAlsoRuns(dir, [`mkdir -p '${bin}'`]);
    const hook = installHook(repo, { ...recorded, bin, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(existsSync(bin)).toBe(true);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(run.stderr)).not.toContain(bin);
  });

  it("does not put on PATH a recorded install left unchecked because the checkout had a node_modules/.bin, when that is gone by the time PATH is built", () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const checkoutBin = path.join(repo, 'node_modules', '.bin');
    mkdirSync(checkoutBin, { recursive: true });
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const bin = path.join(open, 'bin');
    mkdirSync(bin);
    chmodSync(bin, 0o755);
    const dir = pathWithConductor();
    findThatAlsoRuns(dir, [`rm -rf '${path.join(repo, 'node_modules')}'`]);
    const hook = installHook(repo, { ...recorded, bin, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(existsSync(checkoutBin)).toBe(false);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(run.stderr)).not.toContain(bin);
  });

  it("never runs a recorded entry left unchecked because the checkout had its own conductor, when that conductor is gone by the time one is chosen", () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const own = shim(path.join(repo, 'node_modules', '.bin'), 'conductor', '#!/bin/sh\necho "checkout conductor ran" >&2\nexit 0\n');
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const entry = path.join(open, 'cli.js');
    writeFileSync(entry, '// never checked\n');
    const dir = pathWithConductor();
    findThatAlsoRuns(dir, [`rm -f '${own}'`]);
    const hook = installHook(repo, { node: recorded.node, entry, bin: null, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir));

    expect(existsSync(own)).toBe(false);
    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).not.toContain('checkout conductor ran');
    expect(run.stderr).toContain('conductor on PATH ran: run --staged --stage commit');
    expect(run.status).toBe(0);
  });

  it('names the directory where a gone node could be made when that directory fails the check', () => {
    const repo = gitRepo();
    const clean = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const node = path.join(open, 'n', 'node');
    const hook = installHook(repo, { node, entry: clean.entry, bin: null, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('conductor on PATH ran');
    expect(run.stderr).toContain(`the node recorded at init, ${node}, was not there when this hook checked it, so it is not used, and ${open}, where it could be made, is`);
  });

  it('checks before it changes PATH, so a find and an id in the recorded install are never the ones used', () => {
    const repo = gitRepo();
    const clean = cleanParent();
    // The recorded install a checkout with no node_modules falls back to,
    // holding a find that reports nothing and an id that says root.
    const bin = path.join(clean, 'bin');
    shim(bin, 'find', '#!/bin/sh\nexit 0\n');
    shim(bin, 'id', '#!/bin/sh\necho 0\n');
    chmodSync(bin, 0o755);
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    const recorded = chainUnder(open);
    chmodSync(open, 0o777);
    const hook = installHook(repo, { node: recorded.node, entry: recorded.entry, bin, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.stderr).not.toContain('recorded node ran');
    expect(run.stderr).toContain('conductor on PATH ran');
    // The recorded install itself is clean, so it is still put first.
    expect(pathSeen(run.stderr)[0]).toBe(bin);
    expect(run.status).toBe(0);
  });

  it('does not put a recorded install under a world-writable directory on PATH', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const bin = path.join(open, 'bin');
    shim(bin, 'conductor', '#!/bin/sh\necho "recorded install conductor ran" >&2\nexit 0\n');
    chmodSync(bin, 0o755);
    const hook = installHook(repo, { node: recorded.node, entry: recorded.entry, bin, commandDir: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(run.stderr)).not.toContain(bin);
    expect(run.stderr).toContain(`the install recorded at init, ${bin},`);
  });

  it("does not check the entry when the checkout's own conductor runs, and still checks what goes on PATH", () => {
    const repo = gitRepo();
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    shim(
      path.join(repo, 'node_modules', '.bin'),
      'conductor',
      '#!/bin/sh\necho "checkout conductor ran" >&2\necho "conductor on PATH saw PATH: $PATH" >&2\nexit 0\n'
    );
    const recorded = chainUnder(cleanParent());
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const entry = path.join(open, 'cli.js');
    writeFileSync(entry, '// unused\n');
    const commandDir = path.join(open, 'c');
    shim(commandDir, 'dep-guard');
    const hook = installHook(repo, { node: recorded.node, entry, bin: null, commandDir });

    const run = runUnderSh(repo, hook, pathLedBy(shimDirWithGit()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain('checkout conductor ran');
    expect(run.stderr).not.toContain('the conductor recorded at init');
    const seen = pathSeen(run.stderr);
    expect(seen[seen.length - 1]).toBe(path.dirname(recorded.node));
    expect(seen).not.toContain(commandDir);
    expect(run.stderr).toContain(`the command directory recorded at init, ${commandDir},`);
  });

  it('skips the check under Git for Windows, recognised by MSYSTEM', () => {
    const repo = gitRepo();
    const recorded = chainUnder(cleanParent());
    const dir = pathWithConductor();
    shim(dir, 'id', '#!/bin/sh\necho 4242\n');
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, pathLedBy(dir), { MSYSTEM: 'MINGW64' });

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(run.stderr).not.toMatch(/^conductor: /m);
  });

  // dash where it is installed and is not already /bin/sh (macOS ships it
  // beside a bash /bin/sh); on ubuntu /bin/sh is dash, so it runs once.
  const SHELLS = [...new Set(['/bin/sh', '/bin/dash'].filter((shell) => existsSync(shell)).map((shell) => realpathSync(shell)))];
  it.each(SHELLS)('drops a linked node and a world-writable command directory, and keeps a clean chain, under %s', (shell) => {
    const repo = gitRepo();
    const real = cleanParent();
    const recorded = chainUnder(real);
    const link = path.join(cleanParent(), 'swapped');
    symlinkSync(real, link);
    const open = path.join(cleanParent(), 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const openDir = path.join(open, 'c');
    shim(openDir, 'dep-guard');
    const hook = installHook(repo, { node: path.join(link, 'n', 'node'), entry: recorded.entry, bin: null, commandDir: openDir });
    const env = childEnv(pathLedBy(pathWithConductor()));
    delete env.MSYSTEM;

    const bad = spawnSync(shell, [hook], { cwd: repo, encoding: 'utf8', env });
    expect(bad.status).toBe(0);
    expect(bad.stderr).toContain('conductor on PATH ran');
    expect(bad.stderr).toContain(`${link} is a symbolic link`);
    expect(bad.stderr).toContain(`${open} is a symbolic link`);
    expect(pathSeen(bad.stderr)).not.toContain(openDir);

    writeFileSync(hook, renderHook({ ...recorded, bin: null }));
    const good = spawnSync(shell, [hook], { cwd: repo, encoding: 'utf8', env });
    expect(good.status).toBe(0);
    expect(good.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(good.stderr)).toContain(recorded.commandDir);
    expect(good.stderr).not.toMatch(/^conductor: /m);
  });

  it('holds a recorded path with spaces, quotes, a glob and $(...) in it as one path', () => {
    const repo = gitRepo();
    const odd = path.join(cleanParent(), "it's * a $(touch pwned) dir");
    mkdirSync(odd);
    const recorded = chainUnder(odd);
    const hook = installHook(repo, { ...recorded, bin: null });

    const run = runUnderSh(repo, hook, pathLedBy(pathWithConductor()));

    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`recorded node ran: ${recorded.entry} run`);
    expect(pathSeen(run.stderr)).toContain(recorded.commandDir);
    expect(existsSync(path.join(repo, 'pwned'))).toBe(false);
  });
});

/**
 * The hook body 1.2.0 shipped with nothing recorded, byte for byte (issue
 * 242): renderHook(null) as the v1.2.0 source has it. 1.2.0 records into
 * four lines of it, so a 1.2.0 hook is recognised with those lines emptied.
 */
describe('re-init over the hook body 1.2.0 actually shipped', () => {
  const V120_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.2.0-pre-commit.sh'), 'utf8');
  const V120_RECORDED = V120_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'")
    .replace("conductor_command_dir=''", "conductor_command_dir='/opt/probe/g/bin'");

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text);
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker', () => {
    expect(V120_HOOK).not.toBe(renderHook(null));
    expect(V120_RECORDED).not.toBe(V120_HOOK);
    expect(V120_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(createHash('sha256').update(V120_HOOK).digest('hex')).toBe(
      '65a47d534a675080bb258f504b9efb10c313188cd3292413daa04efe5735d219'
    );
  });

  it.each([
    ['nothing recorded', V120_HOOK],
    ['a recorded runtime and command directory', V120_RECORDED],
  ])('updates a 1.2.0 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  it.each([
    ['a line appended', `${V120_RECORDED}echo edited\n`],
    ['a command after a recorded value', V120_RECORDED.replace("'/opt/probe/g/bin'", "'/opt/probe/g/bin'; touch pwned")],
  ])('still refuses a 1.2.0 hook somebody edited with %s, with no manifest', (_label, text) => {
    expect(init(hookWith(text)).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * The hook body 1.2.1 shipped with nothing recorded, byte for byte (issue
 * 255): renderHook(null) as the v1.2.1 source has it, the first body that
 * re-checks its recorded paths at every commit. Recognised the same way as
 * 1.2.0's, with its four recorded lines emptied.
 */
describe('re-init over the hook body 1.2.1 actually shipped', () => {
  const V121_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.2.1-pre-commit.sh'), 'utf8');
  const V121_RECORDED = V121_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'")
    .replace("conductor_command_dir=''", "conductor_command_dir='/opt/probe/g/bin'");

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text);
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker', () => {
    expect(V121_HOOK).not.toBe(renderHook(null));
    expect(V121_RECORDED).not.toBe(V121_HOOK);
    expect(V121_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(createHash('sha256').update(V121_HOOK).digest('hex')).toBe(
      '2194a714a3644578e50a4585609c66cf4bdf46e4decdf78dd0df6a11d3137c6e'
    );
  });

  it.each([
    ['nothing recorded', V121_HOOK],
    ['a recorded runtime and command directory', V121_RECORDED],
  ])('updates a 1.2.1 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  it.each([
    ['a line appended', `${V121_RECORDED}echo edited\n`],
    ['a command after a recorded value', V121_RECORDED.replace("'/opt/probe/g/bin'", "'/opt/probe/g/bin'; touch pwned")],
  ])('still refuses a 1.2.1 hook somebody edited with %s, with no manifest', (_label, text) => {
    expect(init(hookWith(text)).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * The hook body 1.2.2 shipped with nothing recorded, byte for byte (issue
 * 269): renderHook(null) as the v1.2.2 source has it, the last body before
 * the hook re-checked group write at commit. Recognised the same way as
 * 1.2.1's, with its four recorded lines emptied.
 */
describe('re-init over the hook body 1.2.2 actually shipped', () => {
  const V122_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.2.2-pre-commit.sh'), 'utf8');
  const V122_RECORDED = V122_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'")
    .replace("conductor_command_dir=''", "conductor_command_dir='/opt/probe/g/bin'");

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text);
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker', () => {
    expect(V122_HOOK).not.toBe(renderHook(null));
    expect(V122_RECORDED).not.toBe(V122_HOOK);
    expect(V122_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(createHash('sha256').update(V122_HOOK).digest('hex')).toBe(
      '6f97dc3795538ef34afde3404506dce5a9ababcd3813e8479edd2fee9257d598'
    );
  });

  it.each([
    ['nothing recorded', V122_HOOK],
    ['a recorded runtime and command directory', V122_RECORDED],
  ])('updates a 1.2.2 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  it.each([
    ['a line appended', `${V122_RECORDED}echo edited\n`],
    ['a command after a recorded value', V122_RECORDED.replace("'/opt/probe/g/bin'", "'/opt/probe/g/bin'; touch pwned")],
  ])('still refuses a 1.2.2 hook somebody edited with %s, with no manifest', (_label, text) => {
    expect(init(hookWith(text)).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * The hook body 1.2.3 through 1.4.0 shipped with nothing recorded, byte for
 * byte: renderHook(null) as the v1.4.0 source has it (src/init.ts does not
 * differ between the v1.2.3 and v1.4.0 tags), the last body before the
 * hook's git call carried safe.bareRepository. Recognised the same way as
 * 1.2.2's, with its five recorded lines emptied, so a hook an installed
 * 1.4.0 wrote is updated in place and reverted exactly as before.
 */
describe('re-init over the hook body 1.4.0 actually shipped', () => {
  const V140_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.4.0-pre-commit.sh'), 'utf8');
  const V140_RECORDED = V140_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'")
    .replace("conductor_command_dir=''", "conductor_command_dir='/opt/probe/g/bin'")
    .replace("conductor_private_gid=''", "conductor_private_gid='1000'");
  const digest = (content: string): string => createHash('sha256').update(content).digest('hex');

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text, { mode: 0o755 });
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker and the old exit 2 line', () => {
    expect(V140_HOOK).not.toBe(renderHook(null));
    expect(V140_RECORDED).not.toBe(V140_HOOK);
    expect(V140_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(V140_HOOK).toContain('so NOTHING was checked and this commit was not verified by any gate');
    expect(renderHook(null)).not.toContain('so NOTHING was checked and this commit');
    expect(digest(V140_HOOK)).toBe('6723cb0d9ec5fdcf9ddd8474359bc4af27057fed36b75a8b7cd9e9ac6ec8352c');
  });

  it.each([
    ['nothing recorded', V140_HOOK],
    ['a recorded runtime, command directory and private gid', V140_RECORDED],
  ])('updates a 1.4.0 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  /** A repository as 1.4.0 left it: its hook on disk, its digest in the manifest. */
  function repoFrom140(): string {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), V140_RECORDED);
    const manifest = JSON.parse(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')) as {
      files: { kind: string; sha256: string }[];
    };
    for (const file of manifest.files) {
      if (file.kind === 'hook') {
        file.sha256 = digest(V140_RECORDED);
      }
    }
    writeFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), `${JSON.stringify(manifest, null, 2)}\n`);
    return repo;
  }

  it('updates a 1.4.0 hook the manifest records, and a revert then removes the new one', () => {
    const repo = repoFrom140();

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));

    const reverted = revertInit({ cwd: repo, pathValue: '' });

    expect(reverted.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('reverts a 1.4.0 hook the manifest records without re-running init first', () => {
    const repo = repoFrom140();

    const reverted = revertInit({ cwd: repo, pathValue: '' });

    expect(reverted.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it.each([
    ['a line appended', `${V140_RECORDED}echo edited\n`],
    ['a command after a recorded value', V140_RECORDED.replace("'/opt/probe/g/bin'", "'/opt/probe/g/bin'; touch pwned")],
  ])('still refuses a 1.4.0 hook somebody edited with %s, with no manifest', (_label, text) => {
    expect(init(hookWith(text)).conflicts[0]?.reason).toBe('changed-since-init');
  });
});

/**
 * The hook body 1.5.0 shipped with nothing recorded, byte for byte:
 * renderHook(null) as the v1.5.0 source has it. It is 1.4.0's body with
 * safe.bareRepository=explicit on the git call that finds the root, and
 * still has the old exit 2 line. Recognised the same way as 1.4.0's, with
 * its five recorded lines emptied.
 */
describe('re-init over the hook body 1.5.0 actually shipped', () => {
  const V150_HOOK = readFileSync(path.join(HOOK_FIXTURES, 'conductor-1.5.0-pre-commit.sh'), 'utf8');
  const V150_RECORDED = V150_HOOK.replace("conductor_node=''", "conductor_node='/opt/probe/n/node'")
    .replace("conductor_entry=''", "conductor_entry='/opt/probe/g/lib/cli.js'")
    .replace("conductor_bin=''", "conductor_bin='/opt/probe/repo/node_modules/.bin'")
    .replace("conductor_command_dir=''", "conductor_command_dir='/opt/probe/g/bin'")
    .replace("conductor_private_gid=''", "conductor_private_gid='1000'");
  const digest = (content: string): string => createHash('sha256').update(content).digest('hex');

  function hookWith(text: string): string {
    const repo = gitRepo();
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), text, { mode: 0o755 });
    return repo;
  }

  it('is the previous body, not the current one, and carries the marker, the pinned git call and the old exit 2 line', () => {
    expect(V150_HOOK).not.toBe(renderHook(null));
    expect(V150_RECORDED).not.toBe(V150_HOOK);
    expect(V150_HOOK).toMatch(new RegExp(MANAGED_HOOK_MARKER));
    expect(V150_HOOK).toContain('git -c safe.bareRepository=explicit rev-parse --show-toplevel');
    expect(V150_HOOK).toContain('so NOTHING was checked and this commit was not verified by any gate');
    expect(digest(V150_HOOK)).toBe('0996bd0acb96f55f8e7ee7755163d76bd490e68500837673e1c68fdf509a7193');
  });

  it.each([
    ['nothing recorded', V150_HOOK],
    ['a recorded runtime, command directory and private gid', V150_RECORDED],
  ])('updates a 1.5.0 hook with %s and no manifest in place, rather than refusing it as edited', (_label, text) => {
    const repo = hookWith(text);

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));
  });

  /** A repository as 1.5.0 left it: its hook on disk, its digest in the manifest. */
  function repoFrom150(): string {
    const repo = gitRepo();
    init(repo);
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), V150_RECORDED);
    const manifest = JSON.parse(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')) as {
      files: { kind: string; sha256: string }[];
    };
    for (const file of manifest.files) {
      if (file.kind === 'hook') {
        file.sha256 = digest(V150_RECORDED);
      }
    }
    writeFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), `${JSON.stringify(manifest, null, 2)}\n`);
    return repo;
  }

  it('updates a 1.5.0 hook the manifest records, and a revert then removes the new one', () => {
    const repo = repoFrom150();

    const result = init(repo);

    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.find((action) => action.path.endsWith('pre-commit'))?.detail).toMatch(/older conductor/);
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(renderHook(null));

    const reverted = revertInit({ cwd: repo, pathValue: '' });

    expect(reverted.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('reverts a 1.5.0 hook the manifest records without re-running init first', () => {
    const repo = repoFrom150();

    const reverted = revertInit({ cwd: repo, pathValue: '' });

    expect(reverted.ok).toBe(true);
    expect(existsSync(path.join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it.each([
    ['one byte changed', V150_HOOK.replace('conductor_no_git=0', 'conductor_no_git=1')],
    ['a line appended', `${V150_RECORDED}echo edited\n`],
    ['a command after a recorded value', V150_RECORDED.replace("'/opt/probe/g/bin'", "'/opt/probe/g/bin'; touch pwned")],
  ])('still refuses a 1.5.0 hook somebody edited with %s, with no manifest, and leaves it as it was', (_label, text) => {
    const repo = hookWith(text);
    expect([V150_HOOK, V150_RECORDED]).not.toContain(text);
    expect(init(repo).conflicts[0]?.reason).toBe('changed-since-init');
    expect(readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(text);
  });
});

/**
 * Issue 236: a revert after core.hooksPath changed since init. The hook
 * init wrote in git's default hooks directory is removed (delete only)
 * under the conditions in docs/INVARIANTS.md; anywhere else the refusal
 * prints a command that sets core.hooksPath for one run through the
 * environment, and never one that writes git config.
 */
describe('revert after core.hooksPath changed since init (issue 236)', () => {
  const digest = (content: string): string => createHash('sha256').update(content).digest('hex');
  const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
  const COMMAND = /GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core\.hooksPath GIT_CONFIG_VALUE_0='[^']*' conductor init --revert/;

  function writeManifest(repo: string, manifest: unknown): void {
    mkdirSync(path.join(repo, '.guardrails'), { recursive: true });
    writeFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  function withEnv<T>(values: Record<string, string>, run: () => T): T {
    const saved = Object.keys(values).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, values);
    try {
      return run();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  }

  /** init with no core.hooksPath, so the hook is in .git/hooks; then a hooks path is set. */
  function defaultHookThenHooksPath(value = 'hooks-b'): { repo: string; hookPath: string } {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    expect(readFileSync(hookPath, 'utf8')).toContain(MANAGED_HOOK_MARKER);
    execFileSync('git', ['config', 'core.hooksPath', value], { cwd: repo });
    return { repo, hookPath };
  }

  function expectNothingRemoved(repo: string, hookPath: string, hook: string): void {
    expect(readFileSync(hookPath, 'utf8')).toBe(hook);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  }

  it.each([
    ['a hooks directory in the working tree', 'hooks-b', false],
    ["husky 9's generated directory", '.husky/_', true],
  ])('removes the hook init wrote in .git/hooks after core.hooksPath was set to %s, dry run and real run alike', (_label, value, husky) => {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    if (husky) {
      writeHuskyGenerated(repo);
    }
    execFileSync('git', ['config', 'core.hooksPath', value], { cwd: repo });

    const dry = revertInit({ cwd: repo, pathValue: '', dryRun: true });
    expect(existsSync(hookPath)).toBe(true);
    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.conflicts).toEqual([]);
    expect(result.ok).toBe(true);
    expect(dry.ok).toBe(true);
    expect(dry.actions).toEqual(result.actions);
    expect(result.actions).toContainEqual({ kind: 'remove', path: '.git/hooks/pre-commit', detail: 'removed' });
    expect(existsSync(hookPath)).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
    expect(execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, encoding: 'utf8' }).trim()).toBe(value);
  });

  it('removes it when revert runs from a subdirectory, where git gives the common directory relative to it', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    const sub = path.join(repo, 'sub', 'deeper');
    mkdirSync(sub, { recursive: true });

    const result = revertInit({ cwd: sub, pathValue: '' });

    expect(result.conflicts).toEqual([]);
    expect(result.ok).toBe(true);
    expect(existsSync(hookPath)).toBe(false);
  });

  it('refuses a hook somebody edited without --force, and removes it with --force', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    writeFileSync(hookPath, `${readFileSync(hookPath, 'utf8')}echo edited\n`);

    const refused = revertInit({ cwd: repo, pathValue: '' });
    expect(refused.ok).toBe(false);
    expect(refused.conflicts.map((c) => c.reason)).toEqual(['changed-since-init']);
    expect(existsSync(hookPath)).toBe(true);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);

    const forced = revertInit({ cwd: repo, pathValue: '', force: true });
    expect(forced.ok).toBe(true);
    expect(existsSync(hookPath)).toBe(false);
  });

  it('leaves a file without the managed marker in .git/hooks alone, whatever its digest', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    const mine = '#!/bin/sh\necho my own hook\n';
    writeFileSync(hookPath, mine);
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files = manifest.files.map((file: { kind: string; sha256: string }) =>
      file.kind === 'hook' ? { ...file, sha256: digest(mine) } : file
    );
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(readFileSync(hookPath, 'utf8')).toBe(mine);
    expect(result.actions).toContainEqual({
      kind: 'skip',
      path: '.git/hooks/pre-commit',
      detail: 'not a hook conductor wrote (no managed marker), left alone',
    });
  });

  it('refuses with an adopted hook recorded, removes nothing, and prints no command, only prose that says to read adopted.content first', () => {
    const repo = gitRepo();
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, `#!/bin/sh\n# ${DEP_GUARD_HOOK_MARKER}\ndep-guard scan --staged\n`);
    expect(init(repo, { adopt: true }).ok).toBe(true);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });
    const hook = readFileSync(hookPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual([
      'manifest-hook-path-not-hook',
      'manifest-adopted-path-not-hook',
    ]);
    expect(result.actions).toEqual([]);
    expectNothingRemoved(repo, hookPath, hook);
    for (const { guidance } of result.conflicts) {
      expect(guidance).not.toMatch(COMMAND);
      expect(guidance).not.toContain("GIT_CONFIG_VALUE_0='");
      expect(guidance).toMatch(/read adopted\.content in .* first/);
      expect(guidance.indexOf('adopted.content')).toBeLessThan(guidance.indexOf('GIT_CONFIG_COUNT'));
    }
  });

  it('refuses when .git/hooks is a link to a tracked directory, and the tracked hook survives', () => {
    const repo = gitRepo();
    const tracked = path.join(repo, 'githooks', 'pre-commit');
    const content = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\necho team hook\n`;
    mkdirSync(path.dirname(tracked));
    writeFileSync(tracked, content);
    execFileSync('git', ['add', 'githooks/pre-commit'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'team hook'], { cwd: repo });
    rmSync(path.join(repo, '.git', 'hooks'), { recursive: true, force: true });
    symlinkSync(path.join('..', 'githooks'), path.join(repo, '.git', 'hooks'));
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });
    writeManifest(repo, {
      version: 1,
      files: [{ path: '.git/hooks/pre-commit', sha256: digest(content), kind: 'hook' }],
      adopted: null,
    });

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(readFileSync(tracked, 'utf8')).toBe(content);
  });

  it('refuses from a linked worktree whose common directory sits inside it, and the hook there survives', () => {
    // The only layout where the common hooks directory is inside a linked
    // worktree's root, so that containment passes and the linked-worktree
    // rule is what refuses: the main checkout's git directory moved into
    // the linked worktree, both .git files pointed at it.
    const parent = realpathSync(tempDir());
    const main = path.join(parent, 'main');
    const linked = path.join(parent, 'linked');
    execFileSync('git', ['init', '--quiet', '-b', 'main', main]);
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '--quiet', '--allow-empty', '-m', 'base'], { cwd: main });
    execFileSync('git', ['worktree', 'add', '--quiet', linked], { cwd: main });
    const store = path.join(linked, 'store');
    renameSync(path.join(main, '.git'), store);
    writeFileSync(path.join(main, '.git'), `gitdir: ${store}\n`);
    writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(store, 'worktrees', 'linked')}\n`);
    expect(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: linked, encoding: 'utf8' }).trim()).toBe(store);
    // The main checkout's live hook, conductor's own. init cannot write it
    // from the main checkout in this layout (it is outside that root), so
    // it is written as init would write it.
    const hookPath = path.join(store, 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hookPath), { recursive: true });
    const hook = renderHook(null);
    writeFileSync(hookPath, hook);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: main });
    writeManifest(linked, {
      version: 1,
      files: [{ path: 'store/hooks/pre-commit', sha256: digest(hook), kind: 'hook' }],
      adopted: null,
    });

    const result = revertInit({ cwd: linked, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(result.actions).toEqual([]);
    expect(readFileSync(hookPath, 'utf8')).toBe(hook);
  });

  /** Prose that says why no command is printed and what to inspect, and no command. */
  function expectNoCommand(guidance: string, why: string): void {
    expect(guidance).not.toMatch(COMMAND);
    expect(guidance).not.toContain('GIT_CONFIG');
    expect(guidance).toContain('no command is printed for it, because');
    expect(guidance).toContain(why);
    expect(guidance).toContain('git worktree list');
    expect(guidance).toContain('git config --show-scope --show-origin --get-all core.hooksPath');
  }

  it("prints no command, only why and what to inspect, from a checkout with a per-worktree core.hooksPath, where the command deleted a linked worktree's live hook", () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: repo });
    const linked = path.join(realpathSync(tempDir()), 'linked');
    execFileSync('git', ['worktree', 'add', '--quiet', linked], { cwd: repo });
    execFileSync('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: repo });
    execFileSync('git', ['config', '--worktree', 'core.hooksPath', 'hooks-b'], { cwd: repo });
    // The linked worktree has no core.hooksPath, so .git/hooks/pre-commit is its live hook.
    expect(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: linked }).status).toBe(1);
    const hook = readFileSync(hookPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNothingRemoved(repo, hookPath, hook);
    expectNoCommand(result.conflicts[0]?.guidance ?? '', "git's default hooks directory");
  });

  it('prints no command for the default hooks directory when a global config includes core.hooksPath for this checkout alone', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: repo });
    const configs = realpathSync(tempDir());
    const included = path.join(configs, 'hooks.cfg');
    writeFileSync(included, '[core]\n\thooksPath = hooks-b\n');
    const global = path.join(configs, 'global.cfg');
    writeFileSync(global, `[includeIf "gitdir:${realpathSync(repo)}/"]\n\tpath = ${included}\n`);
    const hook = readFileSync(hookPath, 'utf8');

    const result = withEnv({ GIT_CONFIG_GLOBAL: global }, () => {
      // jest's process.env is not the one a child gets by default, so it is passed.
      expect(execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, encoding: 'utf8', env: process.env }).trim()).toBe('hooks-b');
      return revertInit({ cwd: repo, pathValue: '', force: true });
    });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNothingRemoved(repo, hookPath, hook);
    expectNoCommand(result.conflicts[0]?.guidance ?? '', "git's default hooks directory");
  });

  it('prints no command for a former working-tree hooks directory while core.hooksPath comes from an included file', () => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-a'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: repo });
    writeFileSync(path.join(repo, 'included.cfg'), '[core]\n\thooksPath = hooks-b\n');
    execFileSync('git', ['config', 'include.path', '../included.cfg'], { cwd: repo });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNoCommand(result.conflicts[0]?.guidance ?? '', 'an included file');
    expect(existsSync(path.join(repo, 'hooks-a', 'pre-commit'))).toBe(true);
  });

  it('refuses when extensions.worktreeConfig is set, even with core.hooksPath in the repository config, and prints no command', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    execFileSync('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: repo });
    const hook = readFileSync(hookPath, 'utf8');

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNothingRemoved(repo, hookPath, hook);
    expectNoCommand(result.conflicts[0]?.guidance ?? '', "git's default hooks directory");
  });

  it('refuses, and leaves alone, a directory where the hook was in .git/hooks', () => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    rmSync(hookPath);
    mkdirSync(hookPath);
    writeFileSync(path.join(hookPath, 'keep'), 'kept\n');

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(readFileSync(path.join(hookPath, 'keep'), 'utf8')).toBe('kept\n');
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(true);
  });

  it('does not read GIT_INDEX_FILE: an empty index does not make a tracked hook behind .git/hooks look untracked', () => {
    const repo = gitRepo();
    const tracked = path.join(repo, 'githooks', 'pre-commit');
    const content = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\necho team hook\n`;
    mkdirSync(path.dirname(tracked));
    writeFileSync(tracked, content);
    execFileSync('git', ['add', 'githooks/pre-commit'], { cwd: repo });
    execFileSync('git', ['commit', '--quiet', '-m', 'team hook'], { cwd: repo });
    rmSync(path.join(repo, '.git', 'hooks'), { recursive: true, force: true });
    symlinkSync(path.join('..', 'githooks'), path.join(repo, '.git', 'hooks'));
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });
    writeManifest(repo, {
      version: 1,
      files: [{ path: '.git/hooks/pre-commit', sha256: digest(content), kind: 'hook' }],
      adopted: null,
    });
    const emptyIndex = path.join(realpathSync(tempDir()), 'index');

    const result = withEnv({ GIT_INDEX_FILE: emptyIndex }, () => {
      expect(execFileSync('git', ['ls-files', 'githooks'], { cwd: repo, encoding: 'utf8', env: process.env })).toBe('');
      return revertInit({ cwd: repo, pathValue: '', force: true });
    });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expect(readFileSync(tracked, 'utf8')).toBe(content);
  });

  it('refuses when core.hooksPath comes from a file the repository config includes', () => {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const hook = readFileSync(hookPath, 'utf8');
    writeFileSync(path.join(repo, 'included.cfg'), '[core]\n\thooksPath = hooks-b\n');
    execFileSync('git', ['config', 'include.path', '../included.cfg'], { cwd: repo });
    expect(execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('hooks-b');

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNothingRemoved(repo, hookPath, hook);
  });

  it('refuses when core.hooksPath comes from the environment rather than a config file', () => {
    const repo = gitRepo();
    expect(init(repo).ok).toBe(true);
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit');
    const hook = readFileSync(hookPath, 'utf8');

    const result = withEnv(
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: 'hooks-b' },
      () => revertInit({ cwd: repo, pathValue: '', force: true })
    );

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    expectNothingRemoved(repo, hookPath, hook);
  });

  it("does not follow GIT_DIR: a forged manifest naming a nested repository's hook is refused, and the hook survives", () => {
    const repo = gitRepo();
    const sub = path.join(repo, 'sub');
    mkdirSync(sub);
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: sub });
    const nested = path.join(sub, '.git', 'hooks', 'pre-commit');
    const content = `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\necho nested hook\n`;
    mkdirSync(path.dirname(nested), { recursive: true });
    writeFileSync(nested, content);
    writeManifest(repo, {
      version: 1,
      files: [{ path: 'sub/.git/hooks/pre-commit', sha256: digest(content), kind: 'hook' }],
      adopted: null,
    });

    for (const dryRun of [true, false]) {
      const result = withEnv({ GIT_DIR: path.join(sub, '.git') }, () =>
        revertInit({ cwd: repo, pathValue: '', force: true, dryRun })
      );

      expect(result.ok).toBe(false);
      expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
      expect(result.actions).toEqual([]);
    }
    expect(readFileSync(nested, 'utf8')).toBe(content);
  });

  it.each([
    ['no adopted key at all', undefined],
    ['a string', 'x'],
    ['a number', 1],
    ['an array', []],
  ])('refuses a manifest whose adopted is %s as malformed, and removes nothing', (_label, adopted) => {
    const { repo, hookPath } = defaultHookThenHooksPath();
    execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: repo });
    const hook = readFileSync(hookPath, 'utf8');
    const manifestPath = path.join(repo, MANIFEST_RELATIVE_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (adopted === undefined) {
      delete manifest.adopted;
    } else {
      manifest.adopted = adopted;
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = revertInit({ cwd: repo, pathValue: '', force: true });

    expect(result.ok).toBe(false);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-unreadable']);
    expect(result.conflicts[0]?.guidance).toMatch(/adopted/);
    expect(result.actions).toEqual([]);
    expectNothingRemoved(repo, hookPath, hook);
  });

  /** A PATH whose conductor is this build's CLI, for running a printed command. */
  function pathWithBuiltConductor(): string {
    const dir = shimDirWithGit();
    shim(dir, 'conductor', `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@"\n`);
    return dir;
  }

  it.each([
    ['set to another directory', 'hooks-b'],
    ['unset', null],
  ])('prints a command that reverts a hook in a former working-tree hooks directory, run through sh, with core.hooksPath %s and left so', (_label, after) => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-a'], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    const oldHook = path.join(repo, 'hooks-a', 'pre-commit');
    expect(existsSync(oldHook)).toBe(true);
    if (after === null) {
      execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: repo });
    } else {
      execFileSync('git', ['config', 'core.hooksPath', after], { cwd: repo });
    }
    const configBefore = readFileSync(path.join(repo, '.git', 'config'), 'utf8');

    const refused = revertInit({ cwd: repo, pathValue: '' });
    expect(refused.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    const command = COMMAND.exec(refused.conflicts[0]?.guidance ?? '')?.[0];
    expect(command).toBe("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0='hooks-a' conductor init --revert");

    const run = spawnSync('/bin/sh', ['-c', command as string], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv(pathLedBy(pathWithBuiltConductor())),
    });

    expect(run.status).toBe(0);
    expect(existsSync(oldHook)).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(repo, MANIFEST_RELATIVE_PATH))).toBe(false);
    expect(readFileSync(path.join(repo, '.git', 'config'), 'utf8')).toBe(configBefore);
  });

  it('prints prose and no command when the former directory has a space or a quote in its name', () => {
    const repo = gitRepo();
    execFileSync('git', ['config', 'core.hooksPath', "my hooks's"], { cwd: repo });
    expect(init(repo).ok).toBe(true);
    execFileSync('git', ['config', 'core.hooksPath', 'hooks-b'], { cwd: repo });

    const result = revertInit({ cwd: repo, pathValue: '' });

    expect(result.conflicts.map((c) => c.reason)).toEqual(['manifest-hook-path-not-hook']);
    const guidance = result.conflicts[0]?.guidance ?? '';
    expect(guidance).not.toMatch(COMMAND);
    expect(guidance).not.toContain("GIT_CONFIG_VALUE_0='");
    expect(guidance).toContain('GIT_CONFIG_COUNT');
    expect(guidance).toContain('git 2.31 or later');
    expect(existsSync(path.join(repo, "my hooks's", 'pre-commit'))).toBe(true);
  });
});

afterAll(() => {
  removePrivateNode();
});
