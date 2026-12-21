# Intent at a pull request

Moved here from the README. Back to the [README](../README.md).

The intent gate is the only one of the five with any ceremony: its native
flow wants a contract approved before the work starts, which is a per-task
human step. That step is exactly what a pull request cannot carry, so at the
`ci` stage the umbrella stands in for it.

**What it measures.** With `--base <ref>`, the changed-path set is what this
branch changed since it forked, from
`git diff --name-only --no-renames <base>...HEAD` in the repository root.

With no `--base`, `GITHUB_BASE_REF` is used when it is set, spelled in full:
`refs/conductor/trust-base` (the Action's private fetch of the base) if that
exists, else `refs/remotes/origin/<value>`, so a tag of that name cannot
shadow it. The text report says which. An explicit `--base` that matches both
a tag and a branch is refused as ambiguous. With neither but a `--trust-base`
(merge_group, workflow_dispatch, a CLI run), the change set is measured from
the trust base. With none of the three, the intent gate runs the way
it does at a commit: against the staged index, or the paths you name.

**This is why a local preview and a pull-request run can disagree about a
missing contract.** The contract-discovery rules below (`--spec`, a frozen
native contract, a `Spec:` line, the `docs/superpowers/specs` convention)
only engage once `--base` resolves to something, or `--spec` is given.
Neither is true of a plain `conductor run` on your own checkout, so a
repository with no contract gets intent-guard's own native answer instead:
`BLOCKING critical intent-guard/gate-blocked`, because that flow wants an
approved contract and none exists. On a pull request `--base` is set, this
whole section's machinery engages, and a branch with nothing to import
lands in the no-contract state below instead: reported, and never reaching
the exit code. Read a local `BLOCKING` line on the intent gate as "there is
no contract for the umbrella to import here yet," not as "this pull request
will fail."

A git failure here is **fail-closed**: could-not-run. On a run with a trust
base, which is every pull request under the Action, that is exit 2 whatever
`enforce` says: an intent gate that could not be prepared judged nothing, and
`enforce: false` is a decision about findings. On a run with no trust base it
is exit 2 for an enforced gate and a note for an unenforced one. There is
deliberately no
fallback to an empty path set, because an empty path set is what a passing
gate looks like. In Actions this is almost always a shallow checkout, so
**`actions/checkout` needs `fetch-depth: 0`** for the merge base to exist.

**On a pull-request run the base decides.** With `--trust-base`, whether a
frozen contract governs the pull request is read from the base ref alone. A
frozen contract on the base is used, ahead of everything in the list below,
`--spec` included (the report says so when `--spec` was given), and the gate
judges any edit to it against the base copy. That holds for every
intent-guard that can run on a pull-request run, since one older than its
pull-request-mode minimum is could-not-run rather than run without the base
ref. With no frozen contract on the
base, an unfrozen one on the base is used the same way when the base's own
policy sets `require-frozen: false` (rule 2 below), and otherwise nothing in
the pull request becomes the contract: a spec on the base,
found by rules 1, 3 and 4 below, is imported from its base copy (so on such a
run `--spec` must be a plain path inside the repository that the base
carries), and otherwise
the gate is skipped with "No contract on the base". A contract or spec the
pull request adds is reported as a proposal, so adopting the intent gate
merges, and the next pull request is judged against it. Retiring or replacing
a frozen contract through a judged pull request is refused by the intent gate
itself and needs an administrator to merge it.

**Where the contract comes from**, in order:

1. `--spec <path>` on the umbrella's own command line. Typed just now, so it
   outranks everything else in this list, and a path here that is not on
   disk is reported rather than replaced: running a different contract than
   the one somebody named is the wrong kindness. On a pull-request run it is
   read from the base, and a frozen contract on the base takes precedence.
2. `<repo>/.intent-guard/intent-contract.yaml`, when it is **frozen**, and
   `<repo>/.conductor/intent-contract.yaml` after it. The native flow wins
   wherever a team has done it. Frozen is the test rather than present: an
   unfrozen contract is a draft somebody left behind, and running the gate
   against it fails every pull request on "not frozen by user" without
   checking anything.

   The one exception is the policy's: with `require-frozen: false` under the
   intent gate's `options`, the gate is run with `--no-require-frozen` and
   scores a draft itself, so an unfrozen contract at either path is handed
   to it in a frozen contract's place, and the report shows whatever the
   gate said about it, block included. A frozen contract still comes first,
   and the contract line names the file as an unfrozen draft. With
   `require-frozen` true or unset, a draft is passed over as above.

   The draft takes the frozen contract's place in this list, so it is used
   ahead of a spec that rule 3 or 4 would have chosen (and, on a
   pull-request run, ahead of `--spec`). The report then says in a `note:`
   line under the contract line which spec was not used, and such a run
   always prints the full report.

   What counts as a draft differs by run. On a run without `--trust-base`
   it is whatever file is at the path in the working tree, committed or
   not, gitignored or not, with a symbolic link followed; the umbrella
   reads nothing in it. On a pull-request run both the key and the draft
   are read from the base: the draft is the regular file the base commit
   carries at the path (a symbolic link, a directory or a submodule there
   is could-not-run, as for a frozen contract), and a pull request that
   sets `require-frozen: false` on its own policy file, or adds a draft,
   changes nothing for itself. A draft the pull request adds is reported as
   a proposal, and with `require-frozen: false` on the base's policy the
   line says that pull requests are judged against it as soon as it is on
   the base branch, without being frozen.

   This fails closed, and it can lock a repository out. With
   `require-frozen: false`, a draft on the base branch that is empty or
   that the gate cannot read as a contract fails every pull-request run,
   including the pull request that repairs it, because that one is judged
   against the base's copy too. The way out is to fix or remove the draft
   on the base branch directly, which needs an administrator to merge it.

   The second path is the directory intent-guard used before 1.3.0, which
   renamed it because `.conductor` had become the name of a different product
   in this family. Both are read, so a repository on either version is
   checked rather than blocked, and a run that used the old one says so: one
   line on the gate's contract line in the text report, and an
   `intent-guard/legacy-state-dir` notification in the SARIF log. If the
   repository holds **both** directories, the gate does not run and says so,
   naming both: that is the state intent-guard itself refuses every command
   in, so the umbrella refuses on exactly the gate's rule rather than a
   softer one. A `.conductor` holding nothing intent-guard wrote belongs to
   something else and is ignored.
3. The **first** `Spec: <path>` line in the pull request body, read from the
   event payload at `GITHUB_EVENT_PATH`. A path here that is not on disk, or
   one that leaves the repository, falls through to the next rule.
   `Spec: none` is a **waiver**: it says this pull request deliberately has
   no spec, so rule 4 is not tried and the gate reports itself skipped with
   `intent-guard/contract-waived` instead of `intent-guard/no-contract`. The
   token is exact and lowercase, a frozen contract at rule 2 still wins over
   it, and `--spec` at rule 1 still overrides it.
4. A markdown file **directly under** `docs/superpowers/specs` whose name
   matches the branch on **whole words**. The branch slug is the branch name
   with its first segment (`feat/`, `fix/`) removed; a filename is reduced by
   stripping a `YYYY-MM-DD-` prefix and a trailing `-design`. Both have their
   ASCII letters lower-cased and are split into words on `-`, `_`, `/` and
   spaces. A spec is a candidate when one name's words appear, in order and
   together, inside the other's, and at least one shared word is three or
   more characters, contains a letter, and is not a common branch word
   (`fix`, `feat`, `wip`, `docs`, and the rest of the list in
   `src/intent-spec.ts`). Candidates are ranked by an equal name first, then
   the most shared words, then the longest shared word, then the lexically
   greatest filename among files with the same name (the newest date when
   every spec is dated `YYYY-MM-DD-`, so **date every spec** in that form).
   Two different specs that tie are **not** guessed between: the gate is
   skipped as `intent-guard/spec-ambiguous`, naming both. A spec chosen on
   one shared word, or on word length alone, is used and the report says the
   match is weak. Branch names like `pr` or `fix/wip` choose nothing. When
   the choice matters, say it: a `Spec:` line in the pull request body, or a
   branch named after the spec.

**A branch with neither** is a third state beside deferred and could-not-run:
the gate is switched on, it ran, and it had nothing to check. It gets one
line in the text report and one `intent-guard/no-contract` notification
in the `conductor` run, and it **never** reaches the exit code, enforced or
not. A branch with no spec is a branch this gate has no opinion about, and
turning that into a failed build is how a gate gets switched off across a
repository. A waived pull request lands in the same state and is reported
under its own `intent-guard/contract-waived` id, with its own wording on the
skipped line, in the verdict and on the one-line summary of a clean run, so a
reader can tell "nobody has written one" from "somebody decided against one"
wherever they meet it. An ambiguous branch, one two specs match equally,
lands in the same advisory state under its own `intent-guard/spec-ambiguous`
id, and never reaches the exit code either. A gate with a contract that ran on
no changed paths gets `intent-guard/empty-change-set`, with the verdict's own
sentence, and that never reaches the exit code either. Each of these ids,
and every other id conductor writes, is described in
[Rule ids](rule-ids.md).

**A repository that does not use the intent gate** can switch it off rather
than live with the no-contract line on every pull request: set `enabled: false`
on the `intent` gate in `.guardrails.yaml`. Measured on conductor 0.17.0 with
intent-guard 1.10.4, the report then prints
`disabled  intent  intent-guard  enabled: false in .guardrails.yaml; it did not run`
and the verdict reads `verdict: exit 0, every enabled gate ran and none
blocked.` With the gate enabled and no contract, the same run reads `verdict:
exit 0, no gate blocked, but not every enabled gate checked something: intent
had no contract to check against.` On a pull request the policy is read from
the base, so the change takes effect from the next pull request after the one
that makes it merges.

**A repository with no contract yet is not a repository this gate can act
on.** The next step, if you want this gate to have an
opinion here, is the one intent-guard's own documentation describes: draft a
contract naming the paths worth protecting, then freeze it, and keep the
frozen file committed so rule 2 above finds it on every pull request from
then on. The commands are under
[Writing and freezing a contract](#writing-and-freezing-a-contract) at the
end of this page. Until you do that, a project rule that lives only in `AGENTS.md`
never blocks anything through this gate. intent-guard does read prose rules
files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, cursor rules) as constraint
sources, but by its own design a constraint from that source is advisory
and leaves the exit code alone; only a user-stated constraint, or one
promoted with `intent-guard correct --promote`, can block. Conductor itself
never opens that file. What is enforced is the frozen contract or the
imported spec, never project convention documented in prose.

**A waiver is a decision, recorded by whoever wrote the pull request body,
and that includes a contributor from a fork.** On the ordinary path, where a
repository has no frozen contract of its own, `Spec: none` means the intent
gate does not run at all on that pull request, and budget breaches are the
thing this gate blocks on. The one thing a waiver cannot override is a frozen
native contract, under either of the two paths above, which is checked first:
a repository that wants the gate to be non-waivable freezes a native contract
and keeps it committed. The branch-name convention is not a control either:
whoever names the branch chooses among the base's specs.

**What blocks is unchanged.** Blocking stays where intent-guard puts it:
budget breaches block, subject to `enforce`. Drift on its own is reported and
not blocked, which is already intent-guard's own behaviour. The umbrella adds
no severity threshold of its own here either, and intent-guard 1.7.0's own
advance-notice warnings about an unmatchable `protected_paths` or
`allowed_paths` entry never reach the exit code either, right up until the
2.0.0 release where intent-guard turns that same shape into a blocking
reason. Where they print depends on how much of the report is showing: as a
note under the intent gate in the full report (`--verbose`, a non-clean run,
or the pull-request comment, which the Action always renders with
`--verbose`), and, on an otherwise-clean run with neither, counted without
their text in the one-line summary's own note count instead.

**A prose-sourced constraint finding is never marked blocking, even when the
run blocks for an unrelated reason.** intent-guard 1.6.0 caps a constraint
whose source is one of those same prose rules files at advisory: a strong
match is still reported, but it never raises the gate's own exit code. A run
that blocks on scope creep alone still carries that capped finding in its
report, and it is rendered as a non-blocking, lower-severity line in the text
report and with `properties.blocking: false` in SARIF, rather than inheriting
the run's own blocking flag the way every other drift finding does.

## Writing and freezing a contract

Out of the box the intent gate has nothing to check against. The policy
`conductor init` writes has `enforce: false` and `require-frozen: false`
on the intent gate while no frozen contract exists, so a run reports the
gate as having checked nothing (`intent-guard/no-contract` in the SARIF
log, and `verdict-token: nothing-checked` when nothing else ran). These
are the steps that give it a contract, using intent-guard's own CLI.
Every command and flag below is from `intent-guard --help` and each
command's `--help` on intent-guard 1.11.0, the version the Action pinned by
default when this page was checked (the default is 1.13.1 since v1.3.1),
and the sequence was run end to end in a scratch repository with
conductor 1.2.0. intent-guard's own documentation is the reference:
[intent-guard on GitHub](https://github.com/vaultcompasshq/intent-guard),
and its [CLI reference](https://github.com/vaultcompasshq/intent-guard/blob/main/docs/cli-reference.md).

1. **Create the project directory**, from the repository root:

   ```sh
   intent-guard init --project .
   ```

   This writes `.intent-guard/config.yaml`, `.intent-guard/index.md` and an
   empty `.intent-guard/contracts/`. Its own output says to commit
   `.intent-guard/` and to add `.intent-guard/drift-log.jsonl` to
   `.gitignore`.

2. **Draft a contract.** Either from a sentence describing the work, with
   the paths that change must not touch:

   ```sh
   intent-guard extract --project . \
     --text "Add a CSV export to src. Do not touch the policy file." \
     --protected-path ".guardrails.yaml" \
     --protected-path ".github/**"
   ```

   or from a spec you already have, with
   `intent-guard import-spec --project . --from superpowers` (also
   `spec-kit` or `kiro`; see `intent-guard import-spec --help` for
   `--spec`, `--plan` and `--spec-dir`). Either writes an unfrozen draft at
   `.intent-guard/intent-contract.yaml`. `--dry-run` prints the draft
   without writing it.

   `--protected-path` (repeatable) is what gives the draft a
   `budget.protected_paths` block. With no `--protected-path`, `extract`
   writes no budget block at all, and budget breaches are the thing this
   gate blocks on; drift alone is reported and not blocked (see "What
   blocks is unchanged" above). `extract` may also print a suggestion such
   as `budget.allowed_paths could be src/**`, which it does not write: add
   it to the draft by hand before freezing if you want it.

3. **Review the draft, then freeze it.** Read
   `.intent-guard/intent-contract.yaml`, edit it if needed, then:

   ```sh
   intent-guard freeze --project . --approved-by <your-name>
   ```

   Outside an interactive terminal `--approved-by` is required; `--yes`
   approves as the git user without prompting. intent-guard records the
   name as given and does not verify who typed it, so an agent that can
   run this command can approve its own contract: its own help says to
   keep approval a human step. Freezing also writes a copy under
   `.intent-guard/contracts/`.

   **Only the approval on the base branch counts, and only on a
   trust-base run.** An approval made in the same change as the code it
   governs proves nothing, because whoever writes the change can re-draft
   and re-freeze the contract too. Measured in a scratch repository: main
   carried a frozen contract protecting `.github/**` and the intent gate at
   `enforce: true`; a branch re-ran `intent-guard extract` with no
   `--protected-path`, re-froze it under another name, and added
   `.github/ci.yml`. With `--base main --trust-base main` the run read the
   contract from main, reported the head's copy as a proposed control
   change (`contract changed in this pull request`), and blocked on
   `intent-guard/budget.protected_paths`, exit 1. With `--base main` alone
   the head's re-frozen copy was the judge, and the run was clean, exit 0.
   A local `conductor run --staged --stage ci` on that branch was clean the
   same way, while the same staged change on main blocked, exit 1. The
   pre-commit hook runs `--staged` too, and with the policy init writes it
   does not run the intent gate at all (its stage is `ci`). The Action
   passes `--trust-base` itself on every `pull_request` event, so on a
   pull request under the Action only the base's copy judges; a local run,
   the hook and a `--base`-only run judge with the copy in the working
   tree.

4. **Commit the contract** so rule 2 above finds it on every pull request:

   ```sh
   git add .intent-guard
   git commit -m "Add the intent contract"
   ```

5. **Let the gate block.** Set `enforce: true` on the `intent` gate in
   `.guardrails.yaml`; `conductor init` never rewrites that file once it
   exists, and its own comment there says to make this edit by hand once a
   contract is frozen. On a pull request both the policy and the contract
   are read from the base branch, so the pull request that adds them is
   judged without them, and the next one is judged by them.

   If the contract is frozen before `conductor init` first runs, init sees
   it and writes the intent gate with `enforce: true` and no
   `require-frozen` option, so this step is already done (checked on
   conductor 1.2.0).

What that gave, measured in the scratch repository with the contract
above and `enforce: true`, on two branches cut from it and run with
`conductor run --gate intent --stage ci --base main --trust-base main`: a
branch that added `src/csv.js` was clean, exit 0; a branch that added
`.github/ci.yml` printed
`finding: BLOCKING intent-guard intent-guard/budget.protected_paths .github/ci.yml: Touched protected path(s): .github/ci.yml`
with `verdict-token: blocked (1)`, exit 1.

To check a contract on its own, without conductor, intent-guard's own
gate is `intent-guard check --project . --staged` for staged paths and
`intent-guard check --project . --base <ref>` for a branch;
`intent-guard doctor --project .` diagnoses the setup. Every id conductor
writes about the intent gate is in [Rule ids](rule-ids.md).
