# Rule ids conductor writes

Back to the [README](../README.md).

conductor scans nothing, so every id on this page is about the gates or
about the run, never about your code. A finding about your code always
carries the id of the gate that raised it (`vault-guard/anthropic`,
`intent-guard/budget.protected_paths` and so on); those ids belong to each
gate and are documented there.

The list here is `src/rule-ids.ts`, which holds every id the umbrella
writes itself: 30 in the `conductor/` namespace and 8 in the
`intent-guard/` namespace (statements the umbrella makes about the intent
gate, filed under that gate's name so a consumer filtering on
`intent-guard/` sees them). `tests/rule-ids.test.ts` holds that file to
every id literal under `src/`. The ids are frozen public surface: a value
never changes, and a new one is added rather than renamed.

## How to read an entry

Each id has a class, from `src/rule-ids.ts`:

- **finding**: a result the umbrella raises itself. In the SARIF log it is
  a result on the `conductor` run (the intent one is on the intent gate's
  run), severity critical, marked blocking.
- **diagnostic**: a note that never counts toward the exit code. Most are
  SARIF results at level note, with no location, on the `conductor` run,
  and print in the text report under the gate they are about as
  `! <id>: <message>`. Three exceptions: `conductor/nothing-to-scan` and
  `conductor/nothing-scanned` are written to the SARIF log as tool
  execution notifications instead; `intent-guard/warning` is a gate run
  note, written as a notification. Two more are gate run notes that print
  in the text report only, as `note <id>: <message>`, and are not in the
  SARIF log: `conductor/requirements-direct-only`, and
  `conductor/manifests-not-handed` (see their entries).
- **notification**: a SARIF tool execution notification on the
  `conductor` run (`invocations[0].toolExecutionNotifications`), never a
  result, so it raises no code-scanning alert. The level is `note` unless
  the entry says otherwise.

