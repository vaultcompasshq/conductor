import { afterEach, describe, expect, it } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MANAGED_HOOK_MARKER,
  MANIFEST_RELATIVE_PATH,
  POLICY_FILE_NAME,
  applyInit,
  planInit,
  renderInitHuman,
  revertInit,
} from '../src/init.js';
import type { InitOptions, InitResult } from '../src/init.js';
import { GATE_STAGES, enabledGates, gatesAtStage, parsePolicy } from '../src/policy.js';
import { childEnv } from './helpers/child-env.js';
import { CLEAN_DEP_GUARD, CLEAN_VAULT_GUARD, stubGate } from './helpers/stub-gate.js';

/**
 * A hook beside a policy under which a commit runs no gate lets every commit
 * through and looks installed. init refuses it, and says what the policy file
 * it leaves behind does and does not check.
 */
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const VAULT_GUARD_HOOK = '#!/bin/sh\n# vault-guard pre-commit\nvault-guard scan --staged\n';
const DEP_GUARD_HOOK = '#!/bin/sh\n# dep-guard-managed-hook: v1\ndep-guard scan --staged || exit $?\n';
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'hooks');
/** What `intent-guard hook install --with-vault-guard` wrote: one hook, two gates. */
const INTENT_AND_VAULT_HOOK = readFileSync(
  path.join(FIXTURES, 'intent-guard-1.15.0-with-vault-guard-pre-commit.sh'),
  'utf8'
);
const DEFAULTS = ['dep-guard', 'vault-guard'];

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conductor-commit-check-')));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync(GIT, args, { cwd, stdio: 'ignore' });
}

/** A repository, with `policy` as its policy file when one is given. */
function gitRepo(policy?: string): string {
  const repo = tempDir();
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  if (policy !== undefined) {
    writeFileSync(path.join(repo, POLICY_FILE_NAME), policy);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'baseline');
  return repo;
}

/** A directory with a stub of each named gate. */
function binWith(...names: string[]): string {
  const bin = tempDir();
  for (const name of names) {
    stubGate(bin, name, { stdout: name === 'dep-guard' ? CLEAN_DEP_GUARD : CLEAN_VAULT_GUARD });
  }
  return bin;
}

const hookOf = (repo: string): string => path.join(repo, '.git', 'hooks', 'pre-commit');

function writeHook(repo: string, content: string): void {
  mkdirSync(path.dirname(hookOf(repo)), { recursive: true });
  writeFileSync(hookOf(repo), content);
  chmodSync(hookOf(repo), 0o755);
}

/** init --hook, with the platform fixed so a run on any machine says the same. */
function init(repo: string, pathValue: string, options: Partial<InitOptions> = {}): InitResult {
  const opts: InitOptions = { cwd: repo, pathValue, hook: true, platform: 'linux', ...options };
  return applyInit(planInit(opts), opts);
}

const reasons = (result: InitResult): string[] => result.conflicts.map((conflict) => conflict.reason);
const warnings = (result: InitResult): string[] => (result.notes ?? []).filter((note) => note.startsWith('WARNING: '));
const lastLine = (result: InitResult): string => renderInitHuman(result).split('\n').pop() as string;

/** A policy file of `role: lines`, each role with the product that fills it. */
function policyOf(gates: Partial<Record<'dependencies' | 'secrets' | 'intent' | 'secrets-history', string[]>>): string {
  const product = { dependencies: 'dep-guard', secrets: 'vault-guard', intent: 'intent-guard', 'secrets-history': 'gitleaks' };
  const blocks = Object.entries(gates).map(([role, lines]) =>
    [`  ${role}:`, `    product: ${product[role as keyof typeof product]}`, ...(lines ?? []).map((line) => `    ${line}`)].join('\n')
  );
  return `version: 1\ngates:\n${blocks.join('\n')}\n`;
}

const BOTH_OFF = policyOf({ dependencies: ['enabled: false'], secrets: ['enabled: false'] });
const BOTH_ON = policyOf({ dependencies: [], secrets: [] });

describe('gatesAtStage', () => {
  it('is every enabled gate at or before the stage asked for, and all of them when none is', () => {
    const policy = parsePolicy(
      policyOf({ dependencies: ['stage: push'], secrets: [], intent: [], 'secrets-history': ['enabled: false'] }),
      POLICY_FILE_NAME
    );
    const roles = (stage?: (typeof GATE_STAGES)[number]) => gatesAtStage(policy, stage).map((gate) => gate.role);
    expect(roles('commit')).toEqual(['secrets']);
    expect(roles('push')).toEqual(['dependencies', 'secrets']);
    expect(roles('ci')).toEqual(['dependencies', 'secrets', 'intent']);
    expect(roles()).toEqual(enabledGates(policy).map((gate) => gate.role));
  });
});

