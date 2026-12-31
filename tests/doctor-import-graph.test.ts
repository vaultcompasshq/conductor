// The registry lookup happens in `conductor doctor` and nowhere else (issue
// 185). Read from the source with the TypeScript parser, not a regular
// expression, so a comment is not an import and a reformatted one still is.

import { describe, expect, it } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

interface Module {
  /** Modules loaded with the file (import, export from, import equals), a relative one as its path under src/. */
  loaded: string[];
  /** Each import() call: its argument as written, and the command whose action holds it. */
  dynamic: Array<{ argument: string; command: string | null }>;
  /** Identifiers and property names used, for the network globals. */
  names: Set<string>;
}

/** The name in the `.command('<name>')` call of the chain that holds a node. */
function commandAround(node: ts.Node): string | null {
  for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
    let link: ts.Node = at;
    while (ts.isCallExpression(link) && ts.isPropertyAccessExpression(link.expression)) {
      const [first] = link.arguments;
      if (link.expression.name.text === 'command' && first !== undefined && ts.isStringLiteral(first)) {
        return first.text;
      }
      link = link.expression.expression;
    }
  }
  return null;
}

/**
 * What a specifier loads: a relative one as a path under src/ whatever way it
 * is spelled (`./registry-lookup.js`, `../src/registry-lookup.js`,
 * `../dist/registry-lookup.js`), and any other as written.
 */
function target(file: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier;
  const absolute = path.resolve(SRC, path.dirname(file), specifier);
  const built = path.resolve(SRC, '..', 'dist') + path.sep;
  const source = absolute.startsWith(built) ? path.join(SRC, absolute.slice(built.length)) : absolute;
  return path.relative(SRC, source).split(path.sep).join('/').replace(/\.js$/, '.ts');
}

function parse(file: string, text: string): Module {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Module = { loaded: [], dynamic: [], names: new Set() };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      found.loaded.push(target(file, (node.moduleSpecifier as ts.StringLiteral).text));
    }
    if (ts.isExternalModuleReference(node)) {
      found.loaded.push(target(file, (node.expression as ts.StringLiteral).text));
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      found.dynamic.push({
        argument: argument !== undefined && ts.isStringLiteralLike(argument) ? target(file, argument.text) : '(computed)',
        command: commandAround(node),
      });
    }
    if (ts.isIdentifier(node)) {
      found.names.add(node.text);
    }
    // globalThis['fetch'], and const { 'fetch': f } = globalThis.
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      found.names.add(node.argumentExpression.text);
    }
    if (ts.isBindingElement(node) && node.propertyName !== undefined) {
      const name = ts.isComputedPropertyName(node.propertyName) ? node.propertyName.expression : node.propertyName;
      if (ts.isStringLiteralLike(name)) found.names.add(name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const MODULES = new Map(
  (readdirSync(SRC, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file.split(path.sep).join('/'), parse(file, readFileSync(path.join(SRC, file), 'utf8'))] as const)
);

const NETWORK_MODULE = /^(?:node:)?(?:https?|http2|net|tls|dgram|dns|dns\/promises|module)$|^undici$/;
const NETWORK_NAMES = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'createRequire', 'getBuiltinModule'];
const networkNames = (module: Module): string[] => NETWORK_NAMES.filter((name) => module.names.has(name));

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const module = MODULES.get(file);
    if (module === undefined) throw new Error(`${file} is not under src/`);
    queue.push(...module.loaded.filter((each) => each.endsWith('.ts')));
  }
  return seen;
}

describe('the lookup is only in conductor doctor', () => {
  it('loads neither doctor.ts nor registry-lookup.ts with the CLI or from the run and init modules', () => {
    for (const entry of ['cli.ts', 'run.ts', 'init.ts']) {
      const files = reachable(entry);
      // The walk is real: it gets as far as the gate runner's own imports.
      if (entry !== 'init.ts') expect([...files]).toEqual(expect.arrayContaining(['gate-runner.ts', 'resolve.ts']));
      expect(files.has('doctor.ts')).toBe(false);
      expect(files.has('registry-lookup.ts')).toBe(false);
    }
  });

  it('has one import() in the whole source, of doctor.js, inside the doctor command', () => {
    const all = [...MODULES].flatMap(([file, module]) => module.dynamic.map((each) => ({ file, ...each })));
    expect(all).toEqual([{ file: 'cli.ts', argument: 'doctor.ts', command: 'doctor' }]);
  });

  it('loads registry-lookup.ts from doctor.ts alone', () => {
    const importers = [...MODULES].filter(([, module]) => module.loaded.includes('registry-lookup.ts')).map(([file]) => file);
    expect(importers).toEqual(['doctor.ts']);
  });

  it('imports no network module anywhere, and names a network global in registry-lookup.ts only', () => {
    for (const [file, module] of MODULES) {
      expect({ file, network: module.loaded.filter((each) => NETWORK_MODULE.test(each)) }).toEqual({ file, network: [] });
      const allowed = file === 'registry-lookup.ts' ? ['fetch'] : [];
      expect({ file, used: networkNames(module) }).toEqual({ file, used: allowed });
    }
  });

  it('loads only files under src, Node builtins and the declared dependencies', () => {
    const manifest = JSON.parse(readFileSync(path.join(SRC, '..', 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const dependencies = Object.keys(manifest.dependencies);
    for (const [file, module] of MODULES) {
      const other = module.loaded.filter(
        (each) =>
          !MODULES.has(each) &&
          !each.startsWith('node:') &&
          !dependencies.some((name) => each === name || each.startsWith(`${name}/`))
      );
      expect({ file, other }).toEqual({ file, other: [] });
    }
  });

  it('sees fetch and registry-lookup.ts in every spelling it claims to', () => {
    for (const text of [
      'fetch("x");',
      'globalThis.fetch("x");',
      "globalThis['fetch']('x');",
      'globalThis[`fetch`]("x");',
      'const { fetch: f } = globalThis;',
      "const { 'fetch': f } = globalThis;",
      "const { ['fetch']: f } = globalThis;",
    ]) {
      expect({ text, names: networkNames(parse('run.ts', text)) }).toEqual({ text, names: ['fetch'] });
    }
    for (const specifier of [
      './registry-lookup.js',
      '../src/registry-lookup.js',
      '.././src/./registry-lookup.js',
      '../dist/registry-lookup.js',
      './registry-lookup.ts',
    ]) {
      for (const text of [`import '${specifier}';`, `export * from '${specifier}';`, `import r = require('${specifier}');`]) {
        expect({ text, loaded: parse('run.ts', text).loaded }).toEqual({ text, loaded: ['registry-lookup.ts'] });
      }
      expect(parse('run.ts', `void import('${specifier}');`).dynamic).toEqual([{ argument: 'registry-lookup.ts', command: null }]);
    }
  });
});
