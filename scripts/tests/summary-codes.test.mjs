// The two closed lists of notes in scripts/lib/summary.mjs, held to the
// gates this repository pins. A note whose id is in neither list means no
// summary for every adopter who meets it, so a gate upgrade that adds a
// diagnostic code fails here first, in CI, instead of silently removing the
// summary. It reads the installed gate packages (devDependencies, pinned to
// the versions action.yml installs) and conductor's own rule ids:
// - dep-guard: every `code: '...'` literal, and every `code: NAME` whose NAME is
//   a string constant, in the compiled sources of @vaultcompass/dep-guard and
//   @vaultcompass/dep-guard-core;
// - vault-guard: the DiagnosticCode union in @vaultcompass/vault-guard-core;
// - conductor: every diagnostic in src/rule-ids.ts (as built in dist/).
// intent-guard's own warnings reach the report as intent-guard/warning, the
// one id conductor writes for them (src/normalize.ts), which is a conductor
// rule id and checked with them.

import { describe, expect, it } from '@jest/globals';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import { LIFTED_NOTES, NOT_LIFTED_NOTES } from '../lib/summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULES = path.join(ROOT, 'node_modules', '@vaultcompass');
const inputs = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')).inputs;

/** An installed package's directory: in node_modules, or beside the package that depends on it (pnpm). */
function packageDir(name, beside) {
  const top = path.join(MODULES, name);
  if (existsSync(top)) {
    return realpathSync(top);
  }
  return realpathSync(path.join(beside, '..', name));
}
const version = (dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version;

function sources(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (name === 'node_modules') {
      continue;
    }
    if (statSync(file).isDirectory()) {
      files.push(...sources(file));
    } else if (name.endsWith('.js')) {
      files.push(file);
    }
  }
  return files;
}

/** The diagnostic codes a compiled dep-guard package writes. */
function depGuardCodes(dir) {
  const constants = new Map();
  const names = new Set();
  const codes = new Set();
  for (const file of sources(path.join(dir, 'dist'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:const|let)\s+([A-Z_][A-Z0-9_]*)\s*=\s*'([^']+)'/g)) {
      constants.set(m[1], m[2]);
    }
    for (const m of text.matchAll(/\bcode:\s*(?:'([^']+)'|([A-Z_][A-Z0-9_]*)\b)/g)) {
      if (m[1] !== undefined) {
        codes.add(m[1]);
      } else {
        names.add(m[2]);
      }
    }
  }
  for (const name of names) {
    if (constants.has(name)) {
      codes.add(constants.get(name));
    }
  }
  return codes;
}

const depGuard = packageDir('dep-guard', MODULES);
const depGuardCore = packageDir('dep-guard-core', depGuard);
const vaultGuardCore = packageDir('vault-guard-core', MODULES);

const DEP_GUARD = new Set([...depGuardCodes(depGuard), ...depGuardCodes(depGuardCore)]);
const VAULT_GUARD = new Set(
  [...readFileSync(path.join(vaultGuardCore, 'dist', 'diagnostics.d.ts'), 'utf8').matchAll(/type DiagnosticCode =([^;]+);/g)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((each) => each[1]))
);
const { RULE_IDS } = await import(new URL('../../dist/rule-ids.js', import.meta.url).href);

const listed = [...LIFTED_NOTES, ...NOT_LIFTED_NOTES];
// A gate's own codes: the conductor/ ids conductor writes under some gates are checked with conductor's.
const ofGate = (gate) => listed.filter((entry) => entry.gate === gate && !entry.id.startsWith('conductor/')).map((entry) => entry.id);

describe('the note lists hold every code the pinned gates can emit', () => {
  it('the installed gates are the versions action.yml installs', () => {
    expect(version(depGuard)).toBe(String(inputs['dep-guard-version'].default));
    expect(version(depGuardCore)).toBe(String(inputs['dep-guard-version'].default));
    expect(version(vaultGuardCore)).toBe(String(inputs['vault-guard-version'].default));
  });

  it('the readers find the codes at all', () => {
    expect(DEP_GUARD.size).toBeGreaterThan(50);
    expect(DEP_GUARD.has('pnpm-no-install-script-flag')).toBe(true);
    expect(DEP_GUARD.has('audit-limits')).toBe(true);
    expect(VAULT_GUARD.size).toBeGreaterThan(15);
    expect(VAULT_GUARD.has('pattern.redos_unsafe')).toBe(true);
  });

  it('every dep-guard code is in a list, under dependencies, and every dependencies entry is a dep-guard code', () => {
    expect([...DEP_GUARD].filter((code) => !ofGate('dependencies').includes(code)).sort()).toEqual([]);
    expect(ofGate('dependencies').filter((code) => !DEP_GUARD.has(code))).toEqual([]);
  });

  it('every vault-guard code is in a list, under secrets, and every secrets entry is a vault-guard code', () => {
    expect([...VAULT_GUARD].filter((code) => !ofGate('secrets').includes(code)).sort()).toEqual([]);
    expect(ofGate('secrets').filter((code) => !VAULT_GUARD.has(code))).toEqual([]);
  });

  it('every diagnostic conductor writes is in a list, and every conductor entry is a rule id conductor has', () => {
    const diagnostics = RULE_IDS.filter((entry) => entry.class === 'diagnostic').map((entry) => entry.id);
    expect(diagnostics.filter((id) => !listed.some((entry) => entry.id === id)).sort()).toEqual([]);
    const ids = RULE_IDS.map((entry) => entry.id);
    expect(listed.filter((entry) => /^(?:conductor|intent-guard)\//.test(entry.id)).filter((entry) => !ids.includes(entry.id))).toEqual([]);
  });

  it('no id is in both lists', () => {
    const lifted = LIFTED_NOTES.map((entry) => entry.id + ' ' + entry.gate);
    expect(NOT_LIFTED_NOTES.filter((entry) => lifted.includes(entry.id + ' ' + entry.gate))).toEqual([]);
  });
});