describe('init --hook under a policy that runs no gate at commit', () => {
  it('refuses the hook, writes the policy file, and is one install from done', () => {
    const repo = gitRepo();

    const result = init(repo, '');

    expect(result.ok).toBe(false);
    expect(result.hookRefused).toBe(true);
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    const { guidance } = result.conflicts[0];
    expect(guidance).toContain(`no gate is enabled in ${POLICY_FILE_NAME}`);
    expect(guidance).toContain('dependencies (dep-guard) and secrets (vault-guard)');
    expect(guidance).toContain('npm install -D @vaultcompass/dep-guard @vaultcompass/vault-guard');
    expect(guidance).not.toContain('still installed');
    expect(existsSync(hookOf(repo))).toBe(false);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
    expect(lastLine(result)).toMatch(/^No pre-commit hook was written, so no gate runs at commit time yet/);
    expect(lastLine(result)).toContain('"conductor run" reads it');

    // What the guidance says to do, done.
    const bin = binWith(...DEFAULTS);
    expect(reasons(init(repo, bin))).toEqual(['no-commit-stage-gate']);
    expect(guidance).toContain(`delete ${POLICY_FILE_NAME}`);
    rmSync(path.join(repo, POLICY_FILE_NAME));
    expect(init(repo, bin).ok).toBe(true);
    expect(readFileSync(hookOf(repo), 'utf8')).toContain(MANAGED_HOOK_MARKER);
  });

  it('refuses it when the only gate found runs at ci, and names that gate and its stage', () => {
    const repo = gitRepo();
    const result = init(repo, binWith('osv-scanner'));
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(result.conflicts[0].guidance).toContain('all run later: vulnerabilities (osv-scanner) at stage ci.');
    expect(existsSync(hookOf(repo))).toBe(false);
  });

  it.each(['push', 'ci'])('refuses it when the commit gates were moved to stage %s', (stage) => {
    const repo = gitRepo(policyOf({ dependencies: [`stage: ${stage}`], secrets: [`stage: ${stage}`] }));
    const result = init(repo, binWith(...DEFAULTS));
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    const { guidance } = result.conflicts[0];
    expect(guidance).toContain(`dependencies (dep-guard) at stage ${stage}, secrets (vault-guard) at stage ${stage}`);
    expect(guidance).toContain('set enabled: true and stage: commit');
    expect(existsSync(hookOf(repo))).toBe(false);
  });

  it('fires on a re-run over a conductor hook, leaves it, and says it is installed and runs no gate', () => {
    const repo = gitRepo();
    const bin = binWith(...DEFAULTS);
    expect(init(repo, bin).ok).toBe(true);
    const hook = readFileSync(hookOf(repo), 'utf8');
    const manifest = readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8');
    writeFileSync(path.join(repo, POLICY_FILE_NAME), BOTH_OFF);

    for (const force of [false, true]) {
      const result = init(repo, bin, { force });
      expect(result.ok).toBe(false);
      expect(reasons(result)).toEqual(['no-commit-stage-gate']);
      expect(result.conflicts[0].guidance).toContain(
        'The conductor hook at ".git/hooks/pre-commit" is still installed and was not changed: each commit runs it, and it runs no gate.'
      );
      expect(result.writes).toEqual([]);
      expect(lastLine(result)).toContain('the one already there was not changed');
      expect(lastLine(result)).not.toContain('no gate runs at commit time yet');
    }
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(hook);
    expect(readFileSync(path.join(repo, MANIFEST_RELATIVE_PATH), 'utf8')).toBe(manifest);
    // Still init's to take back.
    revertInit({ cwd: repo, pathValue: '', force: true });
    expect(existsSync(hookOf(repo))).toBe(false);
  });

  it('plans no write of an edited or older conductor hook it refuses', () => {
    const repo = gitRepo(BOTH_OFF);
    writeHook(repo, `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\nexit 0\n`);
    const before = readFileSync(hookOf(repo), 'utf8');
    const result = init(repo, '', { force: true });
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(before);
    expect(reasons(init(repo, ''))).toEqual(['no-commit-stage-gate', 'changed-since-init']);
  });

  it('reports a foreign hook in the way in the same run', () => {
    const repo = gitRepo();
    writeHook(repo, '#!/bin/sh\nmake lint\n');
    const result = init(repo, '');
    expect(reasons(result)).toEqual(['no-commit-stage-gate', 'foreign-hook']);
    const text = renderInitHuman(result);
    expect(text).toContain('(no-commit-stage-gate)');
    expect(text).toContain('(foreign-hook)');
    expect(lastLine(result)).toContain('the one already there was not changed');
  });

  it('is not asked without --hook, which still writes the policy file and succeeds', () => {
    const repo = gitRepo();
    const result = init(repo, '', { hook: false });
    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });

  it('exits 2 from the built CLI, names the reason in --json, and a commit then has no hook', () => {
    const repo = gitRepo();
    const env = childEnv([tempDir(), '/bin', '/usr/bin'].join(path.delimiter));
    const run = spawnSync(process.execPath, [CLI, 'init', '--hook', '--json'], { cwd: repo, encoding: 'utf8', env });
    expect(run.status).toBe(2);
    const result = JSON.parse(run.stdout) as InitResult;
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(result.hookRefusal).toEqual({ hookInPlace: false, policyParses: true });
    // As every refusal after the hook's place is known has carried since it was added.
    expect(result).toHaveProperty('hookRuntime');
    expect(existsSync(hookOf(repo))).toBe(false);

    writeHook(repo, '#!/bin/sh\nmake lint\n');
    const foreign = spawnSync(process.execPath, [CLI, 'init', '--hook', '--json'], { cwd: repo, encoding: 'utf8', env });
    expect(JSON.parse(foreign.stdout)).toHaveProperty('hookRuntime');
  });

  it.each([
    ['this version wrote', null],
    ['an older release wrote', 'conductor-1.5.0-pre-commit.sh'],
  ])('puts back a lost record of the hook %s, so --revert still takes it away', (_name, fixture) => {
    const repo = gitRepo(BOTH_ON);
    expect(init(repo, binWith(...DEFAULTS)).ok).toBe(true);
    if (fixture !== null) {
      writeHook(repo, readFileSync(path.join(FIXTURES, fixture), 'utf8'));
    }
    const hook = readFileSync(hookOf(repo), 'utf8');
    rmSync(path.join(repo, '.guardrails'), { recursive: true });
    writeFileSync(path.join(repo, POLICY_FILE_NAME), BOTH_OFF);
    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(false);

    const result = init(repo, '');
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(result.writes).toEqual([]);
    expect(renderInitHuman(result)).toContain('recorded in the manifest, which had lost it');
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(hook);

    expect(revertInit({ cwd: repo, pathValue: '' }).ok).toBe(true);
    expect(existsSync(hookOf(repo))).toBe(false);
  });

  it('records no edited hook as its own', () => {
    const repo = gitRepo(BOTH_OFF);
    writeHook(repo, `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\nexit 0\n`);
    expect(init(repo, '', { force: true }).records).toEqual([]);
    expect(init(repo, '').records).toEqual([]);
  });
});

