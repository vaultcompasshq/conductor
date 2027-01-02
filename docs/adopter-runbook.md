# Adopter runbook: from advisory to required

Back to the [README](../README.md).

One page to follow top to bottom. It starts with a repository that has no
policy and ends with conductor as a required check. Each step links to the
page that explains the mechanism; this page only says what to do, in what
order, and what you should see.

The path:

1. Write the policy file.
2. Add one workflow, in advisory mode.
3. Open the first pull request. It is reported as a proposal.
4. Merge, and read a few ordinary runs.
5. Fix every could-not-run.
6. Record the findings you have reviewed, in each gate's own file.
7. Go through the checklist, then make the check required.

Before you start, read [what failing closed costs](limits.md#what-failing-closed-costs).
A required conductor check blocks a pull request when a gate could not run,
not only when a gate found something. That is the design, and it is the
price you are agreeing to in step 7.

Already running gitleaks, osv-scanner or vault-guard on their own? Keep
them running and read
[If you already run some of these](#if-you-already-run-some-of-these) first.

**The two external tools.** The `secrets-history` and `vulnerabilities`
gates run gitleaks and osv-scanner, which conductor does not download. On a
machine or runner without them, an enabled gate is reported
`conductor/gate-missing` and the run exits 2, whatever your code looks
like. So before the first run, either install both (the install step in
[step 2](#2-add-one-workflow-in-advisory-mode) is the pinned, checksummed
way on a runner; on your own machine use your package manager or the same
release downloads), or leave those two gates `enabled: false` until you
have: `conductor init` writes them that way on a machine where it does not
find the tools.

**A first run shows the backlog.** A run with no base, which is what
`conductor run` is on your own machine, reports everything the repository
already carries, and all of it blocks: every known advisory on a version a
lockfile pins, whatever its severity, and every secret-shaped value in
history. On a well-kept repository with a lockfile, expect the
vulnerabilities gate to block on that run. That count is the backlog, not
the verdict a pull request will get. This is why the path below starts in
advisory mode.

<a id="what-a-pull-request-is-judged-on"></a>

**What a pull request is judged on.** Not every gate looks only at the
change:

- **dependencies (dep-guard):** the dependencies the pull request adds or
  changes. A `deny` list in `.dep-guard.json` is the exception: it is
  applied to the whole tree. A manifest that does not parse, anywhere in the
  tree, also stops this gate (exit 2) until it is fixed or listed in
  `ignorePaths` on the base.
- **secrets (vault-guard):** every file committed at the head, apart from the
  kinds vault-guard skips, not only the change. A secret still in a committed
  file on the base branch blocks every pull request, whatever it touches,
  until it is removed or accepted;
  [step 6](#record-reviewed-findings) says how.
- **intent (intent-guard):** the paths the pull request changes.
- **secrets-history (gitleaks):** the commits the pull request adds,
  `<base>..HEAD`. A merge of the base into the branch is one of them, and
  gitleaks reads all that the merge brought in, so a secret already on the
  base can be reported again under the merge commit, even when
  `.gitleaksignore` accepts the original commit. Rebasing instead of merging
  avoids it.
- **vulnerabilities (osv-scanner):** every tracked lockfile. With the policy
  `conductor init` writes (`present-on-base: report`), advisories already on
  the base branch are reported without blocking and only what the pull
  request introduces blocks. Without that key every advisory blocks. A policy
  written before conductor 0.9.0 has no such key.

**Your test fixtures.** A first run often blocks on the repository's own
tests: an invented package name in a fixture manifest, a sample key in a
test of redaction. Decide those once, in each gate's own file, as
[step 6](#6-record-reviewed-findings-in-each-gates-own-file) describes.

**The pre-commit hook is optional** and none of the steps below needs it.
Where it looks for conductor and the gates, and what it prints when it
cannot find them, is at the end of this page:
[The pre-commit hook](#the-pre-commit-hook-where-it-finds-conductor-and-the-gates).

## 1. Write the policy file

Install conductor and the gates as the README's
[careful path](../README.md#adopting-conductor-the-careful-path) describes,
then, from the repository root:

```
conductor init --dry-run
conductor init
```

The first prints every file it would write and writes nothing. The second
writes `.guardrails.yaml` and `.guardrails/manifest.json`. Commit
`.guardrails.yaml`. Do not commit `.guardrails/`: init adds it to
`.gitignore` for you, or prints the line when it cannot.

**The pre-commit hook is optional, and CI-only is a complete path.**
Everything in this runbook works without the hook, and the CI check is the
one that holds for every clone. `conductor init --hook` adds a hook to this
clone that runs `conductor run --staged --stage commit`. Skip it for now if
a hook manager owns the pre-commit hook, or if `core.hooksPath` points
outside the repository (a global hooks directory). Run it from the main
checkout, not a linked worktree: every worktree runs the main checkout's
hook. A hook under `.git/hooks` records the node and conductor that ran
`conductor init --hook`, and, when conductor is installed in a
`node_modules`, that install's `node_modules/.bin`, and, under the rules
above, the directory of the conductor command outside the repository, so
agents committing from fresh worktrees with no `node_modules` go through it
too when the gates are there, beside the recorded node, on their PATH, or in
that recorded command directory; a
checkout's own `node_modules/.bin/conductor` still wins when there is one. A
hook in a tracked file (husky's) records nothing and looks in the checkout's
own `node_modules/.bin` and then on `PATH`.

When a pre-commit hook that init did not write is already there, `conductor
init --hook` still writes the policy file and the manifest. It refuses only
the hook, and exits 2 for that reason alone:

```
conductor init: wrote everything except the pre-commit hook, which was refused.
  wrote .guardrails.yaml (create)
  refused .git/hooks/pre-commit (foreign-hook)
    .git/hooks/pre-commit already exists and was not written by conductor init. Merge "conductor run --staged --stage commit" into it yourself, or move it aside and re-run init. In a sh hook, leave your own lines as they are: put "(" on a line of its own above them, below the #! line, and ")" on a line of its own below them, with any line that sources husky.sh or sets PATH above the "(". Then add this as the last line, directly below the ")": "[ $? -eq 0 ] && conductor run --staged --stage commit || exit $?". Last, so it sees what your lines stage. Then make a commit and check that its output shows a conductor line. docs/commands.md in conductor's repository has an example. Init never replaces a hook it does not recognise, because that hook is somebody's working setup.
```

Those are four of its lines; the last one says `.guardrails.yaml is in
place and "conductor run" reads it`, so carry on to step 2. Every other hook
refusal behaves the same way, with its own reason: `gate-hook` (a gate's own
hook, which `--adopt` replaces), `generated-hook` and `managed-hooks` (a
hook manager's), `hooks-path-outside-repository`, `linked-worktree` and
`changed-since-init`. More under [Commands](commands.md).

Two refusals are about the policy file, so fix that file before you carry on:
`no-commit-stage-gate` (no gate would run at commit, or the file does not
parse) and `adopt-would-drop-gate` (`--adopt` would replace a gate's own hook
while the policy does not run every gate in it at commit and enforce it). The first
is what you get when no gate was installed before init ran: install
dep-guard or vault-guard, delete `.guardrails.yaml`, and run
`conductor init --hook` again. On Windows, which is not supported yet, init
finds no gate, so with no policy file yet it refuses the hook; beside a file
that enables and enforces a gate at commit it installs one that blocks every
commit.

Check three things in the file before you commit it. All three are covered
in [The policy file](policy-file.md).

- **`stage`.** The stage split below relies on the defaults init writes:
  `commit` for `dependencies` and `secrets`, `ci` for `intent`,
  `secrets-history` and `vulnerabilities`.
- **`enforce`.** A gate with `enforce: false` runs and reports, and what it
  finds cannot change the exit code (what conductor refuses before the gate
  has judged anything can, on a pull request: step 5). init writes the intent
  gate with `enforce: false`
  and `require-frozen: false` when there is no frozen contract yet.
- **The two external gates.** `secrets-history` (gitleaks) and
  `vulnerabilities` (osv-scanner) are written enabled only when init found
  the binary on the machine that ran it. If they are enabled, the workflow
  must install both tools, as the one below does. conductor never downloads
  either.

Run `conductor run --verbose` once on the same checkout to see the full
report for the dependencies and secrets gates. It is not a preview of the
intent gate on a pull request; see
[Intent at a pull request](intent-at-a-pull-request.md).

## 2. Add one workflow, in advisory mode

Save this as a workflow file under `.github/workflows/`. It is the README's
[quick start](../README.md#quick-start) workflow with the two inputs of the
[advisory recipe](../README.md#running-the-gates-as-an-advisory-check),
`advisory: true` and `pr-comment: true`, and that recipe's checkout and
timeout settings.

```yaml
name: guardrails
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 4 * * *'
  workflow_dispatch:

jobs:
  gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      security-events: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22.23.4'
          # Off, so a pull request whose package.json names npm cannot have
          # a cache restored into this job before the gates.
          package-manager-cache: false
      # Nothing from the pull request runs before the action in this job:
      # no install, build or test step. Those belong in a separate job.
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
      - id: conductor
        timeout-minutes: 30
        uses: vaultcompasshq/conductor@00cf872469d93f5221af23f99f267d8a2ae7600b # v1.7.0
        with:
          stage: ${{ github.event_name == 'push' && 'push' || 'ci' }}
          advisory: true
          pr-comment: true
      - uses: github/codeql-action/upload-sarif@9b3254085494b55a0f7c4c2b3d2d52cc712ce370 # v4.39.1
        if: always()
        continue-on-error: true
        with:
          sarif_file: ${{ steps.conductor.outputs.sarif }}
```

Every part of this comes from a recipe in the README, but the parts have not
been run together on a real runner as one file, and the README says the same
of the stage expression. Check the first run of each trigger against the
table below before you rely on it.

A repository that does not upload the SARIF log can call the
[reusable workflow](../README.md#the-advisory-job-as-a-reusable-workflow)
this repository ships instead of carrying the job. It runs the install step
above on a Linux X64 runner and takes `stage` as an input; it has no upload
step. The check is then named `gates / conductor`, which matters at step 7.

Leave the four `*-version` inputs out, so the gates follow the action pin.
Drop the install step if the policy enables neither external gate. If you
change the action pin, see [Upgrading](upgrading.md).

### What each trigger runs

| Trigger | Stage | What runs | What it is judged by |
| --- | --- | --- | --- |
| `pull_request` | `ci` | Every enabled gate. The history scan reads only the pull request's own range; the secrets gate reads the whole tree. | The policy and every gate's control files on the base branch |
| `push` to main | `push` | The gates whose stage is `commit` or `push`: dependencies and secrets with the default policy. | The files in the pushed tree |
| `schedule`, `workflow_dispatch` | `ci` | Every enabled gate, with no base: all of git history and every tracked lockfile. | The files in the checked-out tree |

On a push run the gates held back are named, never silent. The report head
says `gate secrets-history (gitleaks): skipped (deferred to stage ci)` and
the full report says `deferred  secrets-history  gitleaks  did not run
here; it runs from stage ci onwards`. On the first push run, check that
secrets-history and vulnerabilities are listed as deferred. On the first
scheduled run, check that they are not.

What the split gives up: a secret pushed straight to main with no pull
request, and a new advisory against a dependency already on main, are seen
at the next scheduled run, up to a day later.

The scheduled run is a recipe, not a feature: conductor has no schedule of
its own, and the run is an ordinary `ci`-stage run that has no base. Three
things follow.

- It includes the intent gate when that gate is enabled, and with no base
  the intent gate runs as it does on a local run, not as it does on a pull
  request. See [Intent at a pull request](intent-at-a-pull-request.md).
- Expect it to be red at first on a repository with history. It is the
  backlog, and step 6 is how you work through it.
- GitHub disables scheduled workflows in a public repository after a period
  without activity, so check now and then that it still runs.

### What a run costs

What adopters measured on 2026-12-07, in their own repositories, on the
v0.19 action, and not remeasured on 1.0:

- **The advisory CI job:** 24 to 38 seconds per pull request on one
  repository (ten pull requests), 30 to 60 seconds on another.
- **vault-guard's own pre-commit hook, the secrets gate alone:** a few
  seconds per commit on one repository, about ten seconds on another. The
  umbrella hook adds the dependencies gate to that.

Those are four reports, not a benchmark. Measure your own.

The stage split decides who pays for what. The hook runs `conductor run
--staged --stage commit`, which with the default policy is the dependencies
and secrets gates, on what is staged. The history scan, the vulnerabilities
scan and the intent gate are stage `ci` and never run at a commit, so a
docs-only commit does not pay for them. A docs-only pull request gets no
such discount: the action has no input that skips a gate by changed path,
so it installs and verifies the gate packages, the checkout fetches the
whole history (`fetch-depth: 0`), and every enabled gate runs, the history
gate over the pull request's own commits. The full-history cost falls on
the scheduled run; to size it and its time limit, see
[What a history scan costs](../README.md#what-a-history-scan-costs).

### Checkout depth and permissions

There is one job, and each setting on it has one reason.

| Setting | Why |
| --- | --- |
| `fetch-depth: 0` | The history gate reads git history. On a shallow checkout it is could-not-run (`history-shallow`), on every trigger, and on a pull request that is exit 2 whatever `enforce` says. The intent gate needs the merge base, the base ref has to resolve for the rules to be read, and the first pull request's proposal is refused in a shallow checkout. conductor does not deepen the checkout itself. |
| `persist-credentials: false` | The gates never run with a token left in the checkout's git config. |
| `contents: read` | The checkout, and the action's own fetch of the base branch into a private ref on a pull request. A failed fetch fails the job. |
| `pull-requests: write` | Only for `pr-comment: true`. On a pull request from a fork the token is read-only anyway: the comment step warns and continues, and the verdict is unaffected. |
| `security-events: write` | Only for the `upload-sarif` step. The action writes the SARIF log and never uploads it. |
| `timeout-minutes: 30` | A backstop for a hung job, not a bound on the run: the five gates' default limits (one each) plus the preview come to 26 minutes, rounded up. Each spawn of a gate has that gate's whole limit to itself (the version probe, and the intent gate's import, freeze and check steps), so a run where several stall can pass 30 minutes; GitHub then kills the step, which is a red check with no report and no verdict. Raise it with any `timeout-seconds` you raise in the policy. |
| `continue-on-error` on the upload step only | The SARIF file does not exist when the run failed before writing it, and a private repository without GitHub Code Security gets no alerts from the upload. Never put it on the conductor step or the job: it turns a crash into a green check. |

Do not add a `paths:` filter, and if you add a `branches:` filter to
`pull_request`, include every branch whose merges reach users. Both are
explained under [The Action](../README.md#the-action).

## 3. Open the first pull request

Put `.guardrails.yaml` and the workflow in one pull request into the default
branch. Leave the check out of branch protection.

The base branch has no policy yet, so nothing can be enforced. The run is a
**proposal**: conductor runs the policy the pull request adds, taking only
`enabled`, `stage` and `enforce` from it, and reports what it would do.

- The verdict token is `proposal (N)`, or `proposal-nothing-checked`.
- The report's third line is `proposal: no .guardrails.yaml on the base
  branch, so nothing here was enforced; N would block once this policy is
  on the base branch`.
- The step exits 0 whatever the gates found. `advisory` plays no part.
- The step exits 2 when a gate the proposed policy enforces could not run.
  Fix that before you merge; step 5 says how to read it.

A green check on this pull request means the enforced gates could all run,
and nothing more. Read N and the findings listed under `would block once
the policy is on the base`.

GitHub's `github-advanced-security` bot also comments once per tool in the
SARIF log on this pull request. Those comments are GitHub's and appear once.

A proposal is only for a first adoption into the default branch. A pull
request into any other branch that has no policy is refused with exit 2,
under `advisory: true` as well. Carry the policy onto a release branch
before you open a pull request against it. The full rules are under
[A proposal](commands.md#a-proposal).

## 4. Merge, and read a few ordinary runs

After the merge every pull request is judged by the policy on the base
branch. The push and scheduled triggers start running too.

Each run says its state in three places: the job summary (a short summary
with one table row per gate, then `conductor verdict: <token>`, then one
line per gate, then the blocking findings), the pull request comment (the
same summary above the same lines), and the action's `verdict` output. Read the token, not
the colour of the check. With `advisory: true` a run that would have failed
on a finding exits 0.

| Token | Exit | Meaning while you are advisory |
| --- | --- | --- |
| `pass` | 0 | Every gate ran and none blocked. |
| `nothing-checked` | 0 | No gate ran, or none that ran had anything to check. Not a pass. |
| `advisory-blocked (N)` | 0 | N findings would have failed this run without `advisory: true`. |
| `unenforced-findings (N)` | 0 | A gate with `enforce: false` had blocking findings or could not run. |
| `blocked (N)` | 1 | Without `advisory: true`: N blocking findings on enforced gates. |
| `could-not-run` | 2 | An enforced gate could not run. `advisory` never hides this. |

**What a red result looks like while you are advisory.** A finding on an
enforced gate gives `advisory-blocked (N)`. The conductor step exits 0, so
the job and its check are green. The step summary, the pull request comment
(with `pr-comment: true`) and the `verdict` output all carry the
`advisory-blocked (N)` token and the findings, so the finding is in the
comment and the summary and not in the check colour. The SARIF upload is
separate: it is the only thing that adds code-scanning alerts. A gate that
could not run is not softened: the token is `could-not-run`, the step exits
2 and the check is red, with or without `advisory`.

The gate lines read `gate <role> (<product> <version>): ran, exit N, M
blocking`, or `did not run (<reason>)`, or `skipped (<why>)`, or `disabled
(enabled: false)`. The full definitions are under
[The verdict token](commands.md#the-verdict-token).

A change to `.guardrails.yaml`, or to a gate's own control file, in a pull
request is reported as a proposal line on that pull request and takes effect
after its own merge. See
[The pull-request trust boundary](pull-request-trust-boundary.md).

## 5. Fix every could-not-run

Exit 2 means an enabled gate could not run, so nothing is called clean. The
head of the report names the gate and the reason:

```
gate vulnerabilities (osv-scanner version unknown): did not run (binary-missing)
```

In the full report the gate's section starts `DID NOT RUN (<reason>)`, and
the lines under it give the detail, which states the fix when there is one,
then `gate said: "..."` when the gate itself gave a reason. The job log
carries the same on one line per gate, as `could-not-run (<reason>)` or
`missing (<reason>)`. The text report ends with `what to do:` lines, the
gates that could not run first and then any gate that blocked beside them;
you see them in a terminal and, with `pr-comment: true`, in the folded full
report of the pull request comment, not in the action's step summary or job
log.

dep-guard can exit 2 and still have printed findings. Its section then lists
them after a line that starts `partial results, because this gate could
not finish`. They are real findings and worth reading now, but the list is not
complete and does not count toward the verdict: fix the reason the gate
stopped, and the next run gives the full list. They are not in the SARIF log.

| Reason | What happened | What to do |
| --- | --- | --- |
| `binary-missing` | The gate is enabled and its binary is not on `PATH`. On a pull request `node_modules/.bin` is not searched. | For gitleaks or osv-scanner, add the install step from step 2, or set `enabled: false` on that gate. |
| `configured-command-missing` | The policy's `command:` names a program that is not there. | Fix `command:` in `.guardrails.yaml`. |
| `history-shallow` | The checkout is shallow and the history gate reads history. | `fetch-depth: 0` on the checkout. |
| `version-skew`, `version-unverified` | Under the action, the gate that was found is not the version the action pinned, or its version could not be read. The usual cause is a devDependency on a gate, found in `node_modules/.bin` on a push run. Exit 2 whatever `enforce` and `advisory` say. | Bump the devDependency to the pin, or remove it. |
| `gate-version-unsupported` | gitleaks older than 8.19 or osv-scanner older than 2.0; or, on a pull request, a family gate older than dep-guard 0.10.1, vault-guard 1.9.1 or intent-guard 1.8.1. | Upgrade the tool, or remove the old version pin. |
| `trust-base-unverified` | On a pull request, the gate's version could not be read, so conductor cannot tell that it would take its rules from the base. | Read the detail line. |
| `gate-program-refused` | On a pull request, the gate's program is a file the pull request controls. | Run the gate from `PATH`, or follow [the program rules](pull-request-trust-boundary.md). |
| `timed-out` | conductor stopped the gate at its time limit. | Raise `timeout-seconds` on that gate in `.guardrails.yaml`. On a pull request the value comes from the base branch. |
| `gate-error` | The gate exited with its own could-not-run code (gitleaks stopped by its own `options.timeout`, for one), or gitleaks exited clean after logging an error (a base ref the checkout never fetched). The cases where a family gate refuses to run are listed under [what failing closed costs](limits.md#what-failing-closed-costs). | Read the `gate said:` line and the gate's output under it, and fix what they name. |
| `unparseable-output` | The gate exited 1 with nothing readable on stdout, which is what a rejected config file looks like from two of the family gates. | Run the gate on its own and fix its config. |
| `report-missing` | gitleaks exited with no report file behind it. | Read the gate's output under the section header. |
| `spawn-failed` | The program was found and could not be started. | Read the detail line. |
| `preparation-failed` | The run could not be set up for this gate: a base ref that does not resolve, a spec that would not import, a control file on the base that is not a regular file. | Read the detail line. For a base ref, check `fetch-depth: 0`. |
| `lockfile-emptied`, `lockfile-emptied-unverified` | On a pull request, a lockfile that had packages on the base reads none at the head, or that could not be checked. | Read the detail line. |

Some refusals stop the whole run before any gate starts. Each is one fixed
line near the top of the report:

- `trust-base: refused, no rules were read and no gate ran`. The reason is
  printed under it. Every gate line then reads `did not run (trust base
  refused)`.
- `trust-base: not given on a pull-request job, no rules were read and no
  gate ran`. This is the CLI run directly in a pull-request job without
  `--trust-base`. Use the action, which always passes one.
- `no-policy: this workflow checks nothing until .guardrails.yaml is on the
  base branch; run conductor init and merge it`. Neither side has a policy
  file.

The action can also fail before conductor runs: the validate step refuses a
version input that is not an exact version, a version input pinned below
what the action tag ships (on a pull request) or below the oldest version it
installs (on any event), and the `trust-base` input on
a pull request. All of these are under
[The Action](../README.md#the-action). The install of the gate packages and
the fetch of the base branch can fail too, and the fetch step refuses a
`working-directory` inside files git can read as a repository of their own
and a checkout that does not contain the pull request. On every one of these the
`verdict` output is `could-not-run`, the job is red, and the job summary has
one line naming the step and the reason in place of a report:

```
conductor verdict: could-not-run (the "Validate the pinned versions" step failed: an input is not an exact version (dep-guard-version))
conductor verdict: could-not-run (the "Install the gates outside the workspace" step failed: npm install of the gate packages failed, and the npm output is in the job log)
conductor verdict: could-not-run (the "Fetch the trust base" step failed: the fetch of the base branch failed; things to check are permissions: contents: read on the job, the network, and that the branch still exists)
```

The words after `step failed:` differ by cause, and the job log has the
detail. A failed signature audit has its own line, below. An installed
conductor that the system cannot start (status 126 or 127), or whose run
ends with a status other than 0 or 1 after a failed help request, gives the
same output and this line:

```
conductor verdict: could-not-run (the "Run the gates" step failed: conductor failed its help request, and its run then ended with an exit status other than 0 or 1; the job log has its output)
```

One that starts, fails its help request and then exits 1 (a program that
dies while Node loads it, say) leaves the `verdict` output empty and writes
no such line. The job is red, and the job log has the reason. With
`pr-comment: true`, the action runs conductor once more to render the
comment; when that writes no report either, as with one that cannot start,
the comment says that the gate could not produce a report and that nothing
in it is a verdict, without the words could-not-run.

### When it is not the repository's fault

Most reasons in the table are configuration, and stay red on every re-run
until the repository or the workflow changes. For `gate-error`,
`report-missing` and `spawn-failed` the detail lines decide. These can be
the runner or a service instead:

- **`timed-out`.** The limit is wall-clock time, and for the vulnerabilities
  gate osv-scanner queries osv.dev over the network, so a slow or
  unreachable service shows up as a timeout too.
- **`gate-error` on the dependencies gate with `online: true`.** dep-guard
  exits 2 on a pull request when a registry does not answer; see
  [what failing closed costs](limits.md#what-failing-closed-costs).
- **The gate packages could not be verified**, before any gate runs. The
  action runs the registry signature audit (`npm audit signatures`), and
  when it fails runs it once more after 5 seconds. That is the only thing
  the action retries. When the second attempt fails too, the summary reads
  `conductor verdict: could-not-run (attempted twice, 5 seconds apart.
  ...)` and the error ends `This step already retried once; re-run the job
  once, and treat a repeat as real.`
- **A step that fails outright**: the download or checksum in your own
  install step, the action's install of the gate packages, or its fetch of
  the base branch. None of these has a reason code from the table. For the
  action's own two, the `verdict` output is `could-not-run` and the job
  summary has the line shown above. A failure in your own install step stops
  the job before the action starts, so there is no verdict and no line.

conductor has no input that turns a could-not-run into a pass, on purpose:
a run that could not look is not a clean run. **Re-running the failed job
is the retry.** It is not a way around a finding: a finding is exit 1 from
a gate that ran, not exit 2. When the outage is real and the merge cannot
wait, an administrator merging without the check is the host's own,
recorded way past it, which is why the step 7 checklist asks who that is.
Labelling these reasons in the report and retrying them automatically are
tracked in [issue 217](https://github.com/vaultcompasshq/conductor/issues/217).

Two rules for reading exit 2 while advisory. `advisory: true` never turns it
into exit 0. And a gate with `enforce: false` that ran and failed, or timed
out mid-scan, does not make the run exit 2: it shows in the token
`unenforced-findings (N)`, so look for it there before you set that gate to
`enforce: true`. The exception is on a pull request, where what conductor
refuses before a gate has judged anything is exit 2 whatever `enforce`
says: `history-shallow`, `gate-program-refused`, `version-skew`,
`version-unverified`, `trust-base-unverified`, and a gate that could not be
prepared.

<!-- Released conductor versions link this section by the anchor below, in
the next-step line of a blocked run (NEXT_STEP_DOCS in src/output-text.ts),
and keep printing it for as long as they are installed. Keep the anchor
with this section whatever its number or heading becomes. -->
<a id="record-reviewed-findings"></a>

## 6. Record reviewed findings, in each gate's own file

conductor has no baseline or ignore file of its own, writes none of the
files below, and never edits a gate's config. Each gate reads its own file.
You write the entry, and you review it like any other control change.

**On a pull request every one of these files is read from the base branch.**
So the pull request that adds an entry is still judged without it, and the
entry counts from the next pull request after it merges. Land these while
the check is advisory.

| Gate | Where a reviewed finding is recorded | How |
| --- | --- | --- |
| dependencies (dep-guard) | `.dep-guard.baseline.json` at the repository root | A JSON file of accepted fingerprints, `{"version": 1, "fingerprints": [...]}`. You write it by hand; each finding in dep-guard's own JSON output carries its fingerprint. To accept a package everywhere, use `allow` in `.dep-guard.json` instead. See dep-guard's [configuration](https://github.com/vaultcompasshq/dep-guard/blob/main/docs/configuration.md). |
| secrets (vault-guard) | `.vault-guard.baseline.json` at the repository root | `vault-guard baseline` lists what would be accepted and writes nothing. `vault-guard baseline --write` writes the file. Critical findings are refused unless you pass `--include-critical`: rotate those instead. See the [vault-guard README](https://github.com/vaultcompasshq/vault-guard). |
| intent (intent-guard) | The contract itself, `.intent-guard/intent-contract.yaml` | intent-guard has no ignore file. A change the contract does not allow is recorded by changing the contract, on the base branch. A judged pull request that retires or replaces a frozen contract is refused by the gate and needs an administrator to merge it. See [Intent at a pull request](intent-at-a-pull-request.md). |
| secrets-history (gitleaks) | `.gitleaksignore` at the repository root | One fingerprint per line, in the form `commit:file:rule:line`, with the full commit id. The report prints it under each gitleaks finding (`--verbose` lists them all), and so does the pull request comment. Add one line per commit the finding lists: its fingerprint, then the same line with each "also in" id in place of the first. For rule tuning and path allowlists use `.gitleaks.toml`. |
| vulnerabilities (osv-scanner) | `osv-scanner.toml` at the repository root | An `[[IgnoredVulns]]` entry with a reason and an `ignoreUntil` date. See the [osv-scanner configuration docs](https://google.github.io/osv-scanner/configuration/). Only the root file is read from the base on a pull request. |

**The command that prints what each file needs.** Run these from the
repository root:

| Gate | Command | What to copy |
| --- | --- | --- |
| dependencies | `dep-guard scan --format json` | `fingerprint` of each entry in `findings`, into `fingerprints`. conductor's own report does not print it, with or without `--verbose`. |
| secrets | `vault-guard baseline`, then `vault-guard baseline --write` | Nothing: the second command writes the file. |
| secrets-history | `conductor run --gate secrets-history --verbose` | The `fingerprint` under each finding, plus one line per "also in" id. |
| vulnerabilities | `conductor run --gate vulnerabilities --verbose` | The advisory id: what follows `osv-scanner/` on the finding's line. |

For the last two, by hand:

```
# .gitleaksignore: one finding that the report says is "also in" one more commit
0a1b2c3d4e5f60718293a4b5c6d7e8f901234567:docs/example.md:generic-api-key:12
89abcdef0123456789abcdef0123456789abcdef:docs/example.md:generic-api-key:12
```

```toml
# osv-scanner.toml: one entry per advisory
[[IgnoredVulns]]
id = "GHSA-35jh-r3h4-6jhm"
ignoreUntil = 2027-03-31
reason = "reviewed: only the test runner uses it"
```

conductor has no command that writes these entries, so
a large advisory backlog is one entry per advisory. You do not have to clear
it to go on: with `present-on-base: report`, a pull request does not block on
an advisory the base branch already has.

**Whole folders of fixtures.** To leave a folder out, not one finding at a
time, each of the two npm gates has a path list in its own config file at
the repository root:

- dep-guard: `"ignorePaths": ["test/fixtures"]` in `.dep-guard.json`. This
  is also the file a `manifest-parse` refusal means when it says "cover it
  with ignorePaths": a manifest that is invalid on purpose stops the whole
  dependencies gate until it is fixed or listed there. Some findings are
  never cleared by a path; see dep-guard's
  [configuration](https://github.com/vaultcompasshq/dep-guard/blob/main/docs/configuration.md).
- vault-guard: `{ "ignore": { "paths": ["test/fixtures"] } }` in
  `.vault-guard.json`. See the
  [vault-guard README](https://github.com/vaultcompasshq/vault-guard).

A path you leave out is a place nobody is looking, and a real manifest or a
real key can sit under `test/` as easily as anywhere else. Keep the list
narrow, name folders and not `**`, and review a change to it like any
other control change.

What each one costs, briefly:

- **`.gitleaksignore`.** gitleaks drops an ignored finding without reporting
  it, so conductor does not count it and nothing in the report shows it. One
  line silences every secret on that line in that commit that the same rule
  matches. On a pull request an inline `gitleaks:allow` comment is not
  honoured.
- **`osv-scanner.toml`.** The advisory stops blocking while the vulnerable
  version stays installed. Ignored advisories do show, as suppressed.
- **vault-guard's baseline.** On a pull request vault-guard scans the whole
  head tree, so without a baseline a finding already on the default branch
  blocks every unrelated pull request. The pull request that adds the
  baseline is itself red, for the reason above. Two things do count on the
  pull request that makes them: removing the secret, and a
  `vault-guard: ignore-next-line` comment on the line above it. Put that
  comment on its own line: editing the line that holds the secret makes the
  history gate report it as new. The comment is part of the change being
  judged, so a pull request can silence a vault-guard finding this way without
  approval from the base branch, a critical one included. Review it like a
  baseline entry: a clean run counts it only as a note, and `--verbose` names
  the file and line.
- **A key that was ever live must be rotated.** Recording it does not make
  it safe, and deleting the file does not remove it from history.

**Do not commit a fixture shaped like a real key or a signed token.** Use a
value that is obviously fake in shape, not only in content: too short, with
a plainly fake prefix, or assembled at run time, so no scanner takes it for
a credential. A secret-shaped fixture on any branch can fail every pull
request in the repository, not only its own, when a scan reads that branch.
Whose scan it is matters. conductor's secrets-history gate reads the pull
request's own range on a pull request, and all of history only on a run with
no base (the scheduled run); vault-guard scans the whole head tree, so a
fixture already on main is found by every pull request until it is changed
or baselined. A separate gitleaks or secret-scan workflow of your own that
checks every branch is not conductor's, and it fails every pull request
while any branch still holds the value.

For vulnerabilities there is also a policy key, not a record of anything:
`present-on-base: report` on the vulnerabilities gate reports advisories
already on the base branch without blocking and blocks only on what the pull
request introduced. init writes it for a new repository. It has no effect on
a run with no base. See [The policy file](policy-file.md).

**The scheduled run is where the backlog shows.** When the history or
vulnerabilities gate blocks on a run with no base, the report adds a section
that starts `existing findings:` and says how many of the history findings
are only in commits made before `.guardrails.yaml` was first committed, how
many are in files that are gone at HEAD, and which file records a reviewed
one. Work through it in that order: read them, rotate what was live, then
record what you have reviewed. More under
[Adoption ramp](../README.md#adoption-ramp).

## 7. Make the check required

Go through the list first. Every item is something a required check will
otherwise turn into a blocked pull request or a false green.

- [ ] `.guardrails.yaml` is on the default branch, and on every other
  branch that is a pull request base (release and production branches).
- [ ] Several ordinary pull requests in a row reported `pass`, or
  `advisory-blocked (N)` for findings that were real. None reported
  `could-not-run`.
- [ ] No recent run reported `nothing-checked` or `unenforced-findings (N)`
  that you cannot explain. Neither is a pass.
- [ ] The first push run listed secrets-history and vulnerabilities as
  deferred, and the first scheduled run did not.
- [ ] Each finding you decided to accept is recorded in its gate's own
  file, and that change is merged to the base branch.
- [ ] Every gate you want to be able to refuse a merge has `enforce: true`
  on the base branch.
- [ ] The checkout has `fetch-depth: 0`, and the install step pins gitleaks
  and osv-scanner by version and checksum.
- [ ] No step before the conductor step runs code from the pull request.
- [ ] There is no `continue-on-error` on the conductor step or the job, and
  no `paths:` filter on the workflow. A required check whose workflow a
  `paths:` filter skipped stays pending, and the pull request cannot merge.
- [ ] The `gates` job has no job-level `if:` and no `needs:`. GitHub
  reports a job skipped by a condition as Success, and that satisfies a
  required check, so a condition that skips pull requests from forks lets
  them merge with no gate run. The workflow above runs on a fork's pull
  request as written. If a fork must not run it, make the job fail for one;
  see [A skipped job passes a required check](../README.md#a-skipped-job-passes-a-required-check).
- [ ] Branch protection requires review for `.github/workflows`. On a pull
  request the workflow file is the pull request's own, and nothing in the
  action replaces that review.
- [ ] The default branch is protected against force pushes.
- [ ] Somebody is allowed to merge without this check passing, and you know
  who. Three states can only be repaired on the base branch directly: a
  policy file that was deleted from it
  ([Adopting conductor](../README.md#adopting-conductor)), a control file on
  it that is not a regular file
  ([the trust boundary](pull-request-trust-boundary.md)), and, with
  `require-frozen: false`, an empty or invalid draft contract on it
  ([The policy file](policy-file.md)).
- [ ] You have read [what failing closed costs](limits.md#what-failing-closed-costs)
  and accept it.

**The intent gate can stay unenforced.** The check can be made required
while the intent gate has `enforce: false`, which is how init writes it when
there is no frozen contract. The gate still runs and reports on every pull
request, and what it finds cannot fail the run: the token is
`unenforced-findings (N)`, the exit is 0, and the verdict line ends `Those
gates have enforce: false in .guardrails.yaml, so nothing here failed the
run.` That is a sound first required shape for a repository whose pull
requests include sync, promote, batched or multi-round changes. On a pull
request an intent gate that could not be prepared is still exit 2 (step 5).
See [Intent at a pull request](intent-at-a-pull-request.md).

Then make two changes, in this order.

1. **Remove `advisory: true`** from the conductor step, in a pull request.
   Keep `pr-comment: true` if you want the comment. From here a blocking
   finding on an enforced gate exits 1. If older workflows or hooks run the
   same tools, retire them in this same pull request; see
   [If you already run some of these](#if-you-already-run-some-of-these).
2. **Require the job's own check** in branch protection or a ruleset, only
   after the pull request in step 1 is merged: `gates`, the job name in the
   workflow above. Not the workflow name, and not the code-scanning check
   the SARIF upload can add. Only the job carries conductor's exit code.

Never the other way round. With `advisory: true` a blocking finding exits
0, so a required `gates` check on an advisory run passes and enforces
nothing.

Afterwards:

- If you rename the job, update the required-checks list in the same
  change, or pull requests wait on a check that never reports.
- The scheduled run is not a required check. A red one is the backlog.
- A `merge_group` run never gets a proposal, and the backward-pin rule does
  not cover it. If you use a merge queue, keep the `pull_request` run
  required as well.
- Moving the action pin later is one line; see [Upgrading](upgrading.md).
- If a release causes trouble, [Going back to a 0.x release](upgrading.md#going-back-to-a-0x-release)
  says what to move back and what not to.

If a run blocks you and the reason does not say how to move forward, that is
a bug: open an issue.

## If you already run some of these

For a repository that already runs gitleaks, osv-scanner or vault-guard from
its own workflow or hook. `conductor init` does not look for those yet
([issue 106](https://github.com/vaultcompasshq/conductor/issues/106)), so
this is the path by hand.

**Config files at the repository root carry over unchanged.** conductor
writes none of them, and each tool still reads its own.

- **gitleaks:** `.gitleaks.toml` and `.gitleaksignore`. On a run with no
  base gitleaks loads them from the working tree itself. On a pull request
  conductor reads both from the base branch and passes them with `--config`
  and `--gitleaks-ignore-path`; when the base has no `.gitleaks.toml`,
  gitleaks gets its built-in rules.
- **osv-scanner:** `osv-scanner.toml`. On a pull request only the root file
  is read, from the base branch, and passed with `--config`.
- **vault-guard and dep-guard:** `.vault-guard.json`,
  `.vault-guard.baseline.json`, `.dep-guard.json` and
  `.dep-guard.baseline.json`, read by the gate itself, from the base branch
  on a pull request.

What does not carry over is the old command line. A flag the old workflow
passed goes under that gate's `options` in `.guardrails.yaml`, and the flags
conductor writes itself are reserved, `--config` among them, so a gitleaks
or osv-scanner config kept anywhere but the root has to move there. See
[The policy file](policy-file.md).

**Run both while conductor is advisory.** Steps 1 to 6 need no change to
the old workflows or hooks. With `advisory: true` a finding does not fail
the conductor job, so one finding is still one red check, the old one. A
finding the old check reports and conductor does not is a difference to
explain before step 7.

**Retire the old ones in step 7, not before and not after.** Delete the old
workflow or job in the pull request that removes `advisory: true`, and take
its check off the required list in the same change that adds `gates`.
Earlier leaves a stretch with nothing enforced. Later leaves two required
checks failing for one finding. For a gate's own pre-commit hook,
`conductor init --hook` refuses with `gate-hook` so the gate does not run
twice, and `conductor init --hook --adopt` replaces it with the umbrella
hook, once the policy has every gate in it enabled, enforced and at stage
`commit`. It does not compare the old hook's settings with the policy's.

**What conductor does not replace.** Check what the old workflow did
besides scan.

- **An upload.** The action writes one SARIF log and uploads nothing. The
  `upload-sarif` step in step 2 is what publishes it.
- **A report-only mode.** The equivalents are `advisory: true` for the whole
  run and `enforce: false` for one gate. Neither one makes a could-not-run
  on an enforced gate green.
- **A different scan.** conductor runs gitleaks over git history only, the
  commits reachable from HEAD or the pull request's own range, with matches
  redacted, and on a pull request an inline `gitleaks:allow` is not
  honoured. It hands osv-scanner each tracked lockfile by name and never a
  directory to walk. Anything else the old job scanned stays the old job's.

## The pre-commit hook: where it finds conductor and the gates

The hook is optional. Remove it with `conductor init --revert`.

A pre-commit hook that fails before it scans anything ends with one line
starting `conductor: command not found, so this commit was NOT checked by any
guardrail gate:` or `conductor: conductor itself could not start`, followed by
the path it looked in and the fix. A hook written under `.git/hooks` by
conductor 1.1.0 or later runs the node and conductor that ran
`conductor init --hook`, so conductor starts whatever the PATH of an agent
shell that loads no version manager. The gates must still be where it looks:
in `node_modules/.bin`, on that shell's PATH, beside the recorded node (as
npm's default global install and nvm put them), or, in a hook written by a
release 1.2.0 or later, last in the directory of the conductor command that ran
init. That directory is recorded only when conductor was started through a
link in a bin directory of links (npm-style global installs: a custom npm
prefix, Homebrew's node), only when it is outside every git working tree
(this repository, a superproject, any other checkout; a home directory that
is itself a git working tree records nothing), and only when nobody but root
or, on macOS, an admin (who can already become root) can add a file to it
or swap it: it and every directory above it are owned by you or root, it is
never world-writable, a directory above it is world-writable only with the
sticky bit (as `/tmp` is), and group write is accepted only on macOS for
group wheel (gid 0) or admin (gid 80), and on Linux for your own private
group. That covers Homebrew's bin directory
as Homebrew documents its layout (owner you, group admin, group-writable);
this is from that documentation, not tested on a real Homebrew prefix. It
also covers an npm prefix made under umask 002 on Ubuntu, where the group is
your private group: init counts a group as private only when `getent` shows
it is your primary group, named as you, with no password hash shown and no
member but you, that no other group has its gid, and that the only account
with it as primary group is yours (your name and your uid); anything getent
cannot show, or a getent that fails, leaves the directory unrecorded as
before. A directory service (sssd, LDAP) with enumeration turned off, or one
that returns only part of its accounts, can hide another account in that
group, and this is checked once, at init. Any other group-writable directory
is not recorded. When that is the only thing stopping it (everything on the
way is owned by you or root, and the directory is outside every git working
tree), `conductor init --hook` names the directory and the nearest entry
that is writable, and says what to do: if you own the writable entries,
remove group write (`chmod go-w <dir>`) and re-run `conductor init --hook`;
if root owns one, it says so and gives only the other way out, putting the
directory on the PATH of the shell that commits. A second run may name
another entry above the first. When an entry on the way is owned by another
user, or the directory is not recorded for another reason, init says
nothing about it. pnpm and volta global installs are still not found, as seen
on real installs on Linux (pnpm 9.15.9 and 10.28.0, volta 2.0.2): a pnpm
shim starts node with the entry file itself as `argv[1]`, so there is no
separate directory to record, and volta gives each package its own bin
directory, so the one recorded holds only conductor and not the gates. An enforced gate in a directory that is not recorded and not on
that shell's PATH is reported `binary-missing` and the commit is blocked
with exit 2 (an unenforced one is reported and does not block); put that
directory on the shell's PATH or make the gates devDependencies. These
conditions are checked once, when `conductor init --hook` runs. A hook
written by a release after 1.2.0 also checks, at every commit, each
recorded path it is about to use (the node, the entry, the recorded install
and the command directory): if any directory on the way is a symbolic
link, is owned by someone other than you or root, or is writable by
everyone without the sticky bit, that path is not used, the hook says so on
stderr, and conductor and the gates are looked up on PATH instead. A
recorded path that is not there when the check runs is not used in that
commit either, even if it appears a moment later. If the hook can find no
`find` or `id` (on PATH, in `/usr/bin` or in `/bin`), it says in one line
that the recorded paths could not be checked, uses none of them, and looks
conductor up on PATH, as when the check fails. A directory the hook puts on
PATH (the node's own directory, the recorded install, the command
directory) is refused when it is writable by everyone even with the sticky
bit, since anyone could add a program named like a gate there; so a node
sitting directly in a shared sticky directory such as `/tmp` is not used
by a hook written by 1.2.2 or later, and is not recorded by init either;
a hook written by 1.2.1 or earlier still uses it until `conductor init --hook` is
re-run. That
catches a recorded directory under `/tmp` that was removed and made again
by another user. A hook written after 1.2.2 also refuses a recorded path
that is group-writable by a group that admits other accounts (issue 269),
with the same groups init admits: wheel or admin on macOS, your private
group on Linux. A hook written by 1.2.2 or earlier still uses such a path
until `conductor init --hook` is re-run. Init, since issue 255, applies
the same owner and
mode rule as for the command directory to the node, the conductor entry
point and the checkout's `node_modules/.bin` before it records them. A
node or an entry that fails it is not recorded at all, and init says
which path, which directory above it and why (with `chmod go-w <dir>` when
the directory is yours), then exits 0 with a hook that finds conductor on
PATH. A `node_modules/.bin` that fails it is left out alone. A hook written
by 1.2.0 or earlier gets the per-commit check only when `conductor init
--hook` is re-run, and a hook written by 1.2.1 or earlier gets the
init-time rule the same way. If you commit as a different account
from the one that owns the install (a second user, root, multi-user
Homebrew), expect the hook to say a recorded path is not used, and put conductor and the gates on that
shell's PATH. The same holds for a node under a world-writable tool
directory, such as a hosted CI runner's tool cache (on GitHub's hosted
runners `/opt` and `/opt/hostedtoolcache` are mode 0777 without the sticky
bit): a hook that recorded that node prints `conductor: the node recorded
at init, <path>, is not used: <directory> is a symbolic link, is owned by a
user other than you or root, or is writable by everyone without the sticky
bit (or at all, for a directory this hook puts on PATH), so this hook runs
the conductor found on PATH instead` and does so,
and when there is no conductor on PATH it blocks the commit with exit 1, on
one last line naming that node. Release 1.2.2 and later do not record that node in the first place:
`conductor init --hook` run by it says the node is under a directory
writable by everyone, records no runtime, and the
hook looks conductor up on PATH, with the same exit 1 when it is not there. Do not install conductor under a shared temporary directory
such as `/tmp`. On Windows the directory is not expected to be recorded
(not verified there). A hook
written earlier, or one whose recorded
node has since moved, needs `conductor init --hook` re-run from a shell where
conductor runs. Or remove the hook with `conductor init --revert`; it is
optional.
