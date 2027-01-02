# Upgrading

Moved here from the README. Back to the [README](../README.md).

An adopter pins two numbers, and they control different things.

- **The action ref**, `uses: vaultcompasshq/conductor@<tag or SHA>`, picks
  which `action.yml` runs. That file carries the defaults for the four
  version inputs and the constants the pull-request backward-pin rule
  measures a pin against.
- **The `conductor-version` input** picks which `@vaultcompass/conductor`
  the install step installs. The same step installs the three gates at
  `dep-guard-version`, `vault-guard-version` and `intent-guard-version`.
  Each input defaults to the version the tag shipped.

**The recommended shape is to leave all four version inputs unset** and move
only the action ref. On a pull request, the validate step refuses an input
naming a version below the one the tag ships, so an explicit old pin breaks
the day you upgrade the ref (see [The Action](../README.md#the-action)). Before v1.5.0
an explicit pin outside a pull request was unaffected, which is how a stale
pin could sit unnoticed until the first pull request after the upgrade.
Since v1.5.0 any of the four version inputs below the tag's floor (conductor
1.5.0, dep-guard 0.24.0, vault-guard 1.16.0, intent-guard 1.14.0 at that
tag, at v1.6.0 and at v1.7.0) is refused on every event, so a pin below it
fails the first run of any kind.

**Pin the action ref to a full commit SHA** with the tag as a comment, for
example `uses: vaultcompasshq/conductor@<40-character SHA> # v1.0.0`. To
find the SHA for a tag, run
`git ls-remote https://github.com/vaultcompasshq/conductor refs/tags/v1.0.0 'refs/tags/v1.0.0^{}'`
or read it off the Releases page. Some tags are annotated (v1.0.0) and some
are lightweight (v1.4.0, v1.5.0, v1.6.0). For an annotated tag the command
prints two lines, and the commit to pin is the `^{}` one; the other is the
tag object. For a lightweight tag it prints one line, which is the commit.
A ref lookup such as `gh api .../git/ref/tags/v1.0.0` returns the tag
object's SHA for an annotated tag, which is not the commit to pin.

**Dependabot or Renovate bumping that SHA changes the action ref only.** It
does not touch a `dep-guard-version`, `vault-guard-version`,
`intent-guard-version` or `conductor-version` you set by hand, so such a pin
must be raised or removed by hand in the same pull request, or that pull
request is refused by the rule above.

**An action-only tag moves the tag while the npm package stays.** The
CHANGELOG marks these as "An action-only release" and says which
`conductor-version` default stays. `@vaultcompass/conductor` does not change
on those, so `conductor-version` need not change either; the gate defaults
may.

Defaults per tag, taken only from CHANGELOG.md entries that state them. A
tag with no row here has an entry that does not state its defaults; read
`action.yml` at that tag.

| Action tag | Kind | `conductor-version` default | Gate defaults the entry says moved |
| --- | --- | --- | --- |
| v1.7.0 | package | 1.7.0 | none (gate defaults unchanged: dep-guard 0.24.0, vault-guard 1.17.0, intent-guard 1.15.0). What to do: [Upgrading to v1.7.0](#upgrading-to-v170) |
| v1.6.0 | package | 1.6.0 | vault-guard 1.17.0 (from 1.16.0), intent-guard 1.15.0 (from 1.14.0); dep-guard 0.24.0 unchanged. What to do: [Upgrading to v1.6.0](#upgrading-to-v160) |
| v1.5.0 | package | 1.5.0 | dep-guard 0.24.0 (from 0.23.1), vault-guard 1.16.0 (from 1.15.4), intent-guard 1.14.0 (from 1.13.1). What to do: [Upgrading to v1.5.0](#upgrading-to-v150) |
| v1.4.0 | package | 1.4.0 | none (gate defaults unchanged: dep-guard 0.23.1, vault-guard 1.15.4, intent-guard 1.13.1). What to do: [Upgrading to v1.4.0](#upgrading-to-v140) |
| v1.3.1 | package | 1.3.1 | dep-guard 0.23.1 (from 0.23.0), vault-guard 1.15.4 (from 1.15.3), intent-guard 1.13.1 (from 1.13.0). What to do: [Upgrading to v1.3.1](#upgrading-to-v131) |
| v1.3.0 | package | 1.3.0 | none (gate defaults unchanged: dep-guard 0.23.0, vault-guard 1.15.3, intent-guard 1.13.0). What to do: [Upgrading to v1.3.0](#upgrading-to-v130) |
| v1.2.3 | package | 1.2.3 | dep-guard 0.23.0 (from 0.22.1), vault-guard 1.15.3 (from 1.15.2), intent-guard 1.13.0 (from 1.11.0). What to do: [Upgrading to v1.2.3](#upgrading-to-v123) |
| v1.2.2 | package | 1.2.2 | vault-guard 1.15.2 (from 1.15.0); dep-guard 0.22.1 and intent-guard 1.11.0 unchanged. What to do: [Upgrading to v1.2.2](#upgrading-to-v122) |
| v1.2.1 | package | 1.2.1 | none (gate defaults unchanged: dep-guard 0.22.1, vault-guard 1.15.0, intent-guard 1.11.0) |
| v1.2.0 | package | 1.2.0 | none (gate defaults unchanged: dep-guard 0.22.1, vault-guard 1.15.0, intent-guard 1.11.0) |
| v1.1.0 | package | 1.1.0 | none (gate defaults unchanged: dep-guard 0.22.1, vault-guard 1.15.0, intent-guard 1.11.0) |
| v1.0.0 | package | 1.0.0 | dep-guard 0.22.1 (from 0.21.0), vault-guard 1.15.0 (from 1.13.6), intent-guard 1.11.0 (from 1.10.6) |
| v0.19.2 | package | 0.19.2 | dep-guard 0.21.0 (from 0.20.1), vault-guard 1.13.6 (from 1.13.5) |
| v0.19.1 | package | 0.19.1 | vault-guard 1.13.5 (from 1.13.4) |
| v0.19.0 | package | 0.19.0 | dep-guard 0.20.1 (from 0.20.0), vault-guard 1.13.4 (from 1.13.3) |
| v0.18.1 | package | 0.18.1 | dep-guard 0.20.0 (from 0.18.2), vault-guard 1.13.3 (from 1.13.1), intent-guard 1.10.6 (from 1.10.4) |
| v0.18.0 | package | 0.18.0 | dep-guard 0.18.2 (from 0.18.1) |
| v0.17.0 | package | 0.17.0 | dep-guard 0.18.1 (from 0.18.0), vault-guard 1.13.1 (from 1.13.0), intent-guard 1.10.4 (from 1.10.3) |
| v0.16.0 | package | 0.16.0 | dep-guard 0.18.0 (from 0.17.0), vault-guard 1.13.0 (from 1.12.1), intent-guard 1.10.3 (from 1.10.2) |
| v0.15.0 | package | 0.15.0 | dep-guard 0.17.0 (from 0.16.1), intent-guard 1.10.2 (from 1.10.1) |
| v0.14.0 | package | 0.14.0 | none (gate defaults unchanged) |
| v0.13.2 | package | 0.13.2 | none (gate defaults unchanged) |
| v0.13.1 | action-only | 0.13.0 | dep-guard 0.16.1 (from 0.15.0) |
| v0.13.0 | package | 0.13.0 | none (gate defaults unchanged) |
| v0.12.0 | package | 0.12.0 | vault-guard 1.12.1 (from 1.12.0), intent-guard 1.10.1 (from 1.10.0) |
| v0.11.1 | action-only | 0.11.0 | dep-guard 0.15.0 (from 0.14.0), vault-guard 1.12.0 (from 1.11.0) |
| v0.11.0 | package | 0.11.0 | dep-guard 0.14.0, intent-guard 1.10.0 |
| v0.10.0 | package | 0.10.0 | dep-guard 0.13.0, vault-guard 1.11.0 |
| v0.8.2 | action-only | 0.8.1 | dep-guard 0.11.1 (from 0.10.1) |
| v0.8.1 | package | 0.8.1 | dep-guard 0.10.1, vault-guard 1.9.1, intent-guard 1.8.1 |
| v0.8.0 | package | 0.8.0 | dep-guard 0.10.0, vault-guard 1.9.0, intent-guard 1.8.0 |
| v0.7.0 | package | 0.7.0 | none |
| v0.6.0 | package | 0.6.0 | dep-guard 0.9.0 (from 0.8.0), intent-guard 1.7.0 (from 1.6.0) |
| v0.5.1 | action-only | 0.5.0 | dep-guard 0.8.0 (from 0.7.0), intent-guard 1.6.0 (from 1.5.2) |
| v0.4.4 | action-only | 0.4.0 | dep-guard 0.7.0 (from 0.6.0), vault-guard 1.8.0 (from 1.7.0) |
| v0.4.3 | action-only | 0.4.0 | intent-guard 1.5.2 (from 1.4.0) |

## Upgrading to v1.7.0

Three things can need action. CHANGELOG.md, section 1.7.0, has the detail.

- **A hook that checks nothing.** Up to 1.6.0, `conductor init --hook`
  installed the pre-commit hook even when `.guardrails.yaml` ran no gate at
  commit, for example because no gate was installed yet. Such a hook lets
  every commit through, and upgrading does not remove it. Run
  `conductor init --hook` again in each repository that has a hook: when no
  gate runs at commit it now exits 2 and says so. Then install the gates and
  set `enabled: true` for them in `.guardrails.yaml`, or run
  `conductor init --revert` to remove the hook. Do them in that order: when
  `.guardrails/manifest.json` is gone, `--revert` alone refuses, and the
  `--hook` run puts back the record it needs, for a hook nobody edited. Look
  at the file in each linked work tree yourself: the hook serves them all,
  and init reads only the one it runs in.
- **Scripts that run `conductor init --hook`.** A script that runs it on a
  machine with no gate installed exited 0 and now exits 2. Install the gates
  first, or drop `--hook`. `conductor init --hook --adopt` also exits 2 now
  when the policy does not have every gate in that hook enabled, enforced and
  at stage `commit`.
- **The version pins.** On a pull request a `conductor-version` below 1.7.0
  is refused by the backward-pin rule: remove the input, or raise it to at
  least the default, in the same pull request that moves the action ref. The
  gate defaults and the floors that hold on every event do not move.

## Upgrading to v1.6.0

Four things can need action. CHANGELOG.md, section 1.6.0, has the detail.

- **A workflow that tests the Action's `verdict` output for an empty
  string.** When the Action refuses an input, cannot install, cannot fetch
  the base branch or refuses the checkout, `verdict` is now
  `could-not-run`, where it was empty. A workflow that read an empty value
  as "it could not run" has to test for `could-not-run` as well: the output
  is still empty on a few runs, which the CHANGELOG lists. The step fails
  on every such run, as before.
- **The version pins.** On a pull request a `conductor-version` below 1.6.0,
  a `vault-guard-version` below 1.17.0 or an `intent-guard-version` below
  1.15.0 is refused by the backward-pin rule: remove the input, or raise it
  to at least the default, in the same pull request that moves the action
  ref. The floors that hold on every event do not move (conductor 1.5.0,
  dep-guard 0.24.0, vault-guard 1.16.0, intent-guard 1.14.0).
- **What the newer gates change.** Each gate's own CHANGELOG has the full
  list; these are the parts a conductor run can show.
  - vault-guard 1.17.0 can newly block. Eight rules that find a key by its
    name now also read an assignment that carries a type, such as
    `const API_KEY: &str = "..."`. In the other direction, a value that says
    in words that it is not a credential is reported at `low` instead of
    `high` under `api-key-generic` and `secret-generic`, so at the default
    threshold it no longer blocks.
  - intent-guard 1.15.0 can stop blocking. A critical constraint or an
    `out_of_scope` item that matched only by one loosely contained word of
    a longer rule is now a possible match, reported and not blocking.
    Nothing new blocks. If you rely on such a rule, put the path in
    `protected_paths` in the contract. intent-guard's own CHANGELOG lists
    example rules that stop blocking.
- **The pre-commit hook.** Re-run `conductor init --hook` from the main
  checkout of each repository that has one, to get the hook of this
  release: its last line on exit 2 no longer says that nothing was checked
  when another gate ran. A hook somebody edited is refused, as before.
  Until you re-run it, an existing hook blocks what it did and prints the
  old line. If you joined conductor to a hook of your own by the advice
  `conductor init --hook` printed before this release, check that hook: a
  semicolon there lets a commit through that your own check failed on.
  [Commands](commands.md) has the corrected forms.

## Upgrading to v1.5.0

Five things can need action. CHANGELOG.md, section 1.5.0, has the detail.

- **The gate pins, on every event.** All three defaults move: dep-guard
  0.24.0, vault-guard 1.16.0 and intent-guard 1.14.0. A `dep-guard-version`
  below 0.24.0, a `vault-guard-version` below 1.16.0 or an
  `intent-guard-version` below 1.14.0 is now refused by the validate step
  on push, schedule and merge-queue runs as well as on pull requests: an
  older gate would run without the checks this tag relies on. Remove the
  input, or raise it to at least the default, in the same change that moves
  the action ref. This is new: before v1.5.0 an older gate pin was refused
  on a pull request only.
- **The conductor pin, on every event.** `conductor-version` has a floor of
  1.5.0. A `conductor-version` below 1.5.0 is now refused by the validate
  step on push, schedule and merge-queue runs as well as on pull requests:
  an older umbrella would run without the checks this tag relies on. Remove
  the input, or raise it to at least the default. A plain `conductor run`
  outside the Action is not affected, and neither is a workflow that stays
  on an older action tag.
- **What the newer gates change.** Each gate's own CHANGELOG has the full
  list; these are the parts a conductor run can show.
  - All three accept fewer names for a base: a full ref name, a full
    commit id, a short name that is one branch and that no tag has, and
    `HEAD`. On a pull request the Action hands conductor a full commit id,
    so a workflow with no `trust-base` input needs no change. A
    `trust-base` input on a push run, or a `--trust-base` given to
    `conductor run` by hand, that is a bare tag name, a shortened commit id
    or `FETCH_HEAD` is refused by the gates, which are then could-not-run
    (exit 2): pass `refs/remotes/origin/<base branch>` or a full commit
    id.
  - dep-guard 0.24.0 reports a git or url source written in a manifest
    under a new rule id, `non-registry-source`, instead of
    `lockfile-tamper`. Baseline entries already accepted carry over; a
    filter or dashboard keyed on the rule id has to add the new one, and in
    code scanning the old alerts for these sources close and new ones open
    once.
  - vault-guard 1.16.0 is a security release. A baseline entry applies
    only while the whole source line of its finding is unchanged, so the
    secrets gate can report again a finding a baseline accepted. Rewrite
    the baseline with `vault-guard baseline --write` and, for pull-request
    runs, merge it to the base branch.
  - intent-guard 1.14.0 no longer judges a project that is a submodule
    from the outer repository's pull requests; run it in the submodule's
    own repository. The contract schema is unchanged.
- **The checkout and the working directory.** The Action's fetch step fails
  when the checked-out commit does not contain the pull request's head
  commit, as with the default checkout on `pull_request_target` or with
  `ref: main`: check out the pull request's merge or head commit. And
  `conductor run`, `conductor init` and the fetch step exit 2, with the
  path, when a directory of ordinary files that git could read as a
  repository sits at or above the directory they run in and below the
  nearest `.git`. A run from the root of a checkout, on `pull_request`
  with the default checkout, is not affected.
- **The pre-commit hook.** Re-run `conductor init --hook` from the main
  checkout of each repository that has one, to get the hook of this
  release: its git call that finds the repository root now carries
  `-c safe.bareRepository=explicit`. A hook somebody edited is refused, as
  before. Until you re-run it, an existing hook keeps working as it did.

## Upgrading to v1.4.0

One thing can need action: anything that reads the pull request comment or
the step summary by position. CHANGELOG.md, section 1.4.0, has the detail.

- **What changed.** The pull request comment and the step summary open with
  a short summary: a heading with the verdict in words, one row per gate,
  what to do for each gate that blocked, and the limits of the run. The
  text they carried before follows it unchanged. `conductor run` is
  unchanged: the text report, the SARIF log, the JSON output, the exit
  codes, the verdict token and the Action's `verdict` output are byte for
  byte what 1.3.1 wrote. No gate default moves (dep-guard 0.23.1,
  vault-guard 1.15.4, intent-guard 1.13.1).
- **If anything reads the comment or the step summary by position.** The
  hidden marker is still the first line of the comment body, and the
  `conductor verdict: <token>` line is still there, but it is no longer
  the fourth line: it is now two lines under the `### Conductor report`
  heading, below the summary, so its line number depends on the summary's
  length. On the step summary the gates step no longer starts with
  `conductor verdict:`; the summary and one blank line come first. Match
  the line, not its position. The Action's `verdict` output is the
  stable way to read the verdict.
- **A line that says `Summary not shown: <reason>`.** The report had
  something this version does not recognise (a note or fact a newer gate
  writes, for example) or did not add up, so only the full report is
  given. The report is complete and the verdict is unaffected. A pull
  request can cause this on its own in narrow cases, through a file or
  directory name, or a proposed control change long enough to put the
  summary over its size limit; that never changes the verdict or the
  report either.
- **The conductor pin.** On a pull request a `conductor-version` of 1.3.1
  or lower is refused by the backward-pin rule: remove the input, or raise
  it to at least the default, in the same pull request that moves the
  action ref. With the default or a forward pin there is nothing else to
  do. The pre-commit hook is unchanged from 1.2.3; there is no need to
  re-run `conductor init --hook`.

## Upgrading to v1.3.1

Two things can need action. CHANGELOG.md, section 1.3.1, has the detail.

- **The gate pins.** All three defaults move: dep-guard 0.23.1,
  vault-guard 1.15.4 and intent-guard 1.13.1. On a pull request a
  `dep-guard-version` of 0.23.0 or lower, a `vault-guard-version` of 1.15.3
  or lower, an `intent-guard-version` of 1.13.0 or lower, or a
  `conductor-version` of 1.3.0 or lower, is refused by the backward-pin
  rule: remove the input, or raise it to at least the default, in the same
  pull request that moves the action ref. conductor itself changes nothing
  else: no flag, rule id, exit code or output text. The pre-commit hook is
  unchanged from 1.2.3; there is no need to re-run `conductor init --hook`.
- **What the newer gates change.**
  - vault-guard 1.15.4 is a security patch, so a repository can see new
    findings. A private key folded narrower than 40 columns and written as
    quoted string lines, behind a `#` or `//` comment leader, or with a
    trailing ` +` continuation, was declined as documentation by 1.15.3 and
    is now reported (vault-guard issue 304); explicit-parameter EC keys were
    hit hardest. So the secrets gate can newly block on such a key. No exit
    status, JSON key or config key changes. The vault-guard CHANGELOG lists
    the shapes it still misses.
  - intent-guard 1.13.1 changes nothing that blocks. A config file refused
    for unknown keys now gets one message naming every unknown key and the
    fix (still exit 2), and a config file that sets
    `drift.hard_block_on_critical_constraints` gets one deprecation notice on
    stderr, once per file per run. The key never had an effect and is
    removed in 2.0; delete it to silence the notice.
  - dep-guard 0.23.1 changes messages only: the `pypi-names-not-checked`
    note and the `names:` line now say that only offline name checks ran
    when online checks were off, and a finding on an npm alias quotes the
    alias's dependency key only when it is shaped like an npm package name.
    No finding, severity, fingerprint, exit code or rule id changes, and no
    baseline needs regenerating; a consumer that parses those messages sees
    the new wording.

## Upgrading to v1.3.0

Nothing is required. CHANGELOG.md, section 1.3.0, has the detail.

- **The conductor pin.** The gate defaults do not move. On a pull request
  a `conductor-version` of 1.2.3 or lower is refused by the backward-pin
  rule: remove the input, or raise it to at least the default, in the same
  pull request that moves the action ref. The pre-commit hook is unchanged
  from 1.2.3; there is no need to re-run `conductor init --hook`.
- **Text you may parse.** The gate lines are unchanged. When the
  vulnerabilities gate was handed lockfiles while part of the repository's
  dependencies was not handed to it, the text report has one new line,
  directly after its count line (`conductor run: N gate(s), M finding(s)`):
  `not-covered: vulnerabilities (osv-scanner): Python (no lockfile), Gradle (no lockfile)`.
  The gate's section gains the same list under its header,
  `  not covered: Python (no lockfile), Gradle (no lockfile)`, and the job
  log line for that gate ends `; not covered: ` and the list. The
  ecosystem names and the three reasons (`no lockfile`,
  `unreadable lockfile`, `requirements not pinned`) are closed sets. The
  one-line summary of a clean run can carry a new sentence,
  `Not covered by vulnerabilities (osv-scanner): ...`, and the gate's SARIF
  run a new property, `properties.notCovered`, a list of
  `{ ecosystem, reasons }`. Rule ids, exit codes, blocking counts, the
  verdict token and the wording of `conductor/manifests-not-handed` and
  `conductor/requirements-not-scanned` are unchanged. If you read the
  report line by line and stop at the count line, nothing changes for you.
- **An older Action with this conductor.** An Action of 1.2.3 or earlier
  that installs this conductor (an explicit `conductor-version` above its
  default) stops reading the report at the count line, so it ignores the
  not-covered line: its step summary and pull request comment keep every
  gate row, finding and next-step line, and show no coverage line. Move the
  action ref with the conductor version to see it.
- **A gate run from PATH says so.** Outside a pull request, when the
  repository has a `node_modules/.bin` but no copy of dep-guard,
  vault-guard or intent-guard in it, conductor runs the copy on `PATH`, as
  before, and now says so with the `conductor/path-fallback` note (issue
  185): a note line under that gate's section header,
  `  note conductor/path-fallback: dep-guard 0.11.1 ran from PATH: it is not in node_modules/.bin/dep-guard, where conductor looks first. ...`,
  a sentence in the one-line report of a clean run
  (`Ran from PATH, not from node_modules/.bin where conductor looks first: dependencies (dep-guard 0.11.1).`),
  a SARIF tool execution notification, and a job log line that alone names
  the absolute path that ran. The head block, the gate lines, rule ids,
  exit codes and blocking counts are unchanged, and an Action of 1.2.3 or
  earlier reads the report as before. See
  [conductor/path-fallback](rule-ids.md#conductorpath-fallback).

## Upgrading to v1.2.3

Four things can need action. CHANGELOG.md, section 1.2.3, has the detail.

- **The gate pins.** All three defaults move: dep-guard 0.23.0,
  vault-guard 1.15.3 and intent-guard 1.13.0. On a pull request a
  `dep-guard-version` of 0.22.1 or 0.22.2, a `vault-guard-version` of
  1.15.2, an `intent-guard-version` of 1.11.0 or 1.12.0, or a
  `conductor-version` of 1.2.2 or lower, is refused by the backward-pin
  rule: remove the input, or raise it to at least the default, in the same
  pull request that moves the action ref.
- **What the newer gates block.** vault-guard 1.15.3 can newly block an EC
  private key written with explicit curve parameters and folded narrower
  than 40 columns. intent-guard 1.12.0 can newly block a change to a
  dependency file it did not report before, when the contract sets
  `allow_new_dependencies: false`. intent-guard 1.13.0 stops blocking a
  constraint whose `source` is `continue-rules` or `kiro-steering`: if a
  contract lists one by hand and you rely on it to block, re-record it as
  `user-stated` or promote it with `intent-guard correct --promote`.
  dep-guard 0.23.0 moves no verdict. No baseline of any gate needs
  regenerating.
- **The pre-commit hook.** Re-run `conductor init --hook` from the main
  checkout of each repository that has one, to get the hook of this
  release. An unedited hook written by 1.0.0, 1.1.0, 1.2.0, 1.2.1 or 1.2.2
  is recognised and updated in place; a hook somebody edited is refused,
  as before. Until you re-run it, an existing 1.2.2 hook keeps working as
  it did: group write on the paths it recorded was judged once, by init,
  and is not tested again at commit. After the re-run, a recorded path or a
  directory the hook puts on PATH that has become writable by a group other
  than wheel or admin (macOS) or your private group (Linux) is not used:
  the hook says which and why on stderr and looks conductor up on PATH,
  and blocks the commit with exit 1 when there is none. A checkout
  `node_modules/.bin` or a recorded install whose path holds a colon is not
  put on PATH either; move the checkout to a path with no colon.
  `conductor init --hook --json` can now carry `hookRuntime.privateGid`.
  See the [adopter runbook](adopter-runbook.md).
- **Text you may parse.** Three hook sentences on stderr changed or are
  new: the refusal of a recorded path now ends "or is writable by a group
  that admits other accounts", and two sentences say that a checkout
  `node_modules/.bin`, or the install recorded at init, holds a ':' and is
  not put on PATH. A dep-guard typosquat finding's message has new
  sentences about arriving only through the lockfile and about weekly
  downloads. Rule ids, exit codes, the verdict token and the report line
  shapes are unchanged.

## Upgrading to v1.2.2

Three things can need action. CHANGELOG.md, section 1.2.2, has the detail.

- **The vault-guard pin.** The default moves to vault-guard 1.15.2, a
  security fix that can newly block a folded private key whose body spelled
  a placeholder marker; it stops blocking nothing, and the baseline format
  is unchanged, so no re-baseline is needed. On a pull request a
  `vault-guard-version` of 1.15.0 or 1.15.1, or a `conductor-version` of
  1.2.1 or lower, is refused by the backward-pin rule: remove the input, or
  raise it to at least the default, in the same pull request that moves the
  action ref.
- **The pre-commit hook.** Re-run `conductor init --hook` from the main
  checkout of each repository that has one, to get the hook and the init
  rule of this release. An unedited hook written by 1.0.0, 1.1.0, 1.2.0 or
  1.2.1 is recognised and updated in place; a hook somebody edited is
  refused, as before. Until you re-run it, an existing 1.2.1 hook keeps
  working as it did: it uses the paths it recorded, which init never
  checked for group write, and still accepts a directory it puts on PATH
  that is writable by everyone with the sticky bit. After
  the re-run, a node sitting directly in a shared sticky directory such as
  `/tmp`, or a node, entry or install under a directory owned by another
  account or writable by a shared group, is not recorded: init says which
  directory and why (with `chmod go-w <dir>` when you own it), exits 0, and
  the hook looks conductor up in `node_modules/.bin` and on PATH. If neither
  has it, a commit is blocked with exit 1, and an enforced gate it cannot
  find is reported `binary-missing` (exit 2), so put conductor and the
  gates on the PATH of the shell that commits, or make them
  devDependencies.
  `conductor init --json` can now carry `hookRuntime.binRefused` or
  `hookRuntime.binUnreadable`. See the
  [adopter runbook](adopter-runbook.md).
- **Text you may parse.** A backtick in a `finding: BLOCKING` line (the text
  report's head block, the job log, the step summary, the pull request
  comment) prints as `'`, not `\u0060`. The `conductor/manifests-not-handed`
  note, and the list at the end of `conductor/nothing-to-scan`, have new
  wording that names each file under its kind. The pull request comment no
  longer shows the `control-changes:` pointer line; the text report file
  still has it. Rule ids, exit codes and the verdict token are unchanged;
  in the SARIF log only the message of the `conductor/nothing-to-scan`
  notification changes.

## Upgrading to v1.0.0: vault-guard baselines

v1.0.0 moves the default secrets gate from vault-guard 1.13.6 to 1.15.0,
which changes what a committed vault-guard baseline holds: content
fingerprints are `vg-fp-v3` (since 1.14.0) and the `file_digest` of a
marker-only entry is `vg-fd-v2` (since 1.15.0). 1.15.0 still matches a
baseline written by an older vault-guard, and says it is outdated. Do not
regenerate the baseline (`vault-guard baseline --write`) until every runner
that reads it is on vault-guard 1.15.0: the Action, through this tag, and
also any pre-commit hook, laptop or separate vault-guard workflow. A 1.14.x
scanner cannot match the new file digests and a 1.13.x one cannot match
either new form, so those findings come back on the runners still on them.
vault-guard's own CHANGELOG has the detail, including when a secret should
be rotated rather than only re-baselined.

## Upgrading from 0.x to 1.x

1.0.0 followed 0.19.2 and added no compatibility promise of its own
(CHANGELOG.md, section 1.0.0). From any 0.x release, this is what can need
action on the way to the current 1.x; each 1.x section above has the
detail for its own release.

- **Move the action ref, and drop or raise the version inputs in the same
  pull request.** On a pull request the Action refuses a
  `conductor-version` below the one its tag ships, and every 0.x version is
  below 1.0.0; the same rule applies to `dep-guard-version`,
  `vault-guard-version` and `intent-guard-version` against the defaults in
  the table above. Leaving all four unset is the recommended shape. A
  devDependency on a gate shadows the Action's install on a push run, and a
  version other than the pin is could-not-run (`version-skew`, exit 2), so
  move or remove it with the ref.
- **vault-guard baselines.** Do not regenerate a baseline until every
  runner that reads it is on vault-guard 1.15.0 or later; see
  [Upgrading to v1.0.0: vault-guard baselines](#upgrading-to-v100-vault-guard-baselines).
- **The pre-commit hook.** Re-run `conductor init --hook` from the main
  checkout. A hook a 0.x init wrote carries conductor's marker; with the
  manifest that init wrote still at `.guardrails/manifest.json` and the
  hook unedited, it is replaced in place. Without that manifest (a
  `git clean` removes `.guardrails/`), init cannot tell a 0.x hook from an
  edited one and refuses it (`changed-since-init`); check that it holds
  nothing of yours, then run `conductor init --hook --force`.
- **Scripts around `conductor init --hook`.** Since 1.0.0 a refused hook
  still writes `.guardrails.yaml` and the manifest, and exits 2. A script
  that read exit 2 as "nothing was written" should read `hookRefused` in
  the `--json` output.
- **Scripts that read the SARIF log.** Since 1.0.0 a gate that ran and
  failed has a run of its own with `invocations[0].executionSuccessful:
  false` (issue 104). Count completed gates by that field, not by runs.
- **Scripts that read the text report.** On a pull-request run the head
  block ends with a `control-changes:` line (1.0.0). Lines 1 and 2 are
  still the version and the verdict token.
- **A repository that already runs gitleaks, osv-scanner or vault-guard on
  its own.** The [adopter runbook](adopter-runbook.md) says which config
  files carry over unchanged and when to retire the old workflow.

## Going back to a 0.x release

To go back, move the action ref to the last 0.x tag you ran (a full commit
SHA, as above), and in the same pull request remove any `*-version` input you
set, or lower it to what that tag ships (the table above). Move the
`@vaultcompass/conductor` devDependency back to that version too, if you
have one. The backward-pin refusal does not stop this: it compares an input
with the constants of the action tag the workflow names, so an old tag
accepts its own versions. What is refused on a pull request is the other
mix, the 1.0.0 tag with a `conductor-version`, `dep-guard-version`,
`vault-guard-version` or `intent-guard-version` below the defaults it ships.
One thing does not go back cleanly: a vault-guard baseline regenerated at
1.14.0 or later holds the new digests, and an older vault-guard cannot match
them, so those findings come back; see [Upgrading to v1.0.0: vault-guard baselines](#upgrading-to-v100-vault-guard-baselines).

## When your package manager holds back new releases

If your package manager refuses packages younger than a minimum age (pnpm's
`minimumReleaseAge` of 7 days, for example), a gate version published this
week cannot be installed locally until it is old enough. Wait. Do not add an
exclusion for the guardrail packages. The action installs its gates itself
under the runner temp, not through your package manager, so the action ref
can move first. A devDependency on conductor can follow when it is old
enough. A devDependency on a gate (dep-guard, vault-guard or intent-guard)
is different: on a push run it shadows the action's pin, and a version that
differs from the pin is could-not-run (`version-skew`, exit 2). Remove that
devDependency, or hold the action ref, until the gate is old enough. Do not
regenerate a vault-guard baseline until the hook and CI run the same
vault-guard version; see [Upgrading to v1.0.0: vault-guard baselines](#upgrading-to-v100-vault-guard-baselines).

## Chaining conductor into an existing pre-commit hook

`conductor init --hook` writes a pre-commit hook only where there is none,
or where the one there is conductor's own. What it does with a hook that is
already there:

- **A hook it did not write** (a `.git/hooks/pre-commit` script, the
  `pre-commit` file in a `core.hooksPath` directory inside the repository
  such as `.githooks/`, or husky's tracked `.husky/pre-commit` that runs
  lint-staged): refused as `foreign-hook`. Init never edits or appends to
  it. It still writes `.guardrails.yaml` (when there is none yet) and the
  manifest, prints what it refused, and exits 2.
- **lefthook and the pre-commit framework**: refused, with the stanza to
  add to their own config file. **simple-git-hooks and yorkie**: refused,
  naming the package.json entry to add; `--force` does not override this.
- **husky with no hook yet**: init writes the tracked `.husky/pre-commit`,
  not the dispatcher git runs. On a fresh clone it says husky's install
  still has to run. husky before version 5 never runs that file.
  Where `core.hooksPath` is not set and package.json declares one, init still
  writes the file, and says that nothing runs it and what to do; when it
  cannot tell the version from package.json it says that.
- **A `core.hooksPath` outside the repository** (a global hooks
  directory): refused as `hooks-path-outside-repository`.

To chain conductor into a `sh` hook you keep, leave your own lines as they
are and put them in parentheses, with the `(` below the `#!` line and below
any line that sources `husky.sh` or sets `PATH`. Then add conductor as the
last line, directly below the `)`:

```sh
#!/bin/sh
(
npm test   # your own lines, unchanged
)
[ $? -eq 0 ] && conductor run --staged --stage commit || exit $?
```

Last, so it sees what your lines stage. An early `exit 0` guard between the
parentheses, such as one that skips the hook in CI, now skips your own lines
only, and conductor still runs. In a one-line entry
(simple-git-hooks, yorkie), join `conductor run --staged --stage commit` on
the end with `&&` instead, unless the entry uses `exec`, `exit` or `set -e`.
[Commands](commands.md) has an example of each, that one included, under
"Adding conductor to a hook you already have".

conductor exits 0 when nothing blocked, 1 when an enforced gate blocked,
and 2 when an enforced gate could not run or conductor itself could not
(a usage error, a policy file that does not parse); any non-zero exit
should stop the commit. What that line does not get: a hook init writes under
`.git/hooks` records the node and conductor that ran init and uses them
when the checkout has no `node_modules/.bin/conductor` of its own, while a
line you add runs whatever `conductor` the PATH of the shell running git
finds. If conductor is a devDependency, `pnpm exec conductor run --staged
--stage commit` runs the repository's own copy. `conductor init --revert`
removes only what init wrote, so it leaves a line you added by hand in
place; remove it yourself. The hook is optional: the CI check is the one
that holds for every clone.

## A required check matches by job name

Branch protection and rulesets match a required check by the job's check
name, `gates` in the README's recipes, never by the workflow's name.
Renaming the job, or splitting it into jobs with other names, leaves a
required `gates` check waiting on a check that never reports, until the
required-checks list is changed to match; that list is in the
repository's settings, not the workflow file. A job skipped by a
job-level `if:` reports Success and passes a required check. The README
section [Running the gates as an advisory check](../README.md#running-the-gates-as-an-advisory-check)
has both, under "Renaming the job changes what branch protection is
watching for" and "A skipped job passes a required check".

## A slow full-history secrets scan: `timeout-seconds`

Each gate has its own time limit: 120 seconds for dep-guard, vault-guard
and intent-guard, 600 for gitleaks and 300 for osv-scanner. The
`secrets-history` gate (gitleaks) scans `<base>..HEAD` on a pull request,
but every commit reachable from HEAD on a push, a schedule or a local run,
so that run's cost grows with the history. One adopter's full scan took
about 525 seconds on a repository of a few thousand commits, close to the
600-second default. A gate stopped at its limit is could-not-run
(`timed-out`), exit 2 when it is enforced, never a pass.

Raise the limit for that gate alone with `timeout-seconds` beside
`enforce`, a whole number of seconds from 10 to 21600:

```yaml
gates:
  secrets-history:
    product: gitleaks
    enabled: true
    stage: ci
    timeout-seconds: 1200
```

Not under `options`: there `timeout-seconds` is refused, and `timeout` is
gitleaks' own `--timeout`, not conductor's limit. On a pull request the
limit is read from the base branch's policy, so a pull request cannot
change its own. Measure the full scan once on the runner it runs on and
leave headroom. An older conductor rejects the key, so move the Action
first. See [The policy file](policy-file.md) and
[What a history scan costs](../README.md#what-a-history-scan-costs) in the
README.

## Upgrading intent-guard past its contract directory rename

intent-guard 1.3.0 moved its frozen contract from `.conductor/` to
`.intent-guard/`. Upgrade `@vaultcompass/conductor` alongside it, to 0.2.3
or later: 0.2.2 reads the old path, so with a newer intent-guard the intent
gate goes quiet instead of failing. Every release this page lists is well
past that; the warning matters only for a very old pin.