describe('init --hook over a policy file that does not parse', () => {
  it.each([
    ['an empty file', ''],
    ['YAML that does not read', 'version: 1\ngates: [\n'],
    ['no gate at all', 'version: 1\ngates: {}\n'],
    ['an unknown product', 'version: 1\ngates:\n  secrets:\n    product: nope\n'],
    ['no product', 'version: 1\ngates:\n  secrets:\n    enabled: true\n'],
    ['an unknown role', 'version: 1\ngates:\n  nope:\n    product: vault-guard\n'],
  ])('refuses the hook under %s and never says nothing is checked', (_name, policy) => {
    const repo = gitRepo(policy);
    const result = init(repo, binWith(...DEFAULTS));
    expect(result.ok).toBe(false);
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(result.conflicts[0].guidance).toMatch(/cannot be read as a policy: .+a hook would refuse every commit until/);
    expect(result.conflicts[0].guidance).not.toMatch(/\n|\\u000a|\.\./);
    expect(existsSync(hookOf(repo))).toBe(false);
    expect(readFileSync(path.join(repo, POLICY_FILE_NAME), 'utf8')).toBe(policy);
    const text = renderInitHuman(result);
    expect(text).not.toMatch(/nothing (was )?checked|runs no gate/);
    expect(text).not.toContain('"conductor run" reads it');
    expect(lastLine(result)).toContain('does not parse, so "conductor run" exits 2 until it is fixed');
  });

  it('says an installed conductor hook refuses every commit until then', () => {
    const repo = gitRepo();
    const bin = binWith(...DEFAULTS);
    expect(init(repo, bin).ok).toBe(true);
    writeFileSync(path.join(repo, POLICY_FILE_NAME), 'version: 1\ngates: {}\n');
    const result = init(repo, bin);
    expect(result.conflicts[0].guidance).toContain('is installed and was not changed: it refuses every commit until then');
    expect(lastLine(result)).toContain('the one already there was not changed');
  });
});

