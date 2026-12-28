// The reusable workflow, .github/workflows/gates.yml, read as a file.
//
// A workflow is only proven by a hosted run, and this one cannot run from
// its own repository at all: it is called by other repositories. What can be
// held here is its shape: that it is callable and nothing else, that the
// workflow ref stays the single pin, that the job asks for exactly the
// permissions it documents, that it is the README's advisory job and names
// the Action by the same commit id, and that every input it hands the Action
// and every output it passes back exists in action.yml.

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  'timeout-minutes'?: unknown;
}
interface Job {
  name?: string;
  'runs-on'?: unknown;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  concurrency?: unknown;
  if?: string;
  needs?: unknown;
  secrets?: unknown;
  steps?: Step[];
}
interface CallInput {
  type?: string;
  required?: boolean;
  default?: unknown;
  description?: string;
}
interface Workflow {
  name?: string;
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: unknown;
  jobs: Record<string, Job>;
}
interface ActionFile {
  inputs?: Record<string, { default?: string }>;
  outputs?: Record<string, { value?: string }>;
}

const text = readFileSync(path.join(ROOT, '.github', 'workflows', 'gates.yml'), 'utf8');
const workflow = parseYaml(text) as Workflow;
const action = parseYaml(readFileSync(path.join(ROOT, 'action.yml'), 'utf8')) as ActionFile;
const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const call = workflow.on.workflow_call as {
  inputs?: Record<string, CallInput>;
  outputs?: Record<string, { value?: string; description?: string }>;
  secrets?: unknown;
};
const inputs = call.inputs ?? {};
const job = workflow.jobs.conductor;
const steps = job?.steps ?? [];
const ACTION = 'vaultcompasshq/conductor@';
const actionStep = steps.find((step) => step.uses?.startsWith(ACTION));

const INSTALL_STEP = 'Install gitleaks and osv-scanner';

