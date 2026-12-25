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
  /** Module specifiers loaded with the file: import, export from, and import equals. */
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

function read(file: string): Module {
  const source = ts.createSourceFile(file, readFileSync(path.join(SRC, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const found: Module = { loaded: [], dynamic: [], names: new Set() };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      found.loaded.push((node.moduleSpecifier as ts.StringLiteral).text);
    }
    if (ts.isExternalModuleReference(node)) {
      found.loaded.push(node.expression.getText(source));
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      found.dynamic.push({
        argument: argument !== undefined && ts.isStringLiteral(argument) ? argument.text : '(computed)',
        command: commandAround(node),
      });
    }
    if (ts.isIdentifier(node)) {
      found.names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const MODULES = new Map(
  readdirSync(SRC)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file, read(file)] as const)
);

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const module = MODULES.get(file);
    if (module === undefined) throw new Error(`${file} is not under src/`);
    queue.push(...module.loaded.filter((each) => each.startsWith('./')).map((each) => each.slice(2).replace(/\.js$/, '.ts')));
  }
  return seen;
}

describe('the lookup is only in conductor doctor', () => {
  it('loads neither doctor.ts nor registry.ts with the CLI or from the run and init modules', () => {
    for (const entry of ['cli.ts', 'run.ts', 'init.ts']) {
      const files = reachable(entry);
      // The walk is real: it gets as far as the gate runner's own imports.
      if (entry !== 'init.ts') expect([...files]).toEqual(expect.arrayContaining(['gate-runner.ts', 'resolve.ts']));
      expect(files.has('doctor.ts')).toBe(false);
      expect(files.has('registry.ts')).toBe(false);
    }
  });

  it('has one import() in the whole source, of doctor.js, inside the doctor command', () => {
    const all = [...MODULES].flatMap(([file, module]) => module.dynamic.map((each) => ({ file, ...each })));
    expect(all).toEqual([{ file: 'cli.ts', argument: './doctor.js', command: 'doctor' }]);
  });

  it('loads registry.ts from doctor.ts alone', () => {
    const importers = [...MODULES].filter(([, module]) => module.loaded.includes('./registry.js')).map(([file]) => file);
    expect(importers).toEqual(['doctor.ts']);
  });

  it('imports no network module anywhere, and names a network global in the doctor command modules only', () => {
    const network = /^(?:node:)?(?:https?|http2|net|tls|dgram|dns|dns\/promises|module)$|^undici$/;
    const globals = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'createRequire', 'getBuiltinModule'];
    for (const [file, module] of MODULES) {
      expect({ file, network: module.loaded.filter((each) => network.test(each)) }).toEqual({ file, network: [] });
      const used = globals.filter((name) => module.names.has(name));
      const allowed = ['doctor.ts', 'registry.ts'].includes(file) ? ['fetch'] : [];
      expect({ file, used }).toEqual({ file, used: allowed });
    }
  });
});