describe('init --hook --adopt under a policy that would not keep the gate', () => {
  it.each([
    ['off', ['enabled: false'], 'it is not enabled'],
    ['at stage push', ['stage: push'], 'it runs at stage push'],
    ['at stage ci', ['stage: ci'], 'it runs at stage ci'],
    ['not enforced', ['enforce: false'], 'it has enforce: false'],
    ['at ci and not enforced', ['stage: ci', 'enforce: false'], 'it runs at stage ci and it has enforce: false'],
  ])('refuses to replace a vault-guard hook when secrets is %s', (_name, lines, why) => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: lines }));
    writeHook(repo, VAULT_GUARD_HOOK);
    const result = init(repo, binWith(...DEFAULTS), { adopt: true });
    expect(result.ok).toBe(false);
    expect(result.hookRefused).toBe(true);
    expect(reasons(result)).toEqual(['adopt-would-drop-gate']);
    expect(result.adoptedFrom).toBeNull();
    const { guidance } = result.conflicts[0];
    expect(guidance).toContain('secrets (vault-guard)');
    expect(guidance).toContain(`: ${why}. Your hook was not changed.`);
    expect(guidance).toContain('set enabled: true, enforce: true and stage: commit');
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(VAULT_GUARD_HOOK);
    expect(lastLine(result)).toContain('the one already there was not changed');
  });

  it('refuses it on a fresh repository where only dep-guard is found', () => {
    const repo = gitRepo();
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(reasons(init(repo, binWith('dep-guard'), { adopt: true }))).toEqual(['adopt-would-drop-gate']);
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(VAULT_GUARD_HOOK);
  });

  it('reports both refusals when no gate at all would run at commit', () => {
    const repo = gitRepo(BOTH_OFF);
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(reasons(init(repo, '', { adopt: true }))).toEqual(['no-commit-stage-gate', 'adopt-would-drop-gate']);
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(VAULT_GUARD_HOOK);
  });

  it('leaves the gate hook alone under a policy that does not parse', () => {
    const repo = gitRepo('');
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(reasons(init(repo, binWith(...DEFAULTS), { adopt: true }))).toEqual(['no-commit-stage-gate']);
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(VAULT_GUARD_HOOK);
  });

  it('adopts it when secrets is enabled, enforced and at commit', () => {
    const repo = gitRepo(policyOf({ secrets: [] }));
    writeHook(repo, VAULT_GUARD_HOOK);
    const result = init(repo, binWith(...DEFAULTS), { adopt: true });
    expect(result.ok).toBe(true);
    expect(result.adoptedFrom?.product).toBe('vault-guard');
  });

  const INTENT_ON = ['stage: commit', 'enforce: true'];

  it.each([
    ['at stage ci', ['stage: ci'], 'it runs at stage ci'],
    ['off', ['enabled: false'], 'it is not enabled'],
  ])("refuses intent-guard's hook that runs vault-guard too when secrets is %s", (_name, secrets, why) => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets, intent: INTENT_ON }));
    writeHook(repo, INTENT_AND_VAULT_HOOK);
    const result = init(repo, binWith(...DEFAULTS, 'intent-guard'), { adopt: true });
    expect(reasons(result)).toEqual(['adopt-would-drop-gate']);
    const { guidance } = result.conflicts[0];
    expect(guidance).toContain("replace intent-guard's own hook, which also names vault-guard,");
    expect(guidance).toContain(`secrets (vault-guard) would no longer stop a commit: ${why}`);
    expect(guidance).not.toContain('intent (intent-guard) would');
    expect(readFileSync(hookOf(repo), 'utf8')).toBe(INTENT_AND_VAULT_HOOK);
  });

  it('names every gate of the hook that would be dropped, and adopts it when none would', () => {
    const bin = binWith(...DEFAULTS, 'intent-guard');
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['stage: ci'], intent: [] }));
    writeHook(repo, INTENT_AND_VAULT_HOOK);
    const { guidance } = init(repo, bin, { adopt: true }).conflicts[0];
    expect(guidance).toContain('secrets (vault-guard) would no longer stop a commit: it runs at stage ci');
    expect(guidance).toContain('intent (intent-guard) would no longer stop a commit: it runs at stage ci');
    expect(guidance).toContain('Under "intent:" and "secrets:"');

    writeFileSync(path.join(repo, POLICY_FILE_NAME), policyOf({ secrets: [], intent: INTENT_ON }));
    const adopted = init(repo, bin, { adopt: true });
    expect(adopted.ok).toBe(true);
    expect(adopted.adoptedFrom?.product).toBe('intent-guard');
  });

  it.each([
    ['vault-guard', 'vault-guard scan --staged', 'secrets (vault-guard)'],
    ['vault-guard by npx', 'npx --no-install @vaultcompass/vault-guard scan --staged', 'secrets (vault-guard)'],
    ['gitleaks', 'gitleaks git --staged', 'secrets-history (gitleaks)'],
  ])("refuses dep-guard's hook with a line for %s added by hand", (_name, line, gate) => {
    const repo = gitRepo(policyOf({ dependencies: [] }));
    writeHook(repo, `${DEP_GUARD_HOOK}${line}\n`);
    const result = init(repo, binWith(...DEFAULTS), { adopt: true });
    expect(reasons(result)).toEqual(['adopt-would-drop-gate']);
    expect(result.conflicts[0].guidance).toContain(`${gate} would no longer stop a commit`);
  });

  it('refuses a hook that only mentions another gate, and says how to get past that', () => {
    const WAY_OUT = 'or, if the hook does not run it, take that name out of the hook';
    const repo = gitRepo(policyOf({ dependencies: [] }));
    writeHook(repo, `${DEP_GUARD_HOOK}echo "secrets are checked by vault-guard in CI"\n`);
    const result = init(repo, binWith(...DEFAULTS), { adopt: true });
    expect(reasons(result)).toEqual(['adopt-would-drop-gate']);
    expect(result.conflicts[0].guidance).toContain('which also names vault-guard,');
    expect(result.conflicts[0].guidance).toContain(WAY_OUT);

    // The owner is run, not merely named, so there is no name to take out.
    const owner = gitRepo(policyOf({ dependencies: [], secrets: ['stage: ci'] }));
    writeHook(owner, VAULT_GUARD_HOOK);
    expect(init(owner, binWith(...DEFAULTS), { adopt: true }).conflicts[0].guidance).not.toContain(WAY_OUT);
  });

  it('adopts a hook that names another gate in a comment only, and says what will commit now that it is gone', () => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['enabled: false'] }));
    writeHook(repo, `${DEP_GUARD_HOOK}  # vault-guard runs in CI\n`);
    const result = init(repo, binWith('dep-guard'), { adopt: true });
    expect(result.ok).toBe(true);
    expect(warnings(result)).toContain('WARNING: secrets (vault-guard) is off: a credential will commit.');
    expect(warnings(result).join('\n')).not.toContain('conductor would let');
  });

  it('says which options and command replace the command line of each gate in the hook', () => {
    const adoptWarnings = (policy: string, hook: string): string[] => {
      const repo = gitRepo(policy);
      writeHook(repo, hook);
      const result = init(repo, binWith(...DEFAULTS, 'intent-guard'), { adopt: true });
      expect(result.ok).toBe(true);
      return warnings(result).filter((line) => line.includes('--adopt replaces'));
    };
    const TAIL = 'A check the old hook made with other settings may be lost, so compare the two.';
    const lax = policyOf({ secrets: ['command: /opt/vault-guard', 'options:', '  fail-on: none', '  disable: [a, b]'] });
    expect(adoptWarnings(lax, VAULT_GUARD_HOOK)).toEqual([
      "WARNING: --adopt replaces the hook's own vault-guard command line with what .guardrails.yaml has for secrets " +
        `(vault-guard): command: /opt/vault-guard; options: fail-on: none, disable: ["a","b"]. ${TAIL}`,
    ]);
    const plain = adoptWarnings(policyOf({ secrets: [], intent: INTENT_ON }), INTENT_AND_VAULT_HOOK);
    expect(plain).toHaveLength(2);
    expect(plain[0]).toContain('for intent (intent-guard): no command and no options. ');
    expect(plain[1]).toContain('for secrets (vault-guard): no command and no options. ');
  });

  it('tells an intent-guard hook to drop require-frozen: false, and no other', () => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['stage: ci'], intent: [] }));
    writeHook(repo, '#!/bin/sh\n# conductor-managed-pre-commit\nintent-guard check --staged\n');
    const bin = binWith(...DEFAULTS, 'intent-guard');
    expect(init(repo, bin, { adopt: true }).conflicts[0].guidance).toContain('remove require-frozen: false');
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(init(repo, bin, { adopt: true }).conflicts[0].guidance).not.toContain('require-frozen');
  });

  it('does not send anybody to --adopt without what it would ask for', () => {
    const bin = binWith(...DEFAULTS);
    const guidance = (policy: string): string => {
      const repo = gitRepo(policy);
      writeHook(repo, VAULT_GUARD_HOOK);
      const result = init(repo, bin);
      const conflict = result.conflicts.find(({ reason }) => reason === 'gate-hook');
      return conflict?.guidance ?? '';
    };
    expect(guidance(BOTH_ON)).toContain('Re-run with --adopt to replace it');
    expect(guidance(BOTH_ON)).not.toContain('refused');
    const later = guidance(policyOf({ dependencies: [], secrets: ['stage: ci'] }));
    expect(later).toContain('--adopt would be refused now');
    expect(later).toContain('secrets (vault-guard) would no longer stop a commit: it runs at stage ci');
    expect(later).not.toContain('including');
    expect(guidance('')).toContain(`--adopt is refused until ${POLICY_FILE_NAME} parses`);
  });
});

