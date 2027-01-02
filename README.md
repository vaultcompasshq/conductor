# conductor

conductor is the one required check for a repository an AI agent edits. It
runs the scanners a maintainer already trusts beside the three family
gates, which check what those scanners do not: a hallucinated package name,
a credential caught before the edit lands, a pull request that edits its
own gate, a change that reaches outside what was approved for it.

It does that by running five gates over one policy file, one init, one
hook and one report: three from this family, and two the adopter already
installs, gitleaks for secrets anywhere in git history and osv-scanner for
known vulnerabilities. conductor scans nothing itself and installs nothing
that is not its own. Delete conductor and every one of those five still
runs, with exactly the configuration it had.

The claim is checked in public. The
[conductor-proof](https://github.com/vaultcompasshq/conductor-proof)
repository runs an ordinary gitleaks and osv-scanner job beside conductor,
with six pull requests left open on purpose, one planted problem each.
Read the checks on each pull request rather than this table.

| Planted problem | Ordinary job | conductor |
| --- | --- | --- |
| [A dependency whose name does not exist on npm](https://github.com/vaultcompasshq/conductor-proof/pull/6) | pass | fail |
| [A pull request that turns off its own checks, then adds that dependency](https://github.com/vaultcompasshq/conductor-proof/pull/7) | skipped | fail |
| [A credential-shaped string in a test fixture](https://github.com/vaultcompasshq/conductor-proof/pull/8) | fail | fail |
| [An edit to a path the intent contract protects](https://github.com/vaultcompasshq/conductor-proof/pull/11) | pass | fail |
| [A credential-shaped string committed, then replaced, so only history carries it](https://github.com/vaultcompasshq/conductor-proof/pull/15) | fail | fail |
| [A dependency at a version with a known advisory](https://github.com/vaultcompasshq/conductor-proof/pull/16) | fail | fail |

The rows where both fail are parity, not a catch: both jobs run gitleaks
and osv-scanner, so both see a credential shape, a credential in history,
and a known advisory. The other three are what a scanner that only knows
about vulnerabilities and secrets has no way to know.

**What it covers, and what it does not.** It runs on a developer machine
(the CLI and one pre-commit hook) and in GitHub Actions (the composite
Action in this repository); it ships no recipe for, and is not tested on,
any other CI system. Dependency name checks (dep-guard) read npm and Python
manifests and lockfiles, not Go; known-vulnerability scanning (osv-scanner)
reads the lockfiles of many ecosystems; the secrets and intent gates do not
depend on the language. Node 22 or later. The detail is under
[Requirements and supported platforms](#requirements-and-supported-platforms).

**Words used below.** A **gate** is one scanner conductor runs. A **stage**
is when that gate runs: `commit`, `push`, or `ci`. An **intent contract** is
the approved scope the intent gate checks; init writes that gate unenforced
until a contract is frozen, so it can be left for later. A **baseline** is a
finding recorded as accepted in a gate's own file. The **base branch** is
the branch a pull request merges into; on a pull request the rules are read
from it.

## Contents

- [Quick start](#quick-start)
- [After the gates: a dated list of what to fix](#after-the-gates-a-dated-list-of-what-to-fix)
- [Requirements and supported platforms](#requirements-and-supported-platforms)
- [Part of the Vault & Compass guardrails](#part-of-the-vault--compass-guardrails)
- [Adopting conductor: the careful path](#adopting-conductor-the-careful-path)
- [Adoption ramp](#adoption-ramp)
- [Why](#why)
- [What it deliberately is not](#what-it-deliberately-is-not)
- [Reference](#reference)
- [The Action](#the-action)
  - [Inputs and outputs at a glance](#inputs-and-outputs-at-a-glance)
  - [What a history scan costs](#what-a-history-scan-costs)
  - [Running the gates as an advisory check](#running-the-gates-as-an-advisory-check)
  - [The advisory job as a reusable workflow](#the-advisory-job-as-a-reusable-workflow)
  - [Adopting conductor](#adopting-conductor)
  - [The report as a pull request comment](#the-report-as-a-pull-request-comment)
- [What is in and what is out](#what-is-in-and-what-is-out)
- [Design notes](#design-notes)
- [License](#license)

Every id conductor writes (`conductor/gate-missing` and the rest) is
described on one page: [docs/rule-ids.md](docs/rule-ids.md).

## Quick start

With Node 22 or later, from the root of a git repository:

```sh
npm install -g @vaultcompass/conductor @vaultcompass/dep-guard @vaultcompass/vault-guard @vaultcompass/intent-guard
conductor init --dry-run   # prints every file it would write, writes nothing
conductor init             # writes .guardrails.yaml and .guardrails/manifest.json
conductor run              # runs every enabled gate and prints one report
```

The install line is the four npm packages. gitleaks and osv-scanner are
not among them: conductor never downloads either one. Install them before
init if you want those two gates on, from their own releases as
[the careful path](#adopting-conductor-the-careful-path) describes. If they
are not on `PATH`, init writes `secrets-history` and `vulnerabilities` as
`enabled: false`. To switch one on later, install the program, then set
`enabled: true` for that gate in `.guardrails.yaml`. A run with either
gate enabled and the program missing exits 2.

**Read the result.** A clean run prints one line that starts `conductor:
clean, nothing blocked` and exits 0. That line names the gates that ran.
At commit those are the gates whose `stage` is `commit`: in the policy
init writes, dependencies and secrets. Re-run with `--verbose` to see what
each gate scanned: vault-guard prints `filesScanned`, dep-guard prints the
lockfile it read. Otherwise read the `verdict-token:` line
at the top of the report: `blocked (N)` is exit 1, N findings to look at, and
`could-not-run` is exit 2, a gate that could not check, with the reason
beside its name. Exit 0 is `pass`, or `nothing-checked` or
`unenforced-findings (N)`, which are not a pass
([every token](docs/commands.md#the-verdict-token)).

`nothing-checked` means exit 0, but nothing was checked. A commit-stage
run with nothing staged prints
`conductor: nothing staged, so nothing was scanned.` and, with
`--verbose`, `verdict-token: nothing-checked`. A gate that ran and
examined nothing is also named on its own line as `nothing scanned`.
Neither line is a pass.

**Your first run is red? Do this.** If gitleaks and osv-scanner were on
`PATH` when you ran init, a local run judges all of git history and every
lockfile, and every known advisory and every history finding blocks,
whatever its severity. That is the backlog, not what a pull request is judged
on, and you can go on without clearing it:

1. Rotate any key that was ever live. Then run `conductor run --stage commit`,
   which leaves out history and advisories, and fix or accept what the
   secrets gate still reports: it blocks every pull request until you do, and
   a baseline entry counts there only once it is on the base branch.
2. Leave the old advisories and history findings for now. Under the policy
   init writes, a pull request blocks on the advisories it introduces and on
   secrets in the commits it adds, not on the ones already there. One
   exception: merging the base into a branch can report a history secret
   already on the base again; rebasing avoids it.
3. Commit `.guardrails.yaml` and add the workflow below with `advisory: true`
   beside `stage:`, so findings are reported and do not fail the check. Take
   it out again before you
   [make the check required](docs/adopter-runbook.md#7-make-the-check-required).
4. Work through the backlog later, in each tool's own file:
   [the commands and the file formats](docs/adopter-runbook.md#record-reviewed-findings).
   Advisories are recorded by hand, one entry each.

**Check every commit.** `conductor init --hook` adds one
pre-commit hook; put `--dry-run` after it to look first. Without the
hook, conductor checks no commit: init on its own writes nothing that runs
at commit.

Init also adds a `.guardrails/` line to `.gitignore` when it is missing
(the dry run lists it), and it turns on the gitleaks and osv-scanner gates
only when it finds those programs on `PATH` on the machine that runs it,
with a warning saying so. Install them first if you want them in the
policy, or enable them by hand later.

If init refuses the hook (a `core.hooksPath` that points outside the
repository, or a hook another tool owns), it still writes `.guardrails.yaml`
when there is none yet, says what it wrote and what it refused, and exits 2;
the dry run shows the same refusal first.

It refuses in the same way when the hook would check nothing: when no gate
would run at commit under `.guardrails.yaml` (none found on the machine, all
switched off, or all moved to a later stage). It also refuses when that file
does not parse, since the hook would then block every commit, and when
`--adopt` would replace a gate's own hook while the policy does not run every
gate in that hook at commit and enforce it. Install dep-guard or vault-guard
before you run init: a gate it does not find is switched off in the file,
and init never rewrites the file. Two limits:

- One hook serves every linked work tree, and each commit reads the policy
  file of the work tree it is made in. A work tree whose own copy switches
  every gate off commits unchecked, and init cannot see that from the main
  checkout.
- A hook that conductor 1.6.0 or earlier installed over such a policy stays.
  Run init with `--hook` again, which says so, then fix the policy or run
  init with `--revert`. Once the hook runs a later conductor, each
  commit prints that no gate checked it.

The hook runs the commit stage on each commit: the gates whose `stage` is
`commit`, which in the policy init writes are the dependency and secrets
gates. A gate with a later stage (the intent gate, at `ci`) is deferred to
CI, and its status line says so. When the commit is clean the hook prints one
summary line, plus one status line per gate on stderr.
Each gate can also be installed and run on its own.

Then the same gates on every pull request, a lighter run on each push to
main, and a full scan every day, as one pinned workflow. Save it as
`.github/workflows/guardrails.yml`:

```yaml
name: guardrails
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 4 * * *'
  workflow_dispatch:
permissions:
  contents: read
  security-events: write
jobs:
  gates:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
      # The Action does not install Node itself; it uses the one on the
      # runner, and refuses an npm older than 10.5.2 (Node 22.0.0 ships
      # 10.5.1). Pin an exact release, as every recipe below does.
      # package-manager-cache is off because setup-node otherwise restores an
      # npm cache into this job when the pull request's package.json names npm
      # as its package manager, and nothing the pull request picks should land
      # on the runner before the gates.
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22.23.4'
          package-manager-cache: false
      - name: Install gitleaks and osv-scanner
        run: |
          set -euo pipefail
          bin="$RUNNER_TEMP/external-gates"
          mkdir -p "$bin"
          cd "$RUNNER_TEMP"
          curl -sSLO --retry 3 https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
          echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  gitleaks_8.30.1_linux_x64.tar.gz" | sha256sum -c -
          tar -xzf gitleaks_8.30.1_linux_x64.tar.gz -C "$bin" gitleaks
          curl -sSL --retry 3 -o "$bin/osv-scanner" https://github.com/google/osv-scanner/releases/download/v2.6.0/osv-scanner_linux_amd64
          echo "ca69b3d3cd08f889a49dc0a383122f71cc528b83803671df5fd874d97485b108  $bin/osv-scanner" | sha256sum -c -
          chmod +x "$bin/osv-scanner"
          echo "$bin" >> "$GITHUB_PATH"
      - uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          stage: ${{ github.event_name == 'push' && 'push' || 'ci' }}
      - uses: github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370 # v4.39.1
        if: always()
        # On the upload step only, never on the conductor step or the job:
        # the log does not exist when the run failed before writing it, and
        # a private repository without GitHub Code Security gets no alerts
        # from the upload.
        continue-on-error: true
        with:
          sarif_file: conductor.sarif
```

The `setup-node` step and the `continue-on-error` on the upload step are the
same as in the recipes under [The Action](#the-action) and in the
[adopter runbook](docs/adopter-runbook.md). `action.yml` installs the four
npm packages with the runner's own `npm` and checks that it is 10.5.2 or
newer before it installs anything, so the Node on the runner decides
whether the Action can run at all. What Node a given `ubuntu-latest` image
carries when no `setup-node` step runs was not checked for this page.

On permissions for the upload step: the `github/codeql-action` README
(its "Workflow Permissions" section) asks every code-scanning workflow for
`security-events: write`, and a workflow in a private repository for
`contents: read` as well; the recipes here carry both. Some GitHub
documentation on uploading SARIF also lists `actions: read` for a private
repository. That was not confirmed against the action's own README or
action.yml for this page, so the recipes do not add it; it is not verified
whether a private repository needs it.

One pin, not five: the action tag decides which version of each of the four
npm packages is installed. The install step for gitleaks and osv-scanner is
needed when the policy enables the secrets-history and vulnerabilities gates,
and it pins both by version and checksum. On a pull request every gate reads
its rules from the base branch, so a change cannot turn off the check that
exists to catch it. The first pull request under a new policy cannot be judged
by that policy: into the default branch it is reported as a proposal, exit 0
with nothing enforced, so read the careful path below before you make the
check required.

The local path, then CI, in order:

1. Commit `.guardrails.yaml` and `.gitignore`.
2. Open a branch and a first pull request into the default branch. That
   pull request is a proposal: it enforces nothing.
3. Merge it.
4. Open a second pull request. That is the first run the merged policy
   judges.

A report-only start exists before the check is required: `enforce: false`
on a gate in `.guardrails.yaml`, `advisory: true` on the Action step, and
the `--advisory` flag on a run. A blocking finding then prints and does
not fail the run. A gate that could not run still exits 2.

The first pull request that adds this workflow also gets one comment per tool
in the SARIF log from GitHub's `github-advanced-security` bot, each saying
code scanning has recently been set up: five identical comments when all five
gates run, because the log carries one run per gate. They are GitHub's, not
conductor's, they are harmless, and they appear once.

What each trigger runs. A pull request runs every gate at stage `ci`, and the
history scan reads the commits the pull request adds. The secrets gate
(vault-guard) reads the whole tree, so a secret still in a committed file on
the base branch blocks a pull request that did not touch it, until it is
removed or accepted; see [What a pull request is judged on](docs/adopter-runbook.md#what-a-pull-request-is-judged-on)
for each gate. A push to main runs at stage `push`: the
dependencies and secrets gates over the tree, and not the history scan or
osv-scanner, which are named as deferred in the report. The daily schedule
and a manual run have no base, so they run at stage `ci` over the whole of git
history and every tracked lockfile. The `fetch-depth: 0` above is what makes
that history scan possible: a shallow checkout makes the history gate
could-not-run on a pull request or a scheduled run alike, and exit 2 when the
gate is enforced (on a pull request it is always enforced).

What this gives up. A secret pushed straight to main with no pull request, and
a new advisory against a dependency already on main, are seen at the next
scheduled run, up to a day later, rather than on the push. Every change that
goes through a pull request is still fully judged.

Expect the scheduled run to be red at first. It judges the history and the
lockfiles as they stand, including what was there before conductor, and every
finding blocks. When it blocks, the report says how many of the findings
predate the policy file and lists each tool's own ignore file as the way to
record a reviewed one; see "Adoption ramp" below. A scheduled run is not a
required check, and a red one is the backlog, shown honestly. GitHub disables
scheduled workflows in a public repository after a period without repository
activity, and a failing scheduled run notifies whoever last edited the
schedule, so check that the schedule is still running.

The expression that picks the stage (`github.event_name == 'push' && 'push' ||
'ci'`) is standard Actions syntax but has not been run on a real runner for
this recipe. Check that the first push run's report lists secrets-history and
vulnerabilities as deferred, and that the first scheduled run does not, before
you rely on it.

## After the gates: a dated list of what to fix

`conductor-assess` turns a security scan of a repository you already have into
a dated list of findings, and checks that list again as you work through it.

It is a separate package. It reads conductor's report, and it changes nothing
about what `conductor run` reports or exits with.

You need Node.js 22.18 or later, git, and a full clone of a repository you
trust. Run the last three commands at the top of that repository.

```sh
brew install gitleaks osv-scanner    # or install both from their own releases
npm install -g @vaultcompass/conductor @vaultcompass/dep-guard @vaultcompass/vault-guard @vaultcompass/intent-guard @vaultcompass/conductor-assess

conductor init             # writes .guardrails.yaml, conductor's settings
conductor-assess assess    # writes .conductor-assess/ASSESSMENT.md and baseline.json
git add .guardrails.yaml .gitignore .conductor-assess && git commit -m "Security baseline"
```

Repository: [vaultcompasshq/conductor-assess](https://github.com/vaultcompasshq/conductor-assess).

## Requirements and supported platforms

What is stated here is read from `package.json`, `action.yml`, `src/` and
this repository's own workflows, or was run for this page on macOS with
Node 22.23.4 and git 2.39.5. Anything else is marked as not verified.

**Node 22 or later.** `package.json` declares `"node": ">=22"` in
`engines`. Of the gate versions the Action pins by default, dep-guard 0.24.0
declares `>=22` and vault-guard 1.17.0 `>=22.0.0`; intent-guard 1.15.0
declares no `engines`. This repository's CI runs on Node 22.x, its release
job and the recipes in this README pin 22.23.4. Under the Action the floor
is also npm's: `action.yml` refuses an npm older than 10.5.2, which rules
out Node 22.0.0 (it ships npm 10.5.1), so use 22.1.0 or later there, which
is what that check's error message names. Node 20.13.0 and later also carry
an npm that passes the check, but that is a statement about npm, not about
conductor: Node 20 is below the `engines` floor, and running conductor or
the gates on it is not verified.

**git.** No general minimum is enforced. On a pull-request run with the
secrets-history gate (gitleaks) enabled, git 2.31 or later is required,
because conductor hands gitleaks `git log --diff-merges=first-parent`; an
older git makes that gate could-not-run, naming the version, and the other
gates still run. The full history scan also needs a full clone
(`fetch-depth: 0` in Actions).

**Ecosystems, per gate.** The five gates do not cover the same things:

| Gate | What it reads | Ecosystems |
| --- | --- | --- |
| dependencies (dep-guard) | manifests and lockfiles | npm (`package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`; `yarn.lock` and `bun.lock` are noted, not parsed) and Python (requirements files, `pyproject.toml`, `Pipfile`, and four Python lockfiles read for names). Not Go. See dep-guard's [ecosystem coverage](https://github.com/vaultcompasshq/dep-guard/blob/main/docs/ecosystem-coverage.md). |
| secrets (vault-guard) | files, for credential patterns | not tied to a language; see the [vault-guard documentation](https://github.com/vaultcompasshq/vault-guard) for which files it scans |
| intent (intent-guard) | the changed paths, against a frozen contract | not tied to a language |
| secrets-history (gitleaks) | git history | not tied to a language |
| vulnerabilities (osv-scanner) | tracked lockfiles, handed by name | JavaScript (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`), Go (`go.mod`), Python (`poetry.lock`, `Pipfile.lock`, `uv.lock`, `pdm.lock`, `pylock.toml`, and requirements files pinned with `==`), Rust (`Cargo.lock`), Ruby (`Gemfile.lock`, `gems.locked`), PHP (`composer.lock`), JVM (`gradle.lockfile`, `buildscript-gradle.lockfile`, `gradle/verification-metadata.xml`), .NET (`packages.lock.json`, `packages.config`), Elixir (`mix.lock`), Dart (`pubspec.lock`), Swift (`Package.resolved`), Conan (`conan.lock`), R (`renv.lock`), Haskell (`cabal.project.freeze`, `stack.yaml.lock`) |

The vulnerabilities list is `OSV_LOCKFILE_ECOSYSTEMS` in `src/products.ts`.
`go.sum`, `Podfile.lock`, `deno.lock` and `Gopkg.lock` are not handed to
osv-scanner (osv-scanner 2.4.0, the version measured, rejects them or
has no extractor for them), and a tracked manifest
with no lockfile beside it is not scanned; the report names such files in a
`conductor/manifests-not-handed` note. So the dependency-name checks cover
npm and Python only, and the known-vulnerability scan covers more.

**CI systems: GitHub Actions only.** `action.yml` is a GitHub composite
action whose steps run in `bash` and read GitHub's own variables
(`GITHUB_BASE_REF`, `GITHUB_EVENT_PATH`, `GITHUB_OUTPUT`, `GITHUB_PATH`).
There is no integration, recipe or test for any other CI system. The CLI
has `--base` and `--trust-base` for a platform where `GITHUB_BASE_REF` is
not set, but running pull-request mode on another CI system is not
verified. The recipes use `runs-on: ubuntu-latest`, and the step that
installs gitleaks and osv-scanner downloads their Linux x64 builds; the
Action on a macOS or Windows runner is not verified.

**Operating systems.**

- **Linux:** this repository's CI runs on GitHub's `ubuntu-latest`.
- **macOS:** the CLI and the hook were run on macOS for this page.
  `conductor init --hook` decides, once, whether a group-writable directory
  on the way to a path it records (the command directory, the node, the
  conductor entry point and the install) is acceptable, with a macOS rule
  (group wheel or admin) and a Linux rule (your private group); a hook
  written after 1.2.2 tests the same group write again at commit. See the
  [adopter runbook](docs/adopter-runbook.md).
- **Windows: not supported yet.** Gates are looked up by their POSIX names,
  so `conductor init` finds none there and says so. With no policy file yet
  it writes every gate off and refuses the pre-commit hook; beside one that
  enables and enforces a gate at commit it installs a hook that blocks every
  commit. Run the gates in CI instead, from a policy file with
  `enabled: true` set by hand
  ([the policy file](docs/policy-file.md)). The hook is a POSIX `sh` script
  (`#!/bin/sh`), the Action's steps are `bash`, and nothing in this
  repository's CI runs on Windows. The source has Windows branches (no
  private git directory is made for the gates; a command directory is not
  expected to be recorded), and none of them has been run on Windows by
  this repository's CI. WSL is not verified either.

**What an Ubuntu user is likely to meet.**

- **A distribution Node older than 22.** Check `node --version` first; a
  Node from a distribution's own packages can be older than the `>=22`
  this package declares (not checked here for any particular Ubuntu
  release). Install Node 22 through a version manager such as nvm, or
  from the Node.js project. conductor on an older Node is not verified.
- **`npm install -g` and permissions.** A global install writes into npm's
  global prefix (`npm config get prefix` prints it). The hook finds gates
  in a prefix you own (a custom npm prefix, or nvm's, where the gates sit
  beside the node the hook records); the runbook lists which directories
  it records and which it refuses. A group-writable prefix made under
  umask 002 on Ubuntu is recorded when the group is provably your own
  private group, and otherwise is not recorded; the runbook says when
  init names the entry to change and how.
- **Global installs by pnpm or volta are not found by the hook.** Seen on
  Linux with pnpm 9.15.9 and 10.28.0 and volta 2.0.2: a pnpm shim starts
  node with the entry file itself, so there is no directory to record,
  and volta gives each package its own bin directory, so the one recorded
  holds only conductor. An enforced gate the hook cannot find is reported
  `binary-missing` and the commit is blocked with exit 2. Put that
  directory on the PATH of the shell that commits, or install the gates as
  devDependencies. See the [adopter runbook](docs/adopter-runbook.md).
- **None of that affects the Action**, which installs the four packages
  itself, globally under the runner temp, at the versions it pins.

## Part of the Vault & Compass guardrails

<!-- guardrails-family: shared block, keep it identical in dep-guard, vault-guard, intent-guard and conductor -->
The Vault & Compass guardrails are three gates over an AI-assisted coding
session, plus an optional umbrella: [dep-guard](https://www.npmjs.com/package/@vaultcompass/dep-guard)
checks what comes in (hallucinated package names, typosquats, tampered
lockfile entries),
[vault-guard](https://www.npmjs.com/package/@vaultcompass/vault-guard) checks
what goes out (credentials about to be committed), and
[intent-guard](https://www.npmjs.com/package/@vaultcompass/intent-guard)
checks the change against what was approved (drift from a frozen intent
contract, and change budgets). Each one installs, configures and runs on its
own;
[conductor](https://www.npmjs.com/package/@vaultcompass/conductor) is the
optional umbrella that runs them from one policy file, one hook and one
report, beside two scanners you install yourself:
[gitleaks](https://github.com/gitleaks/gitleaks) for secrets anywhere in git
history and [osv-scanner](https://github.com/google/osv-scanner) for known
vulnerabilities. conductor scans nothing itself and installs nothing that
is not its own.
<!-- /guardrails-family -->

## Adopting conductor: the careful path

The first pull request under a policy conductor just added cannot be judged
by that policy, so plan for a short, ordered sequence rather than one
command: init, a first pull request in advisory mode, merge, then go
required.

1. **Init.** Install the gates. Each of them is a working tool on its own,
   and none of them needs this one:

   ```
   npm install -g @vaultcompass/dep-guard @vaultcompass/vault-guard @vaultcompass/intent-guard
   ```

   The umbrella is optional. Install it when running the three separately
   has become the annoying part:

   ```
   npm install -g @vaultcompass/conductor
   ```

   The two external gates are installed by you, on your machine and in your
   workflow, from their own releases: [gitleaks](https://github.com/gitleaks/gitleaks)
   8.19 or later and [osv-scanner](https://github.com/google/osv-scanner)
   2.x. conductor never downloads either one. It finds them on `PATH`, and
   when one is enabled in the policy and missing, the run reports
   could-not-run (exit 2) with the install step in the report. Two policy
   lines switch them on:

   ```yaml
   gates:
     secrets-history:
       product: gitleaks
     vulnerabilities:
       product: osv-scanner
   ```

   **Install globally; that is the guidance for CI too.** A devDependency is
   fine beside it for your own pre-commit hook, and nothing about a local
   run changed, but under the Action keep it at the Action's pin or a push
   run is could-not-run (see "The Action" below). It is not what gates
   your pull requests: on a pull-request
   run the umbrella never looks in `node_modules/.bin` at all, because what
   is installed there is chosen by the head's own manifest and lockfile. The
   Action installs all four packages itself, globally, at versions pinned in
   your workflow file. See
   [The pull-request trust boundary](docs/pull-request-trust-boundary.md) and
   [The Action](#the-action) below.

   From the repository root, look before you write:

   ```
   conductor init --dry-run
   ```

   That prints every file it would write or change and writes nothing. Then:

   ```
   conductor init
   ```

   which writes `.guardrails.yaml` with every gate listed and only the ones
   it found switched on, and `.guardrails/manifest.json`, the record init
   reads back on a later `--revert`. The intent gate is written unenforced
   unless a frozen contract already exists at `.intent-guard/intent-contract.yaml`,
   in which case init enforces it from the start rather than leaving a
   frozen contract's protected paths reporting without blocking. **It writes
   no pre-commit hook unless you ask for one:**

   ```
   conductor init --hook
   ```

   adds one pre-commit hook on top of that, running every enabled gate whose
   stage is `commit`. Without it conductor checks no commit. With it, init refuses
   the hook and exits 2 when no gate would run at commit, rather than install
   one that checks nothing. A CI-only adopter that never runs conductor
   locally can stop at the first `conductor init`, with no hook at all.

   The first run with no base (a local `conductor run`, a push, a scheduled
   run) judges all of git history and every tracked lockfile, so on a
   repository with history it can block on findings that were there before
   conductor. It still exits 1 and every finding still blocks; when the
   history or vulnerabilities gate blocks, the report adds an "existing
   findings" section saying how many predate the policy file, how many are in
   files that are gone, and what to do. On a pull request the history gate
   reads the commits it adds, but the secrets gate still reads the whole
   tree; see
   [What a pull request is judged on](docs/adopter-runbook.md#what-a-pull-request-is-judged-on).

   **`.git/hooks` is never part of a clone**, so a hook one checkout has does
   not follow a teammate's clone, or a fresh clone of your own: hooks are per
   clone and per machine. Each clone that wants the hook runs
   `conductor init --hook` once; a repository that already has
   `.guardrails.yaml` gets only the hook from that run, since init never
   rewrites a policy file that already exists.

   Do not wire this into a `package.json` `prepare` script. A failing init
   (no `.git` in a Docker build, a foreign hook already installed, husky's
   own `prepare` key, or conductor not yet installed at install time) would
   fail `npm install` itself for everyone who runs it, not only for the
   person who wanted the hook.

   **`.guardrails/manifest.json` records the absolute path on the machine
   that ran `init`**, for the hook, when there is one, and for the policy
   file alike. That path is specific to your checkout, so do not commit the
   file: init appends `.guardrails/` to `.gitignore` when git does not already
   ignore it, and prints the line instead when it cannot append safely. The file
   lives inside your working tree so `--revert` can find it later, and
   recording repo-relative paths there instead of absolute ones is a known
   gap, not a design; it has not been fixed yet.

   Commit something, now that `--hook` above has installed the pre-commit
   hook (this walkthrough's output below only appears when the hook is
   installed; a bare `conductor init` with no `--hook` runs no gate on
   commit at all). A clean commit prints one summary line on stdout:

   ```
   conductor: clean, nothing blocked. 2 gate(s) ran: dependencies (dep-guard), secrets (vault-guard). Deferred to a later stage: intent (intent-guard) from stage ci. 0 gate(s) left out by --gate. 0 gate(s) not enforced. 1 note(s). 0 suppressed across all gates. Re-run with --verbose for the full report.
   ```

   The line names every disposition a gate can have on that run, with its
   count, even when the count is zero: ran, deferred to a later stage, left
   out by `--gate`, not enforced, and suppressed findings. Which gates appear
   in each depends on your policy file.

   Your terminal also shows one status line per gate, written to stderr so a
   CI job log has a per-gate record even when the report goes to a file,
   such as `conductor: gate dependencies (dep-guard 0.24.0): ok, exit 0` or
   a `skipped (deferred to stage ci)` line for a deferred gate. They carry
   nothing the summary does not; to see only the summary, redirect stderr
   (`conductor run --staged --stage commit 2>/dev/null` in the hook).

   A local `conductor run` on a scratch repository with one fake secret and
   lodash pinned at 4.17.20 prints the full report and exits 1:

   ```
   conductor 1.6.0
   verdict-token: blocked (6)
   gate dependencies (dep-guard 0.24.0): ran, exit 0, 0 blocking
   gate secrets (vault-guard 1.17.0): ran, exit 1, 1 blocking
   gate intent (intent-guard 1.15.0): ran, exit 0, 0 blocking, checked nothing, not enforced
   gate secrets-history (gitleaks 8.30.1): ran, exit 3, 1 blocking
   gate vulnerabilities (osv-scanner 2.4.0): ran, exit 1, 4 blocking
   findings: 6 (6 blocking):
   finding: BLOCKING vault-guard vault-guard/github-token src/config.js:1: Possible secret of type 'github-token'
   finding: BLOCKING gitleaks gitleaks/github-pat src/config.js:1: Uncovered a GitHub Personal Access Token, potentially leading to unauthorized repository access and sensitive content exposure.
   finding: BLOCKING osv-scanner osv-scanner/GHSA-35jh-r3h4-6jhm lodash@4.17.20 (package-lock.json) fix 4.17.21: Command Injection in lodash
   finding: BLOCKING osv-scanner osv-scanner/GHSA-r5fr-rjxr-66jc lodash@4.17.20 (package-lock.json) fix 4.18.0: lodash vulnerable to Code Injection via '_.template' imports key names
   finding: BLOCKING osv-scanner osv-scanner/GHSA-29mw-wpgm-hmr9 lodash@4.17.20 (package-lock.json) fix 4.17.21: Regular Expression Denial of Service (ReDoS) in lodash
   finding: BLOCKING osv-scanner osv-scanner/GHSA-xxjr-mmjv-4gpg lodash@4.17.20 (package-lock.json) fix 4.17.23: Lodash has Prototype Pollution Vulnerability in '_.unset', '_.omit', and '_.pullAt' functions
   next-step: secrets (vault-guard) blocked. Full report: add --gate secrets --verbose to the same command. Where to record a reviewed finding: https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings
   next-step: secrets-history (gitleaks) blocked. Full report: add --gate secrets-history --verbose to the same command. Where to record a reviewed finding: https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings
   next-step: vulnerabilities (osv-scanner) blocked. Full report: add --gate vulnerabilities --verbose to the same command. Where to record a reviewed finding: https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings
   conductor run: 5 gate(s), 6 finding(s)

   dependencies  dep-guard 0.24.0  exit 0  881ms  via dep-guard on node_modules
     threshold medium   suppressed 0   ignored 0
     mode audit   corpusBuiltAt 2026-12-31T01:23:50.973Z   lockfileFormat npm   online false   lookups 0   skipped-by-deadline 0
     note audit-no-tamper-comparison: package-lock.json: this scan has no earlier revision to compare against, so the lockfile-tamper signals that work by comparison (integrity-removed, integrity-changed, integrity-downgraded, tarball-repointed, tarball-repointed-unverified, host-changed, scheme-downgrade, local-source-changed, resolution-unreadable) could not be evaluated for any entry in this lockfile; only the specifier-based git-source and url-source signals ran

   secrets  vault-guard 1.17.0  exit 1  505ms  via vault-guard on node_modules
     BLOCKING  critical  vault-guard/github-token  src/config.js:1:16
         Possible secret of type 'github-token'
     threshold medium   suppressed 0   ignored not reported
     filesScanned 4   patternsActive 59   placeholderSkips 0

   intent  intent-guard 1.15.0  exit 0  297ms  via intent-guard on node_modules  [not enforced]
     threshold not reported   suppressed 0   ignored 0
     contractFound false   contractFrozen false
     no contract: No .intent-guard/intent-contract.yaml (or legacy .conductor/intent-contract.yaml) found and require-frozen is off, so there was no contract to check against and nothing was checked.
     not enforced: enforce is false for this gate in .guardrails.yaml, and it checked nothing here: intent ran but found no contract to check against. This is not a clean result.

   secrets-history  gitleaks 8.30.1  exit 3  121ms  via gitleaks on path
     BLOCKING  high*     gitleaks/github-pat  src/config.js:1:16
         Uncovered a GitHub Personal Access Token, potentially leading to unauthorized repository access and sensitive content exposure.
         commit 3f2b88b  fingerprint 3f2b88b06bde024d3367fcc04063fe57b90ecbe9:src/config.js:github-pat:1
     threshold any   suppressed 0   ignored 0
     entries-raw 1   entries-distinct 1

   vulnerabilities  osv-scanner 2.4.0  exit 1  699ms  via osv-scanner on path
     BLOCKING  high*     osv-scanner/GHSA-35jh-r3h4-6jhm  lodash@4.17.20 (package-lock.json)  fix 4.17.21
         Command Injection in lodash
     BLOCKING  high*     osv-scanner/GHSA-r5fr-rjxr-66jc  lodash@4.17.20 (package-lock.json)  fix 4.18.0
         lodash vulnerable to Code Injection via `_.template` imports key names
     BLOCKING  medium*   osv-scanner/GHSA-29mw-wpgm-hmr9  lodash@4.17.20 (package-lock.json)  fix 4.17.21
         Regular Expression Denial of Service (ReDoS) in lodash
     BLOCKING  medium*   osv-scanner/GHSA-xxjr-mmjv-4gpg  lodash@4.17.20 (package-lock.json)  fix 4.17.23
         Lodash has Prototype Pollution Vulnerability in `_.unset`, `_.omit`, and `_.pullAt` functions
     to clear a blocking advisory that lists a fix: move the package to its "fix" version or later.
       osv-scanner names the package and the lockfile. It does not say whether your own manifest names the
       package or which dependency brings it in, so this report cannot either; "npm explain <package>" shows it.
       - your manifest names it: raise the version there and update the lockfile.
       - another package brings it in (a transitive dependency): upgrade that package to a release that takes
         the fixed version, or pin the fixed version yourself with "overrides" in package.json (npm).
       - neither can be done yet: an [[IgnoredVulns]] entry in osv-scanner.toml with a reason and an ignoreUntil
         date. The cost: the advisory stops blocking while the vulnerable version stays installed, and a pull
         request is judged by the base branch's osv-scanner.toml, so the entry counts once it is merged there.
     threshold any   suppressed 0   ignored 0
     lockfiles 1 (package-lock.json)   sources-with-findings 1

   * severity assigned by the umbrella; that gate reports no per-finding severity.

   existing findings: 1 blocking finding(s) in secrets-history and 4 in vulnerabilities.
     This run has no base, so it judged all of git history and every tracked lockfile, including what was here before conductor.
     On a pull request the history gate reads the commits it adds, present-on-base: report lets old advisories pass, and the secrets gate (vault-guard) reads the whole tree.
     0 of the 1 in secrets-history are only in commits made before .guardrails.yaml was first committed.
     By file: 0 gone at HEAD, 1 still at HEAD (the line may have moved).
     first: read them. A key that was ever live must be rotated; deleting the file does not remove it from history.
     then:  run history and advisories on a schedule, not on every push: the Action's stage: push on push runs
            (README, What a history scan costs).
            accept a reviewed old history finding in .gitleaksignore: its fingerprint (commit:file:rule:line), and per
            "also in" commit the same line with that full commit id in front. gitleaks then drops those records and
            this report does not count them. One line silences every secret on that line in that commit that the
            same rule matches, not only the one you reviewed.
            accept a reviewed advisory in osv-scanner.toml under [[IgnoredVulns]] with a reason; osv-scanner counts
            those, and they show as suppressed here.
            dependencies and secrets keep their own baselines: vault-guard baseline, and .dep-guard.baseline.json
            for dep-guard. Those cover the dependencies and secrets gates, not the history or vulnerability
            findings this section is about.

   verdict: exit 1, 6 blocking finding(s) in 3 of 4 enforced gate(s).
   ```

   The lines under the verdict token are the report's head: one line per
   gate (ran, did not run, skipped or disabled), then how many findings
   there are and the first ten that block, by name, then, on a run that
   blocked, one `next-step:` line per gate that blocked: the two flags that,
   added to the same command, show that gate's full report, and where the
   documentation says a reviewed finding is recorded. The sections under them
   carry the detail, and every finding that does not block.

   The `mode`, `corpusBuiltAt`, `lockfileFormat`, `online`, `lookups` and
   `skipped-by-deadline` line under
   `dependencies`, and the `filesScanned`/`patternsActive` line under
   `secrets`, are each gate's own run facts, one line per gate, added to the
   full report so a reader can see what a gate actually scanned and with
   what, not only its verdict.

   The gates there are the ones that policy enabled, running with their own
   thresholds and their own baselines. The umbrella found nothing of its
   own, because it looks for nothing of its own. Init enabled the history
   and vulnerabilities gates because gitleaks and osv-scanner were on PATH
   on the machine that captured this sample.

   Before opening anything, run `conductor run --verbose` on this same
   checkout. That is the full report your policy will produce for the
   dependency and secrets gates, with no `--trust-base` involved: a direct
   run on your own checkout is already inside the trust boundary, so it
   reads the policy you just wrote. **It is not the full preview for the
   intent gate.** Locally, with no `--base`, the intent gate runs the way it
   runs at a commit: intent-guard's own native flow, which wants an approved
   contract. A policy without `require-frozen: false` reports
   `BLOCKING critical intent-guard/gate-blocked` when there is none. The
   sample above is the other case: `conductor init` wrote
   `require-frozen: false`, so the same local run reports the intent gate as
   having checked nothing and not enforced. On a pull request a base ref
   resolves (conductor reads
   `GITHUB_BASE_REF`, which GitHub sets for the whole job on a
   `pull_request` event), and the umbrella instead prepares a contract for the
   intent gate itself; with no contract to import, that path reports the
   gate `skipped ... no contract` and never reaches the exit code. So a
   first pull request with no contract yet is not blocked by the intent gate
   on the pull request, whatever the local preview showed a moment before.
   See [Intent at a pull request](docs/intent-at-a-pull-request.md) for the
   full mechanism.

   The `BLOCKING` line is what a policy without `require-frozen: false`
   gets. The policy `conductor init` writes while no contract is frozen
   carries `require-frozen: false` under the intent gate's `options`, and
   with it the same local run reports the intent gate as having checked
   nothing (`no contract: ... nothing was checked`, `verdict-token:
   nothing-checked` when no other gate ran) rather than blocking; both
   were checked on conductor 1.2.0 with intent-guard 1.11.0. To give the
   gate a contract, follow
   [Writing and freezing a contract](docs/intent-at-a-pull-request.md#writing-and-freezing-a-contract).

2. **Open the first pull request in advisory mode.** Add `.guardrails.yaml`
   and the workflow together, with `advisory: true` and `pr-comment: true`
   on the conductor step (the recipe under "Running the gates as an
   advisory check" below is the copy-paste job; add the gitleaks and
   osv-scanner install step when those gates are enabled), and leave the check
   out of branch protection for this one pull request. Into the default
   branch, this pull request is reported as a **proposal**: the base branch
   has no policy yet, so nothing can be enforced, and conductor runs the
   policy the pull request adds and says what it would do. The step exits 0,
   the verdict is `proposal (N)`, never `pass`, and the summary and the
   comment say that nothing was enforced and how many findings would block
   once the policy is merged. A green check on this one pull request means
   the gates the new policy enforces could all run, and nothing more. The
   step exits 2 when one of them could not run (a scanner that is not
   installed, say), which is the fault to fix before merging, and it exits 2
   when the pull request is not a first adoption; see "What the first pull
   request reports" below.

3. **Merge.** Every pull request after that is judged by the policy on the
   base branch, and a change to that policy shows up as a proposal line and
   takes effect after its own merge.

4. **Go required, in this order.** Once a few ordinary pull requests have
   shown the report reads the way you expect, first merge a pull request
   that removes `advisory: true` from the conductor step, and only then
   require the job's own check context in branch protection or a ruleset:
   `gates` in the recipes below, the job name, never the context the
   SARIF-upload step reports under. The order matters. An advisory run
   exits 0 on a blocking finding, so a `gates` check that is required while
   `advisory: true` is still set passes and enforces nothing. Keep the job
   named `gates` (a required check matches by job name) and give it no
   job-level `if:` that can skip it, such as a fork condition; see "A
   skipped job passes a required check" below. That is the whole of turning
   this from an advisory job into the one required check. The
   [adopter runbook](docs/adopter-runbook.md) is the same path on one page,
   with the checklist to go through first.

There is deliberately no mode in which the pull request's own policy file
decides a verdict. The proposal in step 2 is the one run that reads it, and
it takes three keys from it (`enabled`, `stage`, `enforce`), enforces
nothing, and is labelled a proposal on every surface; once the base branch
has a policy, every rule comes from the base.

## Adoption ramp

A repository with history will not start clean, and a gate that is red on its
first pull request gets switched off. The order that works:

1. **Advisory first.** The first pull request runs with `advisory: true` and
   `pr-comment: true`, as in "Adopting conductor: the careful path" above. Findings print and
   are commented, and none of them fails the run.

2. **Record what is already there, in each gate's own file.** conductor does
   not write these and does not read them for the gates; each tool does.
   - vault-guard keeps its own baseline of accepted findings. See the
     [vault-guard documentation](https://github.com/vaultcompasshq/vault-guard)
     for the file and how it is produced.
   - osv-scanner reads `osv-scanner.toml` for ignored advisories, each with a
     reason and an optional expiry. See the
     [osv-scanner configuration docs](https://google.github.io/osv-scanner/configuration/).
   - gitleaks reads `.gitleaks.toml` for rule tuning. Generic rules such as
     `generic-api-key` are the usual noise on test fixtures and doc
     placeholders; allowlist those paths there. See the
     [gitleaks documentation](https://github.com/gitleaks/gitleaks).

3. **Accept an old history finding.** A secret that is already in history and
   already rotated stays in every history scan. Put its fingerprint on its own
   line in a `.gitleaksignore` file at the repository root.
   `conductor run --gate secrets-history --verbose` prints it under each
   finding after the word `fingerprint`, in the form `commit:file:rule:line`,
   with the full commit id (gitleaks does not match a short one). For a
   finding "also in" one more commit, that is two lines:

   ```
   0a1b2c3d4e5f60718293a4b5c6d7e8f901234567:docs/example.md:generic-api-key:12
   89abcdef0123456789abcdef0123456789abcdef:docs/example.md:generic-api-key:12
   ```

   conductor reads `.gitleaksignore` from the base branch on a pull request,
   so adding the line takes effect after its own merge, like any other
   control change. A finding the report lists as "also in" other commits is
   one secret seen in several commits (a merge reports a pull request's change
   again), and each of those commits has its own fingerprint: put one line per
   commit the finding lists, its own and each "also in", or the copy comes
   back under another fingerprint. Two cautions. gitleaks drops an ignored
   finding without reporting it, so conductor does not count it: unlike an
   osv-scanner suppression, nothing in the report shows it. And one line
   silences every secret on that line in that commit that the same rule
   matches, not only the one you reviewed.

4. **Switch to enforce.** When a few ordinary pull requests report only what
   you expect, remove `advisory: true`, and set `enforce: true` on the gates
   you want to be able to refuse a merge. Merge that before you make the
   `gates` check required: a required check on an advisory run passes on a
   blocking finding. `conductor init` writes the intent
   gate with `enforce: false` and `require-frozen: false` until a contract is
   frozen, so a repository with no contract is not blocked by that gate.

## Why

Run all three family gates and you have three inits, three config files,
three output shapes, and three pre-commit hooks fighting over one file, and
a separate job for the two external scanners. That is the
friction this repository removes, and that is all it removes:

- **one policy file**, `.guardrails.yaml`, keyed by the role each gate
  fills rather than by the product filling it;
- **one init**, which writes that file, and with `--hook` a single
  pre-commit hook running every enabled gate whose stage is `commit`, which
  by default is every gate but the intent one;
- **one report**, as text for a terminal or as a single SARIF 2.1.0 log
  with one run per gate.

**A clean run prints one line.** Most runs are clean, and the design
constraint on all of this is that the gates must not slow development down,
with ceremony rather than runtime named as the cost. A screenful of per-gate
detail on a commit that found nothing is that cost, paid on every commit, and
it is what makes a team switch a hook off.

## What it deliberately is not

What each gate does not catch is on one page: [docs/limits.md](docs/limits.md).

It is not a sixth gate. It finds no bugs of its own and scans nothing.
Every finding about your code came from one of the five gates and is
labelled with which one. The only findings it adds are about the gates
themselves, and they are labelled `conductor`. Three can fail a run; the rest
are non-blocking notes. The main ones are named under "What is in and what
is out" below; all 30 `conductor/` ids, and the 8 `intent-guard/` ids the
umbrella writes about the intent gate, are listed with what each means,
when it is raised, whether it counts toward the exit code and what to do,
in [docs/rule-ids.md](docs/rule-ids.md).
The main ones are a gate that is switched on and could not run, and a gate
whose output it could not read.
Those exist
because a report that reads clean when nothing looked is the failure this
whole family exists to prevent.

It is not something you adopt before the gates are useful. Each gate keeps
its own config file, its own baseline, its own thresholds, and its own exit
codes. The umbrella never writes into any of them: it passes a policy to
each gate as command-line flags, which every one of them already treats as
higher precedence than its own config. Delete this tool and every
gate still runs, with exactly the configuration it had, because nothing
here ever touched it.

It does not overrule a gate. A gate that says a commit is blocked blocks
the commit. The umbrella can add to that decision and never subtracts from
it.

## Reference

- From advisory to required, one page to follow in order: see [docs/adopter-runbook.md](docs/adopter-runbook.md).
- The policy file: see [docs/policy-file.md](docs/policy-file.md).
- Commands, exit codes and the verdict token: see [docs/commands.md](docs/commands.md).
- Which versions of conductor and the three family gates are installed here, and whether each is behind what is published: `conductor doctor`, see [docs/commands.md](docs/commands.md#conductor-doctor). It is the only command in which conductor itself makes a network request; the gates a run starts make their own.
- Every rule id conductor writes, what it means and what to do: see [docs/rule-ids.md](docs/rule-ids.md).
- The pull-request trust boundary: see [docs/pull-request-trust-boundary.md](docs/pull-request-trust-boundary.md).
- Intent at a pull request: see [docs/intent-at-a-pull-request.md](docs/intent-at-a-pull-request.md).
- Upgrading and the defaults per action tag: see [docs/upgrading.md](docs/upgrading.md).
- What a version number promises: see [docs/release/stability-policy.md](docs/release/stability-policy.md).
- What each gate does not catch, and what failing closed costs: see [docs/limits.md](docs/limits.md).
- The Action recipes and inputs are the section [The Action](#the-action) below.

## The Action

`action.yml` at the root is a composite action that runs the gates at the
`ci` stage and writes one SARIF log for the caller to upload.

It **installs all four packages itself**, and outside the workspace. Until
0.4.0 it installed nothing and ran the `node_modules/.bin/conductor` your
repository already had, which put every program in the family inside the tree
under judgment: the install step runs the head's lockfile, so a pull request
could repoint any gate, or the umbrella itself, at a build it controls while
leaving the version number alone.

Now four inputs name exact versions, `conductor-version`,
`dep-guard-version`, `vault-guard-version` and `intent-guard-version`, each
defaulting to the version this release pins. A validate step refuses anything
that is not an exact version, a range and `latest` included: the version that
judges a pull request has to be a decision taken on the base branch rather
than one the registry takes on the morning of the run. An install step then
runs `npm install -g --ignore-scripts` under the runner temp, never into the
workspace, and prepends that bin directory to `PATH`, so the run step invokes
`conductor` off `PATH` and each gate resolves by name the same way. The install
is **unconditional**, on push and `pull_request` alike, so there is one code
path rather than one that matters and one that nobody exercises. On a push
run, though, a repository's own devDependency on a gate in
`node_modules/.bin` outranks that install and shadows the action's pin. Since
0.13.0, when a gate's version differs from the pin, wherever it was found
(`node_modules/.bin`, `PATH` or a policy `command:`), conductor does not run
it: the gate is could-not-run, reason `version-skew`, and the run exits 2,
whatever the policy's `enforce` and whatever `advisory` say. It is named in
the job log, as a `::error::` annotation, in the step summary and in the
reports. A gate whose version cannot be read under the Action is
could-not-run too, reason `version-unverified`. The fix is to bump the
devDependency to the pin or remove it. A plain `conductor run` outside the
Action sets no pin and is unchanged.

**On a pull request those four inputs may not pin backward.** The shape check
asks whether an input is an exact version; it says nothing about which one, and
on a `pull_request` event the workflow file comes from the head, so the pins are
written by the pull request being judged. Once a gate has two published versions
that is a bypass with an innocent shape: pin back to the release that predates
the rule which would have caught the change, and the change picks the rules it
is judged by. So where `GITHUB_BASE_REF` is set, the validate step refuses an
input naming a version below the one the action tag ships, naming both numbers,
and the fix is to **remove the input**: the default is that version. Pinning
**forward** is still accepted, on an assumption the rule does not enforce, that
a newer gate is at least as strict; nothing bounds how far forward you pin.

Three things follow from that, stated because the summary is wider than the rule.
It fires on fork pull requests too, where the base repository's workflow file is
the one that runs, so a deliberate backward pin you wrote yourself will refuse
every fork run until you remove it. Push runs are out of scope rather than safe:
a push to an unprotected branch runs that branch's own workflow file, written by
the same author. And `merge_group` runs are not covered at all: `GITHUB_BASE_REF`
is set on `pull_request` and `pull_request_target` only, so it is empty in a
merge queue even though the queue branch carries the pull request's commits and
its workflow file. If your only required check runs on `merge_group`, this rule
does nothing for you; keep the `pull_request` run required as well and the pin is
caught before the queue. Neither this nor anything else in `action.yml`
replaces branch protection with review required for `.github/workflows`, which
is still the only control over a pull request that edits the workflow.

**On every event, the four version inputs have a floor.** Since v1.5.0 the
validate step refuses a `conductor-version` below 1.5.0, a
`dep-guard-version` below 0.24.0, a `vault-guard-version` below 1.16.0 or an
`intent-guard-version` below 1.14.0 on push, schedule and merge-queue runs
as well as on pull requests, before anything is installed. Each gate floor
is the first release of its gate with the checks this tag relies on, and an
older gate chosen through an input would run without them; the umbrella has
a floor for the same reason, since an older umbrella chosen through the
input would run without them too. The message names the input and both
versions; the fix is to remove the input, or to raise it to the floor or
later. The floors are constants in `action.yml`, separate from the ones the
pull-request rule measures against. The floor is the Action's; a plain
`conductor run` is not affected and runs the gate it finds, and a workflow
that stays on an older action tag is not affected either.

`--ignore-scripts` is there because the step holds the job's token and the four
things it installs decide whether a pull request may merge; without it every
package in the resolved tree would run code on the runner. The step then runs
`npm audit signatures` over what it installed.

**What that verification proves, and what it does not.** It asks the registry
for each name and version in the tree, the four gates included, and checks the
signature served back, so an unpublished, replaced or unsigned package fails the
step. It does **not** read the installed files, so it will not detect a tampered
install; it does **not** defeat a compromised registry, which signs what it
serves; and a **missing** attestation is not a failure, so it does not require
provenance even though all four packages publish it.

> **This step needs a registry that serves `/-/npm/v1/keys`.** If your runner
> points npm at a mirror or proxy that does not (via `actions/setup-node`'s
> `registry-url:`, a corporate `~/.npmrc`, or `npm_config_registry`), the
> install succeeds and this step then fails with `EMISSINGSIGNATUREKEY`. A
> sigstore outage has the same effect. The audit is retried once after a short
> pause before the step fails, to absorb a one-off registry hiccup. It fails
> closed on purpose, so that is a red gate rather than a skipped check, and no
> input turns it off. The fix is on the runner: let npm reach a registry that
> serves `/-/npm/v1/keys` (npmjs does) for this job, or have the mirror proxy
> that path. Pinning the Action to a release before 0.4.1, which
> predates the audit, is not a workaround either: it removes the verification
> instead of satisfying it, and that release also predates every later audit
> fix.

The `working-directory` input (default `.`) is the repository root when the
checkout is not at the workspace root, for instance a `path:` given to
`actions/checkout`. The run and the pull request comment steps run there, and
the `output` path is relative to it; the `sarif` output reports the log's path
relative to the workspace, which is where your upload step runs.

`--base` is passed only when the `base-ref` input names one; left empty, the
umbrella reads `GITHUB_BASE_REF` itself and treats an empty value as "not a
pull request", which is what a push build wants.

On a `pull_request` event a dedicated step fetches the base branch into a
private ref and the action passes **`--trust-base <the fetched commit id>`**
of its own accord (the job needs `contents: read`; a failed fetch fails the job
rather than running without a trust base; the token exists only in that fetch
step and never in the gates), so the run takes
its configuration from the base branch and the pull request cannot change the
rules it is judged by; a change to the rules shows as a proposal line and
takes effect after merge. See
[The pull-request trust boundary](docs/pull-request-trust-boundary.md). On any
other event it passes nothing and behaviour is unchanged. One shape passes a
different commit: when the base branch has moved to a commit with the exact
tree of the run's merge ref, as when a pull request lands while its job is
queued, that commit cannot judge the run, so the step moves the private ref to
the commit the merge ref was built from and prints a notice naming both. That
needs a full clone (`fetch-depth: 0`) and every control file listed in
[The pull-request trust boundary](docs/pull-request-trust-boundary.md) the same
at both commits; otherwise the run stays could-not-run, exit 2. The `trust-base`
input names the ref explicitly, for a platform where `GITHUB_BASE_REF` is not
set. **On a `pull_request` or `pull_request_target` event this input is
refused outright, in the validate step** (issue #58). On `pull_request` the
workflow file is the pull request's own, so a value here that redirects the
trust base is settable by the thing it judges; on `pull_request_target` the
workflow file is the *base* branch's own instead, but the input is refused
there too, because pull-request mode already derives the trust base on both
events and an explicit redirect has no legitimate use on either. The refusal
names the value that was given and the fix, which is to remove the input: the
action already derives the private `refs/conductor/trust-base` itself on that
event.

**The pull request has to be what is checked out.** The fetch step fails, before
any gate runs, when the checked-out commit does not contain the pull request's
head commit. The default checkout on `pull_request_target` is the base branch,
and a run over that says nothing about the change. On `pull_request` the default
checkout is the right one.

**Retargeting a pull request does not run the check again.** GitHub starts a
`pull_request` workflow on a change of base branch only when its `types` list
`edited`. Add it if your branches have different rules:
`types: [opened, synchronize, reopened, edited]`.

There is deliberately **no input that turns pull-request mode off**.
Base-ref judging is the floor rather than a knob, and on a `pull_request`
event the workflow file itself runs from the pull request's own ref, so an
opt-out here would be settable by the very pull request the mode exists to
judge: the knob and the thing it protects against would be the same file.

**Pin the action by full commit SHA, with the version in a trailing comment, not by tag and not by path.** `uses: ./` reads
`action.yml` out of whichever tree the workflow runs against, which is
correct only for this repository's own workflows testing themselves; on a
pull request from anywhere else it would read `action.yml` out of the pull
request being judged, and the version-pin protection described above
"protects nothing" against a tree that controls its own judge (the
validate step's own comment in `action.yml` says so in those words). A tag
moves when someone pushes it. Name this action by owner and the full commit
SHA instead. The recipes in this README name v1.6.0 that way, as
`vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0`.

```yaml
name: guardrails
on: pull_request

jobs:
  gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          # From 0.8.0 a shallow checkout on a pull-request run is
          # could-not-run for the history gate.
          fetch-depth: 0
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22.23.4'
          package-manager-cache: false
      - id: conductor
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          output: conductor.sarif
      - uses: github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370 # v4.39.1
        if: always()
        continue-on-error: true
        with:
          sarif_file: ${{ steps.conductor.outputs.sarif }}
```

The job has `permissions: contents: read`. Add `pull-requests: write` only
where the recipe posts a comment. `security-events: write` is there because
the upload step publishes the SARIF log. The Action itself never uploads it:
whenever it writes the log, the job's step summary and log say "SARIF
written to `<path>`, not uploaded by this action", so on a repository with
no upload step, or with code scanning off, nobody assumes it was read.

In that log every gate's run carries `invocations[0].executionSuccessful`. A
gate that ran and did not complete (it crashed, timed out mid-scan, or printed
output that could not be read) has its own run with `executionSuccessful:
false` and the reason as a tool execution notification; a gate that never
ran (not installed, refused, the wrong version) has no run, and the
`conductor` run's `conductor/gate-missing` or `conductor/gate-failed` result
is the alert for both. When dep-guard exits 2 and has still printed findings,
they are not in the log, since an incomplete list can be read as alerts that
were fixed: they are in the text report and the pull request comment, marked
as partial results. That is for dep-guard and exit 2 only: what any other
gate printed before it stopped, or dep-guard on any other could-not-run exit,
is not shown as findings. vault-guard may be added once there is a report
captured from its real CLI on exit 2. Every id the log can carry from
conductor is in [docs/rule-ids.md](docs/rule-ids.md).

The examples leave the trigger unnarrowed on purpose, so the job runs for a
pull request into any branch. If you narrow it with a `branches:` filter,
include every branch whose merges reach users, release branches and the
production branch included, for instance `branches: [main, 'release/**',
production]`. The pull request that promotes a release is where a bad
dependency or a leaked secret actually ships, and a job that is not triggered
leaves no red check and no report to notice.

A job marked `continue-on-error` always concludes green, so a crash of the
action is invisible unless someone opens the log. A workflow triggered only
on pull requests to main never runs on a stacked pull request whose base is
another branch, and no comment on such a pull request does not mean clean.

Omit `conductor-version`. Left unset, the action installs the default in the
pinned `action.yml`, which is the version that commit ships, so the installed
umbrella follows the pin and a Dependabot bump is the one `uses` line. If the
input is set and is older than the constants in that pinned action.yml, a
pull request run is refused and the validate step says to remove the input.
Since v1.5.0 a value below 1.5.0 is refused on every event, with the same
remedy. A newer value is accepted and is what gets installed.

**Omit the three gate version inputs too, unless you need to pin a gate
forward** (issue 145). Each one then takes the default in the pinned
action.yml, so the defaults travel with the tag and a Dependabot or Renovate
bump of the `uses:` line moves the gates with it. Pinned by hand, they do
not move: after the bump `dep-guard-version`, `vault-guard-version` or
`intent-guard-version` sits below the new tag's defaults, a pull request
refuses a pin below them, and that bump's own pull request goes red with
nothing wrong in it. The fix is in the same pull request: raise each pinned
line to the new tag's default (the CHANGELOG entry for the tag lists them,
and so does the table in [Upgrading](docs/upgrading.md)), or delete it. The
example below leaves them out for that reason; add an exact forward pin when
a workflow needs one, and accept that it then has to be raised by hand.

**The gates the Action installs are as new as the tag** (issue 146). A
tag's defaults can reach npm the same day the tag does, so they can be
younger than the minimum release age dep-guard holds your own dependencies
to (7 days by default, a check that runs when dep-guard runs with
`--online`). The Action installs them itself, outside your
lockfile, so dep-guard does not see them. To run older gates, pin the action
ref to an older tag, whose defaults are older; pinning the version inputs
below the tag's own defaults is refused on a pull request, because a pull
request must not choose an older, weaker judge, and since v1.5.0 a version
input below the tag's floor is refused on every event. A Dependabot `cooldown`
setting on the `github-actions` ecosystem delays the bump itself by the
same number of days.

```yaml
name: guardrails
on: pull_request

jobs:
  gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          # Required. From 0.8.0 a shallow checkout on a pull-request run is
          # could-not-run for the history gate. Without a full history there
          # is no merge base to diff against, and the intent gate fails closed
          # rather than checking an empty set. And the base ref itself has to
          # be in the clone, because on a pull request the rules are read from
          # it: a base ref that will not resolve is exit 2 for every enabled
          # gate.
          fetch-depth: 0
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          # Not a bare major: Node 22.0.0 ships npm 10.5.1, which the action
          # refuses because that client reports a clean install as tampered
          # with. 22.1.0 or later carries an npm that can verify and meets
          # conductor's engines field (>=22). 22.23.4 is the patched release
          # this repository's own release job pins after the 2026-10-21 Node
          # security release; the gates run over pull-request content under
          # whatever Node you pick.
          node-version: '22.23.4'
          package-manager-cache: false
      # NOTHING FROM THE PULL REQUEST RUNS BEFORE THE ACTION IN THIS JOB.
      # No `pnpm install`, `npm ci`, build or test step: an install runs the
      # repository's own lifecycle scripts (a root postinstall), and that code
      # could write the PATH the gates are resolved from, or the refs the
      # policy is read from, before the gates ever start. Your own
      # dependencies, build and tests belong in a separate job (see below).
      # The gates are not among the things that job has to install: the action
      # installs those itself, globally. Leave conductor-version unset so the
      # umbrella is the default in the pinned action.yml.
      - id: conductor
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          output: conductor.sarif
          # The gate versions are left out on purpose: the defaults travel
          # with the tag above, so a bump of that line moves the gates with it.
          # To pin a gate forward, add an exact version such as
          # `dep-guard-version: x.y.z`, never a range and never "latest". A
          # pin decides which gate program judges a pull request, so it is
          # only as protected as this file is: require review on
          # .github/workflows in your branch protection. On a pull request the
          # action refuses a pin below what the pinned action.yml ships.
      - uses: github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370 # v4.39.1
        # Always: the log is most worth having on the run that failed.
        if: always()
        # The sarif path is published BEFORE the gates run, so on the exit 2
        # cases that fail before anything is written (a policy error, an
        # unknown stage, an unwritable output path) it names a file that was
        # never created. Publishing early is the right trade for the common
        # case, which is exit 1 with a real log; this step just has to
        # tolerate the file being missing rather than failing the job a second
        # time over it.
        continue-on-error: true
        with:
          sarif_file: ${{ steps.conductor.outputs.sarif }}

  # Your own dependencies, build and tests: a different job, so the code they
  # run shares no runner, PATH or workspace with the gates.
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22.23.4'
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm test
```

**Run the gates in a job that runs no code from the pull request.** Do not
run `pnpm install`, `npm ci`, a build or a test step before the conductor
action in the same job, and do not put the action in a job whose earlier steps
run the repository's own scripts. Anything that runs first shares the runner
with the gates: it can write to `GITHUB_PATH`, to the runner's temp directory
where the action installs the gates, or to the git refs the base policy is
read from, and then it is the pull request choosing the program that judges
it. The action fetches the base branch into its own private ref and judges by
that, which closes a moved or tag-shadowed base ref and nothing else. Only
keeping pull-request code out of the job covers the rest: `GITHUB_ENV`
(`NODE_OPTIONS=--require`, `GIT_CONFIG_*`, `GIT_DIR`), `GITHUB_PATH`,
`.git/config` changes (a remote URL, `url.insteadOf`, `core.fsmonitor`,
credential helpers, `core.sshCommand`), git hooks such as
`reference-transaction`, and replace refs or grafts. (The action's fetch, gates
and fallback render steps set `GIT_NO_REPLACE_OBJECTS=1` for themselves and
for the gates they run, which narrows replace refs. The fetch step alone also
reads through a graft file, for its decision to move the trust base, and
since issue 101 so does every git call the CLI makes itself; a gate's own
git calls still read one.)
Say it plainly: package.json lifecycle scripts (`preinstall`, `install`, `postinstall`,
`prepare`) run by an install bypass "require review on `.github/workflows`",
because the pull request supplies them, not the workflow file. Branch
protection on the workflow directory does not stop them, so the gates must
not share a job with head code that runs first.

**With gitleaks enabled the checkout must be `fetch-depth: 0`.** From 0.8.0 a
shallow checkout on a pull-request run is could-not-run for the history gate,
naming `fetch-depth: 0` (exit 2, whatever `enforce` says). At the default
depth of 1 the checkout is shallow, the range from the base to HEAD holds one
grafted commit, and a secret added and then removed inside the pull request
would never be seen. conductor does not deepen the checkout for you. A run
with no base (a push, a scheduled run, a local run) has the same need: a
shallow checkout cuts the whole history it reads off at the graft, and the
history gate is could-not-run there too.

**The two external gates are installed by your workflow, not by the
Action.** The Action still installs exactly its four npm packages and has no
input for gitleaks or osv-scanner; conductor downloads, pins and checksums
no third-party binary. If the policy enables `secrets-history` or
`vulnerabilities`, add a step before the conductor step that puts both tools
on `PATH`, pinned by version and checked against the release's own
checksum, the same way you would for a standalone security job:

```yaml
      - name: Install gitleaks and osv-scanner
        run: |
          set -euo pipefail
          bin="$RUNNER_TEMP/external-gates"
          mkdir -p "$bin"
          cd "$RUNNER_TEMP"
          curl -sSLO --retry 3 https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
          echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  gitleaks_8.30.1_linux_x64.tar.gz" | sha256sum -c -
          tar -xzf gitleaks_8.30.1_linux_x64.tar.gz -C "$bin" gitleaks
          curl -sSL --retry 3 -o "$bin/osv-scanner" https://github.com/google/osv-scanner/releases/download/v2.6.0/osv-scanner_linux_amd64
          echo "ca69b3d3cd08f889a49dc0a383122f71cc528b83803671df5fd874d97485b108  $bin/osv-scanner" | sha256sum -c -
          chmod +x "$bin/osv-scanner"
          echo "$bin" >> "$GITHUB_PATH"
```

`fetch-depth: 0` on the checkout is required with gitleaks enabled: on a
pull request conductor scans `<base>..HEAD`. At depth 1 the checkout is
shallow and that range holds a single commit, so a secret added and removed
inside the pull request would go unseen; conductor detects the shallow
checkout and reports the gate as could-not-run instead of scanning it. (A
base that was never fetched at all is a git error gitleaks itself would
report as a clean scan of nothing; conductor reads that error off gitleaks'
log and reports the gate as could-not-run too.) A missing tool is
could-not-run as well, with the install step named in the report.

The `@v4` pins there are readable, not safe: a tag moves, so pinning by one
runs whatever its author pushes to it next. Pin every third-party action by
commit digest in a workflow you actually run, the way this repository's own
workflows do.

### Inputs and outputs at a glance

Every input `action.yml` declares, with its default there. The sections
above and below say more about each.

| Input | Default | What it does |
| --- | --- | --- |
| `stage` | `ci` | Which stopping point this job is. Stages are cumulative, so `ci` runs everything enabled. |
| `base-ref` | empty | The ref the intent gate measures the branch against. Empty on a pull request means the base branch itself. |
| `trust-base` | empty | The ref every rule is read from, for a platform where `GITHUB_BASE_REF` is not set. Refused on a `pull_request` or `pull_request_target` event, where the Action derives it itself. |
| `spec` | empty | An explicit spec for the intent gate, outranking a `Spec:` line and the branch-name convention. |
| `output` | `conductor.sarif` | Where to write the SARIF log, relative to `working-directory`. |
| `working-directory` | `.` | The repository root, when the checkout is not at the workspace root. |
| `conductor-version` | `1.6.0` | The exact umbrella version to install. Leave it unset. Below `1.5.0` is refused on every event. |
| `dep-guard-version` | `0.24.0` | The exact dep-guard version to install. Leave it unset unless pinning forward. Below `0.24.0` is refused on every event. |
| `vault-guard-version` | `1.17.0` | The exact vault-guard version to install. Same rule; below `1.16.0` is refused on every event. |
| `intent-guard-version` | `1.15.0` | The exact intent-guard version to install. Same rule; below `1.14.0` is refused on every event. |
| `pr-comment` | `false` | Exactly `true` posts the text report as a sticky pull request comment. Needs `pull-requests: write`. |
| `pr-comment-marker` | empty | A distinct marker per invocation when the Action runs more than once on one pull request. |
| `advisory` | `false` | Exactly `true` makes a blocking finding exit 0; a gate that could not run still exits 2. |
| `preview` | `true` | Exactly `true` adds a preview under the proposed rules on a pull request that changes a gate's `enabled` or `stage`. Decides nothing. See below. |

Outputs: `sarif`, the SARIF log's path relative to the workspace, and
`verdict`, the verdict token of the run that decided the job's exit code
(see "The verdict, whether or not the comment is on" below).

**The `preview` input.** On a pull request whose policy file switches a
gate on or off or moves its `stage`, the run would otherwise say only that
the change is proposed and takes effect after merge. With `preview: true`,
the default, the gates step passes `conductor run --preview`, and conductor
runs each such gate once more under the proposed `enabled` and `stage`
values and prints what it would have said, after the verdict line, in its
own block headed `Preview under the proposed rules (does not affect the
verdict)`, with one `conductor/preview-under-proposed-rules` notification
per previewed gate in the SARIF log. The preview never changes the exit
code, the verdict, the SARIF results or the verdict token. Every other
policy key still comes from the base ref, and so do the gitleaks and
osv-scanner configs; dep-guard and vault-guard read their own config files
from the head for the preview (the CLI's own `--preview` help says so). It
is pull-request mode only, and not on a `--staged` run. Any value other
than exactly `true` leaves it off, and the Action passes the flag only when
the installed conductor lists `--preview` in its help, since an older one
would exit 2 on an unknown option. The preview can add up to 300 seconds
to a pull request that changes a gate's `enabled` or `stage`; see the step
timeout under "Running the gates as an advisory check".

### What a history scan costs

What the history gate reads depends on the event. On a pull request it is
`<base>..HEAD`, with first-parent diffs for merge commits; on a push, a
schedule or a local run it is every commit reachable from HEAD. So a pull
request's cost follows its own range, and a full run's cost follows the
whole history and the size of every blob ever committed. Separately,
`fetch-depth: 0` means the checkout fetches the whole history on every run,
whatever the scan range.

The time limit is per gate. The defaults are 120 seconds for the three
family gates, 600 for gitleaks and 300 for osv-scanner, and you change one
with `timeout-seconds` beside `enforce`; on a pull request it comes from the
base branch. Every spawn of a gate gets the full limit (the version probe,
the scan, the intent gate's preparation steps, osv-scanner's base run), so
a gate's wall time can be a multiple of it. A gate stopped at its limit is
could-not-run (`timed-out`), never a pass.

- The limit is a SIGTERM deadline. A gate that ignores SIGTERM keeps the run
  waiting until it exits on its own; conductor does not escalate to SIGKILL.
- A gate's own child processes are not stopped with it. A gate behind a
  shell-wrapper `command` can keep running after the report says
  `timed-out`.
- On a hosted runner the six-hour job limit includes checkout, setup and
  every other gate, so a limit near the 21600 ceiling is cancelled with the
  job before it can fire. Keep it well under.

Measure your own full scan once, on the runner it will run on, and set the
limit with headroom. The recommended split, and the one the quick start
above uses: every pull request scans its own range, pushes to main run at
stage `push`, and the full history is scanned on a daily schedule with a limit
sized for it. Two existing ways to make it: by stage, since `secrets-history` defaults
to stage `ci` and a push workflow run with the Action's `stage: push` input
(or `conductor run --stage push`) leaves ci-stage gates out; or by trigger,
running the workflow on pull requests and a schedule and not on push. With
the CLI, `--gate secrets-history` on the scheduled job also works.

`max-target-megabytes`, passed under `options`, skips every file larger
than the cap. Measured with gitleaks 8.30.1 in the mode conductor runs, at
the log level conductor runs it at: a secret inside a file over the cap was
not reported, no line in gitleaks' log named the skipped file, and the scan
summary still reported the full byte count. It is a coverage decision, made
in the policy file where a reviewer can see it, and conductor never applies
it by default.

`options.timeout` on the secrets-history gate is gitleaks' own deadline,
not conductor's. A `conductor/option-is-gate-own` note says so: always in
the SARIF log, and in the text report under the gate header whenever the
full report is printed (with `--verbose`, or on any run that is not fully
clean; a clean run without `--verbose` prints only its one-line summary).
When it fires
gitleaks exits 1, whether or not it had found a leak, and the gate is
could-not-run. Leaks it found before the deadline are not listed as
findings; the echoed gitleaks log line ("N leaks found in partial scan") is
the only mention of them.

### Running the gates as an advisory check

To run the gates without blocking a merge, set `advisory: true` on the
`conductor` step and leave the check not required in branch protection.
`advisory: true` maps a blocking finding to exit 0, so it never fails this
run; a gate that **could not run** is unaffected and still exits 2, so a
crashed install or a missing policy on the base ref still shows red rather
than a silent green. That distinction is why the recipe below carries no
`continue-on-error` anywhere: an earlier version of this recipe put
`continue-on-error: true` on every step, including the umbrella's own, and a
transient `npm audit signatures` failure then read as nothing wrong for two
days (issue #36) because the step's exit code was swallowed regardless of
which of the two reasons produced it. `advisory` fixes the failure that
caused that; `continue-on-error` is the thing that let it happen, so the two
do not belong in the same recipe. Set a step `timeout-minutes` as well: the
Action already caps each gate's own subprocess (by default 120 seconds for
the three family gates, 600 for gitleaks and 300 for osv-scanner, see the
time limits above) and reports one that exceeds it as could-not-run, so the
timeout is a backstop for a hung job rather than the primary control. It
must not undercut those limits, because a step killed by its own timeout
has no verdict at all, where a gate stopped at its limit is reported. Make
it at least the sum of the enabled gates' limits plus 300 seconds for the
preview under the proposed rules, which can use up to that much on a pull
request that changes a gate's `enabled` or `stage`, plus the time the step
spends installing the gates before any of them runs. With all five gates at
their defaults that is 1260 plus 300 seconds, 26 minutes, before the
install, so the recipe below says 30; raise it with any `timeout-seconds`
you raise. That sum is one limit per gate, not the longest a run can take:
each spawn of a gate has the gate's whole limit to itself (the version
probe, and for the intent gate its import, freeze and check steps), so a
run in which several of them stall can pass 30 minutes. GitHub then kills
the step: the check is red, with no report and no verdict. Check
out with `persist-credentials: false` so the gates never run with a token
left in the checkout's git config.

A complete copy-paste job, rather than the one step above in isolation.
The job below does not install gitleaks or osv-scanner. If the policy
enables `secrets-history` or `vulnerabilities`, add the install step from
Quick start before the conductor step: with either gate enabled and the
program missing, the run exits 2, including under `advisory: true` and
under `--advisory`.

```yaml
name: guardrails-advisory
on: pull_request

jobs:
  gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          # From 0.8.0 a shallow checkout on a pull-request run is
          # could-not-run for the history gate.
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22.23.4'
          package-manager-cache: false
      - id: conductor
        # The enabled gates' own limits (all five at their defaults: 1260
        # seconds) plus 300 seconds for the preview, rounded up. A step
        # timeout below that can kill a full gitleaks scan and leave no verdict.
        timeout-minutes: 30
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          pr-comment: true
          advisory: true
```

`action.yml` fetches the trust base itself on every pull-request run, into its
own private ref (depth 1 only when the checkout is already shallow, and always,
whether or not the checkout carries the base), so this recipe needs no separate
"fetch the base ref" step. None of
the three steps above swallows its own exit code: a checkout or setup-node
failure is an infrastructure problem this recipe should still surface, and
the `conductor` step's own advisory behaviour comes from `advisory: true`
rather than from hiding a failing step, for the reason above. `pr-comment:
true` is what makes the advisory finding visible at all: a `pull_request`
check that is not required posts nothing anywhere else a developer would
look, so without it the run's only trace is a step that exited 0 and nobody
opens. See "The report as a pull request comment" below for what that input
needs and what it does on a fork.

`advisory` changes the umbrella's own process exit code only: it does not
reach the SARIF log, so a GitHub Code Scanning tab shows the same results and
the same alerts either way, and Code Scanning's own merge protection can
still block on them regardless of what this step's exit code says. `advisory`
is also an input on the `conductor` step, which means it is read from the
pull request's own workflow file on a same-repo `pull_request` event, the
same as every other input this Action takes; that gives a pull request
author nothing they could not already do by editing the workflow to add
`continue-on-error` themselves, and the control for that, as for any workflow
edit, is branch protection requiring review on `.github/workflows`, not
anything in `action.yml`.

**A `paths:` filter on this job is a real trade, not a free speedup, and the
honest default is to skip it.** The biggest reason is not about coverage, it
is about merging at all: `paths:` applies to the workflow's own trigger, and
a required check whose workflow a `paths:` filter kept from running is
reported as never having run at all, not as passed. That check then sits
**pending**, and a pull request cannot merge while a required check is
pending, regardless of how trivial the change is. GitHub's own documentation
describes exactly this failure mode for a required, `paths:`-filtered
workflow, and its usual workaround: a job that always runs, regardless of
what changed, and reports success or failure on its own rather than relying
on the whole workflow being skipped or not.

The coverage cost is real too, separately from the merge-blocking one. The
gates do not share one set of paths a filter could name: gitleaks scans the
pull request's commits, and a secret can land in any file; vault-guard scans
the whole tree, changed or not; intent-guard's drift and budget checks are
evaluated against every changed path, not only source; only dep-guard and
osv-scanner are limited to manifests and lockfiles. A `paths:` filter keyed on
`package.json`, the lockfile, and your source globs is exactly right for
dep-guard and osv-scanner and exactly wrong for the two secrets gates: it
makes a docs-only pull request skip the whole job, gitleaks and vault-guard
included, which means a secret pasted into a docs-only change, a comment, or
a config file the filter did not list is not scanned on that pull request. That is the
cost, plainly: fewer runs bought by turning off secrets scanning on the pull
requests the filter excludes.

If your workflow already has its own required security job and you only
want this one to skip clean docs-only changes, add GitHub's own `paths:`
(or `paths-ignore:`) to the `on: pull_request` block, the same syntax GitHub
documents for any workflow trigger, and account for both traps above before
you make the job required: the pull requests it would leave permanently
pending, and the coverage this recipe would then lose on exactly the pull
requests it skips. The alternative this README recommends is to leave
the job triggering on every pull request: a run with nothing to report is
not a run worth avoiding, and this recipe has no documented time budget to
promise you here, because that number depends on your repository's size and
the gates you enable, not on anything conductor fixes. Measure it once on
your own repository if you need a number to plan around.

**Renaming the job changes what branch protection is watching for.** GitHub
matches a required check by its context, which is the JOB's name (`gates`
here), never the workflow's name (`guardrails-advisory`). If you split this
into a paths-filtered job with a different name, or rename the job for any
other reason, a pull request that no longer produces the old context name
will sit waiting on a check that will never report, until you also update
the required-checks list in
the branch protection ruleset to match. That edit lives on the repository's
settings, not in the workflow file, so it is easy to make the workflow
change and forget the other half.

**A skipped job passes a required check.** GitHub's
[Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)
page, under "Handling skipped but required checks", says a job skipped by
a conditional reports Success and does not block merging, and lists
`success`, `skipped` and `neutral` as the successful check statuses. (A
whole workflow skipped by a `paths:` or branch filter is different: it
reports nothing and stays pending, as above.) So a job-level condition
such as

```yaml
jobs:
  gates:
    if: github.event.pull_request.head.repo.full_name == github.repository
```

turns every pull request from a fork into a green `gates` check with no
gate run, and that pull request can merge. The same holds for a `needs:` on
the `gates` job: when the job it needs fails, `gates` is skipped, and
skipped passes.

The recipes in this README carry no job-level `if:` and no `needs:`, and
they run on a fork's pull request as written: the `pull_request` event
gives a fork a read-only token and no secrets, the action reads the base
branch with that token's `contents: read` and needs no secret, and
`pr-comment` warns and continues (see "The report as a pull request
comment"). Keep it that way. If one step must not run for a fork, put the
`if:` on that step, never on the job. If you will not run the gates on a
fork's pull request at all, make the `gates` job fail for one rather than
skip, so the check is red and the pull request cannot merge until a
maintainer brings the change into a branch of the repository itself:

```yaml
jobs:
  gates:
    runs-on: ubuntu-latest
    steps:
      - name: Refuse a fork pull request
        if: github.event.pull_request.head.repo.full_name != github.repository
        run: |
          echo "::error::The gates do not run on a pull request from a fork here."
          exit 1
      # The checkout, setup-node and conductor steps follow unchanged.
      # After the failed step they do not run, and the job stays red.
```

### The advisory job as a reusable workflow

The job above is the same in every repository that adopts conductor, and a
fix to it has to be made in each copy. This repository ships that job as a
reusable workflow, `.github/workflows/gates.yml`, so a repository can call
it instead of carrying it. It is not a package and not a second way to run
the gates: its one job is the three steps of the recipe above (the same
checkout, the same setup-node, the same Action at the same commit id), with
the [adopter runbook](docs/adopter-runbook.md)'s install of gitleaks and
osv-scanner before the Action, and what `conductor run` reports and exits
with is unchanged.

The caller's whole workflow:

```yaml
name: guardrails
on: pull_request

permissions: {}

jobs:
  gates:
    permissions:
      contents: read
      pull-requests: write
    uses: vaultcompasshq/conductor/.github/workflows/gates.yml@ac2da86b850d03ea8def165434009ee71f3f16e9 # v1.6.0
    with:
      advisory: true
```

**The commit id above is not the v1.6.0 tag.** It is the commit on this
repository's `main` branch where the workflow first names the Action of
v1.6.0. The workflow names the
Action by the commit id of the last released tag, with the version in a
comment, so the workflow at a release's own tag commit still runs the
Action of the release before it. The commit to call is one where that line
already names the release you want, and the trailing comment says which
release that is. A commit id that does not contain the workflow file, such
as the tag of a release before v1.6.0, fails to resolve. Moving to a newer conductor is then one
line, the id after the `@`. The workflow has no `conductor-version`,
`dep-guard-version`, `vault-guard-version` or `intent-guard-version` input,
on purpose: the workflow ref is the single pin, and the four programs
follow the Action it names (see [Upgrading](docs/upgrading.md)).

This workflow has been run on a GitHub-hosted runner from a calling
repository, on a pull request from a branch of that repository, at the
commit named above: once with no findings (verdict `pass`) and once with
four blocking findings (verdict `advisory-blocked (4)`, the job green, the
same comment updated in place, and a later job of the caller reading the
`verdict` output). It has not been run on a pull request from a fork, with
a gate that could not run, on a runner other than Linux X64, or with
`install-external-gates: false`. Check your first run against what the
recipe above does before you rely on it.

**The permissions are the caller's to grant.** A called workflow cannot be
granted more than its caller grants. The job in the workflow asks for
`contents: read` and `pull-requests: write`, so the calling job (or the
calling workflow) must grant both, as above, also when `pr-comment` is
`false`; where the caller grants less, GitHub refuses to start the run
rather than running with less. A pull request from a fork has a read-only
token whatever the caller grants, and whether this job then starts at all
has not been tested yet: a public repository that takes pull requests from
forks should keep the plain Action until it has. The workflow takes no
secret. Do not pass `secrets: inherit`.

Inputs, all optional:

| Input | Type | Default | What it does |
| --- | --- | --- | --- |
| `advisory` | boolean | `false` | The Action's `advisory` input. Off by default, as in the Action, so a caller that leaves it out gets a check that can block; advisory is chosen by writing it down. |
| `pr-comment` | boolean | `true` | The Action's `pr-comment` input. On by default here, unlike the Action: the job already holds `pull-requests: write`, and an advisory run stays green, so the comment shows a finding on the pull request itself. The job log lists the blocking ones too, the first ten by name. |
| `pr-comment-marker` | string | empty | The Action's `pr-comment-marker` input, for a caller that calls the workflow more than once on one pull request. |
| `stage` | string | `ci` | The Action's `stage` input. |
| `preview` | boolean | `true` | The Action's `preview` input. |
| `working-directory` | string | `.` | The Action's `working-directory` input. The checkout in this job is always at the workspace root. |
| `install-external-gates` | boolean | `true` | Installs gitleaks and osv-scanner before the Action, at the versions and sha256 checks the adopter runbook pins. Only on a Linux X64 runner; see below. |
| `runs-on` | string | `ubuntu-latest` | The runner label of the job: a GitHub-hosted label, or the one label of a self-hosted runner. One label only; a list of labels is not supported. |
| `node-version` | string | `22.23.4` | The Node.js version `actions/setup-node` installs. |
| `timeout-minutes` | number | `30` | The time limit of the Action step. The reasoning for 30 is above; do not lower it below the sum of your gates' limits. |

The Action's `base-ref`, `trust-base`, `spec` and `output` inputs are not
offered. A repository that sets one of them calls the Action itself.

**The two external gates.** With `install-external-gates` left at `true`,
the job downloads gitleaks and osv-scanner before the Action, checks each
against a pinned sha256 and puts them on PATH. It is the install step of the
[adopter runbook](docs/adopter-runbook.md), copied, and a test holds the two
scripts equal. A failed download or checksum fails the job: the gates did
not run, and the check is red. The binaries it pins are for Linux on X64
only, so the step runs only on such a runner (`ubuntu-latest` is one). On
any other runner, an ARM or macOS one for example, the step is skipped
whatever the input says, and the runner must bring gitleaks and osv-scanner
on PATH itself; without them an enabled external gate is could-not-run. Set
the input to `false` when the policy enables neither gate, or when the
runner already has the versions you want.

One output, `verdict`: the Action's own `verdict` output, the verdict token
of the run that decided the job's result (`pass`, `advisory-blocked (2)`,
`blocked (2)`, `could-not-run` and the rest; see "The verdict, whether or
not the comment is on" below). It is what tells a finding apart from a run
that could not run, so a later job of the caller can branch on it:

```yaml
  after:
    needs: gates
    if: always()
    runs-on: ubuntu-latest
    steps:
      - env:
          VERDICT: ${{ needs.gates.outputs.verdict }}
        run: echo "conductor said: $VERDICT"
```

The Action's `sarif` output is not passed back: it is a path on the runner
of the called job, which a later job cannot read.

**The check is named `gates / conductor`.** A called job's check is the
calling job's name (or its id, `gates` above, when it has no name), a
slash, and the id of the job inside the workflow, which is `conductor`. A
required check in branch protection must name that whole string, not
`gates` alone. Rename the calling job and the name changes with it, the
same trap as "Renaming the job" above.

**What this does and does not change about trust.** Nothing about the
[pull-request trust boundary](docs/pull-request-trust-boundary.md) moves.
On a same-repository `pull_request` event the calling workflow file is the
pull request's own, so the pull request controls the `uses:` line, the ref
after the `@` and every `with:` value, exactly as it controls the Action
pin and its inputs in the job above. A pull request can point the call at
another commit, another workflow or none. The reusable workflow adds no
protection against that and no new way to do it, and the control is the
same one: branch protection on the base branch, with review required for
`.github/workflows`. What the reusable workflow does fix in place is the
part a caller no longer writes: the checkout settings, the absence of any
step before the Action, and the Action's commit id are read from the commit
the caller named, not from the caller's repository. **Pin the workflow by
full commit id**, as you would the Action. A branch or a tag after the `@`
moves when someone pushes it, and then the job that judges your pull
requests changes with no change in your repository. An update bot such as
Dependabot reads the trailing version comment and will move the ref to the
commit of a release tag, and the workflow at a tag's commit runs the Action
of the release before it. To see which Action a given commit runs, read the
`uses:` line of `.github/workflows/gates.yml` at that commit.

**It runs in your repository, on your runner and your minutes.** A called
workflow's job is billed and queued like any other job of the caller.
Calling it costs what the job above costs.

**When not to use it.** Keep the plain Action, in a job of your own, when:

- the job needs a step of your own before the gates. The workflow runs
  nothing of the caller's;
- the policy enables gitleaks or osv-scanner and the runner is not Linux on
  X64 and does not already have them on PATH: the workflow installs them
  only there;
- you want code scanning alerts. Uploading the SARIF log needs a step after
  the Action in the same job and `security-events: write`, and the workflow
  has neither;
- the runner needs setup of its own, or more than one label;
- you pin a gate forward with one of the four version inputs, or set
  `base-ref`, `trust-base`, `spec` or `output`;
- the job needs a container, services or a deployment environment.

A calling job may carry its own `if:`, `strategy:`, `needs:`,
`concurrency:` and `permissions:`; the workflow sets no concurrency group
of its own. Two of those change the check a branch protection rule waits
for:

- **A matrix on the calling job changes the check name.** Each leg reports
  as `gates (x) / conductor`, with the matrix value in the brackets, so a
  required check named `gates / conductor` never reports.
- **A calling job skipped by its `if:` is reported to post under the
  calling job's name alone**, `gates`, with no `/ conductor`, so a required
  check named `gates / conductor` would stay pending. This is reported
  behaviour, not yet tested here. It is also the "skipped job" trap above
  from the other side: do not put a condition on the calling job.

### Adopting conductor

See "Adopting conductor: the careful path" near the top of this README for the ordered
walkthrough: init, a first pull request in advisory mode, merge, then go
required. This subsection is the mechanism behind two of those steps.

**What the first pull request reports.** The pull request that first adds
`.guardrails.yaml` is judged against the base branch, which has no policy
yet, so nothing in it can be enforced. On a pull request into the
repository's default branch the Action passes `--adoption-proposal`, and
the run is a proposal: conductor runs the policy the pull request adds,
taking only `enabled`, `stage` and `enforce` from the committed file, and
exits 0 with the verdict `proposal (N)` and the line `proposal: no
.guardrails.yaml on the base branch, so nothing here was enforced; N would
block once this policy is on the base branch`. It exits 2 when a gate that
policy enforces could not run. `advisory` has no part in either outcome.
The full rules are under [A proposal](docs/commands.md#a-proposal).

A proposal is only for a first adoption. The run is refused, exit 2, when
the base branch has carried a policy before (one was deleted, and a later
pull request adds one back), when the pull request inherited its policy
from a base that has since dropped it, in a shallow checkout, or when the
workflow has no policy on either side (the summary then says `no-policy:
this workflow checks nothing until .guardrails.yaml is on the base branch`).
After a deletion, the policy has to be landed on the base branch by someone
allowed to merge without this check passing.

A pull request into any other branch gets no proposal, because rules are
read from whatever branch the pull request targets and a missing policy
there may be a gap. A release or release-candidate branch cut before the
policy existed, or any long-lived branch that has never received
`.guardrails.yaml`, refuses its first pull request with exit 2, under
`advisory: true` as well: `advisory` maps a blocking **finding** to exit 0
and has no opinion about a run with no policy to be judged by. There are
two remedies. Carry the policy onto the branch before opening a pull
request against it; a sync from the default branch does this. Or expect
exactly one could-not-run run there, and leave the check out of that
branch's protection for that one pull request.

A merge queue run (`merge_group`) never gets a proposal either.

**Why "go required" means the job's own context, never the SARIF-upload
row.** The recipes above upload conductor's SARIF log with
`github/codeql-action/upload-sarif`, which can add its own code-scanning
check to a pull request's checks list alongside the workflow job's own
check. Branch protection's required-checks picker can then show both. Only
the job's own context (`gates` in the recipes above, the job key, not any
step name) carries conductor's actual exit code; a code-scanning check can
read green from an old scan, or from `continue-on-error` on the upload step
itself, independent of whether the gates step passed. Require the job.

### The report as a pull request comment

**Built in, opt-in.** This matters most for an advisory job: a `pull_request`
check that is not marked required does not block anything when it fails, and
without a comment its findings live only in the job's exit code and log,
which teaches a developer nothing. Set `pr-comment: true` on the Action's own
step and add `pull-requests: write` to the job's `permissions`:

```yaml
    permissions:
      contents: read
      security-events: write
      pull-requests: write
    steps:
      # ... checkout and setup-node, as in the example above. Nothing from
      # the pull request runs before the action in this job: no install, build
      # or test step here; those belong in a separate job. ...
      - id: conductor
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          output: conductor.sarif
          pr-comment: true
```

That posts conductor's own text report, the one the README quotes above
("conductor: clean, nothing blocked. 2 gate(s) ran: ..."), as a comment on
the pull request. It is **the report of the run that decided the job**: the
gates step asks that one run for the SARIF log and the text report together
(`--text-report`), and the comment step posts the file it wrote without
running the gates again. Before this the comment came from a second run, which
could disagree with the first whenever a gate's answer was time or network
dependent, and doubled the gate time on every pull request. An installed
`conductor-version` too old to have `--text-report` is detected by asking the
binary, and gets the second-run behaviour it always had, without a token. It is **sticky**: a hidden marker in the comment body lets
a re-run find and update that same comment, so a push does not pile up a new
comment every time, the way the manual recipe below does. It runs on a
`pull_request` or `pull_request_target` event only, and it runs whether the
gates step passed or failed, since a blocking run is the one an advisory
check most needs a developer to actually see.

**What the comment looks like.** First a short summary for a person to read
(since v1.4.0; see the CHANGELOG): a heading with the verdict in words and
the counts, the report's own lines about the run as a whole (a pull
request that changes the rules it is judged by, by proposing control
changes or deleting the policy, is listed first, under its own title, and
named in the heading), which commit was judged, one table row per gate with
blocked gates first, what to do for each gate that blocked, and the notes
that narrow the verdict. For demo pull request 8, a planted secret (the
commit ids here are placeholders):

```markdown
### Conductor: blocked, 2 blocking findings in 2 of 5 enforced gates

The report's verdict: `verdict: exit 1, 2 blocking finding(s) in 2 of 5 enforced gate(s).`

Judged commit a1b2c3d, a merge commit whose second parent is e4f5a6b. Rules read from the base branch (commit f9c2072).

| Gate | Result | What it found |
|---|---|---|
| secrets (vault-guard) | blocked | 1 blocking: `doppler-token` in `tests/fixtures/config.json` line 2 |
| secrets-history (gitleaks) | blocked | 1 blocking: `generic-api-key` in `tests/fixtures/config.json` line 2 |
| dependencies (dep-guard) | passed | no registry lookups |
| intent (intent-guard) | passed |  |
| vulnerabilities (osv-scanner) | passed |  |

What to do:

- secrets (vault-guard) blocked. Full detail: the folded report below, section secrets. Where to record a reviewed finding: https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings
- secrets-history (gitleaks) blocked. Full detail: the folded report below, section secrets-history. Where to record a reviewed finding: https://github.com/vaultcompasshq/conductor/blob/main/docs/adopter-runbook.md#record-reviewed-findings

Limits of this run:

- dependencies (dep-guard), note pnpm-no-install-script-flag: `pnpm-lock.yaml: pnpm lockfiles do not record install-script metadata; the install-script check is skipped for this lockfile`
- vulnerabilities (osv-scanner), note conductor/manifests-not-handed: `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml, .github/workflows/security.yml).`

This is a short reading of the report below; the report is the record.
```

Every fact in the summary is read from the report, except which commit was
judged, which the Action reads from git in the checkout: the checked-out
commit, and the second parent when it is a merge commit. On a
`pull_request` run whose shallow checkout of GitHub's merge ref has no
second parent to read, the line says `Judged commit <id>, the merge GitHub
made for this pull request (shallow checkout: the pushed head it merges is
not shown).` and names no head. Each of the report's lines about the run as
a whole is shown in its own words, from a closed list; a line outside it
means no summary. The Result word is read off
the gate's own line: `blocked`, `would block (advisory run)`, `would block
(proposal)`, `not enforced`, `missing`, `could not run`, `checked nothing`,
`skipped`, `disabled`, `passed` or `nothing would block (proposal)`, and
any other state is shown in the line's own words, never as `passed`. The
report's verdict sentence is shown whole under the heading, and the
heading says no more than it: `passed, nothing blocked` only for the plain
sentence with every gate passed, no finding reported and nothing listed
under Limits or above the table; otherwise it says where to look (`see the
limits below`, `see the lines about this run below`, or both), and a pass
of anything less is `passed what ran` with how many gates ran;
the blocked heading's counts are the sentence's own. Findings that were
reported and do not block are counted, in the heading (`passed; 1 finding
reported, not blocking`) and in the gate's row (`1 reported, not
blocking`, or `2 blocking, 1 more reported`), and the rows have to add
up to the report's count line. A reported finding is named by its rule,
with a file and a line only for the two secrets gates and only when
certain; reported dependencies, intent and vulnerabilities findings show
the rule alone. A row also says, in fixed words, what its result does not:
`no registry lookups` when dep-guard made none (`registry lookups not
requested` when dep-guard makes no claim and conductor asked for none), a
dependencies threshold that is not dep-guard's default, an unfrozen draft
intent contract, or an intent base that is the git index. Advisories that
`osv-scanner.toml` ignored are counted in the vulnerabilities row (`4
suppressed by osv-scanner.toml`) and listed under "Limits of this run", every
advisory id first and then the reasons the file gives. A file and a line are
shown only for the two secrets gates, only when nothing in the finding's
line could make them the wrong place, and a history finding is never paired
with a working-tree one. Every line of the report between its count line
and its verdict sentence has to be of a known shape, and inside a gate
section that is a closed list: a blocking finding line, a reported
finding line, a note line, the facts line, the threshold line, one of the
renderer's other fixed lines, the output of a gate that did not run, or a
detail line directly under a finding (or the clearing steps), indented
deeper than it. Every gate note is
in one of two closed lists, the notes listed under "Limits of this run" in
their own words and the notes left in the full report, or there is no
summary. A note id that one gate gives more than once is one line there,
with how many notes it stands for and their message
(`- dependencies (dep-guard), note multiple-lockfiles, 4 times: ...`), and
when the messages are not all the same it says that the one shown is the
first (`4 times, the first: ...`). Two gates never share a line. In the
comment, each note is still on its own line in the collapsed report under
the summary, cut there only past 4000 characters, or lost with the end of a
report too long for a comment. Without the comment (`pr-comment` is off by
default, and a run that is not for a pull request has none) the job summary
has the folded line and not the report, and the job log does not print the
report. The SARIF log has conductor's own notes and intent-guard's warning,
not the other gate notes, so for a repeated dep-guard or vault-guard note
only the first message is shown on such a run. Turn `pr-comment` on, or run
`conductor run --verbose` yourself, to read each one. At most ten lines are listed, and the line
after them counts the notes left out. The summary never says a run has no limits: with nothing to list
there is no Limits block, and it always ends with the sentence that it is a
short reading of the report, which is the record.
Text the pull request chose (a path, a package, a rule id, a note) is shown
inside a code span, where GitHub links, mentions and formats nothing. When
any part of the report does not add up (a count the gate lines do not
reach, a pass beside a gate that did not pass, a report cut short) there
is no summary, only one line saying why in fixed words, such as
`Summary not shown: the report has a note this version does not know, so
only the full text below is given.` A report
with no head block, such as the Action's own note that conductor could not
run, gets nothing above it.

Under the summary, under its own `### Conductor report` heading, is the
comment as it was before: the verdict, then one row per gate, then the
findings by name, and the whole report collapsed under them, one click
away (the hidden marker stays the first line of the body, above the
summary):

```text
conductor verdict: blocked (1)

gate dependencies (dep-guard 0.24.0): ran, exit 0, 0 blocking
gate secrets (vault-guard 1.17.0): ran, exit 1, 1 blocking
gate vulnerabilities (osv-scanner version unknown): did not run (binary-missing)

findings: 14 (12 blocking), the first 10:
finding: BLOCKING vault-guard vault-guard/github-token src/config.js:2: Possible secret of type 'github-token'
...
and 2 more blocking
```

A gate line says `ran`, with the gate's own version, its exit code and how
many findings it marked blocking, or `did not run`, with the reason, or
`skipped` or `disabled`, with why. A gate that did not run never reads as
one that passed. A line such as `ran, exit 1, 0 blocking` under a `pass` is
the gate's own exit code for findings that do not block this run: the
vulnerabilities gate exits 1 on advisories that were already on the base
branch, which conductor reports and does not block on. A line under the gate
rows such as `not-covered: vulnerabilities (osv-scanner): Python (no
lockfile), Gradle (no lockfile)` means that gate was handed lockfiles for
part of the repository only: its verdict says nothing about the ecosystems
named there (see
[`conductor/manifests-not-handed`](docs/rule-ids.md#conductormanifests-not-handed)). The findings line
counts every finding and names only the ones that block, the first ten of
them; when none blocks it is the count alone, `findings: 77 (0 blocking)`,
and the rest are in the report. When the installed gate is not the version the action
pinned, the line prints both (`did not run (version-skew), the action pinned
0.20.0`). When the vulnerabilities gate compared the pull request with the
base branch, the comment leads with `new in this pull request: N
(vulnerabilities gate; M already on the base)`; no other gate reports such a
split, so the line is absent on a run where that comparison did not
happen. Inside the collapsed report the first line carries the version of
conductor that produced it and the second the verdict token (see
[The verdict token](docs/commands.md#the-verdict-token)). When the trust
base was refused and no gate ran at all, the report under the gate rows
shrinks to the version, the verdict, and the refusal reason (with its
remedy, when one applies) and starts open, so a refused run
does not get a full sticky comment whose only content is "refused, nothing
checked" on every push. The collapsed report is the text report file with
one line left out: the `control-changes: count at report line A; ...`
pointer that ends the head block on a trust-base run, which tells the
gates step where to read and is not for a reviewer (since 1.2.2, issue
264). The text report file itself still carries it. A finding line in the
comment, the job summary and the job log shows a backtick in the gate's
text as a plain apostrophe (since 1.2.2, issue 262); the gate's own
section of the report keeps the gate's text as it was.

**It is a no-op on a pull request from a fork.** The default `GITHUB_TOKEN`
there is read-only regardless of the `pull-requests: write` permission you
grant, so the post fails; the step catches that, prints a `::warning::`
naming the likely cause, and continues. The gate's own pass/fail is decided
entirely by the earlier "Run the gates" step and never depends on whether
the comment posted, on a fork or anywhere else. `pull_request_target` runs
with a writable token and the base repository's own workflow instead, which
is a different security decision to take on purpose rather than a flag to
add; nothing here does that for you.

Off by default, so an existing consumer of this action is unaffected.

**The verdict, whether or not the comment is on.** The gates step reads the
token out of the text report its own run wrote and publishes it twice: as a
line on the job summary, `conductor verdict: advisory-blocked (1)`, and as the
Action's `verdict` output, spelled exactly as the report's second line spells
it (`steps.conductor.outputs.verdict`). It is flattened to one line before it
goes to either. It is a label for conductor's own exit decision, and the
step's exit status is conductor's own in every state. When a step before the
gates fails, no gate runs, the job fails, the summary says
`conductor verdict: could-not-run (<reason>)` and the output is
`could-not-run`. That covers a refused input, an npm that is missing or too
old, a failed `npm install`, a failed signature audit, a base branch that
could not be fetched, a `working-directory` inside files git can read as a
repository of their own and a checkout that does not contain the pull
request, for example `conductor verdict: could-not-run (the
"Install the gates outside the workspace" step failed: npm install of the
gate packages failed, and the npm output is in the job log)`. The same line
and output are written when the installed conductor fails its help request
and its run then exits with a status other than 0 or 1, as one that cannot
be started does; the step keeps that status. The output is empty when the
installed `conductor-version` predates the token, or when its help request
failed and its run then exited 0 or 1. It is also empty when the runner
could not start a step at all (a `working-directory` that does not exist) or
killed one before it could write; the job is not green then.

**The job summary names the gates and the findings too.** It starts with
the same short summary as the comment, rendered by the same code
(scripts/lib/summary.mjs, run by scripts/step-summary.mjs with the node the
Action resolved before installing anything; with none resolved, the job
summary is what it was before). Under the verdict
line the summary carries the same rows the comment leads with: one line per
gate (`ran`, `did not run`, `skipped` or `disabled`, as above), then the
count of findings and the first ten that block, by gate, rule, place and
reason, then `and N more blocking`. When the list is cut, the count after
`the first` and N both count findings and add up to the blocking count; an
osv-scanner line that says `2 lockfiles` is one line and two findings. The
job log prints the same finding
lines. So a run that blocked says what it
caught without anybody opening the SARIF log, and a run where a gate could
not run says which gate and why on the page a reviewer already looks at.
Those lines are copied from the head of the text report, by position: a gate
line only when the whole line is built from conductor's own words and
numbers, and a finding line (whose path, package name and message come from
the scanned repository) only inside a code block, after conductor has
escaped and shortened each field.
Under the findings a blocked run then has one `next-step:` line per gate
that blocked: which gate, where the full report is (the SARIF log, and on
a `pull_request` or `pull_request_target` event the pull request comment
when `pr-comment` is `true`; the report's own line names the CLI flags,
which a workflow cannot add to the Action's command), and a link to the
part of the
[adopter runbook](docs/adopter-runbook.md#record-reviewed-findings)
that says where a reviewed finding is recorded for each gate. The Action
writes that line itself, and only for a `next-step:` line of the report's
closed shape, on a run whose token says it blocked, for a gate whose own
line says it ran, enforced, and blocked (more than 0 blocking, under a
findings line that names blocking findings, or a non-zero exit with 0
blocking), and once per gate.

**The sticky match only ever adopts conductor's own comment.** On
`pull_request_target` this step runs with a write token even though the
pull request itself is untrusted, so anyone who can comment on the pull
request could, in principle, author a comment carrying the same hidden
marker before conductor's first run. The match requires the marker AND that
the comment was authored by the GitHub Actions bot; a marker in anyone
else's comment is never adopted, and conductor creates its own comment
instead, exactly as if no marked comment existed.

**The poster runs the `node` and `gh` that were on `PATH` when the Action
started**, resolved by the Action's first step before any gate package is
installed, and never a binary from the gate install directory. The gate
install goes on `PATH` only after its signature audit passes. GitHub-hosted
runners carry both; on a runner that has neither on `PATH` at that point the
comment is skipped with a warning and the verdict is unaffected.

**Running this Action more than once against the same pull request** (for
example, once per package in a monorepo) needs its own marker per run, or
those runs fight over one shared comment. Set `pr-comment-marker` to a
distinct HTML comment per invocation and each run stays sticky to its own
comment; left unset (the default), every invocation uses the same built-in
marker, which is the existing, unchanged behaviour for a single invocation
per pull request.

```yaml
      - id: conductor-package-a
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          pr-comment: true
          pr-comment-marker: '<!-- conductor-report: package-a -->'
      - id: conductor-package-b
        uses: vaultcompasshq/conductor@58bbde40d99284cf8dbadef73a69a4cb885d4bd6 # v1.6.0
        with:
          pr-comment: true
          pr-comment-marker: '<!-- conductor-report: package-b -->'
```

**A note for anyone changing this surface, not for a consumer of the
Action**: the comment body reaches `gh` with `-F body=@<file>` (`gh api`'s
file-read form), never `-f`, which sends the value as a literal string
instead of reading the file. The offline test suite
(`scripts/tests/pr-comment.test.mjs`, `scripts/tests/pr-comment-cli.test.mjs`)
replaces `gh` with a recorder or a shim, and neither can tell `-f` from `-F`
apart, since both simply accept a `key=value` string and neither actually
reads the `@file` form. `scripts/tests/pr-comment-smoke.test.mjs` is what
actually proves the distinction, against a real `gh` binary; it is skipped
by an ordinary offline `pnpm test` run and only runs with `GH_TOKEN` (or
`GITHUB_TOKEN`), `CONDUCTOR_PR_COMMENT_SMOKE_REPO`, and
`CONDUCTOR_PR_COMMENT_SMOKE_ISSUE` set. Run it for real against a scratch
issue or pull request before any release that touches
`scripts/lib/pr-comment.mjs` or `scripts/pr-comment.mjs`; the file itself
documents the exact invocation.

**The manual recipe below still has a reason to exist**: a non-sticky
comment (one per run, never edited), a report you want to post yourself with
different formatting, or a workflow that would rather not add
`pull-requests: write` to the same job the gates run in. For the common
case, `pr-comment: true` is the built-in answer.

The SARIF upload produces no alerts on a private repository without GitHub
Code Security, which is why that step carries `continue-on-error`. A comment
is free there. Add `pull-requests: write` to the job's `permissions` and this
step after the gates. It **runs the gates a second time**, because a run has
one format and the recipe below asks for text, so the job costs roughly twice
the gate time and the comment can in principle disagree with the first run;
the built-in `pr-comment: true` does not, since it posts the file the first
run wrote (`--text-report`). `--verbose` because a clean run otherwise
collapses to one line.

```yaml
      - name: Comment the report on the pull request
        # always: the report is most worth reading on the run that failed,
        # and the gates step has already failed the job by then.
        if: always()
        continue-on-error: true
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
          # The same derivation the Action makes for its own --trust-base.
          # github.base_ref is a BRANCH NAME and is empty outside a pull
          # request, so an empty value has to mean "not a pull request":
          # passing --trust-base unconditionally would hand a push build the
          # literal ref "origin/" and fail it closed.
          BASE: ${{ github.base_ref }}
        # || true: a blocking finding is a non-zero exit, and that verdict
        # belongs to the gates step rather than to this one.
        run: |
          ARGS=(run --stage ci --format text --verbose --output conductor.txt)
          if [ -n "$BASE" ]; then
            ARGS+=(--trust-base "origin/$BASE")
          fi
          conductor "${ARGS[@]}" || true
          gh pr comment "$PR" --body-file conductor.txt
```

`conductor` and not `node_modules/.bin/conductor`: the gates step put the
installed one on `PATH`. Reaching into `node_modules` here would report a
different program's verdict from the one in the uploaded log.

`--trust-base` for the same reason, and the two together are what make this
the run the uploaded log is about: same binary AND same trust base. Without
it this second run reads the head's own policy file, consults
`node_modules/.bin` like any local run, and never asks where a gate's program
came from, so a pull request that plants one gets a clean comment beside a
SARIF log that refused it.

**Mirror whatever you gave the Action**, or the two runs can report different
contracts, or different verdicts. The step above matches the example, which
passes neither `base-ref`, `trust-base`, `spec` nor `advisory`, so both runs
read `GITHUB_BASE_REF` and the `Spec:` line out of the job environment
themselves and land on the same contract and the same ref, and neither one
maps a blocking finding to exit 0. If you set any of those inputs on the
gates step, pass the same values here: `--base`, `--trust-base` and `--spec`
for the first three, and `--advisory` if you set `advisory: true`. Missing
one of the first three means the comment is a report of a contract source,
or of a boundary, the uploaded log never used; missing `--advisory` means the
comment's own verdict line reads "exit 1" underneath a gates step that just
exited 0, which is confusing in the opposite direction from silence.

**On a pull request from a fork the token is read-only**, so `gh pr comment`
fails, `continue-on-error` swallows the failure, and no comment appears on
exactly the pull requests a reviewer knows least about. Nothing here fixes
that: `pull_request_target` runs with a writable token and the base
repository's own workflow, which is a different security decision to take on
purpose rather than a flag to add.

This is a substitute for code-scanning alerts, not the same thing. A comment
is one snapshot of one run: no per-finding state, nothing to dismiss, no
history between runs, and a new comment every time rather than an alert that
closes when the finding goes away.

## What is in and what is out

In: the policy file and its schema, `init` with dry-run, revert, and adopt,
`run` producing the combined text report and a combined SARIF log, the
composed exit code, per-gate `stage` and `enforce`, `run --stage`, the intent
gate at a pull request (`--base`, `--spec`, the imported contract, the
no-contract advisory), the two external gates (gitleaks over git history and
osv-scanner over the dependency tree, run from `PATH`, their config read
from the base ref on a pull request), and the composite Action.

Out, deliberately: a unified baseline or ledger (each gate keeps its own, and
their fingerprints are not equally durable, so one shared file would expire
entries silently for one product and not another), an MCP registration,
running the gates concurrently, downloading or pinning any third-party
binary (the adopter installs gitleaks and osv-scanner), and any finding of
the umbrella's own about
anybody's CODE. The findings it does raise are all about the gates
themselves: `conductor/gate-missing`, `conductor/gate-output-unparseable`
and `conductor/gate-failed`, which count toward the exit code, and diagnostics
that never do: `conductor/blocking-count-mismatch` and
`conductor/blocking-threshold-unknown`, plus the `conductor/` notes on what the
vulnerabilities gate was handed and how it was run, such as
`conductor/lockfiles-empty`, and the `conductor/nothing-scanned` note on a
dep-guard or vault-guard run that examined nothing. That is not the whole
list: every id, with when it is raised and what to do about it, is in
[docs/rule-ids.md](docs/rule-ids.md).

Also out: intent at the cohesion level, which is what a merge or a
promotion would want; and anything that
runs inside an agent session or on save, which intent-guard's own optional
session hooks already cover.

This is a young tool rather than a finished one. The gates are still the
product, two of them are not this family's, and this is the layer that
makes them one required check.

## Design notes

The reasoning behind the decisions above lives in
[docs/design-notes.md](docs/design-notes.md): the digest ladder that lets a
re-install replace an older hook, how husky and lefthook are recognised and
why one of them is refused, what the hook says on each exit code, why a clean
report collapses to one line, the rule separating a SARIF notification from a
SARIF result, how the exit code is composed, and the mechanism behind the
intent gate at a pull request. Several of them were learned from running this
tool against real repositories rather than reasoned out in advance.

Adopter feedback is a row in [FINDINGS.md](FINDINGS.md). How to change this repository is in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. Built by [Vault & Compass](https://vaultcompass.io).