"Counts toward the exit code" uses the composition in `src/exit-codes.ts`:
exit 2 when an enforced gate could not run, else exit 1 when an enforced
gate blocked, else 0. A gate with `enforce: false` is left out of that
decision; it still runs and reports, and a `conductor/gate-not-enforced`
note says so. `--advisory` (the Action's `advisory: true`) turns exit 1
into exit 0 and leaves exit 2 alone. Exit codes and the verdict token are
in [docs/commands.md](commands.md).

## Findings

### conductor/gate-missing

- **Means:** an enabled gate's program was not found, or the gate's
  `command:` in `.guardrails.yaml` names a file the umbrella could not
  run.
- **Raised when:** the gate is could-not-run with reason `binary-missing`
  (the message lists every name that was tried) or
  `configured-command-missing` (the message names only that path). On a
  pull-request run `node_modules/.bin` is not searched, and the message
  says so.
- **Exit code:** yes. Exit 2 when the gate is enforced. With
  `enforce: false` it is still reported, and the exit code is not changed
  by it (checked: a missing osv-scanner under `enforce: false` exits 0
  with this finding and a `conductor/gate-not-enforced` note).
- **What to do:** install the gate where the run looks for it (the three
  family gates under the `@vaultcompass/` scope; gitleaks and osv-scanner
  from their own releases, see the README's careful path), point
  `command:` at a program that exists, or set `enabled: false` to switch
  the gate off on purpose.

### conductor/gate-output-unparseable

- **Means:** the gate ran, and the umbrella could not read its answer:
  output that is not valid JSON, a shape the umbrella does not know, or an
  error while normalizing it. The message says this is the umbrella being
  out of date with that gate, and that nothing was verified by the gate.
- **Raised when:** the gate is could-not-run with reason
  `unparseable-output`. The gate's own stderr, capped at 2000 characters,
  is carried in the message.
- **Exit code:** yes, exit 2 when the gate is enforced.
- **What to do:** run the gate version the umbrella was released with (the
  Action's `*-version` defaults; see [Upgrading](upgrading.md)), read the
  stderr in the message, and upgrade conductor if the gate is newer than
  it knows. If the versions already match, it is a bug: report it.

### conductor/gate-failed

- **Means:** the gate could not be run, or ran and did not complete, for
  any reason other than the two above. The message says nothing was
  verified by the gate and carries its stderr when there was any. Findings
  dep-guard printed before it exited 2 are listed under this one in the text
  report as partial results (no other gate and no other exit code); they are
  not in the SARIF log and count toward nothing.
- **Raised when:** the gate is could-not-run with one of these reasons
  (`CouldNotRunReason` in `src/gate-runner.ts`): `spawn-failed`,
  `preparation-failed` (for example the intent gate's contract could not
  be prepared, or git is older than 2.31 for the history gate on a
  pull-request run), `history-shallow` (a shallow checkout),
  `trust-base-unverified`, `gate-program-refused`,
  `gate-version-unsupported`, `version-skew`, `version-unverified`,
  `gate-error`, `report-missing`, `timed-out`, `lockfile-emptied` or
  `lockfile-emptied-unverified`.
- **Exit code:** yes, exit 2 when the gate is enforced. In some cases it
  is counted whatever `enforce` says, because the gate produced nothing for
  `enforce: false` to be a decision about. For example (not a full list;
  the source marks each such outcome `enforce: true`): a program the pull
  request controls (`gate-program-refused`), a version other than the Action's pin
  (`version-skew`, `version-unverified`), a version too old for
  pull-request mode or unreadable on such a run, git too old for the
  history gate on a pull-request run, or a shallow checkout on a run with
  a trust base.
- **What to do:** the reason and the fix are in the message. The common
  ones: `history-shallow` wants `fetch-depth: 0`; `timed-out` wants
  `timeout-seconds` raised beside `enforce` (on a pull request, on the base
  branch); `version-skew` wants the devDependency bumped to the Action's
  pin or removed.

### intent-guard/gate-blocked

- **Means:** the intent gate blocked for a reason that is neither a budget
  breach nor drift: no contract, an unfrozen contract, an unreadable one.
  intent-guard states those reasons only as prose, so the umbrella writes
  one finding per reason it recognises, and one carrying all the reasons
  when it recognises none and nothing else blocked.
- **Raised when:** intent-guard's own output has `status: blocked`. Most
  often a local `conductor run` with no `--base`, no contract, and a
  policy without `require-frozen: false` under the intent gate's
  `options` (checked: such a run reports `unenforced-findings (1)` with
  the intent gate at `enforce: false`). The policy `conductor init` writes
  sets `require-frozen: false` while no contract is frozen, so a fresh
  init raises no `intent-guard/gate-blocked`; the intent gate reports
  that it checked nothing instead (checked on conductor 1.2.0 with intent-guard 1.11.0).
- **Exit code:** yes, exit 1 when the intent gate is enforced. It has no
  fingerprint, because intent-guard mints none for this kind of block.
- **What to do:** write and freeze a contract (see
  [Intent at a pull request](intent-at-a-pull-request.md#writing-and-freezing-a-contract)),
  or set `require-frozen: false` under the intent gate's `options` so a
  missing contract is reported as "checked nothing" instead of blocking.

## Diagnostics

None of these counts toward the exit code.

### conductor/blocking-count-mismatch

- **Means:** dep-guard or vault-guard reported a number of blocking
  findings at its threshold, and the umbrella, rebuilding the per-finding
  flag from that threshold, counted a different number.
- **Raised when:** normalizing a dep-guard or vault-guard report. Every
  finding of that gate is then marked not blocking; the gate's own exit
  code still decides the run.
- **Exit code:** no. The gate's exit code still counts as usual.
- **What to do:** the gate's output shape has moved under this conductor.
  Run the gate version the Action pins, or upgrade conductor, and report
  it if the versions match.

### conductor/blocking-threshold-unknown

- **Means:** dep-guard or vault-guard did not report the threshold it
  gated on, so the umbrella marks no finding of that gate blocking.
- **Raised when:** normalizing a report with no threshold in it.
- **Exit code:** no. The gate's exit code still decides the run.
- **What to do:** as for the mismatch above: a gate and umbrella out of
  step. Match the versions.

### conductor/nothing-to-scan

- **Means:** the vulnerabilities gate (osv-scanner) had no lockfile to
  read, so its clean verdict is clean because there was nothing to read,
  not because a scan found nothing.
- **Raised when:** no tracked file matched a lockfile name osv-scanner is
  handed (or every candidate was a requirements file that failed the pin
  check), in which case osv-scanner is not started; or osv-scanner itself
  exited with its own "nothing to scan" code. Written as a notification in
  the SARIF log.
- **Exit code:** no. It also makes the verdict token `nothing-checked`
  when no other gate checked anything.
- **What to do:** commit a lockfile, pin a requirements file with `==`, or
  switch the gate off if the repository has no dependencies for it.

### conductor/lockfiles-empty

- **Means:** osv-scanner was handed lockfiles and read no packages from
  them (all of them, or some of them while it read others).
- **Raised when:** osv-scanner's own "nothing to scan" exit after it was
  handed files, or its per-file count line on stderr says 0 packages for a
  file while others had packages.
- **Exit code:** no.
- **What to do:** look at the named lockfile's diff. A lockfile emptied in
  a change hides every advisory it carried.

### conductor/nothing-scanned

- **Means:** a dep-guard or vault-guard run that exited clean with no
  finding examined nothing.
- **Raised when:** on a `--staged` run git reports nothing staged, or
  vault-guard reports 0 files scanned. Not raised for a dep-guard run with
  a deny list in force, since dep-guard checks that list on every run.
  Written as a notification in the SARIF log.
- **Exit code:** no.
- **What to do:** usually nothing: a commit hook run with nothing staged.
  If you expected files to be scanned, check what was staged.

### conductor/lockfile-no-longer-scanned

- **Means:** a lockfile tracked on the base branch is not in this pull
  request (deleted, moved, or renamed to a name that is not matched), so
  neither run scans it.
- **Raised when:** a vulnerabilities gate run with a trust base.
- **Exit code:** no. Whether the removal itself blocks is decided
  separately (the emptied-lockfile check, which can make the gate
  could-not-run).
- **What to do:** confirm the removal in the diff is intended.

### conductor/manifests-not-handed

- **Means:** the repository tracks files the vulnerabilities gate was not
  handed, so its verdict does not cover them. osv-scanner is handed
  lockfiles only, and the note names each file under what kind of file it
  is: manifests, whose dependencies it sees only through a lockfile
  (`pyproject.toml`, `mix.exs`, a `package.json` with no JavaScript
  lockfile above it); lockfiles in a format it cannot read (`go.sum`,
  `Podfile.lock`, `deno.lock`, `Gopkg.lock`); requirements files that
  failed the pin check; container files, which can name base images (a
  `Dockerfile`, a compose file); and workflow files, which can pin actions.
  Not a scanning failure: nothing in the run was set to scan these. At most
  12 files are listed. For example:
  `Tracked files not handed to osv-scanner, which is handed lockfiles only, so its verdict does not cover them: workflow files, which can pin actions (.github/workflows/gates.yml).`
- **Raised when:** a vulnerabilities gate run that was handed at least one
  lockfile. A gate run note: it prints in the text report under the gate
  and is not in the SARIF log. With no lockfile handed, the same list is
  added to the `conductor/nothing-to-scan` message instead.
- **Exit code:** no.
- **Also shown as a not-covered line:** the manifests, unreadable
  lockfiles and requirements files on this list, minus any a handed
  lockfile of their own ecosystem covers, are named by ecosystem, each with
  why, on a line of their own directly under the text report's count line,
  `not-covered: vulnerabilities (osv-scanner): Python (no lockfile), Gradle
  (no lockfile)`, and under the gate's section header; the step summary and
  the pull request comment show that line under the gate rows, the job log
  line ends `; not covered: ` and the same list, and the gate's SARIF run
  carries it as `properties.notCovered`. The gate's own line is unchanged.
  Container and workflow files stay in this note only.
- **What to do:** decide whether those files need scanning by another
  tool. The gate does not read them.

### conductor/option-overridden

- **Means:** `options.no-resolve` in `.guardrails.yaml` was not passed to
  osv-scanner, because requirements files are always scanned with
  `--no-resolve` (direct requirements only).
- **Raised when:** the policy sets `no-resolve` and a requirements file
  was handed.
- **Exit code:** no.
- **What to do:** remove `no-resolve` from the gate's `options`; it has no
  effect.

### conductor/base-comparison-unavailable

- **Means:** on a pull request the vulnerabilities gate could not compare
  one or more lockfiles with their base copies, so every finding in them
  counts as introduced by the pull request.
- **Raised when:** a compared vulnerabilities run where a base copy could
  not be read or the comparison failed.
- **Exit code:** the note does not. The findings it describes do: they are
  treated as introduced, so they block as introduced findings do.
- **What to do:** read the reason in the message. If the base copy is
  genuinely unreadable, the findings are judged as new until it is.

### conductor/requirements-direct-only

- **Means:** a pip requirements file was scanned, but there is no lockfile
  for it, so only the direct requirements are scanned and transitive
  packages are not.
- **Raised when:** a requirements file is handed to osv-scanner (pinned, or
  kept under the ratchet below). A gate run note: it prints in the text
  report under the gate and is not in the SARIF log.
- **Exit code:** no.
- **What to do:** commit a Python lockfile (`poetry.lock`, `uv.lock`,
  `pdm.lock`, `Pipfile.lock`, `pylock.toml`) if you want transitive
  packages scanned.

### conductor/requirements-not-pinned

- **Means:** a requirements file is scanned although lines in it are not
  pinned, because its base copy was pinned (or unreadable), so it stays
  scanned under the ratchet; the named lines are read as written.
- **Raised when:** a vulnerabilities run with a trust base.
- **Exit code:** no.
- **What to do:** pin the named lines with `==`.

### conductor/requirements-not-scanned

- **Means:** a requirements file was not handed to osv-scanner because it
  failed the pin check (a requirement, or an included file, not pinned
  with `==`).
- **Raised when:** any vulnerabilities run, when no base copy keeps the
  file in.
- **Exit code:** no.
- **What to do:** pin every requirement in the file with `==`, or commit a
  lockfile.

### intent-guard/warning

- **Means:** intent-guard's own advance-notice warning (since intent-guard
  1.7.0), such as a `protected_paths` or `allowed_paths` entry no git path
  can match, carried through unchanged.
- **Raised when:** intent-guard prints one. A notification in the SARIF
  log; a note under the intent gate in the full text report.
- **Exit code:** no.
- **What to do:** fix the contract entry the warning names.

## Notifications

None of these counts toward the exit code by itself. Where one sits beside
a could-not-run gate, the exit code comes from that gate's finding.

### conductor/gate-deferred

- **Means:** an enabled gate did not run because its `stage` is later than
  the stage of this run (for example the intent gate, at `ci`, on a commit
  hook run at `commit`).
- **What to do:** nothing; it runs at its own stage. Change `stage` in the
  policy to run it earlier.

### conductor/gate-did-not-complete

- **Means:** a gate whose check was started did not complete (it exited
  with a code that is not a verdict, wrote no report, wrote output that
  could not be read, timed out during the scan, or its lockfile check
  could not be trusted). Level `error`, written on that gate's own run with
  `executionSuccessful: false`, not on the `conductor` run.
- **What to do:** the accompanying `conductor/gate-failed` or
  `conductor/gate-output-unparseable` finding carries the same reason and
  is the one that counts.

### conductor/gate-excluded

- **Means:** an enabled gate did not run because the run was restricted
  with `--gate` and did not name it.
- **What to do:** nothing, unless the run was meant to be a full one.

### conductor/gate-not-enforced

- **Means:** the gate has `enforce: false`, so its verdict did not reach
  the exit code. The message says what it reported, or that it could not
  run.
- **What to do:** set `enforce: true` when you are ready for the gate to
  refuse a change.

### conductor/tree-unchanged

- **Means:** on a pull-request run the head tree is identical to the base
  tree, so gates that read the tree had no change to judge and were not
  started. The history gate (gitleaks) still runs.
- **What to do:** nothing.

### conductor/base-moved

- **Means:** the base branch moved past the merge ref the run is on, to a
  commit with the same tree, so the rules were read from the commit the
  merge ref was built from instead.
- **What to do:** nothing; the message names both commits.

### conductor/control-change-proposed

- **Means:** the pull request changes a control input (the policy file, or
  a gate's own control file) that did not take effect for this run. It
  takes effect once it is on the base branch.
- **What to do:** review the proposed change like any other change to the
  rules. See [The pull-request trust boundary](pull-request-trust-boundary.md).

### conductor/preview-under-proposed-rules

- **Means:** what a gate would have said under the rules the pull request
  proposes, for a gate whose `enabled` or `stage` the pull request
  changes. One per previewed gate. It decides nothing.
- **What to do:** read it as a preview of the next pull request after this
  one merges.

### conductor/trust-base-refused

- **Means:** the umbrella refused the trust base (or a pull-request job
  gave none), so no rules were read, no gate ran, and nothing was checked.
  Level `error`.
- **Exit code:** the run is could-not-run, exit 2, through the gate
  findings written beside it.
- **What to do:** the reason is in the message. See
  [The pull-request trust boundary](pull-request-trust-boundary.md).

### conductor/proposal-run

- **Means:** there is no `.guardrails.yaml` on the base branch, so this run
  took `enabled`, `stage` and `enforce` from the policy the pull request
  adds, and nothing in the log was enforced. Level `warning`.
- **Exit code:** exit 0 for a proposal, or exit 2 when a gate the proposed
  policy enforces could not run.
- **What to do:** merge the policy, then judge the next pull request by
  it. See the README's careful path.

### conductor/trust-base-not-passed

- **Means:** a gate did not run in pull-request mode: it was not handed
  `--trust-base`. Today that is an intent gate judging a contract imported
  for this run (which lives in a temporary directory with no repository),
  or dep-guard or vault-guard in the preview under the proposed rules.
- **What to do:** read the reason; for the intent gate, freezing a native
  contract on the base branch keeps it in pull-request mode.

### conductor/gate-program-refused

- **Means:** the gate's program is a file this pull request controls, so
  the umbrella refused to run it. Level `error`.
- **Exit code:** exit 2, through the `conductor/gate-failed` finding beside
  it, whatever `enforce` says.
- **What to do:** the message names the program or path that was refused.
  Install the gate outside the repository (the Action does this itself,
  under the runner temp), and do not let the pull request supply any file
  the gate's policy entry runs or hands it.

### conductor/node-modules-skipped

- **Means:** a pull-request run did not consult `node_modules/.bin`, since
  what is installed there is chosen by the head's own manifest and
  lockfile. One note for the run, naming each gate.
- **What to do:** nothing, when the gate was found on `PATH`. When it was
  not, the gate's `conductor/gate-missing` finding carries the install
  remedy.

### conductor/path-fallback

- **Means:** a family gate (dep-guard, vault-guard, intent-guard) was not
  in the repository's own `node_modules/.bin`, where conductor looks
  first, so the copy found on `PATH` ran instead. Raised only outside a
  pull-request run and only when the repository has a `node_modules/.bin`
  directory. One note per gate, naming the gate, its version and where
  conductor looked first; the job log line also names the absolute path
  that ran.
- **What to do:** nothing, if the global copy is the one you mean to run.
  To run the repository's own pin instead, add `@vaultcompass/<gate>` to
  its devDependencies and install.

### conductor/version-skew

- **Means:** under the Action, a gate reported a version other than the one
  the Action pinned, wherever it was found (`node_modules/.bin`, `PATH` or a
  policy `command:`). The gate was not run.
- **Exit code:** exit 2, through the `conductor/gate-failed` finding beside
  it, whatever `enforce` and `advisory` say.
- **What to do:** bump the devDependency to the pin, or remove it.

### conductor/option-is-gate-own

- **Means:** the secrets-history gate's `options` carry `timeout`, which is
  gitleaks' own `--timeout`, not conductor's time limit (`timeout-seconds`).
- **What to do:** use `timeout-seconds` beside `enforce` for conductor's
  limit. See "What a history scan costs" in the README.

### intent-guard/legacy-state-dir

- **Means:** the intent gate read its contract from `.conductor/`, the
  directory intent-guard used before 1.3.0. The verdict is unaffected.
- **What to do:** upgrade intent-guard; it migrates the directory on its
  first write.

### intent-guard/no-contract

- **Means:** the intent gate checked nothing on this branch: no contract
  was found to check against, on a pull-request run or on a direct run
  with `require-frozen: false`.
- **What to do:** see
  [Writing and freezing a contract](intent-at-a-pull-request.md#writing-and-freezing-a-contract),
  or set `enabled: false` on the intent gate if the repository does not
  use it.

### intent-guard/contract-waived

- **Means:** the pull request body says `Spec: none`, and there is no
  frozen native contract to fall back on, so the intent gate checked
  nothing.
- **What to do:** nothing, if the waiver is intended. A repository that
  wants the gate to be non-waivable freezes a native contract.

### intent-guard/spec-ambiguous

- **Means:** two or more specs under `docs/superpowers/specs` matched the
  branch name equally, so none was chosen and the gate checked nothing.
- **What to do:** add a `Spec: <path>` line to the pull request body, or
  rename the branch after the spec.

### intent-guard/spec-weak-match

- **Means:** the spec the branch-name convention chose was chosen on thin
  evidence (one shared word, or word length alone). The gate ran with it.
- **What to do:** name the spec with a `Spec: <path>` line or `--spec`, or
  rename the branch to the spec name.

### intent-guard/empty-change-set

- **Means:** the intent gate had a contract and ran on no changed paths.
- **What to do:** nothing, if the change set is meant to be empty.

## Where these appear

- In the text report: findings on `finding:` lines and in the gate's
  section; diagnostics as notes under the gate; most notifications as
  their own lines (`deferred`, `excluded`, `not enforced`, `skipped`).
- In the SARIF log: as described under each class above. A gate that
  never ran has no run of its own, so the `conductor` run's
  `conductor/gate-missing` or `conductor/gate-failed` result is the alert
  for it.
- In the pull request comment and the job summary: the gate rows and the
  first ten blocking findings, as the README's "The report as a pull
  request comment" describes.