describe('warnings that do not change the exit code', () => {
  const SECRETS_OFF = 'WARNING: secrets (vault-guard) is off: a credential will commit.';
  const DEPENDENCIES_OFF =
    'WARNING: dependencies (dep-guard) is off: a hallucinated or tampered dependency will commit.';

  it.each([true, false])('names a commit role that is off (hook: %s)', (hook) => {
    const result = init(gitRepo(), binWith('dep-guard'), { hook });
    expect(result.ok).toBe(true);
    expect(warnings(result)).toEqual([SECRETS_OFF]);
    const other = init(gitRepo(), binWith('vault-guard'), { hook });
    expect(other.ok).toBe(true);
    expect(warnings(other)).toEqual([DEPENDENCIES_OFF]);
  });

  it('names a commit role that was moved to a later stage, and one the file has no entry for', () => {
    const result = init(gitRepo(policyOf({ secrets: ['stage: ci'] })), binWith('vault-guard'), { hook: false });
    expect(warnings(result)).toEqual([
      DEPENDENCIES_OFF,
      'WARNING: secrets (vault-guard) runs at stage ci, not at commit: a credential will commit.',
    ]);
  });

  it.each([true, false])('speaks of conductor alone beside a hook of somebody else, which may check it (hook: %s)', (hook) => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['enabled: false'] }));
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(warnings(init(repo, binWith('dep-guard'), { hook }))).toEqual([
      'WARNING: secrets (vault-guard) is off: conductor would let a credential commit.',
    ]);
  });

  it.each([true, false])('names a gate the existing file disables that is installed now (hook: %s)', (hook) => {
    const bin = binWith(...DEFAULTS, 'gitleaks');
    const result = init(
      gitRepo(policyOf({ dependencies: [], secrets: [], 'secrets-history': ['enabled: false'] })),
      bin,
      { hook }
    );
    expect(result.ok).toBe(true);
    expect(warnings(result)).toEqual([
      `WARNING: secrets-history (gitleaks) is installed ("${path.join(bin, 'gitleaks')}") and is disabled in ` +
        `${POLICY_FILE_NAME}. init never rewrites that file: set enabled: true there to run it.`,
    ]);
  });

  const UNENFORCED = "conductor's hook prints what it finds and does not stop the commit";
  const SECRETS_UNENFORCED = `WARNING: secrets (vault-guard) has enforce: false: ${UNENFORCED}, so a credential will commit.`;

  it.each([true, false])('names a commit role that is not enforced, one or both (hook: %s)', (hook) => {
    const one = init(gitRepo(policyOf({ dependencies: [], secrets: ['enforce: false'] })), binWith(...DEFAULTS), { hook });
    expect(one.ok).toBe(true);
    expect(warnings(one)).toEqual([SECRETS_UNENFORCED]);
    const both = policyOf({ dependencies: ['enforce: false'], secrets: ['enforce: false'] });
    expect(warnings(init(gitRepo(both), binWith(...DEFAULTS), { hook }))).toEqual([
      `WARNING: dependencies (dep-guard) has enforce: false: ${UNENFORCED}, so a hallucinated or tampered dependency will commit.`,
      SECRETS_UNENFORCED,
    ]);
  });

  it('speaks of conductor alone about an unenforced role beside a hook of somebody else', () => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['enforce: false'] }));
    writeHook(repo, VAULT_GUARD_HOOK);
    expect(warnings(init(repo, binWith(...DEFAULTS), { hook: false }))).toEqual([
      `WARNING: secrets (vault-guard) has enforce: false: ${UNENFORCED}, so conductor would let a credential commit.`,
    ]);
  });

  it('does not say a credential will commit while a missing enforced gate blocks every commit', () => {
    const repo = gitRepo(policyOf({ dependencies: [], secrets: ['enforce: false'] }));
    const lines = warnings(init(repo, binWith('vault-guard')));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      `WARNING: secrets (vault-guard) has enforce: false: ${UNENFORCED}, so conductor would let a credential commit.`
    );
    expect(lines[1]).toContain('the hook will block every commit until it is installed');
  });

  it('names a gate moved to commit unenforced when no gate there is enforced, and not when one is', () => {
    const bin = binWith(...DEFAULTS, 'intent-guard');
    const intent = ['stage: commit', 'enforce: false'];
    const none = policyOf({ dependencies: ['enabled: false'], secrets: ['enforce: false'], intent });
    expect(warnings(init(gitRepo(none), bin))).toContain(`WARNING: intent (intent-guard) has enforce: false: ${UNENFORCED}.`);
    const some = policyOf({ dependencies: [], secrets: [], intent });
    expect(warnings(init(gitRepo(some), bin))).toEqual([]);
  });

  it('looks for a gate in the directories the hook records too', () => {
    const dir = tempDir();
    const at = (...parts: string[]): string => path.join(dir, ...parts);
    for (const name of ['node', 'lib', 'cmd']) {
      mkdirSync(at(name));
      chmodSync(at(name), 0o755);
    }
    stubGate(at('node'), 'node');
    stubGate(at('node'), 'dep-guard');
    stubGate(at('lib'), 'cli.js');
    stubGate(at('cmd'), 'vault-guard');
    symlinkSync(at('lib', 'cli.js'), at('cmd', 'conductor'));
    const runtime = { node: at('node', 'node'), entry: at('lib', 'cli.js'), command: at('cmd', 'conductor') };

    const result = init(gitRepo(BOTH_ON), '', { runtime });
    expect(result.hookRuntime).toMatchObject({ recorded: true, commandDir: at('cmd') });
    expect(warnings(result)).toEqual([]);
    expect(warnings(init(gitRepo(BOTH_ON), ''))).toHaveLength(2);
  });

  it('says the hook will block every commit when an enabled gate is not found', () => {
    const result = init(gitRepo(BOTH_ON), binWith('dep-guard'));
    expect(result.ok).toBe(true);
    expect(warnings(result)).toEqual([
      'WARNING: secrets (vault-guard) is enabled at commit and vault-guard was not found: the hook will block every ' +
        'commit until it is installed.',
    ]);
  });

  it.each([true, false])('says only that a gate is missing when it is not enforced either (hook: %s)', (hook) => {
    const policy = policyOf({ dependencies: [], secrets: ['enforce: false'] });
    expect(warnings(init(gitRepo(policy), binWith('dep-guard'), { hook }))).toEqual([
      'WARNING: secrets (vault-guard) is enabled at commit and vault-guard was not found: with enforce: false a ' +
        'commit goes through without it.',
    ]);
  });

  it('counts a command: that names no file as not found', () => {
    const policy = policyOf({ dependencies: [], secrets: ['command: /nonexistent/vault-guard'] });
    expect(warnings(init(gitRepo(policy), binWith(...DEFAULTS)))).toEqual([
      'WARNING: secrets (vault-guard) is enabled at commit and "/nonexistent/vault-guard" was not found: the hook will ' +
        'block every commit until it is installed.',
    ]);
  });

  it('says nothing when both commit roles are on, enforced and found', () => {
    expect(warnings(init(gitRepo(), binWith(...DEFAULTS)))).toEqual([]);
  });
});