// The workflow text with comments removed, whole-line and trailing. The
// header comment names continue-on-error and "uses: ./" in order to say they
// are absent, so a search for either has to read what runs, not what is said.
const executable = text
  .split('\n')
  .map((line) => line.replace(/(^|\s)#.*$/, ''))
  .filter((line) => line.trim().length > 0)
  .join('\n');

// The README's copy-paste advisory job: the first yaml block of its section.
function readmeRecipe(): Workflow {
  const sectionStart = readme.indexOf('### Running the gates as an advisory check');
  const sectionEnd = readme.indexOf('\n### ', sectionStart + 1);
  expect(sectionStart).toBeGreaterThan(-1);
  expect(sectionEnd).toBeGreaterThan(sectionStart);
  const section = readme.slice(sectionStart, sectionEnd);
  const open = section.indexOf('```yaml');
  const close = section.indexOf('```', open + 7);
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return parseYaml(section.slice(open + 7, close)) as Workflow;
}

// An expression that is one inputs.<name> reference and nothing else.
function inputNamed(value: unknown): string | undefined {
  return /^\$\{\{ inputs\.([a-z-]+) \}\}$/.exec(String(value))?.[1];
}

describe('the reusable gates workflow', () => {
  it('is callable and has no other trigger', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_call']);
  });

  it('has one job, with the id the documented check name is built from', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['conductor']);
    // A name: on the job would replace the id in the check name.
    expect(job?.name).toBeUndefined();
    expect(readme).toContain('`gates / conductor`');
  });

  it('takes no version input, so the workflow ref is the single pin', () => {
    const names = Object.keys(inputs);
    expect(names.filter((name) => name.endsWith('-version') && name !== 'node-version')).toEqual([]);
    for (const name of ['conductor-version', 'dep-guard-version', 'vault-guard-version', 'intent-guard-version']) {
      // Still inputs of the Action: if one is renamed there, this list is stale.
      expect(Object.keys(action.inputs ?? {})).toContain(name);
      expect(names).not.toContain(name);
      expect(Object.keys(actionStep?.with ?? {})).not.toContain(name);
    }
  });

  it('declares every input optional, typed, and with the documented default', () => {
    const shape = Object.fromEntries(
      Object.entries(inputs).map(([name, input]) => [name, [input.type, input.required, input.default]])
    );
    expect(shape).toEqual({
      advisory: ['boolean', false, false],
      'pr-comment': ['boolean', false, true],
      'pr-comment-marker': ['string', false, ''],
      stage: ['string', false, 'ci'],
      preview: ['boolean', false, true],
      'working-directory': ['string', false, '.'],
      'install-external-gates': ['boolean', false, true],
      'runs-on': ['string', false, 'ubuntu-latest'],
      'node-version': ['string', false, '22.23.4'],
      'timeout-minutes': ['number', false, 30],
    });
    for (const input of Object.values(inputs)) {
      expect(input.description?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('uses every input it declares, and no input it does not declare', () => {
    const referenced = new Set([...executable.matchAll(/inputs\.([a-z-]+)/g)].map((match) => match[1]));
    expect([...referenced].sort()).toEqual(Object.keys(inputs).sort());
  });

  it('has exactly the keys it is documented to have, at every level', () => {
    // An exact list at each level, so a key cannot be added quietly. env is
    // the one that matters most: docs/pull-request-trust-boundary.md names a
    // workflow step that blanks GITHUB_BASE_REF in its own env as a way
    // around pull-request mode, and an env: here, on the workflow, the job or
    // a step, would do that for every caller at once. container, services,
    // environment and defaults change where and as what the gates run.
    expect(Object.keys(workflow).sort()).toEqual(['jobs', 'name', 'on', 'permissions']);
    expect(Object.keys(job ?? {}).sort()).toEqual(['outputs', 'permissions', 'runs-on', 'steps']);
    expect(steps.map((step) => Object.keys(step).sort())).toEqual([
      ['uses', 'with'],
      ['uses', 'with'],
      ['if', 'name', 'run'],
      ['id', 'timeout-minutes', 'uses', 'with'],
    ]);
    expect(steps[0]?.uses).toMatch(/^actions\/checkout@/);
    expect(steps[1]?.uses).toMatch(/^actions\/setup-node@/);
    expect(Object.keys(steps[1]?.with ?? {}).sort()).toEqual(['node-version', 'package-manager-cache']);
    expect(steps[1]?.with?.['package-manager-cache']).toBe(false);
    expect(steps[3]).toBe(actionStep);
  });

  it('asks for contents read and pull-requests write on the job, and nothing at the workflow level', () => {
    expect(workflow.permissions).toEqual({});
    expect(job?.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
  });

  it('takes no secret and reads none', () => {
    expect(call.secrets).toBeUndefined();
    expect(executable).not.toMatch(/secrets\./);
    expect(executable).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|github\.token/);
  });

  it('pins every action by a full commit id with a version comment, and runs one script', () => {
    expect(steps).toHaveLength(4);
    expect(steps.filter((step) => step.run !== undefined).map((step) => step.name)).toEqual([INSTALL_STEP]);
    for (const step of steps.filter((entry) => entry.run === undefined)) {
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
    const usesLines = text.split('\n').filter((line) => /^\s*(- )?uses:/.test(line));
    expect(usesLines).toHaveLength(3);
    for (const line of usesLines) {
      expect(line).toMatch(/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it('never names the Action by path, which in a called workflow is the caller\'s checkout', () => {
    expect(executable).not.toMatch(/uses:\s*\.\//);
  });

  it('checks out the whole history and leaves no credentials behind', () => {
    const checkout = steps[0];
    expect(checkout?.uses).toMatch(/^actions\/checkout@/);
    expect(checkout?.with).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
  });

  it('has no continue-on-error, no job condition, no needs and no concurrency group', () => {
    expect(executable).not.toMatch(/continue-on-error/);
    expect(job?.if).toBeUndefined();
    expect(job?.needs).toBeUndefined();
    // One step has a condition, the external gates install, held below.
    expect(steps.filter((step) => step.if !== undefined).map((step) => step.name)).toEqual([INSTALL_STEP]);
    expect(workflow.concurrency).toBeUndefined();
    expect(job?.concurrency).toBeUndefined();
  });

  it('takes the runner label, the Node version and the step time limit from its inputs', () => {
    expect(inputNamed(job?.['runs-on'])).toBe('runs-on');
    expect(inputNamed(steps[1]?.with?.['node-version'])).toBe('node-version');
    expect(inputNamed(actionStep?.['timeout-minutes'])).toBe('timeout-minutes');
  });

  it('hands the Action only inputs action.yml declares, each from the input of the same name', () => {
    const passed = actionStep?.with ?? {};
    // THE EXACT LIST. A new name here must be an input of action.yml AT THE
    // PINNED COMMIT, the one the uses: line names, not only in this tree: the
    // loop below reads the tree, and the Action the workflow runs is the last
    // release. Check with git show <pinned id>:action.yml before adding one.
    expect(Object.keys(passed).sort()).toEqual(
      ['advisory', 'pr-comment', 'pr-comment-marker', 'preview', 'stage', 'working-directory'].sort()
    );
    for (const [name, value] of Object.entries(passed)) {
      expect(Object.keys(action.inputs ?? {})).toContain(name);
      expect(inputNamed(value)).toBe(name);
    }
  });

  it('keeps the Action defaults for the inputs it only passes on', () => {
    // advisory, stage, preview and working-directory default here to what
    // the Action defaults to, so a caller that sets nothing gets the Action's
    // own behaviour. pr-comment is the one deliberate difference.
    for (const name of ['advisory', 'stage', 'preview', 'working-directory', 'pr-comment-marker']) {
      expect([name, String(inputs[name]?.default)]).toEqual([name, action.inputs?.[name]?.default]);
    }
    expect(action.inputs?.['pr-comment']?.default).toBe('false');
    expect(inputs['pr-comment']?.default).toBe(true);
  });

  it('passes back the verdict, mapped to a real output of the Action', () => {
    expect(Object.keys(call.outputs ?? {})).toEqual(['verdict']);
    expect(call.outputs?.verdict?.value).toBe('${{ jobs.conductor.outputs.verdict }}');
    expect(job?.outputs).toEqual({ verdict: '${{ steps.conductor.outputs.verdict }}' });
    expect(actionStep?.id).toBe('conductor');
    for (const [name, value] of Object.entries(job?.outputs ?? {})) {
      const match = /^\$\{\{ steps\.conductor\.outputs\.([a-z-]+) \}\}$/.exec(value);
      expect([name, match?.[1]]).toEqual([name, name]);
      expect(Object.keys(action.outputs ?? {})).toContain(name);
    }
  });
});

describe('the external gates install step', () => {
  const install = steps.find((step) => step.name === INSTALL_STEP);
  const runbook = readFileSync(path.join(ROOT, 'docs', 'adopter-runbook.md'), 'utf8');

  // The runbook's workflow: the first yaml block of its step 2.
  function runbookInstall(): Step | undefined {
    const sectionStart = runbook.indexOf('## 2. Add one workflow, in advisory mode');
    const open = runbook.indexOf('```yaml', sectionStart);
    const close = runbook.indexOf('```', open + 7);
    expect(sectionStart).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(sectionStart);
    expect(close).toBeGreaterThan(open);
    const parsed = parseYaml(runbook.slice(open + 7, close)) as Workflow;
    return Object.values(parsed.jobs)
      .flatMap((entry) => entry.steps ?? [])
      .find((step) => step.name === INSTALL_STEP);
  }

  it('is the runbook install step, script for script', () => {
    const theirs = runbookInstall();
    expect(theirs?.run).toBeDefined();
    expect(install?.run).toBe(theirs?.run);
  });

  it('names a version, a download address and a sha256 for each binary, and hands the directory on by GITHUB_PATH', () => {
    // Not a second copy of the pins: the equality above holds the values.
    // This holds that the script still has the parts worth comparing, so an
    // emptied step in both files does not pass.
    const script = install?.run ?? '';
    expect(script).toMatch(/https:\/\/github\.com\/gitleaks\/gitleaks\/releases\/download\/v\d+\.\d+\.\d+\/gitleaks_\d+\.\d+\.\d+_linux_x64\.tar\.gz/);
    expect(script).toMatch(/https:\/\/github\.com\/google\/osv-scanner\/releases\/download\/v\d+\.\d+\.\d+\/osv-scanner_linux_amd64/);
    expect(script.match(/echo "[0-9a-f]{64} {2}\S+" \| sha256sum -c -/g)).toHaveLength(2);
    expect(script).toContain('set -euo pipefail');
    expect(script).toContain('echo "$bin" >> "$GITHUB_PATH"');
  });

  it('runs only when the input is true and the runner is Linux on X64', () => {
    expect(install?.if).toBe("inputs.install-external-gates && runner.os == 'Linux' && runner.arch == 'X64'");
    expect(install?.uses).toBeUndefined();
    expect(install?.with).toBeUndefined();
    expect(Object.keys(install ?? {}).sort()).toEqual(['if', 'name', 'run']);
  });

  it('comes after setup-node and directly before the Action step', () => {
    const at = steps.findIndex((step) => step.name === INSTALL_STEP);
    expect(at).toBe(2);
    expect(steps[at + 1]).toBe(actionStep);
    expect(steps.indexOf(actionStep as Step)).toBe(steps.length - 1);
  });
});

// What to do when one of the comparisons with the README recipe fails. This
// repository's own Dependabot moves the ids in gates.yml on its own, and the
// workflow is documented as the README's job, so the three places move
// together or not at all.
const MOVE_TOGETHER =
  'gates.yml and the README advisory recipe name different commit ids. A bump of ' +
  '.github/workflows/gates.yml (by Dependabot or by hand) must move the README recipes and ' +
  'docs/adopter-runbook.md in the same pull request; see CONTRIBUTING.md, "Everywhere a version is pinned".';

function sameId(what: string, inWorkflow: unknown, inReadme: unknown): void {
  if (inWorkflow === undefined || inReadme === undefined || inWorkflow !== inReadme) {
    throw new Error(`${what}: gates.yml has ${String(inWorkflow)}, the README recipe has ${String(inReadme)}. ${MOVE_TOGETHER}`);
  }
}

describe('the reusable gates workflow and the README', () => {
  // Read inside the tests, never while the file is collected: a renamed
  // README heading then fails as the named test below, not as a suite that
  // could not be loaded.
  const recipe = (): Workflow => readmeRecipe();
  const recipeSteps = (): Step[] => Object.values(recipe().jobs).flatMap((entry) => entry.steps ?? []);
  const recipeAction = (): Step | undefined => recipeSteps().find((step) => step.uses?.startsWith(ACTION));

  it('finds the advisory recipe in the README', () => {
    expect(Object.keys(recipe().jobs)).toHaveLength(1);
    expect(recipeSteps()).toHaveLength(3);
    expect(recipeAction()).toBeDefined();
  });

  it('names the Action by the commit id the README recipe names', () => {
    // A bump of the Action pin in gates.yml must move the README recipes and
    // the runbook in the same pull request (MOVE_TOGETHER says so on failure).
    sameId('the Action pin', actionStep?.uses, recipeAction()?.uses);
    // And the same trailing version comment, since a reader takes the release
    // from it.
    const line = (source: string): string | undefined =>
      source.split('\n').find((entry) => entry.includes(`uses: ${String(actionStep?.uses)}`))?.trim().replace(/^- /, '');
    sameId('the Action pin and its version comment', line(text), line(readme));
  });

  it('is the README advisory job: the same checkout, setup-node, permissions and time limit', () => {
    const recipeJob = Object.values(recipe().jobs)[0];
    const theirs = recipeSteps();
    expect(recipeJob?.permissions).toEqual(job?.permissions);
    expect(recipeJob?.['runs-on']).toBe(inputs['runs-on']?.default);
    expect(theirs).toHaveLength(3);
    // The checkout and setup-node ids. A bump of either in gates.yml must
    // move the README recipes and the runbook in the same pull request.
    sameId('the checkout id', steps[0]?.uses, theirs[0]?.uses);
    sameId('the setup-node id', steps[1]?.uses, theirs[1]?.uses);
    expect(theirs[0]).toEqual(steps[0]);
    expect(theirs[1]?.with).toEqual({ ...steps[1]?.with, 'node-version': inputs['node-version']?.default });
    expect(recipeAction()?.['timeout-minutes']).toBe(inputs['timeout-minutes']?.default);
    // The recipe sets advisory and pr-comment; the caller example sets
    // advisory and takes pr-comment from the default here.
    expect(recipeAction()?.with).toEqual({ 'pr-comment': true, advisory: true });
  });

  it('is named in the README only by a full commit id or the marked placeholder', () => {
    const refs = [...readme.matchAll(/vaultcompasshq\/conductor\/\.github\/workflows\/gates\.yml@(<[^>]*>|\S+)/g)].map(
      (match) => match[1]
    );
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^([0-9a-f]{40}|<40-character SHA>)$/);
    }
  });

  it('is on the release list in CONTRIBUTING.md', () => {
    const contributing = readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
    const start = contributing.indexOf('### Everywhere a version is pinned');
    const end = contributing.indexOf('\n### ', start + 1);
    expect(start).toBeGreaterThan(-1);
    expect(contributing.slice(start, end)).toContain('.github/workflows/gates.yml');
  });
});
