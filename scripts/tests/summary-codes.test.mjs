// The two closed lists of notes in scripts/lib/summary.mjs, held to the
// gates this repository pins. A note whose id is in neither list means no
// summary for every adopter who meets it, so a gate upgrade that adds a
// diagnostic code fails here first, in CI, instead of silently removing the
// summary. It reads the installed gate packages (devDependencies, pinned to
// the versions action.yml installs) and conductor's own rule ids:
// - dep-guard: every `code: '...'` literal, and every `code: NAME` whose NAME is
//   a string constant, in the compiled sources of @vaultcompass/dep-guard and
//   @vaultcompass/dep-guard-core, less the codes in DEP_GUARD_NEVER_A_NOTE;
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

// A code the reader finds that is never a note. `manifest-parse` is the code
// of dep-guard's run.couldNotRun when a manifest does not parse. dep-guard
// 0.24.0 writes it as `code: MANIFEST_PARSE` in that object, which the reader
// matches, and never puts it in run.diagnostics, the only place conductor
// reads a dep-guard note from (src/normalize.ts). So it belongs in neither
// list, and listing it fails the second half of the dep-guard case below.
const DEP_GUARD_NEVER_A_NOTE = ['manifest-parse'];

const DEP_GUARD = new Set(
  [...depGuardCodes(depGuard), ...depGuardCodes(depGuardCore)].filter((code) => !DEP_GUARD_NEVER_A_NOTE.includes(code))
);
const VAULT_GUARD = new Set(
  [...readFileSync(path.join(vaultGuardCore, 'dist', 'diagnostics.d.ts'), 'utf8').matchAll(/type DiagnosticCode =([^;]+);/g)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((each) => each[1]))
);
const { RULE_IDS } = await import(new URL('../../dist/rule-ids.js', import.meta.url).href);

/**
 * Codes listed ahead of the installed gates. dep-guard 0.24.0 and vault-guard
 * 1.16.0 each added one note code, listed while the devDependencies were
 * still on 0.23.1 and 1.15.5. The devDependencies have since moved to
 * versions that have both, so nothing is excused today. A listed code the
 * installed gate does not have is otherwise a failure, so each of
 * these is excused by name, and only while the installed gate is older than
 * the version that adds it: from that version on the gate has to have it like
 * every other entry. Nothing here excuses a code that is in neither list.
 */
const AHEAD_OF_INSTALLED = {
  dependencies: { from: '0.24.0', codes: ['base-same-as-head'] },
  secrets: { from: '1.16.0', codes: ['baseline.entry_not_applied'] },
};
const older = (a, b) => {
  const [x, y] = [a, b].map((each) => each.split('.').map(Number));
  const at = x.findIndex((part, index) => part !== y[index]);
  return at !== -1 && x[at] < y[at];
};
const ahead = (gate, installed) => (older(installed, AHEAD_OF_INSTALLED[gate].from) ? AHEAD_OF_INSTALLED[gate].codes : []);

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
    const excused = ahead('dependencies', version(depGuardCore));
    expect(ofGate('dependencies').filter((code) => !DEP_GUARD.has(code) && !excused.includes(code))).toEqual([]);
    expect(DEP_GUARD_NEVER_A_NOTE.filter((code) => ofGate('dependencies').includes(code))).toEqual([]);
  });

  it('every vault-guard code is in a list, under secrets, and every secrets entry is a vault-guard code', () => {
    expect([...VAULT_GUARD].filter((code) => !ofGate('secrets').includes(code)).sort()).toEqual([]);
    const excused = ahead('secrets', version(vaultGuardCore));
    expect(ofGate('secrets').filter((code) => !VAULT_GUARD.has(code) && !excused.includes(code))).toEqual([]);
  });

  it('a code listed ahead of the installed gate is excused only below the version that adds it, and is in a list', () => {
    expect(ahead('dependencies', '0.23.1')).toEqual(['base-same-as-head']);
    expect(ahead('dependencies', '0.24.0')).toEqual([]);
    expect(ahead('dependencies', '0.24.1')).toEqual([]);
    expect(ahead('dependencies', '1.0.0')).toEqual([]);
    expect(ahead('secrets', '1.15.5')).toEqual(['baseline.entry_not_applied']);
    expect(ahead('secrets', '1.16.0')).toEqual([]);
    expect(ahead('secrets', '1.9.9')).toEqual(['baseline.entry_not_applied']);
    expect(ahead('secrets', '2.0.0')).toEqual([]);
    for (const [gate, { codes }] of Object.entries(AHEAD_OF_INSTALLED)) {
      expect(codes.filter((code) => !ofGate(gate).includes(code))).toEqual([]);
    }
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