describe('init that found no gate', () => {
  it('exits 0 without --hook, writes the file, and warns what a run will and will not do', () => {
    const repo = gitRepo();
    const result = init(repo, '', { hook: false });
    expect(result.ok).toBe(true);
    const warning = warnings(result).find((line) => line.startsWith('WARNING: no gate is enabled.'));
    expect(warning).toContain('will report that nothing was checked and exit 0');
    expect(warning).toContain(`either delete ${POLICY_FILE_NAME} and run init again, or set enabled: true by hand`);
    expect(warning).toContain('docs/policy-file.md');
    // Once the file is there, the lines about each role say it.
    expect(warnings(init(repo, '', { hook: false })).join('\n')).not.toContain('no gate is enabled');
    expect(warnings(init(gitRepo(), binWith('dep-guard'), { hook: false })).join('\n')).not.toContain('no gate is enabled');
  });
});

describe('plain init over something at the hook path that is not a file', () => {
  const mkfifo = (file: string): boolean => spawnSync('mkfifo', [file]).status === 0;
  const FIFO = mkfifo(path.join(tempDir(), 'probe'));

  (FIFO ? it : it.skip)('does not open a FIFO, which would never answer (skipped where mkfifo does not work)', () => {
    const repo = gitRepo();
    mkdirSync(path.dirname(hookOf(repo)), { recursive: true });
    expect(mkfifo(hookOf(repo))).toBe(true);
    // In a child with a limit: a read of it blocks the whole process.
    const run = spawnSync(process.execPath, [CLI, 'init'], {
      cwd: repo,
      encoding: 'utf8',
      env: childEnv([tempDir(), path.dirname(GIT), '/bin', '/usr/bin'].join(path.delimiter)),
      timeout: 10_000,
      killSignal: 'SIGKILL',
    });
    expect({ status: run.status, signal: run.signal }).toEqual({ status: 0, signal: null });
    expect(existsSync(path.join(repo, POLICY_FILE_NAME))).toBe(true);
  });
});

describe('what init says about what it found', () => {
  const lookups = (result: InitResult): string[] => (result.notes ?? []).filter((note) => note.startsWith('Gate '));

  it('has one line per gate for a new policy file, with where it was found or looked for', () => {
    const repo = gitRepo();
    stubGate(path.join(repo, 'node_modules', '.bin'), 'dep-guard');
    const prefix = tempDir();
    stubGate(path.join(prefix, 'bin'), 'vault-guard');
    const plain = binWith('osv-scanner');
    const pathValue = [path.join(prefix, 'bin'), plain].join(path.delimiter);

    expect(lookups(init(repo, pathValue, { dryRun: true }))[1]).toBe(
      `Gate found: secrets (vault-guard) at "${path.join(prefix, 'bin', 'vault-guard')}".`
    );
    stubGate(path.join(prefix, 'bin'), 'node');
    const result = init(repo, pathValue);
    const missing = (gate: string, names: string): string =>
      `Gate not found: ${gate}. Looked for ${names} in node_modules/.bin at the git root of this checkout, then in each directory on PATH.`;
    expect(lookups(result)).toEqual([
      'Gate found: dependencies (dep-guard) at "node_modules/.bin/dep-guard" in this checkout.',
      `Gate found: secrets (vault-guard) at "${path.join(prefix, 'bin', 'vault-guard')}", installed under the Node at "${prefix}".`,
      missing('intent (intent-guard)', 'intent-guard or intent-guard-check'),
      missing('secrets-history (gitleaks)', 'gitleaks'),
      `Gate found: vulnerabilities (osv-scanner) at "${path.join(plain, 'osv-scanner')}".`,
    ]);
    expect(lookups(init(repo, pathValue))).toEqual([]);
  });

  it('says when the vulnerabilities gate is on and git tracks no lockfile', () => {
    const repo = gitRepo();
    const bin = binWith(...DEFAULTS, 'osv-scanner');
    const says = (result: InitResult): boolean => (result.notes ?? []).some((note) => note.includes('tracks no lockfile'));
    expect(says(init(repo, bin))).toBe(true);
    writeFileSync(path.join(repo, 'package-lock.json'), '{}\n');
    expect(says(init(repo, bin))).toBe(true);
    git(repo, 'add', 'package-lock.json');
    expect(says(init(repo, bin))).toBe(false);
    expect(says(init(gitRepo(), binWith(...DEFAULTS)))).toBe(false);
  });

  it('says create for a .gitignore that is not there and append for one that is', () => {
    const detail = (result: InitResult) => result.actions.find((action) => action.path === '.gitignore')?.detail;
    const repo = gitRepo();
    expect(detail(init(repo, '', { hook: false }))).toMatch(/^create with "\.guardrails\/"/);
    const other = gitRepo();
    writeFileSync(path.join(other, '.gitignore'), 'dist\n');
    expect(detail(init(other, '', { hook: false }))).toMatch(/^append "\.guardrails\/"/);
  });

  it('puts the note about all of git history first', () => {
    const result = init(gitRepo(), binWith('gitleaks', 'osv-scanner'), { hook: false });
    expect(result.notes?.[0]).toMatch(/^Note: a run with no base judges all of git history/);
    expect(warnings(result).length).toBeGreaterThan(0);
  });
});

describe('init on Windows', () => {
  const WINDOWS = 'WARNING: Windows is not supported yet.';

  it('refuses the hook and says nothing on the machine is checked', () => {
    const repo = gitRepo();
    const result = init(repo, '', { platform: 'win32' });
    expect(reasons(result)).toEqual(['no-commit-stage-gate']);
    expect(result.conflicts[0].guidance).toContain('Windows is not supported yet');
    expect(result.conflicts[0].guidance).not.toContain('npm install');
    expect(warnings(result)[0]).toContain(WINDOWS);
    expect(warnings(result)[0]).toContain('conductor checks nothing at commit on this machine');
    expect(warnings(result)[0]).toContain('docs/policy-file.md');
    expect(renderInitHuman(result)).not.toMatch(/WSL|after installing the gates/);
    expect(warnings(result)[0]).not.toContain('--revert');
  });

  it('warns without --hook too, and names --revert when a conductor hook is there', () => {
    const repo = gitRepo();
    const fresh = init(repo, '', { platform: 'win32', hook: false });
    expect(fresh.ok).toBe(true);
    expect(warnings(fresh)[0]).toContain(WINDOWS);
    writeHook(repo, `#!/bin/sh\n# ${MANAGED_HOOK_MARKER}\n`);
    for (const hook of [true, false]) {
      expect(warnings(init(repo, '', { platform: 'win32', hook }))[0]).toContain(
        'A conductor hook is installed at ".git/hooks/pre-commit": "conductor init --revert"'
      );
    }
  });

  it('does not say nothing is enabled when the policy file enables a gate', () => {
    const result = init(gitRepo(BOTH_ON), '', { platform: 'win32' });
    expect(result.ok).toBe(true);
    expect(warnings(result)[0]).toContain('is not found on this machine and cannot run here');
    expect(warnings(result)[0]).not.toContain('none is enabled');
    expect(warnings(result).filter((line) => line.includes('the hook will block every commit'))).toHaveLength(2);
  });

  it('says none is enabled at commit only when that is known to be so', () => {
    const first = (policy: string): string => warnings(init(gitRepo(policy), '', { platform: 'win32' }))[0];
    expect(first(policyOf({ dependencies: ['stage: ci'] }))).toContain('none is enabled at commit');
    expect(first(policyOf({ dependencies: ['stage: ci'] }))).not.toContain('none is enabled:');
    expect(first('')).toContain(`${POLICY_FILE_NAME} does not parse, so which gates it enables is not known`);
    expect(first('')).not.toContain('none is enabled');
  });

  it('is not printed on any other platform', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(renderInitHuman(init(gitRepo(), '', { platform }))).not.toContain('Windows');
    }
  });
});

describe('conductor run --stage commit with no gate at commit', () => {
  const LINE = /^conductor: this commit was checked by no gate: .*$/m;

  function run(policy: string, ...args: string[]) {
    const repo = gitRepo(policy);
    writeFileSync(path.join(repo, 'README.md'), 'changed\n');
    git(repo, 'add', '-A');
    const env = childEnv([binWith(...DEFAULTS), path.dirname(GIT), '/bin', '/usr/bin'].join(path.delimiter));
    return spawnSync(process.execPath, [CLI, 'run', ...args], { cwd: repo, encoding: 'utf8', env });
  }

  it('says so on stderr, and changes neither the report nor the exit code', () => {
    const off = run(BOTH_OFF, '--staged', '--stage', 'commit');
    expect(off.status).toBe(0);
    expect(off.stdout).not.toMatch(/checked by no gate/);
    expect(LINE.exec(off.stderr)?.[0]).toContain(`no gate is enabled in ${POLICY_FILE_NAME}`);

    const later = run(policyOf({ secrets: ['stage: ci'] }), '--staged', '--stage', 'commit');
    expect(later.status).toBe(0);
    expect(LINE.exec(later.stderr)?.[0]).toContain('runs later (secrets (vault-guard) at stage ci)');
  });

  it('is silent when a gate runs, at another stage, and when --gate chose', () => {
    expect(run(BOTH_ON, '--staged', '--stage', 'commit').stderr).not.toMatch(LINE);
    expect(run(BOTH_OFF, '--staged').stderr).not.toMatch(LINE);
    expect(run(BOTH_OFF, '--stage', 'push').stderr).not.toMatch(LINE);
    const one = policyOf({ dependencies: [], secrets: ['stage: ci'] });
    expect(run(one, '--staged', '--stage', 'commit', '--gate', 'secrets').stderr).not.toMatch(LINE);
  });

  it('is silent on a pull-request run, which no commit hook starts', () => {
    const repo = gitRepo(BOTH_OFF);
    writeFileSync(path.join(repo, 'README.md'), 'changed\n');
    git(repo, 'commit', '--quiet', '-a', '-m', 'the pull request');
    const env = childEnv([binWith(...DEFAULTS), path.dirname(GIT), '/bin', '/usr/bin'].join(path.delimiter));
    const args = ['run', '--trust-base', 'HEAD~1', '--stage', 'commit'];
    const pull = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: 'utf8', env });
    expect({ status: pull.status, out: pull.stderr }).toMatchObject({ status: 0 });
    expect(pull.stderr).not.toMatch(LINE);
  });
});
