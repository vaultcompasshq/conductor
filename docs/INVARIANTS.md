# conductor invariants

This is the list of cross-cutting rules the umbrella depends on. It exists
because a cohesion audit should read a checked-in file rather than
re-derive a list from whatever the auditor happened to remember, and
because most of the rules below are true in one file and depended on in
another, with nothing between them that would notice if one side moved.

conductor is a convenience layer on purpose. It runs five gates that are
installed, versioned and released separately, three from this family and
two external tools the adopter installs (gitleaks and osv-scanner, profiled
in src/products.ts#PROFILES), and if this package disappeared all five would
still work. That shape is the source of nearly
every rule here: the umbrella has no library dependency on any gate, so
everything it knows about a gate is reconstructed from that gate's
command-line output, and every reconstruction is a place where the report
can start saying something the gate never said.

Read this before changing anything that decides an exit code, anything
that writes into somebody's repository, and anything that decides whether
a statement goes in a SARIF log as a result or as a notification.

## How to use this file, and how not to

This file records what the code is TRYING to do. That is not the same as
what it does, and it is not coverage. Each claim names the code that
implements it and the test that pins it, so the checking is repeatable
rather than something you have to take on trust.

Code is cited by name, not by line. `src/run.ts#runAll` names a top-level
function, const, class, type, interface or enum in a file under `src/`,
`tests/` or `scripts/`, and `src/policy.ts#PolicyError.constructor` a member
of a top-level class; `action.yml#runs.steps.gates` names a dotted key path
in `action.yml`, with a list entry named by its `id`. A test is cited by its
title, written `FILE ("title")` or `"title" in FILE` with FILE a test file.
Where a claim is about a line inside a function, the function is cited.
`pnpm lint` (scripts/check-invariant-citations.mjs) fails a name that is not
declared in its file, so a rename breaks the check and a moved line does
not.

Where a rule is NOT pinned by any test, this file says so in those words.
Those admissions are the most valuable lines in it. A document that
claimed uniform coverage would be worse than no document at all, because
the next audit would read it, believe it, and confirm the gaps instead of
finding them. A sibling repository's invariants file was written by the
agent doing the fixing and a later audit found three of its claims simply
false, each one sitting exactly where the prose waved a hand at coverage
the code did not have.

That failure mode is not hypothetical here either. This file was written
in one pass, audited by somebody else, and then overtaken by fixes to the
code it describes. The audit found roughly a third of one section's
citations pointing at tests ADJACENT to the claim rather than at the
claim, and two justifications resting on facts about the other gates that
had stopped being true. Every citation has since been re-checked by
reading the TEST BODY rather than the test title, which is the shortcut
that produced almost all of those errors: a title that sounds like the
claim is not evidence, and a citation that sends an audit past a gap
rather than into it is worse than no citation at all.

So: assume this file has the same failure mode until you have read the
cited code yourself. The citations were line numbers until issue 170, and
the conversion found that a large share of them had drifted onto unrelated
code; a name cannot drift that way, but it can still name the wrong
function. When a cited symbol does not do what the sentence beside it says,
the code is the fact.

Where prose and code disagree, the code is the fact. That includes the
prose in this file, the README, and the comments in the source. Five such
disagreements were recorded here when this file was written; all five have
since been fixed in the code or the README rather than in this file, and
each is now recorded as history in the section it belongs to.

## What is NOT pinned by any test

The whole list, in one place, so the next audit starts here rather than
reading for it. Each is stated again in its own section with the reason
it is there and what would break in practice.

Six were admitted when this file was written. ALL SIX ARE NOW PINNED.
Two went first: the `RESERVED_OPTIONS` list is derived from `gateArgs` in
one direction and held to two justified exceptions in the other
(tests/policy.test.ts ("reserves every flag the umbrella writes, which is the direction that can hurt") and tests/policy.test.ts ("reserves nothing else without a stated reason")), and
`conductor/blocking-threshold-unknown` is exercised at the normalizer
(tests/normalize.test.ts ("records a diagnostic rather than guessing when the gate reported no threshold")). The remaining four were closed in 0.2.1,
one of them by fixing a real bug rather than only testing around it:

1. A MALFORMED MANIFEST ON REVERT. `revertInit` parsed it with a bare
   `JSON.parse`, so a corrupt one threw where `readManifest` treats the
   same file as missing. Revert now answers `manifest-unreadable`, which
   is deliberately a different conflict from `no-manifest`, and removes
   nothing. Pinned by tests/init.test.ts ("refuses when the manifest will not parse, and says so as a conflict").
2. THE SUCCESS HALF OF THE TEMPORARY-DIRECTORY CLEANUP. Pinned by
   tests/intent-run.test.ts ("leaves no temporary directory behind when every gate ran and passed"), which drives a full passing `runAll`
   through the import and freeze chain and finds no `conductor-intent-`
   entry in the temporary root it injected. The failure
   half was already pinned; this half is the caller's `finally`, and it
   was correct, so no code changed.
3. `--spec` OUTRANKING A FROZEN NATIVE CONTRACT. Pinned by
   tests/intent-prepare.test.ts ("imports the spec the flag named rather than using the native contract") and tests/intent-prepare.test.ts ("actually imports and freezes it, rather than pointing the gate at the repository"), which put both in one
   repository and assert the flag's spec is what gets imported and frozen
   and that the gate is not pointed at the repository itself.
4. THE SUBDIRECTORY ANCHORING OF THE CLI. Pinned by tests/cli.test.ts ("finds the policy file at the root and reports exactly what a run from the top does"),
   which runs the built CLI from two levels down and asserts it produces
   the same report, byte for byte, as the same run from the top.

0.2.2 removed the last defect this section used to record as OPEN rather
than fixed: the CLI's `repoRoot` no longer answers the working directory
when git cannot be asked, so a missing git and a directory outside any
repository are now two named sentences rather than one wrong diagnosis.
All three of its branches are pinned; the section on anchoring says where.
This paragraph briefly admitted the third one, git present but unable to
run at all, as untestable "because a spawn failure that is neither ENOENT
nor an exit code needs a machine in a state a test cannot ask for". That
was wrong, and it is the shape of admission this file exists to catch: a
test writes a `git` with no execute bit into the controlled PATH and the
spawn fails with EACCES. Pinned by tests/cli.test.ts ("says git could not be run when the binary is there and will not start").

Three more things belong on this list without being invariants of the
same kind. The first two are unchanged since this file was first written;
the third is new in 0.2.1. `ExitInput.enforce` is REQUIRED
rather than defaulted, which is a compile-time property that no test pins
and no test could. The generated hook's own `exit 1` is asserted on one
of its two fail-closed branches only, which is a partial gap rather than
an absent one; the section on it says which half is which. And
revertInit's `umbrellaHookGone` derivation, which replaces a flag this
release removed, is exercised only through its dry-run branch (by the
dry-run adopt revert); its real-mode branch is not distinguished on its
own, because every other state a test can construct short-circuits at the
changed-hook early return first; the section on what revert guarantees
says why.

Two more arrived in 0.2.3, both about the intent gate's state directory,
and both belong here rather than only in their own sections because this
list is supposed to be the whole of it:

1. THE CANONICAL-FIRST ORDER OF `NATIVE_CONTRACT_PATHS` IS PINNED AS A
   DECLARATION, AND WHAT IT DECIDES IS PINNED FOR A DRAFT ONLY. For a frozen contract
   inside a prepared run it decides nothing: the conflict rule refuses
   every working tree that could hold both, so `frozenNativeContracts`
   never returns more than one there and only `[0]` is read, and
   `frozenContractIn` is compared to `null` with its value discarded.
   Since issue 174 two consumers do read WHICH of the two answered, for an
   unfrozen draft under `require-frozen: false`. `draftNativeContract`
   takes the first path holding a file (a `find` over the pair), and a run
   with no preparation reaches it without the conflict rule. And
   `frozenContractAtRef` keeps the first draft it meets on the trust base
   (its `draft === null` guard), where the conflict rule, which reads the
   working tree, says nothing about the base commit. In both, a draft at
   each path means the canonical one is the one named and handed over.
   One test pins the declaration, and since the 2026-12-08 audit (L6) one
   builds a repository with a draft at both paths and reads which was
   named, on a run with no preparation and on a trust-base run:
   tests/intent-run.test.ts ("names and hands over the canonical draft when a draft sits at both contract paths").
   Reversing the pair should turn it red on both halves; that is by
   reading the two functions, the mutation has not been run.
2. THE IMPORT-AND-FREEZE CHAIN IS NEVER DRIVEN AGAINST A REAL
   INTENT-GUARD. Every test of it uses `stubIntentGuard`, and the dogfood
   suite exercises only the native flow: it passes neither `--base` nor
   `--spec`, so nothing in the repository runs a real gate through
   import-spec and freeze. This release rests on a behaviour of the real
   1.3.0 build -- that a freeze into a temporary project holding only
   `.conductor/` renames it to `.intent-guard/` and writes there -- and
   that behaviour is verified by READING the gate's `ensureStateDir`, not
   by running it. The post-freeze lookup is written to survive being wrong
   about it, since it accepts either name and fails closed naming both, but
   the claim itself is unchecked. A dogfood case passing `--spec` would
   close this and is the single most valuable test this file is missing.

One more arrives in 0.3.0 with the pull-request trust boundary, and it is a
gap in the FEATURE rather than in its tests: everything the umbrella does
here is pinned, and what is missing is a hole nothing in this release closes.

All three family gates are inside the boundary as of 0.3.0: dep-guard 0.6.0,
intent-guard 1.4.0, vault-guard 1.7.0. The composed test the design document
calls the acceptance criterion for the wave now runs, in the dogfood suite,
against all three at once. The two external gates join it in 0.5.0 by a
different mechanism, since neither tool has a `--trust-base`: see "External
gates" at the end of this file. What is still open for them is listed there
as KNOWN-OPEN: coverage limits and a local-run limit. One of them is a way
for a pull request to silence the vulnerabilities gate, and it is visible
rather than silent: rewriting a tracked lockfile to `{}` is reported as
`conductor/lockfiles-empty` naming the file, whether it was the only
lockfile (osv-scanner exits 128) or one of several (osv-scanner's own
per-file count; until 2026-10-13 that case was silent, audit finding F2),
and the gate's verdict over the remaining files stands.

1. KNOWN-OPEN: THE INTENT GATE'S IMPORTED-CONTRACT PATH IS OUTSIDE THE
   BOUNDARY, and this one is a HOLE rather than work in flight, so it is
   listed here as open rather than as pending. When a repository has no frozen contract
   and a spec is imported instead, that spec is a file in the head tree: the
   contract being judged against is derived from something the pull request
   controls, and a pull request that adds or edits its own spec is choosing
   part of what it is judged by. Neither the base-ref rule nor the program
   rule closes it. The flag is deliberately withheld there rather than
   pointed at a temporary directory with no repository in it, and the
   withholding is reported like any other, so the state is visible; it is
   not fixed. Freezing a native contract and keeping it committed is a
   workaround, not the fix. The fix is to read the spec from the base ref
   too, and it is not in this release.

Four more arrive in 0.10.0 with the per-gate time limit, each stated again
under "A gate that could not run is a result, never a note":

1. THAT A REAL GITLEAKS FULL-HISTORY SCAN IS STOPPED AT THE POLICY LIMIT IS
   CHECKED ONLY AGAINST A LOCAL BINARY. The case is in
   tests/external-gates.real.e2e.test.ts behind CONDUCTOR_REAL_GITLEAKS_SLOW
   as well as an available gitleaks, because the repository has to be large
   enough to outlive a real 10 s limit; CI runs the stubbed timeout suites
   only. Measured with it: a gitleaks scan stopped early, by conductor's
   limit or by its own --timeout, prints no rename-detection warning at all.
2. KNOWN-OPEN: the time limit is a SIGTERM deadline with no SIGKILL
   escalation, so a gate that ignores SIGTERM holds the run until it exits.
3. KNOWN-OPEN: a stopped gate's own child processes are not killed.
4. KNOWN-OPEN: gitleaks' own --timeout always ends in exit 1 and
   could-not-run, and leaks it found before its deadline are never shown as
   findings.

## The exit code is composed, not maximised

Three codes and nothing else. 0 means every enabled gate ran and none
blocked. 1 means every enabled gate ran and at least one blocked. 2 means
an enabled gate could not run, so nothing in the report is a clean result.
2 outranks 1 and 1 outranks 0, and the composition is written as two
ordered predicates rather than as an arithmetic maximum
(`composeExitCode`, src/exit-codes.ts#composeExitCode).

ONE RUN'S 0 DOES NOT MEAN THAT, since issue 101: a proposal, the run of the
policy a pull request adds to a base that has none. Its code is written
after the composition by one function (src/run.ts#asProposal): 2 is kept
when a gate that policy enforces could not run, and anything else is 0,
because nothing could have been enforced. It never reads as an enforced 0:
the token is `proposal (N)` or `proposal-nothing-checked`. See "The
adoption proposal" at the end of this file.

The maximum is the obvious implementation and it is wrong, which is why
the function is shaped to make it hard to write. The three products do not
mean the same thing by the same number: dep-guard has a third code, 2, for
"could not run the checks at all", while the other two have only 0 and 1
and use 1 both for a real finding and for a config file they rejected.
Taking a maximum would flatten dep-guard's distinction and would report a
broken config as a policy violation.

Because 2 covers cases the products themselves report as 1, the umbrella
cannot read the child's exit code alone. "Exited 1 and printed nothing
parseable on stdout" is the reliable signature of a rejected config, and
it is treated as could-not-run (src/gate-runner.ts#spawnAndRead, both for
an exit outside the product's clean and blocked codes and for unparseable
output). So the composed code can differ from the maximum of the children's,
deliberately.

Which child exits are verdicts is per product since 0.5.0, read from the
profile (`profile.exit`, src/products.ts; applied at
src/gate-runner.ts#spawnAndRead). The three family gates keep exactly the old
reading, clean 0 and blocked 1, anything else could-not-run. gitleaks is
handed `--exit-code 3`, so its 3 is blocked and its 1, which it also uses
for errors, is could-not-run. osv-scanner's 128 ("no package sources
found") is clean with a `conductor/nothing-to-scan` diagnostic and outcome
exit code 0, so it never reaches the composition as non-zero; the same
outcome is produced without spawning it when the repository tracks no
lockfile (see "External gates"). And a clean
gitleaks exit whose stderr carries an `ERR` log line is could-not-run
(src/gate-runner.ts#spawnAndRead), because gitleaks 8.30.1 reports a git
failure as exit 0 with an empty report.

The per-finding `blocking` flag can only ADD to the answer, never subtract
from it: the second predicate is `gate.exitBlocks ||
gate.hasBlockingFinding` (src/exit-codes.ts#composeExitCode), where `exitBlocks` is
`gateExitBlocks(outcome)` (src/exit-codes.ts#gateExitBlocks), a REQUIRED field of
`ExitInput` in place of the raw exit code (src/exit-codes.ts#ExitInput). A gate
that exited non-zero produces a non-zero composed code whatever the
umbrella made of its output, with ONE exception since the osv design
(docs/superpowers/specs, 2026-10-11, section 4.3): `gateExitBlocks` returns
false for a non-zero exit only when all six of these hold. (a) The gate is
the vulnerabilities gate, osv-scanner in that role. (b) Its policy, read
from the base ref on a pull request, says `present-on-base: report`. (c) A
base comparison ran, which is the only time `baseComparison` is on the
outcome. (d) At least one finding was parsed. (e) Every finding is labelled
present-on-base; this one is redundant by construction, since under report
an introduced finding stays blocking and blocks through
`hasBlockingFinding` whatever the predicate says, and it is kept so the
predicate states the whole rule. (f) The head run's raw output carried no
verdict that is not an advisory: no `license_violations`, no deprecated
package (`package.deprecated`, inside the package object in osv-scanner
2.4.0), and no other non-empty package-level key the normalizer does not
map. The keys it maps are `OSV_KNOWN_PACKAGE_KEYS` in src/normalize.ts:
`package`, `vulnerabilities`, `groups`, `licenses` and, since 2026-10-17,
`dependency_groups`, the dev marker osv-scanner 2.4.0 writes as ["dev"] and
the normalizer reads for the dev label. Before that date it was missing, so
any dev dependency counted as a non-advisory verdict under (f) and a
compared run where every finding was present-on-base under report still
exited 1. VERDICT CHANGE: such a run whose only non-advisory verdict was
`dependency_groups` now exits 0; a real non-advisory verdict (a licence or
deprecation verdict) still blocks. Pinned by tests/osv-exit.test.ts ("exits
0 with token pass under report when dependency_groups is the only key
beside the advisories") over the real 2.4.0 capture
tests/fixtures/osv-scanner-2.4.0-two-lockfiles.json, which goes red with the
key removed, and by tests/osv-exit.test.ts ("still exits 1 when a real
licence verdict sits beside the dependency_groups package"), which stays
green with it removed. The flag exists only so a gate whose exit code
somehow said clean while its own report carried a blocking finding still
fails the run.

Every other reader of "the child exited non-zero" goes through the same
predicate, or the verdict token and the verdict sentence would disagree
with the exit code: the not-enforced note, `unenforcedClauses`,
`blockingCount` (the token's count), the mismatch sentence on an exit 1
with nothing marked blocking, and the SARIF `gate-not-enforced`
notification. Two readers keep the raw exit on purpose, because they ask
"did this gate say anything at all": the job-log outcome (the words come from `gateOutcomeWords`
in src/output-text.ts, which `gateLogLines` uses) and `isFullyClean`. A report-mode run with present-on-base findings has
findings and a non-zero child exit, so it is never "ok" and never folded
into the one-line summary. Pinned by tests/osv-exit.test.ts ("finds no
reader of a gate exit code compared with 0 outside gateExitBlocks and the
two allowlisted sites"), a source-text test over src/ that names those two
sites and fails on any other `exitCode` compared with 0; by
tests/osv-exit.test.ts ("counts the token over the gate that blocked, not
the report-mode osv gate"); condition (d) by tests/osv-exit.test.ts
("blocks on exit 1 with no parsed finding, which is the at-least-one guard
(d)"), the role half of (a) by tests/osv-exit.test.ts ("blocks an
osv-scanner outcome filed under another role") and its product half by
tests/osv-exit.test.ts ("blocks a vulnerabilities-role outcome whose product
is not osv-scanner"), and (f) by tests/osv-exit.test.ts ("still blocks on a
licence violation") and tests/osv-exit.test.ts ("still blocks on a
deprecated package"). Dropping (e) turns only tests/osv-exit.test.ts
("blocks when any finding is introduced (e), and says nothing about an exit
of 0") red, as the redundancy above says it should.

Pinned by the twelve cases in tests/exit-codes.test.ts, of which the ones
that matter are tests/exit-codes.test.ts ("does not take the numeric maximum of the children codes"), tests/exit-codes.test.ts ("lets could-not-run outrank a blocking gate rather than the other way round") and tests/exit-codes.test.ts ("is 1 when a gate reported a blocking finding even if its exit code did not"). The first of
those has a single gate that exited 1 and is could-not-run, so the answer
is 2 where the maximum would be 1. The wiring from a real run into that
function is tests/run.test.ts ("composes to 2, not to 1"), which
drives a gate whose output has drifted shape and asserts the composed code
is 2 and not 1.

`ExitInput.enforce` is REQUIRED rather than defaulted
(src/exit-codes.ts#ExitInput), so a call site that has not thought about
enforcement does not compile. That is a compile-time property and no test
pins it; a test could not.

## An unenforced gate is filtered out, and nothing else about it changes

`enforce: false` in the policy file removes a gate from the exit-code
composition entirely (src/exit-codes.ts#composeExitCode). It is not a downgrade. The
gate still runs, its findings keep their own severities, their `blocking`
flags are untouched, and both output formats report it exactly as they
report an enforced gate, with one added sentence saying its verdict did
not reach the exit code.

This is the adoption ramp. `conductor init` writes the dependencies and
secrets gates `enforce: true` always, so a fresh repository gets the ramp
rather than three repositories being hand-edited into it. The intent gate is
the one exception: it starts unenforced only when no contract is frozen at
init time (issue #57). `conductor init` writes it enforced instead when a
frozen intent contract already exists at init time (`src/init-policy.ts`'s
`renderPolicy`, handed the path `src/intent-prepare.ts`'s own
`frozenNativeContractPath` actually returned, rather than re-deriving
"frozen" from the contract schema, so init and the umbrella's own intent
preparation cannot disagree about which file counts, while the gate itself
additionally validates the approval block and refuses symlinks), and
unenforced with an explanatory comment otherwise. The ramp reasoning above
still holds for a repository with nothing frozen yet; it stops applying once
a contract IS frozen, because enforcement being off at that point is what let
a frozen contract's protected paths produce findings that never failed the
check on the public demo repository.

THE EXCEPTION: WHAT CONDUCTOR REFUSES BEFORE A GATE HAS JUDGED ANYTHING IS
EXIT 2 WHATEVER `enforce` SAYS (issue 219, audit 2026-12-08 L1).
`enforce: false` is a decision about what a gate's findings are worth, and
in these outcomes the gate produced none, so the outcome is built with
`enforce` true and reaches the exit code like any enforced could-not-run.
On a run with a trust base: a refused gate program
(src/gate-runner.ts#gateProgramRefused, tests/cli.test.ts ("is exit 2 even when the policy says that gate is not enforced") and
tests/intent-run.test.ts ("enforces that refusal even where the policy switched the gate off")); a shallow checkout for a
gate that reads history (tests/gate-runner.test.ts ("is could-not-run and ENFORCED under a trust base, naming fetch-depth: 0, without spawning gitleaks"),
with tests/gate-runner.test.ts ("is could-not-run on a local run too, keeping the policy enforce value") for the local half); a git
older than the history gate's floor (tests/gate-runner.test.ts ("is a named could-not-run, enforced, when git is older than 2.31, and gitleaks is never spawned"));
a gate whose version could not be read or is below its pull-request-mode
minimum (`trust-base-unverified`, `gate-version-unsupported`,
tests/gate-runner.test.ts ("enforces that refusal whatever the policy says, as a refused program is") for the first; the second is asserted
by the per-product cases just above that test, whose titles are built from
the product name and so are not cited here); an intent gate that
could not be prepared, or whose preparation or version probe timed out
(src/run.ts#runAll, tests/intent-run.test.ts ("is enforced under a trust base, whatever the policy says"),
tests/gate-runner-timeout.test.ts ("is enforced on a trust-base run under enforce: false, and is not trust-base-unverified"));
and a refused trust base, where every enabled gate is could-not-run
(src/run.ts#refusedTrustBase, tests/run.test.ts ("exits 2 even when the head policy says every gate is unenforced")).
Under the Action's version pin, on every trigger: `version-skew`,
`version-unverified` and a version probe that timed out
(tests/gate-runner.test.ts ("is enforced even when the policy says enforce: false"),
tests/gate-runner.test.ts ("enforces a version probe that timed out under the signal, whatever the policy says"),
tests/cli.test.ts ("exits 2 for a skew even when the policy says enforce: false, and even with --advisory")).
The intent gate's change-channel refusal under a trust base
(`preparation-failed`, a change set the gate's version has no way to be
handed) is forced the same way in src/gate-runner.ts#runGateInner; this
paragraph cites no test for that one. A gate that ran and failed, or timed
out mid-scan, is not on this list: it keeps the policy's `enforce`.
Three adopter pages used to say flatly that an unenforced gate that could
not run never makes the run exit 2; docs/policy-file.md (the `enforce`
paragraph) now carries the list, and docs/commands.md,
docs/intent-at-a-pull-request.md, docs/limits.md and
docs/adopter-runbook.md say the exception where they say the rule.

The rule that makes it safe is that nothing reads a gate's output and
decides on its own judgment to ignore it. The umbrella reads a line
somebody wrote in their own policy file, and the line changes exactly one
number. The vulnerabilities gate's `present-on-base: report` is the one
other written decision of this kind (see "The exit code is composed"
above): it is a set difference of two runs of the same tool, under a line
in the BASE policy, not a judgment about any finding, and every finding it
leaves unblocked is still printed with its label.

Two consequences are worth stating because they look like bugs:

A run can exit 0 with BLOCKING on the screen above it. The text verdict
therefore carries the reason on the same line rather than leaving it to
the sections: the clauses are built in `unenforcedClauses`
(src/output-text.ts#unenforcedClauses) and appended to the exit 0 verdict at
src/output-text.ts#verdictForRun, with the same clauses carried as an aside on
the exit 1 and exit 2 verdicts (src/output-text.ts#verdictForRun).

An unenforced gate that could not run still produces a critical,
error-level RESULT in the SARIF log, not a note. `conductor/gate-missing`
and `conductor/gate-failed` keep their severity and their result standing
whatever the policy says about enforcement (src/normalize.ts#gateProblem for the
severity, src/output-sarif.ts#SARIF_LEVELS for the level, and src/output-sarif.ts#renderSarif for the
findings going into the umbrella's run rather than being reclassified),
and only the umbrella's own `gate-not-enforced` notification says the
verdict did not reach the exit code.

This was recorded here as a disagreement with the README, which used to
summarise enforcement as making such a gate "a note rather than exit 2".
That was true of the exit code and false of the published log. The README
was the wrong one and now says the same thing this section does
(docs/policy-file.md, the `enforce` paragraph), and the rule is pinned by
tests/output-sarif.test.ts ("keeps a gate that could not run an error-level result even when it is not enforced"), which renders an unenforced gate that
could not run and asserts the result's level is `error` and its severity
`critical`, with the `gate-not-enforced` notification beside it.

The report header and the verdict deliberately count different things.
The header line counts gates and findings across every gate, because it is
an inventory of what follows it and a reader counting lines on screen has
to arrive at that number (src/output-text.ts#renderText). `header`
(src/output-text.ts#header) is the per-gate line under that inventory, not
the count. The verdict counts only enforced gates, because it answers what
failed the run (src/output-text.ts#verdictForRun). Two questions, two numbers.

Pinned by tests/exit-codes.test.ts ("leaves the code at 0 when the only gate that blocked is not enforced"), tests/exit-codes.test.ts ("leaves the code at 0 when the only gate that could not run is not enforced"), tests/exit-codes.test.ts ("still reports an enforced gate beside an unenforced one") and tests/exit-codes.test.ts ("does not let an unenforced could-not-run outrank an enforced blocking gate");
tests/output-text.test.ts ("still prints every finding, with the gate own blocking marker intact"), tests/output-text.test.ts ("says in plain words that the gate blocked and enforce is false"), tests/output-text.test.ts ("marks the gate header, so the section is not read as an ordinary failure") and tests/output-text.test.ts ("does not claim in the verdict that none blocked") (an unenforced gate that
blocked: the findings and their BLOCKING marker survive, the header is
marked, and the verdict does not claim none blocked), tests/output-text.test.ts ("still says loudly that the gate did not run"), tests/output-text.test.ts ("records it as a note rather than as the exit 2 it would otherwise be") and tests/output-text.test.ts ("does not also call it a gate that blocked")
(an unenforced gate that could not run is loud, is not exit 2, and is not
also called a gate that blocked), tests/output-text.test.ts ("names only the enforced gate as the reason for exit 2"), tests/output-text.test.ts ("still mentions the unenforced gate, as something that is not the reason") and tests/output-text.test.ts ("counts only enforced gates in the exit 1 verdict") (only enforced gates
are named as the reason and counted), and especially tests/output-text.test.ts
("lets the header count everything on screen while the verdict counts what failed"),
which asserts the header says 3 findings while the verdict says 2 across
1 gate); tests/cli.test.ts ("exits 0 while the text report still shows the blocking findings"), tests/cli.test.ts ("keeps the findings at their own level in the SARIF log"), tests/cli.test.ts ("exits 0 with a note when an unenforced gate could not run at all") and tests/cli.test.ts ("still exits 2 for an enforced gate standing beside an unenforced broken one"), end to end through the
CLI; and tests/output-sarif.test.ts ("keeps an unenforced gate results at their own level rather than downgrading them"), tests/output-sarif.test.ts ("keeps a gate that could not run an error-level result even when it is not enforced"), tests/output-sarif.test.ts ("marks the gate own run as unenforced, and an enforced one as enforced"), tests/output-sarif.test.ts ("also names an unenforced gate in the umbrella run, where a gate with no run still fits") and tests/output-sarif.test.ts ("keeps saying a gate is unenforced when it could not run and so has no run of its own").

## A gate that could not run is a result, never a note

Sixteen reasons, enumerated as a union so a new one cannot be spelled freely
(`CouldNotRunReason`, src/gate-runner.ts#CouldNotRunReason; the last eight,
`gate-version-unsupported`, `report-missing`, `history-shallow`, in 0.10.0
`timed-out`, then `lockfile-emptied`, `version-skew`, `version-unverified`
and `lockfile-emptied-unverified`, came after the description below was
written, and the count here was twelve until the 2026-10-28 citation
re-check): a missing binary, a
configured command that is not there, a spawn failure, the gate's own
error exit, output the umbrella could not read, a preparation that never
got as far as spawning anything, and the two pull-request-mode refusals
added in 0.3.0, `trust-base-unverified` for a gate in the version table
whose version could not be read and `gate-program-refused` for a gate whose
program is a file the head controls. The last two are separate rather than
one shape of the other because they send a reader to different places: one
is a packaging problem with the installed gate, the other is a pull request
choosing the program that judges it.

Each one produces a finding of the umbrella's own, critical and blocking,
with no SUBJECT (`gateProblem`, src/normalize.ts#gateProblem, and the four
functions that call it at src/normalize.ts#normalizeMissingGate and src/normalize.ts#normalizeMisconfiguredGate and src/normalize.ts#normalizeUnparseableGate and src/normalize.ts#normalizeFailedGate). Its SARIF result is
still filed against the policy file, by the rule on locations below, since
a result with no location at all makes code scanning reject the whole log.
The subject and the location are two different things here and the
distinction is the point: nothing about the scanned tree is claimed, and
the file the result is filed against is where the gate is enabled. That is
not symmetry
for its own sake. A gate that never ran gets no SARIF run of its own, by
the rule below, so without one of these findings the published report
would carry no trace of the most important thing that happened.

A gate that exits outside its product's clean and blocked codes (above 1,
for the three family gates), is stopped at its time limit, which is
`timed-out`, decided by the spawn error code ETIMEDOUT and never by the
signal (ENOBUFS shares SIGTERM), or is killed by anything else, which is
`gate-error`; both are could-not-run (`spawnFailure`,
src/gate-runner.ts#spawnFailure, called at src/gate-runner.ts#spawnAndRead; pinned by
tests/timed-out.test.ts ("keeps ENOBUFS, which arrives with the same SIGTERM, and ENOENT and EACCES as spawn-failed")). A gate
that exits 1 with stdout that will not parse as JSON is could-not-run
(the `normalizeUnparseableGate` return in `spawnAndRead`, src/gate-runner.ts). Reporting the second as a policy violation
would tell a user their code is at fault when their config is.

A gate that exits 2 AND prints a report on stdout is could-not-run like any
other exit 2, whatever the report says, one that claims status ok and no
findings included. dep-guard 0.23.1 does this when its deny list cannot read
a lockfile. The exit code is judged before the verdict parse is reached
(src/gate-runner.ts#spawnAndRead), so the run raises `conductor/gate-failed`
and never `conductor/gate-output-unparseable`,
`conductor/blocking-count-mismatch` or `conductor/blocking-threshold-unknown`
from that report. Its control-change proposals are reported as not known. Its
stated reason is quoted, and dep-guard's findings are shown as partial
results (next paragraph). Pinned through the CLI for the
dependencies gate, enforced and not, with and without `--trust-base`, by
tests/gate-exit-2-with-report.test.ts ("is gate-failed and could-not-run, never a verdict: %s"),
tests/gate-exit-2-with-report.test.ts ("believes no status, exit code or blocking count in a report that carries findings"),
tests/gate-exit-2-with-report.test.ts ("quotes the could-not-run field of that report as the reason, and nothing else from it"),
tests/gate-exit-2-with-report.test.ts ("says the proposals of that gate are not known on a pull request, rather than counting the report") and
tests/gate-exit-2-with-report.test.ts ("stays exit 2 under --advisory for a report that says everything is fine").
When the file had 33 tests, reading such a report as a completed run turned
32 of them red; the one left was the exit 1 control.

PARTIAL RESULTS ARE SHOWN AND NEVER COUNTED, FOR dep-guard ON EXIT 2 ONLY.
The findings in such a report are carried in a field of their own,
`partialReport` on the gate's outcome
(src/gate-runner.ts#readPartialReport), never in `findings`, which is what the
exit code, the verdict token, the report's counts and the SARIF log read. The
text report prints them under the `conductor/gate-failed` finding, after one
fixed line that says the gate could not finish
(src/output-text.ts#partialReportLines); the summary puts them in the gate's
row in the same terms (scripts/lib/summary.mjs#partialWords), and the pull
request comment carries both. They are not in the SARIF log because an
incomplete list there reads as a complete one: an alert missing from it can be
closed as fixed. A report with no finding, or one the gate's normalizer cannot
read whole, prints nothing and raises nothing. The condition is the first line
of src/gate-runner.ts#readPartialReport: the product is dep-guard and the exit
code is 2. No other gate's output, and no other could-not-run exit of
dep-guard, is read for findings: a gate's stdout on such an exit need not be a
partial scan. vault-guard may join when there is an exit 2 report captured
from its real CLI. Pinned, one test each, by
tests/partial-report.test.ts ("dep-guard on exit 2: shown"),
tests/partial-report.test.ts ("dep-guard on exit 3, with the same report: nothing shown"),
tests/partial-report.test.ts ("vault-guard on exit 2, with a report on stdout: nothing shown") and
tests/partial-report.test.ts ("intent-guard on exit 2, with its blocked JSON: nothing shown, a block reason is not a partial scan").
When the report's threshold is missing or not one the umbrella knows, the lead
line says `blocking threshold not known` in place of a count, every row is
marked `finding`, neither `BLOCKING` nor `report`, and the threshold's text is
not printed:
tests/gate-exit-2-with-report.test.ts ("says the threshold is not known, and marks no finding either way, when it %s").
The rest is pinned by
tests/gate-exit-2-with-report.test.ts ("shows the findings in that report as partial results, under the failed gate (%s)"),
tests/gate-exit-2-with-report.test.ts ("counts none of them, and keeps them out of the SARIF log and the job log (%s)"),
tests/gate-exit-2-with-report.test.ts ("shows nothing from a report with no findings, or from stdout that is no report"),
tests/partial-report.test.ts ("the rest of the report, the token and the SARIF log are the same run without them (enforce %s)") and
tests/partial-report.test.ts ("names them in the gate row as partial and not counted (enforce %s)").
Their text is cleaned line by line, more strictly than a gate that ran:
tests/gate-exit-2-with-report.test.ts ("cleans text from that report: one line each, no workflow command, printable ASCII").

In the partial results only, one package name in several manifests is one
entry with a count and the first three manifests
(src/output-text.ts#groupRepeatedNames), when the rule, the severity, the
blocking mark and the message are the same too:
tests/partial-report.test.ts ("never merges a different %s"). A gate that ran
keeps one line per finding, because the summary adds those lines up to the
report's count line.

What the gate itself said rides along on the could-not-run result as
`couldNotRun.gateSaid`. A gate that wrote JSON is quoted from its `couldNotRun`
field when that field is present (a string, or an object's message and code).
Otherwise a stderr that contains a `note (...)` or `warning (...)` line is
quoted from the last line that is neither. Otherwise it is the first stderr
line that is not informational (a `note:` block, gitleaks' rename-detection
warnings, osv-scanner's progress lines, including its `Loaded filter from:`
line, and its `<path> has unused ignores:` line with the indented ids after
it), preferring a block that
starts at an INCOMPLETE or ERR marker, or for a gate whose output is JSON on
stdout a string `reason` field; absent when every line is informational
(`gateStatedReason`, src/gate-runner.ts#gateStatedReason, whose stderr half is
`statedReasonFromStderr`, src/gate-runner.ts#statedReasonFromStderr, with osv-scanner's
progress patterns at src/gate-runner.ts#OSV_PROGRESS and the unused-ignore
pattern at src/gate-runner.ts#OSV_UNUSED_IGNORES). Two osv-scanner
failures are read ahead of that rule, and only for a gate whose product is
osv-scanner and that exited (not one killed by a signal). The versions read
are osv-scanner 2.4.0 and 2.6.0, whose lines for a failed exchange with the
database start `error when retrieving vulns: ` (2.4.0) and
`Error during extraction: (extracting as vulnmatch/osvdev) ` (2.6.0)
(src/gate-runner.ts#OSV_DATABASE_PREFIX); 2.4.0's second, bare copy of the
same error is not read. Another version that words these lines differently
reads by the first-line rule. First, when a line, wherever it sits, is that
line for its
batch query (`Post "https://api.osv.dev/v1/querybatch"`, never a `Get`
of an advisory, which is sent after the batch query was answered) and the
whole rest of the line is a cause that means no answer came back, the
excerpt is that line from the request on, and `couldNotRun.detail` gains
one fixed sentence saying the database was not reached. The causes,
optionally after `proxyconnect tcp: `, are: connection refused, network is
unreachable, an i/o timeout on the dial or the read, a connection reset by
peer, a DNS lookup that failed (no such host, server misbehaving, i/o
timeout, no answer from DNS server, temporary failure in name resolution),
context deadline exceeded, and an HTTP proxy that refused the CONNECT
(Forbidden, Proxy Authentication Required, each optionally followed by a
space and the proxy's own note). Second (issue 298), when the line is the
database's own answer with an HTTP error status, `client error: status="4xx
..." body=...` or `server error: status="5xx ..." body=...` (optionally
after `max retries exceeded: `), the excerpt is that answer and the detail
gains a different fixed sentence: the query was answered with an error, by
the database or by a proxy in front of it, and nothing was checked. It does
not say which: a TLS-intercepting proxy that answers 403 with its own page
prints the same line as the database's own 403, so stderr cannot tell the
two apart. Neither sentence names osv-scanner.toml. When osv-scanner
also printed `Ignored invalid config file at <path> because: ...` (it
skipped an osv-scanner.toml it could not use, and exits 130), that line is
the excerpt instead, since that failure is about the file
(src/gate-runner.ts#OSV_CONFIG_IGNORED); with two such lines, the first.
The request or the answer is then not quoted: the excerpt is one line and
the cut at 160 characters leaves no room for both, the sentence in the
detail already says the database was not reached or answered with an error,
and the `conductor/gate-failed` finding carries the whole stderr, which
shows both causes. The unused-ignores block is only its entries: it ends at
the first line that is not an indented `- <id>`, so an indented error after
it is still read. A TLS failure and every other
cause read by the first-line rule, unchanged. The line is matched after
colour codes, control characters and a CRLF line end are removed
(`osvDatabaseReason`, src/gate-runner.ts#osvDatabaseReason, with the
patterns at src/gate-runner.ts#OSV_UNREACHABLE and
src/gate-runner.ts#OSV_DATABASE_ERROR, the causes at
src/gate-runner.ts#OSV_NO_ANSWER_CAUSES and the sentences at
src/gate-runner.ts#OSV_UNREACHABLE_DETAIL and
src/gate-runner.ts#OSV_DATABASE_ERROR_DETAIL). osv-scanner's stderr is untrusted
text, so nothing from it enters either sentence, and the finding for the gate
does not carry them. The excerpt is sanitised to ASCII and cut to 160
characters. It is read after the exit code has been
judged and never changes the outcome or the exit code, and its absence is
not an error. The rule is pinned case by case against captured bytes by
tests/stated-reason.test.ts ("captured vault-guard 1.10.0 INCOMPLETE: joins the file lines across the colour-only blank line"),
tests/stated-reason.test.ts ("the captured note block then a plain reason (constructed): the continuation lines are skipped too"),
tests/stated-reason.test.ts ("a note block, a blank line, then an indented real reason (constructed): the reason is chosen") and, for
osv-scanner (audit 2026-10-18 N4, whose first line is always its walk
banner), tests/stated-reason.test.ts ("captured osv-scanner 2.4.0 truncated lockfile: the extraction error, never the progress lines"), tests/stated-reason.test.ts ("osv-scanner progress lines then a plain failure line (constructed from the capture): the failure line") and tests/stated-reason.test.ts ("osv-scanner progress lines alone (cut from the capture): no excerpt at all"); disabling the osv rule
turned those three red. The unreachable database and the database's error
answer are pinned against osv-scanner 2.4.0 and 2.6.0 bytes captured from
the release binaries, each with and without an osv-scanner.toml, by
tests/stated-reason.test.ts ("osv-scanner that could not reach its database"),
which keeps the captures from pull requests 296 and 299 as cases, and also
pins each accepted cause (constructed in Go's wording, beside
the captured ones), that a TLS failure, a `Get`, another host or
path, another extractor, text before or after the line, a signal and
another gate all read as they did, that an invalid osv-scanner.toml is
named, and that the run still exits 2 with the
same finding. 2.4.0's database answers are constructed from its captured
line shape, because 2.4.0 on macOS would not accept the test certificate
that 2.6.0 accepted. Its purity
by tests/stated-reason.test.ts ("gateSaid is read nowhere in the exit code, the run composition or the verdict token") and
tests/stated-reason.test.ts ("a gate-error outcome over every captured input is the first-line rule outcome, gateSaid aside"). Also pinned
by tests/gate-runner.test.ts ("carries the first stderr line of an exit 2
gate as a bounded, sanitised excerpt"), tests/gate-runner.test.ts ("falls back to a reason field in
stdout JSON when stderr is empty, and never changes the exit 2") and tests/gate-runner.test.ts
("carries no excerpt, and does not throw, when an exit 2 gate printed nothing
usable"). The dep-guard preference is pinned by
tests/stated-reason.test.ts ("a stderr with notes first and the error last quotes the error"),
tests/stated-reason.test.ts ("a gate with JSON couldNotRun quotes that") and
tests/stated-reason.test.ts ("a stderr with only one line is unchanged"). The excerpt is also written to the job log on stderr in the per-gate
log line, cleaned and capped.

Pinned by tests/gate-runner.test.ts ("treats exit 2 as could-not-run
rather than as a policy violation") and tests/gate-runner.test.ts ("treats exit 1 with
unparseable stdout as could-not-run, the rejected-config shape"), and end
to end by tests/run.test.ts ("is visible as an umbrella finding, so it reaches the published format too") and tests/run.test.ts ("reaches gate-output-unparseable too, which is the same reader problem"), and by
tests/cli.test.ts ("prints no stack frames when a gate exits with its could-not-run code"), which asserts the CLI exits 2.

A TIMED-OUT GATE'S REPORT IS NEVER READ, AND ITS STATUS IS NEVER A VERDICT.
The spawn-error branch is the first thing read after spawnSync returns and
tests the error code alone (src/gate-runner.ts#spawnAndRead); a child that
handled SIGTERM can return status 0 or its blocked code with a clean or
complete report, and the outcome's exitCode is null whatever the status
was. The report path is a fresh directory removed on every path (the
`finally` at src/gate-runner.ts#runGateInner). Pinned by
tests/timed-out.test.ts ("reads ETIMEDOUT as timed-out when the child handled SIGTERM and exited 0, signal null"), tests/timed-out.test.ts ("reads ETIMEDOUT as timed-out when the child exited 3, its blocked code, signal null"), and against real child processes by
tests/timed-out.test.ts ("never reads a clean report written in the trap, with exit 0"), tests/timed-out.test.ts ("never reads a one-finding report written in the trap with exit 3, the blocked code"),
tests/timed-out.test.ts ("never reads clean JSON printed before the deadline") and tests/timed-out.test.ts ("never reads a complete, valid one-finding report"), each of which also asserts the work directory is gone.

A VERSION PROBE OR AN INTENT PREPARATION STEP THAT TIMES OUT IS
`timed-out`, never an unreadable version and never preparation-failed; a
timed-out probe stops the gate before the scan (src/gate-runner.ts#runGateInner),
and is enforced on a trust-base run. The preparation's steps report it
through `timedOutStep` (src/intent-prepare.ts#timedOutStep) and
`preparationTimedOut` (src/gate-runner.ts#preparationTimedOut, mapped at
src/run.ts#runAll). Pinned by tests/gate-runner-timeout.test.ts ("stops the gate at the probe on a local run, and never spawns the scan"),
tests/gate-runner-timeout.test.ts ("is enforced on a trust-base run under enforce: false, and is not trust-base-unverified") and, for import-spec and
freeze, the generated cases at tests/gate-runner-timeout.test.ts (describe block "a version probe or a preparation step stopped at the limit is timed-out").

ONE FUNCTION RESOLVES A GATE'S TIME LIMIT, AND EVERY SPAWN OF THAT GATE GETS
THE FULL LIMIT. `resolveTimeLimit` (src/gate-runner.ts#resolveTimeLimit): the test
hook, then the policy's `timeout-seconds`, then the product default. runGate
calls it (src/gate-runner.ts#runGateInner) and run.ts calls the same function for the
intent preparation (src/run.ts#runAll); `IntentPrepareOptions.timeoutMs` is
required (src/intent-prepare.ts#IntentPrepareOptions), so the type checker, not a test, keeps
a fallback from coming back. Pinned by tests/timed-out.test.ts ("takes the test hook first, then the policy, then the profile default"),
tests/timed-out.test.ts ("is the only expression in src that turns timeoutSeconds or a profile timeoutMs into a limit"),
tests/gate-runner-timeout.test.ts ("sends 30 s to the probe, import-spec, freeze and check alike") and tests/gate-runner-timeout.test.ts ("gets the policy limit too, not the profile constant").

`options.timeout` on the secrets-history gate is gitleaks' own deadline, and
the `conductor/option-is-gate-own` note saying so lives on the OUTCOME
(`gateOwnOption`, set on `progress` before any spawn,
src/gate-runner.ts#runGateInner), not in `run.diagnostics`, because every
could-not-run outcome carries an empty run and the gate-error gitleaks' own
deadline produces is exactly the outcome that needs it. Pinned by
tests/gate-runner-timeout.test.ts ("keeps the note on the gate-error that gitleaks own deadline produces, in text and in SARIF").

KNOWN-OPEN, limits documented rather than behaviour the code promises, so
not pinned:

- The time limit is a SIGTERM deadline, not a hard bound. spawnSync sends
  SIGTERM and waits; it never escalates to SIGKILL, so a gate that ignores
  SIGTERM holds the run until it exits on its own.
- A stopped gate's own children are not killed. spawnSync has no detached
  option, so there is no process group to signal; a gate behind a
  shell-wrapper command can keep running after it is reported timed-out. A
  group kill would need an async spawn, signal forwarding in the hook, and
  taskkill on Windows; not done in 0.10.0.
- gitleaks' own --timeout (options.timeout) always ends in exit 1, which is
  could-not-run whether or not a leak was found before the deadline. Leaks
  found before it are never shown as findings, because the report is not
  read on a could-not-run path; only the echoed stderr line "N leaks found
  in partial scan" mentions them.

AGENTS.md and README.md both used to say the umbrella raises no findings
of its own "beyond conductor/gate-missing". That was false and always had
been: the union at src/normalize.ts#GateProblemRule has three members, and the
README named `conductor/gate-failed` elsewhere in the same document.
Three, plus the two normalization diagnostics, is the number, and both
documents now list all five (AGENTS.md:12-16, README.md:1173-1178).

The README half of that pair was pointing at the wrong place and had been
since it was written. It named the paragraph about mirroring the Action's
inputs into the pull request comment step, which has nothing to do with the
umbrella's own findings; the list of five is in the "what is in and what is
out" section. Found in 0.3.0 by doing what the top of this file asks and
reading the body at the cited line rather than trusting the number.

## runGate is total

`runGate` never throws. That is a contract and not a hope, and the reason
is structural: the caller maps over the enabled gates in order
(src/run.ts#runAll), so an escaping error does not merely lose one gate's
report, it loses every gate after it. What still escapes `runGate` is one
line on stderr and exit 2 (`fail` in src/cli.ts#fail, reached from the
run action's catch and from `main`), which is could-not-run, not "a gate
blocked".

The backstop is the `catch` in `runGate` itself, around `runGateInner`. The
`catch` around the `normalizeFor` call in `spawnAndRead` is deliberately NOT
narrowed to `NormalizeError`: that narrowing was the original defect, when
a normalizer reading a property off a null array element threw a
`TypeError`, which escaped everything. The normalizers now validate every
field they read before reading it (src/normalize.ts#fail and src/normalize.ts#needRecord and src/normalize.ts#needArray and src/normalize.ts#needString and src/normalize.ts#needNumber and src/normalize.ts#optionalString and src/normalize.ts#optionalDetails and src/normalize.ts#needStringArray), and the broad
catch is the second line of that defence rather than the only one. The two
catches in `spawnAndRead` around the external tools' base-ref config
(`nestedConfigProposals` and `materializeExternalConfig`) ARE narrowed, to
`ExternalConfigError`, which becomes `preparation-failed`; anything else
they meet is rethrown, and lands in the `runGate` backstop as could-not-run.

Pinned by tests/gate-runner-total.test.ts ("turns a TypeError thrown while
normalizing into could-not-run, with no stack") and
tests/gate-runner-total.test.ts ("runs every gate after the one whose
normalizer threw, and the run exits 2"), which go red with the normalization
catch narrowed to `NormalizeError` and the backstop made to rethrow; and by
tests/gate-runner-total.test.ts ("turns an error thrown before normalization
into could-not-run through the outer backstop"), which goes red with the
backstop alone defeated. They mock a module to throw a non-`NormalizeError`,
because a malformed payload now raises a `NormalizeError` and reaches
neither catch.

## Where the tool refuses rather than guesses

The umbrella has no built-in default policy. A missing `.guardrails.yaml`
is a `PolicyError` naming the file and telling the user to run
`conductor init` (src/policy.ts#loadPolicy). A run that gates a commit has to
be explainable from a file in the repository rather than from something
compiled into a binary. Pinned by tests/cli.test.ts ("prints a one-line message and no stack when there is no policy file at all").

An unusable changed-path set fails closed. `changedPathsSince` returns a
failure rather than an empty list on any git error, because an empty path
set is indistinguishable from a clean run. A change set that `--paths`
cannot carry stays clearable rather than being refused outright
(`pathsFlagRefusal` and `orderForPathsFlag` in src/intent-base.ts,
`intentChangeChannel` in src/gate-runner.ts). For a native contract on
intent-guard 1.8.1 or later the gate is handed its own `--base`, which
reads the paths from git, so a comma, a backslash, edge whitespace or a
leading "-" is judged. Below that, `--paths` is led by a path that does
not start with "-", and the run is refused only when a path has a comma,
a backslash or edge whitespace, or every path starts with "-"; the
refusal says to upgrade the gate. For an imported contract `--paths` is
the only channel, and the refusal says to freeze the contract on the base
branch. A space in the middle of a filename is ordinary and passes through
untouched. Pinned by tests/intent-run.test.ts ("hands a native contract
to intent-guard's own --base from 1.8.1, so a dash-leading path is
judged"), tests/intent-run.test.ts ("below 1.8.1, leads the --paths list
with a path that does not start with a dash"), tests/intent-run.test.ts
("below 1.8.1, refuses only when every path starts with a dash, and says
how to clear it") and tests/intent-run.test.ts ("refuses a comma in a
path for an imported contract, saying how to clear it").

A missing umbrella binary blocks the commit. The generated hook exits 1
rather than warning and letting the commit through (src/init.ts#HOOK).
A guardrail that switches itself off when the tool is missing is a
guardrail an attacker turns off by making the tool missing. The hook says
two different things depending on whether git was available to locate
`node_modules/.bin`, because "git is not on this hook's PATH" and
"conductor is not installed" send a reader to two different fixes, and a
third when the runtime init recorded is gone, naming that path (issue 215).
Each is one sentence, the hook's last line, ending in the fix.

The coverage here is uneven and worth stating precisely, because the two
halves are pinned differently. That the commit is REFUSED is pinned by
tests/init.test.ts ("fails closed when the umbrella binary is missing, and blocks the commit") and tests/init.test.ts ("still fails closed when there is no conductor in node_modules either"), which drive a real `git commit` with no
conductor anywhere and assert git's own status is non-zero and the
message says NOT checked. That the HOOK ITSELF exits 1 is asserted in one
place only, tests/init.test.ts ("says git is missing rather than blaming conductor, when git is missing"), and only on the git-missing branch:
it runs the hook directly and asserts `run.status` is 1. Nothing asserts
the hook's own exit code on the ordinary "conductor: command not found"
branch, where a hook that exited 127 or 2 would still make the commit
fail and still pass those tests. The message on that branch IS pinned
(tests/init.test.ts ("fails closed when the umbrella binary is missing, and blocks the commit")). A neighbouring test also asserts `run.status`
is 1 (tests/init.test.ts ("asks git for the root rather than assuming the hook runs from it")), but that 1 is passed through from the
stub conductor it installs and is not this branch of the hook at all.

An unknown `--stage` is a usage error and never a silent full run
(`parseStage`, src/cli.ts#parseStage). Both directions of the quiet failure look like
success: a typo that runs every gate reads as a passing build with more
coverage than it has, and a typo that runs none reads as a passing build
with no coverage at all. Pinned by tests/cli.test.ts ("refuses an unknown stage with exit 2 rather than quietly running everything").

One place reads the same file two ways, on purpose, and the reason is
worth stating because it used to be an asymmetry rather than a decision.
`readManifest` treats an unparseable manifest as a missing one, because
"the record is unreadable" is not evidence that a file on disk is the
umbrella's (src/init-manifest.ts#readManifest). `revertInit` does NOT reuse it, because
revert has to tell the two apart: a missing manifest means there is no
record to act on, an unreadable one means there is a record and it cannot
be trusted, and those send a reader to different fixes. It answers
`no-manifest` for the first and `manifest-unreadable` for the second, and
removes nothing either way (src/init.ts#revertInit).

What `manifest-unreadable` actually covers is narrower than the names
above suggest. It is raised when the file does not PARSE at all:
truncation, conflict markers left behind by a bad merge, anything
`JSON.parse` itself rejects (src/init.ts#revertInit). It is not raised for
valid JSON of the wrong shape: an empty object, a `files` key that is
`null`, a manifest missing `files` entirely all parse cleanly and then
reach `manifest.files.map` a few lines later, where they throw a raw
TypeError instead of returning either named conflict. That reaches the
user as a one-line exit 2 with a runtime message, which is the pre-fix
behaviour the rest of this section describes as fixed; it is not, for
this shape of file. `recordedHookSha` (src/init-manifest.ts#recordedHookSha) makes the same
shape assumption on the init side, and that one predates this release.

`revertInit` used to parse that file with a bare `JSON.parse` and no
guard, so a corrupt manifest made `--revert` throw. The throw was caught
in `main` and printed as one line with exit 2 (src/cli.ts#main), so
nothing leaked a stack, but the message was a JSON parser's: a user whose
manifest was truncated by a crash or a bad merge got `Unexpected end of
JSON input` and no indication which file was unreadable or that the fix
is to repair or delete it by hand. Nothing pinned it, because every test
that touched the manifest wrote valid JSON back. Now pinned by
tests/init.test.ts ("refuses when the manifest will not parse, and says so as a conflict").

## The gates are installed without scripts, and verified before they are trusted

The four packages this action installs are CONTROL INPUTS: they decide whether a
pull request may merge. Two properties follow, and both are properties of the
install step rather than of any gate.

`--ignore-scripts`, because the step runs on a runner holding the job's token.
Without it every package in the resolved tree gets arbitrary code execution
there on every run, which is a strange amount of trust to extend from the tools
whose job is deciding whether this repository can be trusted. Checked against
the real registry rather than assumed to carry over from one gate: all four
install and report their own versions correctly with the flag set.

A ROOT MANIFEST, and it is load-bearing rather than tidiness. `npm audit
signatures` audits the tree's EDGES OUT, and a global install leaves
`<prefix>/lib` with a `node_modules` and no manifest, so the root declares
nothing and the four packages just installed sit on the far end of no edge.
Without it the audit covers their dependencies and SKIPS ALL FOUR GATES.
Measured on this exact tree: 32 signatures and 8 attestations without the file,
36 and 12 with it, and the four missing ones are the gates. The single-package
version of this step shipped in vault-guard without the manifest and recorded
the short count as evidence that it worked.

WHAT THE VERIFICATION PROVES, narrowly, because the obvious summary is wrong. It
asks the registry for each name and version in the tree and checks the signature
served back. It does NOT read the installed files, so a tampered install is
invisible to it. It does NOT defeat a compromised registry, which signs what it
serves. And a MISSING attestation is not a failure, only a missing or invalid
signature is, so it does not require provenance despite all four packages
publishing it. What remains is that every name and version in the tree, gates
included, has to be one npmjs currently serves with a valid signature.

THE CLIENT HAS A FLOOR, AND IT IS npm 10.5.2. `npm audit signatures` is not
version-stable: below 10.5.2 it fails on a CLEAN install of these very
packages, because the client's bundled keys and TUF root are stale. On 10.5.0
it says "Someone might have tampered with these packages", naming ours; on
10.2.4 it is `EEXPIREDSIGNATUREKEY`. Bisected against a real four-gate install,
with a cold cache and a fresh home so no newer client could have primed the TUF
root or the key set: 8.19.4, 9.9.4, 10.2.4, 10.5.0 and 10.5.1 fail; 10.5.2 and
later pass, and 10.5.2 verifies the same package and attestation counts as
current npm rather than a reduced set. That band maps to Node 18.19.x and 20.10
through 20.12. An earlier draft of this paragraph put the floor at 10.6.0, from
a bisection that tested 10.5.0 and then 10.6.0 and never tested what lay
between: Node 20.13.0 and 20.13.1 ship npm 10.5.2, so that floor refused
working clients while telling them they could not verify.

**A BARE MAJOR DOES NOT CLEAR THE FLOOR.** Node 22.0.0 ships npm 10.5.1, inside
the failing band, and `setup-node` satisfies a major-only spec from the runner's
tool cache when it can. The sibling actions pin `node-version: '22'` and still
carry this floor for that reason: an earlier version of that wave left it out on
the grounds that the pin covered it, and it does not.

The floor extracts the first version-shaped token rather than validating the
string and then splitting it. A `grep -Eq` shape check matches PER LINE while
the arithmetic reads the WHOLE string, so a client printing an upgrade notice
above its version passed the check and then failed the comparison, leaving the
floor skipped. That shipped twice here. An output with no version in it is
refused, because a guard that fails open when it cannot see is not a guard.

KNOWN CONSEQUENCE OF FAILING CLOSED: a runner pointed at a mirror or proxy that
does not serve `/-/npm/v1/keys`, or a sigstore outage, installs fine and then
fails this step with `EMISSINGSIGNATUREKEY`. Documented in the README rather
than left to be discovered from a red required check.

**Enforced by:** `tests/action.test.ts`, which runs the real install script
against a stubbed npm and asserts the full argv in order (so a second npm
invocation cannot be added or removed unnoticed), that the manifest names all
four packages, and that a version override reaches the manifest as well as the
install.

A precision that matters, because the obvious reading is wrong: the audit
resolves each edge BY NAME and audits the version on disk. A manifest declaring
a wrong or nonexistent version still audits the installed one and exits 0, and a
manifest naming a package that is not installed is skipped silently, also
exiting 0. So the NAMES are what make the check cover the gates; the version
assertions keep the file from drifting away from the install, and are not
themselves a security property. The stub is npm, so these prove the action ASKS; the counts
above are what a real npm does.

## On a pull request, no version input may pin BACKWARD

New in the v0.4.3 action tag. The shape check above asks whether each of the
four inputs is an exact version. It says nothing about WHICH one, and it is not
the control for version choice. On a same-repo `pull_request` event GitHub runs
the workflow file from the HEAD, so all four inputs are written by the pull
request being judged. Once a gate has two published versions that is a bypass
with an innocent shape: deleting a control reads as deleting a control, while
`intent-guard-version: 1.4.0` reads as version management. It is not
hypothetical here, because this tag ships intent-guard 1.8.1 and 1.4.0 is
published.

So where `GITHUB_BASE_REF` is non-empty the validate step refuses any of the
four inputs naming a version BELOW the one this action tag ships, and accepts
anything at or above it. Pinning FORWARD stays allowed, which is the direction
the inputs exist for. That rests on an ASSUMPTION the rule does not enforce:
that a newer gate is at least as strict. Nothing bounds a forward pin, so a
version ahead of the tag's is accepted whatever its rules turn out to be.

Five properties, each load-bearing:

- `TAG_<GATE>_MAJOR/MINOR/PATCH` in `action.yml` are SEPARATE constants from any
  floor, and must not be merged with one even where they hold the same number.
  `TRUST_BASE_MIN_VERSION` in `src/gate-runner.ts` is the oldest build of each
  gate conductor runs on a pull-request run, however it was installed; a
  build below it is could-not-run there. The TAG constants are the tested
  versions this TAG ships. One constant serving both is how raising one
  silently raises the other. On `main` the two differ for dep-guard (TAG
  constant 0.24.0, floor 0.10.1), vault-guard (TAG constant 1.17.0, floor
  1.9.1) and intent-guard (TAG constant 1.15.0, floor 1.8.1); a tag that ships
  a newer gate raises the TAG constants and need not raise the floor. The
  `FLOOR_<GATE>` and `FLOOR_CONDUCTOR` constants of the every-event floor,
  in the section after this one, are a third set and are not merged with
  either.
- The comparison is against those hardcoded constants, never against anything
  derived from an input. An input looks identical whether a consumer pinned the
  current version or the default supplied it, so the step cannot tell a pin from
  a default; the constant is the only source of truth. It is trustworthy because
  `action.yml` comes from the ref the consumer's workflow names, not from the
  pull request's tree. That holds for `vaultcompasshq/conductor` at a ref and
  NOT for a local-path reference, which reads `action.yml` out of the pull
  request's own tree. This repository's own workflows do not use the action.
- One comparison function, called four times. Four hand-written copies would be
  four places for one to drift into a weaker shape, on a check where the weaker
  shape is the failure.
- The event test is `GITHUB_BASE_REF` being non-empty, the same one the run step
  uses to decide whether to pass `--trust-base`, rather than a second detector
  to keep in step. A same-repo pull request's author writes the workflow file, so
  the obvious bypass is `env: GITHUB_BASE_REF: ""` at job level, and TWO separate
  things close it. First, the validate step DECLARES
  `GITHUB_BASE_REF: ${{ github.base_ref }}` in its own `env:` mapping, the same
  spelling the gates step uses. A step-level entry wins over a job-level one, and
  `github.base_ref` is read out of the event payload rather than out of anything
  the workflow author writes, so the value cannot come from the workflow file.
  Second, as a further line of defence the step does not depend on, GitHub
  documents that the default `GITHUB_*` and `RUNNER_*` variables cannot be
  overwritten and that such an assignment is ignored
  (https://docs.github.com/en/actions/reference/workflows-and-actions/variables).
  The guarantee is recorded here as a second, separate line of defence, not as
  the sole control either form is depended on. The declared form is defense in
  depth and is stronger than a bare read of the runner default, because its
  value comes from the event payload rather than from anything a workflow
  author can write, but it is not absolute immunity: a job-level
  `env: BASH_ENV: <a file>` that runs `unset GITHUB_BASE_REF` would still
  defeat it, because BASH_ENV is sourced before the step script runs and is
  not itself one of the GITHUB_*/RUNNER_* variables the no-overwrite guarantee
  covers.
- Written accept-only-if, not refuse-if, for the same reason as the npm floor:
  `[` exits 2 on a malformed or out-of-range comparison and an `if` reads 2 as
  false, so a refuse-if shape turns an arithmetic error into permission.

**What this does NOT cover, stated because the obvious summary is wider than the
rule.** It closes pinning backward on a SAME-REPO pull request, and nothing
else.

- Not forks, and on forks the rule costs something rather than merely doing
  nothing. A fork's `pull_request` run uses the BASE repository's workflow file,
  so a fork author never writes the pins that judge them and there is no hole
  there to close. But `GITHUB_BASE_REF` IS set on a fork pull request, so the
  check fires anyway and judges the base repository's own trusted workflow file.
  A maintainer's deliberate backward pin there fails EVERY fork pull-request
  run: a false refusal, on a pin nobody untrusted wrote. The remedy is the same
  as for any consumer, which is to remove the input.
- Not a pull request that deletes the step, moves the `uses:` pin to an older
  action tag, or edits the job away. Those are workflow-file edits, and the
  control is branch protection on the base branch with review required for
  `.github/workflows`. Nothing in `action.yml` can substitute for it, and this
  entry claims no more than the rest of this file does about that boundary.
- Not push events. The rule fires exactly where `GITHUB_BASE_REF` is set, which
  is `pull_request` and `pull_request_target`; push runs are out of scope of
  THIS rule. All four inputs also meet the every-event floor in the next
  section, which is a fixed number and not what the tag ships. Read that as SCOPE, not as
  safety: a push to an UNPROTECTED branch runs that branch's own workflow file,
  written by the same author, with `GITHUB_BASE_REF` empty, so it is as
  author-controlled as a pull request and the rule does not cover it.
- Not `merge_group` events. `GITHUB_BASE_REF` is set on `pull_request` and
  `pull_request_target` only, so on a merge-queue run it is empty and the check
  does not fire, while the merge-queue branch carries the pull request's commits
  and its workflow file. A consumer whose ONLY required check runs on
  `merge_group` therefore gets nothing from this rule. Where the `pull_request`
  run is also required, it still catches the pin before the queue is reached.
- Not the version the gates are compared against being right. The constants say
  what this tag ships, not what is good.

**Enforced by:** the `refuses a pull request that pins a gate backward` cases in
`tests/action.test.ts`. EVERY ONE of the four inputs has real published versions
below its constant, so the UNMODIFIED step refuses real pins today and the cases
say so with real numbers: `conductor-version: 0.3.0`, `dep-guard-version: 0.5.0`,
`vault-guard-version: 1.6.0` and `intent-guard-version: 1.4.0` are each driven
through the shipped step text and refused on a pull-request run. With
`GITHUB_BASE_REF` unset, since 1.5.0 all four pins are refused there by the
floor in the next section, in its words and not this rule's. There were 68 such pins at v0.8.1: the registry count of
2026-10-04 (13 conductor versions below 0.8.0, 12 dep-guard below 0.10.0, 27
vault-guard below 1.9.0 and 10 intent-guard below 1.8.0) plus the versions each
constant has since passed (0.8.0; 0.10.0, 0.10.1 and the withdrawn 0.11.0;
1.9.0; 1.8.0), giving 14, 15, 28 and 11. Counted again on 2026-12-27 against
the 1.5.0 constants, every published version of each is below its constant: 39
conductor, 35 dep-guard, 47 vault-guard and 24 intent-guard, 145 pins. Counted
again on 2026-12-30 against the 1.6.0 constants: 40 conductor (every one
published), 35 dep-guard, 48 vault-guard and 25 intent-guard, 148 pins. Three
of those, conductor 1.5.0, vault-guard 1.16.0 and intent-guard 1.14.0, are at
their every-event floor, so they are refused on a pull request and accepted
off one, which the unmodified step is driven to show. Counted again on
2027-01-02 against the 1.7.0 constants: 41 conductor (every one published),
35 dep-guard, 48 vault-guard and 25 intent-guard, 149 pins. Conductor 1.6.0
is above its every-event floor and below its constant, so it too is refused
on a pull request and accepted off one, and is driven the same way. Since
1.5.0 every constant ends in patch 0, so the same-minor lower-patch arm of the
comparison is driven on a copy of the step with one patch advanced.

A second set of cases drives a COPY of the step with one constant advanced a
minor version, which is the action as it will be the day a newer gate ships.
That device is there to prove DRIFT-FORWARD behaviour, that the comparison
follows the constant rather than a number frozen into the test, and not because
the rule would otherwise be unobservable. Each copy asserts the replacement
MATCHED, so deleting or renaming a constant turns those red rather than quietly
re-testing the unmodified step. Plus a drift case tying each constant to its
input's default, a `1.10.0` case on the accepted side that a lexicographic
comparison would refuse, a case asserting the step declares
`GITHUB_BASE_REF: ${{ github.base_ref }}` in its `env:` mapping, and a text case
pinning the accept-only-if shape and the event gate in order.

## On every event, no version input may name a version below its floor

New in 1.5.0. The backward-pin rule above holds on a pull request only, so on
a push, a schedule or a merge queue a version input could still install any
published version. The validate step now also refuses a `conductor-version`
below 1.5.0, a `dep-guard-version` below 0.24.0, a `vault-guard-version`
below 1.16.0 and an `intent-guard-version` below 1.14.0 on EVERY event,
before anything is installed. Each of the three gate versions is the first
release of its gate with the checks this tag relies on; an older gate chosen
through an input would run without them. The umbrella has a floor for the
same reason: an older umbrella chosen through the input would run without
them too. Its message calls it the umbrella, since it is not a gate.

Four properties:

- `FLOOR_<GATE>_MAJOR/MINOR/PATCH` and `FLOOR_CONDUCTOR_MAJOR/MINOR/PATCH`
  in `action.yml` are their own constants. They are not the TAG constants,
  though at 1.5.0 each pair held the same number, and they are not
  `TRUST_BASE_MIN_VERSION`. At 1.6.0 the TAG constants of the umbrella,
  vault-guard and intent-guard moved on and no floor did, and at 1.7.0 the
  umbrella's moved again with no floor. A tag that ships a
  newer gate or umbrella raises its TAG constant and leaves the floor, unless
  that release too is one an older version must not stand in for.
- Each floor is at or below its TAG constant, so the default clears it and
  nothing the pull-request rule accepts is below it. A test holds that.
- The check runs after the pull-request rule, so a backward pin on a pull
  request gets that rule's message, and it reports every input below its floor
  before exiting 1.
- It calls the same comparison function as the pull-request rule, written
  accept-only-if: a comparison that errors leaves the input refused.

**What this does NOT cover.** A gate the repository installs itself, or a
`conductor run` outside the Action: the floor is in `action.yml`, and `conductor run` runs the gate it finds (on a run with a
trust base, down to `TRUST_BASE_MIN_VERSION`). A workflow on an older action
tag, whose `action.yml` has no floor. And, as for every check in this file, a
change that edits the workflow or the action reference itself.

**Enforced by:** tests/action.test.ts ("action.yml refuses a version input below its floor on every event"),
which drives the unmodified step with real published versions below each
floor, with and without `GITHUB_BASE_REF`, and a copy of the step with one
floor raised.

## The pull-request trust boundary: the rules come from the base ref

New in 0.3.0. Every gate reads its own rules out of the repository it is
judging, and on a pull request the author controls that repository. The
umbrella's version is the sharpest in the family because its policy file
can name a program to run: one commit could point a gate's `command:` at a
script the same commit added, or set `enabled: false` on the gate that
would have caught what else was in it, and the report said the run was
clean. The gate ran. It ran the pull request's own program under the pull
request's own rules.

With `--trust-base <ref>` the policy is read from that ref and the head
tree is judged against it (`policyForRun` in src/cli.ts, reading through
`readFileAtRef` in src/trust-base.ts). THE HEAD'S POLICY FILE IS NEVER
PARSED INTO THE RUN THAT DECIDES in that mode, which is the whole of the
fix. It is read for three things, and none can change what that run does: a
comparison so the difference can be reported; when the ref itself cannot be
used, an inventory of gate names so the report can say which gates did not
run; and, when it parses, a preview policy (`previewPolicy`,
src/policy-diff.ts) that takes only `enabled`, `stage` and `enforce` from
it, for the preview under the proposed rules, which decides nothing (see the
subsection of that name below). Pinned by tests/policy-diff.test.ts ("takes
only enabled, stage and enforce from the head"). For the comparison and the
preview the head file is parsed into a local variable of `policyForRun`, and
that parsed document is used by `diffPolicies` and `previewPolicy`
(src/policy-diff.ts) and by nothing else: it is never handed to the run that
decides the exit code, the verdict token and the report's first four lines,
and a head that will not parse gives null, not an error.

ONE EXCEPTION SINCE ISSUE 101, and it is not a run that decides: when the
base has no policy file at all and `--adoption-proposal` was given, the run
is of the policy the pull request adds, through the same `previewPolicy`
subset, and it enforces nothing. See "The adoption proposal" at the end of
this file for when that is allowed and what it may exit with.

READS ONLY, AND NEVER INTO THE REPOSITORY: `git rev-parse`, `git show-ref`,
`git rev-list`, `git ls-tree` and `git cat-file`. No checkout switch, no
worktree, no stash, no write of any kind (the header of src/trust-base.ts
states the rule; `resolveRev` and `readFileAtRef` are the readers). An
umbrella that moved somebody's HEAD to do its job would be a worse bug than
the one it fixes.

ONE READER FOR A FILE AT A REF, AND ABSENT, FILE AND ERROR KEPT APART.
`readFileAtRef` looks the path up in the ref's tree with
`git ls-tree <ref> -- ./<path>` and reads the blob by id with
`git cat-file blob`, so a file name is never read as part of a revision. A
listing that succeeds and names nothing is absent; a failed listing, an
entry that is not a regular file (a symlink, a directory, a submodule), a
symlink or submodule at any directory above the path, and a blob git cannot
return are each an error. No
caller turns an error into empty text or a default: the base policy read
refuses the run with the true reason (`policyForRun`), and an external
tool's base config, ignore file or extended file throws
`ExternalConfigError`, so the neutral config is used only when the base
carries none, and the proposal line then says the neutral stand-in was used
rather than the base copy (`materializeExternalConfig`). Every git-calling
function in src/trust-base.ts and `changedPathsSince` refuses a dash-leading
revision itself and ends its revisions with `--` where the command takes
paths; `--end-of-options` is not used. Pinned by tests/trust-base.test.ts
("reads the right file when the working tree holds a file named like the
revision and path"), tests/trust-base.test.ts ("answers error, never absent
or empty, for a symlink entry"), tests/trust-base.test.ts ("answers error
when the tree lists a blob git does not have"), tests/cli.test.ts ("refuses
with the true reason when the base policy cannot be read, never as absent"),
tests/gate-runner.test.ts ("is could-not-run, and never spawns gitleaks,
when the base config exists but cannot be read"), tests/intent-base.test.ts
("lists the change when the working tree holds a file named like the range")
and tests/trust-base.test.ts ("keeps the first-parent exception when the
base carries a file named HEAD"). Every such refusal for the policy, an
external tool's config or the intent contract ends with how it is cleared
(`unreadableBaseRemedy` in src/trust-base.ts): make the file a regular file
on the base branch, merged by someone allowed to merge without this check,
since the fixing pull request is judged against the same base. Pinned by
tests/trust-base.test.ts ("answers error, never absent, for a path below a
symlinked or submodule directory") and tests/intent-prepare.test.ts ("is
could-not-run at contract-source, with the remedy, when the base state
directory is a symlinked directory").

ON A RUN WITH A TRUST BASE, PATH HOLDS ONLY ABSOLUTE ENTRIES, AND CONDUCTOR'S
GIT IS OUTSIDE THE WORK TREE. Before any git call the CLI removes empty and
relative PATH entries, for itself and for every child, and prints one
notice naming them. It then pins git to the first git on PATH whose real
path is outside the work tree (found without running git, and checked again
against the root git reports); with none, the run is could-not-run, saying
to put git's own directory on PATH (`pinPathForTrustBase` in src/cli.ts,
`pinGitOutside` and `runGit` in src/git.ts). Every conductor git call runs
that program, the two startup calls that find the repository root
included, and sets GIT_NO_REPLACE_OBJECTS. An absolute PATH entry inside the
tree is kept for gates, which the program check governs. A gate that can
then no longer be found is the ordinary gate-missing outcome. Runs without
a trust base keep PATH as given. Pinned by tests/git.test.ts ("pins an
absolute program, so a git that appears on PATH afterwards never runs"),
tests/git.test.ts ("skips a git whose real path is inside the excluded work
tree, including through a symlink"), tests/cli.test.ts ("never runs a git
the pull request committed through an empty PATH entry, and says what it
removed"), tests/cli.test.ts ("pins the first git outside the repository,
skipping one an absolute PATH entry finds inside it"), tests/cli.test.ts
("is could-not-run, saying how to clear it, when the only git on PATH is
inside the repository") and tests/cli.test.ts ("leaves PATH alone on a run
without a trust base").

ON A RUN WITH A TRUST BASE, THE FIRST PATH ENTRY OF EVERY CHILD IS A PRIVATE
DIRECTORY HOLDING ONLY THE PINNED GIT. After pinning git, the CLI creates a
fresh mode 0700 directory under the system temp directory with one entry,
`git`, a symbolic link to the pinned program, and puts it first on PATH for
itself and every child, so a gate, or anything a gate starts, that runs git
by name runs the pinned git even when an absolute PATH entry inside the
tree holds a git. The directory is removed when the run ends, on success,
on a gate failure and on a failure before any gate runs. A temp directory
inside the work tree, or one where the directory cannot be made, is
could-not-run naming TMPDIR; there is no fallback to the unprotected PATH.
On Windows no directory is made and the gates look git up through the
cleaned PATH (`createGitShim` and `removeGitShim` in src/git.ts,
`pinPathForTrustBase` in src/cli.ts). Pinned by tests/cli.test.ts ("runs the
pinned git for a gate that looks git up through PATH, never one an absolute
in-tree entry finds first"), tests/cli.test.ts ("leaves PATH unchanged for
a gate on a run without a trust base"), tests/cli.test.ts ("removes the
private git directory when a gate fails"), tests/cli.test.ts ("removes the
private git directory when the intent preparation fails"),
tests/cli.test.ts ("is could-not-run, saying what to set, when the temp
directory is inside the repository"), tests/git.test.ts ("holds exactly one
entry, git, linked to the pinned program, in a directory only its owner can
enter"), tests/git.test.ts ("refuses, saying why and what to set, when the
directory cannot be created") and tests/git.test.ts ("makes nothing on
Windows, where the gates look git up through the cleaned PATH").

A PULL-REQUEST JOB IN ACTIONS WITH NO TRUST BASE IS REFUSED. With
GITHUB_ACTIONS and GITHUB_BASE_REF set and no `--trust-base`, the run is
could-not-run, and the message names the ref to pass, the Action, and the
pre-commit hook run in a pull-request job (`policyForRun` in src/cli.ts).
Outside Actions the same situation prints one notice and the run goes on.
Pinned by tests/cli.test.ts ("is refused, exit 2, in GitHub Actions, naming
how to clear it") and tests/cli.test.ts ("only prints a notice outside
Actions, and the run goes on as before"). The reports then say this is a
pull-request job, no trust base was given and no rules were read
(`RunTrustBase.notGiven`), and never name a ref or print a proposal count.

THE PROPOSAL COUNT NEVER COUNTS A GATE THAT COULD NOT RUN AS ZERO
(`proposalCount` in src/output-text.ts). On a trust-base run a gate that
could not run is named as "not known" whether it stopped after its
pull-request mode was decided or before (a failed preparation, a git older
than the floor, a missing binary). Pinned by tests/intent-run.test.ts
("names the intent gate as not known rather than counting zero") and
tests/gate-runner.test.ts ("is a named could-not-run, enforced, when git is
older than 2.31, and gitleaks is never spawned").

THE GIT FLOOR IS WHERE THE OPTION IS. The newest git option conductor
relies on is the one it hands gitleaks, `git log --diff-merges` (git 2.31,
per git's release notes); every option conductor passes itself is older
(rev-parse --is-shallow-repository is git 2.15). So on a trust-base run a
gate that reads history asks git for its version once, and a git older
than 2.31 makes that gate a named could-not-run, enforced, before it is
spawned; a run with no such gate is not probed (`probeGitVersion` and
`HISTORY_GIT_FLOOR` in src/gate-runner.ts). Pinned by
tests/gate-runner.test.ts ("is a named could-not-run, enforced, when git is
older than 2.31, and gitleaks is never spawned") and
tests/gate-runner.test.ts ("does not probe on a run without a trust
base").

A CHANGE TO THE RULES IS PROPOSED, NOT REFUSED. Rules legitimately change,
and a gate that blocked every such pull request would train people to
bypass it, so a differing policy is reported and the run continues under
the base ref's rules. The report names each changed key as its own line
(`policy: gates.dependencies.enabled true -> false`), built by `diffPolicies`
and `policyChangeLine` in src/policy-diff.ts from the parsed base and head,
before any `--gate` override so an override is never a policy change. A head
that is absent or will not parse gives one line saying its changes are not
known. When the list of keys is empty or absent on a changed policy, the
single `POLICY_PROPOSAL_LINE` in src/trust-base.ts is kept. The
comparison is of PARSED DOCUMENTS, so a reflow or a re-quote is not a
proposal (`policyDiffers` in src/trust-base.ts); when either side
will not parse the raw text is compared instead, which is the fail-closed
direction. Both sides are read from git through the one reader,
`readFileAtRef` (`git ls-tree` then `git cat-file`), base and head alike,
because intent-guard learned the other way: it read its head side from the
working tree with a call that follows symlinks, so a pull request that
replaced a control file with a link compared equal and was reported as
changing nothing.

Proposals are summed and never counted as findings (`ControlProposal` and
`collectProposals`, src/run.ts#ControlProposal and src/run.ts#collectProposals). The sum counts one per
changed policy key, so five changed keys are five control changes. Nothing there reaches a
severity, a fingerprint, a summary or the exit code, and that is
deliberate: a pull request is ALLOWED to propose changing the rules.

IT FAILS CLOSED SIX WAYS, all mirroring intent-guard's own refusals so
the two gates give one answer to one mistake (`refuseTrustBaseRef`,
src/trust-base.ts#refuseTrustBaseRef): a ref that starts with a dash, a ref that is
ambiguous, a ref that will not resolve, a HEAD that will not resolve
(src/trust-base.ts#refuseTrustBaseRef), a ref that resolves to the head
commit, and a different commit carrying the head's tree. The
last two are not hypothetical typos. On a `pull_request` event
`github.sha` IS the merge commit, which is HEAD, and what GitHub publishes
as the merge ref carries the head branch's tree whenever the base has not
moved since the fork.

Each of the six makes every enabled gate could-not-run and exits 2
(`refusedTrustBase`, src/run.ts#refusedTrustBase). TWO THINGS THERE ARE DELIBERATELY
NOT READ OFF THE POLICY, because the policy in hand is the head's:
`enforce` is forced true on every synthesized outcome, since enforcement is
itself a control input living in the file that could not be read; and the
exit code is WRITTEN rather than composed, since a head policy enabling no
gate at all would compose to 0 over an empty list and report a run that
checked nothing as a clean one.

AND THE REFUSAL IS CARRIED ON THE RESULT, so both renderers lead with it
before any question about how many gates there are (`RunTrustBase.refusal`,
src/run.ts#RunTrustBase). That is not tidiness. The gate list on a refused run is
the HEAD's, because the base policy is the thing that could not be read, and
a head that switches every gate off, or that will not parse, leaves it
empty. Both reports asked the gate-count question first and fell straight
through: the text verdict printed "exit 0, no gate ran because none is
enabled. Set enabled: true", and SARIF emitted `{"runs": []}` with
`executionSuccessful` absent, while the process exited 2 and nothing had
been checked. An empty log uploads cleanly and is indistinguishable from a
scan of a repository nobody gated. Reachable through the CLI on the DEFAULT
actions/checkout, which fetches depth 1 and so carries no base ref. (The
Action now fetches the base ref itself, so on the Action a depth-1 checkout
reaches the shallow-history could-not-run for gitleaks instead; see the
history-gate paragraph in the trust-base ref section.)

So a refusal is its own outcome in both formats: the first line, the reason,
the fetch-depth remedy and its own verdict sentence in text
(`refusalLines`, src/output-text.ts#refusalLines, and the branch at the top of
`verdict`, src/output-text.ts#verdict); and in SARIF it earns the umbrella
run unconditionally and raises `conductor/trust-base-refused` at ERROR level
(`trustBaseRefusedNotifications`, src/output-sarif.ts#trustBaseRefusedNotifications, with the
unconditional clause at src/output-sarif.ts#renderSarif).

THAT NOTIFICATION IS ONE OF TWO IN THIS PACKAGE THAT ARE NOT A NOTE. The
other is `conductor/gate-program-refused`
(`programRefusedNotifications`, src/output-sarif.ts#programRefusedNotifications), also at
error level, for a program the pull request controls. Every remaining
notification says how much of the policy a run covered; these two say a
gate, or the whole run, did not happen. It is
still a notification rather than a result because there is no code and no
configuration it is about, and the could-not-run results for whatever gates
the inventory did name sit beside it carrying the same sentence, so a
consumer reading only results still learns that nothing ran.
`executionSuccessful` is false on a refusal whatever the gate list says:
`every` over an empty list is vacuously true, which would have claimed the
analysis completed on the one run where nothing was attempted.

THE PROGRAM IS CHECKED AS WELL AS THE RULES, and without this the rest of
this section is worth nothing. Two shapes, both of which look ordinary in a
diff and both of which were live before 0.3.0:

  A base `command:` pointing INSIDE the repository, at something like
  `vendor/vault-guard`. The path came from the base and is approved; the
  file at that path is whatever the head put there. The umbrella runs the
  pull request's own program, is told the scan was clean, and reports a
  clean scan.

  No `command:` at all. Resolution prefers the repository's own
  `node_modules/.bin` over PATH, deliberately, so a project pin beats a
  global install (the rule two sections down). A head that commits
  `node_modules/.bin/<gate>` shadows the real gate, and a stub answering
  `--version` with a plausible number passes every other check. Through
  0.3.0 the composite action installed nothing, so the plant survived the
  install step. CLOSED ONE STEP EARLIER SINCE 0.4.0: on a pull-request run
  that location is not searched at all, so this shape no longer reaches the
  program rule below. See "The Action installs outside the tree" further
  down, which is where the description of the current behaviour lives; the
  program rule is still what catches the other two shapes, and it is still
  what would catch this one if the skip were ever removed.

A third shape defeats a per-file check on its own, and it was found by a
reviewer AFTER the first two were closed, which is the reason the unit of
approval is what it is:

  A base-approved WRAPPER. `vendor/vault-guard` is byte for byte what the
  base approved and is the path the policy names; it execs `vendor/impl.sh`,
  which the head rewrote. Nothing in the diff touches the path the policy
  names. Measured before the fix: exit 0, secret missed, zero proposals. The
  same shape reached `trust-base-unverified` with `enforce: false` and exit 0
  when the replaced helper exited 3 on `--version`.

A fourth shape was found by the 2026-10-27 audit (B1), and it predates the
preview:

  An INTERPRETER `command:` with the program in `args:`. The base names
  `command: /usr/bin/node` (outside the tree, so accepted) and
  `args: [tools/vg/run.mjs, scan]`. The script is what judges; Node only
  runs it. Only `command:` and the probe's command went through the rule, so
  a head that rewrote `tools/vg/run.mjs` to print an empty result got exit 0,
  "clean", and zero proposals, where the honest head blocked three critical
  findings. The version probe hid it further: it asked Node for its version
  (audit N4), so Node's 22.x was reported as the gate's and passed every
  floor.

The rule (`refuseHeadControlledProgram`, src/trust-base.ts#refuseHeadControlledProgram, called
through `refuseHeadControlledBinary` from src/gate-runner.ts#runGateInner and, for
the intent gate's preparation, from src/run.ts#runAll): a program OUTSIDE the working tree is
accepted, since a pull request cannot write it, UNDER THE PRECONDITION that no
code from the pull request ran earlier in the same job (a lifecycle script
from an earlier install can write the runner's temp directory or PATH; see
the install entry). A program inside is accepted
only when BOTH hold: it is a tracked regular file whose blob is identical at
the trust base and at HEAD, AND the tree object id of its CONTAINING
DIRECTORY is identical at those two refs. Both sides come from `git ls-tree`
and neither from the working tree, so an uncommitted edit cannot make a file
look approved.

WHAT IS VETTED IS THE PROGRAM FILE AND EVERYTHING IN ITS DIRECTORY SUBTREE,
and nothing else. A tree object id covers the whole subtree in one
comparison, so this needs no knowledge of what a wrapper calls. Anything the
program reaches OUTSIDE that directory is NOT vetted, which is a real limit
rather than a hedge: an in-repo gate has to be self-contained within its own
directory, and that is stated in the README in those words because an
adopter has to be able to satisfy it.

A PROGRAM AT THE REPOSITORY ROOT IS REFUSED, with a message saying to give it
a directory. At the root the containing directory is the whole repository, so
the comparison is the root tree and every pull request that changed anything
differs, which is every pull request. Refusing with the remedy beats a rule
that silently means "no pull request may change anything". (The root trees
also cannot be equal by the time this runs: `refuseTrustBaseRef` has already
refused a base whose tree matches HEAD's.)

A SYMLINK INSIDE THE REPOSITORY IS REFUSED ON ITS OWN ENTRY, before its
target is considered: it is either untracked, or its tree entry is a link
rather than a regular file, and either one refuses. The TARGET is vetted too,
and that is what catches a link whose own path is outside the tree pointing
into it; it never decides the in-repo case. An earlier wording here said the
symlink was "followed and its target vetted", which reads as accepted when
the target is fine, and was doubly wrong: it described a check the code does
not make, and on a machine whose working tree sits under a symlinked mount
the link's own entry was not being vetted at all (see `withResolvedParent`,
src/trust-base.ts#withResolvedParent). The repository root arrives realpath'd and the
program path did not, so the link's own spelling compared as OUTSIDE the tree
and was skipped in silence. Pinned now by tests/cli.test.ts ("refuses an in-repo symlink on its own entry, before the target matters").

EVERY PATH THE POLICY'S `args:` NAME IS VETTED THE SAME WAY (the fourth
shape above; operator ruling 2026-10-27). `argumentCandidates`
(src/resolve.ts) lists, for each entry, every path an interpreter could
load for it, resolving a relative entry against the repository root (the
probe's and the gate's working directory, except a `followsConfigExtend`
gate on a pull request, which runs from a temporary directory of base
copies): an option with no `=` names nothing, `--name=value` is read for
the value, the entry as written is taken when it exists (file, directory or
link, a link never followed), and so is every `<entry>.js`, `.mjs`, `.cjs`,
`.json` and `.node` that exists, slash or not. Node tries those before a
directory of the same name (`node tools/vg` runs `tools/vg.js` over
`tools/vg/index.js`) and a bare `run` runs `run.js`; a sibling the head
ADDED is listed too, and refused because the base does not track it. All of
this applies only when the command is NOT the gate program itself
(`commandIsGateProgram`: its file name, less a `.js`, `.mjs` or `.cjs`
extension, is a candidate name, and nothing else counts); for such a
command `scan` is a path like any other. An earlier version also counted
every non-executable `.js` command as the gate itself, because this package
runs one through its own Node, and that let a dispatcher outside the tree
that loads the script its first argument names have `scan.js` rewritten by
the pull request and pass (audit 2026-10-28, MB1); how a file is run says
nothing about what it loads, so only the name decides. These three
rules are the 2026-10-27 review's fix round (MB1 directory sibling, MB2 bare
name, MB3 interpreter subcommand), each an end-to-end bypass of the first
version of this rule. Resolution carries the result as
`ResolvedBinary.argumentPaths`, from the policy's own `args:` only, never a
candidate's built-in prefix. `refuseHeadControlledBinary`
(src/gate-runner.ts#refuseHeadControlledBinary) then puts each one through
`refuseHeadControlledArgument` (src/trust-base.ts#refuseHeadControlledArgument): a file or a link
goes through `refuseHeadControlledProgram` unchanged; a directory inside
the tree must be a tracked tree with the same tree object id at both refs,
because when no sibling wins an interpreter runs what is inside it; and the
repository root itself is refused (`node .` runs the head's own
package.json main), since conductor already hands each gate the repository
it scans. Anything outside the tree is accepted, as for a program. A
directory's `package.json` `main` pointing outside it is not vetted, the
same limit as a program's directory.

WHEN THE COMMAND IS THE GATE ITSELF ITS ARGS ARE DATA (audit 2026-10-28, N1).
`dataArgumentPaths` (src/resolve.ts) lists, for such a command (and, since
2026-11-01, for every gate's `options:` values; see the entry after this
one), every
args entry that could name a path, BY POSITION and whatever the head's disk
holds (`gateArgEntries`: `--name=value` and `-x=value` give the value as an
option value, a short option joined to its value, `-xvalue`, gives the rest
of the word, the word after an option with no `=` is that option's value,
a product subcommand word names nothing, and any other word is a
positional); no loadable sibling is tried. An entry with a code extension
(`codeArguments`, src/resolve.ts) is not data: it goes into
`argumentPaths` and gets the interpreter rule above, siblings and directory
included, whatever the command is named (review 2026-10-28, N-e: a
gate-named wrapper running `tools/run.js` lost v0.15.0's directory check
in the first version of this fix). `refuseHeadControlledBinary` puts each
data entry through `refuseHeadControlledData` (src/trust-base.ts), which
decides WHAT THE PATH IS FROM THE BASE TREE (review N-a: the first version
read the head's disk, so a head could delete a path or retype it to move
it out of vetting): outside the tree is accepted; the repository root is
accepted as a positional and refused as an option value; a base tree is not
compared when positional (a scan target) and must have the same tree object
id at the head when an option value (review B1: dep-guard reads
`--corpus-dir` as its rules, and the first version, which never vetted a
directory here, let a head that rebuilt `corpus/names.bloom` turn blocked
into pass with nothing proposed, which v0.15.0 refused); a base blob must be
a regular file at both refs with the same blob, whatever its position, and
nothing beside it is compared, so a root-level `--config=.gitleaks.toml` the
pull request leaves alone runs and one it rewrites is refused; a path the
base lacks is refused when the head tracks it or the disk has it, and is a
word otherwise. A word written after a flag is read as the flag's value,
the fail-closed direction, and the refusal says to put scan targets before
the flags, EXCEPT after a flag in `NO_VALUE_FLAGS` (src/policy.ts#NO_VALUE_FLAGS), a
per-product list taken only from each gate's own `--help`, so
`osv-scanner scan source -r .` keeps `.` a positional (re-review
2026-10-28, R1: without the list that canonical form was could-not-run on
every pull request). An unlisted flag stays fail-closed, and a flag listed
for one gate is not a no-value flag for another. The root refusal names the
entry as written, never the absolute checkout path, and gives the
move-before-the-flags remedy first. Pinned by tests/trust-base.test.ts
("reads the word after a known no-value flag as a positional, and after an
unknown flag as its value (re-review R1)"). The preview's outright in-tree refusal applies to the same code
arguments (`codeArguments`); the data check runs on every preview spawn
through runGate. What this trusts is the name: a wrapper given a gate's
name that hands an extension-less entry to an interpreter is vetted as the
gate, the documented wrapper limit. Pinned by tests/resolve.test.ts ("reads
the args of a command that is the gate itself as data, by position,
whatever is on disk (audit 2026-10-28, N1 and review B1)" and "keeps the
code rule for an args entry with a code extension, even under a gate-named
command (review N-e)"), tests/trust-base.test.ts (describe block "a command
that is the gate itself"), tests/cli.test.ts ("refuses a gate whose rules
directory, given as an option value, the pull request rewrote (review
B1)"), tests/run.test.ts
("preview does not refuse outright a data file the gate itself is given in
args (audit 2026-10-28, N1)") and, end to end with the audit's
reproductions, tests/cli.test.ts ("reads the subcommand word of a
non-executable .js dispatcher as a path, and refuses the rewritten script
(MB1, r2)", "runs a gate whose root-level rules file and scan target the
pull request does not change (N1, r4)", "refuses a gate whose rules file the
pull request changes, and says it is a file the gate reads, not its program
(N1)"). A root-level file in an interpreter's args is still refused by the
program rule, worded as a file named in `args:` with a remedy about the
command rather than about vendoring.

The sentence above that the data rule decides WHAT THE PATH IS FROM THE
BASE TREE was narrower than the code until 2026-11-01: which kind of entry
the base holds came from the base tree, but the PATH looked up there was
the one resolved through the head's disk (`withResolvedParent` and
`realOrNull`), so a link the head put on the path chose which base entry
was looked up (audit 2026-11-01, MB2). The entry two below closes that;
the sentence is true now for the written path as well.

`OPTIONS:` VALUES ARE VETTED AS THE GATE RECEIVES THEM (audit 2026-11-01,
MB1). `renderOptionFlags` turns the policy's `options:` into the flags
every spawn ends with, and before this only `args:` was read for paths, so
`dependencies: {options: {corpus-dir: corpus}}` let a pull request empty
the corpus and pass while the same corpus in `args:` was refused.
`optionEntries` (src/resolve.ts#optionEntries) renders the options with that same
function and reads the result with `gateArgEntries`, the reader a
gate-named command's args get; code-extension values go to the code rule
(`optionCodeArguments`, src/resolve.ts#optionCodeArguments, appended in
`codeArguments`, src/resolve.ts#codeArguments, and listed again on their own as
`optionArgumentPaths`, src/resolve.ts#optionArgumentPathsOf, which
`refuseHeadControlledBinary` reads at src/gate-runner.ts#refuseHeadControlledBinary so the
refusal names `options:`) and every other value to the data
rule (`dataArgumentPaths`, src/resolve.ts#dataArgumentPaths, marked `from:
'options'` only so the refusal names `options:`). That holds whatever
`command:` is, because the options always follow the args in the argv and
so are never an interpreter's own, and with no `command:` at all, where
resolution now carries them too (src/resolve.ts#resolveGateBinary); with no command
the policy's `args:` are not used and still not vetted. The preview's
outright refusal covers the code-extension values through `codeArguments`;
the data check runs on every preview spawn through runGate, as for args.
Option keys cannot hold `=` (the schema's key pattern), so `--name value`
is the only rendering to read. dep-guard's `corpus-dir` is NOT reserved: a
corpus outside the repository (an absolute path, as this repository's own
dogfood harness passes one, and as dep-guard's own CLI asks for when an
install has no built corpus) is accepted because a pull request cannot
write it, and one inside is vetted like any other option value. Pinned by
tests/trust-base.test.ts
("refuses an options: value naming a directory the head changed, with or
without a command, and accepts one it left alone (MB1)", "vets dep-guard
corpus-dir under options: inside the repository and accepts one outside it
(MB1)" and "refuses an
options: value naming a rules file the head changed, and keeps the code
rule for a code extension (MB1)") and, end to end with the audit's dgopt
shape on a gate whose rules key is not reserved, tests/cli.test.ts
("refuses a gate whose rules directory under options: the pull request
emptied, and runs it when the directory is left alone (MB1, dgopt)"),
which runs the options spelling with and without a command and the args
spelling, honest head exit 1 and attacking head exit 2 for each. NOT
pinned: a `followsConfigExtend` gate (gitleaks) runs from a directory of
base copies on a pull request, so a relative option value there names a
path the gate does not read from the head, and vetting it against the
repository root is fail-closed rather than exact; a value that names a
path an option the gate never reads as one (an osv-scanner
`--experimental-exclude` directory) is vetted all the same, the
fail-closed corner the audit recorded for args (N6), now reachable from
`options:` too.

EVERY VETTED PATH IS ALSO JUDGED AS WRITTEN AT HEAD (audit 2026-11-01,
MB2). The program rule, both args rules and the data rule built their
spellings only from `withResolvedParent` and `realOrNull`, which follow
every link on the path through the head's disk, so a head that replaced
`data/` with a link to a base-tracked `alt/` had `data/corpus` judged as
`alt/corpus`, the base's tree, while the gate read through the link; the
same with `tools -> stub` for `args: [tools/scan]` and for an in-tree
`command:` under `tools/`. `writtenRelative` (src/trust-base.ts#writtenRelative)
keeps every component inside the tree exactly as written, resolving only
the shortest leading prefix that reaches the repository root or a path
under it (so a root spelled through a symlinked mount, or an outside link
into the tree, still lands inside). `linkOnWrittenPathAtHead`
(src/trust-base.ts#linkOnWrittenPathAtHead) walks the written path's directories through
`git ls-tree` at HEAD, never the disk, and names the first one HEAD holds
as a symbolic link; `linkOnWrittenPathRefusal`
(src/trust-base.ts#linkOnWrittenPathRefusal) words the refusal, naming the link and saying
the pull request changed the path it is judged by. Each rule asks it
before its candidates (the program rule, src/trust-base.ts#refuseHeadControlledProgram; the
code-directory rule, src/trust-base.ts#refuseHeadControlledArgument; the data rule,
src/trust-base.ts#refuseHeadControlledData) and adds the written spelling to the
candidates it already judges by entry at both refs, so a written path that
is not what the base approved at that path is refused by the existing
rule. The written path's LAST component is each rule's own entry, refused
as a link in its own words as before, except a positional scan-target
directory the base tracks, which is otherwise not compared and so is
refused here when HEAD holds it as a link. A link the base already had at
a directory on the path is refused as well: what the gate is handed
through it is still the head tree's choice. The preview's outright
refusal of a base `command:` or code argument inside the tree also takes
the written spelling (`writtenInsideWorkingTree`, src/trust-base.ts#writtenInsideWorkingTree,
used at src/gate-runner.ts#previewRefusal), so a link on the path pointing
out of the tree does not move it out of the refusal. Mutation-checked when
written: making `writtenRelative` answer null turns the unit tests, the
preview test and all three end-to-end attacking heads red (the attacking
gate ran); making `linkOnWrittenPathAtHead` answer null alone leaves every
attack refused (the written candidate fails `treeEntryAt` at HEAD) but
turns the wording assertions red. Pinned by tests/trust-base.test.ts
("refuses a data path whose parent directory the head turned into a link
to a base-approved directory (MB2, dgsym)", "refuses a code argument whose
parent directory the head turned into a link to a base-approved stub (MB2,
r2)", "refuses an in-tree gate program whose directory the head turned
into a link to a base-approved stub (MB2, program rule)" and "refuses a
positional scan target the head replaced with a link, and a parent link
the base already tracked (MB2)"), tests/run.test.ts ("preview refuses a
base command and a base args script written inside the tree behind a link
that points out of it (audit 2026-11-01, MB2)") and, end to end,
tests/cli.test.ts ("refuses a data path whose directory the pull request
replaced with a link to a weaker base-tracked one (MB2, dgsym)", "refuses
a script argument whose directory the pull request replaced with a link to
a base-tracked stub (MB2, r2)" and "refuses an in-tree gate program whose
directory the pull request replaced with a link to a base-tracked stub
(MB2, program rule)"), each with its honest head still exit 1.

THE DISK IS ASKED AS WELL AS THE TREE (review of the 2026-11-01 fix, item
1). `git ls-tree` matches names exactly and a case-insensitive filesystem
does not: a head that adds a link entry `data` (built with `git
update-index --cacheinfo`) beside the base's tree `Data` leaves only `data
-> alt` on disk after a checkout, and `Data/corpus` read the link's target
while every tree lookup above still answered that `Data` is the base's
directory, so the gate ran on what the link pointed at. The same with the
last component (base `Corpus/`, head `corpus -> alt/corpus`).
`undeclaredLinkOnDisk` (src/trust-base.ts#undeclaredLinkOnDisk) lstats every component
of the written path inside the tree, the last one included, and names the
first that is a symbolic link on disk while HEAD's tree holds no link at
that exact spelling; `undeclaredLinkRefusal` (src/trust-base.ts#undeclaredLinkRefusal)
words it, naming the component as a link on disk the pull request's tree
does not declare there. A link the tree does declare is left to the checks
above. Each rule asks it LAST, after its own checks, so a path those
already refuse keeps its own wording (the program rule,
src/trust-base.ts#refuseHeadControlledProgram; the code-directory rule,
src/trust-base.ts#refuseHeadControlledArgument; the data rule, src/trust-base.ts#refuseHeadControlledData).
The one exception is the data rule's positional root: a positional
spelling that resolves to the repository root is accepted as a scan
target and returns early, before that last check, so the disk check runs
there first (src/trust-base.ts#refuseHeadControlledData). Without it a head that adds a
link entry `src` with target `.` beside the base's `Src/` folds the scan
target onto the root, and the gate scans the whole root in place of the
head's own `Src` (re-review R1). Mutation-checked when written, on a
case-insensitive macOS disk: making `undeclaredLinkOnDisk` answer null
turns the first three tests below red with the gate vetted as null, that
is, passed; returning null at the positional root without asking it
turns exactly the fourth red. Pinned by tests/trust-base.test.ts
("refuses a data path whose parent a differently-cased link entry shadows
on disk, under options and args (review item 1)", "refuses a data path
whose last component a differently-cased link entry shadows on disk, under
options and args (review item 1)", "refuses a code argument whose parent
a differently-cased link entry shadows on disk (review item 1)" and
"refuses a positional scan target a differently-cased link entry folds
onto the repository root on disk (review item 1, R1)"). Those
tests run on every disk: where the temporary directory is case-insensitive
the link is made at the head entry's own spelling and the filesystem folds
it onto the base's, which is the real attack; where it is case-sensitive
(Linux CI by default) the folding cannot happen, so the link is made at the
base's spelling directly, the same on-disk state, and only the disk check
is exercised, not the folding.

NOT pinned: the written spelling added to each rule's candidates has no
test that only it catches. Every way found to make the written path differ
from the resolved spellings is a link on the written path, and a link there is
either declared by HEAD's tree (refused by `linkOnWrittenPathAtHead`) or
not (refused by `undeclaredLinkOnDisk`); the candidate is a third,
redundant layer behind those two, kept because it is the rule that would
still hold if either were narrowed. Also NOT pinned:
a written path containing `..` is normalised lexically before this runs
(`path.resolve` in src/resolve.ts), so `x/../corpus` is judged as
`corpus` even where `x` is a link and the operating system would resolve
`x/..` elsewhere; a base policy has to write the `..` for that to matter.

An argument that names code some other
way (a Python `-m` module name, a bare package an interpreter resolves for
itself, code passed as a string to `node -e` or `bash -c`, a package runner
such as `npx` resolving the gate from the head's own `node_modules`) is not
recognised as a path and not vetted; the README says so. Pinned by
tests/trust-base.test.ts (describe block "vetting the paths an interpreter
command takes in args"), tests/resolve.test.ts (describe block "an
interpreter command with the gate script in args") and, end to end with the
audit's reproduction, tests/cli.test.ts ("refuses under a trust base before
the script runs at all, naming the script"), which failed before the fix
with the planted script run and exit 0. The fix round's three repros are
pinned end to end by tests/cli.test.ts ("refuses a directory argument when
the head adds the sibling file Node loads first (a-dirsib)", "refuses a bare
script name Node resolves with an extension (b-bare)", "reads a subcommand
word as a path when the command is an interpreter (c-subcmd)"), each of
which ran the plant with the first version, and at unit level by
tests/trust-base.test.ts ("refuses a sibling file a loader takes before the
directory, added by the head (fix round, MB1)").

AND THE VERSION PROBE ASKS THE SCRIPT (audit N4). For a policy `command:`
that is not itself a gate name, the probe is the args up to and including
the first non-option entry, when that entry names something the interpreter
can load (any `argumentCandidates` result: a file, a directory, or a name
with a loadable sibling), then the product's own probe argv
(`scriptVersionProbe`, src/resolve.ts). The entry is passed as written, so
the interpreter resolves it exactly as for the scan: `node tools/vg/run.mjs
scan` is asked `node tools/vg/run.mjs --version`, and `node tools/vg` is
asked `node tools/vg --version` (fix round, N4: the first version probed
only an existing file, so an honest directory argument reported Node's
version and was could-not-run under a pin). Only the
first non-option entry can be the script, so no subcommand or target
reaches a probe (`my-build check rules.json` keeps the plain probe); an
interpreter flag taking a file as its own entry (`-r ./setup.js`) makes
that file the first and the probe reports the interpreter's version, as
before, which under an expected-version pin is could-not-run. A command
that is a gate name keeps its own probe. Pinned by tests/resolve.test.ts
("asks the script for its version, keeping the args before it and dropping
the ones after") and tests/cli.test.ts ("runs a script the pull request
left alone, and reports the script version, not the interpreter one").
Under the Action the expected-version pins had turned the interpreter shape
into a could-not-run by accident; with the probe fixed an honest
interpreter-run gate now passes the pin, and the args rule above is what
refuses a rewritten one.

IT RUNS BEFORE THE VERSION PROBE, and that ordering is the whole of it: the
probe RUNS the program (called at src/gate-runner.ts#runGateInner, after the check at
2100), so checking provenance afterwards would already have executed the
plant. A stub answering `--version` with a plausible number is the cheapest
form of this attack.

NOTHING UNDER `node_modules` IS EVER BASE-APPROVED, and this is the correct
answer rather than a limitation of the check. What is there is chosen by the
head's own manifest and lockfile and installed by a step that runs before
the gates, so git has no record of those bytes at either ref and `ls-tree`
finds nothing. A pull request that edits its lockfile to pull a different
build of a gate has chosen its own judge as surely as one that commits a
stub. Vendoring still works, as long as the pull request does not change it.

SINCE 0.4.0 THE RULE IS NEVER ASKED THAT QUESTION, because resolution does
not offer it a `node_modules` program on a pull-request run
(`skipNodeModules`, src/resolve.ts#ResolveOptions, decided at
src/gate-runner.ts#runGateInner from whether a trust base is set). The answer would
be the same refusal every time, and that was the defect: correct, and it
turned every ordinary pull request in a repository whose gates are
devDependencies into three refusals and exit 2. The paragraph above still
states the rule, because the rule is what makes the skip safe rather than a
weakening: the skip removes a location whose every answer was "refused",
and it removes nothing the check would have accepted.

BOTH PULL-REQUEST-MODE REFUSALS ARE ENFORCED WHATEVER THE POLICY SAYS
(src/gate-runner.ts#gateProgramRefused for a refused program, src/gate-runner.ts#runGateInner for an
unverifiable version). `enforce: false` is a standing decision about what a
gate's FINDINGS are worth, and neither of these gates produced any: the
umbrella declined to run at all. Letting an unenforced gate swallow the
program refusal would let a pull request pick its own judge and keep the run
green, and that was reachable: through the wrapper shape, a head-replaced
inner script exiting 3 on `--version` landed on the version refusal with
`enforce: false` and exit 0. The directory rule closes that path, so what is
left on the version side is a packaging problem, and one that fails a build
loudly beats a boundary that quietly downgrades itself on the runs where
something is already wrong.

THERE ARE FOUR PLACES ENFORCEMENT IS OVERRIDDEN IN THIS PACKAGE, and earlier
wordings here said two and then three, each of them false the day it was
written. Three are per-gate. A refused PROGRAM, written once in
`gateProgramRefused` (src/gate-runner.ts#gateProgramRefused) and returned by both the places
that can refuse one, `runGate` and the intent gate's preparation. An
unverifiable VERSION (src/gate-runner.ts#runGateInner). And an intent PREPARATION that
failed under a trust base (src/run.ts#runAll), which arrived with the
preparation check above: a pull-request run whose intent gate could not be
prepared is one where nothing judged the intent, and reading the flag there
let a base policy carrying `enforce: false` report the failure and still exit
0. The fourth is the whole-run one: `refusedTrustBase` synthesizes every
enabled gate as could-not-run with `enforce` forced true (src/run.ts#refusedTrustBase),
because the policy in hand there is the HEAD's and `enforce` is itself a
control input living in the file that could not be read. All four are the
same reasoning applied at two scopes, which is why the miscount keeps
happening: the gate that could not be judged, and the run that could not be
judged. Nothing else reads a gate's output and decides to ignore the policy.

THE PASS-DOWN IS CAPABILITY-GATED PER GATE (`TRUST_BASE_MIN_VERSION` and
`decideTrustBase`, src/gate-runner.ts#TRUST_BASE_MIN_VERSION and src/gate-runner.ts#decideTrustBase, decided after the
version probe and before the command line is built at
src/gate-runner.ts#spawnAndRead).
The flag goes only to a build at or above its entry in the table, and ON A
RUN WITH A TRUST BASE A BUILD BELOW ITS ENTRY IS COULD-NOT-RUN, reason
`gate-version-unsupported`, enforced whatever the policy says: running it
without the flag would let it take its rules from the tree being judged.
The message leads with what happened and ends on the fix (install the named
minimum or newer, or remove an explicit older version pin). Without a trust
base nothing about the version changes. The flag is withheld, with the run
continuing, in one case only: an intent gate judging a contract imported
from the base into a temporary directory, because the flag names a git ref
and the gate resolves it against its own `--project`, where there is no
repository. That case is decided after the version checks, so it cannot
let an older gate run. Pinned per family gate by the cases generated over
the three family products in the two trust-base describe blocks of the
gate-runner tests, by tests/gate-runner.test.ts ("refuses an intent-guard below the minimum
even when the contract was imported") and by tests/run.test.ts ("runs no
gate below its minimum through a whole run, and exits 2 for it").

The table holds all five: dep-guard at 0.10.1, intent-guard at 1.8.1,
vault-guard at 1.9.1 (raised in 0.8.1 from the releases each first took
`--trust-base` in, 0.6.0, 1.4.0 and 1.7.0, to the releases that close the
gates' own pull-request gaps), gitleaks at 8.19.0 and osv-scanner at 2.0.0. For the
two external tools the entry is their command-line floor (the same value as
`minVersion` in src/products.ts), not a flag floor: they are never handed
`--trust-base`, and being in the table is what makes an unreadable version
a refusal on a pull request. A build below the floor never reaches the
decision, because the floor check at src/gate-runner.ts#runGateInner returns
`gate-version-unsupported` first. It stays a TABLE: a new role can arrive
without an entry, and the "no pull-request mode yet" branch is what keeps
that gate from being handed a flag it would reject.
That branch is unreachable by any gate this package knows today and is kept
for the next one, which is the honest description of it.

FOR A PRODUCT IN THE TABLE, AN UNREADABLE VERSION IS COULD-NOT-RUN, not a
downgrade (src/gate-runner.ts#decideTrustBase). A gate in the table is one this
repository expects to be inside the boundary, and a probe that fails leaves
that unestablished for an unexplained reason; running it anyway would put it
quietly outside the boundary on exactly the runs where something is already
wrong. For a product outside the table nothing is unknown and the withheld
line stands. The two are separate for that reason and not for symmetry.

WITHHOLDING IS NEVER SILENT. A gate that was not handed the base ref gets a
line in the full report, a clause on the clean one-line summary, and a
`conductor/trust-base-not-passed` notification (`withheldTrustBase` and
`trustBaseLines` in src/output-text.ts, and
`trustBaseWithheldNotifications` in src/output-sarif.ts). A preview gate
gets none of those three, because preview outcomes are never in
`result.gates`, which is what they read. dep-guard and vault-guard are not
handed `--trust-base` in the preview (src/gate-runner.ts#PREVIEW_WITHHELD),
and the preview block says so once per gate, in fixed text under that gate's
header: `trust base: withheld in the preview, so the control files of the
head apply` (src/output-text.ts#previewGateSection). The text says which
control files apply and not what the gate read, so the one line is true of a
withheld gate whether or not it started: a withheld gate that failed before
it started read nothing, and gets the same line. A preview gate that was not
withheld from gets no such line: gitleaks and osv-scanner, a gate refused for
its version, and a gate stopped before its trust base was decided. The line
is in the text report's preview block only. The `conductor: preview` log
lines and the `conductor/preview-under-proposed-rules` SARIF note do not
carry it, and nothing above the block changes. Pinned by
tests/output-text.test.ts ("prints one fixed line under the header of each
preview gate the trust base was withheld from"), tests/output-text.test.ts
("prints the same line for a withheld preview gate that could not start"),
tests/output-text.test.ts
("prints no trust base line for a preview gate it was not withheld from"),
tests/output-text.test.ts ("leaves the report above the preview, and a report
without one, byte for byte the same") and, through a real run,
tests/cli.test.ts ("the preview block says its vault-guard was not handed the
trust base, and nothing else in the run says so").

Both new SARIF statements are NOTIFICATIONS by the discriminator further
down this file, and neither is a close call once that rule is applied. A
proposed control change is a statement about configuration: nothing went
wrong, it did not take effect, and it stays true of every push to the
branch until it merges, so as a result it would be a fingerprint-less alert
reappearing on every run. A gate that was not handed the base ref is a
coverage statement in the same shape. A third notification joins them, the
preview under the proposed rules: `conductor/preview-under-proposed-rules`,
level note, one per previewed gate, on the umbrella's run only. It adds no
run, result, rule, fingerprint or category, and never changes
`executionSuccessful`. Pinned by tests/output-sarif.test.ts ("a run with a
preview renders SARIF whose runs, results and partialFingerprints deep-equal
the same run without it, apart from umbrella notifications").

Pinned at four levels. The decisions: tests/trust-base.test.ts, against real
git repositories rather than a mock. The capability gate:
tests/gate-runner.test.ts, under "deciding whether a gate can be put into
pull-request mode" and "the trust base on the command line and on the
outcome". The run:
tests/run.test.ts (describe block "a trust base that could not be used") (the refusal, including that a head policy of
all-unenforced or of no enabled gate still exits 2) and tests/run.test.ts (describe block "pull-request mode through a whole run"). The CLI,
against a real repository whose feature commit rewrites the policy to point
the secrets gate at a script it adds: tests/cli.test.ts (describe block "pull-request mode through the CLI"), where the
marker file appears without `--trust-base` and does not appear with it, and
the same script does not run during the preview either, whose spawns are the
base's command under the base's policy (tests/cli.test.ts ("the head-policy
attacker script does not run during the preview"), and a base `command:`
inside the working tree is refused there, tests/cli.test.ts ("preview refuses
a base command inside the working tree")). End
to end against the real gates, tests/dogfood.e2e.test.ts (describe block "a pull request that rewrites the rules it is judged by"). The
proposal notifications are pinned separately at
tests/output-sarif.test.ts (describe block "pull-request mode in the SARIF log"), and the `Self-approval refused:` reason
at tests/normalize.test.ts (describe block "intent-guard's pull-request-mode refusals").

The three additions of the fix round are pinned separately, because each of
them is a way the mechanism above was true and the REPORT of it was not:

- The refusal as its own outcome: tests/output-text.test.ts ("says exit 2 and the reason when the inventory names no gate at all"), tests/output-text.test.ts ("carries the fetch-depth remedy, which is the fix in nine cases out of ten"), tests/output-text.test.ts ("leads with the refusal rather than burying it under the gate sections"), tests/output-text.test.ts ("still names the gates the inventory did hold") and tests/output-text.test.ts ("never prints the clean one-line summary for a refusal"), and
  tests/output-sarif.test.ts ("writes the umbrella run even when there is no gate and no finding"), tests/output-sarif.test.ts ("carries a conductor/trust-base-refused notification naming the ref"), tests/output-sarif.test.ts ("raises it at error level, unlike every other notification here"), tests/output-sarif.test.ts ("says the analysis did not complete"), tests/output-sarif.test.ts ("keeps the could-not-run results for whatever gates the inventory named") and tests/output-sarif.test.ts ("says nothing of the kind on a run that was not refused"). End to end through the CLI on a real repository at
  tests/cli.test.ts ("still reports the refusal when the head policy
  enables no gate at all"), tests/cli.test.ts ("writes a SARIF log with the refusal even
  when the head policy enables no gate") and tests/cli.test.ts ("reports the refusal when
  the head policy will not parse at all").
- The program rule: tests/cli.test.ts ("the program a pull-request run is
  allowed to execute"), eighteen cases on real repositories. All THREE
  attack shapes are driven BEFORE and after, so each refusal is measured
  against a run where the planted program demonstrably did execute rather
  than against an assumption that it would have. The wrapper shape is
  tests/cli.test.ts ("a base-approved wrapper whose helper the head
  replaced"), with the two directions that keep the directory rule usable
  rather than a ban on vendoring beside it: tests/cli.test.ts
  ("accepts a vendored directory the pull request left entirely alone") and
  tests/cli.test.ts ("does not refuse over a change elsewhere in the repository"). The
  mutation that matters for those two is comparing the ROOT tree instead of
  the directory tree, which reddens four.
- The version refusal and the vault-guard pass-down:
  tests/gate-runner.test.ts ("deciding whether a gate can be put into
  pull-request mode" and "the trust base on the command line and on the
  outcome"), with the summed proposal at tests/run.test.ts ("sums a proposal raised by the secrets gate alongside the intent gate own") and
  the real gate at tests/dogfood.e2e.test.ts ("takes the config from the base ref and reports the secret anyway") and tests/dogfood.e2e.test.ts ("reports the muting attempt as that gate's own proposal"), which drive the sibling's built
  vault-guard through the policy's absolute `command:` and are skipped,
  with a warning, when there is no such build on the machine.

All three gates are in the table as of 0.3.0, and THE COMPOSED TEST THE
DESIGN CALLS THE ACCEPTANCE CRITERION FOR THIS WAVE NOW RUNS
(tests/dogfood.e2e.test.ts#describeComposed). One fixture repository with all three
gates adopted and a frozen contract; one pull request that, in a single
commit, rewrites the contract's scope and its approval, adds
`severity_overrides` and `ignore: **` to vault-guard's config, adds an allow
entry to dep-guard's config, points conductor's own `command:` for the
secrets gate at a script the same commit adds, and carries a real-shaped
secret, a dependency name the committed fixture corpus does not know, and a
file outside the contract's scope. Without a trust base the run is green and
the pull request's own script has executed; with one, the script never runs,
all five control changes are reported as proposed, and the run blocks on the
secret, the dependency and the self-approval. It runs twice, once against the
sibling builds through `command:` and once against whatever is on PATH, and
the PATH half skips loudly when a binary is below its floor.

A GATE'S TIME LIMIT, `timeout-seconds`, COMES FROM THE POLICY THE RUN WAS
JUDGED BY: the base ref's on a pull request. Only the preview builds a
GatePolicy from the head policy on a pull-request run, and it takes
`enabled`, `stage` and `enforce` from it and nothing else: its
`timeout-seconds` is the base's, or the profile default for a head-only
role, and every preview spawn is further capped at what is left of a hard
300 s deadline and killed with SIGKILL. The run that decides parses only the
base text (`baseParsed`, src/cli.ts#policyForRun). The head text is also parsed, for
the key comparison and the preview policy only, and goes to `policyDiffers`;
on every refusal path the head's gates are reported as not run and never
spawned. So a pull request cannot raise, lower or remove its own limits; a
head-side edit is a policy proposal. Pinned through the CLI path with the
spawnSync spy by
tests/gate-runner-timeout.test.ts ("a head policy raising the limit to 21600 leaves the scan at the base 10 s, as a proposal") and
tests/gate-runner-timeout.test.ts ("a key only on the head leaves the scan at the gitleaks default"), and for an invalid head value by
tests/cli.test.ts ("only in the head of a pull-request run leaves the run on the base policy, as a proposal"). The preview twins:
tests/gate-runner-timeout.test.ts ("the preview of a gate the head switches
on keeps the base 10 s limit, never 21600"), ("the preview of a head-only
gate stays inside the 300 s budget, never the 600 s default or 21600") and
("a preview gate whose base limit is 21600 is killed when the 300 s budget
runs out").

### The preview under the proposed rules never decides anything

New with issue 100. On a pull-request run the gates whose `enabled` or
`stage` the pull request changes run once more (a role the head switches off
is skipped, not run) under a preview policy built
from the base with only `enabled`, `stage` and `enforce` taken from the head
(`previewPolicy`, src/policy-diff.ts; `runPreview`, src/run.ts), so the
author sees what the proposed rules would say. Nothing in it is an answer:
the exit code, the verdict token, `result.gates` and the SARIF runs and
results are the primary run's alone. So is the report: in the full report
(`--verbose`, the form the Action reads) lines 1 to 4 are untouched, and in
the one-line clean form the primary report is a byte-for-byte prefix of it
(tests/output-text.test.ts, "keeps the one-line clean report a byte-for-byte
prefix of the report with a preview"). The head's policy file
is attacker-controlled input to this code path, so nine constraints hold,
one per finding of the Task 3 security review.

1. THE TRUST BASE STAYS SET; ONLY THE FLAG IS WITHHELD. Every
pull-request protection keys off `options.trustBase`: the node_modules skip,
the program refusal, the history-gate checks, forced enforce and the
intent-program refusal. A preview spawn keeps `options.trustBase` and the
`CONDUCTOR_EXPECTED_*` pins, which `gateRunOptions` passes through
(src/run.ts#gateRunOptions). The pins are pinned by tests/run.test.ts ("a
mismatched version pin makes the preview gate could-not-run and leaves the
primary result alone"); forced enforce has no preview test and stays
unpinned there. `decideTrustBase` returns `PREVIEW_WITHHELD`
for dep-guard and vault-guard only, after the version floor and the
unreadable-version refusal, so a refused gate stays refused; for those two
only the `--trust-base` argv flag is removed, and dep-guard keeps `--base`.
gitleaks and osv-scanner are never withheld and get exactly the primary
run's scope, `--ignore-gitleaks-allow` and base config. The safety of the
two withheld gates rests on neither gate's control files being able to name
a program, a network endpoint or a credential source; if either ever can,
preview spawns of that gate must strip CI tokens from the environment.
Pinned by tests/gate-runner.test.ts ("withholds only the flag, for dep-guard
and vault-guard only, in the preview"), tests/gate-runner.test.ts ("refuses
a gate below its floor or with no readable version in the preview exactly as
in the primary run"), tests/gate-runner.test.ts ("keeps --base for dep-guard
when the preview withholds --trust-base"), tests/run.test.ts ("preview omits
--trust-base only for dep-guard and vault-guard"), tests/run.test.ts
("preview hands gitleaks and osv-scanner the same trust inputs as the
primary run") and tests/run.test.ts ("preview of a family gate keeps the
node_modules skip and refuses a head-controlled program").

2. THE PREVIEW HAS A HARD 300 SECOND DEADLINE. A head control file can make
a gate slow without running code (dep-guard's `online` with a large budget,
vault-guard's `extra_patterns_unsafe`), and a gate has up to three spawns.
Each preview spawn's timeout is the smaller of the gate's base limit and
what is left of the budget (`PREVIEW_BUDGET_MS`, src/run.ts), is killed with
SIGKILL, and a spawn with no budget left is not started; the gates left
over are listed as over budget. Preview spawns get a fresh temporary
`XDG_CACHE_HOME`, removed afterwards, so dep-guard's online cache cannot
persist on a self-hosted runner. SIGKILL reaches the direct child only, as
the primary run's kill does, and no gate spawns long-lived children under
head control. A spawn with no budget left reads "not started: the preview
budget was spent". Pinned by tests/gate-runner.test.ts
("gives a preview spawn the smaller of its limit and the budget left, and
SIGKILL"), tests/gate-runner-timeout.test.ts ("a preview gate whose base
limit is 21600 is killed when the 300 s budget runs out"),
tests/gate-runner-timeout.test.ts ("preview spawns get a temporary
XDG_CACHE_HOME and SIGKILL, and primary spawns get neither") and
tests/run.test.ts ("stops the preview at the budget and lists the rest as
over budget") and tests/gate-runner-timeout.test.ts ("a preview spawn with
no budget left is not started, and says so").

3. A THROW IN THE PREVIEW CANNOT CHANGE THE RUN. Reports are written only
after `runAll` returns, so a throw in preview code would otherwise land in
the CLI catch as exit 2 with no report. Every preview entry point (the pass
in `runAll`, its text block, its SARIF notifications, its log lines) runs
inside `guardPreview` (src/run.ts), and a throw becomes one printed preview
line and `RunResult.preview.threw`. The exit code, the findings and the
summary are computed before the preview runs and nothing reads it back. The
Action's render-step fallback runs with the preview off, and the README
tells adopters to give the step `timeout-minutes` of at least the sum of
the enabled gates' own limits plus 300 seconds (30 minutes in the advisory
recipe; the earlier 10 could kill a full gitleaks scan at its 600-second
default, docs-claims audit 2026-10-28). Pinned by tests/run.test.ts ("a preview that
throws leaves the exit code, the verdict token and lines 1-4 identical to
the run without it"), tests/run.test.ts ("never lets a blocking or
could-not-run preview gate change the primary result", blocking half), and for a
could-not-run preview gate, tests/gate-runner-timeout.test.ts ("a preview gate
whose base limit is 21600 is killed when the 300 s budget runs out") and
tests/cli.test.ts ("preview refuses a base command inside the working tree"),
both of which end in exit 0, and
tests/action-pr-comment.test.ts ("never passes --preview from the render
step, so the fallback run has the preview off"). The other three wrappers
were true in code but unpinned until the 2026-10-27 audit (N2): the text
block and the log lines are pinned by tests/output-text.test.ts ("turns a
throw inside the preview block or its log lines into one fallback line"),
and the SARIF notifications by tests/output-sarif.test.ts ("a preview that
throws while its notes are built leaves the log as it is without a
preview"). Each was mutation-checked: `guardPreview` made to rethrow turns
both red, and calling the log-lines work directly turns the first red.

4. PREVIEW OUTCOMES NEVER BECOME SARIF RUNS OR RESULTS. SARIF has one run
per entry of `result.gates`, and `executionSuccessful` and the exit code come
from the same outcomes, so appending preview outcomes there would create
duplicate alerts and flip both. They live in `RunResult.preview` and render
only as note-level `toolExecutionNotifications` on the umbrella's run, never
creating that run on their own: no new run, result, rule, fingerprint or
category. Pinned by tests/output-sarif.test.ts ("a run with a preview renders
SARIF whose runs, results and partialFingerprints deep-equal the same run
without it, apart from umbrella notifications"), tests/output-sarif.test.ts
("a preview could-not-run leaves executionSuccessful and the exit code
unchanged") and tests/output-sarif.test.ts ("never creates the umbrella run
on its own").

5. HEAD-DERIVED TEXT IS CLEANED AND BOUNDED. The preview's gate output can
carry text the head chose (vault-guard's rule ids take the head's
`extra_patterns` type names). Every `conductor: preview` log line, every
line of the preview block and every preview SARIF note goes through
`cleanPreviewLine` (src/gate-runner.ts): `cleanOutputLine`, which
neutralises workflow commands and control characters, then
`escapeNonAscii` (src/escape.ts#escapeNonAscii, re-exported from
src/policy-diff.ts, the same escaping `renderValue` gives
a head policy value), which writes every character outside printable ASCII
as a `\uXXXX` escape. Before the 2026-10-27 audit (N3) only the first half
ran, so a head pattern id carrying a right-to-left override reached the
preview block and the PR comment with the override intact. The primary run
is not safe by the argument that its rules come from the base: its rule ids
do, but its finding paths are the head's own file names (the review's
repro, a branch file named with U+202E holding a key, reached the primary
report raw). So the primary TEXT report escapes the same way every finding
path it prints, the location file, a package's manifest and the lockfile
list (`subjectLabel` and `osvSubject`, src/output-text.ts), pinned by
tests/output-text.test.ts ("escapes a bidi override in a finding path, and
leaves an ASCII path alone") for the location file, and, one test per print
site since the 2026-10-28 audit (N2: removing all three escapes below kept
every test green), by tests/output-text.test.ts ("escapes a bidi override in
the manifest of a dep-guard package finding", "escapes a bidi override in
the lockfile of a single osv-scanner entry", "escapes a bidi override in the
verbose lockfile list of a grouped osv-scanner entry"). A package name is
escaped the same way since the 2026-12-08 audit (M1), pinned by
tests/output-text.test.ts ("escapes a package name as it escapes a path, so a line feed in one is visible").
Only paths and package names: a primary gate message or
stderr excerpt that quotes a path keeps its characters other than control
characters and line separators (those become a space on every line of the
report, see "The head block" below), a known limit, and
SARIF keeps the real path because code scanning has to find the file.
Pinned by tests/output-text.test.ts ("escapes head-chosen bidi and other
non-ASCII characters in the preview block and log lines (audit 2026-10-27,
N3)") and tests/output-sarif.test.ts ("escapes head-chosen non-ASCII text in
a preview note (audit 2026-10-27, N3)"). The PR comment is
cut to `COMMENT_LIMIT` (60000, scripts/lib/pr-comment.mjs) before fencing,
cutting the preview block first, at the last preview header, and the primary
report only if it alone is over the limit; the `what to do:` lines that end
the report of an exit 2 run are kept either way. Only the fixed-shape
`preview: N gate(s), M finding(s), K could-not-run` line reaches the step
summary. Pinned by tests/output-text.test.ts ("a preview log line carrying
::error:: is neutralised"), tests/output-text.test.ts ("cleans every preview
line of the report, the gate sections included"),
scripts/tests/pr-comment.test.mjs ("a comment over 60000 characters keeps
the primary report and cuts the preview first"),
scripts/tests/pr-comment.test.mjs ("cuts at the last preview header, so a
header-shaped line in the primary report cannot cut it short"),
tests/action.test.ts ("copies only the fixed-shape preview line to the step
summary") and tests/action.test.ts ("copies no preview line whose shape is
not the fixed one"). That second test gained a valid count line with text
after it in the 2026-10-27 audit (N1): dropping the trailing `$` from
`preview_shape` in action.yml kept it green before, and turns it red now.

6. THE PREVIEW ADDS NO CREDENTIAL EXPOSURE, AND THE CHECKOUT SHOULD NOT
LEAVE ONE. The gates step has no token of its own, but a job-level token the
caller sets is inherited, and a failing gate's stderr summary could quote a
prefix of a file the head symlinked; the normalizers never copy match bytes.
This is an existing risk, not a new one, and the control is documentation:
the README recommends `actions/checkout` with `persist-credentials: false`.
No test can pin a recommendation; the README section "The Action" carries
it, and constraint 1 above states what would make a preview spawn need more.

7. A BASE COMMAND INSIDE THE REPOSITORY IS REFUSED IN THE PREVIEW.
`refuseHeadControlledProgram` checks only the program file's blob, while its
imports and `node_modules` come from the head tree, and the preview widens
the exposure to roles the base has disabled, whose `command:` nobody has
exercised. In the preview, a base `command:` that resolves inside the
working tree is could-not-run `gate-program-refused` with no spawn. Pinned by
tests/cli.test.ts ("preview refuses a base command inside the working tree")
and tests/run.test.ts ("preview refuses a base command inside the working
tree before any spawn"). The same holds for a path the base `args:` name
(audit 2026-10-27, B1): an interpreter `command:` outside the tree with a
script inside it in `args:` is exactly this exposure, so in the preview any
`args:` entry for which `argumentCandidates` (src/resolve.ts) lists a path inside
the working tree, the root included, or to a link whose own entry is inside
it, is could-not-run `gate-program-refused` with no spawn, the version probe
included. This is stricter than the primary run's rule (below, "The program
is checked as well as the rules"), which still runs on every preview spawn.
It applies only to a command that is not the gate itself
(`commandIsGateProgram`): the gate's own args are data, checked by the
primary rule's data check on every preview spawn (audit 2026-10-28, N1).
Pinned by tests/run.test.ts ("preview refuses a base args script inside the
working tree before any spawn, and runs one outside it"), the link clause
by tests/run.test.ts ("preview refuses an in-tree link in args whose target
is outside the tree, by the link own entry (audit 2026-10-28, N3)"), which
the 2026-10-28 audit found unpinned, and the gate-itself exception by
tests/run.test.ts ("preview does not refuse outright a data file the gate
itself is given in args (audit 2026-10-28, N1)"). For the same reason osv-scanner's call analysis,
which builds the project it scans, here the head's code, is could-not-run
`preparation-failed` in the preview for any option key containing
`call-analysis` other than the one all-off form, `no-call-analysis: true` or
`all`, with no spawn; every option key renders as a flag, so the check is by
key match, not by one spelling, and `call-analysis: none` is refused rather
than trusted to mean off. Belt and braces: every osv-scanner preview spawn
also ends in `--no-call-analysis=all`, appended after the base's options,
because osv-scanner applies its disables after its enables. Pinned by
tests/run.test.ts ("preview refuses osv-scanner call analysis, because it
would build the head's code"), tests/run.test.ts ("preview refuses any
call-analysis option key that is not an all-off form") and
tests/gate-runner.test.ts ("appends --no-call-analysis=all to every
osv-scanner preview spawn, after the options").

8. THE PREVIEW CAN BE TURNED OFF AND NEVER RUNS ON A HEAD THAT DOES NOT PARSE.
A one-line stage flip triggers a preview of up to 300 seconds, so the Action
has a `preview` input (default `true`) that passes `--preview` only when it
is true and the installed conductor lists the flag. A head `.guardrails.yaml`
that does not parse gives no preview policy and so no preview. Pinned by
tests/action.test.ts ("declares the preview input, defaulting to true"),
tests/action.test.ts ("passes --preview only when the input is true and the
installed conductor lists it"), tests/cli.test.ts ("an unparseable head runs
no preview") and tests/cli.test.ts ("starts no preview without --preview, on
--staged, or when only report.format changed").

9. THE INTENT GATE IS DEFERRED, NEVER PREVIEWED. `prepareIntent` spawns the
intent program, and the preview never reaches it: the intent role is listed
as deferred before the preview loop and never enters it. A role the head
switches off stays off in the preview whatever `--gate` names. Pinned by
tests/run.test.ts ("the preview never calls prepareIntent and prints the
deferred line") and tests/cli.test.ts ("a role the head switches off stays
off in the preview whatever --gate names").

### The branch-name convention is a convenience, not a control

The branch-name convention is a convenience, not a control against the
pull request's author: the head branch name only chooses among the base's
specs and the chosen text is the base's, but the author can equally choose
any base spec, or none, with a Spec: line. A spec the head adds is never a
candidate, and is reported as a proposal only when the base selects
nothing. The control is a frozen native contract on the base. The
candidate list is `markdownFilesAtRef` at the trust base and the selection
is the same `selectByBranch` as the working tree
(src/intent-prepare.ts#discoverSpecAtRef); the head-spec proposal is reached only
after the found return and the spec-ambiguous return
(src/intent-prepare.ts#prepareAgainstTrustBase). Pinned by tests/intent-prepare.test.ts
("chooses only among the base specs at the trust base, never a spec the
head adds").

### The Action installs outside the tree, and the umbrella is one of the four

New in 0.4.0, and it closes the half of the boundary 0.3.0 left open. Every
rule above is about the GATE's program. THE UMBRELLA'S OWN BINARY WAS NEVER
CHECKED AT ALL, and the action ran it out of `node_modules/.bin/conductor`,
which is the head's own install: a pull request that repointed
`@vaultcompass/conductor` at a tarball it controlled, keeping the version
number, got its own umbrella and every rule in this section with it. Nothing
in this package could have caught that, because by then the compromised
program is the one doing the catching.

So the action installs, rather than checking that somebody else did
(action.yml, the `validate` and `install` steps). Four inputs name exact
versions, `conductor-version`, `dep-guard-version`, `vault-guard-version`
and `intent-guard-version`. `npm install -g` puts all four under the runner
temp, outside the workspace, and that directory's `bin` goes on `PATH`
through `GITHUB_PATH`; the run step then invokes `conductor` by absolute path
(`CONDUCTOR_BIN`, see the entry near the end of this file) and the umbrella
resolves each GATE by name from that PATH. The pull request can rewrite its
own lockfile, manifest and `node_modules`, and none of them now decide which
programs judge it, PROVIDED NO CODE FROM THE PULL REQUEST HAS RUN EARLIER IN
THE SAME JOB. That is a precondition, not a property the action enforces:
code the head runs before the action (an install whose lifecycle script, such
as a root `postinstall`, runs) can append to `GITHUB_PATH`, write files under
the runner temp where the install prefix lives, or move
`refs/remotes/origin/<base>`, and package.json lifecycle scripts run by an
install are not stopped by branch protection on `.github/workflows`.

WHICH STEPS HOLD A TOKEN (pinned by "exactly two steps have a token in their
env: fetch-base and pr-post" in tests/action-pr-comment.test.ts): exactly TWO, and neither runs
conductor. "Fetch the trust base" holds `github.token` (as TRUST_BASE_TOKEN;
the script copies it into a non-exported variable and unsets it before its
first git call, so only the fetch subshell has it, as the extraheader; pinned
by "no git call in the fetch step inherits the token"). "Post the report"
holds GH_TOKEN and runs only `node scripts/pr-comment.mjs` on the file the
"Render the report" step wrote under the runner temp. The gates step and the
render step, the only two that run conductor (the render step only on the
old-conductor fallback), have no token in their env on any event, so
conductor and every gate inherit none (on pull_request_target the token
usually has write scope). Both also start conductor with
`ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN` removed
(`env -u`), because a caller's `id-token: write` has the runner expose them to
every step; pinned by the OIDC tests in tests/action.test.ts and
tests/action-pr-comment.test.ts. A token a CALLER puts in the job's own env is
theirs and is not stripped: a job-level `GH_TOKEN` or `GITHUB_TOKEN` that the
calling workflow sets is inherited by every step. THIS IS AN ENVIRONMENT
PROPERTY, NOT ISOLATION. A gate that executes code can still append to
GITHUB_ENV or GITHUB_PATH (BASH_ENV, NODE_OPTIONS, a planted `node` or `gh`) and
so reach the post step, and the checkout's persisted credential is readable
from disk anyway. "Post the report" sets `working-directory: ${{ runner.temp }}`
so gh never runs inside the checkout (pinned by "the post step runs from the
runner temp"); that narrows the exposure and does not close it.

WHAT THE PRIVATE REF CLOSES, AND ONLY THAT. The action's own step "Fetch the
trust base" (it runs only when
`github.base_ref` is non-empty, so no push, merge_group, schedule or
workflow_dispatch run ever has one) fetches
the base into `refs/conductor/trust-base` (forced, from `$GITHUB_SERVER_URL/
$GITHUB_REPOSITORY.git`, with the token in GIT_CONFIG_* environment variables,
never argv), verifies the ref equals FETCH_HEAD, and publishes the FULL COMMIT
ID: the fetched tip, or the merge ref's first parent with the ref moved to it
on the one shape in "When the base branch reaches the merge ref's own tree"
below. The gates step hands conductor and every gate that id, NEVER a ref name: git
resolves a name through DWIM rules that include `refs/tags/<name>`, so a pushed
tag named `refs/conductor/trust-base` or `origin/<base>` would otherwise be
taken for the ref, while a full 40- or 64-hex id is the object (pinned by "a
full commit id is the object even when a branch is named like it" in
tests/trust-base.test.ts). A stale private ref is removed with
`update-ref --no-deref -d` after `symbolic-ref -q` detects a SYMBOLIC one, live
or dangling (a dangling one is invisible to `show-ref --verify`, and the forced
fetch would then write through it into `refs/remotes/origin/<base>`; a plain
delete of a live one deletes its target); pinned by the two "symbolic ref"
tests in tests/action.test.ts, which also assert `refs/remotes/origin/main` is
untouched. Any fetch failure, a stale private ref that cannot be
removed (pinned by "fails when a stale private ref cannot be removed even
though the fetch itself would succeed", which fails if only that check is
removed), or a ref that does not equal the
fetched commit FAILS THE STEP (exit 1), so conductor is never invoked with a
stale or absent trust base; an empty id on a pull request is exit 2 in the gates
step. The explicit URL does NOT make the fetch immune to `url.insteadOf` or any
other repository git configuration: those are covered only by the precondition
below. In the CLI no `refs/` name is ever resolved through name resolution
(`resolveRev` reads the exact ref with `show-ref`), so a tag stored as
`refs/tags/refs/conductor/trust-base` is not the private ref, and
`refuseAmbiguousRef` looks through revision suffixes (`origin/main~0`,
`origin/main^{commit}`; only `~`, `^`, `:` and `@{` start a suffix, so a name
with a literal `@`, such as a branch and a tag both called `feature@x`, is
still checked). On a pull request the CLI accepts a full commit id only
if it equals the private ref when that ref exists, and equals
`refs/remotes/origin/<base>` ONLY when the private ref does not exist (both via
`show-ref`): the remote-tracking ref is the side pull-request code can move, so
an id that matches only it is refused once the authority exists (pinned by
"refuses a full commit id equal to a MOVED refs/remotes/origin/<base> when the
private ref exists"). An explicit intent gate `--base` that starts with a dash
is refused (git would read it as an option: `--output=/x` wrote a file and
returned an empty change set), and `changedPathsSince` refuses one again
itself and ends the range with `--`. Conductor also refuses a short name that a tag shadows
(src/trust-base.ts, `refuseAmbiguousRef`). THE PRIVATE REF IS THE AUTHORITY when it is the ref in
use: nothing reads `refs/remotes/origin/<base>` for trust, and the two are NOT
compared, because that ref is fixed at checkout time (it is the side
pull-request code can move) while the private ref is fetched later, so a
comparison would refuse every run whose base branch advanced in between and
protect nothing. Only an explicit trust base other than the private ref is
compared with `refs/remotes/origin/<base>`, which is then its one reference
(`refuseTrustBaseForPullRequest`). That closes a MOVED
or SHADOWED base ref and nothing else. Pinned by "accepts the private ref when
the base branch advanced between checkout and the private fetch (N2)" in
tests/trust-base.test.ts. It does not cover, and only the
precondition (no pull-request code before the action in the job) covers: the
files behind `GITHUB_ENV` (`NODE_OPTIONS=--require`, `GIT_CONFIG_*`,
`GIT_DIR`), `GITHUB_PATH`, `.git/config` changes (a remote URL,
`url.insteadOf`, `core.fsmonitor`, credential helpers, `core.sshCommand`), git
hooks such as `reference-transaction`, and replace refs or grafts. (Every git
call the CLI makes through src/git.ts, the gitleaks spawn, and the action's
fetch, gates and fallback render steps set `GIT_NO_REPLACE_OBJECTS=1`, and the
two action steps that run conductor pass it to every gate it spawns. That
narrows replace refs on a run through the action; a direct CLI run passes it
to gitleaks only. THE VARIABLE ALONE DOES NOT HOLD AGAINST CONFIGURATION:
`core.useReplaceRefs=true` in the repository's configuration, a global one
or `GIT_CONFIG_COUNT` turns replacement back on over it (git 2.39.3). Since
issue 101 every git call the CLI makes and every git call in the fetch step
also passes `core.useReplaceRefs=false` on its command line
(src/git.ts#PINNED_GIT_CONFIG). A gate's own git calls get the same pins
through src/git.ts#gateChildEnv, not on the command line. The variable does
not touch grafts. The fetch step also points
`GIT_GRAFT_FILE` at a path that cannot exist, so its decision to move the trust
base reads real parents, and since issue 101 so does every git call the CLI
makes itself (src/git.ts#pinnedGitEnv); a gate's own git calls still read a
graft file, and a shallow boundary is unaffected. Pinned by "publishes the first parent of the real
merge commit, not the grafted parent", "keeps the tip when the real first parent
has other control files, though the grafted one has the tip's", "publishes the first parent
of the real merge commit, not the replacement parent", "keeps the tip when the
real trees differ, though the replacements carry one tree" and "the gates step
runs conductor, and so every gate it spawns, with replacement off" in
tests/action.test.ts, and "on the fallback path conductor runs with replacement
off, as in the gates step" in tests/action-pr-comment.test.ts.)

THE INTENT GATE'S BASE IS SPELLED IN FULL TOO (`resolveBaseRefInRepo`,
src/intent-base.ts). On a pull request with no explicit `--base` it is
`refs/conductor/trust-base` when that exists (the tip, or the first parent on
the shape below), else
`refs/remotes/origin/<GITHUB_BASE_REF>`; when the private ref exists it wins
and is not compared with the remote-tracking ref (it is the authority, for the
same reason as above). Paths come from `git diff --name-only -z` split on NUL,
so a name with a quote, a tab or a newline arrives byte for byte
(without `-z` git C-quotes it). A path with a backslash or a comma is
listed as it is; whether it can be handed over is decided where the
channel is (see "Where the tool refuses rather than guesses").
Pinned by "hands over names with a quote, a tab and a newline byte for byte, never C-quoted (N3)" and "lists a path with a backslash as it is, and names it as one --paths cannot carry" in tests/intent-base.test.ts. An explicit `--base` keeps its meaning but goes through `refuseAmbiguousRef`, so
a shadowed short name is refused. Nothing is deepened: a depth-1 private ref
has no merge base and the diff fails closed naming `fetch-depth: 0`, as a
depth-1 `origin/<base>` always did. Pinned by "a tag origin/main at HEAD~1 no longer narrows the change set", "uses the private ref, without a refusal, when both exist and differ: the base advanced after checkout (N2)" and "refuses an explicit --base that a tag shadows, and keeps an unambiguous explicit one" in tests/intent-base.test.ts. When both refs exist and differ, the private ref is used and the run is not refused.

WHAT THE PIN DOES NOT PROTECT, stated here because an earlier revision of
this entry claimed it did. That revision said the workflow file is read from
the base branch on a `pull_request` event and so the pin was "the protected
side". THAT IS FALSE. GitHub runs a `pull_request` workflow as it is in the
pull request's merge commit, and the first hosted run of this action was
its own counterexample: the adopter's pull request that bumped the action
pin ran under the bumped pin. Only `pull_request_target` runs the base
branch's copy, and that event hands the base's secrets to the pull
request's code, which is the wrong event for a gate over untrusted changes.
So a pull request that edits the workflow file can change the pins, or
remove the step, exactly as it can rewrite any other CI step. The boundary
this package draws is against the TREE choosing its own judge: policy from
the base ref, programs from outside the tree, base-approved or refused.
Against a workflow edit the only control is branch protection on the base
branch with review required for `.github/workflows`, and this package
neither provides it nor can. The README, the action's input descriptions
and its validate-step error text say the same thing in the same words, and
none of them may claim more than this.

EXACT VERSIONS ONLY, refused in a validate step against
`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$` before anything is
fetched. That pattern also refuses a leading zero, because npm reads
`01.2.3` as a dist-tag rather than a version. A range or a dist-tag would
move the decision out of the workflow file and onto whatever the registry
served that morning, which is the same defect in a slower form.
`latest` is the case worth naming because it is the one somebody reaches for.

ANYTHING THAT READS action.yml PARSES IT, AND NEVER MATCHES LINES IN IT.
`scripts/lib/release-kind.mjs` reads all four `-version` defaults out of this
file to decide whether a tag is a package release or an action-only one, and a
hand-written line parser got that wrong twice. Searching for the input's name
anywhere landed inside a description that mentioned another input and read the
next input's default. Anchoring to `  <name>:` at the start of a line fixed
that and left a worse hole: every description here is a `>-` block scalar, so
a line of PROSE reading `default: 1.7.0` was taken as the key. That one is
reachable in the ACCEPT direction, which is the direction that cuts a Release
page for an action whose consumers die at `npm install -g`. The `yaml` package
is already a dependency and `tests/action.test.ts` already parses this same
file with it; a parser knows a key from the text of a block scalar, and knows
that `default: '1.7.0'` is the string `1.7.0`. Quoting a default here is
therefore safe, and adding a fifth input does not need a parser change.

THE INSTALL IS UNCONDITIONAL, on push and `pull_request` alike. A
conditional install would mean the action behaves one way on the runs that
matter and another way on every other run, and the second path is the one
nobody exercises before it is needed.

AND RESOLUTION STOPS LOOKING IN `node_modules/.bin` ON THOSE RUNS
(`skipNodeModules`, src/resolve.ts#ResolveOptions; `nodeModulesCandidate`,
src/resolve.ts#nodeModulesCandidate; decided at src/gate-runner.ts#runGateInner). The version
probe takes the same skip (src/resolve.ts#versionProbeFor) because a probe RUNS the
binary, and so does the intent gate's preparation (src/run.ts#intentBinary), which
spawns that gate three times before `runGate` has looked at anything.
The remedy the program refusal has always printed, "install the gate on
PATH", is now what the action does for the adopter rather than advice.

THE PREPARATION TAKES THE PROGRAM RULE TOO, and an earlier wording here said
only that it "takes the same skip", which was presented as coverage it did
not have. The skip closes one location; it says nothing about a base policy
that vendors the intent gate in the tree through an absolute `command:`. That
shape ran the head's own rewritten program three times before the check the
whole boundary rests on had run once, and with `enforce: false` in the base
policy the run then exited 0. So the same check runs before the preparation
spawns anything (src/run.ts#runAll), through the same
`refuseHeadControlledBinary` and the same `gateProgramRefused` builder
`runGate` uses, and a preparation that FAILED under a trust base is enforced
(src/run.ts#runAll). Pinned by tests/intent-run.test.ts ("refuses the program the head rewrote, before the preparation spawns it") (the head-rewritten
vendored program is never spawned and the run exits 2), tests/intent-run.test.ts ("enforces that refusal even where the policy switched the gate off") (enforced even
with `enforce: false` in the policy), tests/intent-run.test.ts ("prepares as usual when the branch left the vendored program alone") (a vendored program the branch left
alone still prepares), tests/intent-run.test.ts ("runs the rewritten program as before when there is no trust base") (the same rewritten program runs as before with no
trust base), tests/intent-run.test.ts ("is enforced under a trust base, whatever the policy says") and tests/intent-run.test.ts ("still reads the policy outside pull-request mode") (the preparation failure, enforced under a trust
base and read off the policy without one), and tests/intent-run.test.ts ("prepares with the PATH copy and never with node_modules/.bin") (the node_modules half of
the skip, with a marker binary planted under `node_modules/.bin`).

AND WHAT IS VETTED IS EVERY PATH THAT WOULD BE SPAWNED, not only
`binary.program`. The version probe can resolve to a DIFFERENT file: a
per-command binary ignores `--version`, so resolution asks a version-safe
sibling found elsewhere (`versionProbeFor`, src/resolve.ts#versionProbeFor). Vetting
only the program left that second file unchecked, and a probe executes it as
thoroughly as a scan does. Both go through `refuseHeadControlledBinary`
(src/gate-runner.ts#refuseHeadControlledBinary), and so, since the 2026-10-27 audit, does
every path the policy's `args:` name; a refusal on any is the same outcome.
Pinned by tests/gate-runner.test.ts ("refuses when the head rewrote the
sibling the probe would run") and tests/gate-runner.test.ts ("runs as usual
when the branch left that sibling alone"), where the program a base policy
names is unchanged and the sibling the probe would run is not.

THE SKIP IS NEVER SILENT, by the same rule that makes a withheld trust base
never silent: one `conductor/node-modules-skipped` notification per run at
NOTE level (`nodeModulesSkippedNotifications`, src/output-sarif.ts#nodeModulesSkippedNotifications)
and one line in the full text report (`nodeModulesSkippedLine`,
src/output-text.ts#nodeModulesSkippedLine), each naming every gate and the repository
relative path it declined. ONE FOR THE RUN, not one per gate: it is a
statement about the run's mode, and in the shape it happens in most, gates
installed as devDependencies and nothing else, it is true of all three at
once. A gate with nothing on PATH either is could-not-run under the
EXISTING `binary-missing` reason, with a sentence naming `npm install -g`
and that product's own action input appended (`missingGateRemedy`,
src/gate-runner.ts#missingGateRemedy). A new reason would have been wrong: nothing
was found, which is what `binary-missing` has always meant. The install
sentence comes from the product's profile (`remedy`, src/products.ts), and
it differs by kind: a family gate's names `npm install -g` and, on a
pull-request run, its action input. The install sentence is returned on a
local run too (`missingGateRemedy` calls `profile.remedy(false)` whenever
`skipNodeModules` is false, src/gate-runner.ts#missingGateRemedy, and
`managedRemedy` names `npm install -g` on both branches,
src/products.ts#managedRemedy); an external
tool's names installing it on the runner (conductor does not download it)
or disabling the role, and is appended on every run, because it is never
in `node_modules` and never installed by the Action.

OUTSIDE PULL-REQUEST MODE NOTHING CHANGES. A pre-commit hook and a direct
run on your own checkout are already inside the boundary, and the
repository's own pin still wins there, which is what `pnpm exec` does in
the same repository.

Pinned at three levels, and the parity direction is pinned at every one of
them, because a skip that also fired on ordinary runs would silently change
what a hook executes. The resolution decision: tests/resolve.test.ts
("resolution on a pull-request run" and "naming the candidate a
pull-request run skipped"), with the parity direction at
tests/resolve.test.ts ("leaves the ordinary run alone, node_modules/.bin first"). The gate: tests/gate-runner.test.ts ("a pull-request run and the
repository own node_modules"), where each case plants a marker binary under
`node_modules/.bin` so "the other one ran" is a fact about the filesystem
rather than about a `source` field, with the parity direction at
tests/gate-runner.test.ts ("says nothing and changes nothing outside
pull-request mode"). The reports: tests/output-text.test.ts ("the
node_modules candidate a pull-request run skipped") and
tests/output-sarif.test.ts ("the node_modules candidate a pull-request run
skipped"). Through the CLI on a real repository: tests/cli.test.ts
("never reaches it under a trust base, and the gate on PATH reports what it
hid"), where the same plant that 0.3.0 refused is now unreachable AND the
gate on PATH reports the secret it was hiding, with the parity direction at
tests/cli.test.ts ("changes nothing outside pull-request mode"). End to
end against the real gates: tests/dogfood.e2e.test.ts ("the gates also
installed as devDependencies, which is every repository here"), which
plants two marker binaries in the dogfood clone's own `node_modules/.bin`,
and the composed test's PATH variant, tests/dogfood.e2e.test.ts ("reaches the same verdict with no command: override anywhere"), asserts
the line is ABSENT, which is what keeps it from being decoration that
appears on every run. The action itself: tests/action.test.ts ("action.yml
installs the gates outside the tree"), which RUNS both scripts under bash
with npm replaced by a recorder rather than pattern-matching the YAML.

WHAT THIS STILL DOES NOT DO, stated here because a reader should not infer
more coverage than there is:

1. KNOWN-OPEN: THE INTENT GATE'S IMPORTED-CONTRACT PATH IS OUTSIDE THE
   BOUNDARY. When a repository has no frozen contract and a spec is imported
   instead, that spec is a file in the HEAD tree, so the contract the gate
   judges against is derived from something the pull request controls. A
   pull request that adds or edits its own spec is therefore choosing part
   of what it is judged by, and neither the base-ref rule nor the program
   rule closes that: the flag is deliberately withheld in that case, because
   the imported contract lives in a temporary directory with no repository
   in it, and the withholding is reported like any other. This is listed
   again in the "what is NOT pinned" section at the top so an audit meets it
   without reading this far. The workaround, not the fix, is that a
   repository wanting the boundary freezes a native contract and keeps it
   committed; the fix is to read the spec from the base ref too, and it is
   not in this release.

### The equal-tree exception: first-parent identity, and only that

New for issue #69. The identical-tree refusal above is right for what it was
built for -- a trust base that IS the head, or the merge commit, or the pull
request's own branch, puts the policy back inside the tree under judgment --
and it was also blinding secrets-history (gitleaks) on the one shape it
exists to catch: a value committed and then backed out inside one pull
request. The merge ref GitHub builds for such a pull request has a tree
byte-identical to the base's, because the net diff is empty, so the refusal
fired before any gate ran, including the one whose whole job is history
rather than the tree. Found in the proof repository at commit 21aebe9 on
`proof/secret-in-history`, before a third commit was added to move the tree
and make the ordinary (non-empty-diff) shape run instead.

THE DISCRIMINATOR IS FIRST-PARENT IDENTITY, NOT ANCESTRY, and that is the
whole of the fix (`refuseTrustBaseRef`, src/trust-base.ts#refuseTrustBaseRef, which
holds the exception; `headParents`, src/trust-base.ts#headParents). GitHub
always builds a pull request's merge ref with the base branch as the FIRST
parent and the pull request's own head as the SECOND, so a trust base that
resolves to HEAD's first parent is the ref the merge commit was actually
built from. HEAD's second parent -- the pull request's own branch -- is an
ancestor of HEAD too, and carries the identical tree too, so an ancestor
check alone cannot tell the two apart and would trust the pull request's own
branch, which is exactly the hole this whole file exists to close. The
exception applies ONLY when HEAD has two or more parents (a real merge
commit, `git rev-list --parents -n 1 HEAD`) and the ref IS that first parent;
every other equal-tree shape -- a non-merge HEAD, the second parent, any
other ancestor -- keeps refusing with the unchanged message. The
same-commit refusal above it is untouched.

`refuseTrustBaseRef`'s return type is unchanged, `string | null`, on purpose:
folding the tree-matched fact into it would have touched every existing
caller and test of a function whose contract every other refusal already
depends on. Instead a separate function, `headTreeEqualsBase`
(src/trust-base.ts#headTreeEqualsBase), answers the one question the accepted path still
needs answered, and it is called from exactly one place, `policyForRun` in
cli.ts (src/cli.ts#policyForRun), immediately after `refuseTrustBaseRef` has already
returned null. That ordering matters: `headTreeEqualsBase` is not itself a
second opinion about whether to refuse, it only tells the caller which of the
two ways an unrefused run can be true -- the trees differ, the ordinary case,
or they match, this one -- so the caller can decide which gates have
something to judge.

THE RUN DOES NOT JUDGE THE UNCHANGED TREE AS IF IT WERE THE CHANGE. A new
`readsHistory` flag on the product profile (src/products.ts) is true only for
gitleaks, because it is the only one of the five gates whose input is git
history rather than the tree being judged: dep-guard and vault-guard scan the
tree, intent-guard reads a diff of paths, osv-scanner reads lockfiles in the
tree. When `RunTrustBase.treeUnchanged` is true, `splitOnTreeUnchanged`
(src/run.ts#splitOnTreeUnchanged, called from `runAll` at src/run.ts#runAll) partitions the
gates a stage and a `--gate` flag already left in: every gate whose profile
says `readsHistory` is kept and spawned with its ORDINARY arguments -- for
gitleaks that already means `--log-opts <base>..HEAD` (`gateArgs`,
src/gate-runner.ts#gateArgs), which is the range that still holds whatever was
committed and backed out even though neither tree shows it -- and every other
enabled gate is recorded in a new `RunResult.treeUnchanged` list instead of
being spawned at all. `treeUnchanged` is false, and the split is a no-op,
outside this one shape.

`TreeUnchangedGate` (src/run.ts) is deliberately the same shape as
`DeferredGate` and `ExcludedGate`, and for the same reason those two are not a
`GateOutcome`: no binary was looked for, nothing was spawned, and there is no
exit code to report. It is reported the same way those two are, at all three
levels: one line in the full text report (`treeUnchangedLines`,
src/output-text.ts#treeUnchangedLines, folded into the aside alongside deferred,
skipped and excluded lines), a clause on the one-line clean summary
(`summaryLine`, src/output-text.ts) and its own verdict branch for the case
where every enabled gate landed in this list, and a `conductor/tree-unchanged`
notification in the SARIF log (`treeUnchangedNotifications`,
src/output-sarif.ts#treeUnchangedNotifications, a NOTE by the same discriminator as
`gate-deferred` and `gate-excluded`: this is a statement about how much of
the policy the run covered, not about anybody's code). None of the three
reaches the exit code, which composes only from `outcomes`
(`composeExitCode`, src/exit-codes.ts), and `outcomes` never contains a
tree-unchanged gate.

WHY THIS MATTERS CONCRETELY: dep-guard 0.8.0, handed both `--trust-base` and
`--base` where `--base` resolves to a ref whose tree equals HEAD's, refuses
with exit 2 (its own equal-tree guard, mirroring this file's). Running it
anyway on an unchanged tree would turn the whole conductor run into
could-not-run and defeat the fix by making the one accepted shape as broken
as the refusal it replaces. Not running it at all is therefore not an
economy, it is the second half of the fix.

Pinned by: the acceptance and refusal decisions themselves, in
tests/trust-base.test.ts (a merge commit whose first parent is the trust base
is not refused even with an identical tree; the same shape with the trust
base at the SECOND parent is refused with the identical-tree message; a
non-merge HEAD with an equal-tree ancestor is still refused; and
`headTreeEqualsBase` is true on the accepted path and false when the trees
differ). The split itself, in tests/run.test.ts ("the equal-tree exception
(issue #69)"): only the history gate is spawned and every other enabled gate
is recorded as tree-unchanged, dep-guard and the other three are deliberately
left unstubbed so a mutation that spawned one anyway surfaces as a
could-not-run gate rather than passing silently; the exit code comes from the
history gate alone in both directions (clean and blocking); and a run with
`treeUnchanged: false` skips nothing, so the ordinary pull-request path is
pinned not to have moved. End to end through the CLI, tests/cli.test.ts ("the
equal-tree exception through the CLI (issue #69)"), against a real repository built with
an actual `git merge --no-ff`, asserting the history gate's own section
appears, the tree-unchanged line names the skipped gate, and neither a
could-not-run finding nor `conductor/gate-missing` appears for the gate that
was never spawned. The reports, in tests/output-text.test.ts ("a gate
skipped because the head tree is unchanged (issue #69)") and
tests/output-sarif.test.ts ("records a gate skipped because the head tree
is unchanged, as a note beside the others (issue #69)"): the full-report line, the one-line summary clause, the verdict
branch for an empty gate list, and the SARIF notification at note level,
absent entirely when nothing was skipped this way.

### When the base branch reaches the merge ref's own tree

New for issue 159. A pull request that lands while its job is queued leaves the
job on a merge ref whose tree equals the base branch's new tip, and the
equal-tree refusal above makes every gate could-not-run. The fix is not a skip:
equal trees do not prove a merge, the same shape occurs on an open pull request
that duplicates what just landed, and its history can still hold a secret. So
the Action's fetch step (`first_parent_can_judge`, action.yml#runs.steps.fetch-base) moves
the private ref to HEAD's first parent, publishes that id, and prints a notice
that names both commits and does not claim a merge. No TypeScript decides this:
the CLI accepts the id because it equals the private ref, which stays the only
authority (pinned by "still refuses the first parent when the private ref was
not repointed: the ref stays the authority" in tests/action.test.ts). A net-empty
pull request then lands in the equal-tree exception above, which is how the
history gate reaches it (pinned by "reaches the equal-tree exception on a
net-empty pull request" in the same file).

EVERY CONDITION MUST HOLD, AND ONE THAT CANNOT BE READ DOES NOT. Otherwise the
step changes nothing and today's refusal stands, so the failure direction is
the same as before.

1. The event is `pull_request`, from the step's env expression. Not
   `pull_request_target`.
2. HEAD is `github.sha`. THIS IS WHAT LIMITS THE RULE TO GITHUB'S MERGE COMMIT:
   a workflow can check out something else, whose parents its author chose.
3. HEAD's tree equals the fetched tip's, and HEAD is not the tip.
4. HEAD has exactly two parents.
5. The first parent is not the tip; that shape is the equal-tree exception's.
6. The second parent is the event's `pull_request.head.sha`. A cross-check, not
   the limit.
7. The first parent is an ancestor of the tip, so the rules come from a real
   base-branch commit. A checkout of `fetch-depth: 1` or `2` fails this.
8. Each control file has the same `git ls-tree --full-tree` entry at the first
   parent and the tip (mode, type and id), or is absent from both:
   `.guardrails.yaml`, `.gitleaks.toml`, `.gitleaksignore`, `osv-scanner.toml`,
   `.dep-guard.json`, `.dep-guard.local.json`, `.dep-guard.baseline.json`,
   `.vault-guard.json`, `.vault-guard.local.json`, `.vault-guard.baseline.json`,
   `.gitattributes`, `.intent-guard/intent-contract.yaml`,
   `.intent-guard/config.yaml`, `.conductor/intent-contract.yaml` and
   `.conductor/config.yaml`. A merge ref's first parent can be many
   commits behind the tip, so without this a run could be judged by rules older
   than the tip holds. `--full-tree` because the CLI reads these at the top level
   whatever `working-directory` says. The accepted cost: a pull request that
   changes one of these files and lands while queued stays red.

A failed move, or a move the re-read does not confirm, fails the step, publishes
no `sha` and removes the ref.

NOT COVERED, ON PURPOSE. Condition 8 does not reach a config file a policy names
by a custom path, a gitleaks `[extend]` target, the `package.json` workspaces and
Python manifests dep-guard reads from the base, dep-guard's `.npmrc` (a registry
setting, not a rule), `docs/superpowers/specs` (a pull request adding its own
spec is common, so listing it would keep ordinary pull requests red, and the
worst case is an older spec, still judged), an archived contract under
`.intent-guard/contracts` or `.conductor/contracts`, or any control file a gate
adds later. Reaching those needs a tightening inside the merge ref's lag, a pull
request whose result equals the tip's tree exactly, and that tightening living in
an unlisted file. The result is a run under older rules.

A LINK AT A CONTROL DIRECTORY IS NOT SEEN EITHER, because `git ls-tree` lists
nothing below a symbolic link. With a link at `.intent-guard` or `.conductor` on
both sides, with different targets, the file below it lists as absent at both,
and conductor's own reader refuses such a path. The one-sided case was measured:
a real directory with no contract at the first parent, and at the tip a link to a
frozen contract. That repoints and exits 0 with nothing checked, and a later pull
request on that tip gets exit 2. So on that one shape this rule gives a clean run
that judged nothing, where the refusal would have said so.

Direct CLI use has none of this, because moving a ref is a write and
src/trust-base.ts only reads.

THE REPORT SAYS THE BASE MOVED, AND THE VALUE BEHIND THAT SENTENCE DECIDES
NOTHING. The fetch step publishes the tip it moved past as the `base-tip` output,
and the gates step hands it over as `CONDUCTOR_BASE_TIP`. `withMovedBaseTip`
(src/trust-base.ts) honors it only when the repository bears it out: a full id
of a commit, neither HEAD nor the trust base, with HEAD's tree, and the trust base
is HEAD's first parent. Otherwise it is ignored without a word. The only readers
of the result are `baseMovedSentences` (src/output-text.ts) and the SARIF
`conductor/base-moved` notification. The CLI cannot derive this: the private ref
at HEAD's first parent is also what every ordinary pull-request run looks like,
and the tip is gone by the time it runs. Checking the value does not make it an
authority: a value that passes changes one sentence and no decision. Pinned by
"still refuses the first parent when the private ref was not repointed: the ref
stays the authority" (it also sets the value, and the run is still refused), "says
so in the SARIF log as a notification, never a result", "prints nothing when the
value is %s, in the text report or the SARIF log" and "prints nothing when the
trust base is not the first parent of HEAD, though the tip has its tree" in
tests/action.test.ts.

Pinned by, in tests/action.test.ts, "keeps the tip when HEAD is a commit other
than github.sha, though every other fact matches", "keeps the tip when HEAD has
three parents: not the shape of GitHub's merge ref", "keeps the tip when the
first parent already is the tip: the issue 69 shape", "keeps the tip when the
first parent is not an ancestor of the tip", "treats a file changing only its
mode as different", "treats a file swapped for a symlink with the same blob as
different", "compares the control files at the repository root when
working-directory is a subdirectory", "holds every control file conductor knows
in the step list", "fails closed when update-ref reports success and the ref did
not move" and "leaves no private ref when only the repoint write fails and the
delete works". The per-event, per-file, per-landing and read-failure cases are
parameterized in the same describe. The list test holds the step to the names
`src/products.ts` and `NATIVE_CONTRACT_PATHS` know. The dep-guard and vault-guard
files, the two `config.yaml` paths and `.gitattributes` are known to conductor by
no export, so they sit in that test's literal list only, and a gate that adds a
control file is not noticed by it.

### An explicit trust-base redirect gets a refusal at two places, and neither closes the whole hole

New for issue #58. `refuseTrustBaseRef` above only refuses a ref that
resolves to HEAD's own commit or to HEAD's own tree, which covers HEAD itself
and an UNMOVED `origin/<pr-branch>`. Once the base branch has moved,
`origin/<pr-branch>` no longer matches either test, so a same-repo pull
request could set `trust-base` to its own branch, in its own workflow file,
and have this package read `.guardrails.yaml` from the pull request after
all, handing the pull request the whole policy. Found in review of #53.
dep-guard's own base input took the stronger line for its base input in
0.8.0: on a `pull_request` event an explicit value is refused outright rather
than merely checked against HEAD. This package now does the same, at two
places, and the two do not depend on each other; neither is the fix for a
pull request that edits its own workflow file, which is a different, wider
gap this entry states last and precisely.

THE ACTION REFUSES AN EXPLICIT REDIRECT ON `pull_request` AND
`pull_request_target` EVENTS, in the validate step (`action.yml`, the check
at action.yml#runs.steps.validate). Modelled on the backward-pin rule earlier in the same
step: the same event test, `GITHUB_BASE_REF` non-empty, declared in the
step's own `env:` mapping from `github.base_ref` so it cannot come from the
workflow file; and the same scope, `pull_request` and `pull_request_target`
only, for the same reason the backward-pin rule is scoped there (a push to an
unprotected branch runs its own author's workflow file regardless, and
`merge_group` never sets `GITHUB_BASE_REF` at all). Off those events the
input works exactly as before, since that is what it exists for. Refused with
the value given and the fix, which is to remove the input: the action already
fetches the base commit and passes that commit id (`--trust-base "$TRUST_BASE_SHA"`, action.yml#runs.steps.gates). THE TWO EVENTS ARE
REFUSED FOR DIFFERENT REASONS, and the validate step's own message says so:
on `pull_request` the workflow file IS the pull request's own, so the input
is settable by the thing it judges; on `pull_request_target` the workflow
file is the BASE branch's own instead, so that particular attack does not
apply, but the input is refused there too because pull-request mode already
derives the trust base on both events and an explicit redirect has no
legitimate use on either.

THE CLI CHECK CATCHES A MISCONFIGURED OR INNOCENT-LOOKING REDIRECT WHEN
`GITHUB_BASE_REF` IS SET, for anyone invoking the CLI directly in CI, whether
or not the Action's validate step ran first
(`refuseTrustBaseForPullRequest`, src/trust-base.ts#refuseTrustBaseForPullRequest, wired into
`policyForRun` in src/cli.ts#policyForRun and read from `process.env` at
src/cli.ts#buildProgram). `GITHUB_BASE_REF` is Actions' own pull-request signal: the
base branch's NAME on `pull_request` and `pull_request_target`, empty
everywhere else. When it is set, the given `--trust-base` is accepted only
when it resolves to the SAME COMMIT as `origin/<githubBaseRef>`, which is
exactly the commit the composite action fetches into
`refs/conductor/trust-base` and then passes (`--trust-base "$TRUST_BASE_SHA"`,
action.yml#runs.steps.gates; an explicit `trust-base` input is passed only when it is
set, action.yml#runs.steps.gates, and the validate step has already refused that
input on a pull request; on the shape in "When the base branch reaches the merge
ref's own tree" the action passes the merge ref's first parent instead, accepted
because it equals the private ref and not because it equals
`origin/<githubBaseRef>`), so an ordinary pull-request run is unaffected. A ref naming the pull request's own branch,
or anything else that disagrees, is refused naming both refs and both
commits.

CHECKED BEFORE `refuseTrustBaseRef`, AND DELIBERATELY NARROWER THAN IT: this
check says nothing about HEAD or about tree equality, only about whether the
given ref agrees with the one Actions says this run must use
(`policyForRun`, src/cli.ts#policyForRun, `pullRequestRefusal ??
refuseTrustBaseRef(...)`). The `??` means the SECOND function still runs
whenever the first returns null, in either order, so the ORDER between the
two is not what keeps the equal-tree first-parent exception from issue
#69/#73 available: on an ordinary pull-request run BOTH checks independently
return null (the given ref is the identical spelling of
`origin/<githubBaseRef>`, and, separately, its relationship to HEAD's commit
and tree passes the exception), so either order reaches the same accepted
outcome. What the order DOES decide is which REFUSAL MESSAGE wins on a ref
that both checks would refuse: checking `refuseTrustBaseForPullRequest`
first means a pull-request-scoped redirect is named as exactly that, in a
sentence that says GITHUB_BASE_REF and the base branch, rather than
surfacing as the same-commit or equal-tree message a reader would have to
already know implies a pull-request problem. Every ref is spelled in full
(`refs/remotes/origin/<githubBaseRef>`), because a short name resolves through
`refs/tags/` first, and a short given ref that matches more than one kind of
ref is refused (`refuseAmbiguousRef`). When `refs/remotes/origin/<githubBaseRef>`
exists an explicit given ref must resolve to the same commit, and a mismatch is
a refusal naming both. The action's private `refs/conductor/trust-base` is the
authority and is accepted with no comparison at all (a base branch that
advanced since checkout is benign). FAILS CLOSED when
`refs/remotes/origin/<githubBaseRef>` does not exist, naming it, unless the
given ref is the private ref, accepted the same way: reachable on the default `actions/checkout`
(fetch-depth: 1) when the base branch was not fetched. The ACTION fetches the
base into that private ref itself (depth 1 on a shallow checkout, always
forced, from the explicit server URL, and it fails the step, deleting only a
stale private ref, if the fetch fails), so on the action a depth-1 checkout does NOT fail closed
here any more: the private ref resolves. What a depth-1 checkout now fails closed on is the history gate
(gitleaks), described in the next paragraph. When the GIVEN ref does not
resolve at all, this returns null rather than refusing a second time under a
different message: `refuseTrustBaseRef` is the function with its own sentence
for that shape.

A HISTORY GATE IN A SHALLOW CHECKOUT IS COULD-NOT-RUN, AND ENFORCED UNDER A
TRUST BASE. With the default depth 1 the action's own depth-1 fetch of the base
makes the trust base resolve while HEAD is a grafted shallow merge commit, so
`<base>..HEAD` holds ONE commit and gitleaks, which reads history and not the
tree (`readsHistory` in src/products.ts), never sees a secret added and then
removed inside the pull request. Measured: 0 hits shallow against 2 full for
the same pull request. `runGateInner` (src/gate-runner.ts, before the version
probe) therefore asks `git rev-parse --is-shallow-repository` for every gate
whose profile says `readsHistory` and, when it says true, returns
could-not-run with reason `history-shallow` and a remedy naming
`fetch-depth: 0`. Under a trust base `enforce` is forced true whatever the
policy says (exit 2); on a local run the policy's own `enforce` stands.
conductor NEVER deepens the checkout itself. An earlier revision of this file
said depth 1 fails closed for the base ref only, and that the history gate
was covered by the same remedy; it was not covered, it silently passed.
Pinned by tests/gate-runner.test.ts ("is could-not-run and ENFORCED under a trust base, naming fetch-depth: 0, without spawning gitleaks") and tests/gate-runner.test.ts ("is could-not-run on a local run too, keeping the policy enforce value"), against a real depth-1 clone.

WHAT NEITHER LAYER CLOSES, stated because the obvious summary is wider than
either rule, the same discipline the backward-pin section above holds itself
to. A CLI invocation on a pull request can simply not pass `--trust-base` at
all, in which case `policyForRun` reads HEAD's own policy and nothing here
refuses it (src/cli.ts#policyForRun, the `trustBase === undefined` branch, which
this feature does not touch). A workflow step can blank `GITHUB_BASE_REF` in
its own `env:` mapping, which turns `refuseTrustBaseForPullRequest` into a
no-op by its own contract (the function returns null immediately when its
third argument is empty, src/trust-base.ts#refuseTrustBaseForPullRequest) exactly as it is supposed
to off a pull request, so a workflow that empties the variable on purpose
gets the same no-op a push build gets on merit. And the Action has the
matching gap at the workflow-file level: a pull request can pin `uses:` to an
action tag published before this fix, in its own workflow file, the same way
the backward-pin rule's own "what this does not cover" already states for
the four `*-version` inputs. Nothing here is a second control against a
workflow edit; the control for that remains branch protection on the base
branch with review required for `.github/workflows`, exactly as the
backward-pin rule says of itself, and neither of the two checks in this
entry claims to be a substitute for it.

Pinned by tests/trust-base.test.ts ("refusing an explicit trust-base that
disagrees with GITHUB_BASE_REF (issue #58)"): the no-op with `GITHUB_BASE_REF` unset, the
accepted case where the given ref resolves to the same commit as
`origin/<githubBaseRef>`, the refusal naming both refs and both commits on the
simplest disagreeing shape, the fail-closed case when
`origin/<githubBaseRef>` does not resolve, the given-ref-unresolvable case
deferring to `refuseTrustBaseRef`, and the equal-tree first-parent exception
from issue #69/#73 left reachable afterward. Separately, "refuses the real
#58 shape" is the one case where `refuseTrustBaseRef` ALONE (no #58 fix)
genuinely accepts the ref: a merge commit whose first parent is a base that
moved since the fork and whose second parent is the pull request's own
branch, where the merge tree matches neither parent's tree, so neither of
`refuseTrustBaseRef`'s own checks fires, and the test asserts that directly
(`refuseTrustBaseRef(repo, prBranchTip)` returns null) before asserting that
`refuseTrustBaseForPullRequest` refuses it. End to end through the CLI,
tests/cli.test.ts ("the CLI refuses an explicit trust-base that disagrees
with GITHUB_BASE_REF (issue #58)"): the same simplest-shape refusal, the accepted
`origin/<base>` shape, GITHUB_BASE_REF unset leaving the ORIGINAL (pre-#58)
refusal message in place (what tells apart a correctly-scoped check from one
that fires unconditionally), and the same real #58 merge-commit shape driven
through a real repository and the built CLI. The Action, tests/action.test.ts
("action.yml refuses an explicit trust-base input on a pull request" and,
separately, "declares TRUST_BASE in the validate step, so the pull-request
refusal below can read it"), driven by running
the real validate step's script: refused on a pull_request event, accepted
off one, accepted when no input was given at all, and the step's own `env:`
wiring for `TRUST_BASE` pinned on its own, since nothing else in the suite
would go red if that one line were deleted.

## The intent gate's own reasons are classified by prefix, and every prefix is a liability

The intent gate can block for reasons that are neither a budget violation
nor drift, and it pushes all of them into one `reasons` array with nothing
structured saying which is which. So the umbrella matches them by PREFIX,
copied from that gate's own source (`GATE_STATE_REASON_PREFIXES`,
src/normalize.ts#GATE_STATE_REASON_PREFIXES). Five kinds today: an invalid contract, a missing
one, an unfrozen one, and the two pull-request-mode refusals 1.4.0 added.

TWO DEFECTS OF THIS DESIGN HAVE NOW BOTH HAPPENED, and both were silent,
which is why the mechanism is written down here rather than left in a
comment.

1. A PREFIX GOES STALE WHEN UPSTREAM REWORDS. The no-contract sentence
   interpolates the state directory name, and intent-guard 1.3.0 renamed
   that directory. The umbrella matched only the old spelling, so from
   1.3.0 onward the classifier was DEAD: a no-contract block was filed as
   the unattributed backstop instead of `contract-missing`, and the SARIF
   details said `unattributed` where a consumer filters on the kind. Fixed
   in 0.3.0 by matching both names, canonical first, which is the order the
   umbrella already uses when reading the two state directories. Pinned by
   tests/normalize.test.ts (describe block "the no-contract reason under both state-directory names").
2. AN UNCLASSIFIED REASON DISAPPEARS FROM THE REPORT WHEN SOMETHING ELSE
   BLOCKS. The backstop that catches unclassified reasons fires only when
   NOTHING ELSE blocked (src/normalize.ts#normalizeIntentGuard), so a pull request that
   forged a contract approval AND breached a change budget reported only
   the budget breach. The run still failed; the report never said the
   approval was self-granted, which is the one sentence pull-request mode
   exists to produce. Found by running the real 1.4.0 gate against a
   crafted pull request rather than by reading the code, which is the only
   way this class of defect surfaces. Fixed by classifying both refusals.
   Pinned by tests/normalize.test.ts ("keeps the refusal in the report when a budget violation blocked as well"), which puts a self-approval
   refusal and a budget violation in one run and asserts both survive.

The prefixes are enumerated against the real strings in
tests/normalize.test.ts (describe block "the known gate-state reason strings") and tests/normalize.test.ts (describe block "intent-guard's pull-request-mode refusals"), so an upstream rewording turns
a test red rather than dropping a reason out of every report. That is the
whole of the defence, and it is only as good as somebody re-running it
against a new gate release.

## Gate resolution: the name outranks the location, and the location outranks nothing

Resolution loops over CANDIDATE NAMES on the outside and LOCATIONS on the
inside (src/resolve.ts#resolveGateBinary, with src/resolve.ts#locate). The obvious
loop is the other way round, and it pins a repository to whatever name
happens to be global: a machine with a leftover pre-rename install on PATH
would beat the repository's own current-name dev dependency, silently, for
as long as the old package stayed installed.

Within one name, the repository's own `node_modules/.bin` beats PATH
(src/resolve.ts#locate). This was the other way round until a dogfood run
found a global gate build running over a repository's own pinned one, with
the report naming a version that repository had deliberately not chosen.
`pnpm exec` in the same repository runs the pin, and the package manager
is the one the lockfile agrees with.

The two orderings are opposite on purpose. A NAME is a statement about
which product, and the repository has no say in that. A LOCATION is a
statement about which build, and the repository does.

AND ON A PULL-REQUEST RUN `node_modules/.bin` IS NOT A LOCATION AT ALL,
because there the repository making that statement about which build is the
pull request. That is rule 1c in the source comment, it is decided by the
caller rather than here (`skipNodeModules`, src/resolve.ts#ResolveOptions) and it
is described in full in the trust-boundary section above. Nothing else in
this section changes on such a run: the name ordering, the `command:`
override and the version probe are the same, and the probe takes the skip
too because a probe runs the binary.

A `command:` in the policy overrides resolution entirely. It must be an
absolute path, refused at parse time otherwise, because a bare name would
be resolved against PATH, which is what resolution already does
(src/policy.ts#parsePolicy). A configured command that is not a file THROWS
rather than falling back, because the user named one specific file and
running something else would run a different tool than the one they asked
for (src/resolve.ts#resolveGateBinary). A configured `.js` file without the
executable bit is run through this same Node, which is what its shebang
asks for (src/resolve.ts#resolveGateBinary).

There is no npx fallback, deliberately. It would make what ran depend on a
package cache the report cannot describe, and a gate that ran from an
unknown version is worse than one honestly reported missing.

Only a binary the candidate table marks version-safe is asked
`--version`. The per-command binaries shipped before their product's 1.2.0
ignored the flag and RAN THE GATE against the current directory instead,
so a probe there would have side effects on the user's repository. When
the resolved binary is one of those, the unified binary of the same
product is resolved separately and asked instead, and when that is not
installed either the version is reported unknown rather than guessed
(`versionProbeFor`, src/resolve.ts#versionProbeFor, driven from the candidate
table's `versionSafe` field at src/resolve.ts#CANDIDATES).

THIS IS BELT AND BRACES AGAINST A CLASS OF BUG, NOT A LIVE HAZARD, and
the difference matters to anyone deciding whether the fallback still
earns its keep. No published version under the names this file resolves
has the bug: the fix is the commit v1.2.0 points at, only 1.2.0 and 1.2.1
were ever published under these names, and the releases that had it were
the pre-rename packages the resolver already refuses to resolve at all
(the comment at src/resolve.ts#CANDIDATES says which, and
tests/resolve.test.ts ("does not resolve the intent gate from a binary literally named conductor") pins the refusal). An earlier draft of this file
said the fix was merged upstream but unpublished, which had stopped being
true; the source comment at src/resolve.ts is the corrected one.

It is kept anyway, because it costs one field on a candidate and a
fallback nobody exercises, and because the failure it prevents is silent
and happens in the user's own repository rather than in this one.

Pinned by tests/resolve.test.ts ("prefers the repository own pin over a global install of the same name") (repository pin over global install),
tests/resolve.test.ts ("still keeps the current name ahead of an older one, wherever each is installed") (current name over older name wherever each is installed), tests/resolve.test.ts ("returns null when nothing resolves, rather than guessing a name") (null
rather than a guess), tests/resolve.test.ts ("does not resolve the intent gate from a binary literally named conductor") (a binary literally named conductor never
satisfies the intent gate), tests/resolve.test.ts ("lets an absolute command in the policy override resolution entirely"), tests/resolve.test.ts ("infers the argument prefix from a configured command own name"), tests/resolve.test.ts ("runs a configured script through node when it is not executable itself") and tests/resolve.test.ts ("reports a configured command that does not exist rather than falling back silently") (the `command:`
override and its refusals), tests/resolve.test.ts ("probes the resolved binary when asking it for a version is safe"), tests/resolve.test.ts ("never asks a per-command binary for its version, because that runs the gate") and tests/resolve.test.ts ("probes the umbrella binary of the same product when the resolved one is unsafe to ask") (the version probe: the safe
binary is probed, the per-command one is never probed, and the unified
binary of the same product is probed in its place), and by
tests/policy.test.ts ("rejects a non-absolute command override") for the absolute-path rule. The candidate table
itself is pinned at tests/resolve.test.ts ("lists only the current names for the intent gate") and tests/resolve.test.ts ("has exactly one candidate for the two gates that were never renamed").

### Under the Action, a gate that is not at the pin does not run, from every location

The Action hands conductor the versions it pinned
(CONDUCTOR_EXPECTED_DEP_GUARD_VERSION and its two siblings, src/run.ts#EXPECTED_VERSION_ENV;
exact x.y.z only, src/run.ts#expectedVersionOption, and the Action's validate step refuses
anything else before conductor runs). Since 0.13.0 (operator ruling
2026-10-18, design
docs/superpowers/specs/2026-10-18-version-skew-could-not-run.md), when that
expectation is present and the resolved family gate reports a different
version, WHEREVER the binary came from (node_modules/.bin, PATH or a policy
command), the gate is could-not-run, reason `version-skew`; when the
version cannot be read at all it is could-not-run, reason
`version-unverified` (fail closed: the run cannot show the build is the
pinned one). Both are decided in one place, directly after the version
probe and before the command-line floor and `decideTrustBase`, so nothing
past the probe runs (src/gate-runner.ts#runGateInner, one builder at
src/gate-runner.ts#versionNotExpected), and both are ENFORCED whatever the policy's
`enforce` says; `--advisory` never touches exit 2. A timed-out probe stays
`timed-out`, and under the expectation it is enforced too, for the same
reason. With no expectation (every plain CLI run) none of this runs and
nothing changed. Resolution order is unchanged.

The intent gate's preparation is no exception (residual 3, closed
2026-10-20). On a pull-request-shaped run the preparation spawns the
resolved intent-guard for import-spec and freeze before runGate, and a
failed or timed-out preparation ends the gate there. Before this fix that
skipped the version decision entirely: on an Action push run (no trust
base, so node_modules/.bin outranks the Action's install) with the `spec`
or `base-ref` input set and `enforce: false`, an off-pin devDependency
whose import-spec failed read `preparation-failed`, not enforced, exit 0.
Now runAll makes the same decision first, after the head-controlled
program check and before any preparation spawn
(`expectedVersionBeforePreparation`, src/gate-runner.ts#expectedVersionBeforePreparation, called at
src/run.ts#runAll), with the same probe and the same builder, so an off-pin
or unreadable build is `version-skew` or `version-unverified`, enforced,
and only its `--version` is ever spawned. An on-pin build whose
preparation fails keeps the existing rule: enforced under a trust base,
the policy's `enforce` otherwise. Pinned by
tests/intent-run.test.ts ("is version-skew and exit 2 for an off-pin intent-guard whose preparation would fail, with enforce: false and no trust base"),
tests/intent-run.test.ts ("never spawns an off-pin intent-guard for import-spec or freeze, even when its preparation would succeed"),
tests/intent-run.test.ts ("is version-unverified before the preparation when the version cannot be read under the expectation"),
tests/intent-run.test.ts ("is an enforced time-out before the preparation when the version probe is stopped under the expectation"),
tests/intent-run.test.ts ("is version-skew, not preparation-failed, for an off-pin PATH intent-guard under a trust base"),
tests/intent-run.test.ts ("keeps the policy enforce for an on-pin intent-guard whose preparation fails with no trust base")
and tests/intent-run.test.ts ("changes nothing without the expectation: an off-pin intent-guard is prepared as before").

STILL OPEN: a policy `command:`
naming the legacy intent-guard-check is version-checked through the first
version-safe `intent-guard` sibling found, which under the Action is the
pinned install, so an old build named that way is not caught; it needs a
maintainer-written base policy pointing at a pre-1.2.0 build.

The expectation is a control input in ONE DIRECTION ONLY: it can add a
could-not-run and never clear a gate or drop a finding, so a wrong value
fails closed. History: until audit 2026-10-18 (the intent-guard audit's
MB3) the 0.12.0 warning fired for PATH alone, so on a push run a
repository's own devDependency in node_modules/.bin (which outranks the
Action's global install by the rule above) ran stale gates with nothing
printed; 0.12.0 warned from every location and announced this change. A
pull-request run never consults node_modules/.bin, so a skew there comes
from PATH or a policy command.

Where it is said: the could-not-run detail names the found and expected
versions, the place in words or repository-relative (never a machine path),
and the remedy for its source (`versionSkewRemedy`, src/gate-runner.ts#versionSkewRemedy,
the one place it is written); the `versionSkew` record is kept on a
`version-skew` outcome only, for the job-log error line on stderr
(`versionSkewWarnings`, src/output-text.ts#versionSkewWarnings), which names the file; a
`! conductor/version-skew` line under the gate header in the text report
(`versionSkewLine`, src/output-text.ts#versionSkewLine), and so in the pull request
comment; a note-level `conductor/version-skew` notification in the SARIF
umbrella run (src/output-sarif.ts#versionSkewNotifications) beside the gate's own could-not-run;
and, in GitHub Actions only (GITHUB_ACTIONS=true), an `::error::`
annotation and a step-summary paragraph (src/cli.ts#buildProgram). The found
version is cut to version characters (`versionCharacters`,
src/gate-runner.ts#versionCharacters) before it reaches any of those surfaces, because
the family probe accepts anything after x.y.z.

Pinned by tests/gate-runner.test.ts ("is could-not-run, version-skew, for a skewed node_modules/.bin gate, and never runs its scan"), tests/gate-runner.test.ts ("is could-not-run for a skewed PATH gate, naming PATH and never its machine path"), tests/gate-runner.test.ts ("is enforced even when the policy says enforce: false"), tests/gate-runner.test.ts ("runs a gate at the expected version, with no skew"), tests/gate-runner.test.ts ("changes nothing without the signal: the skewed gate runs"), tests/gate-runner.test.ts ("is could-not-run, version-unverified, when the version cannot be read under the signal"), tests/gate-runner.test.ts ("runs a gate whose version cannot be read when there is no signal, as before") and tests/gate-runner.test.ts ("enforces a version probe that timed out under the signal, whatever the policy says"); by the record tests
tests/gate-runner.test.ts ("records version skew for a node_modules/.bin gate, the location named repository-relative") and
tests/gate-runner.test.ts ("records version skew for a PATH gate, with its absolute path"); and
through the CLI by tests/cli.test.ts ("names both versions and where the binary was found, and is could-not-run with exit 2"), tests/cli.test.ts ("says nothing when the versions match, or when nothing says what to expect"),
tests/cli.test.ts ("outside Actions, under the signal, names the location and exits 2 without running that binary"), tests/cli.test.ts ("puts the skew in the SARIF log and in the gate block of the text report"), tests/cli.test.ts ("in GitHub Actions also writes an error annotation and a step-summary line"), tests/cli.test.ts ("warns for a PATH gate in Actions the same way"), tests/cli.test.ts ("says nothing anywhere when the node_modules/.bin gate matches the pin"), tests/cli.test.ts ("exits 2 for a skew even when the policy says enforce: false, and even with --advisory") and tests/cli.test.ts ("exits 2 when the version cannot be read under the signal, and 0 without it"). Mutations, each run against tests/gate-runner.test.ts and
tests/cli.test.ts: recording the skew and running the gate anyway (the
0.12.0 behaviour) turned 8 red; dropping the skew branch and its record
turned 13 red; dropping the unreadable branch turned 2 red (the two
version-unverified cases); keeping the policy's `enforce` turned 2 red (the
two enforce: false cases); leaving a timed-out probe under the signal to
the policy's `enforce` turned 1 red; failing an unreadable version closed WITHOUT the
signal turned 6 red (the two no-signal controls and four trust-base and
plain-run cases elsewhere). The version cut is pinned by
tests/cli.test.ts ("cuts a probed version with junk after x.y.z to version characters on every GitHub surface").

## The policy file is a passthrough, and the reserved list is the only exception

Gates are keyed by the ROLE they fill, and the product filling it is a
field inside (src/policy.ts#GATE_ROLES, and the shipped schema). A product
rename or a swap is then a one-line edit rather than a rename of the key a
repository wrote its CI around. A policy that puts a product in a role it
does not fill is rejected at parse time, because the failure mode of
accepting it is confusing rather than loud: the secrets section of the
report would carry dependency findings (`PRODUCT_FOR_ROLE`,
src/policy.ts#PRODUCT_FOR_ROLE, enforced at src/policy.ts#parsePolicy).

There is deliberately no shared severity threshold. Two of the three
products share a four-level scale; the third scores a weighted rubric from
0 to 100 and has no per-finding severity at all. A top-level `failOn`
would read as one decision and mean three different things, so the schema
refuses it outright rather than ignoring it. Each gate keeps its own
threshold in its own `options` block, spelled the way that gate spells it.

`options` keys are the gate's own long-flag names with the dashes
stripped, and this package never maps, renames or interprets one
(`renderOptionFlags`, src/policy.ts#renderOptionFlags). `true` renders as `--key`,
`false` as `--no-key` (commander's own convention, and the one negation
rendering that is right without knowing the flag), a scalar as `--key
value`, and an array as one pair per entry. The one exception to `true`
(issue 161), general across gates and not an intent-guard special case:
where the gate's own help, as recorded in `NO_VALUE_FLAGS`
(src/policy.ts#NO_VALUE_FLAGS), has a value-less `--no-key` and no value-less
`--key`, `true` renders nothing (`onlyNegatedSpelling`,
src/policy.ts#onlyNegatedSpelling). The premise is that table's: it lists only
value-less flags, so a gate with a VALUED `--key` beside a value-less
`--no-key` would wrongly lose `true`, and no gate has that shape today.
Such a flag's default is on, so `true` asks for the default. intent-guard
1.10.3 `check` refuses `--require-frozen` as an unknown option, which made
`require-frozen: true` could-not-run on every directly spawned intent run;
gitleaks `banner` and `color` and osv-scanner `ignore` and `resolve` were
could-not-run the same way, since those binaries refuse the positive
spellings (measured in review), and now take the same path. A flag the
table does not know, or one it lists in both spellings, renders as before;
the decision is per product. Pinned by tests/policy.test.ts ("renders
nothing for require-frozen true on intent-guard, whose check accepts only
--no-require-frozen", "applies to every gate: true renders nothing for
gitleaks banner and color and osv-scanner ignore and resolve", "keeps
--key for a flag whose gate lists both spellings, and for a flag it does
not list at all" and "decides per product: the same key on a gate that
has no negated spelling still renders") and tests/intent-run.test.ts ("spawns no --require-frozen for
require-frozen true, and the gate runs rather than being unparseable"). Keys are sorted, so two policy
files differing only in key order produce the same command line and a
diffable report. That passthrough is what keeps the umbrella from growing
a second, drifting copy of three CLIs, and it is why a gate can gain a
flag without this package needing a release.

Pinned by tests/policy.test.ts ("keys gates by role, not by product"), tests/policy.test.ts ("rejects a product that does not belong to the role"), tests/policy.test.ts ("rejects a top-level shared severity threshold, which the draft calls a trap"), tests/policy.test.ts ("keeps each gate threshold in its own passthrough block"), tests/policy.test.ts ("renders option keys as the gate own flag spellings, unchanged"), tests/policy.test.ts ("renders an array option once per value"), tests/policy.test.ts ("renders options in a deterministic order regardless of file order") and tests/policy.test.ts ("rejects an option key that is not a flag spelling").

The one exception is `RESERVED_OPTIONS` (src/policy.ts#RESERVED_OPTIONS): the
handful of keys the umbrella writes itself are refused, because two
writers of one flag is a fight the user would have to debug from a stack
trace. Pinned by tests/policy.test.ts ("rejects an option the umbrella itself owns, rather than letting it fight the wrapper").

Four keys get their own message rather than the generic "the umbrella
passes that flag" sentence, because a rejection that gives the wrong
reason sends somebody looking in the command line for a flag that is not
there under that name, or is not there on every run, and concluding the
rejection is a bug in this tool (`reservedReason`, src/policy.ts#reservedReason).
Two of them, intent-guard's `base` and vault-guard's `format`, name a flag
the umbrella never writes under that name at all. The other two, `trust-base` on dep-guard, vault-guard and intent-guard, and
dep-guard's `base`, are flags the umbrella does write, but only on some runs.
gitleaks and osv-scanner are never handed `--trust-base`.

- `trust-base` on dep-guard, vault-guard and intent-guard
  (src/policy.ts#reservedReason). The umbrella writes it on a pull-request run for
  those three, pointing at the base ref it read its own policy from. It is
  not written for gitleaks (tests/policy.test.ts ("scopes gitleaks to base..HEAD and passes the base-ref config on a pull-request run") and tests/gate-runner.test.ts ("on a pull request, hands gitleaks the base config and ignore file and scopes history to base..HEAD")) or for osv-scanner (tests/policy.test.ts ("asks osv-scanner for json on stdout over exactly the tracked lockfiles, with the base-ref config on a pull request")).
- `base` on the intent gate, because the umbrella computes the change set
  itself and passes `--paths`, and a `--base` inside the gate would be
  resolved against a `--project` that may be a temporary directory with
  no repository in it (src/policy.ts#reservedReason). Pinned by
  tests/policy.test.ts ("rejects base on the intent gate, naming the key rather than failing in CI") and tests/policy.test.ts ("explains base on the intent gate for the reason it is actually rejected"), the second of which asserts the
  message names `--paths`.
- `base` on the dependency gate, reserved on every run despite the
  umbrella writing `--base` itself on some of them. On a pull-request run
  the umbrella writes `--base` to dep-guard itself, pointing at the same
  ref as `--trust-base` (dep-guard issue #62; src/gate-runner.ts, the
  dep-guard branch of `gateArgs`), so a policy-supplied value would be a
  second writer. Otherwise the umbrella writes `--staged` on a staged
  run, and a policy-supplied base would fight that, since dep-guard's own
  CLI refuses `--staged` and `--base` together; on a plain run the
  umbrella writes neither flag, and a policy-supplied base would silently
  decide what that run compares dependencies against, without going
  through the trust base the umbrella itself decided
  (src/policy.ts#reservedReason). Pinned by tests/policy.test.ts ("explains base on the dependencies gate as whichever flag it collides with or silently changes"), which
  asserts the message names `--staged`, and by tests/policy.test.ts ("gives dep-guard both --trust-base and --base, naming the same ref, when trust base is decided and the run is not staged"), which
  asserts the umbrella's own `--base` and `--trust-base` name the same
  ref.
- `format` on the secrets gate, because the umbrella writes that option
  under its SHORT name, `-f json` (src/policy.ts#reservedReason). Pinned by
  tests/policy.test.ts ("explains format on the secrets gate as the short flag the umbrella actually writes"), which asserts the message names `-f`.

The last two were recorded here as the prose giving the wrong reason: the
generic sentence said "the umbrella passes that flag to this gate
itself", which is false of both. The code was the wrong one and both
messages have been rewritten.

Two more facts about dep-guard's `--base`, recorded for completeness;
neither changes behaviour.

- Conductor's own `--base <ref>` option (src/cli.ts#buildProgram) feeds only
  the intent gate: it becomes `RunOptions.base` (src/run.ts#RunOptions) and is
  passed straight through to `prepareIntent` (src/run.ts#runAll), which
  resolves it into the base ref the intent gate diffs against.
  `isPullRequestShaped` in src/run.ts reads the same option only to
  decide whether this run counts as pull-request shaped at all (a trust
  base on its own also makes it so, and then the change set is measured
  from the trust base). `--base`
  never reaches dep-guard, which follows the decided TRUST base instead
  (`trustBase.ref`, above). So `conductor run --trust-base origin/main
  --base origin/release` compares intent against `release` and
  dependencies against `main`, not the same ref for both.
- `--base` reaches dep-guard only when `--trust-base` does (the same
  `trustBase.withheld !== null` check in `spawnAndRead` that blanks the ref
  passed to `gateArgs`). A dep-guard older than its entry in
  `TRUST_BASE_MIN_VERSION` never runs on a trust-base run at all: it is
  could-not-run, so it is handed neither flag. Keying `--base` to the
  trust decision is broader than `--base` itself needs, since dep-guard's
  `--base` has been part of its CLI since the first published version with
  no version floor of its own.

THE PAIRING IS NOW HELD IN ONE DIRECTION BY DERIVATION AND IN THE OTHER
BY HAND, and which is which is the whole of the guarantee
(tests/policy.test.ts ("reserves every flag the umbrella writes, which is the direction that can hurt") and tests/policy.test.ts ("reserves nothing else without a stated reason")). `flagsWritten` calls `gateArgs`
(src/gate-runner.ts#gateArgs, exported for exactly this) over the six
shapes of run there are, pull-request mode included, and collects every
token starting with a dash. So the DANGEROUS direction is derived:
tests/policy.test.ts ("reserves every flag the umbrella writes, which is the direction that can hurt") asserts that every flag `gateArgs` writes is in
`RESERVED_OPTIONS`, and a flag added to `gateArgs` and forgotten in the
list turns that test red rather than letting a policy file write the same
flag a second time.

The other direction cannot be derived for the keys that are reserved
WITHOUT the umbrella writing them. Those are listed by hand in
`RESERVED_WITHOUT_WRITING` (tests/policy.test.ts (describe block "the reserved option list against the flags the umbrella writes")) and held to
exactly that set by tests/policy.test.ts ("reserves nothing else without a stated reason"), so a new one cannot be
added without somebody writing down why. `dep-guard`'s entry moved from
`['base']` to `[]` when the umbrella started writing `--base` to
dep-guard on a pull-request run (dep-guard issue #62); `base` on
dep-guard is derived on that shape of run like `trust-base` is, but it
stays reserved on every other shape for the reasons in its own
`reservedReason` message above, so only `vault-guard`'s `format` and
`intent-guard`'s `base` are absent from every shape `flagsWritten` covers
and need a hand-maintained entry. That list is still hand maintained, but
it is two entries long rather than the whole table, it is held against
the derived set rather than restated beside it, and each of the two has
its own message test above.

A SECOND CATEGORY, added in 0.10.0: keys reserved because they name
CONDUCTOR'S OWN setting written in the wrong place, not a flag the
umbrella writes (`CONDUCTOR_SETTING_KEYS` and its sentences in
`reservedReason`, src/policy.ts#CONDUCTOR_SETTING_KEYS and src/policy.ts#reservedReason).
`timeout-seconds` is reserved under `options` on all five gates: it is the
gate-level time limit beside `enforce`, no tool has the flag (gitleaks exits
126 on it), so the only way to write it under `options` is to mean
conductor's key. `timeout` is reserved on dep-guard, vault-guard,
intent-guard and osv-scanner, which all reject `--timeout` at the pinned
versions, so no working policy breaks; it is reserved for clarity, because
without it intent-guard's rejection reads as a rejected config file. It is
NOT reserved on gitleaks, where `--timeout` is gitleaks' own deadline and
works today: reserving it would refuse policies that pass it, which the
reserved-list comment rules out for a standing document. It stays a
passthrough and carries the `conductor/option-is-gate-own` note instead
(see "A gate that could not run is a result, never a note"). The nine
entries are a second hand-maintained list, `RESERVED_FOR_CONDUCTOR_SETTING`
(tests/policy.test.ts#RESERVED_FOR_CONDUCTOR_SETTING), subtracted in the "reserves nothing else"
check and held to exactly nine by tests/policy.test.ts ("reserves exactly the nine keys that name conductor own setting, each of them reserved"); the sentences are pinned by tests/policy.test.ts ("refuses options.timeout-seconds on every gate, pointing at the gate-level key") and tests/policy.test.ts ("refuses options.timeout on the four gates that have no such flag"), and the gitleaks passthrough by
tests/policy.test.ts ("passes options.timeout through on gitleaks, where it is gitleaks own flag").

WHAT THE RESERVATIONS DO NOT COVER, so nobody reads them as a boundary:
they match exact `options` keys only. `args` beside `command` can still
carry a literal `--timeout`, and a `no-timeout: true` key (or
`timeout: false` on gitleaks, where `timeout` stays a passthrough) renders
`--no-timeout`, which no tool accepts, so that run is could-not-run with the
tool's own rejection. On a pull request only the base policy's options are used (the head is read for the comparison and the preview), so
none of this is reachable from the pull request: the reservations are a
clarity measure for the policy author, not a trust control. Not pinned by
any test, since it is a statement of what is not covered.

## Stages are cumulative, and a gate the filter holds back is never resolved

`GATE_STAGES` is one ordered array and the order is the whole rule
(src/policy.ts#GATE_STAGES). A gate runs at its own stage and at every later one,
so a run at `ci` runs everything enabled (`runsAtStage`,
src/policy.ts#runsAtStage). Adding a fourth stopping point is an entry in that
array and nothing else.

Defaults are per role: `commit` for dependencies and secrets, `ci` for
intent (src/policy.ts#DEFAULT_STAGE_FOR_ROLE). Runtime is not what decides this. All three
together take under a second on a staged commit; the cost is CEREMONY, and
only the intent gate has any, because it wants a contract approved before
the work starts. A secret that reaches a pull request is already on a
remote, so the earliest stage is the only honest place for that one.

The protective half is about what a held-back gate never reaches, and it
is worth saying exactly rather than loosely. The partition itself is one
filter over the enabled list, taken before the run loop starts
(src/run.ts#partitionGates). The comment on that filter still says the partition
happens "before any binary is even looked for". That sentence is true of
the filter and invites the reading that resolution is hoisted. Resolution
is NOT hoisted out of the loop: each surviving gate is resolved one at a
time inside it, by `runGate` (the loop is src/run.ts#runAll, resolving at
src/gate-runner.ts#runGateInner). What the filter guarantees is therefore about the
gates it holds back, not about the ones it keeps: A GATE THE FILTER HELD
BACK NEVER REACHES RESOLUTION OR SPAWN AT ALL, because it never enters the
loop. A gate that will not run at this stage must not be able to fail the
run by being uninstalled here, and an intent gate that lives only on the
CI image is the ordinary case rather than an error.

A future change that moved resolution above the loop would break exactly
this rule while still satisfying the comment on the filter.

A deferred gate is recorded rather than dropped (`DeferredGate`,
src/run.ts#DeferredGate). It is deliberately not a `GateOutcome`: no binary was
looked for, nothing was spawned, and there is no exit code to report. It
still has to be visible, or a run at `commit` reads exactly like a run
that checked everything.

Pinned by tests/policy.test.ts ("runs a gate at its own stage"), tests/policy.test.ts ("runs an earlier gate at every later stage"), tests/policy.test.ts ("does not run a later gate at an earlier stage") and tests/policy.test.ts ("names the three stages in order, earliest first"); tests/run.test.ts ("still runs the commit gates at push, because stages are cumulative"), tests/run.test.ts ("runs everything at ci, which is the last stage"), tests/run.test.ts ("says which stage a deferred gate is waiting for") and tests/run.test.ts ("honours an explicit stage over the role default in both directions"),
tests/run.test.ts ("does not treat a deferred gate as a missing one"). That one runs with
an empty PATH and an empty repository root and still gets exit 0 and no
findings, so nothing was looked for. tests/run.test.ts ("never lets a deferred gate reach the exit code, since it was not asked to run"), and tests/run.test.ts ("leaves a disabled gate out of the deferred list rather than reporting it twice"); and end to end by tests/cli.test.ts ("runs the commit gates and defers the intent gate at --stage commit"), tests/cli.test.ts ("runs every gate at --stage ci"), tests/cli.test.ts ("runs every gate with no --stage at all, exactly as v0.1 did") and tests/cli.test.ts ("names the deferred gate in the SARIF log rather than dropping it").

## A gate `--gate` left out is recorded, not silently dropped

Added after this file was first written, and it is the same rule as the
deferred gate one applied to a different cause. `--gate secrets` narrows a
run, and before this the narrowing left no trace: an uploaded log from a
`--gate` run was indistinguishable from a log of a full one, which is
exactly the confusion the deferred notification exists to prevent.

The two facts are kept apart deliberately. A gate the POLICY FILE disables
is a standing decision somebody wrote down and is not news. A gate the
COMMAND LINE left out was on in the file and did not run this once. So
`excludedByCli` is set only for a gate that WAS enabled and is not now
(`GatePolicy.excludedByCli`, src/policy.ts#GatePolicy, set at
src/policy.ts#applyCliOverrides and initialised false at parse time,
src/policy.ts#parsePolicy). Pinned by tests/policy.test.ts ("marks the gates --gate switched off, so a later report can name them") (the gate
`--gate` switched off is marked and the named one is not), tests/policy.test.ts ("does not mark a gate the policy file had already switched off") (a gate the
file had already disabled is NOT marked, or the user's own decision is
read back to them as something the command line did) and tests/policy.test.ts ("marks nothing when no --gate was given") (nothing is
marked when there was no `--gate` at all).

It is carried on the run result as `ExcludedGate` (src/run.ts#ExcludedGate),
read off the POLICY rather than off the enabled list, because these gates
are exactly the ones the override took out of that list, and in role order
so the report never depends on the order the flags were typed
(src/run.ts#partitionGates). Like `DeferredGate` it is deliberately not a
`GateOutcome`: no binary was looked for and there is no exit code to
report. Pinned by tests/run.test.ts ("carries the gates --gate excluded, the way it carries the deferred ones") (both excluded gates are carried,
with only the named one running), tests/run.test.ts ("excludes nothing when no --gate was given") (nothing excluded without `--gate`)
and tests/run.test.ts ("gives a --gate run the same exit code a policy naming only that gate would"), which is the one that matters: a `--gate` run gets the SAME exit
code a policy declaring only that gate would, so reporting the excluded
gates never gives them a vote. That test stubs an excluded gate that would
have blocked, so the two numbers would differ if any of this reached
`composeExitCode`.

Both formats say it. One line in the text report
(src/output-text.ts#excludedLines), a clause on the one-line summary of a clean
run (src/output-text.ts#summaryLine), and a `conductor/gate-excluded`
notification in the umbrella's SARIF run
(src/output-sarif.ts#excludedNotifications). A notification rather than a result by the
discriminator below: nothing went wrong, and how much of the policy a run
covered is a statement about the run. Pinned by
tests/output-text.test.ts ("names the excluded gates in the full report"), tests/output-text.test.ts ("names them on the one-line summary of a clean run too") and tests/output-text.test.ts ("reports exclusion as a zero count on the summary, and the full report stays silent"). The zero case still prints "0 gate(s) left out by --gate" on the summary; the full report with verbose stays silent. And by tests/output-sarif.test.ts ("records a gate --gate excluded as a notification, beside the deferred ones").

## The hook: one hook, one command, one exit code

`conductor init` writes no pre-commit hook by default (issue #48, spec
decision 6). `--hook` opts in, and everything below this paragraph is
about what happens once it is given. Without `--hook`, planInit plans no
hook and refuses none (src/init.ts, the `wantsHook` branch in `planInit`; it
looks at one on disk only to word its warnings) and writes only the policy
file and the manifest; `--adopt` and
`--force` on an init with no `--hook` are refused with `flag-requires-hook`
rather than silently ignored, because both flags are about the hook alone.
`--revert` is unaffected by this flag: it still removes a hook a previous
`--hook` run wrote, whether or not the `--revert` invocation itself carries
`--hook`. This exists because `.git/hooks` is never part of a clone, so a
hook written unconditionally could not reach a second contributor's checkout
regardless, and every CI-only adopter that never wanted a local hook got one
it never asked for (spec section 2.2).

When `--hook` IS given, `conductor init` writes exactly one pre-commit hook,
and it runs the umbrella once rather than three gates (src/init.ts). It runs
`conductor run --staged --stage commit`, not every stage: a pre-commit
hook IS the commit stopping point, and running the intent gate's ceremony
there is what makes a team switch the hook off.

The exit code is passed through unchanged (src/init.ts#HOOK). The hook
written the natural way, `if conductor run; then exit 0; fi; exit 1`,
collapses 2 into 1 and so reports findings that were never looked for.
There is one message per code and not one message for both
(src/init.ts#HOOK), because calling exit 2 a blocked commit describes a
decision nobody made.

A CONDUCTOR THAT COULD NOT START IS NOT A GATE THAT COULD NOT RUN (audit
2026-12-08, L4). The shell reports a command it found and could not start
with 127 (its interpreter is missing: `env: node: No such file or
directory`, the usual shape of a global install seen from a shell with a
stripped PATH) or 126 (it cannot be executed). conductor itself exits with
neither. The hook used to give both the exit 2 line, "a gate could not
run", though no gate was involved. It now has a third line for those two
statuses: conductor itself could not start, nothing was checked, no gate is
at fault, put node on the PATH of the shell that runs git or run
`conductor init --revert`. The status is still passed through and the
commit is still blocked. Every other non-zero status keeps the exit 2 line.
Since issue 215 that line is one sentence, still last, and its fix is to
re-run `conductor init --hook` from a shell where conductor runs, so the
hook records that node (below), or `conductor init --revert`.
The "command not found" branch above it is unchanged: it fires when no
`conductor` is on PATH at all. Pinned by tests/init.test.ts ("says conductor itself could not start on exit %d, and never that a gate could not run",
"keeps the gate-could-not-run line for exit 2 and for any other non-zero status",
"blocks a real commit when conductor is on PATH and its interpreter is not, and says conductor could not start" and
"passes that status through, and says the same under sh -e, as husky runs the hook").
A hook an older init wrote keeps running as it was written, with the old
line; re-running `conductor init --hook` replaces it when it is byte for
byte what the manifest recorded, and `--revert` removes it either way (the
digest ladder under "Re-running init over a hook conductor itself wrote").

THE HOOK CAN RUN THE RUNTIME INIT RECORDED, WHERE IT MAY RECORD ONE (issue
215). The CLI hands planInit the node running it and the CLI module itself
(`process.execPath` and the realpath of the module's own file, never
`process.argv[1]`, src/cli.ts#buildProgram), never anything read from the
repository. `recordRuntime` (src/init.ts#recordRuntime) resolves the hook
file, the node, the entry and the install's `node_modules/.bin` through
every symbolic link (src/init.ts#resolveThroughLinks), and the resolved
path is the one checked and the one recorded. It records only when the
resolved hook file is under the git common directory, which git never
tracks, and only a resolved path outside the working tree or inside its
`node_modules`, given as an absolute path with no control character; a
husky tracked hook, a working-tree `core.hooksPath`, or a `.git/hooks` or
hook file linked into the working tree records nothing and says why. So does
a hook under a git directory that sits in the working tree under a name
other than `.git` (a bare repository used through `GIT_DIR`), since git
refuses to track a path only when it has a `.git` segment, and a hook file
with more than one hard link, since the write reaches every name. Every
path used for these decisions is canonicalised with `realpathSync.native`,
which returns the file system's own case, so a case-variant spelling on a
case-insensitive file system cannot read as outside the working tree.
Containment is a real parent segment, never a string prefix
(src/init.ts#isWithin), so a `..name` entry is inside. `renderHook`
(src/init.ts#renderHook) writes each path as one single-quoted shell word.

THE NODE, THE ENTRY AND THE INSTALL PASS THE OWNER AND MODE RULE AT INIT
(issue 255), the rule the command directory below has: the resolved path
and every directory above it are owned by the current user or root; the
path itself, and for the node also its own directory, which the hook puts
on `PATH`, are not writable by everyone, sticky bit or not, because the
sticky bit stops a file being replaced but not a new one, such as a gate
found by name, being added beside it; a directory above those is writable
by everyone only with the sticky bit; and group write is accepted only on
darwin for gid 0 or gid 80 and on linux for the user's private group as
getent proves it, looked up at most once per run: when it could change
the verdict, and on linux whenever a runtime is recorded, since the hook
records that gid (issue 269)
(src/init.ts#recordedPathRefusal, src/init.ts#recordedPathVerdict,
src/init.ts#recordRuntime). That is the hook's per-commit check below plus
group write, so a path init records is one the hook accepts at the next
commit, all else equal, and a path the hook would refuse is not recorded
at all. A node or an entry that fails
records nothing (`recorded: false`), and the reason names the path, the
nearest entry that failed, why and what to do; the hook then finds
conductor through `node_modules/.bin` and `PATH`, as it does at commit
with a node or entry it refuses, and init still exits 0, so on a hosted
runner whose tool cache is mode 0777 without the sticky bit init records
no runtime for that node and is otherwise unchanged. A stat that fails
records nothing and says the owner and mode could not be read. An install
that fails is left out alone (`bin` null) and `binRefused` says which
entry and why, or `binUnreadable` names it when a stat failed, and either
is printed; the node and the entry stay recorded. The chmod advice is
given only for an entry the user owns, with the caveat that a second run
may name another directory and that a directory shared on purpose should
not be changed; for root's or another user's entry it says so instead.
The command directory is never the install's path, whether or not the
install was recorded. Not applied on Windows, where the hook skips its own check.
Group write is checked again at commit (issue 269). Pinned by tests/init.test.ts (describe block "recordedPathRefusal, the owner and mode rule for the recorded node, entry and install (issue 255)"),
tests/init.test.ts ("records nothing when the directory of the %s is writable by everyone without the sticky bit, says which, and the hook refuses the same path at commit (issue 255)"),
tests/init.test.ts ("records nothing when the node file itself is writable by everyone, and says so (issue 255)"),
tests/init.test.ts ("records no install whose node_modules/.bin is writable by everyone, keeps the node and the entry, and says which (issue 255)"),
tests/init.test.ts ("records nothing when the node sits directly in a sticky directory writable by everyone, where another account could add a gate the hook would find (issue 255)"),
tests/init.test.ts ("records no command directory that is the install, even when the install itself was refused (issue 255)"),
tests/init.test.ts ("gives the chmod way out only for an entry you own, and says so for root and for another user (issue 255)"),
tests/init.test.ts ("says so when the owner and mode of the install could not be read, rather than leaving it out silently (issue 255)")
and tests/init.test.ts ("init through the real CLI with a node under a world-writable directory exits 0, records nothing, and says why (issue 255)").

What the hook runs, first match wins: the checkout's own
`node_modules/.bin/conductor`, as in 1.0.0; the recorded pair when both
exist; `conductor` on `PATH`. `PATH` is the checkout's `node_modules/.bin`
(or the recorded install's when the checkout has none), never added when
it holds a `:` (issue 239), then the `PATH` the
hook was given, then the recorded node's directory, never added when it is
empty or holds a `:`, then last the directory of the conductor command that
ran init (issue 229), only when it is a directory and holds no `:`; an
empty `PATH` gets no leading separator. When no conductor is found, the
last line gives the colon as the reason only when the checkout has a
`node_modules/.bin`; a checkout with none gets the usual advice. Pinned by
tests/init.test.ts ("leaves this checkout node_modules/.bin off PATH when the checkout path holds a colon (issue 239)"),
tests/init.test.ts ("gives the usual not-found advice when the checkout path holds a colon and the checkout has no node_modules (issue 239)")
and tests/init.test.ts ("leaves a recorded install holding a colon off PATH (issue 239)"). That directory is recorded by
src/init.ts#recordRuntime only when the command resolves to the recorded
entry and is in another directory, is outside every git working tree
(asked of git from the directory itself; anything but "not a git
repository" records nothing) and is not the recorded `bin`, and when it and
every ancestor are owned by the current user or root, it is never
world-writable, an ancestor is writable by others only with the sticky bit,
and group write is accepted only on darwin for gid 0 or gid 80, and on
linux only for the user's private group as getent proves it at init: the
primary gid, named as the user, no visible password hash, no member but
the user, the only group with that gid, and the only account with it as
primary group being the user's own (name and uid); any getent failure or
unparseable line proves nothing (src/init.ts#commandDirTrusted,
src/init.ts#privateGroupFromGetent, src/init.ts#privateGroupGid; an account
a directory service hides from enumeration, wholly or in part, is not
seen). A refusal for write alone, with every other condition holding, is
reported with the nearest refused entry and its owner, and the chmod way
out only when the user owns it (src/init.ts#commandDirRefusal), so a repository's tracked content does not
choose what is in it, and neither does another local user as far as owner
and mode bits say. Access control lists are not read: a directory its owner
or root has opened to another account through one still passes. Appended last, it shadows
nothing of the same name found earlier; a gate with two candidate names
(intent-guard, intent-guard-check) is looked up name by name across all of
`PATH`, so its first name here wins over its second name found earlier. A recorded node that is gone or not executable,
or a recorded entry that is gone, is named on stderr and the hook falls
back to `PATH`; with nothing there either it exits 1 with one last line
naming that path and the fix.

THE HOOK RE-CHECKS EACH RECORDED PATH IT WILL USE, AT EVERY COMMIT (issue
242), because init's owner and mode rule is checked once: under a shared
sticky directory such as `/tmp`, a
recorded path removed since (a cleaner, a reboot) can be made again by
another local user, and the node and the entry run the committer's
commit directly. Before anything changes `PATH`, so `id` and `find` are the
ones on the `PATH` the hook was given (else `/usr/bin`'s, else `/bin`'s,
never ones in a recorded directory), one `id -u` and one `find ... -prune`
over every prefix of each path (the path itself, each directory above it,
`/`) report any prefix that is a symbolic link, is owned by neither the
current uid nor root, or is writable by everyone without the sticky bit
(src/init.ts#renderHook). A second `find -prune` over the directories the
hook puts on `PATH` alone (the node's own directory, the recorded install,
the command directory) reports any that is writable by everyone, sticky
bit or not (issue 255): the sticky bit stops another account replacing a
file there, not adding one, and a gate is found by name. Two further
`find -prune` runs test group write (issue 269): a prefix that is
group-writable fails unless the group is one init admits (wheel or
admin on Darwin, the private gid recorded at init on Linux, no group
elsewhere). The sticky bit excuses a directory ancestor only: a recorded
file that is group-writable fails even with the sticky bit, matching init.
A PATH directory that is group-writable by a group outside those fails
whether or not it has the sticky bit; one group-writable by an admitted
group is still put on `PATH`. The first run applies the same limit to
write by everyone: the sticky bit excuses a directory, never a recorded
file. On Linux the recorded gid is read only as a decimal with no leading
zero, the form init writes, so any other value, 0 included, admits no
group; init reads a hook whose recorded gid is not in that form as edited.
The hook does not call getent at commit. Pinned by
tests/init.test.ts ("does not put the recorded %s directory on PATH once it is writable by everyone, sticky bit or not (issue 255)"),
tests/init.test.ts ("still accepts a sticky directory writable by everyone above a recorded path, as /tmp is (issue 255)"),
tests/init.test.ts ("does not put the recorded %s directory on PATH once it is group-writable by a group that admits others (issue 269)"),
tests/init.test.ts ("does not put the recorded %s directory on PATH once it is sticky and group-writable by a group that admits others (issue 269)")
tests/init.test.ts ("does not run a recorded entry that is sticky and group-writable by a group that admits others (issue 269)"),
tests/init.test.ts ("does not run a recorded entry that is sticky and writable by everyone: the sticky bit excuses a directory only (issue 269)"),
tests/init.test.ts ("refuses a group-writable command directory on %s (issue 269)"),
tests/init.test.ts ("still puts a recorded PATH directory on PATH when it is group-writable by the private gid recorded on Linux (issue 269)"),
tests/init.test.ts ("%s (issue 269)")
and tests/init.test.ts ("reads a current hook whose recorded private gid is %s as edited or not, with the manifest gone (issue 269)"). Those tests
name the operating system the hook is to believe, through a `uname` first
on its `PATH`, and the gid it recorded, so the Linux rule and Darwin's
refusal run on every runner. Darwin's admission of wheel or admin needs an
account in group 0 or 80 and is skipped by name where there is none, which
includes the hosted Linux runner. The `hook-darwin-group` job in
.github/workflows/ci.yml runs tests/init.test.ts on a hosted macOS runner,
where that case and BSD find run, and sets
`CONDUCTOR_REQUIRE_DARWIN_GROUP_CASE=1` (issue 274), under which the case
fails instead of being skipped when the platform is not darwin or the
account is in neither group. A directory in group 0 on Linux needs an
account in group 0, which neither job is relied on to have. Each printed prefix is mapped back to the chains
under it, so one failing chain is dropped on its own: the command
directory and the recorded install (`bin`) are then not put on `PATH`, the
node's directory is not either, and a failed node or entry falls back to
the conductor on `PATH` as a gone one does, naming the path, with the
same one-line exit 1 when there is none. Whether each path is there is
decided once, as the list is built: a path that was not there then is
never used in that run, even if it is there by the time it would be (it
counts as failed, saying it was not there when checked), and the nearest
directory above it that is there is checked in its place, since that is
where it could be made, and named when it fails. When `id` or `find` is
found and fails, every path counts as failed. When neither `PATH`,
`/usr/bin` nor `/bin` has one of them, the hook prints one line saying
the recorded paths could not be checked and are not used, every path
counts as failed, and the hook falls back to the conductor on `PATH` as a
failed check does, exiting 1 only when there is no conductor there either;
it does not tell the reader to re-run init, since that would not help. A
path that was not checked is never used. The entry and `bin` are not checked
when they would not be used (the checkout's own
`node_modules/.bin/conductor` runs, or the checkout has a
`node_modules/.bin`); the node and the command directory still are, since
they still go on `PATH`. Whether the checkout has those, and so whether the
install and the entry are used at all, is decided once, before the check,
and what goes on `PATH` and which conductor runs follow that decision
without asking again: when it was asked again, an install that appeared
during the check, or one left unchecked because the checkout's
`node_modules/.bin` was there and gone by the time `PATH` was built, went
on `PATH` unchecked, and an entry left unchecked because the checkout had
its own conductor ran when that conductor was gone by the time one was
chosen. Pinned by tests/init.test.ts ("does not put on PATH a recorded install that was not there when the decision to use it was made, and appeared during the check"),
tests/init.test.ts ("does not put on PATH a recorded install left unchecked because the checkout had a node_modules/.bin, when that is gone by the time PATH is built")
and tests/init.test.ts ("never runs a recorded entry left unchecked because the checkout had its own conductor, when that conductor is gone by the time one is chosen"). Skipped under Git for Windows (`OSTYPE` msys,
cygwin or win32, or `MSYSTEM` set), not verified there. What this does NOT
cover, stated plainly: a hook written by 1.2.2 or earlier does not
re-check group write at commit until `conductor init --hook` is re-run;
a private group that gains a member after init is not seen until
`conductor init --hook` is re-run, because the hook does not call getent;
modes are not otherwise re-checked; access control lists are
not read; a path can still change between the check and its use, so this
narrows the window to what changed hands, became a link, became
world-writable or became group-writable by a group that admits others, and
does not close it; and a hook written by 1.2.0 or
earlier has none of the owner and mode re-check until `conductor init --hook` is re-run. The
`ci` job runs these tests on ubuntu, whose find is GNU find and whose
`/bin/sh` is dash; the `hook-darwin-group` job runs tests/init.test.ts on
macOS, with BSD find under `/bin/sh`; busybox find is untested. Pinned by tests/init.test.ts (describe block "the hook re-checks each recorded path at every commit (issue 242)"),
whose stand-ins for system tools are a fake `id` that reports another uid,
since a test cannot make a path owned by another user without root, a
fake `find` that fails, and a fake `find` that makes the gone paths and
then runs the real one, standing for whoever makes them during the check;
the case with no `find` or `id` anywhere is tested on a hook whose two
fallback directories are replaced by one that does not exist, since every
machine it runs on has `/usr/bin/find`.

`init --hook` from a linked worktree with no
`core.hooksPath` is refused as `linked-worktree` (src/init.ts#planInit),
because git runs the common directory's hooks, which lie outside that
worktree; one with a `core.hooksPath` inside it is written to as usual. The hook an installed one is compared against, for "already
installed", is the one this run would write. An installed hook that is
this version's text for the values on its own recorded lines
(src/init.ts#isCurrentConductorHook), or byte for byte a released body
(src/init.ts#PREVIOUS_HOOK_SHA256, 1.0.0's, 1.1.0's, 1.2.0's, 1.2.1's, 1.2.2's, the one 1.2.3 through 1.4.0 shipped and 1.5.0's) once the values on
its recorded lines are emptied (src/init.ts#previousConductorHookSha256),
is updated even with no manifest, so a moved node after a `git clean` is not an edit. Pinned by
tests/init.test.ts (describe block "the hook runs the node and conductor init recorded (issue 215)"),
tests/init.test.ts (describe block "the last line of a hook that could not find conductor (issue 215)"),
tests/init.test.ts (describe block "re-init over the hook body 1.0.0 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.1.0 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.2.0 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.2.1 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.2.2 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.4.0 actually shipped"),
tests/init.test.ts (describe block "re-init over the hook body 1.5.0 actually shipped"),
tests/init.test.ts (describe block "init --hook from a linked worktree")
and tests/init.test.ts ("treats a core.hooksPath of ..hooks as inside the repository and writes there").

THE EXIT 2 LINE NEVER SAYS NOTHING WAS CHECKED. New in 1.6.0 (first-hour dry
run, 2026-12-25). On exit 2, and on any other non-zero status that is not 1,
126 or 127, the hook's last line used to read "a gate could not run, so
NOTHING was checked and this commit was not verified by any gate", also
directly under another gate's `ok, exit 0` line, on a run where that gate
had run. It now reads: a gate could not run, so this commit was NOT
verified; what any other gate reported above stands, but is not a clean
result; if there is a report above, it says why; fix that before committing.
It does not promise the name of a gate, because a refusal or a policy error
is exit 2 with no broken gate. As strong as before about the
commit, and no claim about gates that ran. The 126 and 127 line keeps
"NOTHING was checked": there conductor did not start, so it is true. The
exit status is passed through as before. Changing the line changed the hook
body, so the two bodies that had the old line with today's five recorded
lines, the one 1.2.3 through 1.4.0 shipped and 1.5.0's, are released bodies in
`PREVIOUS_HOOK_SHA256` (above), kept byte for byte as
tests/fixtures/hooks/conductor-1.4.0-pre-commit.sh and
tests/fixtures/hooks/conductor-1.5.0-pre-commit.sh: with no manifest an
unedited one is updated in place, an edited one is still refused, and one
the manifest records is updated or reverted as before, since the manifest
holds the digest of the file as it was written. The marker line is
unchanged, so the inactive-hook check and `init --revert` recognise old and
new hooks alike. Pinned by tests/init.test.ts
("says the commit was not verified on exit 2, rather than calling it a blocked commit",
"never says nothing was checked on exit 2 under a gate that ran, and never calls what ran clean",
"is the previous body, not the current one, and carries the marker and the old exit 2 line",
"updates a 1.4.0 hook with %s and no manifest in place, rather than refusing it as edited",
"updates a 1.4.0 hook the manifest records, and a revert then removes the new one",
"reverts a 1.4.0 hook the manifest records without re-running init first",
"still refuses a 1.4.0 hook somebody edited with %s, with no manifest",
"updates a 1.5.0 hook with %s and no manifest in place, rather than refusing it as edited",
"updates a 1.5.0 hook the manifest records, and a revert then removes the new one",
"reverts a 1.5.0 hook the manifest records without re-running init first" and
"still refuses a 1.5.0 hook somebody edited with %s, with no manifest, and leaves it as it was").
Not pinned: no test runs the 1.4.0 or the 1.5.0 body itself as a hook.

A `core.hooksPath` naming a directory that does not exist is said out loud
by init: in the hooks-path-outside-repository guidance, and in the write
detail for one inside the repository, which init then creates. Pinned by
tests/init.test.ts ("says an outside hooks directory does not exist, so git runs no pre-commit hook here at all")
and tests/init.test.ts ("says a configured hooks directory inside the repository did not exist until init created it").

No message mentions a bypass flag, in any branch. Every gate already
has a recorded, reviewable, scoped escape: an allow entry, an ignore path,
a baseline, or `enforce: false`. A bypass skips every gate invisibly,
including the ones that would have caught something unrelated to the
finding somebody disagreed with.

The hook has no `set -e` of its own and is written to survive somebody
else's, because husky's dispatcher runs it as `sh -e` and under `-e` the
shell exits at the failing command before its status can be captured,
which keeps the exit code and loses the line that explains it.

Two strings in the source used to contradict this: `conductor init`'s own
command description and the adopt guidance both said the hook runs "every
enabled gate", when it runs the commit stage, so a gate whose stage is
`ci`, which is the intent gate's default, is deferred rather than run.
The README said it correctly in its stages section and incorrectly in its
opening summary. All three now say the commit stage
(src/cli.ts#buildProgram, src/init-hook-detect.ts#gateHookGuidance, docs/policy-file.md, the `stage` paragraph).
The 2026-12-08 audit found the README's quick start still saying "every
enabled gate" (L2; this paragraph had recorded it as fixed), and three
refusals telling the reader to wire `conductor run --staged` with no stage
(L3): the foreign-hook guidance (src/init-hook-detect.ts#foreignGuidance)
and both branches of src/init-hook-detect.ts#generatedHookGuidance. The
README now says the commit stage there too, and all three strings say
`conductor run --staged --stage commit`, pinned by tests/init.test.ts ("tells the reader of every hook refusal to run the commit stage, as the generated hook does").
Nothing checks the README's prose.

The hook is written with the executable bit set after the write rather
than through the write's mode option, because an existing file keeps its
own mode when written through and git will not run a hook it cannot
execute (src/init.ts#applyInit).

Pinned by tests/init.test.ts ("writes exactly one hook, which runs the umbrella and not three gates") (one hook, running the umbrella and not
three gates), tests/init.test.ts ("writes a hook that runs the commit stage, not every stage") (`--stage commit` is in the hook text), tests/init.test.ts ("writes the tracked hook, and git runs it through husky dispatcher") and tests/init.test.ts ("installs a hook git actually runs, proven by a real commit")
(a real commit through husky 9's dispatcher and through husky 8, not a
fixture), tests/init.test.ts (describe block "the generated hook") (fail closed), tests/init.test.ts ("says why a commit was blocked even when run under sh -e, as husky runs it") (`sh -e`: the explanation
survives, which is the half `-e` destroys), tests/init.test.ts ("passes the umbrella exit code through unchanged") (the exit code passed
through: a stub conductor exits 2 and the hook exits 2), tests/init.test.ts ("lets a clean run through") (a clean
run commits), tests/init.test.ts (describe block "what the generated hook says about each exit code") (one message per code, each taken by running
the generated script against a stub rather than by reading the template)
and tests/init.test.ts ("advertises no bypass, in any branch of the hook it writes") (no bypass advertised in either the native or the husky hook).

## What init refuses to touch

Eight rules. Seven of them are refusals of the HOOK (foreign-hook, gate-hook,
generated-hook, managed-hooks, hooks-path-outside-repository, the five below
that mention a hook or `core.hooksPath`, and no-commit-stage-gate and
adopt-would-drop-gate, the two about the policy file), and so is the edited
managed hook (changed-since-init, under "Re-running init over a hook
conductor itself wrote"). They live inside the `--hook` branch of `planInit`
and cannot fire at all without `--hook`: a plain `conductor init` returns
through `finishPlanWithoutHook` (src/init.ts#finishPlanWithoutHook) first,
having looked at a hook on disk only to word its warnings
(src/init.ts#hooksOnDisk), and refuses none of them. Only the last, the
existing-policy-file rule below, is unconditional: `finishPlan`, which every
init reaches whether or not `--hook` was given, never rewrites that file.

NO HOOK THAT CHECKS NOTHING (no-commit-stage-gate). A hook beside a policy
under which a commit runs no gate lets every commit through and looks
installed, so `planInit` refuses it. The policy asked is the one this run
leaves on disk, the existing file or the text about to be written, parsed
(src/init-commit-check.ts#policyInEffect), and the question is the run's own:
`gatesAtStage` (src/policy.ts#gatesAtStage) is what `partitionGates`
(src/run.ts#partitionGates) starts gates from, so the two cannot disagree. It
is asked before any branch about the hook file, so a foreign hook in the way
is reported in the same run, and a re-run over conductor's own hook answers
for a policy changed since; that hook is never removed. A branch that plans a
hook write is caught by one check before `planInit` returns, which drops the
write. It keeps, or adds, the manifest record of an unedited conductor hook
the manifest had lost: without one `--revert`, the way out the refusal
leaves, would refuse too. A file that does not parse is refused under the same
reason with its own sentence (src/init-commit-check.ts#hookRefusalFor),
because a hook there blocks every commit, the opposite fault. Pinned by
tests/init-commit-check.test.ts (describe block "init --hook under a policy that runs no gate at commit"),
tests/init-commit-check.test.ts (describe block "init --hook over a policy file that does not parse")
and, with real commits, by tests/init.test.ts ("runs the pair the real CLI recorded, with the real node and dist/cli.js, from a shell with no node on PATH").

What it cannot see: the policy file of another linked work tree, which the
one hook also serves; a policy edited after init; a hook an earlier
conductor installed, until init is run again. For those `conductor run
--stage commit` prints one line on stderr that the commit was checked by no
gate (src/init-commit-check.ts#uncheckedCommitNotice), beside the inactive-hook
line and under the same rule: the report and the exit code do not change.
Pinned by tests/init-commit-check.test.ts (describe block "conductor run --stage commit with no gate at commit").

ADOPTING A HOOK KEEPS EVERY GATE IT NAMES ENABLED, ENFORCED AND AT COMMIT
(adopt-would-drop-gate). The hook `--adopt` replaces stops a commit today, so
it is replaced only when the policy has each gate the hook runs, and not its
owner alone, enabled, enforced and at stage commit
(src/init-commit-check.ts#adoptRefusalFor). The gates are found by the name
of their command on a line that is not a comment
(src/init-hook-detect.ts#gatesInHook). NOT guaranteed: that each gate is as
strict as it was. The policy's `options` and `command` replace the hook's
command line, and a laxer one is adopted; every adopt prints them in a
warning (src/init-commit-check.ts#adoptNotes) and claims nothing about which
is stricter. Nor is a gate seen that is started from a script the hook calls,
or under another name or path, and any
other command in the hook is replaced with it.
Pinned by tests/init-commit-check.test.ts (describe block "init --hook --adopt under a policy that would not keep the gate").

What init warns about and does not refuse is in
src/init-commit-check.ts#commitWarnings, pinned by
tests/init-commit-check.test.ts (describe block "warnings that do not change the exit code").
A plain `conductor init` exits as it did whatever it warns about, and reads
the hook on disk, for that wording, only when it is a regular file
(src/init.ts#hookText): opening a FIFO there would never return. Pinned by
tests/init-commit-check.test.ts (describe block "plain init over something at the hook path that is not a file").

A REFUSED HOOK REFUSES ONLY THE HOOK (issue 206). Each of those refusals
returns through `refuseHook` (src/init.ts#refuseHook), which plans the policy
file, the manifest and the `.gitignore` line exactly as a run without
`--hook` does, and returns the conflict with `ok: false` and
`hookRefused: true`. `applyInit` writes that plan (src/init.ts#applyInit),
and the hook file is in none of its writes: `refuseHook` is reached only
before a hook write is planned, or after the one planned was dropped
(no-commit-stage-gate, above). The result stays not ok, so the
CLI still exits 2 and prints to stderr: the hook the command was asked for
is not there. `renderInitHuman` (src/init.ts#renderInitHuman) says what was
written and then what was refused, and never "nothing was written", which is
kept for the refusals that write nothing: not-a-git-repository,
flag-requires-hook, and apply's own (a manifest or write path outside the
repository, a failed write), which also clear `hookRefused`. Before this, a
refused hook wrote nothing at all, so a machine with a global
`core.hooksPath` was two commands from done and the first of them printed
"nothing was written" about a policy file nothing was wrong with. Pinned by
tests/init.test.ts (describe block "a refused hook refuses only the hook (issue 206)")
and, for the exit code, by tests/cli.test.ts ("exits 2 and still writes the policy file when only the hook is refused (issue 206)").

There is one more refusal outside this list, and it is the one that fires
on exactly the runs that do NOT have `--hook`: `flag-requires-hook`.
`--adopt` or `--force` given WITHOUT `--hook` errors rather than being
silently ignored, since both flags are entirely about the hook and there is
no hook for either to act on without it (src/init.ts, checked in `planInit`
ahead of `repoRootOf`, so it fires even against a directory that is not a
git repository). Pinned by tests/init.test.ts's "init without --hook"
describe block (the two "errors clearly rather than silently doing nothing"
cases).

A foreign hook is never replaced (src/init.ts#planInit). That hook is
somebody's working setup and init has no standing to have an opinion about
it. A whitespace-only file is treated as absent rather than foreign
(src/init.ts#planInit), pinned by tests/init.test.ts ("treats a whitespace-only hook as absent, not as foreign"). The refusal itself
is pinned by tests/init.test.ts ("refuses to overwrite a foreign hook").

Another gate's own pre-commit hook is reported and left alone unless
`--adopt` is passed (src/init.ts#planInit). Adding the umbrella's hook
alongside it would run that gate twice and report its findings twice.
`--adopt` replaces it and stores the original in the manifest so revert can
put it back. Pinned by tests/init.test.ts ("stops on a %s hook rather than stacking a second invocation"), a parameterised case over
all three gates' own hooks, and by tests/init.test.ts ("replaces a gate own hook only when told to adopt it") and tests/init.test.ts ("puts an adopted hook back on revert, because that is undoing what init did") for the adopt-and-restore
pair. `--adopt` never touches a FOREIGN hook, pinned by
tests/init.test.ts ("does not overwrite a foreign hook even with --adopt").

A hook generated by lefthook or by the pre-commit framework is left alone
and the user is told the stanza to add to that manager's own config
(src/init.ts#planInit, guidance at src/init-hook-detect.ts#generatedHookGuidance). Those managers rewrite the
file on every install, so anything written there is lost without a word,
and the guidance says out loud that the manager owns the commit's exit
code so the umbrella's 1 and 2 do not survive it. Recognition is by
strings captured from real installs, kept as fixtures under
tests/fixtures/hooks, and the code comment records honestly that the
`lefthook_version:` alternative recognises nothing any live version writes
and is kept only because a spare alternative in an OR cannot cause a false
negative (src/init-hook-detect.ts#detectGeneratedHook).

The BEHAVIOURAL pin is tests/init.test.ts ("classifies the hook %s really wrote"), a parameterised case that
writes each captured file into a real repository, runs init, and asserts
the conflict, the manager it was classified as, and that nothing was
written. That is the test to keep. Two others beside it assert only what
is IN the captured text, that lefthook's real hooks carry `call_lefthook`
and never `lefthook_version:` (tests/init.test.ts ("recognises lefthook without the version stamp, which no live version writes")) and that the
pre-commit framework's marker line is character for character the string
init.ts looks for (tests/init.test.ts ("finds the pre-commit framework marker line exactly as init.ts spells it")). Those two are worth having,
because they are what would catch an upstream rewording, but neither one
runs init, so neither is evidence about what init does with the file.
The pair at tests/init.test.ts ("refuses to write over %s own generated hook") and tests/init.test.ts ("does not replace %s generated hook even with --adopt") exercise the same refusal
against HAND-WRITTEN approximations, which proves only that the code
agrees with whoever wrote the approximation.

A repository wired to simple-git-hooks or yorkie is refused too, with the
separate conflict `managed-hooks` (src/init.ts#planInit, recognition at
src/init-hook-detect.ts#detectManagedHook, guidance at src/init-hook-detect.ts#managedHooksGuidance). It is separate from `generated-hook`
because the remedy is: those two keep the hook TEXT in a declaration
rather than in a config file the generated hook points at, so there is no
file to name a stanza in, and the guidance names the entry to edit
instead.

THE DECLARATION IS A SIGNAL IN ITS OWN RIGHT, not corroboration of the
hook's contents (`declaredManagedHooks`, src/init-hook-detect.ts#declaredManagedHooks, the exact
config-file list at src/init-hook-detect.ts#SIMPLE_GIT_HOOKS_CONFIG_FILES). It is the
only signal that exists on a fresh clone, where the manager has never run
and `.git/hooks/pre-commit` does not exist yet, which is exactly the state
somebody adds the umbrella in. It is also the only signal at all for
simple-git-hooks 2.8.0, whose generated hook is the shebang and the user's
own command and contains no string belonging to simple-git-hooks; no
content rule can recognise that file at any price.

The declaration is the `simple-git-hooks` or `gitHooks` key in
package.json, and for simple-git-hooks also any of the standalone config
files its own README lists. That list is EXACT
rather than a prefix or extension test, so a `simple-git-hooks.yaml` is
somebody's notes and not a reason to refuse an install. The combination
needing all three signals is real rather than hypothetical: a standalone
config file plus a version old enough to write no marker is invisible to
both of the others.

Presence is the whole test and is deliberately not narrowed to a declared
`pre-commit` entry, because yorkie's installer writes every hook file
whatever the key contains and simple-git-hooks removes hooks it previously
managed. The cost of the wide rule is a refusal somebody has to read; the
cost of the narrow one is a hook silently deleted.

THE GUIDANCE NAMES THE FILE THE DECLARATION IS ACTUALLY IN, which is why
the detection carries WHERE it fired rather than just which manager
(`ManagedDetection`, src/init-hook-detect.ts#ManagedDetection). simple-git-hooks resolves
package.json LAST, so while a standalone config file exists an entry added
to package.json is exactly the one it ignores: guidance naming package.json
there would send somebody to edit a file that will not be read and leave
them with the umbrella uninstalled and no error to explain it. The config
files are checked before package.json for the same reason, in the same
order the tool resolves them. Pinned by tests/init.test.ts ("points a standalone-config repository at that file, not at package.json").

THE REFUSAL FIRES ONLY WHERE GIT ACTUALLY RUNS `.git/hooks`
(`hooks.isDefault`, src/init.ts#HooksDir and src/init.ts#effectiveHooksDir, used at src/init.ts#planInit). Both
managers write that directory and neither reads `core.hooksPath`, so under
husky or any other configured hooks directory the file they rewrite is not
the file git runs: the umbrella's hook is in no danger from them, and
refusing would name a file the manager never touches while blocking an
install that is safe. The test compares the RESOLVED directory against the
common git directory's `hooks/` through `realpath` (`samePath`,
src/init.ts#samePath) rather than asking whether `core.hooksPath` is set,
because a repository may set it to exactly where git already looks, and a
rule phrased as "nothing is configured" would answer differently for two
repositories git treats identically. The realpath matters on macOS, where
the temporary directory is a symlink and the two sides of that comparison
arrive by different routes.

INIT DOES NOT OFFER TO WRITE THE ENTRY, and `--force` does not override
the refusal, which puts it with `foreign-hook` and `gate-hook` rather than
with `changed-since-init`. Init writes a policy file and a manifest, and
with `--hook` a hook too, and the manifest is what makes `--revert` honest;
an edit merged into somebody's package.json has no revert story that is not
a guess about which of their later edits were theirs. The guidance says a
later release
may offer to, and says to keep what is in the entry and join the umbrella on
the end with `&&`, so that the commit stops when either fails.

NO ADVICE FOR A SH HOOK OR A ONE-LINE MANAGER ENTRY MAY WEAKEN THE HOOK IT IS
ADDED TO, OR PUT THE UMBRELLA WHERE IT MISSES WHAT THE HOOK STAGES. This
covers those two forms only, not the stanzas for lefthook and the pre-commit
framework. A hook's exit status is its last command's,
so an umbrella added after a semicolon or on a last line of its own makes a
failing check above it pass; the guidance once said that, and a commit with a
type error went through. An umbrella above the hook's first command judges
the index before a formatter or a code generator stages into it, so what that
step stages is committed unchecked; and above the line that sources
`husky.sh` it runs twice, first without the PATH husky's startup file sets.
So the umbrella is last in both forms:

- A one-line entry (src/init-hook-detect.ts#managedHooksGuidance) is joined
  with `&&`. When the project's own check fails first, the umbrella has not
  run. An entry that uses `exec` or `exit` never gets to it, and `&&` after a
  block switches off a `set -e` in the entry, so one with any of those goes
  in parentheses with `; [ $? -eq 0 ] &&` before the umbrella. One that ends
  in a comment never gets to it either, so the guidance says to take the
  comment out, and to look for a conductor line in a commit's output.
- A sh hook of somebody's own (src/init-hook-detect.ts#foreignGuidance) keeps
  its lines unchanged between a `(` and a `)`, and gets
  `[ $? -eq 0 ] && conductor run --staged --stage commit || exit $?` below
  them. The advice never says to edit those lines. It once said to put
  `|| exit $?` after each command and to take off a final `exec` or `exit`:
  after a `fi`, a `done` or a function call that switches `set -e` off
  inside, and a hook that ended in `exit $status` lost its check, so commits
  the hook had refused went through. `) || exit $?` has the first fault too.
  The `(` goes below the `#!` line: above it, git runs the hook with `sh`
  whatever that line names, and a bash check can stop checking.
  A `PATH` set between the parentheses does not reach the umbrella, so the
  guidance keeps such a line above them. Missed, the umbrella may not be
  found, which refuses the commit; where another install of it is on the
  outer `PATH`, that one runs. Pinned by tests/init.test.ts ("finds conductor through a PATH the hook sets, when that line is above the parentheses").

The sh form is applied to a plain hook, a list, a block, a loop, a function
call, a sourced file, a case, an EXIT trap, and hooks that end in `exec`,
`exit 0`, `exit $?` and `exit $status`, with and without `set -e`, and to
husky 8 and husky 9 hooks. Real commits are made under each hook before and
after, by tests/init.test.ts ("gives %s lines that stop the commit on either failure and see what the hook stages").
An early `exit 0` guard skips the hook's own lines and not the umbrella: tests/init.test.ts ("runs conductor when an early exit 0 in the hook skips the lines of its own").
That the guidance says to check that conductor ran is tests/init.test.ts ("tells the owner of a sh hook to leave its lines alone, and to check that conductor ran").
The entry form is run under sh by tests/init.test.ts ("joins the umbrella to an existing entry so that either failure stops the commit").

Pinned by tests/init.test.ts ("refuses on a bare clone that only DECLARES %s, with no hook file yet") (the bare clone: the key alone, with no
hook file, for both managers), tests/init.test.ts ("does not let --force override the %s refusal") (`--force` and `--adopt` together do
not override it), tests/init.test.ts ("reports the %s refusal under --dry-run too") (the same refusal under `--dry-run`, with no
hook action and nothing written), tests/init.test.ts ("refuses on the hook %s really wrote, with no package.json at all") (the file each tool really wrote, with no package.json at
all, over three captured fixtures), tests/init.test.ts ("says nothing about %s when core.hooksPath takes .git/hooks out of play") (a custom `core.hooksPath` takes
both managers out of play and init says nothing about them), tests/init.test.ts ("still refuses %s when core.hooksPath is set to the default .git/hooks") (setting
`core.hooksPath` to the default `.git/hooks` does NOT, which is what makes
the rule a path comparison rather than a "is it configured" test), tests/init.test.ts ("refuses on a standalone %s with no package.json key at all") (a
standalone config file alone, parameterised over all eight the README
lists), tests/init.test.ts ("is not fooled by a file that merely looks like one of those") (a `simple-git-hooks.yaml` is not one of them), tests/init.test.ts ("leaves an ordinary package.json alone and takes the native path") (a
package.json with neither key takes the native path and init writes
normally), tests/init.test.ts ("treats a package.json it cannot parse as no declaration at all") (a package.json that will not parse is no declaration
rather than a throw) and tests/init.test.ts ("says what to put in package.json, and that conductor will not put it there") (the guidance names the command, says
conductor does not edit package.json, and mentions `--force`). Four more
assert what is IN the captures rather than what init does with them: 2260,
2266 (2.8.0 carries no marker at all, which is the finding the declaration
rule rests on), 2276 and 2282 (the `exit 1` wrapper behind the claim the
guidance makes to a yorkie user about the umbrella's exit 2).

A `core.hooksPath` pointing outside the repository is refused
(src/init.ts#planInit). Writing there would install this repository's hook
on every repository on the machine. Pinned by tests/init.test.ts ("leaves an absolute hooksPath that points outside the repository alone").

An existing policy file is never rewritten (src/init.ts#finishPlan). It is
the one artifact a user edits by hand. Pinned by tests/init.test.ts ("leaves a policy file the user has edited completely alone").

THE HOOKS DIRECTORY IS ASKED OF GIT, never worked out from the value of
`core.hooksPath` (issue 237): `git rev-parse --git-path hooks/pre-commit`,
read by src/init.ts#effectiveHooksDir, the one place that answers it for
both `--hook` and `--revert`. The value was once read and resolved here, and
that differed from git for `~/dir` and `~user/dir` (git expands them), for
white space at either end (git keeps it, so src/init.ts#gitPath takes off
only the newline git adds), for an empty value (set, not unset: git then
looks for `/pre-commit` and runs nothing from `.git/hooks`) and for
`link/../dir` through a symbolic link (src/init.ts#directoryThroughLinks).
`--hook` then wrote where git does not look, and `--revert` guarded the
wrong directory, so an untracked forged manifest got a file in git's real
hooks directory removed by its digest. The pre-commit file is asked for,
not the directory, because `--git-path hooks` answers `./` for an empty
value. No answer from git is an error that writes and removes nothing.
`~user/dir` where git cannot find the user makes every git command fail, so
it is reported as `not-a-git-repository`. In a linked worktree with no
`core.hooksPath` the directory is the main checkout's; init refuses to
write there from the worktree, and revert there does not count that hook as
init's own; the main checkout's hook is matched by real path
(src/init.ts#realFileOrResolved). Revert refuses an entry that is not a
hook at any hook location, including the main checkout's hook, whatever the
matching. A hooks directory that holds the whole
repository (`/` for an empty value, `~` with HOME at or above the root) is
not guarded by revert, as the root itself is not for `.`: guarding it
refused every entry, the policy file included. Checked against git 2.39.3 by commits that show which file git
runs. NOT CLOSED: for `missing/../dir`, where `missing` does not exist, git
runs nothing, and init still writes to `dir`; since issue 203 it says that
git does not run the hook (below). Pinned by
tests/init.test.ts ("init --hook writes where git runs the hook, with core.hooksPath %s"),
tests/init.test.ts ("init --hook in a linked worktree writes where git runs the hook, with core.hooksPath %s"),
tests/init.test.ts ("init --hook with core.hooksPath ~/dir makes nothing named ~ in the repository, and --revert removes the hook it wrote"),
tests/init.test.ts ("refuses core.hooksPath ~/dir when the home directory is outside the repository, and writes no hook"),
tests/init.test.ts ("does not read an empty core.hooksPath as unset: git runs nothing from .git/hooks then"),
tests/init.test.ts ("resolves a relative core.hooksPath against the work tree when run from outside it through GIT_DIR and GIT_WORK_TREE"),
tests/init.test.ts ("keeps a trailing space in the name of the repository itself"),
tests/init.test.ts ("writes nothing when git does not say where its hooks directory is"),
tests/init.test.ts ("--revert refuses a forged manifest naming %s, and the file in git's real hooks directory survives")
tests/init.test.ts ("--revert from a linked worktree with no core.hooksPath never counts the main checkout's live hook as its own"),
tests/init.test.ts ("--revert from a linked worktree never counts the main checkout's live hook as its own when the manifest names %s")
tests/init.test.ts ("init then init --revert removes what init wrote, with core.hooksPath %s")
and tests/init.test.ts ("--revert from a linked worktree refuses a policy entry %s at the main checkout's hook").

One rule of git's to know when reading that code: a RELATIVE `core.hooksPath`
resolves against the WORKING-TREE ROOT, not against the `.git` directory. A sibling tool resolved it against the `.git`
directory and the test covering the case asserted the same wrong location,
so the two agreed with each other and neither was ever checked against
git. The test here drives a real commit instead
(tests/init.test.ts ("resolves a relative hooksPath against the worktree root, proven by a real commit")).

AN INSTALLED HOOK GIT DOES NOT RUN IS SAID, AND ONLY SAID (issue 203).
`core.hooksPath` set after init, often globally by another tool, leaves
init's hook on disk and unrun, and git says nothing.
`inactiveHookNotice` (src/init.ts#inactiveHookNotice) words it once:
`conductor run` prints it on stderr after the lines about the gates
(src/cli.ts#buildProgram), and init adds it to its notes
(src/init.ts#withInactiveHookNote). It is about the clone's setup and not
about a gate, so it is not a finding, a note code or a line of the report:
the exit code, the verdict token, stdout, the SARIF log and the text report
are what they were. It never edits git config and never moves a file.

It is said only when it is certain. A manifest must record the hook, and
the file must be there, named `pre-commit`, inside the repository and
carrying conductor's marker. The file git names
(`git rev-parse --git-path hooks/pre-commit`) must not be that hook, by real
path, and must not run conductor itself (the marker, or `conductor run` on a
line that is not a comment, which is what init's guidance tells people to
merge). Under husky 9 the file compared is the tracked hook its dispatcher
runs. A file that passes that and is not executable is no exception: git
skips it and the commit goes through, so it is reported in words of its own
(src/init.ts#gitCanExecute, the question git asks of the file it starts,
which under husky 9 is the dispatcher; on Windows, which has no execute bit,
the answer is always yes). Any error, and no answer from git, is silence. It is not asked at the
`ci` stage or with `--trust-base`. With no recorded hook git is not asked at
all, except in a linked worktree, where the hook every worktree runs is
recorded by the main checkout's manifest and that is read.

The fix it prints points git at the repository's own hooks directory, never
at a directory in the working tree, not even the one `nope/../tools`
resolves to: a commit can carry both a manifest and such a directory. For a
hook in the working tree it says to re-run `conductor init --hook`, after
moving `core.hooksPath` when the re-run alone would be refused or would write
where git does not look. A hook outside the git directory that is not
executable is to be read before it is made so, for the same reason.

A command is printed only where running it changes the value git uses
(src/init.ts#pointGitAt, from the scope and the file git reports). The plain
`git config` form is for a value from the system or a global config, or set
once in the repository's own config file; the `--worktree` form is for one
set once in the worktree's config file. For a value from a file either of
those includes, one set twice in a file, one from the environment, or one git
does not place, the line says where the value is set and prints no command
that sets it.

Every path in the line goes through `oneLine`, `escapeNonAscii` and
`breakHashMarker` (src/escape.ts#breakHashMarker, which puts a space inside
"##["), and is in single quotes unless it is plain
(src/init.ts#printedPath): a commit chooses the manifest and the names in it.
A path that had to be changed by any of these is never put in a command. Words made of plain characters only (`run-this/pre-commit`)
are printed as they are.

NOT COVERED, because whether the file git runs runs conductor is a match on
its text and nothing executes or parses it: the marker in a comment of a hook
that does something else; an `exit 0` ahead of `conductor run`, or a
`conductor run` that is never reached for any other reason; and under husky 9
a `.husky/_/pre-commit` that does not run the tracked hook, a plain `exit 0`
for example, since its place is what identifies a dispatcher and its text is
not read. Each of these is silence, never a false notice.

Checked against what real commits run, in tests/hook-inactive.test.ts ("conductor run says so when core.hooksPath is set in the repository after init, and a commit does not run the hook"),
tests/hook-inactive.test.ts ("conductor run says so when core.hooksPath is set globally after init, and the fix it prints works"),
tests/hook-inactive.test.ts ("conductor run says so when the core.hooksPath the hook was written under is %s, and re-running init fixes it"),
tests/hook-inactive.test.ts ("init and conductor run say so for a core.hooksPath git cannot follow, missing/../dir"),
tests/hook-inactive.test.ts ("conductor run in a linked worktree says so about the main checkout's hook, and only when it is inactive"),
tests/hook-inactive.test.ts ("never advises pointing git at a working-tree directory a commit brought, with core.hooksPath nope/../tools"),
tests/hook-inactive.test.ts ("does not offer a re-run of init alone when core.hooksPath %s, since that would not work"),
tests/hook-inactive.test.ts ("prints the --worktree form for a core.hooksPath set per worktree, and it works where the plain one does not"),
tests/hook-inactive.test.ts ("prints the --worktree form in a linked worktree with a core.hooksPath of its own"),
tests/hook-inactive.test.ts ("prints the plain form for a core.hooksPath from the %s file or a file it includes, and it works"),
tests/hook-inactive.test.ts ("names the file and prints no git config command when the repository config includes the value from another file"),
tests/hook-inactive.test.ts (describe block "the hook is where git looks and git skips it, because it is not executable (issue 203)")
and tests/hook-inactive.test.ts ("but a husky whose generated directory is gone is not working, and the fix is its install").
Husky's install is the fix only for a husky that runs `.husky/pre-commit`,
which is 5 or later, so the range in package.json words it
(src/init-hook-detect.ts#inactiveHuskyFix):
tests/hook-inactive.test.ts ("but a husky declared as %s that has set nothing up is not working, and the fix is true of that version").
The refusal of a foreign `.husky/pre-commit` follows the same rule
(src/init-hook-detect.ts#foreignHuskyNote):
tests/init-phase3.test.ts ("does not tell the owner of a foreign .husky/pre-commit that the install runs it when husky is older than 5").
Also pinned by
tests/hook-inactive.test.ts ("names the file and prints no git config command when the repository config sets the value twice, which git config refuses to change"),
tests/hook-inactive.test.ts ("says the value comes from the environment and prints no git config command, with %s"),
tests/hook-inactive.test.ts ("prints no git config command when git does not say where the value is set"),
tests/hook-inactive.test.ts ("in a linked worktree, for a core.hooksPath git cannot follow, says to unset it and names no directory"),
tests/hook-inactive.test.ts ("escapes and quotes a path a commit chose, so its name cannot reorder the line or read as part of it"),
tests/hook-inactive.test.ts ("prints no command holding a path it had to escape, since that command would name another directory"),
tests/hook-inactive.test.ts ("breaks the workflow marker form in a path a commit chose, so a job log reads it as text"),
tests/hook-inactive.test.ts ("prints no command holding a path with the workflow marker form in it"),
tests/hook-inactive.test.ts ("conductor init says so on a re-run, with and without --hook, on a dry run and in the JSON notes"),
tests/hook-inactive.test.ts ("changes no git config and moves no file"),
tests/hook-inactive.test.ts (describe block "when nothing is said about an inactive hook (issue 203)")
and tests/hook-inactive.test.ts ("%s: exit code, stdout, files and every other stderr line are byte for byte the same").

## The husky rule is structural, and content is never a signal

Where git looks and where the hook a human maintains lives are not always
the same file. husky 9 sets `core.hooksPath` to `.husky/_`, a generated
and gitignored directory it rewrites on every install, and the file git
executes there is a dispatcher that execs the TRACKED hook one directory
up.

The recognition rule is the SHAPE of the path and nothing else: the hooks
directory is named `_` and its parent is named `.husky`, both halves
required (`huskyDirectoryFor`, src/init-hook-detect.ts#huskyDirectoryFor). Only husky creates
that path. The tracked target is that `.husky` directory's own
`pre-commit`, never a computed parent of whatever directory git happens to
point at (src/init.ts#planInit).

Two things are deliberately excluded from the rule, and each cost a bug.

THE CONTENT of the executed file is not a signal. The line that sources
husky's shim appears in two completely different places: under husky 9 the
file at `.husky/_/pre-commit` is a dispatcher, and under husky 8
`core.hooksPath` is `.husky` and the file there IS the tracked hook with
the shim as a preamble. Reading content therefore fired against husky 8's
tracked hook, and "one directory up" then pointed at the parent of
`.husky`, which is the repository root. Init wrote a hook there, never
read the real one so never saw the gate hook in it, reported success, and
left every commit ungated. The structural rule excludes husky 8 on its
own, because there the hooks directory is `.husky` and not `_`.

THE PRESENCE OF THE SHIM is not a signal either. Requiring it looks like
useful confirmation and quietly reintroduces the original trap: husky
gitignores `.husky/_`, so `git clean -xdf` deletes the whole directory
while `core.hooksPath=.husky/_` survives in `.git/config`. In that state
there is no shim and nothing to confirm, so a shim requirement sends init
down the ordinary path to write the very file husky's next prepare step
wipes. The shim is evidence that husky ran recently, not evidence about
whose directory this is, so it is REPORTED in the dry-run detail line and
never TESTED against (src/init-hook-detect.ts#huskyShimPresent and src/init.ts#planInit).

The husky redirect is decided before the generated-hook detection runs
(src/init.ts#planInit, ahead of `detectManagedHook` at src/init.ts#planInit), so a husky dispatcher is never misread as
lefthook's or the pre-commit framework's.

Pinned by tests/init.test.ts ("detects the tracked hook, not the generated dispatcher, when deciding what is there") (the tracked hook, not the dispatcher,
decides what is there), tests/init.test.ts ("adopts the tracked hook and leaves the generated dispatcher untouched") and tests/init.test.ts ("restores the adopted tracked hook byte for byte on revert") (adopts the tracked hook, leaves
the dispatcher alone, restores byte for byte), tests/init.test.ts ("writes the tracked hook, and git runs it through husky dispatcher") (a real commit
through the dispatcher), tests/init.test.ts ("survives the reinstall that rewrites husky generated directory") (survives the reinstall that rewrites the
generated directory), tests/init.test.ts ("redirects on the path alone, with no shim in the generated directory") (redirects on the path alone with no shim),
tests/init.test.ts ("redirects when the generated directory has been wiped by a clean") (redirects after a clean), tests/init.test.ts ("survives the install that repopulates a wiped generated directory") (survives the install that
repopulates a wiped generated directory), tests/init.test.ts ("does not redirect out of a generated directory that is not husky own") (does not redirect out of
a generated directory that is not husky's), tests/init.test.ts ("takes the native path, so the tracked hook is where init looks"), tests/init.test.ts ("adopts the tracked hook and restores it on revert") and tests/init.test.ts ("installs a hook git actually runs, proven by a real commit") (husky 8
takes the native path, and a real commit proves it), and tests/init.test.ts ("is a foreign hook, not a reason to write somewhere else") (a
dispatcher-shaped hook sitting in the ORDINARY hooks directory is foreign
rather than a reason to write somewhere else).

## The digest ladder: the marker says whose, the digest says which version

A hook carrying the umbrella's marker used to end the matter, and that was
a bug with a long fuse: a hook an OLDER conductor wrote carries the same
marker, so it was skipped for ever. It kept running that version's command
line after the hook text changed, and it never entered the new manifest,
so a later `--revert` walked past it and left it behind.

So the marker settles WHOSE hook this is, and the digest decides the rest
(src/init.ts#planInit), in four rungs:

- The installed bytes equal this version's hook. Nothing is written. If
  the manifest does not record that digest, the hook is RECORDED anyway,
  because a file init put there but cannot prove it put there is one
  revert walks past. A `git clean`, a deleted `.guardrails` directory and
  an install from before manifests existed all land in that state.
- The installed bytes equal what the manifest says a previous init wrote.
  Nobody has touched it, so it is the umbrella's to replace, and it is
  rewritten as an upgrade.
- `--force` was passed. It is replaced whatever it says.
- Anything else, which includes having no manifest to check against. The
  marker says it started as the umbrella's; the digest says it is not any
  more, and an edited hook is somebody's working setup whatever comment
  sits at the top of it. Conflict, nothing written.

Pinned by tests/init.test.ts ("replaces it, because the manifest says it is ours and nobody edited it"), tests/init.test.ts ("records the new digest, so a later revert actually removes the hook"), tests/init.test.ts ("reports the update under --dry-run and writes nothing"), tests/init.test.ts ("records the hook it found, rather than writing a manifest without it"), tests/init.test.ts ("leaves the hook byte for byte alone while doing it"), tests/init.test.ts ("makes a later revert actually remove the hook"), tests/init.test.ts ("writes nothing under --dry-run"), tests/init.test.ts ("still does nothing at all when the manifest already records the hook"), tests/init.test.ts ("refuses rather than silently discarding the edit"),
tests/init.test.ts ("treats a marked hook with no manifest at all the same way") (no manifest at all treated the same way) and tests/init.test.ts (describe block "re-init over the hook body v0.2 actually shipped"), which
drive the upgrade using the captured previous hook body in
tests/fixtures/hooks, with tests/init.test.ts ("is the previous body, not the current one") guarding the fixture
against drifting into being what init writes today, which would make
every assertion in that block pass for the wrong reason.

## The manifest is what makes revert honest

Without a record, "undo the init" means guessing which files were the
tool's, and a tool that guesses about deletion in somebody's repository
has to be wrong only once.

The manifest records each file's path, its sha256 and its KIND
(src/init-manifest.ts#ManifestFile). The kind is recorded rather than inferred from the
path, because revert's whole decision turns on whether the HOOK survived
and sniffing that from a filename is a guess.

A rewrite carries forward everything a previous manifest held that this
run did not rewrite (src/init.ts#applyInit). An upgrade rewrites the hook
and nothing else, so a manifest built purely from this run's writes would
forget the policy file it wrote last time. It also carries forward the
adopted hook, and that one matters more: the manifest is the ONLY copy of
the gate hook `--adopt` replaced, so forgetting it makes that hook
unrestorable (src/init.ts#applyInit).

Pinned by the tests that actually OPEN the manifest and read the fields
this section is about: tests/init.test.ts ("records the new digest, so a later revert actually removes the hook") (the hook entry's kind and
sha256 are the new hook's, and not the old digest still sitting there),
tests/init.test.ts ("records the hook it found, rather than writing a manifest without it") (a lost manifest is rebuilt with a hook entry carrying the digest of
the file on disk), tests/init.test.ts ("keeps the policy file in the manifest rather than dropping it on the upgrade") (the policy entry survives an upgrade that
rewrote only the hook) and tests/init.test.ts ("keeps an adopted gate hook recoverable across the upgrade") (the adopted hook survives one). The
restore side is pinned by tests/init.test.ts ("keeps the adopted content in the manifest when the hook was edited"), which reads
`adopted.content` back out after a partial revert.

Not by tests/init.test.ts ("removes exactly what init wrote"), which this file used to cite first. That
test inits and then reverts and asserts the hook file is gone; it never
opens the manifest, so it is evidence that the round trip works and no
evidence at all about what the manifest records. It is the clearest
example in this file of a citation that reads right from the test title
and proves something adjacent to the claim beside it.

## What revert guarantees

Revert removes exactly what init wrote and nothing else. Four rules, and
all four were bugs here first.

IF THE HOOK SURVIVES, NOTHING IS REMOVED. Files are classified first and
acted on second (src/init.ts#revertInit), and a hook that has changed
since init wrote it returns before the removal loop is ever entered
(src/init.ts#revertInit), because deciding as it went is what let the old
version remove the policy file before discovering it could not remove the
hook. Removing the policy file while leaving an edited hook in place
leaves that hook running the umbrella with nothing to read, so every
commit afterwards is refused with exit 2, while revert reported success.

Pinned in BOTH directions now. tests/init.test.ts ("leaves the policy file in place too, so no hook is left running without one") asserts the policy
file and the hook are both still there, which is the specific pair that
caused the incident. tests/init.test.ts ("removes nothing at all while the hook survives") asserts the guarantee itself
rather than a list of paths: no action on the result is a `remove` and
every one is a `skip`, so a file added to what init writes is covered
without anybody remembering to come back to this test.

A CHANGED FILE IS LEFT ALONE AND REPORTED (src/init.ts#revertInit). That
file is now the user's whatever it started as, and a revert that deletes
edited work is a revert nobody runs twice. Pinned by
tests/init.test.ts ("leaves a policy file the user changed after init, rather than deleting their work") (an edited policy file survives and the run is not
a success) and tests/init.test.ts ("says what was left and why") (the conflict says `changed-since-init` and names
`--force`).

THE MANIFEST OUTLIVES A PARTIAL REVERT (src/init.ts#revertInit). It is
deleted only once it holds nothing, because it is the only record of what
is left and, after an `--adopt`, the only copy of the replaced hook. The
`.guardrails` directory goes with it only when it is empty, using
`rmdirSync` rather than `rmSync`, and when it is not empty that is
REPORTED rather than passed over (src/init.ts#revertInit). Pinned by
tests/init.test.ts ("keeps the manifest, so a second revert still knows what it is looking at") (the manifest survives and still holds entries),
tests/init.test.ts ("takes the .guardrails directory with the last file it held") (the directory goes with the last file), tests/init.test.ts ("leaves the .guardrails directory when something else is in it") (it stays, and is
reported as skipped, when somebody else's file is in it) and tests/init.test.ts ("reports the directory as removed when it went with the manifest") (it is
reported as removed when it went).

A PARTIAL REVERT IS NOT A SUCCESS. It returns `ok: false`, so the exit
code is non-zero and a script does not read "some of it" as "all of it"
(src/cli.ts#buildProgram), and the human rendering goes to stderr rather than
stdout so a pipe cannot carry it past the reader who needed it
(src/cli.ts#buildProgram).

AN ADOPTED HOOK IS NOT WRITTEN BACK WHILE THE UMBRELLA HOOK SURVIVES, or
the user ends up with two hooks at one path and the edit they asked to
keep is gone. Pinned by tests/init.test.ts ("does not put the adopted hook back while the umbrella hook is still there"), which edits the umbrella
hook after an `--adopt`, reverts, and asserts the file on disk is still
the edit and that no action on the result is a `restore`. That test
exercises the changed-hook early return below, not the `umbrellaHookGone`
condition itself: an edited umbrella hook is a `changed` hook, so revert
refuses before the condition is ever read. The positive
half, that the gate's own hook does come back once the umbrella hook is
gone, is pinned at tests/init.test.ts ("restores the gate own hook byte for byte under --force") (under `--force`), tests/init.test.ts ("restores it when the umbrella hook was deleted by hand, even on a partial revert") (the
hook deleted by hand, on a revert too partial to finish) and tests/init.test.ts ("restores it without --force when the umbrella hook was left untouched") (without
`--force`, when the umbrella hook was never touched).

THE FLAG THIS FILE USED TO POINT AT HAS BEEN REMOVED. The restore used to
be guarded by a `hookRemoved` boolean raised while removing files, and
that guard was dead defence: a manifest that records an adoption also
records the hook init wrote in the same run, and every path that reached
the restore with a hook entry in the manifest had already set the flag.
The hook was either gone, removed, or removed under `--force`; the one
remaining case, a hook that changed with no `--force`, returned at the
changed-hook check long before. So the changed-hook early return was what
actually held the guarantee, and a refactor that kept the flag while
flattening that return would have satisfied the flag and broken the rule.

The condition is now read off the world rather than off the flag: the
manifest records at least one hook, and no path it records is on disk any
more (src/init.ts#revertInit). That is a statement about what is there,
which is what the rule is about, so a future refactor of the early return
cannot restore a hook next to a surviving one. The flag is gone rather
than kept as a second line, because two conditions that must agree are a
place for them to disagree.

One test now reaches `umbrellaHookGone` rather than short-circuiting
before it: the dry-run adopt revert (tests/init.test.ts ("restores nothing on disk when it would put an adopted hook back")) reaches it in
the matched state, where there is no changed hook to refuse at the early
return. Every OTHER state a test constructs still short-circuits at the
changed-hook early return (src/init.ts#revertInit) first: a changed hook refuses
there directly, and a hook that is gone, matched, or force-replaced reaches
the condition only after the early return has already let it through, so in
real mode the condition and the flag it replaced agree either way, which is
why the real-mode `existsSync` derivation is defence in depth rather than a
thing a test pins on its own. The dry-run branch is NOT defence in depth: a
dry run leaves the hook on disk, so it must predict removal from the plan
instead of reading `existsSync`, and tests/init.test.ts ("restores nothing on disk when it would put an adopted hook back") goes red if
that branch reads the world. The init suite is 155 tests.

No manifest shape with an adoption and no hook entry is reachable from
init's own writes, which is what makes the removal safe. Init sets
`adopted` in exactly two ways (src/init.ts#applyInit): the run that adopts,
which pushes the hook it writes into the same manifest, and the carry
across a re-init, which keeps a previous manifest's entries that this run
did not rewrite. Revert's own rewrite (src/init.ts#revertInit) can only drop
the hook entry on a pass that also nulls `adopted`. A hand-edited
manifest could hold that shape, and there the code does what the old flag
did: nothing is restored.

No manifest at all means nothing is removed and the command fails
(src/init.ts#revertInit). Pinned by tests/init.test.ts ("refuses when there is no manifest, rather than guessing what to delete").

A manifest that will not parse is a SECOND conflict rather than the same
one (src/init.ts#revertInit). Revert deliberately does not go through
`readManifest`, which answers null for both: missing means there is no
record to act on, unreadable means there is a record and it cannot be
trusted, and the two send a reader to different fixes. Nothing is removed
and nothing is guessed either way. Pinned by tests/init.test.ts ("refuses when the manifest will not parse, and says so as a conflict"),
which corrupts the manifest of a real install and asserts the reason is
`manifest-unreadable`, that the guidance says nothing was removed and
sends the user to the file by hand, and that the hook, the policy file and
the manifest itself are all still exactly as they were.

End to end by tests/dogfood.e2e.test.ts ("reverts the hook but leaves the hand-edited policy file, and says so") and tests/dogfood.e2e.test.ts ("finishes the job under --force"), which revert a real
repository with a hand-edited policy file and then finish the job under
`--force`. The ordinary case, that revert removes what init wrote and
leaves an unrelated file alone, is tests/init.test.ts ("removes exactly what init wrote"), and the second
`--force` revert that cleans up after a refused one is
tests/init.test.ts ("cleans up on a second revert with --force").

## The manifest is untrusted input: every path it names is contained to the repository

`.guardrails/manifest.json` can be committed to the repository, so a person
who can land a commit can put any path in it. It is untrusted input, and
both revert and apply treat it that way: every `files[].path` and the
`adopted.path` is contained to the repository before anything is written
or deleted. A path is refused if it resolves outside the repository, AND
refused if any component of it is a symlink. Without this, a crafted
manifest made revert delete a file anywhere on disk through a `files[]`
entry, or write an executable one anywhere through `adopted.path` on the
umbrella-hook-gone restore, and exit 0. Every case was reproduced against
the built CLI, and the symlink case end to end through a real `git clone`.

Containment (`manifestPathInsideRepo`, src/init-manifest.ts#manifestPathInsideRepo) has two
conditions, because a path escapes two ways. Its string form, resolved
against the repository root, must be inside it: this refuses an absolute
path and one that climbs out with `../`, the same reasoning as
`resolvesInsideRoot` (src/intent-spec.ts#resolvesInsideRoot). And no component of the
tail below the deepest existing ancestor may be a SYMLINK. The paths here
need not exist yet, because an adopted hook is restored to a path revert
has just removed and a recorded file may be legitimately gone, so the scan
resolves the deepest EXISTING ancestor with `existsSync` (which follows
links) and then `lstatSync`s only the tail below that ancestor. That
ancestor is then `realpath`'d, so its own components are already real. A
committed DANGLING symlink in the tail is caught: `existsSync` follows it
to a missing target and reports it absent, and `lstatSync` on the tail
sees the link. The scan stops at the first component that does not exist,
because nothing below a missing component exists, which keeps a
legitimately gone in-repo path revertible. A symlink above the deepest
existing ancestor is not walked with `lstatSync`; it is followed by
`existsSync` and then judged by where `realpath` lands.

Revert checks every recorded path up front and refuses the whole
operation, rather than skipping one path at a time, with a new conflict
`manifest-path-outside-repository` whose guidance names the offending path
(src/init.ts#revertInit). Apply contains every path it writes the same way,
including the `adopted` record carried forward from the committed manifest
(src/init.ts#applyInit). The conflict reason is at src/init.ts#ConflictReason.

Pinned by tests/init.test.ts ("refuses to delete a file an absolute path in files[] points outside the repo") (an absolute `files[]` path outside the
repository is refused and the file it aimed at is untouched), tests/init.test.ts ("refuses a files[] entry that climbs out with ../ segments, and removes nothing") (a
`../` path that climbs out is refused and nothing is removed), tests/init.test.ts ("refuses to write an adopted hook an escaping adopted.path points outside the repo") (an
escaping `adopted.path` is refused and no file is written where it
pointed), and tests/init.test.ts ("refuses an applyInit whose write path escapes the repository, and writes nothing") (apply refuses a write path outside the repository and
writes nothing). The symlink class is pinned by tests/init.test.ts ("refuses an adopted.path that is a committed dangling relative symlink") (a
committed dangling relative symlink as `adopted.path`), tests/init.test.ts ("refuses an adopted.path whose symlink points at an absolute outside target") (its symlink
pointing at an absolute outside target), tests/init.test.ts ("refuses an adopted.path with a dangling symlink somewhere in the middle") (a dangling symlink component
mid-path), and tests/init.test.ts ("refuses a files[] path that is a committed dangling symlink, on the delete side") (a `files[]` path that is a dangling symlink, on the
delete side); each asserts nothing is created outside. The regression that
an ordinary in-repo manifest still reverts is tests/init.test.ts ("still reverts an ordinary in-repo manifest") and,
with no symlink anywhere, tests/init.test.ts ("still reverts an ordinary in-repo manifest with no symlink anywhere"). Removing the string check turns the
non-symlink escape tests red, and reverting the component scan to the
`existsSync` ancestor walk turns the symlink tests red.

CONTAINMENT TO THE ROOT IS NOT ENOUGH, because the git directory is inside
the root. A manifest naming `.git/HEAD` with its known digest made revert
delete it without `--force`, and one with a hook entry that does not exist
and `adopted.path` at a `.git/hooks` name made revert write that content as
an executable hook, which git then ran on the next commit. So revert
(src/init.ts#revertInit) checks more before acting on anything, and refuses
the whole operation on any of these:

- The manifest it reads must resolve, through `realpathSync.native`, to
  exactly `.guardrails/manifest.json` under the real root
  (`manifest-not-at-its-path`). On a case-insensitive file system a
  committed `.Guardrails/manifest.json` is otherwise read through the
  lower-case path, and a `.guardrails` link to a tracked directory likewise.
- A manifest git tracks, in the index or in HEAD under a case-insensitive
  pathspec, is refused as `manifest-tracked` (src/init.ts#manifestTracked):
  init ignores `.guardrails/`, so a tracked one came from a commit. A git
  that cannot answer counts as tracked; the one HEAD with nothing in it is
  an unborn branch, recognised explicitly.
- A `kind: hook` entry, and `adopted.path`, must resolve to one of the two
  paths init computes for its own hook (src/init.ts#hookLocationFor, the
  function that decides where `--hook` writes, honouring `core.hooksPath`
  and husky): the hook path `--hook` writes now, or `pre-commit` in the
  hooks directory git runs, which is where `--hook` wrote before husky was
  declared (`manifest-hook-path-not-hook`, `manifest-adopted-path-not-hook`).
  A hook entry is judged by both spellings: it must resolve to an own hook
  AND sit where that own hook sits, its parent resolved. Judged by the
  target alone, another link in the hooks directory pointing at the hook
  passed, and revert removed that link and left the hook installed. Pinned
  by tests/init.test.ts ("refuses a hook entry that is another link in the hooks directory to the own hook, and removes nothing")
  and, for a hooks-directory pre-commit that is itself a link init wrote
  through, tests/init.test.ts ("still reverts an adopted hook whose hooks-directory pre-commit is a link init wrote through").
  The refusal's guidance offers deleting the recorded file by hand only
  when it could be a hook init wrote under a hooks path changed since: a
  regular, untracked file named `pre-commit`, not a link and not inside
  another repository or git directory. Otherwise it says the entry does
  not name such a hook, to leave the file alone, and to repair or delete
  the manifest. Pinned by tests/init.test.ts ("refuses a hook entry that is another link in the hooks directory to the own hook, and removes nothing"),
  tests/init.test.ts ("refuses a hook entry naming a tracked githooks/pre-commit that carries the marker, even with --force")
  and tests/init.test.ts ("refuses a hook entry naming a nested repository's .git/hooks/pre-commit that carries the marker, even with --force"),
  which assert the guidance never tells the user to delete the named file
  and prints no command. Where the entry could be init's, its directory is
  a working-tree directory outside every git directory, and no hook was
  adopted, the guidance prints, labelled POSIX sh and git 2.31 or later, a
  command that runs the revert once with `core.hooksPath` set to that
  directory through the environment (`GIT_CONFIG_COUNT=1
  GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0='<dir>' conductor init
  --revert`), and never one that writes git config; the directory is
  printed only when it is letters, digits, `_`, `.`, `/` and `-`, not
  starting with `-`, and is otherwise described in prose
  (src/init.ts#hookEntryWaysOut). No command, and no route through
  `core.hooksPath` in prose either, is given for git's default hooks
  directory, which every checkout without a `core.hooksPath` of its own
  runs, nor for any directory while this is a linked worktree,
  `extensions.worktreeConfig` is set, or `core.hooksPath` comes from
  anywhere but the repository config or a global config file itself: the
  printed command, run from a checkout with a per-worktree
  `core.hooksPath`, deleted a linked worktree's live hook. The guidance
  then says why, and to check which checkouts run that directory's hooks
  (`git worktree list`, then `git config --show-scope --show-origin
  --get-all core.hooksPath` in each) before deleting by hand. Pinned by
  tests/init.test.ts ("prints no command, only why and what to inspect, from a checkout with a per-worktree core.hooksPath, where the command deleted a linked worktree's live hook"),
  tests/init.test.ts ("prints no command for the default hooks directory when a global config includes core.hooksPath for this checkout alone")
  and tests/init.test.ts ("prints no command for a former working-tree hooks directory while core.hooksPath comes from an included file") Pinned by tests/init.test.ts ("refuses a hook entry at the former core.hooksPath even with --force, and the guidance names core.hooksPath (issue 236)"),
  which asserts the exact command, and tests/init.test.ts (describe block "revert after core.hooksPath changed since init (issue 236)"),
  which runs the printed command through `sh` and finds the hook, the
  policy file and the manifest gone and `.git/config` byte for byte as it
  was. With an adopted hook recorded, both refusals print no command: they
  lead with reading `adopted.content` first, since the revert writes it
  into the hooks directory, then the one-run route, and say to copy the
  hook out of `adopted.content` before any mention of deleting the
  manifest, pinned by tests/init.test.ts ("leads both adopted-hook refusals with reading adopted.content, then the one-run hooks path, and never says delete the manifest before adopted.content").
- A third own-hook path, FOR DELETION ONLY (issue 236): `pre-commit` in
  git's default hooks directory, the common git directory's `hooks`, where
  init wrote before `core.hooksPath` was set (husky 9 setting `.husky/_` is
  the common case). A hook entry there is accepted only when all of these
  hold: `core.hooksPath` is set now and is not that directory; `adopted` is
  null, so adopted content is never restored there; this is not a linked
  worktree and `extensions.worktreeConfig` is not set; the value git uses
  comes from the repository's own config file or a global config file
  itself, not from an include, a worktree file, the system file, the
  command line or the environment (`git config --show-scope
  --show-origin`); and the entry sits and resolves there, is a regular file
  or nothing, and what it resolves to is untracked or, outside the working
  tree, inside the common git directory; a directory there is refused,
  pinned by tests/init.test.ts ("refuses, and leaves alone, a directory where the hook was in .git/hooks").
  Otherwise it is refused as before.
  With per-worktree or conditional config the default hooks directory can
  be another checkout's live hook, which is why those cases refuse. The
  marker and digest rules below still decide removal. Every git call revert
  makes ignores `GIT_DIR`, `GIT_WORK_TREE` and `GIT_COMMON_DIR`, as
  src/init.ts#workTreeAt does, so the repository is the one revert runs in,
  and `GIT_INDEX_FILE`, so whether a path is tracked is read from that
  repository's own index (src/init.ts#revertGitEnv), pinned by
  tests/init.test.ts ("does not read GIT_INDEX_FILE: an empty index does not make a tracked hook behind .git/hooks look untracked");
  `GIT_CONFIG_COUNT` and its keys still apply.
  A manifest whose `adopted` is missing or neither null nor an object, or
  whose `files` is not a list, is refused as `manifest-unreadable`
  (src/init.ts#manifestShapeProblem); a missing `adopted` used to crash
  revert. Pinned by tests/init.test.ts (describe block "revert after core.hooksPath changed since init (issue 236)"),
  which refuses from a linked worktree, with `extensions.worktreeConfig`,
  with the value from an include and from the environment, with `.git/hooks`
  linked to a tracked directory, with an adopted hook, with `GIT_DIR` set to
  a nested repository's git directory, and with a malformed `adopted`.
- An entry that is not a `kind: hook` entry and resolves to one of those
  two own-hook paths is refused as `manifest-entry-at-hook-path`: only a
  hook entry, under the marker rule below, may remove a hook. This matters
  where the hooks directory is not guarded, as with husky 9's
  `.husky/pre-commit` or a `core.hooksPath` of `.`.
- Any other entry that sits or resolves inside the git directory, the
  common git directory, the hooks directory (unless that is the root
  itself, from a `core.hooksPath` of `.`) or a root `.git` file is refused
  as `manifest-path-in-git-directory`. Both spellings are judged: the
  resolved target, and the entry's own location with only its parent
  resolved. Judging the target alone let a link in `.git/hooks` that points
  at a working-tree script pass as a working-tree file, and revert then
  removed the link. Non-hook entries are tested against the own-hook paths
  the same two ways. Reported paths name an entry by where it sits, with its parent directory
  resolved.

Then two rules while acting. A recorded hook is removed only when it
carries the marker init writes into every hook. One without it is a hook
another tool wrote there since (lefthook, the pre-commit framework): it is
left alone and reported as a skip, with or without `--force`, nothing is
restored over it, and the rest of the revert goes on, so knowing the digest
of somebody's own hook is not enough to delete it and a user whose hook was
replaced is not stranded. And adopted content is written only to the
computed hook path, never to the path the manifest spells, and only when
nothing is at that path at that moment; otherwise revert reports
`adopted-restore-blocked` and keeps the manifest with the adopted content
AND every recorded `kind: hook` entry, which is what lets a re-run, once the
blocking file or directory is moved aside, find the hook gone and restore.
The directory case is pinned by tests/init.test.ts ("reports a directory blocking adopted hook restoration in dry-run and real revert, then restores on retry").
The restored hook gets the permission bits init recorded in `adopted.mode`,
made executable and never world-writable, so a 0775 hook made under umask
0002 keeps group write; a manifest with no `adopted.mode`, written before
init recorded it, restores 0755 as before. Pinned by tests/init.test.ts ("restores an adopted hook with the mode it had, group write included")
and tests/init.test.ts ("restores an adopted hook as 0755 from a manifest that records no mode").
Without the entries the kept manifest had no hook to find gone, and the re-run restored
nothing and said nothing. Pinned by
tests/init.test.ts ("keeps the hook entry, and restores the adopted hook once the blocking file is moved aside")
and tests/init.test.ts ("reports blocked again and changes nothing on a re-run before the file is moved"). Recorded paths are resolved against the
repository root, not the directory revert was run from.

NOT CLOSED: an UNTRACKED forged manifest, one placed in `.guardrails/` by
something other than a commit, can still have its adopted content written
as the executable hook when the own-hook path is empty, as it is in a fresh
`.git/hooks` or in `.husky/_` after a clean. Its hook entry names the own
hook path, which reads as gone, and its `adopted.path` names the same path.
Every check above passes, because such a manifest is indistinguishable from
the one a real `init --hook --adopt` leaves after the hook was deleted by
hand. The fix for issue 236 does not close this, and adds two residuals of
the same kind: an untracked forged manifest can get conductor's own,
inactive hook in git's default hooks directory deleted (with its digest,
or with `--force`), and the command a refusal prints, if the operator runs
it, deletes an untracked marked `pre-commit` the forged manifest names in a
working-tree directory. No command is printed for the default hooks
directory, or while the hooks directory can differ between checkouts or
runs, so that route no longer reaches another checkout's live hook. The same holds when the installed conductor hook is there: an
untracked forged manifest that records it with its matching digest has it
removed and the adopted content restored in its place, which is exactly
what a legitimate `--adopt` revert does. Whoever can write the untracked
manifest can already write the hook itself. Closing it would need an
authenticated manifest, one revert can tell init wrote; nothing here does
that. The commit route, the one a clone
delivers, is closed by the tracked and exact-path checks.

Pinned by
tests/init.test.ts ("refuses a committed manifest outright, and writes no hook"),
tests/init.test.ts ("refuses a manifest that is only in HEAD, untracked in the index"),
tests/init.test.ts ("refuses an untracked manifest whose adopted.path is another hook in .git/hooks"),
tests/init.test.ts ("refuses a files entry at .git/HEAD whose digest matches, and HEAD survives"),
tests/init.test.ts ("refuses a hook entry at a missing path outside the git directory, and writes nothing"),
tests/init.test.ts ("never deletes or overwrites a hook without the managed marker, even when its digest is recorded"),
tests/init.test.ts ("refuses a files entry at the .git file of a linked worktree, and the file survives"),
tests/init.test.ts ("refuses a policy entry at the hook path when core.hooksPath is the root, and removes nothing"),
tests/init.test.ts ("refuses a policy entry at the husky tracked hook, and removes nothing"),
tests/init.test.ts ("leaves a hook another tool wrote over the one init wrote, and reverts the rest"),
and, for legitimate reverts that must keep working,
tests/init.test.ts ("still removes the recorded hook after husky is declared in package.json since init"),
tests/init.test.ts ("still reverts with core.hooksPath set to the repository root") and
tests/init.test.ts ("still adopts a gate hook with --hook and restores it on revert").
The case-variant manifest is pinned by a test that runs only where the
temporary file system folds case and is skipped, saying so in its title,
where it does not.

THE MANIFEST'S OWN PATH IS CONTAINED TOO, on init and on revert, before
anything is written: a symlinked `.guardrails` directory or `manifest.json`
pointing out of the checkout is the `manifest-path-outside-repository`
conflict, and the manifest is written without following a link at its own
path (`applyInit`, `revertInit` and `writeManifestFile` in src/init.ts). On
init a link that stays inside the repository still works; revert refuses
it as `manifest-not-at-its-path`, since what it reads is then not
`.guardrails/manifest.json` itself (pinned by a test in tests/init.test.ts
that is skipped, saying so in its title, where symbolic links cannot be
made). A link pointing out of the checkout gets the containment answer on
revert too, which runs first. Pinned by
tests/init.test.ts ("refuses a symlinked manifest file, writes nothing, and
leaves the target alone"), tests/init.test.ts ("refuses a symlinked
.guardrails directory, and creates nothing behind it") and
tests/init.test.ts ("refuses a revert that would rewrite a manifest reached
through a symlinked directory").

## Revert honours --dry-run: it plans and prints, and touches nothing

`--dry-run` promises to write nothing, and `--revert` promises to remove
what init wrote. Together they must plan the revert and change nothing, but
the CLI routed `--revert` to `revertInit` before `--dry-run` was consulted
and `revertInit` had no dry-run branch, so `init --revert --dry-run`
performed a real destructive revert.

`revertInit` now takes `dryRun` and skips every write while running every
read and every decision, so what it reports is exactly what a real revert
from the same state would do (src/init.ts#revertInit, the flag; the guarded
writes are the file removals at src/init.ts#revertInit, the adopted-hook
restore at src/init.ts#revertInit, the manifest removal at src/init.ts#revertInit and its rewrite at
src/init.ts#revertInit). `ok` is unchanged by the flag, so `--revert --dry-run` exits
the way the revert it previews would: the CLI threads the flag through
(src/cli.ts#buildProgram) and maps `ok` to the exit code as always.

One prediction cannot be read off the disk. Whether an adopted hook would
be restored turns on whether the umbrella hook would be gone after the
pass, which a real revert reads with `existsSync` after removing it. A dry
run did not remove it, so the dry-run branch asks the plan instead: a
recorded hook that reached this point is already gone, was matched (so it
would be removed), or is changed under `--force`, and any changed hook with
no `--force` returned far above (src/init.ts#revertInit). Without this a dry
run of an adopted revert would mispredict `ok`.

The directory line is decided read-only on a dry run, since it cannot
rmdir to learn whether `.guardrails` would be left empty
(src/init.ts#revertInit). `renderRevertHuman` says "(dry run)" and turns
every action verb into "would ..." (src/init.ts#renderRevertHuman).

Pinned by tests/init.test.ts ("leaves every file byte for byte identical and still succeeds") (an installed hook, policy and manifest
are byte for byte identical after a dry-run revert, and it still reports
success so the CLI exits 0), tests/init.test.ts ("restores nothing on disk when it would put an adopted hook back") (a dry-run revert of an adopted setup
restores nothing on disk and still predicts success), and tests/init.test.ts ("exits 0 through the real CLI and changes nothing, the way its help promises"), which
drives the real built CLI with `init --revert --dry-run` and asserts exit 0
with every file unchanged. Forcing `dryRun` to false turns all three red.

## Intent at pull request time: nothing is ever written under the repository's own state directory

The intent gate refuses to check anything against a contract nobody
approved, and approving one is a per-task human step. That step is the
ceremony the stopping-points design exists to keep out of a pull request,
so the umbrella imports the document the work was actually approved from,
freezes it in a TEMPORARY directory, and points the gate at that directory
for the length of one run (the import chain in `finishPreparation`,
src/intent-prepare.ts).

Nothing is written under the repository's own state directory, under
either of its two names. A contract is a committed artifact with an
approver's name on it. A pull-request run that dropped one into the
working tree would either be committed by accident or picked up by the
next run as though a person had approved it, and the second failure is
silent. Pinned by tests/intent-prepare.test.ts ("writes the drafted contract into a temporary directory, never into the repository"), which asserts the
repository has no `.conductor` AND no `.intent-guard` directory
afterwards. Both names, because checking only the one the draft is written
under would pass for a version that migrated the temporary project and
then wrote into the repository under the new name.

THE DRAFT IS WRITTEN UNDER THE LEGACY NAME inside that temporary
directory (`LEGACY_NATIVE_CONTRACT_PATH`, written in `finishPreparation`),
and that is a version
independence decision rather than an oversight. A 1.2.x intent-guard reads
only `.conductor/`; a 1.3.0 one reads it as the legacy fallback and
renames it to the canonical name on its first write, which the freeze is.
Writing the canonical name would work on 1.3.0 and leave 1.2.x freezing an
empty project. Pinned by tests/intent-prepare.test.ts ("writes the drafted contract under the legacy name, which both versions find").

FREEZE EXITING 0 IS NOT PROOF THERE IS A CONTRACT TO HAND THE GATE. After
the freeze the contract is looked for under both names, canonical first,
and its absence is a named preparation failure at the freeze step rather
than a confusing verdict from the gate three steps later
(`frozenContractIn` in src/intent-prepare.ts, called right after the
freeze in `finishPreparation`). That lookup asks EXISTS rather than FROZEN,
unlike the repository-side one, because reading `frozen_by` here would be
the umbrella second-guessing a decision it has just asked intent-guard to
make. Pinned by tests/intent-prepare.test.ts ("fails closed when freeze reports success but leaves no contract behind"), whose stub freezes
successfully and removes both directories.

The freeze is attributed to the umbrella and to a commit, never to a
person, and the spec path in that attribution is repository-relative
because the string ends up inside a contract (the `--approved-by` argument
of the freeze in `finishPreparation`; on a trust-base run the commit named
is the base's, where the spec was read from).
Pinned by tests/intent-prepare.test.ts ("freezes the temporary contract, attributing it to the spec and the commit"), which asserts the freeze argv contains the spec path.

The temporary directory is always removed. Every failure path after the
directory exists calls `cleanup` before returning
(every failure return in `finishPreparation` after the directory is made),
and the success path is removed by the
caller's `finally` once every gate has run, whatever happened while they
did (src/run.ts#runAll). The failure half is pinned by
tests/intent-prepare.test.ts ("leaves no temporary directory behind when a step fails"), which drives the chain to a freeze that
refuses and then finds no directory carrying `TEMP_PREFIX`.

THE SUCCESS HALF IS PINNED AT tests/intent-run.test.ts ("leaves no temporary directory behind when every gate ran and passed"), which drives a
full passing run through the import and freeze chain and looks in the same
place, the same way. It asserts the run really did import a contract
before it looks, so it cannot pass on a directory that was never created.
Nothing in the code changed for it: removing the `cleanup()` call from the
`finally` in src/run.ts turns that one test red and leaves every other
test in the file green, which is what makes it the thing holding the rule.

BOTH LOOK IN A ROOT OF THEIR OWN rather than in the system temporary
directory, and that is not cosmetic. They live in two files, jest runs
those in separate workers, and each was counting the other's directories:
the count could move in either direction between the two reads for reasons
that had nothing to do with a leak. The root is injected
(`IntentPrepareOptions.tempRoot`, threaded through `RunOptions.tempRoot`),
the same seam the environment and the clock already use, and nothing in
production passes it. TMPDIR would have been the smaller change and does
not work: node reads it from the real process environment, and a jest
test's `process.env` is a copy that never reaches it.

The cost of being wrong is one leaked directory per pull request on a
shared CI runner, with nothing in any report pointing at the cause. Note
that tests/intent-prepare.test.ts ("removes the temporary directory when the caller cleans up") does NOT cover this: it only proves
that calling `cleanup` yourself works.

## The repository's own frozen contract wins, and "frozen" means one specific thing

Where a team has done the native flow, the native flow is what runs. The
import is the fallback for a repository that has not, never a replacement
for one that has (`prepareIntent` in src/intent-prepare.ts).

ON A RUN WITH A TRUST BASE THE DECISION IS MADE FROM THE BASE ALONE
(`prepareAgainstTrustBase` in src/intent-prepare.ts). A trust base always
makes the run pull-request shaped, and the change set is measured from it
when no other base is named (`isPullRequestShaped` in src/run.ts,
`resolveBaseRefInRepo` in src/intent-base.ts). Nothing the head carries is
consulted for whether a frozen contract governs the pull request:

- The base has a frozen contract: it is used, native, with the trust base
  handed to the gate, ahead of `--spec`, a `Spec:` line or the convention.
  An edit or deletion in the pull request is judged by the gate against
  the base copy. That holds for every intent-guard that can run on such a
  run: one below its pull-request-mode minimum is could-not-run rather than
  run without the flag, so no gate on a trust-base run reads the head's
  contract instead. When `--spec` was given, the report says in one line that
  it was not used, and such a run always prints the full report.
- The base has none: nothing in the pull request becomes the contract. A
  spec on the base, found by the usual three sources, is imported from its
  BASE copy, staged in the temporary project, which is the importer's
  `--project` and working directory, so no file in the tree being judged
  is opened. Otherwise the gate is skipped with "No contract on the base".
  A contract or spec the pull request adds, and an edit to the imported
  spec, is reported as a proposal of the intent gate, so a first adoption
  merges and is judged from the next pull request.
- A base contract that is a symlink, a directory, a submodule or a missing
  blob is could-not-run at the contract-source step.

AN UNFROZEN DRAFT IS HANDED TO THE GATE ONLY WHEN THE TRUSTED POLICY SAYS THE
GATE SCORES ONE (issue 174). With `require-frozen: false` the intent gate is
run with `--no-require-frozen` and scores an unfrozen contract itself, so the
umbrella hands it a draft in the frozen contract's place instead of
skipping before the call (`nativeContractSource` in
src/intent-prepare.ts#nativeContractSource, and the trust-base half in
src/intent-prepare.ts#frozenContractAtRef). Whether that flag is passed is
read off the rendered option flags of the policy the run uses
(src/run.ts#draftAccepted), which on a trust-base run is the base's
(src/cli.ts#policyForRun), and the draft itself is read from the base ref.
A frozen contract still comes first. The umbrella judges nothing about the
draft, and the verdict is the gate's. What counts as one differs by path. On
a run without a trust base it is the working tree's file: `statSync` says a
file is at a contract path (src/intent-prepare.ts#draftNativeContract), which
follows a symbolic link and does not ask whether the file is committed,
tracked or ignored, because that is the file the gate reads from
`--project .`. On a trust-base run it is a regular blob at the base ref,
whatever its bytes, an empty file included; a symbolic link, a directory or a
submodule there is could-not-run, as for a frozen contract. Pinned by
tests/intent-run.test.ts ("hands the draft to the gate on
a --base run and reports the block the gate said", "hands the base draft
to the gate on a --trust-base run when the BASE policy sets require-frozen:
false", "does not hand a draft to the gate when only the HEAD policy sets
require-frozen: false on a --trust-base run" and "does not hand the gate a
draft that only the head adds, even when the base policy sets
require-frozen: false"). With require-frozen true or unset nothing changed:
tests/intent-run.test.ts ("still skips before calling the gate with
require-frozen %s"). The other spelling of the key and the pre-1.3 path
behave the same: tests/intent-run.test.ts ("accepts the no-require-frozen:
true spelling of the key, on both paths" and "hands over a draft at the
pre-1.3 path, and both reports call it an unfrozen draft"). The working-tree
half of what counts (an untracked file, a symbolic link) is pinned on a
`--base` run by tests/intent-run.test.ts ("counts an untracked draft, and a symbolic link to one, on a run without a trust base").

THE ACCEPTED DRAFT OUTRANKS A SPEC, AS A FROZEN CONTRACT DOES, AND THE REPORT
SAYS SO. The draft takes the frozen contract's place in the order, so a spec
the run would otherwise have imported is not used: one named by a "Spec:"
line or matched to the branch by name, and on a trust-base run one named by
`--spec` (without a trust base `--spec` outranks every native contract).
The run then carries a note naming the spec
(src/intent-prepare.ts#passedOverSpecNote), printed under the contract line,
and a run with a note is never folded into the one-line summary. On the
plain path the note costs nothing, since the spec was already discovered. On
the trust-base path the spec is looked for at the base after the contract is
decided (src/intent-prepare.ts#passedOverSpecAtBase), and a lookup that
fails or throws only drops the note: it cannot change the contract source,
the verdict or the exit code. Pinned by tests/intent-run.test.ts ("uses the
draft ahead of the spec the branch name matched on a --base run, and says
the spec was passed over", "says the same of a spec the pull request body
names", "uses the base draft ahead of a spec on the base on a --trust-base
run, and says the spec was passed over" and "says --spec was not used when
the base draft outranks it, with the article right"). The failing lookup
has no test of its own: a "Spec:" line naming a file the base does not
carry does not make it fail (the branch-name match still answers, tried on
2026-12-08), and nothing else a test can put in a repository fails this
lookup without failing the run before it.

A pull request that edits or deletes the base's draft is still judged
against the base's copy, and the umbrella adds no proposal line of its own:
the gate, handed the trust base, reports the change, and its line is
carried. Pinned, with the gate's line stubbed, by tests/intent-run.test.ts
("still hands the gate the base draft when the pull request has %s it, and
reports what the gate says is proposed"). A draft only the head carries is a proposal,
and its line depends on the base's policy: with `require-frozen: false`
there it says pull requests are judged against the file as soon as it is on
the base branch, without being frozen; otherwise, once it is frozen on the
base branch (src/intent-prepare.ts#headContractProposals), pinned by
tests/intent-run.test.ts ("keeps the once-it-is-frozen wording for a
head-only draft with base require-frozen %s"). The skip details stop saying
"frozen" in the same case: tests/intent-run.test.ts ("does not say frozen in
the no-contract detail of a --base run under require-frozen: false").

IT FAILS CLOSED, AND THAT CAN LOCK A REPOSITORY OUT. With
`require-frozen: false`, an empty or invalid draft on the base branch is
handed to the gate on every trust-base run, the repairing pull request's
included, since that run reads the base's copy too. The way out is to fix or
remove the draft on the base branch directly, an administrator merge. It is
documented in docs/intent-at-a-pull-request.md and docs/policy-file.md, and
nothing in this repository runs a real gate against such a draft. The
2026-12-08 audit ran intent-guard 1.10.6 against an empty base draft once,
by hand: `blocked (1)`, exit 1, `intent-guard/gate-blocked: Intent contract
is invalid`, which is the lock-out described here.

Pinned by tests/intent-prepare.test.ts ("uses the base frozen contract,
native, when the pull request deletes it"), tests/intent-prepare.test.ts
("uses the base contract path when the head carries a different frozen
contract elsewhere"), tests/intent-prepare.test.ts ("never lets a frozen
contract the head adds become the contract: a skip, with the addition as a
proposal"), tests/intent-prepare.test.ts ("imports the base copy of a spec
the pull request edits, from a temporary project"),
tests/intent-prepare.test.ts ("is could-not-run at contract-source when the
base contract is a symlink, a directory, a submodule or a missing blob"),
tests/intent-run.test.ts ("judges the branch change set against the trust
base with no --base and no GITHUB_BASE_REF") and tests/intent-run.test.ts
("says in one line, even on a clean run, that --spec was not used because
the base has a frozen contract").

"Exists" is not the test. `frozen_by: user` and nothing else, because that
is the marker THE GATE ITSELF reads
(`contractIsFrozenAt`, src/intent-prepare.ts#contractIsFrozenAt and src/intent-prepare.ts#contractTextIsFrozen). BOTH halves of the
gate's own test, `frozen_by: "user"` AND an `approval` record present,
because that is what `isContractFrozen` does and its comment says
`frozen_by` alone, hand-set in YAML, is not enough; accepting half of it
calls a contract frozen that the gate will call unfrozen, which skips the
import and then blocks the pull request on "not frozen by user" without
checking anything. A real freeze on either version writes both, so
requiring both excludes no contract either tool produced. Pinned by
tests/intent-prepare.test.ts ("does not treat frozen_by on its own as frozen, because the gate does not"). Accepting an
`approval` block as an alternative was a guess dressed up as tolerance: a
real freeze writes both, so the only contracts the second test admitted
were hand-edited or half-written ones, and admitting those skipped the
import and then let the gate block every pull request with "exists but is
not frozen by user". A file that will not parse is treated as not frozen,
which sends the run down the import path rather than handing the gate
something it will reject.

THE CONTRACT LIVES UNDER ONE OF TWO NAMES, CANONICAL FIRST. intent-guard
1.3.0 renamed its per-project state directory from `.conductor` to
`.intent-guard`, because `.conductor` had become the name of a different
product in this same family, and a repository adopting both showed
`.conductor/` and `.guardrails/` side by side with nothing to say which
tool owned which. Both are read, so a repository on either version is
checked rather than blocked; the pair and its order are declared once
(`NATIVE_CONTRACT_PATHS`, src/intent-prepare.ts#NATIVE_CONTRACT_PATHS) and every consumer
reads that rather than spelling the order itself. The filter that applies
it is `frozenNativeContracts` (src/intent-prepare.ts#frozenNativeContracts).

THE ORDER DECIDES WHICH PATH A RUN WITH NO PREPARATION NAMES when both
files are frozen. `frozenNativeContractPath` (src/intent-prepare.ts#frozenNativeContractPath)
returns `frozenNativeContracts(repoRoot)[0]`, and that path is what a
no-preparation run reports (`nativeContractOption`, src/run.ts#nativeContractOption,
and the same helper from init). `prepareIntent` refuses a repository that
holds both state directories (`stateDirsConflict`) before it would have to
choose, so inside a prepared run the order is not which contract is used.
`frozenContractIn` (src/intent-prepare.ts#frozenContractIn) finds the first existing
path and the call at src/intent-prepare.ts#finishPreparation compares it to `null` and
discards the value. tests/intent-prepare.test.ts ("declares the two paths canonical first") pins the array order.

A REPOSITORY WITH BOTH STATE DIRECTORIES IS COULD-NOT-RUN
(`stateDirsConflict`, src/intent-prepare.ts#stateDirsConflict, over the marker list
at src/intent-prepare.ts#STATE_MARKERS and src/intent-prepare.ts#holdsIntentGuardState,
raised at src/intent-prepare.ts#prepareIntent as a `contract-source` step of its
own).

THIS MIRRORS THE GATE'S OWN CONFLICT RULE EXACTLY, and the exactness is
the point: the canonical directory merely EXISTING, even empty, beside a
legacy directory holding any of intent-guard's own state markers
(`config.yaml`, `intent-contract.yaml`, `index.md`, `drift-log.jsonl`,
`contracts`), frozen or not. A `.conductor` holding none of them belongs
to something else and is left alone, which is the one case where the two
coexist legitimately.

THE TWO SIDES TEST DIRECTORY-NESS DIFFERENTLY, and the asymmetry is the
gate's own rather than an oversight. The legacy side uses `lstat`
(`isRealDirectory`, src/intent-prepare.ts#isRealDirectory), so
`ln -s .intent-guard .conductor` -- the obvious workaround for a script
that still names the old path -- is not a legacy state directory at all;
following it would make ONE directory look like two and fail the run closed
on a conflict that does not exist. The canonical side keeps `stat`
(src/intent-prepare.ts#isDirectory), because a canonical directory reached
through a symlink is still one intent-guard reads and writes. Making both
sides `lstat` would look neater and would miss that conflict. Both halves
are pinned: tests/intent-prepare.test.ts ("does not call a .conductor SYMLINK to the canonical directory a conflict") (the legacy symlink is not a
conflict) and tests/intent-prepare.test.ts ("still follows a symlink on the CANONICAL side, which is the other half of the rule") (the canonical symlink still is).

An earlier version of this rule was NARROWER -- both directories holding a
FROZEN contract -- and this file argued for it: a stale unfrozen draft
beside a real contract has an obvious right answer, and refusing would
fail pull requests over a file nobody had looked at in months. That
argument was about the wrong tool, and an independent review found it
against the real 1.3.0 build. In that exact state the gate's `stateDir`
throws and every intent-guard command exits 1, so the narrower rule saved
none of those pull requests; it moved where they broke. conductor handed
the gate a repository the gate refuses to run in, the child exited
non-zero with no JSON, and the run surfaced as
`conductor/gate-output-unparseable` with a message about the umbrella
being out of date with the gate. The lesson is the one at the top of this
file: a claim about another tool is worth exactly as much as the run that
checked it, and this one had not been checked.

The check sits ABOVE the `--spec` branch, because the import path runs
`import-spec --project .` in that same repository, where the gate fails
closed on the same conflict and reports it as an opaque non-zero exit from
a subcommand. The guidance says to MOVE the old directory aside and never
to delete it: conductor has not read what else is in there.

Pinned by tests/intent-prepare.test.ts ("refuses when both directories hold a frozen contract") (both frozen, the case a reader
thinks of first, now subsumed), tests/intent-prepare.test.ts ("refuses on a leftover UNFROZEN draft in the legacy directory too") (an unfrozen draft beside a real
contract, which is the case the narrow rule got wrong), tests/intent-prepare.test.ts ("refuses when the legacy directory holds %s beside a canonical one") (a
parameterised case over all five of the gate's own state markers), tests/intent-prepare.test.ts ("ignores a legacy directory holding nothing intent-guard wrote") (a
`.conductor` holding none of them is somebody else's and is ignored), tests/intent-prepare.test.ts ("names both directories and says to move the old one aside, never to delete it")
(the message names both directories and says move rather than delete) and
tests/intent-prepare.test.ts ("refuses on the ambiguity even when --spec would have taken the import path") (the flag does not get past it).

READING THE OLD DIRECTORY IS SAID OUT LOUD, as one aside on the text
report's contract line (src/output-text.ts#contractLine) and one
`intent-guard/legacy-state-dir` notification in the SARIF log
(src/output-sarif.ts#legacyStateDirNotifications). Both go through one predicate over the
source path (`isLegacyContractPath`, src/intent-prepare.ts#isLegacyContractPath) rather
than a boolean carried beside it: the path is already the fact, and a flag
travelling next to it is a second copy that can disagree with the first.
It is a NOTIFICATION rather than a result, and it is the closest call of
the five: nothing went wrong, the gate ran, and the verdict is exactly
what it will be after the migration, so as a result it would be a
fingerprint-less alert reappearing on every pull request until somebody
upgrades. Pinned by tests/intent-run.test.ts ("lands in the SARIF log as a notification on the umbrella run") (in the log as a
notification, naming both paths), tests/intent-run.test.ts ("is never a result, because nothing went wrong") (never a result, in the other
direction), tests/intent-run.test.ts ("says which directory it read in the text report too") (the text report) and tests/intent-run.test.ts ("says nothing at all when the contract is in the canonical directory") (silent on the canonical
directory, in both formats).

An explicit `--spec` outranks even a frozen native contract
(src/intent-prepare.ts#prepareIntent, where the `flag` branch is taken before
the native contract is consulted), because a person typed it just now.

The native-contract rule is pinned by tests/intent-prepare.test.ts ("uses the contract as-is, even with a spec sitting beside it"),
tests/intent-prepare.test.ts ("runs the gate against the repository itself rather than a temporary copy"), tests/intent-prepare.test.ts ("imports nothing, so the spec is never read"), tests/intent-prepare.test.ts ("imports the spec when a contract has an approval block but no frozen_by") and tests/intent-prepare.test.ts ("imports the spec anyway when the contract is present but not frozen"), and by tests/intent-prepare.test.ts ("reads the canonical directory") and tests/intent-prepare.test.ts ("falls back to the legacy directory, and says which one it read") for the two directories. THE
`--spec` PRECEDENCE IS PINNED BY
tests/intent-prepare.test.ts ("imports the spec the flag named rather than using the native contract") and tests/intent-prepare.test.ts ("actually imports and freezes it, rather than pointing the gate at the repository"), which build one repository
holding both a `frozen_by: user` native contract and a spec, pass the
spec by flag, and assert the reported source is the imported spec and
that the gate is handed a temporary directory rather than `.`, with
`import-spec` and `freeze` both recorded as having run. Note that the
native tests above have a DISCOVERED spec beside the contract, which is
the opposite rule; and tests/intent-spec.test.ts ("lets --spec win over a Spec: line in the PR body") covers `--spec`
beating a pull request body, a different question in a different file.
Neither covers this.

The branch order at src/intent-prepare.ts#prepareIntent is still the mechanism.
Before those two tests, a reordering that tested `nativeContractIsFrozen`
first would have looked correct in review, because every existing test
passed either way: none of them had both. What a user would have seen is
`--spec` ignored in exactly the repositories that have done the native
flow, with the report naming the native contract as the source, so the run
would be honest about what it used and silent about what it was asked
for. Swapping the two branches now turns both tests red.

## Spec discovery: three sources, and the order is the whole decision

`--spec` on the command line outranks everything. A path there that does
not exist is REPORTED rather than replaced by a discovered one, because
running a different contract than the one a person just named is the wrong
kindness (src/intent-spec.ts#discoverSpec, reported at
src/intent-prepare.ts#prepareIntent).

A `Spec:` line in the pull request body comes next, anchored to the start
of a line so a sentence containing the words in prose is not read as
somebody naming a file, and the FIRST such line wins when a body carries
two (src/intent-spec.ts#specFromPrBody). A path here that does not exist falls
through to the convention, because a typo in a pull request description
must not be able to fail a build.

`Spec: none` in that same first line is the one value that does NOT fall
through. It is a WAIVER: a statement that this pull request deliberately
has no spec, answered with a `waived` discovery before the convention is
tried, because an explicit statement beats an inferred one
(src/intent-spec.ts#discoverSpec, with the token itself at
src/intent-spec.ts#SPEC_WAIVER_TOKEN). The token is exact and lowercase; anything else
unusable keeps the silent fall-through, so a sentence with "None" in it
cannot switch a gate off. The waiver sits BELOW `--spec` in this file and
below a frozen native contract in prepareIntent
(src/intent-prepare.ts#prepareIntent, the branch after the native contract
rather than before it), which is the whole meaning of it: it says there is
nothing to import, never that a contract this repository froze should be
ignored.

The convention is a markdown file DIRECTLY under `docs/superpowers/specs`
whose name matches the branch slug on whole tokens. Directly under, not
nested, because that is the layout the gate's own importer discovers and an
archive subdirectory is not a candidate for this branch's contract
(src/intent-spec.ts#markdownFilesIn).

The convention matches whole tokens, never a substring. Branch slug and
spec stem have their ASCII letters lower-cased (no other character is
folded, so no non-ASCII character can fold into a match) and are split on
hyphen, underscore, slash and ASCII whitespace only (never Unicode
whitespace); a spec is a candidate only when the shorter token sequence is
one contiguous run of the longer and that run holds a significant token
(three or more characters, letters digits and dots only, at least one
letter, not a stop word). A slug with no significant token selects nothing
(`tokens`, `isSignificant` and `candidateRun` at src/intent-spec.ts#tokens and src/intent-spec.ts#isSignificant and src/intent-spec.ts#candidateRun,
the closed stop list at src/intent-spec.ts#STOP_WORDS). A stop word is ignored
as evidence but keeps its place in the sequence, so deleting one cannot make
two names contiguous. Pinned by tests/intent-spec.test.ts ("folds ASCII
case and splits on hyphen, underscore, slash and ASCII whitespace", "keeps
a dot inside a token", "rejects short tokens", "rejects stop words",
"rejects a token with no letter", "rejects a token outside letters, digits
and dots", "is exactly the closed list of the design", "rejects a match
inside a word, which the substring rule accepted", "rejects tokens that are
all present but not one contiguous run", "keeps a stop word in the sequence
for the contiguity test", "rejects an equal name made only of
non-significant tokens", and "selects nothing for the dogfood branch pr,
and names what 0.10.0 chose").

Candidacy and victory are different questions. Candidates are grouped by
their folded stem sequence, and a group's member is its lexically greatest
filename (the newest date only when every name carries a well-formed one);
groups are ranked by an exact sequence, then the number of significant
shared tokens, then the length of the longest shared token
(`selectByBranch` and `compareScore`, src/intent-spec.ts#selectByBranch and src/intent-spec.ts#compareScore). 0.10.0's stem-length key is
gone: it let a long vague stem beat a short precise one whenever both
contained the slug. Ranking on the newest name alone, before that, answered
the second question with the first: a loose candidate carrying a later date
beat the spec whose stem was the branch slug exactly, and an undated name
beat everything because it sorts after every date. A pull request was then
measured against a different feature's requirements with nothing in the
report saying so.

An ambiguous selection is reported, never guessed. When the top two stem
groups tie on every ranking key, no spec is chosen, the gate is a
`spec-ambiguous` skip on the working tree and at the trust base alike, and
every tied spec is named (src/intent-spec.ts#selectByBranch, the skip at
src/intent-prepare.ts#noSpecChosen, reached at the trust base before the
head-spec proposal at src/intent-prepare.ts#prepareAgainstTrustBase). Pinned by
tests/intent-spec.test.ts ("names both of two equally matching specs and
chooses neither", and "says ambiguous where the longer-stem key would have
picked one"), tests/intent-prepare.test.ts ("skips as spec-ambiguous on the
working tree, naming both specs", and "skips as spec-ambiguous at the trust
base, naming the base ref and its files, and keeps the proposals") and
tests/intent-run.test.ts ("reports a tie as spec-ambiguous on every
surface, with exit 0").

A spec chosen by the branch name on one significant token, or by the
token-length key alone, is selected and labelled weak in the gate block,
the --verbose block, a SARIF note and the step summary; the label never
changes its verdict or enforcement. Pinned by tests/intent-spec.test.ts
("labels a single shared token weak", and "labels a win on token length
alone weak, naming the runner-up") and tests/intent-run.test.ts ("labels a
single-token choice weak in the gate block, --verbose, SARIF and line 3",
"names the runner-up when the longer word decided", "keeps a weak
selection blocking and enforced", and "handles a weak selection under
enforce: false exactly as an exact one").

On the normalisation `tokens(x).join("-")`, the token rule only removes
bindings: every branch and spec pair that is a candidate is one the
substring rule accepts on those normalised strings. On raw strings it
gains exactly five kinds of pair and no others: ASCII case, underscore for
hyphen, slash for hyphen, whitespace for hyphen, and doubled, leading or
trailing delimiters. No non-ASCII character contributes. Pinned by
tests/intent-spec.test.ts ("makes no candidate the substring rule rejects
on the hyphen-joined tokens of both sides", "gains, on the raw strings,
only pairs that differ from their normalised form by the five foldings",
"does not let a Kelvin sign fold into an ASCII k", and "does not let a
no-break space act as a delimiter").

One function, selectByBranch, makes the convention choice on the working
tree and at the trust base (defined at src/intent-spec.ts#selectByBranch, called from
`discoverSpec` at src/intent-spec.ts#discoverSpec and from `discoverSpecAtRef`
at src/intent-prepare.ts#discoverSpecAtRef; the trust-base head-spec proposal reuses
`discoverSpec`). Pinned by tests/intent-spec.test.ts ("leaves no
stemMatches or bestMatch in src, and calls selectByBranch from the two
selection paths").

Known open, time-limited: the legacy substring answer is computed for
reporting only, until the release after 0.11.x removes it; it never decides
a selection (`legacySelection`, src/intent-spec.ts#legacySelection, read only into
the `legacy` field). Pinned by tests/intent-prepare.test.ts ("skips a branch
0.10.0 bound inside a word, on both paths, saying so") and
tests/intent-run.test.ts ("says a branch 0.10.0 bound is now skipped, on
line 3, in SARIF, and off the one-line summary", "notes a changed winner in
the gate block, SARIF and line 3", and "prints the changed-winner line, not
the weak one, when the new winner is weak").

A plan is paired only on an EQUAL stem (src/intent-spec.ts#planFor). No
plan is a fine outcome, since the gate imports a spec on its own; the
wrong plan freezes one feature's requirements against another's change
budget, and the resulting block or pass is about neither of them.

Pinned by tests/intent-spec.test.ts ("finds a spec by branch slug, with
the date prefix and -design suffix stripped", and "pairs the plan matched
by the same stem rule"), the ranking by tests/intent-spec.test.ts ("takes
the lexically newest filename when several specs match", "prefers the spec
whose stem IS the branch slug over a newer looser one", "does not let an
undated looser spec win by sorting last", "takes the most specific match
when none is exact", "lets an exact stem beat a candidate it ties on count
and length", "lets a higher count beat a longer token", "treats two files
with one stem and different dates as one group, the lexically greatest
winning", "puts a plain .md after its -design.md twin, by lexical order",
and "reports a malformed date as a different stem, and so an ambiguous
pair"), and by tests/intent-spec.test.ts ("pairs no plan at all rather than
another feature plan", "lets a Spec: line in the PR body win over the
branch-slug match", "lets --spec win over a Spec: line in the PR body",
"falls through to the convention when the PR body names a file that is not
there", "reports a --spec path that is not there rather than quietly
discovering another", "finds nothing when no spec matches the branch",
"finds nothing when the spec directory does not exist at all", "ignores a
spec nested in a subdirectory, which is not the convention", "ignores a
file under the spec directory that is not markdown", and "pairs a plan
with a spec that came from the PR body"). A named spec is never subject to
the token rule: tests/intent-prepare.test.ts ("takes a --spec or a Spec:
line as named, with no match record, on a branch the rule rejects").

The waiver is pinned by tests/intent-spec.test.ts ("beats the branch-slug
convention, even with a matching spec on disk", "is waived rather than
none, so the report can tell the two apart", "loses to --spec, which is the
most explicit statement of all", "is the exact lowercase token and nothing
else", and "takes the FIRST Spec: line, so a later real path does not undo
it").

## Containment applies to the pull request body, the convention spec and the plan, and to --spec only on a pull-request run

A path named in a pull request body must RESOLVE inside the repository
(`resolvesInsideRoot`, src/intent-spec.ts#resolvesInsideRoot). That body is written
by whoever opened the pull request, and on a fork pull request that is
somebody with no write access at all. Without the check, a
`Spec: ../../etc/something` line imports an arbitrary readable file from
the runner into a contract, and its path then appears in the reported
`contractSource` and inside the `--approved-by` string.

The test is on the RESOLVED path, not on the spelling. A string test left
a two-step route to the same escape, and one pull request can take both
steps: on a `pull_request` event the checkout is of the merge ref, so a
fork's own commits are in the tree, and the same pull request can add a
symlink pointing outside AND the `Spec:` line naming it. To a string test
that line is an ordinary relative path.

This is containment, not a ban on symlinks: one pointing at a file inside
the repository resolves inside it and is used. A path that will not
resolve at all is not contained either, which lands it in the same place
as a path that is simply not there. The repository root is itself resolved
before the comparison, because on macOS a temporary directory reaches the
caller through a symlink and comparing a resolved candidate against an
unresolved root would report every path in such a tree as an escape.

On a run WITHOUT a trust base, `--spec` is deliberately NOT held to any of
this. A person typed it on the command line just now, and pointing at a
spec kept outside the checkout is a real thing to want (`discoverSpec` goes
straight to `exists` for it). On a run WITH a trust base it is held to
more: the spec is read from the base ref, so `--spec` must be a plain path
inside the repository (no absolute path outside it, no "." or ".."
segment) that the base carries, and a frozen contract on the base takes
precedence over it (`discoverSpecAtRef` and `prepareAgainstTrustBase` in
src/intent-prepare.ts).

The convention spec and the plan for any spec are held to it as well, but
an escape there is REFUSED, could-not-run at the spec step naming the file
and how to clear it, and never reported as nothing to check
(`discoverSpec` and `planFor` in src/intent-spec.ts). Pinned by
tests/intent-spec.test.ts ("refuses a convention spec reached through a
symlinked specs directory, naming it") and tests/intent-spec.test.ts
("refuses a plan reached through a symlinked plans directory, rather than
dropping it").

Pinned by tests/intent-spec.test.ts ("falls through to the convention
rather than importing it", "finds nothing at all when there is no
convention match to fall through to", "refuses an absolute path out of the
tree the same way", "refuses a committed symlink that points out of the
tree", "still follows a symlink that stays inside the tree", "treats a
dangling symlink as a path that is not there", and "still lets --spec point
outside, because a person typed it").

## A branch with no spec is advisory, and never changes the exit code

A `SkippedGate` is not a deferred gate, not a could-not-run, and not a
finding (src/run.ts#SkippedGate). Nobody asked for a different
stage, nothing broke, and a branch that has no spec is a branch this gate
has no opinion about. Turning that into a failed build is how a gate gets
switched off repository-wide.

It never reaches the exit code, enforced or not, because a skipped gate
produces no `GateOutcome` and `composeExitCode` only ever sees outcomes.
It is still on screen: one line in the text report
(src/output-text.ts#skippedLines), one notification in the SARIF log
(src/output-sarif.ts#treeUnchangedNotifications), and a distinct verdict sentence when it is
the only thing that happened (src/output-text.ts#verdictForRun), because telling
somebody to set `enabled: true` is the wrong advice for a gate that is
already on and had nothing to check.

The contract source is decided before the base ref is resolved
(src/intent-prepare.ts#prepareIntent). `discoverSpec` runs first.
`currentBranch` may still run `git rev-parse --abbrev-ref HEAD` when
`GITHUB_HEAD_REF` is empty (src/intent-base.ts#currentBranch), which reads the
branch name and does not resolve the base ref. The promise is that a
repository with no spec is not turned into exit 2 by a shallow history.

There are TWO reasons a gate lands here, and they are carried apart rather
than flattened into one sentence: `no-contract`, the ordinary state of a
branch nobody has written a spec for, and `contract-waived`, a pull request
body that said `Spec: none`. The reason travels from prepareIntent through
`SkippedGate` into both reports. In the SARIF log it IS the second half of
the notification id, so `intent-guard/no-contract` stays exactly where
consumers already have it and the waiver gets an id of its own. In the text
report it decides the wording in ALL THREE places that report a skip, and
one function answers for all three (`skipWording`,
src/output-text.ts#skipWording): the skipped line, the verdict sentence for a
run whose gate list is empty, and the clause on the one-line summary of a
clean run.

A third reason arrived in 0.11.0, `spec-ambiguous`: two or more specs
matched the branch name equally, so the convention chose none (see "Spec
discovery" above). It is advisory exactly like the other two and reaches no
exit code. Its summary-line clause exists in `skipWording` but is never
printed: `isFullyClean` keeps any run with a `spec-ambiguous` skip, or with
a skip carrying the 0.10.0 legacy answer, off the one-line summary, so the
sentence naming the tied specs is always on screen. Pinned by
tests/intent-run.test.ts ("keeps a tie off the one-line summary, beside a
second clean gate, while the token stays pass").

Three, not one, and this was wrong when it was first written. Only the
skipped line was reason-aware; the verdict still said "had no contract to
check against" and the summary still said "Nothing to check against". Both
of those tell a reader to go and write a spec, on a pull request whose
author has just written down that there is none, and the two that were
wrong are the ones people actually read: the verdict is the last line of
the report, and the summary line is the WHOLE report on a clean run, which
is what a pre-commit hook and the pull request comment step in the README
print. The paragraph above claimed the reason reached "both reports"
before it did.

Pinned by tests/intent-run.test.ts ("is an advisory, and the gate is reported as skipped"), tests/intent-run.test.ts ("never changes the exit code, enforced"), tests/intent-run.test.ts ("never changes the exit code, unenforced either"), tests/intent-run.test.ts ("is one notification in the umbrella SARIF run, not an alert") and tests/intent-run.test.ts ("is one line in the text report"), and
tests/intent-prepare.test.ts ("is a skip naming the reason, not a failure")
and tests/intent-prepare.test.ts ("never runs git, so a shallow
checkout cannot turn a missing spec into a failure"). The waiver half is
pinned at tests/intent-prepare.test.ts ("is a skip whose reason is the waiver, not a missing spec") and tests/intent-prepare.test.ts ("still loses to a frozen contract the repository has of its own") (the reason is the
waiver, and a frozen native contract still outranks it) and
tests/intent-run.test.ts ("reports the gate as skipped for the waiver, and never moves the exit code"), tests/intent-run.test.ts ("is a notification in the umbrella SARIF run under its own id, not a result") and tests/intent-run.test.ts ("is one line in the text report, and is named as a waiver on the clean summary line") (the reason reaching the run
result, the SARIF notification under its own id, and the skipped line plus
the summary clause, which asserts the summary does NOT say "Nothing to
check against"). The verdict is pinned separately at
tests/intent-run.test.ts ("says the spec was waived in the verdict, rather than asking for a spec"), with an INTENT-ONLY policy, because that is
the only shape that reaches it: the shared policy declared earlier in that file puts a
second, clean gate beside the waived one, so its run has a `GateOutcome` and never takes the
empty-gates branch. An intent-only policy is not a corner case, it is what
`--gate intent` produces.

## The change set is the umbrella's own, and each flag is a decision

The umbrella computes what the branch changed, because `--base` inside the
gate resolves git relative to `--project`, which may be a temporary
directory with no repository in it (`changedPathsSince` in
src/intent-base.ts). The one exception is a native contract on
intent-guard 1.8.1 or later, whose project IS the repository: that gate is
handed its own `--base` instead of `--paths` (see "Where the tool refuses
rather than guesses").

`--ignore-submodules=none`, so a moved submodule pointer is listed even
where `ignore = all` in .gitmodules or diff.ignoreSubmodules in git config
would hide it. Pinned by tests/intent-base.test.ts ("is listed even when
.gitmodules says ignore = all").

Three more flags, each one a decision. `-c core.quotePath=false` is passed
beside `-z`. Under `-z` git does not C-quote, so removing
`core.quotePath=false` would not turn the unquoted-path test red.
`--no-renames`, so a
rename lists BOTH its old and its new path, since moving a file out of a
protected directory still has to block and cannot if only the destination
is listed. And the three-dot range, which asks what the branch changed
since it forked rather than how it differs from the base branch right now.
A two-dot diff attributes every commit that landed on the base branch
after this branch forked to this branch, so somebody else's merge breaches
this pull request's change budget.

Output is NUL-separated (`-z`) and split on NUL and NOTHING else (src/intent-base.ts#changedPathsSince).
Trimming each line was corrupting a filename with leading or trailing
whitespace into a different filename, which is worse than refusing it: the
gate would then check a path that does not exist and never check the one
that changed.

A prepared run replaces `--staged` entirely rather than adding to it
(src/gate-runner.ts#gateArgs), because the two path sources are ADDITIVE in
the gate, so leaving `--staged` on would silently widen a pull request's
change set with whatever happens to be in the index of the machine running
it. `--paths` is passed even when the branch changed nothing, so the empty
set is stated rather than left for the gate to fill in from the index.

`GITHUB_BASE_REF` is a branch name and not a ref anything local can
resolve, so it is prefixed with `origin/`; Actions defines it and leaves
it EMPTY outside a pull request, so an empty value has to mean "no pull
request" rather than "origin/", which would fail every push build closed
(src/intent-base.ts#resolveBaseRef). The branch name comes from `GITHUB_HEAD_REF`
first, because a pull request build is on a detached head and git answers
"HEAD" there, matching no spec at all (`currentBranch`, src/intent-base.ts#currentBranch).

The environment is INJECTED into `runAll` and defaults to EMPTY rather
than to `process.env` (src/run.ts#RunOptions for why, src/run.ts#runAll for the
default itself). Without that, running this package's own suite inside a
pull request build would put every gate into the pull-request flow,
because Actions sets `GITHUB_BASE_REF` for the whole job.

Pinned by tests/intent-base.test.ts ("takes --base when it is given"), tests/intent-base.test.ts ("defaults to origin/<GITHUB_BASE_REF> in a pull request build"), tests/intent-base.test.ts ("lets --base win over GITHUB_BASE_REF"), tests/intent-base.test.ts ("resolves to nothing when neither is present, which is the v0.1 run") and tests/intent-base.test.ts ("ignores an empty GITHUB_BASE_REF, which is what a push build sets"), tests/intent-base.test.ts ("lists what the branch changed and not what landed on the base afterwards"), tests/intent-base.test.ts ("lists both sides of a rename, because a move out of a protected path still counts"), tests/intent-base.test.ts ("lists an unquoted path for a file name that git would otherwise escape") and tests/intent-base.test.ts ("keeps a space in the middle of a path, which is an ordinary filename"); and
tests/intent-run.test.ts ("hands the gate the branch diff rather than the index") (the branch diff rather than the index), tests/intent-run.test.ts ("takes the base ref from the pull request environment when no --base was given")
(the base taken from the pull request environment), tests/intent-run.test.ts ("is never read unless the caller passes it in") and tests/intent-run.test.ts ("leaves the intent gate exactly as v0.1 ran it").

## Reporting: a statement about coverage is a notification, a statement that something went wrong is a result

This is the discriminator, and it is written here because it has now been
taken four times and should decide the fifth case itself.

A statement about HOW MUCH OF THE POLICY A RUN COVERED is a NOTIFICATION.
It is true of the configuration rather than of this change, identical on
every run until somebody edits the policy file, and on the adoption ramp
deliberately true for weeks. A permanent alert is a dismissed alert, and
it teaches the reader to dismiss the next one. Six cases live here:
`conductor/gate-deferred` (src/output-sarif.ts#deferredNotifications),
`conductor/gate-excluded` (src/output-sarif.ts#excludedNotifications),
`conductor/nothing-to-scan` (`nothingToScanNotifications`, pinned by "moves
nothing-to-scan out of results, with the gate named and the sentence unchanged"
in tests/output-sarif.test.ts), the per-product
skipped advisory, whose id is the product and the skip reason and so is
either `no-contract` or `contract-waived` (src/output-sarif.ts#skippedNotifications),
`conductor/gate-not-enforced` (src/output-sarif.ts#unenforcedNotifications), and
`intent-guard/legacy-state-dir` (src/output-sarif.ts#legacyStateDirNotifications), all of them
collected at src/output-sarif.ts#renderSarif and written into
`invocations[0].toolExecutionNotifications` on the umbrella's run
(src/output-sarif.ts#makeRun and src/output-sarif.ts#renderSarif). As results they were
fingerprint-less note alerts that reappeared on every run, so a repository
on the adoption ramp accrued permanent alerts about this tool's own
configuration.

A statement that SOMETHING WENT WRONG is a RESULT. It is about this run,
it goes away when somebody fixes it, and a reviewer of this change is the
person who should see it. `conductor/gate-missing`,
`conductor/gate-failed` and `conductor/gate-output-unparseable` stay
results, because a gate that could not run means a class of problem went
unlooked-for on this change. So do the umbrella's own normalization
diagnostics (src/output-sarif.ts#diagnosticFindings), because a disagreement between
the umbrella's report and the gate's own verdict is a defect in this run
rather than a property of anybody's configuration.

The text report answers the same question the same way, and the two must
keep agreeing. `isFullyClean` (src/output-text.ts#isFullyClean) forces the full
report when the umbrella has a diagnostic and does NOT force it for a
gate's own note, for exactly this reason: the standing note that pnpm
lockfiles do not record install-script metadata is a permanent property of
that file format, true on every run forever.

The notification descriptor id keeps the id the statement was filed under
when it was a result, so a consumer that had rules for these still
recognises them, and the descriptors are declared beside the rules so the
reference resolves rather than dangling (src/output-sarif.ts#toNotification,
declared in src/output-sarif.ts#notificationDeclarations and attached in
src/output-sarif.ts#makeRun). Level is always `note`; a
notification arriving as a warning would push these straight back into
the alert list they were moved out of.

Pinned by tests/output-sarif.test.ts ("moves gate-deferred out of results") (gate-deferred moved out of
results and into the notifications), tests/output-sarif.test.ts ("records a gate --gate excluded as a notification, beside the deferred ones") (gate-excluded, the same way),
tests/output-sarif.test.ts ("says nothing about exclusion when there was no --gate") (nothing said about exclusion when there was no `--gate`), tests/output-sarif.test.ts ("moves gate-not-enforced out of results")
(gate-not-enforced), tests/output-sarif.test.ts ("moves the no-contract advisory out of results, keeping the gate own namespace") (the no-contract advisory, keeping the GATE'S
own namespace on its descriptor id), tests/output-sarif.test.ts ("sends the no-contract advisory at note level, like every other notification") (that advisory at note level),
tests/output-sarif.test.ts ("keeps the message text unchanged in the move") (the message text unchanged in the move), tests/output-sarif.test.ts ("keeps gate-missing a result, because a gate that could not run is an alert") and tests/output-sarif.test.ts ("keeps gate-failed a result, for the same reason") (gate-missing
and gate-failed staying results, in both directions), tests/output-sarif.test.ts ("writes notification objects SARIF 2.1.0 can read") (the
notification objects are shaped as SARIF 2.1.0 wants, every level is
`note`, and the descriptor ids are declared on the driver), tests/output-sarif.test.ts ("carries the umbrella own diagnostics as note-level results") (a
normalization diagnostic as a note-level result carrying blocking: false
and, since 0.3.0, the policy file as its location rather than none at all)
and tests/output-sarif.test.ts ("names the gate a diagnostic came from, since the run it lands in is not that gate") (naming the gate it came from). The remaining
result id, `conductor/gate-output-unparseable`, is pinned end to end by
tests/cli.test.ts ("reports a drifted gate output as exit 2 with no stack frames"), which runs the CLI over a gate whose output has
drifted and finds that id among the umbrella run's RESULTS.

In the text report, pinned by tests/output-text.test.ts ("prints the full report even though nothing blocked and nothing broke") and tests/output-text.test.ts ("is not counted among the notes on a summary line, because there is none") (an
umbrella diagnostic forces the full report and is not counted as a note)
and tests/output-text.test.ts ("counts the gate own notes rather than hiding them or printing them all"), which is the other half and was uncited here: two of a gate's
OWN notes leave the run clean, are counted rather than printed, and do
not force the full report.

A naming disagreement used to live here, and the shape of it is worth
keeping even though it is gone. Two source comments and the README all
named this diagnostic `conductor/blocking-mismatch`, and nothing had ever
emitted that string; the codes the code emits are
`conductor/blocking-count-mismatch` and
`conductor/blocking-threshold-unknown` (src/normalize.ts#BLOCKING_MISMATCH and src/normalize.ts#THRESHOLD_UNKNOWN). Worse,
two tests built fixtures using the phantom name and then looked for what
they had just constructed, so the phantom had a green test beside it.
The phantom is now gone from the code, the README and the fixtures, and
BOTH codes are pinned at the normalizer, which is the only place either
is minted: tests/normalize.test.ts ("records a diagnostic rather than overruling the gate when the counts disagree") drives the count-mismatch branch by
tampering with the gate's reported count, and tests/normalize.test.ts ("records a diagnostic rather than guessing when the gate reported no threshold")
drives the `threshold === null` branch (src/normalize.ts#reconcileBlocking) by
deleting `run.failOn`, asserting the emitted code and that nothing is
left marked blocking.

A sixth notification joined the five above after this section was written,
and it differs from all five in provenance rather than in kind. intent-guard
1.7.0 added its own advance notice that a frozen contract's
`protected_paths` or `allowed_paths` carries an entry no git path can ever
match, sent as strings on a `warnings` array in its own check JSON, and
says the shape will become a blocking reason in 2.0.0. The other five
notifications above are synthesized by conductor itself from a gate-state
fact it observed (deferred, excluded, skipped, unenforced, legacy state
dir); this one is a sentence intent-guard sends verbatim, so it is read by
`readIntentWarnings` (src/normalize.ts#readIntentWarnings) into a run-level diagnostic
namespaced `intent-guard/warning` (the constant at src/normalize.ts#INTENT_WARNING,
attached to `run.diagnostics` at src/normalize.ts#normalizeIntentGuard) rather than into the
umbrella's own top-level `diagnostics` field, which stays reserved for
conductor's five fixed ids and never a gate's own statement. Reading it is
tolerant on purpose, unlike everything else this normalizer validates:
absent on intent-guard 1.6.0 and earlier, and ignored rather than thrown on
a non-array or an array holding a non-string entry, because this is
reporting and a malformed shape must never turn into a could-not-run for
the gate.

`intentWarningNotifications` (src/output-sarif.ts#intentWarningNotifications) reads that
diagnostic back out of each gate's `run.diagnostics`, filtered to the
`intent-guard/warning` code so a future run-level diagnostic on some other
gate does not silently start appearing here too, and folds each one into
the same notifications array the five above already share
(src/output-sarif.ts#renderSarif). It never gains a severity, a fingerprint, or a
place in the exit code: `composeExitCode` (src/exit-codes.ts#composeExitCode) reads
only `enforce`, `couldNotRun`, `exitBlocks` and `hasBlockingFinding`, which
src/run.ts#runAll derives from the gate's exit code, couldNotRun and
findings (src/exit-codes.ts#gateExitBlocks); `run.diagnostics` feeds none
of them, so this diagnostic never touches the exit code in either
direction.

Pinned by tests/normalize.test.ts's "intent-guard 1.7.0 warnings" describe
block (each warning string becomes a run-level note and never a finding,
an intent-guard old enough to have never sent `warnings` stays silent, and
a malformed value is ignored without throwing a could-not-run) and
tests/output-sarif.test.ts's "intent-guard's own 1.7.0 advance-notice
warnings" describe block (moved out of results and into notifications
while keeping the gate's own namespace, sent at note level with the
message text unchanged, and silent when the gate sent no warnings).
The exit-code assertion is a different test, tests/output-sarif.test.ts ("leaves the exit code alone in every one of those cases"), and it sits before that describe.

The intent-spec header line is one of four fixed strings and carries no
repository text; the Action copies it only on a whole-line match in the
report's head block, which it reads from line 3 and leaves at the first line
that is not one of its closed shapes (see "The head block" below; before
that block existed it read lines 3 and 4). The strings are `INTENT_SPEC_LINES` (src/output-text.ts#INTENT_SPEC_LINES),
printed after the present-on-base line, at most one, in the precedence
ambiguous, none-changed, winner-changed, weak; the Action matches each
line whole (action.yml#runs.steps.gates). Pinned by
tests/action.test.ts ("copies an intent-spec line from line 3 or 4 to the
step summary, whole lines only") and tests/intent-run.test.ts ("prints the
changed-winner line, not the weak one, when the new winner is weak", and
"prints no character of the branch name beyond the shared words"). The weak
note is `intent-guard/spec-weak-match` and the tie is
`intent-guard/spec-ambiguous`, both notifications by the rule above: each
says how much of the intent policy this run's verdict covered.

## A family gate run from PATH in a repository with a node_modules/.bin says so

Resolution prefers the repository's own copy of a gate over a global one
(rule 1b in src/resolve.ts). When the repository has a `node_modules/.bin`
but no copy of a family gate in it, resolution falls through to `PATH`, and
the adoption dry runs found that an older global copy then ran with nothing
but the section header's "on path" to say so (issue 185). The run now says
so: the `conductor/path-fallback` note (`pathFallbackOf`,
src/resolve.ts#pathFallbackOf), carried on the outcome as `pathFallback`
(src/gate-runner.ts#runGate, and for the intent gate's early version check
src/gate-runner.ts#expectedVersionBeforePreparation).

It is owed only when the gate was found on `PATH`, the run is not a
pull-request run (there `node_modules/.bin` is not a location at all and
`conductor/node-modules-skipped` speaks), the product is a family gate
(gitleaks and osv-scanner are never installed there), and the repository
has a `node_modules/.bin` directory (with none, a global copy is the only
copy there is, and a note on every run would be a standing alert). A policy
`command:` is never a fallback. Each condition is pinned in
tests/path-fallback.test.ts ("pathFallbackOf: when the note is owed").

A NOTIFICATION, by the discriminator in "Reporting": nothing went wrong and
the gate ran; it says which build ran. One per gate in the SARIF log
(`pathFallbackNotifications`, src/output-sarif.ts#pathFallbackNotifications),
one note line under the gate's section header in the text report
(`pathFallbackLine`, src/output-text.ts#pathFallbackLine), one sentence in
the one-line report of a clean run (src/output-text.ts#summaryLine), and one
job log line (`pathFallbackLogLines`, src/output-text.ts#pathFallbackLogLines),
which is the only surface that prints the absolute path that ran. Every
other surface names `PATH` and the repository-relative place conductor
looked first, since it can be published.

REPORTING ONLY. Resolution is decided before the note is asked for, and
nothing that decides the exit code or the blocking count reads it:
tests/path-fallback.test.ts ("reports the fallback and keeps the exit code
and the blocking count"). Nothing it prints is above the count line or on a
gate line, so every head-block line, every gate line and every job log gate
line is byte for byte what it was, and the readers of an Action of 1.2.3
(tests/fixtures/action-v1.2.3/) and of this release write the same step
summary and comment lead with the note as without it:
tests/path-fallback.test.ts ("keeps every line down to the count line, and
every gate line, byte for byte") and tests/path-fallback.test.ts ("writes
the same step summary and the same comment lead with the note as without
it").

## The clean-run summary line, and what it may not swallow

A fully clean run prints one line rather than a screenful
(`summaryLine`, src/output-text.ts#summaryLine, reached at
src/output-text.ts#renderText, and NOT reached when the trust base was refused,
which is the one thing that outranks a clean run). Twelve lines of per-gate
detail on a commit
that found nothing is a cost paid on every commit, and it is what makes a
team switch a hook off.

The predicate is not simply the exit code (`isFullyClean`,
src/output-text.ts#isFullyClean). Three extra conditions, and each one exists
because collapsing it would swallow the only report anybody sees. A gate
with `enforce: false` is left out of the composed code, so a run where
such a gate blocked or could not run still exits 0. An umbrella
diagnostic forces the full report. And a run where no gate ran at all is
not clean whatever the exit code says: "none is enabled", "every gate was
deferred" and "nothing had a contract to check" are three distinct states
with three distinct verdict sentences, and a summary line naming no gates
would be the exact confusion this family exists to prevent.

`isFullyClean` keeps reading the raw child exit (it is one of the two
allowlisted readers in "The exit code is composed"). A report-mode osv run
whose findings are all present-on-base exits 0 but is never fully clean:
its child exit is non-zero and it has findings, so the full report, the
present-on-base line and the verdict clause are always printed. Pinned by
tests/osv-output.test.ts ("never folds that run into the one-line clean
summary").

Pinned by tests/output-text.test.ts ("prints exactly one line"), tests/output-text.test.ts ("prints none of the per-gate detail") and tests/output-text.test.ts ("says how to see the detail") (one line, none of
the per-gate detail, and how to see the rest), tests/output-text.test.ts ("prints the full report under --verbose") (`--verbose` prints
the full report anyway), tests/output-text.test.ts ("prints it when an unenforced gate blocked, even though the run exits 0") (an unenforced gate that blocked forces the
full report even though the run exits 0), tests/output-text.test.ts ("prints it when a gate could not run, even though the run exits 0") (so does one that could not
run), tests/output-text.test.ts ("prints the full report even though nothing blocked and nothing broke") (so does an umbrella diagnostic) and tests/output-text.test.ts ("prints it when no gate ran at all, so the three empty-run verdicts survive") (a run where no gate
ran at all). The half that must NOT force it, a gate's own note, is
pinned at tests/output-text.test.ts ("counts the gate own notes rather than hiding them or printing them all").

What the one line still has to carry: which gates ran, which were deferred
to a later stage, which had nothing to check, which the command line left
out, which could not have blocked because they are unenforced, a count of
non-blocking findings, a count of the gates' own notes, and how to see the
rest. Pinned by tests/output-text.test.ts ("names the gates that ran"), tests/output-text.test.ts ("names a gate the stage filter deferred, on the same line"), tests/output-text.test.ts ("counts the gate own notes rather than hiding them or printing them all"), tests/output-text.test.ts ("names a gate that ran but could not have blocked anything"), tests/output-text.test.ts ("says how to see the detail"), tests/output-text.test.ts ("counts and names the gates that are not enforced") and tests/output-text.test.ts ("counts and names the gates the command line left out").

Three of those are suppression, and print as a count EVEN AT ZERO
(src/output-text.ts#summaryLine, for gates the command line left out, for
gates that are not enforced, and for the suppressed and ignored totals
summed across gates). This is the family rule dep-guard's stability
policy states: a gate that can be turned off, dropped by `--gate`, or a
finding count baselined away is the user's decision, and a clean line that
said nothing about it would let a repository whose gate had no vote read as
fully gated. The suppressed total always prints because it is always a
number the gate reported; the ignored total prints only when every gate
that ran reported one, because a gate that drops ignored files before its
own output has no count, and "0 ignored" there would state a fact no gate
stated. SARIF is unchanged: these stay coverage clauses on the text line
and the notification-versus-result rule below is untouched. Pinned by
tests/output-text.test.ts ("prints the not-enforced count even when it is zero") and tests/output-text.test.ts ("prints the excluded count even when it is zero"), tests/output-text.test.ts ("counts and names the gates that are not enforced") and tests/output-text.test.ts ("counts and names the gates the command line left out"), tests/output-text.test.ts ("sums the suppressed and ignored counts across gates, even at zero") and tests/output-text.test.ts ("adds the suppressed and ignored counts the gates reported"), and tests/output-text.test.ts ("drops the ignored total when a gate that ran reported no ignore count"). Zeroing any of the three counts turns its tests red.

A MATCH THE SECRETS GATE SKIPPED AS A PLACEHOLDER IS COUNTED ON THIS LINE
(audit 2026-12-08, L5; the clause shipped with vault-guard issue 276 and had
no claim here). vault-guard declines a match it takes for a placeholder
(a test credential, an example key) and says so only in its text output,
which the umbrella never sees: the gate is run for its JSON. The summary
line is all a pre-commit hook prints on a clean run, so without the clause
somebody whose test credential was skipped is told nothing was seen. The
count is read from the gate's own `run.placeholder_skips`
(src/normalize.ts#normalizeVaultGuard, a non-negative safe integer or
null), and the line gains
`secrets (vault-guard): N match(es) skipped as a placeholder, not reported; "vault-guard scan --verbose" lists the file and line of each.`
only when N is above zero (src/output-text.ts#placeholderSkips, printed in
src/output-text.ts#summaryLine). A gate older than 1.13.4 reports no count
and gets no clause, so no zero is stated for it. It is a count and never a
value: the umbrella is handed no skipped text. It changes nothing else: the
run is still exit 0, the token is still `pass`, and the report is still the
one line. Pinned by tests/readable-reports.test.ts ("says how many matches the secrets gate skipped as placeholders, still exit 0 and still one summary",
"says nothing at zero, and nothing for a gate that reports no count or one that is not a count" and
"reads the count as null from a gate older than 1.13.4, so no zero is stated for it"),
and its place in the SARIF details bag by tests/output-sarif.test.ts
("pins the full non-empty run.details bag a real gate publishes into SARIF, not only the two new facts (issue #72 fix round)").

`--verbose` is a command-line flag rather than a policy key
(`TextOptions`, src/output-text.ts#TextOptions), because the schema describes
what a repository gates on and how loud one developer's terminal is is
not that.

SARIF IS UNAFFECTED BY IT. `renderSarif` takes no verbosity argument at
all (src/output-sarif.ts#renderSarif), and the format branch in the CLI passes the
flag only to `renderText` (src/cli.ts#buildProgram). Pinned by
tests/cli.test.ts ("prints one line, not a screenful, when nothing was found"), tests/cli.test.ts ("prints the full report under --verbose") and tests/cli.test.ts ("leaves the SARIF log alone, with or without --verbose"), and by
tests/output-sarif.test.ts ("renders exactly the log it rendered before the summary line existed"), which asserts the log is byte for byte
what it was before the summary line existed, against a literal written
out by hand rather than against whatever the renderer currently produces.

## SARIF says only what it can support

One run per gate, in gate order. SARIF puts the tool name and version on
the run, so a single run cannot honestly describe three tools
(src/output-sarif.ts#renderSarif).

A gate that never ran gets NO run. The tempting alternative is an empty
run named for the missing product, which puts that tool's name on
something it never did. The umbrella's own findings about it go into a
final run whose driver is the umbrella, the only honest owner of a
statement about a tool that is not installed
(src/output-sarif.ts#renderSarif for the skip and src/output-sarif.ts#renderSarif for the run).

A GATE THAT RAN AND FAILED GETS ITS OWN RUN (issue 104, the 1.0 format
change), and that is a different thing from a gate that never ran. A gate
that exited 2 did run, so its run carries
`invocations[0].executionSuccessful: false` and a
`conductor/gate-did-not-complete` tool execution notification with the
could-not-run reason. Every gate run carries `executionSuccessful`, true
when the gate ran and its output was read. Which could-not-run reasons
mean the check was spawned is one table, total over the reasons
(src/output-sarif.ts#CHECK_RAN, read through
src/output-sarif.ts#gateCheckRan): gate-error, report-missing and
unparseable-output always; timed-out when the scan was the spawn stopped,
or the base check after a head scan that exited; lockfile-emptied and
lockfile-emptied-unverified when the head scan exited. Every other reason
(a missing binary or command, a spawn error, a refused program, a version
the umbrella would not run, a failed preparation, a shallow history) is a
gate that never ran, and gets no run. Pinned by
tests/output-sarif.test.ts ("gives a gate that ran and failed its own run, executionSuccessful false, with the reason"),
tests/output-sarif.test.ts ("gives an unparseable gate and one stopped mid-scan their own failed runs"),
tests/output-sarif.test.ts ("gives a gate that never ran no run at all") and
tests/output-sarif.test.ts ("decides the emptied-lockfile reasons by whether the head scan exited").

The umbrella's `conductor/gate-failed` result is unchanged by that, and it
is still the only place in the whole log that says what the gate itself
complained about: the gate's run carries the umbrella's reason, not the
child's output. That is why the finding carries the failing child's own stderr
(`normalizeFailedGate`, src/normalize.ts#normalizeFailedGate, fed from
src/gate-runner.ts#spawnAndRead). Before it did, a dogfood run against a
repository with an unparseable lockfile printed dep-guard naming the file
and the reason in the text report, and put "the gate exited 2, which it
uses for could not run" and nothing else in both `message.text` and
`properties.details.detail` of the log beside it. The stderr is trimmed,
capped at 2000 characters and truncated out loud rather than silently
(`summariseStderr`, src/normalize.ts#STDERR_CAP and src/normalize.ts#summariseStderr), and a gate that
failed silently keeps the
message it had. The fingerprint is unaffected, because it is computed over
the rule, the role and the product and never over the message.

`conductor/gate-output-unparseable` CARRIES IT TOO, for the same reason
and through the same helper (`normalizeUnparseableGate`,
src/normalize.ts#normalizeUnparseableGate, fed from src/gate-runner.ts#spawnAndRead and the
backstop in src/gate-runner.ts#runGate). That
result had the identical gap and one very live case: a gate refusing to
run at all exits 1 with no JSON and says why on stderr, which is exactly
what a state-directory conflict looks like from the umbrella's side.

`summariseStderr` is also what the intent gate's PREPARE-step failures
report with (`complaint`, src/intent-prepare.ts#complaint). That one
replaced a first-line
guess, and the replacement was a bug fix rather than a tidy-up: the
prepared project is written under the legacy directory name, so
intent-guard 1.3.0 prints its rename notice as line one of stderr on every
import-spec and every freeze there. Reporting line one therefore named the
rename notice as the reason the step failed and discarded the sentence
saying what was actually wrong, on every failure, on the version this
release exists to support.

Pinned by tests/run.test.ts ("reaches the umbrella finding, and not only the text report"), tests/run.test.ts ("caps a very long stderr and says out loud that it did"), tests/run.test.ts ("says nothing extra when the gate exited 2 with nothing on stderr"), tests/run.test.ts ("reaches gate-output-unparseable too, which is the same reader problem") (the unparseable carry) and
tests/run.test.ts ("leaves the fingerprint alone, so a reworded gate error is not a new alert"), by tests/output-sarif.test.ts ("puts the child's line in message.text, after the umbrella's own sentence"), tests/output-sarif.test.ts ("puts it in properties.details as its own field, beside the generic detail"), tests/output-sarif.test.ts ("leaves the result exactly as it was when the gate said nothing") and tests/output-sarif.test.ts ("is still a result at error level rather than a notification"), and by
tests/intent-prepare.test.ts ("keeps the gate's real error when a notice line comes before it") (the real error survives a notice line
ahead of it) and tests/intent-prepare.test.ts ("caps that stderr rather than putting an unbounded child dump in a log") (that stderr is capped too).

No invented version. A gate whose version could not be read gets no
`version` field rather than a placeholder (src/output-sarif.ts#makeRun).

`baselineState` is set only on osv results from a compared pull-request
run, `new` for introduced and `unchanged` for present-on-base, and never on
a run with no base comparison, where the umbrella has no baseline to
support it. A comparison that was unavailable for a lockfile yields `new`
for its results, matching the introduced label. It is read off the
finding's own `details.baseline`, which only the comparison sets
(`toResult`, src/output-sarif.ts). Pinned by tests/osv-output.test.ts
("marks SARIF results new and unchanged, and carries the comparison on the
run") and tests/osv-output.test.ts ("sets no baselineState and no
comparison details in SARIF").

`%SRCROOT%` is attached only to a path genuinely under the source root
(`placeArtifact`, src/output-sarif.ts#placeArtifact). An absolute path is
positive evidence the file is NOT under the root, since one of the gates
keeps a path absolute exactly when the file is outside the directory it
scanned; stripping the leading slash fabricates a source-root-relative
path pointing at a different file, or at none, and `%SRCROOT%` then
vouches for it. Those get a `file:` uri with no `uriBaseId`. A path still
carrying a `..` segment after normalizing NEVER BECOMES A URI, and the raw
path is kept in the properties bag under `unresolvablePaths` instead. The
normalizing is real rather than a prefix test, so `a/../../b` is caught
too.

Until 0.3.0 such a result had no physical location at all, and that had a
consequence nobody had measured: GitHub code scanning rejects the WHOLE
uploaded log with "locationFromSarifResult: expected at least one
location" as soon as one result has none, so a single location-less result
lost the entire report rather than one alert. Every main-branch run of a
sibling repository's guardrails job carried that annotation, and running
the umbrella against that checkout found the offender.

So every result now carries at least one location, and the fallback is a
real file rather than an invented one: the control file the result is a
statement about (`fallbackLocationFor`, src/output-sarif.ts#fallbackLocationFor, and
`withFallbackLocation`, src/output-sarif.ts#withFallbackLocation, applied in `toResult`
at src/output-sarif.ts#toResult). That is the policy file for the umbrella's own
results and for the two gates whose control files the umbrella does not
read, and the frozen contract for the intent gate when the run recorded
which state directory it read. Nothing that already had a location is
touched, no region is invented, and an unresolvable path is still not
turned into a uri, so the two rules above are unchanged rather than
softened. A result that had only a LOGICAL location keeps it and gains the
physical one beside it, since the logical location is what a consumer
groups on.

Pinned by tests/output-sarif.test.ts ("gives every result in a log a non-empty locations array") (no result in a log built from
every subject shape has an empty locations array), tests/output-sarif.test.ts ("gives every location an artifact a consumer can resolve") (every location
resolves to an artifact uri), tests/output-sarif.test.ts ("falls back to the policy file, which is where the gate that produced the result is enabled") (the umbrella's own are filed against
the policy file), tests/output-sarif.test.ts ("uses the intent gate's own contract file when the run says which one it read") (the intent gate's against its contract), tests/output-sarif.test.ts ("keeps a logical location it already had and adds the physical one beside it") (a
logical location survives and gains a physical one) and tests/output-sarif.test.ts ("leaves a result that named a real file pointing at that file") (a result
that named a real file still points at that file). End to end against the
real gates by tests/dogfood.e2e.test.ts ("writes a SARIF log whose every result has a location").

No invented region. The secret gate and gitleaks both report a line and a
column (vault-guard at src/normalize.ts#normalizeVaultGuard, gitleaks `StartLine` at
src/normalize.ts#normalizeGitleaks, `StartColumn` in the same function). When `StartColumn` is
absent, normalizeGitleaks sets it to 1. gitleaks also carries `endColumn` when the
report has a usable `EndColumn` (src/normalize.ts#normalizeGitleaks, written into the
region at src/output-sarif.ts#locationsFor). vault-guard's JSON has no match
length, so that gate's region has no `endColumn` (src/normalize.ts#normalizeVaultGuard).

A gitleaks column below 1 never reaches a region (audit 2026-10-18 B1).
SARIF 2.1.0 gives `startColumn` and `endColumn` a minimum of 1, and
gitleaks 8.30.1 writes `"EndColumn": 0` on its private-key rule over a PEM
file, one of its commonest hits; until this fix (from about 2026-09-26)
that 0 went straight into the region, the file failed schema validation,
and github/codeql-action/upload-sarif, which the README recipe feeds,
refuses an invalid file. `StartLine` and `StartColumn` below 1, or not an
integer, become 1 (startLine has the same minimum). `EndColumn` is kept only when it is an integer, at least 1, at least the
start column, and the entry's `EndLine` is absent or equals its
`StartLine`: the subject has no end line, so a region built from it ends
on its start line and an end column from a later line would mark the
wrong span. Pinned by tests/normalize.test.ts ("drops the EndColumn 0 gitleaks writes on a private key (captured on a public repository)") over
tests/fixtures/gitleaks-8.30.1-private-key-endcolumn-zero.json,
tests/normalize.test.ts ("raises a StartColumn 0 to 1"),
tests/normalize.test.ts ("raises a StartLine below 1, or not an integer, to 1 (SARIF startLine has a minimum of 1)"),
tests/normalize.test.ts ("drops an end column before the start column on a single-line finding"),
tests/normalize.test.ts ("drops a negative or fractional end column") and
tests/normalize.test.ts ("drops the end column of a finding that spans lines, since the subject has no end line"),
and end to end in SARIF
by tests/output-sarif.test.ts ("writes a schema-valid region for the EndColumn 0 gitleaks reports on a private key (audit 2026-10-18 B1)").
That SARIF test asserts the region constraints directly, because no SARIF
schema is vendored here; the fixed output for the whole captured plug
report was validated once by hand against the 2.1.0 rtm.5 schema with
ajv (valid, 7 results; the 0.11.1 output for the same report was invalid
at region.endColumn). Mutations, each run: removing the `>= 1` and
`>= column` conditions on the end column turned 4 tests red (the capture,
the before-start case, the negative case and the SARIF test); removing the
`>= 1` floor on the start column turned "raises a StartColumn 0 to 1" red;
removing the floor on the start line turned the StartLine test red;
dropping the one-line condition turned the spans-lines test red.

The reason is narrower than this file used to state it, and the narrower
version is the useful one. That gate DOES know the match length: it
hashes it into its own fingerprint and puts an end column in its own
SARIF. What it omits is `matchLength` on the match object in the JSON
output, which is the one channel the umbrella reads. So the end of the
match is unknown FROM THIS CHANNEL rather than unknown to the product,
which makes it a fixable upstream ask (carry `matchLength` on the match)
rather than a permanent limitation of the finding. Until it is carried it
is not guessed, and the renderer already emits `endColumn` when the
envelope has one (src/output-sarif.ts#locationsFor), so the day the field
arrives the only change needed is in the normalizer.

`partialFingerprints` carries each product's own fingerprint unhashed,
under a key naming the product and a version
(src/output-sarif.ts#fingerprintKey and src/output-sarif.ts#toResult). Hashing it together with
anything would mint a second identity for every finding, one that moves
when the first does not, and every alert would resurface on the next scan.
The key is versioned so a future change to a product's fingerprint inputs
ships as a `/v2` and a consumer can tell the two apart rather than
silently comparing hashes of different things.

`properties.blocking` is the gate's decision as reconciled in
src/normalize.ts and is never recomputed in the renderer
(src/output-sarif.ts#toResult). A second copy of the gate living in the
renderer would drift silently.

`executionSuccessful` is written whenever any run is written, the
umbrella's and every gate's, in both directions (`Invocation`, src/output-sarif.ts#Invocation, emitted
unconditionally at src/output-sarif.ts#makeRun and computed at
src/output-sarif.ts#renderSarif). Emitting it alongside the notifications made
the field present when the answer was true and absent when it was false,
which is the one direction that matters.

Enforcement is recorded in two places and neither is redundant:
`properties.enforced` on the gate's own run, emitted for enforced gates
too so an absent property never has to be read as either answer
(src/output-sarif.ts#renderSarif), and a notification in the umbrella's run,
which is the only place left to say it for a gate that never ran and
so has no run of its own (src/output-sarif.ts#unenforcedNotifications). What is
deliberately not done is touching the results: a critical finding stays
critical and `blocking` stays whatever the gate decided, because writing
this repository's policy about its own exit code into the field a
code-scanning UI uses to describe a finding would make the finding lie
about what the gate found.

Pinned, claim by claim rather than by a block of numbers, because the
previous list here carried about ten citations that pinned envelope facts
this section never claims and two that belong to the reporting section
above:

- One run per gate, in gate order, with each driver's name and version
  from that gate: tests/output-sarif.test.ts ("emits one run per gate, in gate order") and tests/output-sarif.test.ts ("takes each run tool name and version from that gate, not from the umbrella").
- A gate that never ran gets no run: tests/output-sarif.test.ts ("go in a run of their own rather than under a gate that never ran"),
  tests/output-sarif.test.ts ("keeps saying a gate is unenforced when it could not run and so has no run of its own") (which also asserts the gate-missing result is still there), tests/output-sarif.test.ts ("records a stage-deferred gate as a notification in the umbrella run, with no run of its own")
  (a deferred gate), tests/output-sarif.test.ts ("emits no umbrella run at all when nothing was deferred and nothing went wrong") (no umbrella run when there is nothing to say)
  and tests/output-sarif.test.ts ("still emits a gate run for a gate that ran and found nothing") (a gate that ran and found nothing still gets one).
- No invented version: tests/output-sarif.test.ts ("omits the driver version rather than substituting the umbrella own").
- `%SRCROOT%` placement: tests/output-sarif.test.ts ("normalizes backslashes and a leading dot-slash to a relative reference") (backslashes and
  a leading dot-slash), tests/output-sarif.test.ts ("does not put %SRCROOT% on an absolute path, since that path is not under it") (an absolute path, posix and Windows, gets a
  `file:` uri and no `uriBaseId`), tests/output-sarif.test.ts ("drops the physical location for a path that escapes the source root") (an escaping path never becomes a
  uri, is kept in `unresolvablePaths`, and the result falls back to the
  policy file), tests/output-sarif.test.ts ("catches a .. that only escapes after the segments cancel out") (one that escapes only after the segments cancel),
  tests/output-sarif.test.ts ("resolves an inner .. that stays inside the root") (an inner `..` that stays inside), and tests/output-sarif.test.ts ("drops the region of a secret finding whose file escapes the root") (a secret finding whose
  file escapes loses its REGION, which is the half that would otherwise
  annotate a line of the wrong file). `placeArtifact` is also exercised
  directly, one rule at a time, at tests/output-sarif.test.ts (describe block "placing one path in a SARIF log").
- No invented region: tests/output-sarif.test.ts ("gives a secret finding a region, with the 1-based column the envelope holds") (a real position
  becomes a region with the 1-based column), tests/output-sarif.test.ts ("never emits a region for a finding with no known line") (no `startLine` anywhere
  for a finding with no known line), tests/output-sarif.test.ts ("emits one location per path for a path-list finding, with no region") (a path list gets one location
  each and no region) and tests/output-sarif.test.ts ("gives a drift finding a logical contract location, and the control file beside it") (a drift finding gets a logical location,
  with the control file beside it and still no region). The absent
  `endColumn` is pinned at the normalizer,
  tests/normalize.test.ts ("never invents an end column, because the JSON output has no match length").
- `partialFingerprints`: tests/output-sarif.test.ts ("keys partialFingerprints by product and carries the value unhashed") (keyed by product,
  value unhashed), tests/output-sarif.test.ts ("records fingerprint stability next to the fingerprint rather than hiding it") (stability recorded beside it), tests/output-sarif.test.ts ("omits partialFingerprints entirely when the product mints none") (omitted
  entirely when the product mints none) and tests/output-sarif.test.ts ("names the product and a version, so a later change to the inputs ships as v2") (the `/v1` key).
- `properties.blocking` never recomputed: tests/output-sarif.test.ts ("does not recompute blocking from the severity ladder"),
  which is the discriminating fixture and the one that matters. Every
  other fixture in that file has blocking agreeing with severity, so a
  renderer that derived blocking from the level would pass all of them;
  this one renders a BLOCKING finding at note level and asserts both. The
  wholesale properties assertion at tests/output-sarif.test.ts ("carries blocking, severity, severityIsDerived and the verbatim details bag") cannot
  stand for this claim on its own, which is exactly the gap that let the
  regression through before 622 was written.
- `executionSuccessful` in both directions: tests/output-sarif.test.ts ("says the analysis did not complete, with no notification to hang it on")
  (false, with no notification to hang it on, which is the case that
  produced no invocation at all before), tests/output-sarif.test.ts ("says the analysis completed when every gate ran") (true when every gate ran),
  tests/output-sarif.test.ts ("says the run did not succeed when a gate could not run") (false for a gate that could not run) and tests/output-sarif.test.ts ("gives a gate that never ran no run, and a gate that ran an invocation of its own") (a gate's run
  carries its own invocation), and tests/output-sarif.test.ts ("leaves the umbrella run unchanged: gate-failed and gate-missing stay results, and it is false")
  (the umbrella's run is false beside a gate's own failed run).
- Enforcement recorded twice, results untouched:
  tests/output-sarif.test.ts ("marks the gate own run as unenforced, and an enforced one as enforced") (present on both an enforced and an
  unenforced run), tests/output-sarif.test.ts ("records which stage the gate ran at, beside whether it was enforced") (the stage beside it), tests/output-sarif.test.ts ("also names an unenforced gate in the umbrella run, where a gate with no run still fits") (the notification),
  tests/output-sarif.test.ts ("keeps saying a gate is unenforced when it could not run and so has no run of its own") (still said for a gate with no run of its own), tests/output-sarif.test.ts ("keeps an unenforced gate results at their own level rather than downgrading them") (an unenforced
  gate's results keep their own level) and tests/output-sarif.test.ts ("keeps a gate that could not run an error-level result even when it is not enforced") (a gate that could not run
  keeps an error-level, critical result).

## Blocking is reconstructed, checked against the gate, and the gate wins

Neither dep-guard nor vault-guard marks findings individually. Each
reports the threshold it used and a count of findings at or above it. So
the per-finding flag is RECONSTRUCTED from that threshold on that gate's
own ladder and then CHECKED against that count
(`reconcileBlocking`, src/normalize.ts#reconcileBlocking).

When the two disagree, every flag drops to false and a diagnostic says
why. The umbrella reporting "blocking" about a finding the tool that
blocks commits disagrees with is the failure the rule exists to prevent.
For every gate but one, nothing about the composed exit code depends on
this field; it comes from the child's own exit code. The exception is the
vulnerabilities gate on a compared pull-request run under
`present-on-base: report`, where `gateExitBlocks` reads the present-on-base
labels, conditions (a) to (f) in the osv design, and a non-zero exit with
every parsed finding present-on-base and no licence or deprecation output
does not block.

`run.blocking_matches` is the COUNT of findings at or above the threshold,
not the threshold. The threshold is `run.fail_on` for the secret gate
(src/normalize.ts#normalizeVaultGuard) and `run.failOn` for the dependency gate
(src/normalize.ts#normalizeDepGuard). The secret gate's own documentation says an
integrator gating a build must read `blocking_matches` and that
`summary.secrets` ignores the threshold. A sibling tool in this family
read the summary, and that is the bug not to copy. src/normalize.ts#normalizeDepGuard
is dep-guard's severity identity, not this read.

The intent gate is different in kind and is handled separately: it has no
threshold, so a budget violation is blocking because the gate raises one
reason per violation and blocks on having any reason at all, and a drift
finding is blocking exactly when the OVERALL action blocks, since the gate
raises one reason for the score and none per finding
(src/normalize.ts#normalizeIntentGuard for the budget half and src/normalize.ts#normalizeIntentGuard for the drift
half).

THE VERDICT HAS A CLAUSE FOR THE STATE THIS RULE PRODUCES, and it was
added after this file was first written. Both branches of
`reconcileBlocking` drop every flag to false while the gate's own non-zero
exit code still stands, and `composeExitCode` returns 1 for a non-zero
gate exit code OR a blocking finding. So a run can exit 1 with nothing on
screen marked blocking, and "verdict: exit 1, 0 blocking finding(s)"
contradicts the number printed beside it on the one line somebody reads
when they read nothing else. That branch instead names the enforced gates
that exited non-zero and says the umbrella could not reconcile a blocking
count with what they reported (src/output-text.ts#verdictForRun).

Pinned by tests/output-text.test.ts ("does not print a blocking count when the threshold was never reported") and tests/output-text.test.ts ("does not print a blocking count when the gate own count and the umbrella count disagree"), one for each branch of
`reconcileBlocking`, both of which assert the precondition first (the
normalizer marked nothing blocking and raised exactly one diagnostic) and
then that the verdict carries no "0 blocking finding(s)" and does say
which gate exited non-zero. The unenforced aside survives on that verdict
too, tests/output-text.test.ts ("keeps the unenforced aside on that verdict").

Pinned by tests/normalize.test.ts ("agrees with the count the gate itself reported blocking"), tests/normalize.test.ts ("records a diagnostic rather than overruling the gate when the counts disagree"), tests/normalize.test.ts ("records a diagnostic rather than guessing when the gate reported no threshold"), tests/normalize.test.ts ("gates on run.blocking_matches, not on summary.secrets"), tests/normalize.test.ts ("blocks on every violation, because the gate itself raises a reason for each"), tests/normalize.test.ts ("does not block on a drift finding whose overall action is not blocking") and tests/normalize.test.ts ("never lets a blocked gate report zero blocking findings").

## An advisory-capped constraint finding is never blocking, whatever the run does (issue #34)

The rule above is "a drift finding is blocking exactly when the OVERALL
action blocks", and intent-guard 1.6.0 broke its premise. A constraint
whose `source` is a prose rules file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`,
cursor rules) is capped at advisory by intent-guard itself: a strong match
is still reported, but it never raises `constraint_violation`,
`criticalViolated`, or the gate's own exit code. Before this fix, every
drift finding inherited `driftBlocks` regardless, so a run that blocked for
an unrelated reason (scope creep, say) rendered the capped finding as
blocking too, in both the text report and SARIF's `properties.blocking`.

There is no field to key on. `finding_details[]` carries `strength: "strong"`
for a capped prose match exactly the same as an uncapped one, and the
constraint's `source` is never carried onto the finding at all
(confirmed by grepping intent-guard's packages/core/src for `advisory`,
`source`, and `prose`, and by running the built 1.7.0 `check` command
against a throwaway repository with a frozen contract; see
tests/fixtures/README.md, "intent-guard 1.7.0 (advisory-capped constraint
findings, issue #34)" section). The only surviving signal is the literal
`"advisory "` prefix intent-guard's own drift.ts puts on the message for
this one case.

Matched anyway (the `ADVISORY_CONSTRAINT_PREFIX` constant just above
`normalizeIntentGuard`, src/normalize.ts). A `constraint_violation` finding
whose message starts with that exact, case-sensitive prefix is never
blocking and is downgraded to `low` severity regardless of `drift.action`
(inside `normalizeIntentGuard`'s drift-finding loop, src/normalize.ts);
every other drift finding, including an uncapped `constraint_violation` in
the same run, is unaffected. An intent-guard JSON from before 1.6.0 never
has the prefix, so this never fires against it.

**THIS IS NOT A SAFETY NET, and the earlier version of this entry
overstated it.** Unlike the gate-state reason prefixes elsewhere in this
file, which ARE pinned against the literal upstream strings in a test that
enumerates them, nothing here tests against a live intent-guard binary.
`tests/fixtures/intent-guard-1.7.0-check-advisory-capped.json` is a static
capture, taken once; a future intent-guard release that rewords the
`"advisory "` prefix, or replaces it with a field, changes nothing this
repository would notice on its own. The cap detection would simply stop
matching, silently: no test would fail, no CI signal would fire, and a
capped finding would go back to rendering as blocking exactly as it did
before this fix, with no warning anywhere in the report. This is the
reason to prefer an upstream fix over this one: filed as intent-guard #114
(https://github.com/vaultcompasshq/intent-guard/issues/114), asking for a
machine-readable per-finding field so conductor can stop keying on message
text. Until that lands, this repository's only defense against upstream
drift is a human noticing a capped finding rendering as blocking again and
re-reading this entry.

This changes only the per-finding `blocking` flag and its severity, in the
text report and in SARIF's `properties.blocking`. Nothing about the
composed exit code depends on it, for the same reason as the rule above:
that comes from intent-guard's own exit code, never recomputed here.

Pinned by tests/normalize.test.ts (describe block "intent-guard
advisory-capped constraint findings (issue 34)"): the capped finding is
never blocking and its severity is `low` even though `drift.action` is
`soft_block`, the uncapped `scope_creep` finding in the same run stays
blocking at `high`, and an older fixture with no `"advisory "` prefix keeps
its previous severity and blocking. A second, sibling test (using
`intent-guard-1.7.0-check-uncapped-constraint-blocking.json`, the same
reproduction with the constraint's `source` changed to `user-stated`) pins
that an UNCAPPED `constraint_violation` finding specifically, not only an
unrelated `scope_creep` finding, stays blocking in a run that blocks -- the
gap an earlier review round named, since every other uncapped case tested
here happened to be `scope_creep`. A third describe block
("the advisory-cap match is case-sensitive and anchored to the start of
the message") constructs two finding shapes intent-guard itself would never
produce -- `"advisory "` appearing mid-message rather than as a prefix, and
a capitalised `"Advisory "` -- and asserts both stay blocking, which is
what makes the match `startsWith` rather than `includes` or
case-insensitive a tested fact rather than an unverified claim in a
comment. Pinned in rendering by tests/output-sarif.test.ts ("an
advisory-capped constraint finding in SARIF (issue #34)": `properties.blocking`
false and `note` level for the capped finding, `properties.blocking` true
and `error` level for the uncapped one) and tests/output-text.test.ts ("an
advisory-capped constraint finding in the text report (issue #34)": the
capped finding's line reads `report`, not `BLOCKING`).

## Nothing invents a position, a fingerprint, or a severity

Severity is carried by identity where the product's ladder is the shared
one and `severityIsDerived` is false; it is the umbrella's own invention
for the intent gate, which has no per-finding severity at all, and
`severityIsDerived` is true there for every finding
(src/envelope.ts; identity at src/normalize.ts#normalizeDepGuard; the
umbrella's own two ladders for the intent gate at src/normalize.ts#BUDGET_SEVERITY and src/normalize.ts#DRIFT_SEVERITY,
marked derived at src/normalize.ts#normalizeIntentGuard). An unrecognised level
from the secret gate lands on `info` and is marked derived, so a
downstream consumer never sees a level outside the union
(src/normalize.ts#normalizeVaultGuard). The text report marks a derived severity with
a trailing asterisk and explains the asterisk only when one is on screen
(src/output-text.ts#findingLines and src/output-text.ts#renderText).

Fingerprints are carried verbatim and namespaced by product; nothing is
hashed together with anything else, because a new digest would match no
existing baseline file and would silently invalidate every one in the wild
(src/envelope.ts). `stability` records what the value is actually
worth: `stable` survives edits elsewhere in the file, `positional` does
not, `none` means there is no id to keep. Where a product mints no
fingerprint, the field is null and no `partialFingerprints` object is
emitted, rather than an invented id no baseline anywhere contains
(src/normalize.ts#normalizeIntentGuard).

The umbrella's OWN findings are the one thing it fingerprints, and the
digest is over the rule, the role and the product and deliberately NOT
over the message (src/normalize.ts#gateProblem), so a repeat run is the same
alert rather than a new one every commit and a reworded detail is not a
new problem. Pinned by tests/normalize.test.ts ("fingerprints deterministically so a repeat run is the same alert"), which asserts two
calls with the same role and product agree and that a different role and
product does not.

`subject` is a union rather than a lowest common denominator
(src/envelope.ts#Subject). Flattening a package, a byte position, a path set
and a contract into file-and-line would mean inventing a line number, and
an invented line number is indistinguishable from a real one once it
reaches a code-scanning UI.

The secret gate's 0-based column becomes 1-based in the envelope, and the
gate's own number is kept in the details bag under a key that names its
base (`columnZeroBased`), because calling it `column` put it next to a
1-based SARIF `startColumn` in the same result where it read as an
off-by-one in this tool (src/normalize.ts#normalizeVaultGuard for the key; the
conversion to 1-based is in src/output-sarif.ts).

Pinned by tests/normalize.test.ts ("carries the severity through by identity and says it was not derived") (severity by identity, not derived),
tests/normalize.test.ts ("derives a severity it does not recognise rather than passing an unknown level through") (an unrecognised level lands on info AND is marked derived), tests/normalize.test.ts ("makes the subject a package, never a fabricated file position") (a
package subject rather than a fabricated file position), tests/normalize.test.ts ("makes the subject a path list rather than inventing a line number") (a path list
rather than an invented line number), tests/normalize.test.ts ("carries the gate fingerprint verbatim and calls it stable"), tests/normalize.test.ts ("marks the fingerprint positional rather than stable") and tests/normalize.test.ts ("carries the budget fingerprint verbatim and calls it stable") (the three
fingerprint stabilities carried verbatim), tests/normalize.test.ts ("converts the 0-based JSON column to a 1-based envelope column") and tests/normalize.test.ts ("names the raw column by its base, since the bag carries the gate own units") (the 1-based
subject column and the 0-based one kept under its own key, with the bag
asserted NOT to carry a plain `column`), tests/normalize.test.ts ("never invents an end column, because the JSON output has no match length") (no `endColumn`), tests/normalize.test.ts ("derives the severity from the budget action and says so") (the
intent gate's derived severity and that every one of its findings says
so) and tests/normalize.test.ts ("fingerprints deterministically so a repeat run is the same alert") (the umbrella's own deterministic fingerprint).

## No stack trace reaches a terminal or a report

An error's message, never its stack (`messageOf`,
src/gate-runner.ts#messageOf; src/normalize.ts#normalizeUnparseableGate; src/cli.ts#fail
and src/cli.ts#buildProgram). A stack
reaching the terminal puts a local filesystem path in front of a user who
cannot act on any of it, and puts one into a report that gets uploaded.
The message is the part that says what went wrong.

Pinned by tests/cli.test.ts ("reports a drifted gate output as exit 2 with no stack frames"), tests/cli.test.ts ("prints no stack frames when a gate exits with its could-not-run code"), tests/cli.test.ts ("prints no stack frames when a gate binary is missing"), tests/cli.test.ts ("prints a one-line message and no stack for a policy file that will not parse") and tests/cli.test.ts ("prints a one-line message and no stack when there is no policy file at all"), and by tests/run.test.ts ("carries no stack frame anywhere in the outcome"), which walks the whole
outcome object looking for a stack frame.

## The child's working directory is the repository root

Not a style choice, and it came from running the tools rather than from
reading them. One of the three gates resolves both its config file and its
baseline from the process working directory rather than from its path
argument, so a child spawned from anywhere else scans the right files with
the wrong configuration and the wrong baseline, and says nothing about it.
The other two resolve from their own arguments, so setting the working
directory correctly is the single approach that is right for all three
(src/gate-runner.ts#spawnAndRead and src/gate-runner.ts#gateArgs).

The umbrella anchors everything at the working-tree root as reported by
git, so a run from a subdirectory behaves exactly like a run from the top
(`repoRoot`, src/cli.ts#repoRoot). A relative `--output` is the one exception: it
resolves against the directory the command was typed in
(src/cli.ts#buildProgram), which is the conventional reading of a path a human
typed, and the generated hook always runs from the root, so only a human
running the CLI by hand from a subdirectory ever hits the difference. The
test proves content equality against absolute paths, which is what keeps
this exception from being a gap in that test.

The child working directory is pinned by tests/gate-runner.test.ts ("runs the child with the repository root as its working directory").
THE SUBDIRECTORY ANCHORING IS PINNED AT tests/cli.test.ts ("finds the policy file at the root and reports exactly what a run from the top does"), which runs
the built CLI from `packages/app` two levels inside a repository and
asserts it exits 0, never prints the run-init message, names all three
gates in the report, and writes a report byte for byte identical to the
same run from the top. The equivalent rule inside the generated hook is
pinned at tests/init.test.ts ("asks git for the root rather than assuming the hook runs from it"), which runs the hook from `packages/app`
and proves it still finds `node_modules/.bin` at the root.

Every test in tests/cli.test.ts has git on its controlled PATH, and the
reason is worth recording. That file replaces PATH wholesale so the gates
resolve to stubs, which takes git away from the spawned CLI too, and the
CLI needs git to find the root. The shim used to live in the subdirectory
suite alone, because everywhere else the working directory IS the root and
the old fallback made the absence invisible; it now lives in `runCli`
itself, so a spawn site cannot forget it and pass for the wrong reason.

THE FALLBACK IS GONE, and this paragraph used to record it as an OPEN
defect. `repoRoot` no longer catches every failure and answers `cwd`: git
missing from PATH, a directory outside any repository, a path that is a
git directory rather than a working tree, and anything else git can fail
with, are four different sentences (src/cli.ts#repoRoot). It is called inside `run`'s own try, so each one
arrives as one line on stderr with no stack and the could-not-run exit
code, the same shape as every other refusal the CLI makes. What the
fallback did instead was answer "no .guardrails.yaml here, run conductor
init" in a repository that has one, which is a confident answer to a
question nobody asked. The generated hook has always named a missing git
plainly (src/init.ts#HOOK); this is the CLI catching up with it.

ALL FOUR BRANCHES ARE PINNED. tests/cli.test.ts ("names the missing git rather than guessing at the working directory"), tests/cli.test.ts ("says a directory outside any repository is not one, and names it"), tests/cli.test.ts (points --project at .git) and tests/cli.test.ts ("says git could not be run when the binary is there and will not start"). The last of those puts a `git` file with no execute bit on the controlled PATH: the spawn fails with EACCES, which is neither ENOENT nor an exit code.

The unexecutable-binary case was written down here as untestable first, and it was
testable in six lines. The claim was that a spawn failure which is neither
ENOENT nor an exit code needs a machine in a state a test cannot ask for;
a file with mode 0 is that state, it is refused for every user including
root, and nothing about the machine has to be arranged. Worth keeping as a
worked example of what this file warns about at the top: an admission of
missing coverage is a claim like any other, and the reason attached to it
is the part most likely to be wrong.

## Public-repository hygiene is a gate, not a habit

This repository is public, so three classes of content must never appear
in a tracked file: a product or venture codename from elsewhere in the
family, a machine-specific absolute path, and a non-ASCII em or en dash.
"Remember not to paste the wrong thing" is not a control, so the
constraint lives in scripts/check-public-hygiene.mjs and runs as
`pnpm lint`, wired into CI at .github/workflows/ci.yml.

The codename list is stored as SHA-256 digests of the lowercased tokens
and never as plaintext, because a plaintext blocklist would itself leak
the names it exists to hide. It is the UNION across the family rather than
a per-repository subset, since a blocklist that differs per repository
protects the intersection and advertises the difference.

Three details of the matching are load-bearing. Tokens are extracted from
a copy with underscores and camelCase humps split apart, because `_` is a
word character to a word boundary and a codename most plausibly appears as
an identifier or an environment variable. The allowlist exempts a file's
CONTENTS from the two PATH rules only (an earlier revision of this entry, and
the code, also exempted the token scan, so CONTRIBUTING.md could carry a
blocked name; fixed). It never exempts the token scan, the file's NAME, or the
dash rule, since the name is visible on a public file tree either way. And
the machine-path pattern requires two or more segments under any of four
roots, the same rule for all four, after an earlier version used two for
home directories and one for temporary ones and so flagged prose that
merely named a root.

Pinned by scripts/tests/check-public-hygiene.test.mjs, 26 declarations and
33 cases once the three `it.each` rows are expanded, including
scripts/tests/check-public-hygiene.test.mjs ("flags a token whose hash is in the injected blocklist"), scripts/tests/check-public-hygiene.test.mjs ("catches a banned token embedded in a snake_case identifier"), scripts/tests/check-public-hygiene.test.mjs ("catches a banned token embedded in a SCREAMING_SNAKE_CASE env var"), scripts/tests/check-public-hygiene.test.mjs ("catches a banned token embedded in a camelCase identifier"), scripts/tests/check-public-hygiene.test.mjs ("skips only the path rules for allowlisted files: the dash rule and the token scan still apply"), scripts/tests/check-public-hygiene.test.mjs ("flags a blocked token in the body of an allowlisted file (C7)") and scripts/tests/check-public-hygiene.test.mjs ("passes on a URL whose path happens to start with a root directory name").

Three honest limits. The blocklist is hashes, so nobody can audit its
COVERAGE from inside this repository; only that the mechanism works.
The guard reads `git ls-files`, so the untracked design notes in the
working tree are out of scope by construction, which is correct while they
stay untracked and silently wrong the moment one is added. And there is no
tracked pre-commit hook in this repository running it, so the only
enforcement is CI and whoever remembers to run `pnpm lint` before pushing.

## The reusable workflow is the README's advisory job, and its ref is the single pin

`.github/workflows/gates.yml` is a workflow other repositories call. It is
a convenience layer over the Action in the same sense the Action is one
over `conductor run`: it decides nothing, and a caller that pastes the
README's advisory job instead gets the same run.

What is held, all by reading the file (tests/reusable-workflow.test.ts):

- Its only trigger is `workflow_call`, and it has one job, with the id
  `conductor` and no `name:`, because a caller's check is named after the
  calling job and that id, and branch protection matches the whole name
  (tests/reusable-workflow.test.ts ("is callable and has no other trigger") and tests/reusable-workflow.test.ts ("has one job, with the id the documented check name is built from")).
- It has no input for any of the four versions the Action installs and
  passes none to the Action, so the ref a caller writes decides the Action
  and, through the Action's defaults (action.yml#inputs.conductor-version),
  the four programs
  (tests/reusable-workflow.test.ts ("takes no version input, so the workflow ref is the single pin")).
- It names the Action by a full commit id, never by path, and that id and
  its version comment are the ones the README's advisory recipe prints. By
  path, a called workflow would read `action.yml` from the caller's
  checkout, which on a pull request is the tree under judgment
  (tests/reusable-workflow.test.ts ("names the Action by the commit id the README recipe names") and tests/reusable-workflow.test.ts ("never names the Action by path, which in a called workflow is the caller's checkout")).
- The job asks for `contents: read` and `pull-requests: write` and the
  workflow level for nothing; it takes and reads no secret; every step
  but one is an action pinned by full commit id; the checkout has
  `fetch-depth: 0` and `persist-credentials: false`; and there is no
  `continue-on-error`, no job condition, no `needs` and no concurrency
  group, and no step condition but the one below. A skipped job passes a required check, and a
  swallowed exit hides a gate that could not run, which is what
  `advisory` exists to avoid (action.yml#inputs.advisory)
  (tests/reusable-workflow.test.ts ("asks for contents read and pull-requests write on the job, and nothing at the workflow level"), tests/reusable-workflow.test.ts ("takes no secret and reads none"), tests/reusable-workflow.test.ts ("pins every action by a full commit id with a version comment, and runs one script"), tests/reusable-workflow.test.ts ("checks out the whole history and leaves no credentials behind") and tests/reusable-workflow.test.ts ("has no continue-on-error, no job condition, no needs and no concurrency group")).
- The one script, and the one step with a condition, installs gitleaks and
  osv-scanner. Its script is the install step of docs/adopter-runbook.md,
  character for character, so the versions, download addresses and sha256
  checks cannot move in one file and not the other. It runs only when the
  `install-external-gates` input is true and the runner is Linux on X64,
  the one platform those binaries are for, and it sits directly before the
  Action step. A skipped install is not a skipped gate: on a runner where
  it is skipped, an enabled external gate with no binary on PATH is
  could-not-run and fails the run, and a failed download or checksum fails
  the job
  (tests/reusable-workflow.test.ts ("is the runbook install step, script for script"), tests/reusable-workflow.test.ts ("names a version, a download address and a sha256 for each binary, and hands the directory on by GITHUB_PATH"), tests/reusable-workflow.test.ts ("runs only when the input is true and the runner is Linux on X64") and tests/reusable-workflow.test.ts ("comes after setup-node and directly before the Action step")).
- Every input it hands the Action is declared in `action.yml` and comes
  from the workflow input of the same name, with the Action's own default
  except `pr-comment`, and its one output is the Action's
  (action.yml#outputs.verdict)
  (tests/reusable-workflow.test.ts ("hands the Action only inputs action.yml declares, each from the input of the same name"), tests/reusable-workflow.test.ts ("keeps the Action defaults for the inputs it only passes on") and tests/reusable-workflow.test.ts ("passes back the verdict, mapped to a real output of the Action")).
- The job is the README recipe's: the same checkout step, setup-node at
  the same commit id, the same permissions, and the recipe's Node version
  and time limit as defaults
  (tests/reusable-workflow.test.ts ("is the README advisory job: the same checkout, setup-node, permissions and time limit")).

NOT pinned by any test, because none of it can be observed without a run
on a hosted runner from a calling repository, and there has been none: that
GitHub accepts the file as a called workflow; that the check is named as
documented; that a caller granting less than the job asks for is refused
rather than run with less; whether the job starts at all on a pull
request from a fork, where the token is read-only whatever the caller
grants and the job asks for `pull-requests: write` (the README tells a
public repository that takes fork pull requests to keep the plain Action
until this is known); that `github.base_ref` and the event payload inside
the called job are the caller's, which GitHub's documentation says and the
Action's fetch of the base branch depends on; that `runs-on` and the step
`timeout-minutes` accept the input expressions; that the `GITHUB_PATH`
entry the install step writes reaches the Action's own steps; that an
organisation with an Actions allow-list must allow this workflow and the
three actions it uses, or the run is refused; what a calling job skipped by
its own `if:` reports as, which the README gives as reported behaviour; that
the boolean and number inputs reach the Action as the strings it compares
against; that the `verdict` output reaches a later job of the caller
when the called job failed; and that the install step's condition is true
on a hosted Linux X64 runner and false elsewhere, and that its downloads
and checksums still succeed there. The tests also compare against `action.yml` in
this tree, not against `action.yml` at the pinned commit, so an input
added here after the pinned release and passed by the workflow would be
unknown to the Action the workflow actually runs.

The pin lags by design: the workflow at a release's own tag commit names
the release before it, and is moved with the README's pins after the tag
(CONTRIBUTING.md, the section on everywhere a version is pinned).

## Things that look like invariants and are not

Recorded so a future audit does not spend time proving them.

Gates run SEQUENTIALLY (src/run.ts#runAll). That is a legibility decision
rather than a rule: interleaved stderr from three gates is unreadable
exactly when a commit has just been refused. It is explicitly flagged in
the source as the obvious thing to revisit with a measurement, and nothing
depends on the ordering.

The per-gate timeout comes from the gate's `timeout-seconds` in the policy,
else from the product's profile (`resolveTimeLimit`,
src/gate-runner.ts#resolveTimeLimit): 120 seconds for the three family gates, as
before, 600 for gitleaks, whose full-history scan outlives two minutes on a
large repository, and 300 for osv-scanner (src/products.ts). The child
output buffer is 64MB (src/gate-runner.ts#spawnAndRead). The defaults are values,
not rules; the rule that stays is that a timeout is could-not-run
(`timed-out`), never a clean exit.

`report.format` in the policy file is a default that `--format` overrides
(src/cli.ts#buildProgram). There is no rule about which one a repository should
choose.

The `dist/` directory and `schema/` are the published files
(the `files` field of package.json). The schema ships because a user should be able to
point an editor at it, and because the published contract should be a
thing on disk that can be diffed between releases; that is a reason, not
an invariant anything else depends on.

## The compact refusal body can never hide a gate result

`--compact-on-refusal` only takes the short branch in `renderText` when
`refusalLines(result)` is non-empty (src/output-text.ts#renderText), which is
exactly when `result.trustBase.refusal` is a non-null string
(`refusalLines`, src/output-text.ts#refusalLines, reading
`result.trustBase?.refusal`). There is exactly ONE place in the codebase
that ever sets that field to a non-null value: `refusedTrustBase`
(src/run.ts#refusedTrustBase, the field itself declared on src/run.ts#RunTrustBase). The only other place a
`RunResult`'s `trustBase` is built, src/cli.ts#policyForRun, always sets
`refusal: null`, which is why an ordinary policy run can never take the
compact branch no matter what `--compact-on-refusal` and `--verbose` say
together (pinned by the "does nothing to a run that was not refused" case
in tests/output-text.test.ts's compact-mode describe block).

That single writer is what makes the compact body safe to still call a
`RunResult` even though it never prints a gate section: every outcome
`refusedTrustBase` produces is synthesized through `preparationFailed`
(src/run.ts#refusedTrustBase) rather than run, so a `RunResult` that reaches the
compact branch by construction has no gate that actually executed for the
compact body to be hiding. This is not true by accident of the current two
call sites; it is true because `refusal` has exactly one writer. A future
second writer that sets `refusal` on a `RunResult` which also carries real
gate outcomes would break this invariant silently -- the compact branch
would start swallowing an actual gate section -- and would need to be
weighed against this note rather than added without noticing what it
changes.

## A gate that could not run says so, and is never mistaken for a missing tool

Learned from an incident on 2026-09-22, in which an adopter's gate posted a
red check having scanned nothing for two days and the only visible symptom
was `conductor: command not found`. The reasoning is in
docs/design-notes.md, "Why a failed signature check must say so". Five rules
hold it shut, and each is pinned. The first was reversed on 2026-10-13; see
docs/superpowers/specs/2026-10-13-action-path-after-signature-audit.md.

**The PATH write follows the signature audit (audit finding F1,
2026-10-12).** The install step writes the install prefix to `GITHUB_PATH`
only after the audit's failure branch has exited and before
`verification-ok` is written. It used to come first, on the claim that it
"grants nothing on its own, because the gates step does not run when the
install step fails". That claim was false: the render and post steps run
`if: always()`, so they run after a failed install step, the runner honours
the file commands a failed step wrote, and the post step holds the job
token. An early entry put the bins of a package that FAILED verification
(npm links bins even under `--ignore-scripts`; a bin named node, gh or bash)
ahead of the system's own there. The 2026-09-22 reason for the old order is
gone: conductor is invoked by absolute path, and the render step branches on
`verification-ok`, never on whether a binary is reachable, so a failed audit
is still reported as a refusal. Pinned by "puts the install on PATH only
after the signature audit has passed" in
tests/action-hardening-drift.test.ts, which compares positions within the
install step's own script, strips trailing comments as well as whole-line
ones, and requires exactly one GITHUB_PATH line; and by "writes nothing to
GITHUB_PATH when the signature audit fails, so no unverified bin reaches a
later step" in tests/action.test.ts, which runs the step.

**The comment step runs node and gh by absolute path.** The first step,
"Resolve node and gh for the comment step" (`id: tools`, no condition, no
token), resolves both from the job's PATH before this action has installed
or written anything, skipping any hit under the gate prefix, and the post
step runs `"$NODE_BIN"` and hands the poster `--gh "$GH_BIN"`; an empty
value is a warning and no comment. This guards the post step's commands,
not the shell that runs it: the runner resolves `shell: bash` against the
same PATH, which is why the ordering above is the fix and this is the
second layer. Pinned by "neither the render nor the post script invokes a
bare node or gh" and "runs the poster by NODE_BIN and hands it GH_BIN, and
never runs the node or gh on PATH" in tests/action-pr-comment.test.ts.
Residual: a second use of this action in one job reuses the same prefix,
and the first use's GITHUB_PATH entry for it is live from the start of the
second use's own install step. After the second `npm install -g` that entry
names new, unverified bins. Inside that install step bash first looks up
`tr`, `sed` and `sleep` after the install, so a planted one could run on a
failed audit and append `verification-ok=true` to GITHUB_OUTPUT; the step
therefore drops the gate prefix from its own PATH before running any
command, pinned by "runs nothing from the gate prefix inside the install
step, even when an earlier use put it on PATH" in tests/action.test.ts.
What stays open, documented and accepted: the render and post steps'
`shell: bash` (resolved by the runner through the prepended PATH) and the
render step's `mktemp`, `rm` and `env` (its fallback run needs the prefix
to find the gates). The fix is a per-invocation prefix, so no use inherits
another's entry.

**The audit's failure carries its reason.** action.yml#runs.steps.install captures the
audit through a command substitution, writes `verification-failed` and
`verification-reason` to the step outputs, prints a workflow error naming
that no gate ran, which audit failed (over the installed tree), and what to do
next (the step already retried once; re-run the job once and treat a repeat as
real), and then exits non-zero. Fail-closed is unchanged: the
exit is still non-zero and the gates step still does not run. Pinned by
"records why signature verification failed and still exits non-zero" in
tests/action.test.ts, which strips trailing comments as well as whole-line
ones before matching. Verified by replacing the real `exit` line with a
no-op and keeping the original after a `#` on the same line: with the
whole-line-only filter that left the entire suite green, and with the
current filter it goes red.

**A step that stops the run before the gates says could-not-run.** The
validate, install and fetch steps (action.yml#runs.steps.validate,
action.yml#runs.steps.install, action.yml#runs.steps.fetch-base) each set an
EXIT trap right after their `set` line. A script that did not reach its last
line, which is the only place `conductor_finished` becomes 1, writes
`verdict=could-not-run` to the step's outputs once and one line to the job
summary, `conductor verdict: could-not-run (the "<step>" step failed:
<reason>)`, and exits non-zero: with the status it had, or 1 when the trap
saw 0, which bash 3.2 can hand it after an unbound variable. A script that
finished writes neither. The `verdict` output (action.yml#outputs.verdict)
reads the gates step first and then these three, and since the gates step
does not run after one of them fails, nothing later replaces the
could-not-run. The reason is fixed words, at most with input names from the
closed set of four: never an input's value, a branch name or npm's output,
except on a failed signature audit, whose line keeps npm's flattened reason,
with no length bound, as it was. Unset or unwritable runner files lose their
own line only; the step still fails and its reason is still in the log. With
the install verified, a fetch step outcome of `failure`, and no other
outcome, makes the pull request comment say "Conductor could not run." too,
and run nothing. The fetch step's `fail` also writes that same fixed reason
as the `stop-reason` output; a stop that does not go through `fail` writes
no reason, and the comment then uses its generic sentence. The three
handlers stay one text apart from the step name. The gates step (action.yml#runs.steps.gates) has no such
trap. It writes the same verdict and the same shape of line for one more
stop: the help request it sends the installed conductor failed, and the run
that followed exited with a status other than 0 or 1 (126 or 127 for a
program that cannot be started). It is a label only: the step's exit status
is still conductor's own. Not covered: a step the runner could not start
(a `working-directory` that does not exist) or that was killed outright
writes nothing, and the output is then empty on a job that is not green. A
conductor whose help request failed and whose run exited 0 or 1 leaves the
output empty too, so a program that fails to start with status 1 is not told
apart from an old one that blocked; its job is red. With `pr-comment: true`
the comment for a conductor that cannot start does not say could-not-run:
the failed help request marks the render step for its fallback run, that
run fails too and leaves the report file empty, and scripts/pr-comment.mjs
posts "the gate could not produce a report for this pull request, so
nothing here is a verdict. The reason is in the job log." The gates step's own
`exit 2` for a missing base commit writes no verdict, and is not reached
after the fetch step succeeds, which publishes a checked commit id.
Pinned by tests/action-could-not-run.test.ts ("an input that is not an exact version: names every such input and never its value",
"a backward pin on a pull request: names every such input",
"an input below its floor off a pull request: names every such input and never its value",
"a trust-base input on a pull request: names the input and never its value",
"a stop no message covers (an unbound variable): still could-not-run, and still a failure",
"a failed npm install: its exit status is kept and its output never reaches the summary or the outputs",
"a failed signature audit: the line it always wrote, once, and one verdict",
"a step that finishes writes no verdict and no summary line",
"is one text in all three but for the step name, which is the name the step has",
"is set before the first command that can fail, and disarmed only by the last line" and
"feeds the verdict output, after the gates step"), under the bash on PATH and
the system bash; by tests/action.test.ts
("a base branch that cannot be fetched: the branch name never reaches the summary",
"makes no git call in a directory that holds HEAD and %s",
"publishes nothing when the checkout does not contain the pull request",
"gives fail a message and a summary reason of fixed words at every call",
"a repoint that %s says could-not-run",
"a help that fails and a run that exits %i: could-not-run, one summary line, and the status kept",
"a conductor that cannot be started (%s) says could-not-run, and the step exits %i" and
"a help that fails and a run that exits %i: an empty verdict, no summary line, and the status kept"); and by tests/action-pr-comment.test.ts
("a trust-base fetch failure says could not run, runs nothing, and does not blame the registry" and
"only a failed fetch says so: with the fetch outcome %s the comment is the report").

**Conductor invokes itself by absolute path.** `CONDUCTOR_BIN` is declared
in the gates step and in the pull-request comment step, and both invoke
`"$CONDUCTOR_BIN"` rather than a bare name. PATH still carries the prefix,
because the umbrella resolves each GATE by name and that is the only thing
that needs it. This matches dep-guard, vault-guard and intent-guard, which
all call their own binaries by absolute path and document it as resistance
to a workflow that prepends its own `node_modules/.bin`. Pinned by "invokes
conductor by absolute path, never by bare name" in tests/action.test.ts,
which asserts zero bare invocations and exactly two by `CONDUCTOR_BIN`.

**An unverified umbrella is never executed to render a comment, and the
guard accepts only if provably ok.** The comment step runs `if: always()`,
so it reaches this point on a failed install. It branches on
`verification-ok`, which the install step writes only AFTER the audit has
passed, and runs the umbrella only when that is positively `true`.

The direction matters and was got wrong first: keyed on a "did it fail"
flag instead, every install failure OTHER than the audit itself left the
flag unset and fell through to executing an umbrella nothing had verified.
The packages are on disk from the install onward, so the root manifest
write, the PATH write, and any fail-closed check a future edit adds between
them are all places this step can die with nothing verified. This is the
same rule the npm floor states a few hundred lines above, for the same
reason.

Pinned behaviourally by "actually skips the render run when verification
failed, proven by running it" in tests/action-pr-comment.test.ts: the
conductor stub leaves a marker. The test sets `VERIFICATION_FAILED` and a
reason, asserts the marker is absent, asserts the note that was actually
written carries the reason, and a control run with `verification-ok`
asserts the marker appears. The case with no verification reason and an
install-step failure is tests/action-pr-comment.test.ts ("an install-step failure before the audit (npm floor, npm install) makes no outage claim either").

The backstop is deliberate. scripts/pr-comment.mjs replaces an
empty or whitespace-only report with a note saying the gate could not
produce one. The action branches before that point for every failure but
one, and there the backstop is what the reader gets: a fallback render run
whose conductor cannot start, or dies before writing, leaves the file
empty. The incident this section exists for was three individually correct
mechanisms composing into silence, which is why "unreachable by design" is
not treated as load-bearing here.

Not covered by any of the above, and named so a later reader does not
mistake it for solved: the run-level conclusion stays green while the
check-run goes red, so `gh run list` shows an unbroken history across a
run whose gate did nothing. That was a property of the `continue-on-error`
the pre-advisory recipe carried on every step, README.md's own "Running the
gates as an advisory check" section before it was rewritten to use
`advisory: true` instead. The section below records the replacement: advisory
mode removes the NEED for `continue-on-error` in that recipe, because a
blocking finding no longer produces a non-zero exit for it to swallow. It is
not a removal of the mechanism itself. An adopter who keeps
`continue-on-error` on the step anyway, or adds it back, still swallows a
real crash exactly as before; advisory mode only changes what the recipe this
repository documents recommends, not what `continue-on-error` does when it is
present.

## advisory maps exit 1 to exit 0, and never touches exit 2

New in the advisory-mode fix. `conductor run --advisory` and the Action's
matching `advisory` input exist because "advisory" had come to mean two
different things in this repository's own README: "findings do not block"
in the flag's own name, and "the step cannot fail" in the recipe that set
`continue-on-error: true` on every step including the umbrella's own. Those
are not the same promise. A crashed `npm audit signatures` and a blocking
finding both produce a non-zero exit from the gates step, and
`continue-on-error` cannot tell them apart: it swallowed both alike, which
is how a genuine crash read as nothing wrong for two days (issue #36,
recorded in the 0.4.6 entry above this one).

THE MAPPING IS ONE LINE AND DELIBERATELY NARROW (`applyAdvisory`,
src/cli.ts): `advisory && exitCode === EXIT_BLOCKED ? EXIT_OK : exitCode`.
EXIT_BLOCKED is the only code ever rewritten, and it is only ever rewritten
to EXIT_OK. EXIT_COULD_NOT_RUN (2) passes through unchanged whatever
`advisory` says, because a gate that could not run has not verified
anything, which is the one fact `composeExitCode` already treats as
outranking everything else: it checks for an `EXIT_COULD_NOT_RUN` condition
before it checks for an `EXIT_BLOCKED` one, so a could-not-run gate wins the
composed code over any blocking finding (src/exit-codes.ts, and the comment
above `composeExitCode`). Advisory mode is not permitted to reopen that hole
from a different angle. A preview could-not-run is the other way round: it
is advisory and never produces exit 2, with or without `--advisory`, because
preview outcomes are never in `result.gates` and the exit code is composed
from `result.gates` alone. A primary could-not-run is unchanged. Pinned by
tests/gate-runner-timeout.test.ts ("a preview gate whose base limit is 21600
is killed when the 300 s budget runs out") and tests/cli.test.ts ("preview
refuses a base command inside the working tree"), which assert a preview
could-not-run with exit 0, and, for `executionSuccessful` only,
tests/output-sarif.test.ts ("a preview could-not-run leaves
executionSuccessful and the exit code unchanged").

THE PROCESS EXIT CODE AND THE VERDICT LINE ARE DECIDED FROM THE SAME
`result.exitCode`, deliberately, so they cannot say two different things
about one run. `applyAdvisory` in src/cli.ts sets `process.exitCode`;
`verdictForRun`'s own `advisory` branch in src/output-text.ts rewrites only
the wording of the EXIT_BLOCKED verdict, and both call sites in `renderText`
pass the identical `Boolean(options.advisory)` that was threaded in from the
same command-line flag. Neither function reads the other's output: they
agree because they are both fed from the one flag and the one
`RunResult.exitCode`, not because one checks the other.

THE REWRITE IS TWO DIFFERENT SENTENCES, NOT ONE, because `composeExitCode`
already lands two distinguishable shapes on EXIT_BLOCKED and the wording has
to stay true to whichever one this run actually is. Where at least one
finding is marked blocking it appends "Findings were advisory and did not
block". Where none is (the blocking-count-mismatch or
blocking-threshold-unknown branch: an enforced gate exited non-zero but
nothing reconciled as blocking, see the section on `reconcileBlocking` in
normalize.ts), that sentence would claim a finding this branch explicitly
says there is none of, so it appends "This run was advisory, so exit 1
became exit 0" instead, which says nothing about findings and is true either
way.

NOTHING ABOUT A FINDING ITSELF CHANGES. Every finding's own `blocking` flag,
its severity, and the per-gate section's `BLOCKING` marker in the text
report are printed exactly as they are without the flag; `--advisory` is
read nowhere in gate-runner.ts, run.ts or normalize.ts, only in cli.ts (the
exit code) and output-text.ts (the verdict sentence). A reader scrolling up
from an exit-0 verdict still sees BLOCKING findings above it, the same
asymmetry an unenforced gate's exit-0-with-BLOCKING-on-screen report already
has (see "An unenforced gate is filtered out" above) and for the same
reason: the report says what was found, and a flag about the exit code must
not quietly rewrite that.

SARIF HAS NO EQUIVALENT LINE TO REWRITE, so it is not touched at all. There
is no verdict sentence in a SARIF log, only per-result `properties.blocking`
(the gate's own decision, carried through normalize.ts unchanged) and the
umbrella run's `invocations[0].executionSuccessful` (whether every gate ran,
which --advisory does not affect either). A consumer parsing SARIF for a
pass/fail signal was already expected to read `properties.blocking` per
result rather than infer one from the file's presence, so there is nothing
here for the flag to rewrite; this was a decision made while implementing
the flag, not an oversight discovered afterward.

THE ACTION PASSES THE SAME FLAG TO BOTH INVOCATIONS THAT RENDER A REPORT.
The gates step gets it unconditionally from the `advisory` input
(`ADVISORY: ${{ inputs.advisory }}`, gated with the same
`if [ "${ADVISORY:-}" = "true" ]` text in both scripts); the pr-comment
step mirrors it exactly, spelled the same way, so a sticky comment's own
"verdict: exit 0" or "verdict: exit 1" line agrees with the job's actual
exit code rather than reporting the pre-advisory sentence beside a job that
no longer fails the same way. This is the same "mirror whatever you gave
the Action" rule README.md's own manual pull-request-comment recipe states
for `--base`/`--trust-base`/`--spec` (the "Mirror whatever you gave the
Action" paragraph following that recipe's script, README.md, "The report as
a pull request comment"); advisory joins that list there too, and that
paragraph now says so.

Pinned by "says exit 1 and never mentions advisory when the flag is not
passed" and "says exit 0 and that findings were advisory when the flag is
passed" in tests/output-text.test.ts, plus "leaves exit 2 alone: advisory
only maps exit 1, never a could-not-run verdict" in the same file for the
load-bearing asymmetry. The two-sentences point above is pinned by "maps
this branch to exit 0 under --advisory, without claiming a finding it does
not have", also in tests/output-text.test.ts, which asserts the
blocking-count-mismatch branch gets the "This run was advisory" wording and
never the "Findings were advisory" one. End to end through the CLI: "maps a blocking run to
exit 0 with the advisory wording, and pins the same run at exit 1 without
the flag" and "leaves a could-not-run gate at exit 2, the load-bearing case
advisory must never touch" in tests/cli.test.ts. The Action's own wiring: tests/action.test.ts ("adds --advisory to the gates invocation only when the input is exactly "true"") and tests/action-pr-comment.test.ts (its test that adds --advisory to the
render run only when the input is exactly true, proven by running the
step; the title holds quotes, so it is cited by file), both of which run
the real step script
against a conductor stub that records its argv rather than pattern-matching
the YAML, following the same device tests/action.test.ts already uses for
the trust-base fetch guard (commit f32c638, "Parse action.yml instead of
matching lines in it"). The README's own advisory recipe is pinned by
"uses advisory: true, keeps timeout-minutes, and never continue-on-error in
the recipe itself" in tests/action-pr-comment.test.ts, scoped to the fenced
code block rather than the surrounding prose, which is the one place in the
section still allowed to name the setting it replaced.

## External gates

Added in 0.5.0 (spec docs/superpowers/specs/2026-09-26-one-required-check-program-design.md,
section 3 decisions 2 to 4). Every claim below was checked against gitleaks
8.30.1 and osv-scanner 2.6.0 running for real, and the osv coverage and base
comparison claims against osv-scanner 2.4.0; the observations are in
tests/fixtures/README.md.

CONDUCTOR DOWNLOADS NO THIRD-PARTY BINARY. The external gates are resolved
from `PATH` (or an absolute `command:`) only, exactly like the family gates
outside node_modules; their profiles say `managed: false`
(src/products.ts#PROFILES); and the Action installs exactly its four
npm packages and has no input for either tool (action.yml#runs.steps.install). A
missing external binary is `binary-missing`, could-not-run, exit 2 for an
enforced gate, never a skip. Pinned by "exits 1 when only an external gate
blocks, and 2 when an external binary is missing" in tests/run.test.ts.

THE THREE FAMILY GATES DID NOT MOVE. Profiles restate the runner's old
behaviour (`managedProfile` and `managedRemedy`, src/products.ts#managedProfile and src/products.ts#managedRemedy): `--version` with the whole first line
kept, stdout JSON, 0 clean and 1 blocked, 120 seconds, no config handling,
no stderr reading. Pinned by "keeps the three npm gates on the behaviour
the runner had before profiles existed" in tests/products.test.ts and "keeps
the npm gates on the old exit reading: exit 2 is gate-error" in tests/gate-runner.test.ts.

AN EXTERNAL GATE'S PULL-REQUEST MODE IS THE UMBRELLA'S, NOT THE TOOL'S.
Neither tool takes `--trust-base`. On a pull-request run the umbrella reads
the tool's config from the base ref through `readFileAtRef` (`git ls-tree`
then `git cat-file`, the one reader) and passes it with
`--config`, a neutral stand-in when the base has none, and reports a
head-side difference as a proposal (`materializeExternalConfig`,
src/external-config.ts, wired in `spawnAndRead` in src/gate-runner.ts). gitleaks'
`.gitleaksignore` gets the same treatment through `--gitleaks-ignore-path`,
AND the scan root becomes the repository's git directory
(src/gate-runner.ts#gateArgs), because gitleaks loads the scan root's own
ignore file whatever the flag says; the flag alone was measured not to
close it. History is scoped by `--log-opts`, `HEAD` locally and
`<base>..HEAD` on a pull request (src/gate-runner.ts#gateArgs), so another
branch's secret never reddens this one.

ON A PULL REQUEST GITLEAKS RUNS FROM A DIRECTORY THE HEAD CANNOT WRITE.
gitleaks resolves a relative `[extend] path` against its working
directory, which was the repository root: a base config extending
`gl-extra.toml` read the pull request's copy, and a pull request that
allowlisted `src/.*` there passed with 0 findings and no proposal. Now the
base config's extend chain (and a relative `baseline-path` policy option)
is materialised from the base ref into `<work dir>/cwd`
(`materializeExternalConfig`, src/external-config.ts), gitleaks is spawned
there (src/gate-runner.ts#spawnAndRead), a head-side edit to any materialised file
is a proposal, and an extend target the base does not have, or one that is
absolute or climbs out, is `preparation-failed` naming it. Every other path
handed to gitleaks is absolute. Pinned against the real binary by "reads an
[extend] target from the base, so a pull request cannot allowlist through
it" in tests/external-gates.real.e2e.test.ts. That file skips the whole describe when gitleaks is not installed, which is how CI runs it. And by the stubbed
working-directory test in tests/gate-runner.test.ts.

A PULL REQUEST'S HEAD .gitattributes DOES NOT HIDE A FILE. Because the
pull-request scan root is the git directory, the head tree's
`.gitattributes` is not read, so a file it marks binary is still scanned
(pinned by the real-binary test "on a pull request, finds a secret in a
file the head marks binary"). A LOCAL run scans the working tree and does
honour it; that limit is pinned in the same test and stated in the README.

MERGE COMMITS ARE SCANNED, AND A LEAK IS ONE FINDING. `--log-opts` carries
`--diff-merges=first-parent`, because `git log -p` shows no diff for a
merge, so a secret added inside a merge's own changes was invisible. That
shows an ordinary pull request's change twice under an Actions-style merge,
so `normalizeGitleaks` (src/normalize.ts) collapses entries sharing rule,
file, line and column to the earliest-dated one and lists the other commits
in `details.alsoIn`. Both are pinned against the real binary in
tests/external-gates.real.e2e.test.ts. The text report prints those ids whole
(src/output-text.ts#gitleaksLines), because `.gitleaksignore` ignores a short
one: tests/readable-reports.test.ts ("prints every also-in commit id whole"),
and against the real binary tests/external-gates.real.e2e.test.ts ("accepts a finding in .gitleaksignore by a full commit id, one line per commit, and never by a short one").

GITLEAKS LOGS AT INFO, ALWAYS. The ERR-line check above depends on gitleaks
printing its errors, so the umbrella passes `--log-level info` and reserves
`log-level` (src/policy.ts), and a policy that sets it is rejected at load
with the reason.

A CLEAN EXIT IS NOT ALWAYS CLEAN. gitleaks reports a git failure (an
unfetched base, a path that is not a repository) as exit 0 with an empty
report and an `ERR` line on stderr; the profile's `stderrError`
(src/products.ts#PROFILES) turns that into could-not-run. A report-file tool
that exits with a verdict but leaves no report is `report-missing`.

INLINE ALLOWS DO NOT COUNT ON A PULL REQUEST. gitleaks is handed
`--ignore-gitleaks-allow` whenever the trust base is decided and not
withheld (src/gate-runner.ts#gateArgs): an inline `gitleaks:allow` lives in
the tree being judged, so the pull request controls it, and a legitimate
allow belongs in the base ref's `.gitleaks.toml` or `.gitleaksignore`,
which are already read from the base. Local runs keep inline allows.
Pinned by "ignores inline gitleaks:allow comments on a pull request, and
keeps them on a local run" in tests/policy.test.ts and the runner test
beside it in tests/gate-runner.test.ts; checked against the real binary
(tests/fixtures/README.md).

OSV-SCANNER IS HANDED TRACKED LOCKFILES, NEVER A DIRECTORY. The runner
lists tracked files with `git ls-files` and passes each whose base name
`osvLockfileKind` accepts (src/products.ts) with `--lockfile`, skipping
anything under `node_modules` (`selectOsvInputs`, src/osv-coverage.ts).
Since the osv design (docs/superpowers/specs, 2026-10-11) the exact names
are the npm family plus go.mod, poetry.lock, Pipfile.lock, uv.lock,
pdm.lock, Cargo.lock, Gemfile.lock, composer.lock, gradle.lockfile and
packages.lock.json, each handed as a bare path, and go.sum is never handed
over (osv-scanner 2.4.0 exits 127 on it; it reads go.mod for Go). Since
2026-10-13 (audit finding F3) also mix.lock, pubspec.lock, Package.resolved,
conan.lock, renv.lock, packages.config, buildscript-gradle.lockfile,
gems.locked, pylock.toml, cabal.project.freeze and stack.yaml.lock, each
measured against 2.4.0, and gradle's verification-metadata.xml only when its
parent directory is `gradle` (2.4.0 exits 127 on it anywhere else, so
`osvLockfileKind` takes the repository-relative path). Podfile.lock and
deno.lock are measured rejects (exit 127) and are never handed; the
unread-manifests note names them (section 10.1 of the osv design), in the
nothing-to-scan diagnostic when nothing was handed and, since the 1b.2
review, as a `conductor/manifests-not-handed` run note when other lockfiles
were (a note, so it never by itself pushes a clean run off the one-line
summary; pinned by "names unread manifests even when other lockfiles were
handed over, as a note (review of 1b.2, item 5)" in
tests/gate-runner.test.ts). Since issue 263 the note names each file under
its kind and why it was not handed over (src/unread-manifests.ts#unreadManifestsNote):
manifests, lockfiles in a format osv-scanner cannot read, requirements files
that failed the pin check, container files and workflow files, under a lead
that says osv-scanner is handed lockfiles only, so a workflow no longer
reads as a dependency file the scan missed. The wording is all that
changed: the same files are listed, the note keeps its id, and it is still
a diagnostic, never a finding and never counted toward the exit code.
Pinned by tests/unread-manifests.test.ts ("names workflow files as workflow files, which can pin actions (the public demo, issue 263)",
"groups each kind under its own words, in a fixed order, sorted within a kind").
Pinned
by "hands over mix.lock and the other formats osv-scanner reads, and gradle
metadata only under gradle/ (audit F3)" in tests/gate-runner.test.ts. pip
requirements files (requirements.txt, requirements-dev.txt and its `_` and
`.` spellings, dev-requirements.txt) are handed only when they pass the PIN
CHECK (`checkRequirementsPins`, src/requirements-pin.ts): every
requirement, in the file and in every file it includes with `-r` (followed
relative to the including file, at most 8 deep, each file once, a cycle
fine), is pinned with `==`; an include that is absent, untracked, not a
regular file, absolute, outside the repository or a URL leaves the top file
out. A variant is handed in the parse-as form `requirements.txt:<path>`,
requirements.txt itself bare. An invocation carrying a requirements file
gets `--no-resolve`, on the base run exactly when on the head run, and a
policy `no-resolve` is dropped from it with `conductor/option-overridden`.
A requirements file left out is named in `conductor/requirements-not-scanned`
with the line that stopped it and counted in the `not-scanned` run detail;
the pin check SELECTS and raises no finding of its own. On a pull request
it is a RATCHET: a file whose base copy and base include closure pass is
handed over whatever its head copy says, with the head's unpinned lines in
`conductor/requirements-not-pinned`, so adding one `foo>=1` line cannot take
a pinned file out of the scan. Pinned by tests/requirements-pin.test.ts,
tests/products.test.ts ("matches every osv lockfile basename and the three
requirements shapes, and nothing else") and tests/osv-coverage.test.ts. osv-scanner's
own walk skips `.gitignore`d files even when they are tracked, which was
measured: a tracked, ignored `package-lock.json` gave exit 128 to the walk.
On a pull request the list is the head's index, deliberately not a base-ref
read: the lockfiles are the tree being judged and a change to them is in
the diff. None tracked means the tool is not spawned and the gate is clean
with `conductor/nothing-to-scan`; a listing that fails is
`preparation-failed`, never "none". When lockfiles WERE handed and
osv-scanner still exits 128, they parsed to no packages, and the diagnostic
is the distinct `conductor/lockfiles-empty` naming them. When it exits 0 or
1 having read packages from some handed files and none from others, the
same diagnostic names the empty ones and the `lockfiles` fact marks each
`[no packages read]` (audit finding F2): osv-scanner 2.4.0 prints one
"Scanned <path> file and found N packages" line per file on stderr at its
default verbosity, and `emptiedLockfiles` (src/osv-coverage.ts) reads it,
matching whole paths in their written and resolved spellings. Annotation
only: the verdict is still osv-scanner's. A file with no count line is not
named, so a policy that lowers osv-scanner's verbosity turns this off.
Pinned by "names an emptied lockfile beside one that was read, on a clean
run and on a blocked one (audit F2)" in tests/gate-runner.test.ts and, against
the real binary, "names a lockfile emptied to {} beside one that was read
(audit F2, for real)" in tests/external-gates.real.e2e.test.ts.

THE VULNERABILITIES LINE'S LOCKFILE LIST COMES FROM THE UMBRELLA'S OWN
ARGV, NEVER FROM OSV-SCANNER'S OUTPUT (issue #72). osv-scanner 2.x prints
`results[]` only for a source with findings, so a clean scan of one
lockfile and a run that scanned none both have `results: []`, and reading
`results.length` cannot tell them apart. `runGate` already knows every
lockfile it handed over with `--lockfile` before osv-scanner is ever
spawned (`external.lockfiles`, src/gate-runner.ts#ExternalArgs); that same
list, never the tool's report, is what `normalizeOsvScanner` renders as the
`lockfiles` fact (`describeLockfiles`, src/normalize.ts#describeLockfiles, used at
src/normalize.ts#normalizeOsvScanner). `results.length` is kept under a renamed key,
`sources-with-findings`, so the count that really did come from the tool is
never confused with the count that came from the umbrella. The two existing
nothing-to-scan paths are unchanged: both return before
`normalizeOsvScanner` is ever called, so neither prints a lockfile fact at
all, and a reader tells "scanned one lockfile, clean" from "scanned
nothing" by whether the fact is there.

ONE ADVISORY UNDER TWO IDS STAYS TWO FINDINGS, AND THE RUN SAYS HOW MANY
FINDINGS ARE LEFT WITH ALIASES MERGED. New in 1.6.0 (first-hour dry run,
2026-12-25). osv-scanner lists one advisory under each database's id (GHSA
and GO, GHSA and RUSTSEC), ids that name each other as aliases, and each id
is a finding: 52 findings came to 40 on one Go project. The findings are NOT
folded. A finding's rule id and fingerprint are per id
(src/normalize.ts#normalizeOsvScanner), and code scanning alerts and the
comparison with the base match on them, so one finding for two ids would
close the alert of an advisory that is still present and could hide a
finding the comparison would have called new. Instead the gate's facts line
carries `findings-alias-merged N`, between `lockfiles` and
`sources-with-findings`, only on a run where N is below the number of
findings: ids that name each other as aliases, or share one, counted once
per package, version and lockfile. N is not the number of distinct
advisories, nor of osv-scanner.toml entries a backlog needs: one advisory at
two versions, or in two lockfiles, counts two. A count only: no finding,
severity, blocking mark, fingerprint, exit code or other count changes. The
summary reader knows the fact (scripts/lib/summary.mjs#FACT_ORDER). Pinned by
tests/osv-output.test.ts ("keeps one finding per id, each with the rule id, fingerprint, severity and blocking mark it had",
"says how many findings are left with aliases merged, counted per package, version and lockfile",
"merges ids that only share an alias, and never across versions or packages",
"counts one id at two versions as two, and two aliased ids at one version as one",
"prints no such fact when no two findings are one advisory" and
"prints the fact in the gate section, carries it in SARIF, and the summary still builds").
Not pinned: no test runs the real osv-scanner for this, and the count is
taken before the comparison with the base, so it covers findings already on
the base too.

DEP-GUARD'S OWN CLAIM ABOUT WHETHER IT RAN ONLINE WINS OVER THE UMBRELLA'S
FLAG, BECAUSE THE FLAG IS NOT THE ONLY WAY ONLINE CHECKS TURN ON (issue #72,
fix round). dep-guard also turns them on from `"online": true` in its own
`.dep-guard.json`, with no `--online` flag involved at all, so a
config-driven run can have the umbrella's argv say the flag was never
passed while dep-guard's own JSON says it ran online anyway. The umbrella
CANNOT answer "did dep-guard run online" from its own argv; it can only
answer "did I pass the flag", and printing the second as if it were the
first states a fact the umbrella does not have and dep-guard's own JSON can
directly contradict. So the umbrella now prints two different things
depending on what it actually knows: when dep-guard's own run-level
`online` object (present from a release after 0.8.0, read leniently by
`readOnlineInfo`, src/normalize.ts#readOnlineInfo) is present and its `enabled`
field is a valid boolean, THAT field wins and prints as `online true` or
`online false` (src/normalize.ts#normalizeDepGuard) -- dep-guard's own statement about
what it did, never recomputed from the flag. Only when there is no such
claim to read (the object is absent, or invalid, or has no `enabled` field)
does the line fall back to `online-flag passed` or `online-flag not
passed`, from the umbrella's own constructed argv
(`argv.includes('--online')`, src/gate-runner.ts#spawnAndRead) -- worded as a flag
rather than as `online`, so it is never mistaken for the claim about what
dep-guard actually did that only dep-guard's own JSON can make. `enabled`
is validated the same way as the lookup and skipped-by-deadline fields it
sits beside in `readOnlineInfo`: a wrong-typed value for any field the
umbrella actually displays makes the whole object read as absent rather
than throwing, so a shape dep-guard has not shipped yet, or ships wrong,
degrades to the flag-derived line alone and never to could-not-run. This is
reporting, not judgment, so none of it -- the flag, the enabled claim, or
the lookup and skipped-by-deadline counts -- reaches `blocking`, a
severity, or the gate's own exit code; only the child's exit code decides
that, exactly as for every other gate.

THE UMBRELLA NEVER MINTS ITS OWN NOTE ABOUT DEP-GUARD'S BUDGET RUNNING OUT,
BECAUSE DEP-GUARD ALREADY STATES IT (issue #72 fix round). An earlier draft
of this fix synthesized a `conductor/online-budget-cut-short` diagnostic
from the online object's `deadlineExceeded` field, pushed into the GATE's
own `run.diagnostics` rather than the umbrella's `gate.diagnostics` -- an id
prefixed `conductor/` describing something the gate itself said is not what
that prefix means anywhere else in this file, it never reached SARIF (only
`gate.diagnostics` renders there, src/output-sarif.ts#diagnosticFindings), and it duplicated
dep-guard's own `online-deadline-exceeded` diagnostic (deadline.ts's
`ONLINE_DEADLINE_CODE`, in the parallel dep-guard branch) whenever both were
present, printing one event as two notes. dep-guard's own diagnostic
already names the count and the budget, so `readOnlineInfo` and
`normalizeDepGuard` (src/normalize.ts#readOnlineInfo, src/normalize.ts#normalizeDepGuard) read only `enabled`,
`lookupsAttempted` and `lookupsSkippedByDeadline` -- the facts the umbrella
states as its own -- and dep-guard's `online-deadline-exceeded` diagnostic
reaches the report through the ordinary, unconditional
`readDiagnostics(run.diagnostics, ...)` pass-through every dep-guard
diagnostic always went through, unchanged by any of this.

BOTH FACTS ARE CARRIED INTO SARIF, NOT JUST THE TEXT REPORT, AND NEITHER IS
SPECIAL (issue #72). `renderSarif` adds a gate's WHOLE `run.details` bag to
that gate's SARIF run as `properties.details`, verbatim and only when the
bag is non-empty (src/output-sarif.ts#renderSarif), so the lockfile list and the
online facts reach a published log the same way every other gate's own run
facts do -- vault-guard's `ignoredReported`, intent-guard's `reasons` and
`driftCategories`, gitleaks' `entries` -- through the one normalized bag
rather than a second, SARIF-only rendering that could drift from it. SARIF
gets the RAW bag, unfiltered: `ignoredReported` and any array or object
value a gate's `run.details` carries reach SARIF even though the text
report's facts line drops them (output-text.ts's `gateSection`, scalars
only, so a structured value does not render as `[object Object]`), because
`properties.details` is a JSON bag with no such constraint.

A SUPPRESSION COUNT IN THE LOG IS ONE THE GATE REPORTED, UNDER THE MECHANISM
THE GATE NAMED, AND A COUNT NOBODY REPORTED IS `null`, NEVER 0 (issue 142).
Each of the five normalizers in src/normalize.ts puts `suppressions` last in
its `run.details`, so it reaches the gate's run by the rule just above and
needs nothing in the renderer. It is an object, or `null` for a gate that
reports no such count (gitleaks, intent-guard), so the text report's facts
line, which prints scalars only, and the summary that reads that line do not
change. `reportedCount` (src/normalize.ts#reportedCount) turns anything but a
whole number of zero or more into `null`. One 0 is read from an absence:
vault-guard omits its baseline count at zero, and it is read as 0 only beside
an inline count, which vault-guard writes on every run from 1.5.0. An outcome
that could not run carries `EMPTY_RUN` (src/gate-runner.ts#EMPTY_RUN), whose
bag is empty, so it has no counts at all. No suppressed finding is ever
written as a result. The keys and their units are in the SARIF section of
docs/design-notes.md. Pinned by tests/output-sarif.test.ts ("carries the counts dep-guard, vault-guard and osv-scanner report, each under its own mechanism"),
tests/output-sarif.test.ts ("says null, never 0, for a gate that reports no suppression count at all"),
tests/output-sarif.test.ts ("says null, never 0, for a single count the gate did not report"),
tests/output-sarif.test.ts ("reads an omitted vault-guard baseline count as 0 only beside an inline count"),
tests/output-sarif.test.ts ("gives the numbers the text report prints for the same result"),
tests/output-sarif.test.ts ("changes nothing else in the log: without the new key it is byte for byte the same")
and, through a real run, tests/cli.test.ts ("carries each completed gate's suppression counts in the log, and none for one that could not run").

Only the ROOT `osv-scanner.toml` is read from the base and passed with
`--config`, which overrides any nested one for the run (measured on 2.6.0:
a nested file ignoring lodash passes without `--config` and blocks with
it). A nested `osv-scanner.toml` the pull request adds or edits is reported
as a proposal like the root one (`nestedConfigProposals`,
src/external-config.ts), since it takes effect once merged and the run
never sees it.

THE VULNERABILITIES GATE COMPARES A PULL REQUEST WITH ITS BASE (osv
design, item 1.3). On a decided trust base, when the head run exited
blocked with at least one finding, osv-scanner also scans the BASE copies
of the lockfiles carrying findings, and each finding is labelled
`introduced` or `present-on-base` (`compareWithBase` and
`labelAgainstBase`, src/osv-baseline.ts). Seven rules hold it together:

- (1) Base copies come only through the one reader on the trust base:
  a lockfile byte-exact through `readFileAtRefBytes` (src/trust-base.ts),
  and a requirements file and its include closure through `baseReader`
  (src/osv-coverage.ts) on that same reader. What is pinned is narrower
  than the rule. For a lockfile, tests/osv-base-comparison.test.ts
  ("copies the base blob byte for byte, never the HEAD commit, the index or
  the working tree") pins that the copy is the base blob and not the HEAD
  commit, the index or the working tree, invalid UTF-8 byte included. For a
  requirements file, tests/osv-base-comparison.test.ts ("copies the base
  requirements blob, so a pin the pull request adds is introduced, not
  present-on-base") pins that the TOP file is the base blob, not any of
  those three; no test pins where an INCLUDED file's base copy comes from,
  or byte exactness for a requirements file. The copies go into the gate's
  work directory outside the repository, removed on every path by the
  `finally` that already removed it, and a work directory whose real path
  is inside the repository makes the comparison unavailable; pinned by the
  tests under tests/osv-base-comparison.test.ts ("the work directory (test
  13)").
- (2) The base run never makes the gate could-not-run, and every failure
  (an unreadable base, an exit other than 0, 1 or 128, a timeout, output
  that is not JSON, a command line that differs from the head's in anything
  but the lockfile arguments) labels the lockfile's findings `introduced`
  with `conductor/base-comparison-unavailable`. Pinned by
  tests/osv-base-comparison.test.ts ("a base that cannot be compared (test
  11)").
- (3) The comparison key is advisory id, ecosystem, package, installed
  version and repository-relative lockfile path, with no rename mapping: a
  renamed or moved lockfile is all introduced. Pinned by
  tests/osv-base-comparison.test.ts ("the rename attack (test 8)") and
  tests/osv-base-comparison.test.ts ("the comparison key (tests 9 and 10)").
- (4) The unchanged shortcut compares object ids with filters off, never
  decoded text, over the whole include closure of a requirements file.
  Pinned by tests/osv-base-comparison.test.ts ("the unchanged shortcut
  (test 14)"). A base entry counts as unchanged only when it is a regular
  file (mode 100644 or 100755, src/osv-baseline.ts#compareWithBase): a symbolic link on
  the base whose target text is byte for byte the head file has the same
  object id, and is not the same lockfile. Pinned by
  tests/osv-base-comparison.test.ts ("when the base symbolic link has the
  same object id as the head file, so only its mode differs"), added for the
  2026-10-27 audit mutation survivor M8: replacing the mode check with
  `entry.mode.length > 0` kept every test green before it.
- (5) `present-on-base` comes from the base policy, and an absent key means
  `block`. Pinned by tests/policy.test.ts ("present-on-base on the
  vulnerabilities gate") and tests/osv-base-comparison.test.ts ("ignores
  present-on-base: report added by the pull request itself, and reports the
  change as a proposal").
- (6) The pin check is a ratchet on a pull request (above).
- (7) Every "child exited non-zero" decision goes through `gateExitBlocks`
  (see "The exit code is composed").

On a pull-request run both osv-scanner invocations also get
`--no-call-analysis=all` unless the base policy names `call-analysis` or
`no-call-analysis`: the base copies carry no source, so call analysis could
hide on the head what the base reports.

Known open, each a limit rather than a bypass on a pull request:

1. KNOWN-OPEN: unpinned requirements files are named, not scanned; go.sum
   is never handed over (go.mod is read for Go); a `.txt` under a
   `requirements/` directory whose own base name does not match is not
   matched.
2. KNOWN-OPEN: lockfiles inside git submodules are never listed, because
   `git ls-files` does not descend into a submodule; a submodule's
   dependencies are not scanned by this gate.
3. KNOWN-OPEN: in a sparse checkout a tracked lockfile absent from disk is
   still listed and handed over, and osv-scanner exits 127 on it: a false
   red, which fails closed rather than open.
4. KNOWN-OPEN: on a LOCAL run a `.gitattributes` binary mark hides a file
   from gitleaks (see above); pull requests are protected.
5. CLOSED UNDER A TRUST BASE (audit 2026-10-18 N1, design
   docs/superpowers/specs/2026-10-18-emptied-lockfile-under-trust-base.md);
   KNOWN-OPEN on a plain run and for requirements files. A pull request
   that rewrote a tracked lockfile to `{}` (or to anything osv-scanner
   reads no packages from), deleted it, or moved it used to silence the
   vulnerabilities gate for it, with only a `conductor/lockfiles-empty` or
   `conductor/lockfile-no-longer-scanned` note: the one visible exception
   to "a pull request cannot suppress its own finding". On a decided trust
   base the candidates are the emptied handed lockfiles (every handed one
   on exit 128) and the base lockfiles the head no longer tracks
   (`noLongerScannedFiles`). The gate copies their base blobs and runs
   osv-scanner once on the copies, with the head's argv minus its
   lockfiles, under what is left of the gate's time limit
   (`checkEmptiedAgainstBase`, src/osv-baseline.ts#checkEmptiedAgainstBase, driven by
   `removalCheck`, src/gate-runner.ts#spawnAndRead, which runs at
   src/gate-runner.ts#spawnAndRead when nothing at all was handed, at
   src/gate-runner.ts#spawnAndRead on exit 128 and at src/gate-runner.ts#spawnAndRead
   before the base comparison). A copy with packages makes the gate
   could-not-run, reason `lockfile-emptied`, naming the file and the base
   count, even when the head also blocked; a deleted or moved file is
   cleared only by a head-handed lockfile in the SAME directory that read
   packages, is not a requirements file, is absent from the base tree, is
   of the removed file's ecosystem family, and is a regular file in the
   head's index (src/osv-baseline.ts#checkEmptiedAgainstBase): a lockfile the base already
   had, such as a Cargo.lock beside the deleted package-lock.json, carries
   another manifest's packages and does not count, and a base listing that
   errors does not count either. The last two halves are 0.13.0 (operator
   ruling 2026-10-18, from the adversarial review of PR #121). The family
   comes from the one table that also IS the list of names osv-scanner is
   handed (`OSV_LOCKFILE_ECOSYSTEMS`, src/products.ts#OSV_LOCKFILE_ECOSYSTEMS, read through
   `osvLockfileFamily`, src/products.ts#osvLockfileFamily, which is derived from
   `osvLockfileKind`: requirements files are python, gradle's
   verification-metadata.xml is jvm), so a name cannot be handed without a
   family, and a file with no family matches nothing, itself included
   (`sameOsvFamily`, src/products.ts#sameOsvFamily). The regular-file half reads the
   head's index, the listing the handed files come from, with a literal
   pathspec (`regularInHeadIndex`, src/osv-baseline.ts#regularInHeadIndex): mode 100644 or
   100755 at stage 0, and a symbolic link (120000), a missing or conflicted
   entry, or an unreadable index does not count. Unlike the base comparison this FAILS CLOSED, reason
   `lockfile-emptied-unverified`: an unreadable base copy or base tree, an
   asymmetric command line, a base run that fails or prints no count for a
   copy, and (src/gate-runner.ts#spawnAndRead) a head run that printed no count
   line for a handed non-requirements lockfile, which is what a verbosity
   option in the policy's osv-scanner options causes; conductor names it
   and does not edit it. No budget left, or a base run stopped at it, is
   `timed-out`, step `base-check`. A base copy that is absent or read no
   packages changes nothing, and a head that could not run is left as it
   was with no base spawn. Pinned by tests/osv-emptied-base.test.ts ("is could-not-run, naming the file and the base count"), tests/osv-emptied-base.test.ts ("is could-not-run, not blocked, when the head also blocks"), tests/osv-emptied-base.test.ts ("changes nothing on a plain run: the lockfiles-empty line, no base run"), tests/osv-emptied-base.test.ts ("changes nothing when the head lockfile still has packages"), tests/osv-emptied-base.test.ts ("changes nothing when the base lockfile was already empty"), tests/osv-emptied-base.test.ts ("changes nothing when the lockfile is new in this pull request"), tests/osv-emptied-base.test.ts ("is could-not-run when the base run fails"), tests/osv-emptied-base.test.ts ("is timed-out, step base-check, when the base run outlives the remaining limit"), tests/osv-emptied-base.test.ts ("leaves a head that could not run as it was, and spawns no base run"),
   tests/osv-emptied-base.test.ts ("on exit 128 checks the base copy of every handed lockfile"), tests/osv-emptied-base.test.ts ("is could-not-run after git mv plus an emptied copy (the replacement reads 0)"), tests/osv-emptied-base.test.ts ("is could-not-run when the only lockfile is deleted"),
   tests/osv-emptied-base.test.ts ("is could-not-run when the replacement sits in another directory"), tests/osv-emptied-base.test.ts ("changes nothing when a populated replacement sits in the same directory"), tests/osv-emptied-base.test.ts ("is could-not-run when the only same-directory lockfile was already on the base (Cargo.lock)"), tests/osv-emptied-base.test.ts ("does not count a pinned requirements file the base already had"), tests/osv-emptied-base.test.ts ("does not count a requirements file new in the pull request"), tests/osv-emptied-base.test.ts ("does not count a lockfile the base already had in the same directory"), tests/osv-emptied-base.test.ts ("counts a populated lockfile new in the pull request in the same directory"), tests/osv-emptied-base.test.ts ("is could-not-run, unverified, under a trust base, naming the file"), tests/osv-emptied-base.test.ts ("changes nothing on a plain run"),
   tests/osv-emptied-base.test.ts ("is timed-out, with nothing spawned, when no budget is left"), tests/osv-emptied-base.test.ts ("is unverified when the base run printed no count line for a copy")
   and, through the CLI with the token, tests/osv-emptied-base.test.ts
   ("exits 2 with token could-not-run beside another lockfile and another gate");
   for the 0.13.0 halves by
   tests/osv-emptied-base.test.ts ("is could-not-run when the only replacement is a new lockfile of another ecosystem (Cargo.lock)"),
   tests/osv-emptied-base.test.ts ("does not count a new lockfile of another ecosystem, called directly"),
   tests/osv-emptied-base.test.ts ("is could-not-run when the only replacement is a symbolic link to a populated lockfile elsewhere"),
   tests/osv-emptied-base.test.ts ("does not count a symbolic link, called directly"),
   tests/osv-emptied-base.test.ts ("does not count a replacement with no entry in the head index"),
   tests/osv-emptied-base.test.ts ("changes nothing for an npm-to-pnpm rename with a populated regular file"),
   tests/osv-emptied-base.test.ts ("counts a same-family regular file new in the pull request, called directly"),
   tests/osv-emptied-base.test.ts ("does not clear when the replacement has no ecosystem family"),
   tests/osv-emptied-base.test.ts ("does not clear when neither side has an ecosystem family (two unknown kinds never match)") and
   tests/osv-emptied-base.test.ts ("gives every handed name a family, from the one table, and none to an unknown name"); and by
   tests/osv-base-comparison.test.ts ("is could-not-run when the lockfile that left had packages on the base and nothing replaced it").
   Mutations, each run on the fix-round tree: skipping the base spawn
   turned 13 red; ignoring the base count turned 8 red; treating a failed
   or timed-out base check as clear turned 2 red; dropping the budget
   branch turned 1 red, as did treating a missing base count as clear;
   running the check on plain runs turned 1 red; skipping the removed
   candidates turned 5 red; accepting a replacement in any directory
   turned 2 red; treating a missing head count as clear turned 1 red;
   dropping the base-absence half of the replacement rule turned 2 red
   (the two Cargo.lock cases), and dropping the requirements-file half
   turned 1 red (the requirements file new in the pull request). 0.13.0
   mutations, each run against tests/osv-emptied-base.test.ts: dropping
   the family half turned 4 red (the two new-Cargo.lock cases and the two
   no-family cases); letting an unknown family match an unknown family
   turned 1 red (the two-unknown-kinds case); dropping the regular-file
   half turned 3 red (the two symbolic-link cases and the no-index-entry
   case); accepting mode 120000 inside it turned 2 red (the two
   symbolic-link cases).
   CLOSED in 0.13.0: a new populated lockfile of ANOTHER ecosystem in the
   same directory (a one-package Cargo.lock beside a deleted
   package-lock.json) and a symbolic link to a populated lockfile from
   elsewhere no longer clear a removed one.
   STILL OPEN: on a plain run there is no base to compare against, so the
   notes are all there is (and a lowered verbosity turns the
   lockfiles-empty note off); an emptied, deleted or moved requirements
   file is not checked under a trust base either (its include closure is
   out of scope); and when nothing at all was handed the base run has no
   head command line to be held against, so the symmetry check is skipped
   there. The replacement rule has no content tie: a regular-file COPY of a
   same-family lockfile from elsewhere (another directory's
   package-lock.json committed as pnpm-lock.yaml beside the deleted one)
   still clears it, and one replacement clears every removed lockfile of
   its family in its directory (not ruled, kept). Each needs a deliberate
   added file visible in the diff, and the
   `conductor/lockfile-no-longer-scanned` note still fires. Closing the
   copy residual needs a content tie, an open operator decision.
   The fail-closed branch for a base listing error (a replacement whose base
   lookup errors does not count) has no test; it is reachable only through a
   symbolic link or submodule parent on the base.
6. KNOWN-OPEN: a base `.gitleaks.toml` whose `[extend] path` target is a
   symbolic link, or which writes the extend as an inline table or a quoted
   key, fails closed on every pull request (`preparation-failed`, or a
   missing file for gitleaks) until it is rewritten as a plain relative path.
7. KNOWN-OPEN: a renamed or moved lockfile compares as all introduced; a
   deleted one is not scanned on either side, now with the note-only
   `conductor/lockfile-no-longer-scanned`; and a second dependent of a
   version already in the same lockfile (same package, version and path)
   compares as present-on-base.

## The existing-findings section is words only

Since 0.19.0. On a run with NO trust base (a local run, a push, a scheduled
run) that exits 1 because the history gate or the vulnerabilities gate
blocks, the text report adds one section before the verdict sentence saying
how many of the findings predate the policy, how many are in files gone at
HEAD, and what to do next. A could-not-run exit 2 gets no section.

THE SECTION NEVER CHANGES THE EXIT CODE, THE VERDICT TOKEN OR A BLOCKING FLAG.
`runAll` (src/run.ts#runAll) computes the facts after `exitCode` and
`summary` are fixed, through `collectExistingFindings`
(src/existing-findings.ts#collectExistingFindings), only on a run with no
trust base whose composed exit is 1, and inside `guardPreview`
(src/run.ts#guardPreview), so a throw is no section and never exit 2. The text
report prints them with `existingFindingsLines`
(src/existing-findings.ts#existingFindingsLines) and again requires a null
trust base and exit 1, in `renderText` (src/output-text.ts#renderText).
Nothing that decides a verdict reads the field. Pinned at the whole-run level
by tests/run.test.ts ("a no-base blocked run sets the field, and exit code,
token and blocking flags equal the run with the collection off"),
tests/run.test.ts ("a trust-base run never sets the field"),
tests/run.test.ts ("a could-not-run exit 2 sets no field and prints no
section"), tests/run.test.ts ("a throw in the collection is no section, never
exit 2 and never a lost report") and tests/run.test.ts ("prints the section
only on exit 1, even if the field were present on an exit 2 result"); the
last three were checked by mutation (removing the exit-1 condition in
`runAll` and in `renderText`, and removing the guard, each turns them red).
Also tests/existing-findings.test.ts ("changes no exit code, verdict token,
verdict line or blocking flag"). Not pinned: SARIF carries no matching
notification, and the section is not exercised end to end against the real
gitleaks and osv-scanner binaries by a test, only by a hand run recorded in
the change that added it.

A HISTORY FINDING COUNTS AS PREDATING THE POLICY ONLY WHEN EVERY COMMIT IT
CARRIES DOES. The kept commit of a collapsed finding can be the newest, or
the one a forged date made oldest, so it alone proves nothing: the finding
counts only when the kept commit and every `alsoIn` commit are ancestors of
the first parent of EVERY commit that adds `.guardrails.yaml`: the oldest such
commit on HEAD's first-parent chain, plus every commit reachable from HEAD that
adds it relative to ANY parent, merges included (`git log -m`; a merge that
introduces the file in its own conflict resolution can sit off the first-parent
chain), on any branch (an intersection of ancestor sets, up to 20 add commits,
else no number; src/existing-findings.ts#collectExistingFindings).
The first-parent chain alone is wrong when it runs through a branch that
forked before the policy and merged the policy in: the merge is the only
"add" on that chain, so every commit on the branch looked old. Pinned by
tests/existing-findings.test.ts ("a local branch that forked before the policy
and merged main in: only what predates the policy on main counts (case H)"),
which, with the extra collection removed, turns red, by tests/existing-findings.test.ts
("a merge that introduces the policy in its own conflict resolution, off the
first-parent chain, still constrains the count (case J)"), which turns red with
`--no-merges` in place of `-m`, and by the two-branch and octopus cases in the
same describe block. A cost of the intersection: a
commit on main made after a pull request branch forked, and before its
no-ff merge added the policy, is not counted as predating. A
policy that is in no commit and not in HEAD's tree is reported as not
committed yet; a policy that arrived with the root commit predates nothing;
anything git cannot answer leaves the number out of the report rather than
guessing. Pinned by tests/existing-findings.test.ts ("does not count a
finding whose kept commit is old but whose alsoIn holds a newer commit
(forged-date shape)"), checked by mutation: counting only the kept commit
turns that test red. Gaming it changes a sentence, never an exit code.

THE "then:" LINES NAME ONLY THINGS THAT EXIST TODAY: the stage split, the
`.gitleaksignore` file (one line per commit a finding lists, with the caveat
that gitleaks drops those findings uncounted and one line silences every
secret on that line in that commit that the same rule matches),
`[[IgnoredVulns]]` in `osv-scanner.toml` (which osv-scanner counts and the
normalizer reports as suppressed), and the two family gates' own baselines
(said to cover the dependencies and secrets gates, not these findings).
It names no conductor command that records findings as known. Pinned by
tests/existing-findings.test.ts ("names only things that exist today, with
the gitleaks caveat"). The dep-guard baseline file name appears in the
README and the baseline module of the installed dep-guard 0.18.1; how the
file is produced is dep-guard's own documentation and was not checked here.

THE HISTORY-SHALLOW WORDING DEPENDS ON THE MODE. Under a trust base the detail
speaks of the range from the base to HEAD and of the pull request; with no
base it says the whole history the gate reads is cut off at the graft. Both
name `fetch-depth: 0`, and the enforcement rule above is unchanged
(src/gate-runner.ts#runGateInner). Pinned by tests/gate-runner.test.ts ("with
no base, speaks of the whole history and never of a range or a pull request")
and tests/gate-runner.test.ts ("under a trust base, keeps the range and
pull-request wording").

## How to clear a blocking advisory: both routes, from what osv-scanner printed

Since 1.0.0 (issue 205). When an osv-scanner advisory blocks and lists a fix,
the vulnerabilities gate's section of the text report adds, once and under
its findings, how to clear it (src/output-text.ts#clearingLines): raise the
package in your own manifest; or, when another package brings it in, upgrade
that package or pin the fixed version with the package manager's override
field; or an `[[IgnoredVulns]]` entry in `osv-scanner.toml`, with its cost.

THE LINES READ THREE FACTS, ALL OF THEM OSV-SCANNER'S: that the finding
blocks, that it carries a fixed version, and the NAME of the lockfile it was
found through. The override field and the command that shows what brings a
package in come from a fixed table keyed by that name
(src/output-text.ts#OVERRIDE_ROUTES); a name the table does not hold gets
"your package manager's own override mechanism", never a guess. No lockfile
or manifest is opened, nothing is queried, and no dependency graph is
resolved: the umbrella scans nothing.

THE LINES NEVER SAY WHETHER A PACKAGE IS DIRECT OR TRANSITIVE, AND NEVER NAME
A PARENT. osv-scanner's JSON, as the normalizer reads it
(src/normalize.ts#normalizeOsvScanner), carries the package, its version and
ecosystem, the advisory, the lockfile and a dev marker; it carries no
dependency path and no direct-or-transitive mark. So both routes are given
and the missing fact is named. The path the issue asked for (`parent > child`)
is not printed, because nothing the gate reports supports it.

WORDS ONLY. The lines are in the text report's gate section and nowhere
else: not in the head block, the SARIF log, a count or the exit code. They
are fixed text plus table entries, so no text a pull request chooses is
printed by them. Nothing is said when no advisory blocks, when no blocking
advisory lists a fix, under any other gate, or for a gate that could not
run.

Pinned by tests/output-text.test.ts (describe block "how to clear a blocking advisory that lists a fix (issue 205)").

## The repository root comes from --project or the cwd, and is passed explicitly everywhere

Since 0.6.0, issue #55. dep-guard, vault-guard and intent-guard each take a
path or `--project`, so a script can point any of them at a repository
without changing into it first; conductor took nothing, which forced a `cd`
compound onto every scripted call. `--project <dir>` closes that on `init`
and `run`, the two commands that resolved a repository root when it was
added (`conductor doctor`, added later, takes the flag as well), and it
changes WHERE the repository is, never WHAT is trusted.

OMITTING THE FLAG IS UNTOUCHED, ON BOTH COMMANDS, AND DELIBERATELY NOT
ROUTED THROUGH THE NEW RESOLVER. A fix round found this the hard way:
`resolveProjectRoot(cwd, undefined)` returns `repoRoot(cwd)`, which THROWS
on a non-repository, while `init`'s own `planInit` and `revertInit` (through
their own `repoRootOf`, src/init.ts#repoRootOf) REPORT a non-repository as a
structured conflict and return it rather than throwing -- `not-a-git-
repository`, the "Run git init first" guidance, JSON on stdout under
`--json`, exit 2 through the ordinary `result.ok` branch. Calling
`resolveProjectRoot` unconditionally at the top of `init`'s action, which an
earlier draft of this feature did, made a plain `conductor init` or `init
--revert` outside a repository throw a differently-worded, JSON-less error
instead, and it changed the CHECK ORDER besides: `planInit` refuses
`--adopt` or `--force` without `--hook` (`flag-requires-hook`) BEFORE it
ever asks whether it is in a repository at all (src/init.ts#planInit), and
the unconditional resolver asked the repository question first, so
`--adopt` without `--hook` outside a repository reported the wrong
conflict. The fix, and the invariant this section now states: `src/cli.ts`
calls `resolveProjectRoot` for `init` ONLY when `options.project` is
defined; when it is not, `process.cwd()` is passed straight through to
`planInit`/`applyInit`/`revertInit` exactly as it was before this flag
existed, byte for byte (src/cli.ts#buildProgram, the `options.project ===
undefined` branch of the ternary that assigns `cwd`). `run` has no
equivalent structured-conflict path to preserve -- it always threw through
`repoRoot` before this flag existed -- so its own call (src/cli.ts#buildProgram)
passes `options.project` to `resolveProjectRoot` unconditionally and that
was correct from the start.

RESOLUTION FOR AN EXPLICIT --project IS ONE FUNCTION, CALLED FROM BOTH
COMMANDS. `resolveProjectRoot` (src/cli.ts#resolveProjectRoot) resolves the value
against the process's own working directory with `path.resolve` before
anything else runs, so a relative value means what the person typing it
expects rather than something resolved against a path discovered later. The
resolved path is then checked to exist and be a directory with `statSync`,
and only then handed to `repoRoot` (src/cli.ts#repoRoot) exactly as the bare
working directory always was for `run`, the same `git rev-parse
--show-toplevel` call, so a subdirectory of a repository resolves to that
repository's top level exactly as it does with no flag at all. A path that
does not exist, is not a directory, or is not inside a git repository is a
thrown `Error` naming it, never a silent fall back to the cwd. This
resolve-then-validate-then-discover shape is new behaviour that `--project`
introduces on purpose; only the NO-FLAG path is required to match what
existed before it.

BOTH CALL SITES THREAD THE RESULT EXPLICITLY FROM THERE ON, WHICHEVER PATH
PRODUCED IT. `run`'s action passes the root on as `root` into `policyForRun`,
`loadPolicy` and `runAll`'s own `repoRoot` option, the same wiring that
existed before this release; nothing downstream reads `process.cwd()`
again. `init`'s action passes the root on as the `cwd` field of
`InitOptions`, which `planInit`, `applyInit` and `revertInit` already
treated as the repository's anchor rather than as the literal process cwd:
on the `--project` path they re-derive the root from it with their own
`repoRootOf`, which is the same `git rev-parse --show-toplevel` call under a
different name, so a root `resolveProjectRoot` already found resolves to
itself again there; on the no-flag path they are the ONLY place the root is
discovered, exactly as before this issue.

NO `process.cwd()` READ SURVIVES RESOLUTION. Before this release exactly two
sites read it, both in `src/cli.ts`: the `init` action and the `run` action,
each immediately below its own `.action(...)` call. Both still read it
exactly once, at the same place, and pass it on: `run` always through
`resolveProjectRoot`, `init` through `resolveProjectRoot` only when
`--project` is given and directly to `InitOptions.cwd` otherwise. Neither
action reads `process.cwd()` a second time afterward. Grepped for across
`src/` at the time this was written: those were the only two `process.cwd()`
calls in the package outside a comment; every other module that needs the
repository root already took it as an explicit parameter (`repoRoot` on
`RunOptions` in src/run.ts, `repoRoot` on `GateRunnerOptions` in
src/gate-runner.ts, `repoRoot` in src/trust-base.ts's exported functions,
`cwd` in `InitOptions`), which is what made this a small change at the two
entry points rather than a rewrite of everything a gate or a git call
touches.

THE TRUST BOUNDARY DOES NOT MOVE WITH THE FLAG. `--project` selects a
directory before any of the pull-request-mode logic runs, and everything
that logic already did against the resolved root is unchanged: the
`node_modules/.bin` skip on a pull-request run is decided from
`options.trustBase !== undefined` and reads `options.repoRoot`
(src/gate-runner.ts#runGateInner), the program-vetting rule is called with that
same `options.repoRoot` (src/gate-runner.ts#runGateInner, calling
`refuseHeadControlledBinary`, src/gate-runner.ts#refuseHeadControlledBinary, which itself calls
`refuseHeadControlledProgram`, src/trust-base.ts#refuseHeadControlledProgram,
`refuseHeadControlledArgument`, src/trust-base.ts#refuseHeadControlledArgument, and
`refuseHeadControlledData`, src/trust-base.ts#refuseHeadControlledData), and
`refuseTrustBaseRef` (src/trust-base.ts#refuseTrustBaseRef) runs its own `git` calls
with `cwd: repoRoot` exactly as before -- `--project` only changes what
that `repoRoot` variable holds once, at the top of `run`'s action, never
which checks run against it or how. The composite Action gains no matching
input: it always runs from the checkout it is given and never passes
`--project`, so this is for scripted and local use outside it and does not
touch the Action's own boundary.

EVERY CHILD GATE'S OWN WORKING DIRECTORY IS UNAFFECTED, BECAUSE IT WAS
ALREADY THE RESOLVED ROOT, NOT THE PROCESS CWD. `runGate` spawns every gate
with `cwd: spawnCwd`, itself derived from `options.repoRoot`
(src/gate-runner.ts#spawnAndRead, with the vault-guard rationale for why the
child's cwd matters at all recorded at src/gate-runner.ts), and
`options.repoRoot` is the value `run`'s action received back from
`resolveProjectRoot`. That path predates this release and did not change:
`--project` only changes what is fed into a parameter that was already
threaded through explicitly, which is the reason no gate-runner or
trust-base source file needed an edit for this issue, only `src/cli.ts`
did.

A `.git` DIRECTORY GETS ITS OWN MESSAGE, NOT THE GENERIC ONE. `git
rev-parse --show-toplevel` run with `cwd` set to a repository's own `.git`
directory fails the same way an ordinary non-repository does, "this
operation must be run in a work tree", so `--project <repo>/.git` used to
read as "not a git repository" -- true of neither shape without a second
check. `isGitDirectory` (src/cli.ts#isGitDirectory) asks `git rev-parse
--is-inside-git-dir` only once `--show-toplevel` has already failed, so the
extra spawn is on a path already about to fail the command; `repoRoot`
(src/cli.ts#repoRoot) reads it to choose between "is a git directory, not a
working tree" and the ordinary "not a git repository" message. This applies
to the bare working directory too, not just to `--project`, since `repoRoot`
is the one function both paths share.

PINNED, WITH THE COVERAGE STATED PRECISELY BECAUSE IT IS UNEVEN. All three
of `resolveProjectRoot`'s usage-error branches -- missing, not a directory,
outside any repository -- are driven through the real, built CLI on the
`run` command in tests/cli.test.ts, under "conductor run --project (issue
#55)", each asserting exit 2, the path named in `stderr`, and no stack
frame; the same suite pins the `.git`-directory message separately. `init`'s
own wiring is pinned separately, under "conductor init --project (issue
#55)": that a real `init` run writes the policy file and the manifest into
the named repository and not into the cwd it was invoked from, that a
`--hook` init writes byte-identical hook content whether or not `--project`
was given (the flag moves WHERE init writes, never WHAT), that `--revert
--project` finds the manifest in the named repository rather than the cwd,
and that a directory outside any git repository is refused naming the path.
`init` is NOT separately pinned for the missing-path and not-a-directory
branches, because both commands call the same `resolveProjectRoot` on the
`--project` path and `run`'s suite already exercises both against the
shared function; this is stated here rather than left implicit, per this
file's own rule that an admitted gap is worth more than a citation that
quietly walks past one. The NO-FLAG regression itself -- a plain `init` and
`init --revert` outside a repository, and `--adopt` without `--hook`
outside a repository -- is pinned directly under "conductor init without
--project (regression guard, issue #55)", against the exact JSON body and
conflict reason `planInit`/`revertInit` return, not merely against the exit
code, because the exit code alone was still 2 on both the correct and the
regressed behaviour and would not have caught this. The
subdirectory-resolves-to-top and relative-resolves-against-cwd cases, and
running from an unrelated cwd producing a byte-identical report to running
inside the repository, are pinned on `run` only, for the same reason:
`init`'s own repository-root discovery, `repoRootOf`, is a separate
function from `run`'s `repoRoot` and is exercised by `init.test.ts`'s
existing suite on its own terms; this section's claim is only that
`--project` reaches `init` correctly, which the `init`-specific tests above
establish, not that it re-proves `repoRootOf` itself.

## The comment and the job verdict come from the same run

New with the verdict token (issue #85). The pull request comment, the
verdict token printed under it, the job summary line, the `verdict` output
and the job's exit code are all ONE run's answer. (When a step before the
gates failed there was no run, and that step writes the could-not-run
itself: "A step that stops the run before the gates says could-not-run",
above.) Until this change the
comment step re-ran conductor purely to render text, because a run has one
format, so the job's exit code came from the first run and the comment's
verdict from the second, and the two could disagree whenever a gate's answer
was time or network dependent (dep-guard's online lookups run under a
deadline budget). A token copied from that comment would have been a token
for a run that did not decide the job.

THE RULE. The run that sets the exit code is the run that writes the text
report: `conductor run --format sarif --text-report PATH`, one invocation. The run
that decides spawns each gate once, and the preview in the same invocation
may spawn a previewed gate once more; the preview never reaches the token,
the exit code or lines 1 to 4 of the full (`--verbose`) report, and in the
one-line clean form the primary report is a byte-for-byte prefix (`--text-report` in src/cli.ts renders
the SAME `RunResult` a second time and never calls `runAll` again). Pinned
by tests/run.test.ts ("a preview that throws leaves the exit code, the
verdict token and lines 1-4 identical to the run without it") and
tests/output-text.test.ts ("prints the preview after the verdict and leaves
lines 1 to 4 and the token alone"). The gates step in
action.yml reads the token from line 2 of that file for the summary and the
`verdict` output, and the comment step posts that file, cut by
`truncateReport` (scripts/lib/pr-comment.mjs) to 60000 characters with the
preview block cut first, and invokes conductor ZERO times on that path. The token function
(`verdictToken`, src/output-text.ts) and the process exit code
(`applyAdvisory`, src/cli.ts) take the same `advisory` boolean from the same
call site, so the label and the process exit code agree by construction in
the CLI. The report is written LAST, after the SARIF log, and is deleted
again if any write throws, so a run that exits 2 by write failure leaves no
text report. In the action, a token that does not match the exit status is
never published: the gates step accepts a token only as one of the pairs
status 0 with pass, nothing-checked, advisory-blocked (N) or
unenforced-findings (N), status 1
with blocked (N), status 2 with could-not-run, and otherwise publishes
could-not-run (non-zero status) or unknown (status 0) and deletes the report
file, so the comment step says it produced none.

REPORT FILES ARE NEVER WRITTEN THROUGH A SYMBOLIC LINK. `--output` defaults to
`conductor.sarif` in the checkout, and a pull request can commit a symlink of
that name pointing at a hook, `.git/config` or a runner file. `writeReportFile`
(src/cli.ts) lstats the final path and refuses a link, dangling or not, with a
could-not-run exit (2), and opens with O_NOFOLLOW where the platform has it so
a link swapped in after the check is refused by the kernel. Applies to
`--output` and `--text-report` alike; the refusal for the text report happens
before its cleanup path is armed, so a refused link is never unlinked. Only the
FINAL path component is covered: a symlinked parent directory is not, which is
a known limit. Pinned by tests/cli.test.ts ("refuses an --output that is a symlink, leaves its target untouched, and exits 2"), tests/cli.test.ts ("refuses a dangling --output symlink too, so it cannot create a file at its target") and tests/cli.test.ts ("refuses a --text-report that is a symlink, leaves its target untouched, and exits 2").

THE TOKEN DECIDES NOTHING. `verdictToken` reads `result.exitCode`, which
`composeExitCode` already produced, and the `enforce` flags already on the
gates. It is a label for the umbrella's own exit decision, never a verdict
about a gate, so the rule in AGENTS.md (the umbrella never decides a gate's
verdict for it) is untouched. Precedence: could-not-run, then blocked or
advisory-blocked, then unenforced-findings, then nothing-checked, then pass.
`unenforced-findings` exists because `composeExitCode` ignores `enforce: false`
gates, so a run whose only blocking findings sit on one exits 0; calling that
`pass` would hide exactly what the exit code hid. `nothing-checked` is the same
rule for the other silent exit 0: a run where no gate ran at all (none enabled,
or every one deferred, tree-unchanged or skipped) keeps its exit status of 0 but
is labelled `nothing-checked`, never `pass`, because a run where no gate ran at
all is not clean whatever the exit code says. Pinned by tests/verdict-token.test.ts
("is nothing-checked, never pass, for a run with no gate at all (exit stays 0)") and tests/action.test.ts (the closed-set pair
check).

Since 2026-10-13 (audit finding F4) the same token covers a run where gates
DID run and every one of them checked nothing: a gate with
`conductor/nothing-to-scan`; osv-scanner whose every handed lockfile parsed
to no packages (its exit 128, which the runner marks with the run detail
`packages-read 0`, so a sole lockfile rewritten to `{}` is labelled exactly
like no lockfile at all); or the intent gate with no contract to check
against. Before, one vulnerabilities gate with no lockfile it reads printed
`pass` beside a verdict sentence saying it had nothing to scan. The token
and the verdict sentence share one predicate, `gateCheckedNothing`
(src/output-text.ts), so they cannot disagree; in that state the sentence
reads "nothing was checked" and the one-line clean summary is not used. Not
`could-not-run`: that token is exit 2 by construction (the action's pair
check refuses it beside status 0), and a repository with nothing to scan
must stay exit 0, so the existing exit-0 token whose meaning is "nothing was
verified" is the one that fits; no new token and no change to the closed
set. The PARTIAL-empty case (audit finding F2: some handed lockfiles read,
one parsed to nothing) shares the `conductor/lockfiles-empty` code but never
carries `packages-read 0`, so that gate counts as having checked something;
the marker, not the diagnostic code, is what the predicate reads. Pinned by
"is nothing-checked, never pass, when every gate that ran scanned nothing
(audit F4)" and "is nothing-checked when every lockfile handed over parsed
to no packages, and pass when only some did" in tests/verdict-token.test.ts,
and by "labels a run whose sole lockfile is {} nothing-checked, the same as
a run with no lockfile" in tests/gate-runner.test.ts.

The same predicate words the per-gate "not enforced" note (audit
2026-10-28, N5). An unenforced gate that checked nothing (a push-mode
intent gate with no contract, above all) used to get the clean note "It
found nothing to block on here"; `enforcementNote` (src/output-text.ts)
now says it checked nothing, in the verdict sentence's own words, and that
this is not a clean result. Pinned by tests/output-text.test.ts ("does not
word a push-mode intent run with no contract like a clean result" and
"keeps the clean wording for an unenforced gate that did check something").

AN INTENT GATE WITH A CONTRACT AND NO CHANGED PATHS is in `gateCheckedNothing`
too (`intentEmptyChangeSet`, src/output-text.ts). It reads the path count the
preparation worked out, and never fires for a gate that blocked, which covers one
that could not run: every could-not-run outcome carries a blocking finding.
So a branch the named base already carries gets "ran on an empty change set"
rather than "every enabled gate ran", and the one-line summary is not used. The
SARIF log carries the same sentence as the notification
`intent-guard/empty-change-set`. No exit code changes. The clause has no effect on
the text report, whose earlier branches sort those gates first; the notification
reads the predicate directly, and that is where the tests below go red. Pinned
by "is nothing-checked when it is the only gate, and exits 0 as before", "never
words a block on an empty change set as checked nothing", "raises no empty-change-set
notification for a gate that could not run" and "says so in the SARIF log with the
words of the verdict, as a notification and never a result" in
tests/intent-run.test.ts.

A DEP-GUARD OR VAULT-GUARD RUN THAT SCANNED NOTHING is in `gateCheckedNothing`
too, through `GateOutcome.nothingScanned`. Before, `run --staged` with nothing
staged printed the one-line clean summary and the token `pass`, the same as a
run that scanned a staged change. `nothingScanned`
(src/gate-runner.ts#nothingScanned) is called on the clean branch of `runGate`
only, after the findings and the exit code are fixed, and returns a reason
from a closed set of two (src/gate-runner.ts#NothingScannedReason) with a
`conductor/nothing-scanned` diagnostic (src/rule-ids.ts#NOTHING_SCANNED), or
null. It states two facts and no more. `staged-set-empty`: the run was
`--staged`, the gate was handed `--staged`, and git reports no staged change
(src/gate-runner.ts#stagedSetEmpty, which is null when git cannot say, and
null is reported as nothing at all). `zero-files-reported`: vault-guard's
own output says it scanned 0 files, staged or not. vault-guard's count
outranks the index, so a count above 0 is never called nothing; dep-guard
gives no count, so it is marked only on an empty staged set, and only when
its output carries no `run.deny`. dep-guard judges its deny list against
every declared dependency on every run, an empty staged set included, and
prints `run.deny` only when a non-empty list applied, so with a list in
force the gate checked something and is never called nothing. A gate that
blocked or reported a finding is never marked, and the blocked reading is the
product profile's, handed in, not an exit code compared here. Only those two
products: the intent gate and the two external tools have their own
checked-nothing states, above. The report then says it on every surface
from that one field: the gate's section prints the diagnostic; the head
block ends with a fixed line per reason with the number of gates
(src/output-text.ts#nothingScannedLines, placed by
src/output-text.ts#renderText, see the head block below); the gate line
ends `, checked nothing`;
the verdict sentence names the gate; the job log line says `ok, nothing
scanned`; and the SARIF log carries the diagnostic as a notification with the
reason in its details, never as a result. The token is `nothing-checked`
when every gate that ran checked nothing and `pass` otherwise, by the shared
predicate. No exit code changes, no finding is added, and the diagnostic's
class is `diagnostic`, which never counts toward the exit code. Whether
anything is staged is asked with `--ignore-submodules=none`, so a staged
submodule bump counts whatever a committed `.gitmodules` says, and of the
index git is pointed at, `GIT_INDEX_FILE` included. On a run where every
gate that ran was handed an empty staged set and nothing else is to be
said, a report without `--verbose` is one line
(src/output-text.ts#nothingStagedOnly); `--verbose` and the `--text-report`
copy (`fullWhenNothingStaged`) are the full report, and the token is
`nothing-checked` either way. Pinned by "marks both gates on a --staged
run with nothing staged, and leaves the exit code at 0", "marks neither
gate when something is staged and vault-guard scanned it", "never calls a
run nothing when vault-guard's own count is above 0, even with nothing
staged", "never calls dep-guard nothing when its deny list applied, even
with nothing staged", "never marks a gate that blocked or found something,
whatever is staged", "says nothing when git cannot say what is staged",
"exits 0 either way: the note is words only", "prints the full report
under --verbose, and says why on the last line of the head block", "keeps
the token pass when another gate did scan something, and names the one
that did not", "carries the note in the SARIF log as a notification with
its reason, never as a result", "registers the note as a diagnostic, and
the run exits as if it were not there", "counts a staged submodule bump,
even when a committed .gitmodules says ignore = all", "reads the index the
commit is made from, a temporary one included, as git commit -a hands a
hook" and "gives the full report with the nothing-checked token under
--verbose and in --text-report" in tests/nothing-scanned.test.ts.

A DIRECTLY SPAWNED INTENT GATE THAT CHECKED NOTHING IS REPORTED LIKE THE
PULL-REQUEST SKIP (issue 103). intent-guard 1.10.4 keeps JSON status `ok`
with require-frozen off and no contract and adds a top-level `skipReason`.
`readSkipReason` (src/normalize.ts#readSkipReason) records a non-empty one in the
run details; a skip that carries any finding, a `skipped` status with no
reason, and a non-string reason are refused as unparseable, and a `blocked`
result stays blocked whatever it says. The status check
(src/normalize.ts#normalizeIntentGuard) accepts `skipped` as the one added value, read the
same as `ok` plus `skipReason`, so the gate can move to a distinct status
later; every other unknown status is still unparseable. The gate stays in
`result.gates`, since it ran. `intentCheckedNothing`
(src/output-text.ts#intentCheckedNothing) is the one predicate the verdict token, the
verdict sentence, the one-line summary (the "Nothing to check against"
clause, src/output-text.ts#summaryLine) and the SARIF `intent-guard/no-contract`
notification (`ranAndCheckedNothingNotifications`,
src/output-sarif.ts#ranAndCheckedNothingNotifications) read, so text, the pull request comment (the
text report, fenced) and SARIF agree; it never fires for a gate that could
not run or blocked. Pinned by tests/normalize.test.ts ("accepts status
skipped with a skipReason, and reads it exactly as ok plus skipReason",
"rejects status skipped that carries a blocking finding" and "still rejects
any other unknown status") and tests/intent-run.test.ts ("is the
intent-guard/no-contract notification in SARIF, the id the pull-request
skip uses, and never a result", "names the intent gate on the one-line
summary beside a clean gate, as the pull-request skip does", "never
files a missing contract that BLOCKED as checked nothing" and, for the
pre-1.10.4 shape with no skipReason and its fallback SARIF sentence,
"reports an older intent-guard that found no contract with require-frozen
off, and sends no skipReason, the same way").

The gate's own row in the text report for that state carries the skip reason
(the gate's, or the same fallback sentence SARIF uses) and none of the drift
or budget fields, since no scoring ran and the normalizer's drift default
would otherwise print as a drift verdict (src/output-text.ts#INTENT_SCORING_KEYS,
issue 174). Pinned by tests/intent-run.test.ts ("prints the skip reason on
the gate row and no drift fields, since no drift ran (issue 174)" and "keeps
the drift fields on the row of an intent gate that did score").

THE ONE PLACE A SECOND RUN REMAINS, and why. The action installs whatever
`conductor-version` says, and a version older than the one that added
`--text-report` exits 2 on the unknown option. The gates step therefore asks
the installed binary (`run --help` contains `--text-report`) rather than
comparing version numbers: the backward-pin rule in the validate step only
guards `pull_request` events and compares against `TAG_CONDUCTOR_*`
constants that move with a release, so it does not by itself guarantee the
flag. The every-event floor (`FLOOR_CONDUCTOR_*`) is set for another reason
and is not tied to the release that added the flag, so it does not
guarantee it either. An older binary gets no token and the comment step's old render run,
marked by the `report-fallback` step output. That path reads no token (its
one verdict is the could-not-run for a conductor that failed its help
request and then exited neither 0 nor 1), so the
comment/verdict agreement claimed above holds for every installed conductor
that has the flag and, by construction, says nothing for one that does not.

WHAT IS AND IS NOT CLAIMED. Pinned by execution in tests/action.test.ts
(the gates step run against a conductor shim: token and exit status for pass,
blocked, could-not-run and advisory-blocked; the token read from line 2 only;
CR, LF and tab flattened before GITHUB_OUTPUT and the summary, and the result
checked against the closed set and the exit status; the exit
status kept when the summary cannot be written; the fallback for a binary
without the flag) and tests/action-pr-comment.test.ts (zero conductor
invocations when the gates step wrote a report). Mutation-checked: making the
gates step `exit 0` after the summary, and putting a conductor run back on the
comment step's primary path, each turn a named test red. NOT claimed: that the
token in a comment matches the job when the gates step wrote no report (the
comment then says it produced none), or that a clean non-verbose one-line
summary carries a token (it is one line by design; the action always passes
`--verbose`).

THE TEXT REPORT'S PER-GATE CAP HIDES LINES, NEVER FINDINGS (phase 3, item
3.3). Without `--verbose` a gate section prints its first
`FINDINGS_SHOWN_PER_GATE` (src/output-text.ts#FINDINGS_SHOWN_PER_GATE) entries, blocking first, and
rolls the rest into one line counting them (src/output-text.ts#gateSection). The cap
is applied inside `gateSection` only, after every number on the report has
already been taken from `gate.findings`: the inventory line, the verdict
sentence, the verdict token and the exit code (composed in exit-codes.ts,
which never sees the text report) all count every finding, and SARIF renders
every finding whatever the cap. The osv-scanner grouping beside it (one line
per advisory on one installed package, across lockfiles) is the same kind of
thing: presentation over unchanged findings. Pinned by "never drops a capped
finding from the counts, the verdict, the token or SARIF" and "keeps every
finding behind a grouped line: the count line, SARIF and the verdict are
unchanged" in tests/readable-reports.test.ts. The rollup counts FINDINGS
under the hidden lines, not lines, which differ exactly when a hidden osv
line groups several lockfiles: pinned by "counts findings, not lines, when
the hidden osv lines group several lockfiles" in the same file (audit
2026-10-18 N2; counting entries instead of findings turned it red, and it
was the only test to go red).

A GATE SECTION BOUNDS ITSELF IN ONE PLACE, AND A CUT IS ALWAYS SAID. The
longest printed field (src/section-caps.ts#FIELD_CHARS_MAX), the most rows a
section lists under `--verbose` (src/section-caps.ts#SECTION_ROWS_MAX) and
the words for both cuts (src/section-caps.ts#capField,
src/section-caps.ts#moreNotShown) are in src/section-caps.ts and nowhere
else. The section of a gate that ran and of one that could not
(src/output-text.ts#gateSection), the partial results
(src/output-text.ts#partialReportLines) and the preview's sections
(src/output-text.ts#previewGateSection) all use them. Four things hold:

- The cap comes before every cleaner the report applies to the field, so no
  escape a cleaner writes is cut in half; and a cut goes through neither a
  surrogate pair nor an escape sequence already in the text. Pinned by
  tests/section-caps.test.ts ("escapes what is left of a cut message whole"),
  tests/section-caps.test.ts ("is cut before it is escaped: %s"),
  tests/section-caps.test.ts ("is never cut through a surrogate pair") and
  tests/section-caps.test.ts ("is never cut through %s").
- In a field this cap covers, gate text cannot produce the notice
  `[truncated by conductor, N characters in total; ...]` byte for byte: its
  opening words in a gate's text get a space after the bracket. Byte for byte
  and no more: an invisible character or a look-alike letter inside those
  words, in a field that is not also escaped, is not caught. Pinned by
  tests/section-caps.test.ts ("that quotes the notice does not read as cut, and a cut one is still marked: %s") and
  tests/section-caps.test.ts ("cannot carry the notice"). The cap does not
  cover, and the exact notice can come through from gate text in: the
  `gate said:` line (160 characters at most), the file lists on the facts
  line (osv-scanner's lockfiles among them), the head block's finding lines,
  and a proposed line in the pull-request-mode block.
- It sends a reader to SARIF only where SARIF has the text. It does not for a
  gate's version, a stderr, a partial result, a preview, the threshold, the
  intent note, or a gate's own note other than intent-guard's warning. For
  the detail of a gate that could not run, and the path and reason of a base
  comparison that was unavailable, it does when a finding or a conductor note
  that SARIF carries repeats the text whole, and otherwise does not. Pinned by
  tests/section-caps.test.ts ("is cut, and sends the reader where the whole of it is: %s (%s)"),
  which holds the notice of each to the SARIF log, and by
  tests/section-caps.test.ts ("is cut in the header: the gate's version"),
  tests/section-caps.test.ts ("cuts a 2 MB message, and SARIF still has it whole"),
  tests/section-caps.test.ts ("lists at most the row cap under --verbose, and does not send the reader to SARIF, which has none of them") and
  tests/section-caps.test.ts ("cuts a 2 MB message and does not send the reader to SARIF, which has no preview finding").
- Counts count findings, never rows, and the step summary reads a cut field as
  it reads one of exactly the cap: the field it takes for one word (a rule id,
  a package at its version) carries the notice joined with hyphens. One
  exception, on text no gate is known to print: it takes a severity for
  letters only, so a REPORTED finding whose severity is over the cap leaves
  the summary unbuilt, as it does any line it cannot read. Pinned by
  tests/section-caps.test.ts ("leave the step summary unbuilt for a reported finding whose severity is over the cap, and only then"),
  tests/section-caps.test.ts ("counts every one of 5,000 findings whose fields are all too long"),
  tests/section-caps.test.ts ("lists at most the row cap under --verbose, and counts the rest in the line the summary reads"),
  tests/section-caps.test.ts ("is the same for a cut message, path or rule id of a reported finding"),
  tests/section-caps.test.ts ("is the same for a cut package name or version of an osv-scanner advisory") and
  tests/section-caps.test.ts ("takes nothing from a cut field that holds the lines it looks for").

NOT claimed: that a section is small. The row cap is 200,000, because the
tests of issue 297 (below) promise that many findings and stderr lines whole,
so 5,000 ordinary findings still print in full. Nor that a LINE is small: a
list on one line (the paths of a finding, the lockfiles of an advisory, the
twins of a secret) may hold many items, each under the cap, and be megabytes
long. Also not capped here: the
number of note lines and base-comparison lines, and the file lists on the
facts line, which the summary counts or matches whole; the pull-request-mode
block, whose lines the head block points at by number; and the size of the
comment (scripts/lib/pr-comment.mjs#truncateReport) and of the summary
(scripts/lib/summary.mjs#SUMMARY_LIMIT), which bound a whole document and not
a field or a row.

NO REPORT PUSHES A LIST WHOSE LENGTH THE INPUT DECIDES BY SPREADING IT
(issue 297). A spread into a call passes each item as its own argument, and
a call takes only so many (about 125,000 on Node 22): past that it throws
"Maximum call stack size exceeded", and the run exits 2 with no report at
all, the text report and the SARIF log alike, since the SARIF log is
written only after the --text-report is rendered. A gate section is such a
list: a gate that could not run prints its stderr into it one line per
line, and --verbose (which the Action always passes) prints every finding.
renderText appends each gate section, and the pull-request-mode block (one
line per proposal), with src/append-all.ts#appendAll, a loop. The step
summary appends its run-level lines one push at a time
(scripts/lib/summary.mjs#summaryLines); that list is short today, since the
summary counts proposals rather than listing them, so this is defence only. The spreads left in those files
are of lists a gate count, a fixed handful of lines, or a cap bounds.
Pinned by tests/large-gate-section.test.ts ("text, --verbose: a 200,000-line stderr is printed whole and the run still exits 2 with a report"),
tests/large-gate-section.test.ts ("text, --verbose: 200,000 findings in one section are all printed"),
tests/large-gate-section.test.ts ("text, --text-report beside SARIF: a 200,000-line stderr is written whole to the file"),
tests/large-gate-section.test.ts ("SARIF, --verbose: a 200,000-line stderr gives one gate-failed result and exit 2")
tests/large-gate-section.test.ts ("SARIF: 200,000 findings in one section give 200,000 results")
and tests/large-gate-section.test.ts ("text: 200,000 proposals in pull-request mode are all printed"); the first three
fail on the gate-section spread and the last on the pull-request-mode block's.

The same rule holds in the pipeline. In src/gate-runner.ts#spawnAndRead the
lists with one entry per file are appended with src/append-all.ts#appendAll:
the nested osv-scanner.toml proposals, the requirements files the pin check
names, the base lockfiles no longer tracked, and the base comparison's notes.
A spread there did not lose the report: src/gate-runner.ts#runGate catches
the throw, so the gate read as could-not-run (`unparseable-output`, detail
"Maximum call stack size exceeded") on input it had no other trouble with.
The base comparison's lines in the text report, the non-advisory verdicts in
src/normalize.ts#normalizeOsvScanner and the longest shared token in
src/intent-spec.ts#selectByBranch are loops too; no real run is known to
make those three long enough, so no test drives them. Pinned by
tests/large-pipeline-spreads.test.ts ("reports 150,000 requirements files the pin check left out"),
tests/large-pipeline-spreads.test.ts ("notes 150,000 base lockfiles the pull request no longer tracks")
and tests/large-pipeline-spreads.test.ts ("carries 150,000 proposals about nested osv-scanner.toml files").
The call spreads left under src/ are of lists bounded by the number of gate
roles, a fixed number of lines or files, the depth of the base config's
[extend] chain, or the length a path can have on disk.

INIT ENABLES AN EXTERNAL GATE ONLY WHEN ITS BINARY IS FOUND, AND SAYS CI MUST
INSTALL IT (phase 3, item 3.4). `renderPolicy` writes `enabled: true` for a
role only when `detectGates` found its binary (src/init-policy.ts#renderPolicy), and
under an enabled external gate (a product whose profile is not `managed`) it
writes a comment that CI must install that tool (src/init-policy.ts#renderPolicy),
because nothing in this family installs gitleaks or osv-scanner and a run
without it is `conductor/gate-missing`, exit 2. init prints a WARNING line
saying the same. Init never rewrites an existing policy file; on one it only
lists the roles the file lacks. Pinned by "writes an external gate enabled
only when its binary is found, with a CI comment in the file" and "names each
role the file lacks, with the two lines that add it, and leaves the file
alone" in tests/init-phase3.test.ts.

OSV-SCANNER STDERR IS UNTRUSTED TEXT, AND NO CONTROL BYTE FROM IT REACHES A
REPORT (phase 3 review, B1). `osvSuppressions` (src/normalize.ts) reads the
osv-scanner.toml suppression lines from stderr, where osv-scanner 2.4.0
prints a reason verbatim, newlines and escape bytes included, so a reason can
forge a line of its own. Only an id of advisory-id shape is read, and every
id and reason is cut to printable ASCII before it reaches the
`suppressed-by-osv-scanner.toml` fact, which the text report prints
uncleaned; a count that is not a safe integer is ignored. An id-shaped forged line made of printable text is still read and listed; that is display only and feeds no count, verdict or exit. Pinned by "never
lets a control byte from osv-scanner stderr reach the fact, the text report,
SARIF or the comment body (B1)" in tests/readable-reports.test.ts.

THE HUSKY FRESH-CLONE REDIRECT FIRES ONLY WHEN core.hooksPath IS NOT SET AT
ALL (phase 3 review, B2). A `core.hooksPath` set to `.git/hooks` by hand is
the default directory but is configured, so git runs `.git/hooks` and init
writes there; only an unset `core.hooksPath` with husky declared in
package.json or a tracked `.husky/` sends the hook to `.husky/pre-commit`.
Pinned by "does not redirect when core.hooksPath is set explicitly to
.git/hooks, the path git then runs (B2)" in tests/init-phase3.test.ts.

## The head block: what reaches the step summary and the top of the comment

New with the per-gate summary line (issues 105, 144 and 102). The step
summary and the pull request comment render markdown, and the text report
carries text a pull request can choose (a path, a package name, a rule a
user pattern named, a finding's message). So a line of the report reaches
either surface outside the fenced report only under one of two rules, and
which rule each line is under is written here.

THE HEAD BLOCK IS READ BY POSITION. Every full text report starts with the
version line, the verdict-token line, the run-level fixed lines, one line
per gate, then the named findings, then, on a run that read its rules from a
trust base, one pointer line, then, on a blocked run, one next-step line per
gate that blocked, then at most two nothing-scanned lines, contiguous and in
that order (src/output-text.ts#headerLines, and
src/output-text.ts#renderText for the pointer line, the next-step lines and
the nothing-scanned lines). The gates step
(action.yml#runs.steps.gates) and the comment poster
(scripts/lib/pr-comment.mjs#headBlock) each read from line 3 for as long as
the whole of each line matches a shape they hold, and stop at the first line
that does not; neither searches the report. A line further down, in a gate
section, is never copied for what it looks like, whatever it looks like. The
gates step does copy three things from further down, the control-change
count line, the `proposed` lines and the preview's count line, and it reads
them at the line numbers the head block gives, never by looking for them:
THE POINTER LINE, below. Pinned by
tests/action.test.ts ("never copies a gate-shaped line from below the head
block, where a finding can write one"), tests/action.test.ts ("takes no count line, proposed line or preview line the head block does not point at, wherever it is") and scripts/tests/pr-comment.test.mjs
("never lifts a line from below the head block, where a finding can write
one"). The stop was mutation-checked before the 2026-12-08 change to the
gates step's loop (turning the stop into a skip, in the gates step and in
`headBlock` separately, turned three named tests red each time); the gates
step half has not been re-run against the loop as it is now.

EVERY LINE OF THE TEXT REPORT IS ONE LINE CONDUCTOR COMPOSED (audit
2026-12-08, M1). The report carries text a gate or the scanned repository
supplied, and before this a line feed in it started a report line of its
own: a dependency name, an allow value quoted in a gate's proposal line, a
file name in a finding's message. `renderText` now finishes every report it
returns in one place (src/output-text.ts#finishReport), on all three of its
paths (the full report, the one-line summary and the compact refusal), and
that place puts each entry of the list of lines through `oneLine`
(src/escape.ts#oneLine) before joining them. `oneLine` is the one
definition of what can end a line: every C0 control character (line feed,
carriage return, tab, vertical tab, form feed, escape), DEL, every C1
control character (NEL, U+0085, among them) and the Unicode line and
paragraph separators (U+2028, U+2029). Each becomes one space, which is
what `cleanOutputLine` (src/gate-runner.ts#cleanOutputLine) always wrote for
gate text in the job log and is now built on the same function; nothing is
cut. So an entry is exactly one line of the report, and the front of each
line is conductor's own words: a finding's message is behind six spaces, a
`proposed` line exists only where `trustBaseLines`
(src/output-text.ts#trustBaseLines) composed one, and there is one
`verdict:` line. A package name is also escaped as a path is
(`subjectLabel`, `osvSubject`), so a line feed in one shows as `\u000a`.
SARIF is untouched and keeps every character: a JSON string escapes its own.
Because the pass is over whole lines and not over chosen fields, a field
added to the report later is covered without anybody remembering to. The
fields it covers today, each carried by the test below: a finding's rule,
message, package name, manifest, file, paths, contract category,
fingerprint, commit, twin list, version and fixed version; a gate's
version, binary candidate, could-not-run detail, stated reason, stderr
excerpt, run facts (keys and values), threshold, diagnostics and notes,
skip reason, version-skew fields, own-option note and base-comparison ref,
paths and reasons; the intent contract path, spec, plan, base ref, note and
convention-match words; a skipped gate's detail; the trust-base ref, the
refusal text, each proposal line, the withheld reason and the
node_modules path; and the preview's lines. Pinned by tests/escape.test.ts
(describe block "oneLine"), one case per class of character, and by
tests/output-text.test.ts ("prints as many lines for hostile text in every field as for plain text there",
"leaves no line-breaking character and no forged line anywhere in the report" and
"keeps the one-line summary of a clean run one line, whatever the ref is called").
NOT covered, and unchanged: a character that is not a control character or
a line separator. A bidi override or a zero-width character in a primary
gate message keeps its place (the known limit under the preview, above),
and `::` in the body of the primary report is not broken up, as it is in
the head block's finding lines, the job-log lines and the preview.

THE POINTER LINE, AND THE THREE THINGS READ THROUGH IT (same audit). The
step summary shows the control-change count line, the `proposed` lines and
the preview's count line, which sit below the gate sections. The gates step
used to find them by reading every line of the report for those shapes: it
took the first line shaped like a count line, counted every line shaped
like a proposed line, and stopped at the first line equal to the preview
header. With line breaks in a dependency name a pull request could
therefore make the summary say `0 control change(s)` and drop the real
`proposed` lines, and could put a `verdict:` line into the report body; the
audit ran it. The exit code, the verdict token, the head block, SARIF and
the job-log lines were not affected. Two things changed, and either alone
closes the case the audit ran:

- conductor says where the lines are. The line of the head block directly
  under the named findings, on a run that read rules from a trust base
  (only the next-step lines and the nothing-scanned lines come under it), is
  `control-changes: count at report line A; N proposed, at report lines F to L; verdict at report line V`
  (`0 proposed` with no range when there are none;
  src/output-text.ts#controlChangesPointer). It is a closed shape, fixed
  words and line numbers. The numbers are computed in `renderText` from the
  finished list of lines, the same list `finishReport` joins, so entry N is
  line N whatever the text is. The preview block comes directly after
  the verdict sentence (a blank line, the header, its count line) and
  nothing is ever printed between the two, which is
  why the line names the verdict and not the preview: every line above the
  preview is then the same with a preview and without one. The one thing
  printed after the preview is the `what to do:` lines of an exit 2 run
  (below).
- the gates step reads those lines and no others. It accepts the pointer
  line only as the line after the per-gate lines and the findings block
  (followed by nothing but the next-step lines and the nothing-scanned
  lines, in the closed shape whole, a number of at most
  seven digits with no leading zero), reads at most one, and uses it only
  when it is consistent: the count line below the head block, the proposed
  lines below the count line and as many as it says, the verdict line below
  both. It then reads the report by line number. The line at A must match
  the count shape, each line from F to L must match the proposed shape with
  one of the six product names, and a rest holding a backtick or anything
  outside printable ASCII is replaced, as before. A line that is not what
  the pointer said is replaced by a placeholder and a pointer that is not
  consistent by one line saying the control changes could not be read:
  neither is dropped in silence, since the head block said they are there.
  The preview's count line is copied only when the line two under V is the
  preview header, whole, and the line after it has the fixed shape.
- a missing pointer is said, not left out, where one is owed (review of
  M1). conductor writes the pointer line on every report of a run that
  read its rules from a trust base, and on no other: a run with no trust
  base, and a run whose trust base was refused or not given, has none
  (it prints a fixed `trust-base:` run-level line in the head block
  instead). So the gates step notes whether it passed `--trust-base` (the
  `trust-base` input set, or `GITHUB_BASE_REF` set with the commit id the
  fetch step published), and when it did, the head block carried no
  `trust-base:` line and the scan read no pointer, the summary says the
  control changes could not be read, with a line telling the reader to
  read the report. That covers a conductor older than the pointer and a
  newer one whose head block has a line this Action's shapes do not know,
  where the scan stops above the pointer. A run with no trust base shows
  no control-changes block and no placeholder.
- each copied `proposed` line is cut to 1000 bytes, its last three bytes
  `...` (the marker `summaryField` uses), and kept whole at 1000 or under.
  The count line was already refused over 700 and the preview's line over
  200, but a proposed line carries an allow value a pull request writes,
  of any length, and GitHub drops a step summary over 1 MiB whole, verdict
  included: 50 proposals with a 30,000-character allow value made a 1.5 MB
  summary. At 1000 the 50 lines are at most about 51 KB, and the whole
  summary stays under about 120 KB at worst (the head block scan reads at
  most 100 lines of at most 600 bytes, the count line is at most 700, the
  preview line 200, and the rest is fixed words and one SARIF path of at
  most 200).

WHY A PULL REQUEST CANNOT FORGE OR SUPPRESS THEM. The pointer line cannot be
written by anything but conductor: it is read by position at the end of the
head block, every line above it there is a closed shape or a `finding:` line
whose fields went through `summaryField`, and no report line can contain a
line feed. The numbers on it are right for the same reason, so they name the
lines `trustBaseLines` and `verdict` composed. And a line anywhere else in
the report is not read by this block at all, so its shape does not matter.
What a pull request can still influence in the summary is what it could
always influence by really proposing something: how many `proposed` lines
there are, and the text after the product name on each, which is the gate's
own description of the change (an allow value included) on one line, cut
to 1000 bytes, replaced when it is not printable ASCII or holds a
backtick; and the fields
of the named findings, under rule two below. With an Action older than the
pointer and a conductor that prints it, the old search still runs, over a
report that no longer holds a forged line. With a conductor older than the
pointer, on a run handed a trust base, the summary has one line saying the
control changes could not be read, and no preview line (the report and the
comment still carry them). On a pull request the validate step refuses a
`conductor-version` below the `TAG_CONDUCTOR_*` constants in action.yml.
As of v1.0.0 those constants and the input's default were 1.0.0, the first
conductor that writes the pointer (they have only risen since), so a pull-request run can no longer
pair the Action with a conductor older than the pointer, and only an
explicit trust-base input off a pull request could. Since v1.5.0 that is
refused too: the every-event floor in the same step (`FLOOR_CONDUCTOR_*`)
refuses a `conductor-version` below 1.5.0 on any event. Between the fix and
v1.0.0 those constants were still 0.19.2, which writes no pointer, so a
trust-base run of the Action at a commit in that range shows the
could-not-be-read line rather than the control changes.
Pinned by tests/action.test.ts (describe block "a pull request that writes line breaks into the report (audit 2026-12-08, M1)"),
one test per shape the audit forged, each rendering a hostile run with
`renderText` and reading it with the step's own script; by
tests/action.test.ts ("reads the lines the pointer names and not a line of the same shape above or below them",
"reads the pointer line only as the last line of the head block, and only one",
"copies no pointer line that is not the closed shape whole, a leading zero included",
"says the control changes could not be read when the pointer names lines that cannot be them",
"says so, and copies nothing, when a line the pointer names is not a count line or a proposed line",
"says the control changes could not be read when a trust-base run has no pointer line in its head block",
"shows no control changes and no placeholder when a run with no trust base has no pointer line",
"cuts a proposed line over 1000 characters to 1000 with a ... marker, and keeps 50 of 30000 under 1 MiB" and
"copies a preview line only when the header is exactly two lines under the verdict line the pointer names");
and by tests/output-text.test.ts ("points, from the head block, at the real count line, proposed lines and verdict sentence" and
"prints no pointer line without a trust base, or when the trust base gave no rules").
Checked by hand on 2026-12-08: with the gates step of the commit before
this change and the renderer as it is now, ten of the tests above fail; with
the step as it is now and the `oneLine` pass and the package-name escape
taken out of the renderer, all three audit-shape tests fail.

THE POINTER IS FOR THE ACTION, NOT FOR A REVIEWER (issue 264). It stays in
the text report, at the one place the gates step reads it, and nothing about
how the step reads it changed. The step summary never copies it: the step
writes its own `control changes:` block from the lines it names. The comment
poster leaves out of the report it collapses the one line its head-block
reading passed over as the pointer (scripts/lib/pr-comment.mjs#buildCommentBody),
by position, and nothing else: a line of the same shape below the head block
is shown as written, and a pointer that is not the closed shape whole ends
the head block and stays. The line numbers on the pointer count lines of the
report file, which is unchanged, so the comment does not need them. Pinned by
scripts/tests/pr-comment.test.mjs ("leaves the pointer line out of the collapsed report, and changes nothing else",
"leaves out only the pointer line the head block names, never a line of that shape elsewhere")
and, end to end through the gates step, by
tests/control-changes-end-to-end.test.ts ("shows 2 control changes and both proposed lines in the step summary and the comment (%s)").

RULE ONE, A CLOSED SHAPE: the run-level lines and the per-gate lines. A
per-gate line (src/output-text.ts#gateSummaryLine, and
src/output-text.ts#gateSummaryLines for a gate that was never spawned or is
switched off) is built from the outcome alone and holds only a role, a
product, a could-not-run reason or a stage, each from conductor's own fixed
lists, numbers, and a version cut to version characters
(src/gate-runner.ts#versionCharacters), because a probed version can carry
anything after x.y.z. It says `ran, exit N, M blocking` or `did not run
(reason)`; a gate with `couldNotRun` set never renders the word `ran`. The
run-level lines (src/output-text.ts#runLevelLines) are fixed sentences, some
with numbers: the present-on-base line, the four intent-spec lines
(src/output-text.ts#INTENT_SPEC_LINES), the two trust-base lines
(src/output-text.ts#TRUST_BASE_LINES), the `new in this pull request`
count, and since issue 101 the proposal line
(src/output-text.ts#proposalLine), the no-policy line
(src/output-text.ts#NO_POLICY_LINE) and the policy-removed line
(src/output-text.ts#POLICY_REMOVED_LINE). They name no ref, branch or file.
The two nothing-scanned lines (src/output-text.ts#nothingScannedLines) are
the same kind of fixed sentence with a number but are NOT in the slot: they
are the last lines of the head block, after the named findings, after
the pointer line when there is one and after the next-step lines of a
blocked run, directly above the `conductor run:`
count line, and each reader takes them only there and only with that count
line directly under them. The reason is the Action at 1.1.0 and earlier,
which a workflow can pin while installing a newer conductor: its two
readers stop at the first head-block line they do not know, so a new line
in the slot cost them the gate rows and the findings, and one above the
pointer cost the step summary the control changes. Last, they stop where
they always stopped. Pinned by "keeps every gate row, finding and control
change in both readers, %s", "would have lost the gate rows and findings
with the line where this pull request first put it", "copies an exact
nothing-scanned sentence nowhere when it is not where conductor puts it" and
"copies the nothing-scanned line and the gate lines of a report conductor
rendered" in tests/nothing-scanned.test.ts, which runs the two v1.1.0
readers kept unchanged in tests/fixtures/action-v1.1.0/. The slot is above the per-gate
lines and closes at the first of them. A later run-level line is added in
three places and nowhere else: `runLevelLines`, `run_level_shape` in the
gates step, and `RUN_LEVEL_LINE` in scripts/lib/pr-comment.mjs. Pinned by
tests/summary-line.test.ts ("says did not run with the reason for every
could-not-run reason, and never ran", "keeps only version characters of a
version, so gate output cannot write the line") and tests/action.test.ts
("copies a per-gate line only when the whole line is the closed shape",
"puts the run-level lines above the per-gate lines, and closes the slot at
the first gate line").

RULE TWO, ESCAPED AND CAPPED: the named findings
(src/output-text.ts#findingSummaryLines). Their fields are exactly the text
rule one keeps out. Every field goes through `summaryField`
(src/escape.ts#summaryField) and nothing else writes one: the result is one
line of printable ASCII with no backtick, angle bracket or ampersand, with
`::` and `##[` broken up, cut at a fixed length. A backtick comes back as a
plain apostrophe, so an advisory title that quotes code still reads as it
was meant (issue 262; before, it came back as the six characters of its
`\u0060` escape); an angle bracket and an ampersand come back as `\uXXXX`
escapes. The gate's section of the full report keeps the gate's own text. Each line starts with the
fixed words `finding: BLOCKING `, so it is never a per-gate line or a
verdict. ONLY WHAT BLOCKS IS NAMED: the count line counts every finding of
the gates that ran (`findings: T (B blocking)`), the lines under it are the
first ten entries that carry the gate's own blocking mark, whatever
--advisory or `enforce: false` then does with the exit code, and `and M more
blocking` counts the rest of those. When none blocks the count line stands
alone, without its colon, and ends the block. T, B, THE K OF `the first K`
AND M ALL COUNT FINDINGS, SO K AND M ADD UP TO B (new in 1.6.0; first-hour dry
run, 2026-12-25). A line is an entry, and one osv advisory on one package is
one entry however many lockfiles carry it, saying `N lockfiles`: K is the
blocking findings the lines shown stand for, not how many lines there are,
and M is B less K. Before this K and M counted lines while B counted
findings, and a report read `536 blocking, the first 10` and `520 more`
with six findings unaccounted for. Both lines keep the shapes the Action and
the comment poster read; K has at most three digits there, so lines that
would stand for more than 999 findings name fewer entries, never fewer than
one. When that one entry alone stands for more (an advisory in 1,000 or more
lockfiles) K is 999 and M is B less 999, so the shape holds and K and M
still add up to B; the line itself says how many lockfiles, so there K is
less than the line stands for. With no entry left out there is no K at all.
The summary (scripts/lib/summary.mjs) says "the first K" with the report's
own K.
Pinned by tests/summary-line.test.ts ("counts the findings the lines shown stand for, so the first K and M more add up to the blocking count",
"adds up on the shape the dry run met: 536 blocking in 530 lines, one of the ten shown in two lockfiles",
"never prints a first K of more than three digits, the shape the Action reads: it names fewer lines",
"prints a first K of 999 and the rest as N when one advisory alone is in 1,000 or more lockfiles" and
"is the count line alone, with no colon and no list, when nothing blocks").
The summary's sentence is pinned by scripts/tests/summary.test.mjs
("says the first K with the K of the count line, not the number of lines it read, so K and the rest add up").
The summary's table cell for a blocked gate counts the same way: the findings
its named lines stand for, plus "and M more", are the gate line's blocking
count, and when a named line does not show how many it stands for the cell
says "see the full report" instead of a number. Pinned by
scripts/tests/summary.test.mjs
("the findings named in a cell plus those left are the blocking count: %s" and
"a named line that does not say how many findings it stands for: no number for what is left").
The summary checks the sum and shows nothing when it is wrong
(scripts/lib/summary.mjs#namedAddUp): either K is what the named lines stand
for (or 999, for a line that stands for more) and K and M add up to B, or, in
the form conductors through 1.5.0 print, K is the number of lines and what
the lines stand for plus M is B at most; with no K there is no M and the
lines stand for all of B. Nor may the lines named for one gate stand for more
than its gate line counts. What it cannot tell: when every named line stands
for one finding the two forms print the same K, so an M that is too small
passes as the older form. The older form is also accepted with any M from 1
up to what B leaves after the lines, whatever the lines stand for, because a
correct report in that form can have a small M; and when a named line does
not show how many findings it stands for, any K and M that add up to B pass.
In each case B, the verdict and the gate line counts are still the report's
own. Pinned by scripts/tests/summary.test.mjs
("no summary when the named findings do not add up: %s",
"takes the K of 999 a line in more lockfiles than that is given" and
"cannot tell a too small M from an older conductor's when every named line is one finding"). The two
consumers do not take that on trust: each copies a finding line only into a
code fence, only inside the block the count line opens, at most 25 of them,
and replaces a line that holds a backtick or anything outside printable
ASCII. Pinned by tests/escape.test.ts (one case per injection class:
newline and control characters, backtick, HTML, workflow command, non-ASCII,
length; and "holds every protection at once against a hostile field:
backticks, pipes, HTML and newlines" for all of them in one field),
tests/summary-line.test.ts ("keeps every hostile field on one
printable line with no backtick, tag or workflow command", "prints an
advisory title quoting code with apostrophes in the job log and the comment
lead"),
tests/action.test.ts ("keeps a hostile finding inside the fence: no
backtick, tag, workflow command or second line", "replaces a finding line
that holds a backtick or anything unprintable, and never copies it") and
scripts/tests/pr-comment.test.mjs ("replaces a finding line holding a
backtick or anything unprintable, and copies at most 25").
Mutation-checked: removing the backtick test from the gates step turns the
second action test red.

"PRINTABLE ASCII" IN THE GATES STEP IS CHECKED IN THE C LOCALE. The step's
checks are bracket ranges (`[0-9]`, `[0-9A-Za-z.+-]`, `[ -~]`), and what a
range holds is the locale's decision: under a UTF-8 locale the bash macOS
ships (3.2) takes an accented Latin letter for a member of `[ -~]` and of
`[A-Za-z]`. The step sets `LC_ALL=C` after conductor has exited and before
its first check (action.yml#runs.steps.gates), which covers the token, the
head block, the proposed lines and the preview line; conductor and the gates
keep the runner's locale. The poster's checks are JavaScript regular
expressions, which have no locale. Pinned by tests/action.test.ts ("never
copies a per-gate line whose version holds an accented letter", "replaces a
finding line that holds an accented letter, and a proposed line that does"),
which run the step under /bin/bash with LANG and LC_ALL set to en_US.UTF-8
rather than under the first bash on PATH with neither set, and by "is run
where an unset locale would let an accented letter through (the macOS system
bash)", which fails on macOS if that shell stops showing the weakness and
the two tests above stop proving anything. Mutation-checked: removing the
locale line turns both red.

THE NEXT-STEP LINES: WHAT A BLOCKED RUN SAYS TO DO. Before these a blocked
run listed its findings and stopped. On a run whose composed exit code is 1
the head block now ends with one line per gate that blocked
(src/output-text.ts#nextStepLines):
`next-step: <role> (<product>) blocked. Full report: add --gate <role> --verbose to the same command. Where to record a reviewed finding: <address>`.
"The same command", not "re-run with": the blocked run may have had
`--staged`, `--trust-base` or `--base`. The address is one constant
(src/output-text.ts#NEXT_STEP_DOCS): an explicit anchor,
`record-reviewed-findings`, above section 6 of docs/adopter-runbook.md,
which says gate by gate where a reviewed finding is recorded, links each
gate's own documentation, and is the page that says those files are read
from the base branch on a pull request. The anchor is not the heading's
own, so renumbering or rewording the section does not break the address
released copies keep printing; a comment above it says so.

- WORDS ONLY. The lines are computed in `renderText` after the exit code,
  the findings and the verdict sentence are fixed, and read the first two
  and nothing else. The gates they name are exactly the ones the verdict
  sentence counts as having blocked: enforced, and counted by the same
  function the token uses. So an advisory run that would have blocked has
  them (its composed exit code is still 1), and a clean run, a run that
  could not run and an unenforced gate have none. Pinned by
  tests/next-step.test.ts ("prints one line per gate that blocked, and the run still exits 1",
  "names only the gate that blocked when the other was clean",
  "prints them on an advisory run that would have blocked, whose composed exit code is still 1",
  "prints none on a clean run",
  "prints none on a run that could not run, even when another gate blocked" and
  "prints none for a gate that is not enforced, which blocked nothing").
- THEY POINT AT WHAT EXISTS. The two flags are flags `run` has and the
  address is an anchor, once, directly above that section of a file in
  this repository:
  tests/next-step.test.ts ("names only flags that run has",
  "links an explicit anchor in the adopter runbook, above the section on recording reviewed findings" and
  "has a row in that section for every product a line can name").
- THEY ARE THE LAST LINES OF THE HEAD BLOCK BUT FOR THE NOTHING-SCANNED
  LINES, under the pointer line, and the pointer's line numbers count them
  (tests/next-step.test.ts "keeps the pointer line directly under the named findings, still pointing at the right lines").
  Last on purpose: a gates step older than these lines reads one line under
  the named findings, the pointer line or nothing, and stops, so it has read
  everything it knows before it meets a line it does not; and the comment
  poster passes over them (the closed shape whole, at most five) without
  copying them, so the comment leads with what it led with before and
  carries the lines in the full report
  (tests/next-step.test.ts "leads with the same lines as before and carries the next-step lines in the full report").
  A blocked run can also carry nothing-scanned lines, when another gate
  ran clean on nothing: those come under the next-step lines, directly
  above the count line, where both readers believe them, and both readers
  still read the next-step lines above them and, in the gates step, end the
  next-step scan at the first nothing-scanned line
  (tests/nothing-scanned.test.ts "prints the nothing-scanned line under the next-step line, and both readers take both").
  The v1.1.0 readers kept in tests/fixtures/action-v1.1.0/ stop at the
  first next-step line, so they keep every gate row and finding there
  too.
  Checked by hand on 2026-12-12 against the action.yml and
  scripts/lib/pr-comment.mjs of the v1.1.0 tag: a report with these lines,
  with and without a pointer line, gives the same step summary as the
  report without them, and a comment with the same lead whose collapsed
  full report (the report itself) carries the lines. No test pins the
  released files. In a report long enough to be cut to fit a comment the
  lines take room in that full report, so the cut comes earlier and can
  drop the closing verdict sentence from a comment that kept it before; the
  lead, the verdict token included, is unchanged.
- THE GATES STEP READS ONE ONLY WHEN IT CAN BE NOTHING ELSE
  (action.yml#runs.steps.gates): the whole line is the closed shape, with
  the same role in both places and the one address; the token on line 2 is
  `blocked (N)` or `advisory-blocked (N)`; it sits under the pointer line
  or, with none, directly under the named findings or the per-gate lines
  (anywhere higher in the head block it ends the scan and is not read, and
  under a nothing-scanned line it ends the scan too); the
  per-gate line above for that role and product says it ran, enforced, and
  blocked, in one of the two ways the renderer counts a gate as blocked:
  more than 0 blocking, below a findings count line that names blocking
  findings, or a non-zero exit with 0 blocking (a gate that blocked by its
  exit status alone; the line alone cannot tell that from a non-zero exit
  the renderer does not count, so the step checks that the gate line does
  not contradict the renderer, which prints the line only for a gate it
  counted); at most one per role, so at most five. A line of the shape that
  fails these is not written and the scan goes on to the next line, so one
  gate's line cannot hide another's; the shape is closed, so passing over
  it reads nothing a pull request wrote. The step does not copy the line: a
  workflow cannot add flags to the command the Action ran. It writes its
  own line from the role and product the shape matched and fixed words,
  naming the SARIF log, and on a pull_request or pull_request_target event
  (the only events the comment steps run on) the pull request comment, as
  where the full report is, with the same address. Every character of it is conductor's own, so it goes out as
  text, where the address is a link, and never into a code fence. Pinned by
  tests/next-step.test.ts
  ("writes a next-step line for each one in a report conductor rendered, as text under the findings",
  "writes one for a gate that blocked by its exit status alone, and for every gate after it",
  "does not stop at a line it does not write: the next one is still read",
  "points at the comment only on a pull request event, at the SARIF log on every event, and names no flag an Action user cannot add",
  "writes them on an advisory run too, and the step exits 0 as it did",
  "writes one for a hand-written line of the closed shape, and nothing when there is none",
  "writes nothing for a line that is not the closed shape whole",
  "reads them only at the end of the head block",
  "writes none on a run whose token does not say it blocked",
  "writes none for a gate the lines above do not list as having run, enforced, and blocked",
  "writes at most one per role, and so at most five" and
  "reads the pointer line first and the next-step lines under it, never the other way round").
  The pointer line is still read at one place only, the first line under the
  named findings, and only one: the test named "reads the pointer line only
  as the last line of the head block, and only one" above predates these
  lines and still holds for what it checks.

WHAT A RUN THAT COULD NOT RUN SAYS TO DO. New in 1.6.0 (first-hour dry run,
2026-12-25). The rule above stands: a run that could not run has no
next-step line, and its head block is what it was, which the gates step and
scripts/lib/summary.mjs both hold it to. But such a run used to give no next
step at all, though the findings of the gates that did run still stand. On a
run whose composed exit code is 2, and that was not refused, the text report
now ends with these lines
(src/output-text.ts#couldNotRunStepLines, from src/output-text.ts#renderText):
one line per enforced gate that could not run,
`what to do: first, <role> (<product>) could not run, and its section above the verdict says why. Fix that and run the same command again: until it runs, nothing here is a clean result.`
(when more than one could not run, each after the first starts `what to do: next, `
and only the last says to run the command again),
then one per enforced gate that blocked beside it,
`what to do: then, <role> (<product>) reported N blocking finding(s), and that stands whatever the gate that could not run says once it runs. Full report: add --gate <role> --verbose to the same command. Where to record a reviewed finding: <address>`
(for a gate that blocked by its exit status alone, `exited non-zero with no
finding marked blocking` in place of the count).

- THE GATE THAT COULD NOT RUN COMES FIRST, AND NO LINE CALLS THE REST CLEAN.
  The second kind of line says findings were reported and stand; none says
  the run is otherwise anything.
- LAST IN THE REPORT, THE ONE PLACE NO READER TAKES A LINE BY POSITION. The
  head block of such a run has no next-step line. Every line between the
  count line and the verdict sentence is a closed grammar to the summary
  reader, released ones included. And the gates step, this one and the
  released ones, reads the preview header at exactly two lines under the
  verdict sentence the pointer names. So the order is: the verdict sentence,
  then the preview when there is one (a blank line, its header, its count
  line, its sections), then a blank line and these lines; with no preview
  they are directly under the verdict sentence. The preview runs whatever
  the exit code is, so both can be in one report. The line says "its section
  above the verdict" because the preview can hold a section for the same gate.
- A COMMENT OVER ITS LIMIT KEEPS THEM. The comment poster cuts from the
  preview header on, or cuts the report itself, so it sets the lines that end
  the report aside first and puts them back under what is left, inside the
  same limit (scripts/lib/pr-comment.mjs#truncateReport). A released poster,
  1.5.0 and earlier, does not: over its limit it drops them with the preview
  or with the end of the report.
- WORDS ONLY, AND A CLOSED SHAPE: a role, a product, a count, two flags
  `run` has and the one address. The exit code, the token, the findings and
  the verdict sentence are what they were.

Pinned by tests/next-step.test.ts
("names the gate that could not run first, then the gate that blocked, under the verdict sentence",
"never words the rest of the run as clean, passed or otherwise fine",
"says first once when more than one gate could not run, and to run again only after the last",
"names only the gate that could not run when nothing else blocked",
"prints none on a clean run or on a blocked run, whose next-step lines are in the head block",
"leaves the exit code, the token and the head block as they were, and the summary still builds",
"copies the preview count line of a report conductor rendered on a run that could not run: %s", which
runs the gates step of this Action, of 1.1.0 and of 1.2.3 on a real report, and
"shows the what to do lines of such a run in the comment, inside the full report, also when the preview is cut"),
scripts/tests/pr-comment.test.mjs ("keeps the what to do lines that close the report when it cuts the preview above them",
"keeps them when the primary report itself is cut, inside the same limit, with a preview or without one" and
"keeps no line of that shape from anywhere but the end of the report, and none that is not the shape whole")
and tests/output-text.test.ts ("names only the enforced gate as the reason for exit 2").
WHERE A READER SEES THEM: wherever the text report goes. That is standard
output (a terminal, a hook, or the log of a job that runs the CLI with the
text format), a file written with `--output` in that format or with
`--text-report`, and, with the Action's `pr-comment: true`, the folded full
report in the pull request comment. NOT the Action's step summary, which has
no full report, NOT the Action's job log, whose lines are per gate, and NOT
the SARIF log. Not changed: the existing-findings section still prints on
exit 1 only (above).

THE SCAN IS BOUNDED: no further than line 100 of the report, never past a
line over 600 characters, at most 25 finding lines. tests/action.test.ts and
scripts/tests/pr-comment.test.mjs each carry "reads no further than line 100
of the report" and "stops at a line over 600 characters, and takes one of
exactly 600". An exit code in a per-gate line is at most three digits
because a gate reads as ran only on an exit code its product lists as clean
or blocked (src/products.ts#PROFILES); any other status is
could-not-run, and that line prints no exit code.

THE THREE SPELLINGS OF THE SHAPES AGREE. The renderer is TypeScript, the
gates step is bash and the poster is JavaScript with no build step, so the
shapes are written three times. (The pointer line and the next-step lines
are not copied by the poster, which matches them only to pass over them to
the nothing-scanned lines; the audit-shape tests above feed the renderer's
own pointer line through the gates step, and tests/next-step.test.ts feeds
the renderer's own next-step lines through the gates step and the
poster.) What the renderer prints is fed through the
other two: tests/action.test.ts ("accepts every head block line the text
report renders, for every kind of line", "accepts the findings lines the
text report renders, cut and uncut and with none blocking") and
tests/summary-line.test.ts ("for a mixed run, a refused run, a run with no
trust base given, and a clean one").

A REFUSED RUN IS THE REFUSAL ONCE AND EACH GATE AS DID NOT RUN, on every
surface. `renderText` (src/output-text.ts#renderText) prints the fixed
trust-base line, one `did not run (trust base refused)` line per gate
(with no version, since a gate that was never spawned was never asked for
one), the
refusal and its detail once, and no gate section; it says neither where
rules came from nor how many gates and findings there were, since no rule
was read and nothing ran. `gateSummaryLine` knows a refused gate from its
outcome by the detail prefix `refusedTrustBase` writes
(src/run.ts#TRUST_BASE_REFUSED_DETAIL); that changes the words in the
parentheses and nothing else, the gate is could-not-run either way. In the
comment the report under the gate rows starts open on such a run and
collapsed on every other, decided by the fixed trust-base line in the head
block (scripts/tests/pr-comment.test.mjs, "starts the report open on a run
with no trust base, and collapsed on every other"). A report with no
per-gate line at all, which is what a conductor older than the head block
writes, is not collapsed and is posted as it always was ("posts a report
with no per-gate line exactly as before, as a conductor without the head
block writes it", same file). Pinned
by tests/summary-line.test.ts ("prints the refusal detail once, each gate as
did not run, and no gate section", "never says rules came from the ref,
since none were read", "never counts gates and findings on a run where
nothing ran").

NONE OF THIS DECIDES ANYTHING. Every line is read off a `RunResult` whose
exit code was already composed; the exit code, the verdict token and SARIF
are unchanged by all of it. The named findings are a second, shorter
listing: the first ten blocking entries, with the rest counted, and they
change no count on the report.

NOT claimed. That the text inside a finding line is true: a pull request
chooses its own paths and messages, and can make its own finding line read
however it likes within the escaping above. That markdown punctuation other
than the backtick is escaped: an underscore or a bracket in a path is left
alone, and is inert only because both consumers print these lines inside a
code fence. That an Action older than this block shows per-gate lines: it
reads lines 3 and 4 only, and still gets the present-on-base and intent-spec
lines, which stay first on every run such an Action can be handed. The
proposal line and the no-policy line go above them: an older Action never
passes `--adoption-proposal`, so it never sees a proposal, and a refused run
has neither of the two older lines. That `new in this pull request` covers every gate:
it is the vulnerabilities gate's base comparison, which is the only split
conductor computes, and it is absent when that comparison did not run.

## The summary above the comment and the step summary

New with the summary table. Both surfaces put a short summary above the
text they carried before, and both render it with the same function,
scripts/lib/summary.mjs#buildSummary: the comment through
scripts/lib/summary.mjs#composeCommentBody, called by scripts/pr-comment.mjs,
and the step summary through scripts/step-summary.mjs, which the gates step
(action.yml#runs.steps.gates) runs by the node the tools step resolved.
Nothing `conductor run` prints, writes or exits with is read differently or
changed: the summary is built from the text report file after the run.

IT NEVER SAYS MORE THAN THE REPORT, AND A WRONG PASSED IS THE FAILURE IT IS
BUILT AGAINST. Each table row is one per-gate line of the head block, read
by readHead (scripts/lib/pr-comment.mjs#readHead) exactly as the head block
above is read, and its Result word comes from that line by a total mapping
(scripts/lib/summary.mjs#gateRow) into a closed set
(scripts/lib/summary.mjs#RESULTS). `passed` is given only to a line that
says it ran, exited 0, had 0 blocking findings, did not check nothing and is
enforced, on a token other than nothing-checked or a proposal; a state the
mapping does not know is shown in the line's own words. Then the rows have
to add up to the token, or there is no summary: the enforced blocking
counts to the N of `blocked (N)` or `advisory-blocked (N)`, the findings
count line to the sum of every gate's blocking count, each named finding to
a gate with something blocking, the next-step lines one to one to the gates
that blocked, and a `pass` only beside gates that passed, checked nothing,
are not enforced, were skipped or disabled, or ran with a non-zero exit and
0 blocking (shown in their own words). A report with no head block (the
Action's own note that conductor could not run) gets nothing above today's
text. A report with no gate line, no count line under the head block or no
verdict sentence gets one line saying no summary is shown, and why, in a
phrase from a closed set keyed by the reason
(scripts/lib/summary.mjs#UNBUILT_REASONS, never text from the report), and
today's text unchanged, except a report whose trust base was refused, which has no count
line and no gate section. Pinned by scripts/tests/summary.test.mjs
(describe block "the cases a wrong passed would hide in"), "an advisory
run: would block, not passed, and the next steps are there", "nothing
scanned: checked nothing, and the note is under Limits in its own words"
and "a missing gate: missing, listed above the gates that passed" in the
same file, and the reason by "every reason the reader gives has exactly one phrase"
and "the line is the phrase for the reason, and never text from the report".

THE VERDICT SENTENCE IS SHOWN IN ITS OWN WORDS, AND THE HEADING SAYS NO MORE
THAN IT. The report's verdict sentence is printed whole, never cut, through
inert (a sentence over VERDICT_MAX characters means no summary),
directly under the heading, and its exit status has to be the one the token
stands beside. "passed, nothing blocked" is printed only when the sentence
is the renderer's plain one ("every enabled gate ran and none blocked."),
every row passed, no finding was reported, and nothing is listed under
Limits or shown above the table. Otherwise the heading says where to look,
by what is printed: "see the limits below" when there is a Limits block,
"see the lines about this run below" when there are lines above the table,
and both when there are both. "nothing blocked" never stands alone beside
findings that were reported and do not block (see below). Any other
pass, a qualified sentence or a gate that was skipped,
disabled, deferred, left out or not enforced, is "passed what ran" with the
count of the gates that ran. The blocked heading's "N blocking findings in
X of Y enforced gates" is the sentence's own N, X and Y, and the
could-not-run heading names the gates the sentence names; when the rows do
not agree with the sentence, or the sentence is of no known shape, there is
no summary. A run where every gate was deferred is headed nothing checked.
Pinned by scripts/tests/summary.test.mjs ("a qualified pass sentence: passed what ran, with the sentence under the heading",
"a Limits block only: see the limits below",
"lines above the table only: see the lines about this run below",
"both: both",
"a long verdict whose escapes make it longer than the cap is shown whole",
"a verdict over the cap means no summary, never a cut one",
"a blocked heading the verdict sentence does not back (%s): no summary" and
"a could-not-run heading names the gates the verdict sentence names, or no summary"),
and on renderText's output by tests/summary-render.test.ts
("a gate skipped by the pull request body: passed what ran, with the verdict sentence under the heading",
"every gate deferred: nothing checked, and nothing anywhere says passed",
"dependency lookups cut off by the deadline: the note and the skipped count, under Limits" and
"the blocked heading takes its gate count from the verdict sentence, enforced gates only").

A PULL REQUEST THAT CHANGES ITS OWN RULES NEVER READS AS A CLEAN RUN. Every
run-level line of the head block is matched against a closed list
(scripts/lib/summary.mjs#RUN_LEVEL_LINES) and shown above the table in its
own words; a line outside the list means no summary. The policy-removed
line, and the count of control changes the count line gives (reached
through the pointer line, whose own count has to agree with it), are shown
under "This pull request changes the rules it is judged by:" and named in
the heading, and a pass is then "passed under the base rules". When a gate
could not run, that line says its proposals are not known, and the summary
says so in the same words, with a count of 0 too (scripts/tests/summary.test.mjs
("a gate whose proposals are not known, %s proposed by the others: the report's own words, once")). A gate the
report says was NOT in pull-request mode has that line shown above the
table, and the rules sentence names it. Pinned by
scripts/tests/summary.test.mjs ("the policy removed: shown under the same title, named in the heading, never a plain pass",
"a pointer and a count line that disagree on the control changes: no summary" and
"the closed list holds every run-level line the renderer prints, each once"),
and on renderText's output by tests/summary-render.test.ts
("the policy removed: the line under its own title, the heading says so, and Limits never says none" and
"a gate not in pull-request mode: its line above the table, and the rules sentence names it").

A PATH WITH SPACES IN IT KEEPS ITS SUMMARY UNLESS IT HOLDS A FACT KEY OF
ITS OWN GATE, AND A REFUSAL WITH NO GATE LINES STILL GETS ITS HEADING. On the facts line every key
has its own closed value shape (scripts/lib/summary.mjs#FACT_VALUES): a
number, a fixed word, a date, a path list, the osv-scanner.toml
suppressions with the fixed words the normalizer ends them with. Each gate
has its own keys in the order its normalizer writes them
(scripts/lib/summary.mjs#FACT_ORDER), and the line is split only at a key
of its own gate that starts it or follows the three-space separator; each
key comes at most once and in that order, and each value must match its
shape whole. So a lockfile under a directory named with three spaces, or
named to hold a fact of another gate, is one value and forges nothing; a
path or a reason that holds a key of its own gate, an unknown key after a
scalar value, or the suppressions outside the vulnerabilities section or
not after sources-with-findings, means no summary. Every run detail a
normalizer can write is in that list, held there by
scripts/tests/summary-facts.test.mjs. The advisories osv-scanner.toml
ignored are shown: the vulnerabilities row counts them in the section's
suppressed count, and one Limits bullet names every id first (up to 20,
then how many more), each of the shape the normalizer accepts, and only
then the reasons as the file wrote them, cut at the note length, so no
reason can push an id past the cut. The ids must parse out exactly: each
once, each of that shape, and no more of them than the suppressed count
and no fewer than that count over the lockfiles, or no summary. The existing-findings block
is one line about the run, its wrapped lines joined back into its
sentences. A refused run whose report is the compact refusal the renderer
prints (the token, the trust-base line, the verdict sentence, its lead line
and the refusal under it, no gate line) gets the refused heading, the
verdict sentence and the commit line, with no table; any other report with
no gate lines still gets no summary. Pinned by
scripts/tests/summary.test.mjs ("a lockfile under a directory with three spaces in its name: the text belongs to the value before it",
"an unknown key at the start of the line is still no summary",
"an unknown key after a scalar one means no summary, as before",
"a directory whose name holds a closing parenthesis and a fact of another gate cannot forge that fact: it is text in the list",
"a directory whose name holds a closing parenthesis and a fact of its own gate: no summary",
"the advisories osv-scanner.toml ignored: the row counts them and Limits names them",
"the osv-scanner.toml suppressions with %s: no summary",
"the osv-scanner.toml suppressions in another gate section: no summary",
"every id is listed before the reasons, which are cut at the note length and marked; over 20, the rest are counted",
"the osv-scanner.toml ids with %s: no summary",
"a real report whose long reasons come first still lists every id",
"its wrapped lines are joined, and it is counted once",
"the compact refusal the renderer prints: the refused heading and the verdict sentence, no table" and
"%s: no summary" in the describe block "a refused run with no gate lines").

EVERY LINE UNDER THE COUNT LINE IS READ BY A CLOSED GRAMMAR, AND AN UNKNOWN
ONE MEANS NO SUMMARY. From the count line to the verdict sentence the
report is read as blocks one blank line apart (scripts/lib/summary.mjs#buildSummary):
a gate section under its header, the lines about gates that did not run,
the pull-request-mode block, the severity note and the existing findings.
Each line of a gate section is one shape of a closed list enumerated from
src/output-text.ts#gateSection (scripts/lib/summary.mjs#SECTION_SHAPES,
with no catch-all entry): a blocking finding line, a reported (non-blocking)
finding line, a note line, the facts line (by a closed list of keys), the
threshold line (whose suppressed and ignored counts above 0 are shown in
the gate's row), one of the other fixed lines the renderer prints (not
covered, contract, weak match, the intent note, chosen by, the count of
findings not shown, the clearing steps, the base comparison, no contract,
not enforced), or, in the section of a gate that did not run and before
its findings, that gate's own output. A line of none of those shapes is
read only as a DETAIL LINE: it has to follow a finding line or the
clearing steps, directly or under other detail lines of it, and be
indented deeper than that line. Anything else (a four-space line under the
threshold line, a facts line or a note), a line in a block of no known
shape, a facts key outside the list, a section for a gate the head block
does not show, or a gate that ran with no section, means no summary.
Pinned by scripts/tests/summary.test.mjs ("%s in a gate section: no summary",
"%s: no summary" in the describe block "every line of a gate section has a known shape",
"a reported finding line after a blocking one is a finding of its own, never its detail" and
"a block of no known shape between the sections and the verdict: no summary").

FINDINGS THAT DO NOT BLOCK ARE COUNTED AND SHOWN. The count line's total
less its blocking count is the number of findings reported that do not
block, and the gate sections' reported finding lines have to add up to it,
or there is no summary: a section that rolls findings up past its cap
lists blocking findings first, so what it hides after a reported one is
reported, and one section that hides findings with none reported shown
holds what the count line leaves; with two such sections the count line
has to leave nothing. An osv-scanner line for several lockfiles counts that
many findings; a reported line under a gate that did not run is the
umbrella's own and is not counted, as the count line does not count it. A
pass with reported findings is headed "passed; N findings reported, not
blocking", any other heading adds "N more findings reported, not blocking"
(or "N findings" where it counts no blocking findings), a passed row says
"N reported, not blocking" with up to three named by their rule, with a file and a line only for the two secrets gates and only when certain (the whole subject is one file:line:column with no run of two spaces, no "..." and no more than 160 characters); a reported dependencies, intent or vulnerabilities finding is named by its rule alone, and a blocked row says "N
blocking, M more reported".
Pinned by scripts/tests/summary.test.mjs (the describe block
"findings that do not block are counted and shown, never dropped"), and on
renderText's output by tests/summary-render.test.ts
("one low finding under a medium threshold, five gates otherwise clean: counted in the heading, named in its row",
"a blocked gate with one more that does not block: N blocking, M more reported" and
"past the cap without --verbose: the hidden ones counted, and the rows add up to the count line").

WHAT A ROW DOES NOT CARRY ON ITS OWN, IT SAYS IN FIXED WORDS. The
dependencies row says "no registry lookups" when dep-guard says it made
none, "registry lookups not requested" when dep-guard makes no claim and
conductor asked for none, and its threshold when it is not dep-guard's
default (medium); the intent row says "unfrozen draft contract" and "base:
the git index" when the contract line says so. A gate that could not run
in the preview under the proposed rules gets one line above the table, its
section header in the report's words. Pinned by
scripts/tests/summary.test.mjs (the describe block "qualifiers the verdict does not carry, in the row").

NOTES ARE TWO CLOSED LISTS, AND A NOTE IN NEITHER MEANS NO SUMMARY. Every
note line of a gate section (`  note ID: ` or `  ! ID: `, any id, dots and
underscores included) has its id, for that gate, in
scripts/lib/summary.mjs#LIFTED_NOTES, and is then listed under "Limits of
this run" in its own words, or in scripts/lib/summary.mjs#NOT_LIFTED_NOTES,
each with its reason, and stays in the full report only. An id in neither
list, or a gate's own id under another gate, means no summary. The lists
are enumerated from the renderer and from the gates' own diagnostic codes.
The skipped-by-deadline and placeholderSkips facts above 0, the weak-match
line, the intent note line and an unavailable base comparison are listed
under Limits too, and the base moving past the merge ref and node_modules
not consulted are shown above the table. Notes are read only between the
count line and the verdict sentence, never from the preview block. Over
LIMITS_MAX lines, every source (the run as a whole, then each gate) keeps
one line before any keeps a second, and the line about the rest says how
many are left and whose they are. A note id that one gate gives more than
once is one of those lines, where the first of them was
(scripts/lib/summary.mjs#foldNotes): the gate, the id, how many notes, and
the first one's message, escaped and cut as on a line of its own. When the
messages, compared whole before they are escaped or cut, are not all the
same, the line reads "N times, the first:". Notes of two gates never share a
line. Ids are compared exactly, case included; a note that came once prints
as it always did; and the line about the rest counts notes, not lines. Only
the summary folds: the report under it, the SARIF log and every count are
what they were, since nothing under src/ reads this module. The notes behind
a folded line are shown one by one only where that report is, in the pull
request comment: the job summary does not carry the report and the job log
does not print it. The SARIF log has conductor's own notes and
intent-guard's warning, not the other gate notes. The lists are held to the gates this
repository pins: scripts/tests/summary-codes.test.mjs reads the installed
dep-guard (every code literal in its compiled sources) and vault-guard
(its DiagnosticCode type), at the versions action.yml installs, and
conductor's own diagnostics (src/rule-ids.ts#RULE_IDS), and fails when a
code is in neither list or a list entry is no code the gate has. Two
exceptions are named in that test file, each with its reason: dep-guard's
`manifest-parse` is the code of its could-not-run reason and never of a
note, so it is not counted as a code and may not be listed; and a code
listed for a gate version newer than the installed one
(`base-same-as-head`, `baseline.entry_not_applied`) is excused only while
the installed gate is older than the version that adds it.
Pinned by scripts/tests/summary-codes.test.mjs ("every dep-guard code is in a list, under dependencies, and every dependencies entry is a dep-guard code",
"every vault-guard code is in a list, under secrets, and every secrets entry is a vault-guard code" and
"every diagnostic conductor writes is in a list, and every conductor entry is a rule id conductor has"),
by scripts/tests/summary.test.mjs ("every gate with a lifted note keeps one line before any gate gets a second, and the rest are named by gate",
"a singular note is what it always was, byte for byte",
"two ids interleaved: one line each, in the order each first appears, with its count and its first message",
"the same id with the same message is counted too, never dropped",
"two notes about two packages say that the message shown is the first",
"one later message that differs is enough to say the first, wherever it comes",
"messages that differ only past the length bound are still different messages",
"one id under two gates is two lines, each with its own gate, count and first message",
"more than ten groups: ten lines, and the last line counts the notes left out, not the groups",
"an id two gates give takes a line under each, and the notes left out are counted under their own gate",
"a first message over the length bound is cut as a singular one is, and hostile text stays inert",
"ids that differ only by case are different ids",
"the comment and the step summary show the same lines, and the comment keeps every note in its full report",
"suppression.inline under secrets is lifted",
"a weak spec match is lifted",
"a base comparison that was unavailable is lifted",
"existing findings are shown above the table",
"names every id once, in one of the two lists, each kept note with its reason",
"a gate id under another gate, or any id in neither list: no summary",
"lifts only the closed list of notes, in their own words, and leaves every other note in the report",
"lists the not-covered line, and never reads a note out of the preview block" and
"a note-shaped line inside a finding message is not a note"),
and on renderText's output by tests/summary-render.test.ts
("dependency lookups cut off by the deadline: the note and the skipped count, under Limits",
"%s: no summary" and
"a version skew, a base that moved and node_modules not consulted: each shown in the report's words").

THE SUMMARY ASSERTS NO ABSENCE. Nothing in it says there are no limits, no
notes or nothing else to know. With nothing to lift there is no Limits
block at all; when a gate is missing, could not run, checked nothing or is
not enforced, one line says how many and points at the table. The summary
always ends with one sentence that is true of every report: "This is a
short reading of the report below; the report is the record." (on the step
summary, "of the report"). Pinned by scripts/tests/summary.test.mjs
("a clean run: no Limits block at all, nothing that says there are none, and the closing sentence"
and "a refused trust base: every gate could not run, and no Limits block claims anything"),
and on renderText's output by tests/summary-render.test.ts
("a clean run: no Limits block, nothing that says there are none, and the closing sentence").

A PLACE IS SHOWN ONLY WHEN IT IS CERTAIN. A file and a line are read only
for the two secrets gates, only from the first ":N: " of a named finding
(with its trailing space), and never when the part before it holds any
":", when the line holds a second ":N: ", or when the line holds "...", the
mark of a subject cut short; then a secrets finding shows its rule and no
place at all. Every other gate shows its subject as the report gives it, up
to its first ": ", with no line (scripts/lib/summary.mjs#parseFinding). A
history finding and a working-tree finding are never paired, whatever
their paths: the report cannot show that both are at the same commit.
Pinned by scripts/tests/summary.test.mjs ("the place needs its trailing space: a.js:3:x is no place",
"a colon anywhere before the place: no place (a colon in the file name)",
"a second place before the message: no place",
"a subject cut anywhere: no place, even with a place early in the line" and
"is never paired: the report cannot show a history finding and a working-tree finding are at the same commit").

THE COMMIT LINE IS READ FROM GIT, NEVER FROM THE EVENT. The gates step reads
HEAD and its second parent, and on a pull_request event with no second
parent, the merge ref in the checkout's own refs; the summary then names
the merge and no head (scripts/lib/summary.mjs#commitLine). Pinned by
scripts/tests/summary.test.mjs ("says it is the merge GitHub made, and does not name a head it cannot see")
and tests/action-summary.test.ts ("a shallow checkout of the pull request merge ref: says it is that merge, from git alone").
The summary script is run without the variables the step sets for it
reaching conductor: pinned by tests/action-summary.test.ts
("conductor and the gates do not inherit NODE_BIN or ACTION_PATH").

THE SUMMARY SCRIPT HAS A TIME LIMIT THAT LEAVES NOTHING BEHIND. 30 seconds,
under GNU coreutils timeout or gtimeout when the runner has one (a program
named timeout that is not coreutils is not used), and otherwise under a
watcher that kills the script and, when it is stopped, its own sleep. The
script writes to a file under RUNNER_TEMP, read after the limit, so a child
it leaves holding its output open cannot hold the step. The file is made
by mktemp under RUNNER_TEMP, never at a fixed name, and removed on every
path: the script succeeds, fails, or is stopped. Pinned by
tests/action-summary.test.ts ("%s: the output file is made by mktemp under RUNNER_TEMP and removed",
"a summary script that hangs: stopped at its time limit, the one line written, the exit status conductor's",
"the fallback, with a timeout that is not coreutils on PATH: no sleep it started is alive once the step returns" and
"%s: a child the script leaves holding its output open does not hold the step").

TEXT A PULL REQUEST CHOSE IS INERT. A rule id, a path, a package and a
note's message are printed only through scripts/lib/summary.mjs#inert: one
inline code span, a backtick turned into an apostrophe, every character
outside printable ASCII escaped, and in a table cell a pipe escaped, so no
mention, issue reference, link, autolink, emphasis, HTML or extra column
survives. Everything else in the summary is a closed shape or a number.
Pinned by scripts/tests/summary.test.mjs ("is built, and every table row still has exactly three cells" and
"puts no mention, issue reference, link, HTML or emphasis outside a code span"),
and on renderText's output by tests/summary-render.test.ts
("hostile text in a path and a message: neutralised, and a note-shaped message is no note").

THE COMMENT KEEPS ITS MARKER FIRST AND ITS OLD BODY WHOLE, AND STAYS UNDER
THE SAME LIMIT. composeCommentBody writes the marker, the summary, then the
body buildCommentBody (scripts/lib/pr-comment.mjs#buildCommentBody) writes,
with the summary's length taken out of the report's room. The step summary
gets the summary only when a node path was resolved; without one it is what
it was. Pinned by tests/action-summary.test.ts
("writes the summary above the verdict line, rendered by scripts/step-summary.mjs" and
"with no node resolved, writes exactly what it wrote before").

## The adoption proposal: the one exit 0 that enforces nothing

New with issue 101. A pull request that adds the first `.guardrails.yaml`
cannot be judged by it, because the base has no policy, and until this
change that run was refused, exit 2, on every adopter's first pull request.
With `--adoption-proposal` it is reported as a PROPOSAL: the policy the pull
request adds is run, the result is labelled as not enforced on every
surface, and the exit code is 0. A run that enforces nothing and exits 0 is
the most dangerous thing this tool can print, so everything below is about
when it may happen and how it is kept from reading as a pass.

WITHOUT THE FLAG NOTHING CHANGED. `policyForRun` (src/cli.ts#policyForRun)
refuses a base with no policy exactly as before, with the same sentence,
whoever calls the CLI. The flag is a usage error without `--trust-base` and
with `--staged`. Pinned by tests/adoption-proposal.test.ts ("refuses without
the flag, as before it existed (B3)", "is a usage error with --staged, and
without --trust-base"). Mutation-checked: removing the flag test turns the
first red, and removing either usage check turns the second red.

THE TRIGGER IS A CONJUNCTION, AND EVERY TERM IS A REFUSAL WHEN IT FAILS OR
CANNOT BE ESTABLISHED. `policyForRun` establishes that the trust base passed
its own checks, that the exact file name is absent in the base tree (absent,
never unreadable: a symlink, a submodule entry, an unparseable or empty file
on the base are each a refusal of another kind and never reach here), and
that the HEAD blob is a regular file that parses. Then
`refuseAdoptionProposal` (src/adoption-proposal.ts#refuseAdoptionProposal)
must find no reason, in this order:

 1. No `GIT_` variable outside an allowlist is in the environment
    (src/adoption-proposal.ts#disallowedGitVariables). An allowlist, never
    a deny list: `GIT_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_NAMESPACE`, the
    pathspec variables and whatever git adds next can each make a policy
    that is there read as absent, and here that answer is a green check.
    The allowed names are `GIT_NO_REPLACE_OBJECTS`, `GIT_GRAFT_FILE`,
    `GIT_TERMINAL_PROMPT`, `GIT_CONFIG_COUNT` and its numbered key and value
    pairs, and the six identity and date variables (`GIT_AUTHOR_NAME`,
    `GIT_AUTHOR_EMAIL`, `GIT_AUTHOR_DATE` and the three `GIT_COMMITTER_`
    ones), which git consults only when it writes a commit or a reflog
    entry, each with its reason beside it
    (src/adoption-proposal.ts#ALLOWED_GIT_VARIABLES). Checked only on this
    path, so an ordinary run is not refused over its environment.
    THE ALLOWLIST DOES NOT MAKE CONFIGURATION SAFE, and the first version of
    this entry said it did. `GIT_CONFIG_COUNT`, the repository's own
    configuration and a global one found through `HOME` can each set
    `core.useReplaceRefs=true`, which turns replace refs back on OVER
    `GIT_NO_REPLACE_OBJECTS` (seen on git 2.39.3; found in review). What
    closes that is not this term: every git call conductor makes passes
    `core.useReplaceRefs=false` and `core.commitGraph=false` on its command
    line (src/git.ts#PINNED_GIT_CONFIG), which outranks all three, on a
    proposal and on every other run.
 2. The base root holds no entry whose name is the policy file name in
    another case or spelling (src/adoption-proposal.ts#policyNameVariants),
    because a push run on a case-insensitive file system reads that file as
    the policy.
 3. The repository is not shallow. A shallow boundary reads as a commit
    with no parents, so the next two answers would be wrong in the
    permissive direction.
 4. No merge base of the trust base and HEAD carries a policy file, read
    with `git merge-base --all` and every one of them checked. When one
    does, the pull request inherited the file and the base dropped it
    later: a merge ref built before a deletion, or a branch cut before one.
 5. No commit on the first-parent history of the trust base added, changed
    or removed a policy file, in any case. A base that had a policy and
    lost it gets no proposal from a later pull request (ruled 2026-11-10);
    the policy is landed on the base branch by someone allowed to merge
    without the check.

Every git call here goes through src/git.ts, which since this change points
`GIT_GRAFT_FILE` at a path that cannot exist (src/git.ts#pinnedGitEnv), so
a graft file cannot rewrite the parents terms 4 and 5 read, and puts
`core.useReplaceRefs=false` and `core.commitGraph=false` on the command
line of every call (src/git.ts#PINNED_GIT_CONFIG), so neither a replace ref
nor a commit-graph file can answer for a commit, whatever any configuration
says. The fetch step does the same for every git call it makes
(action.yml#runs.steps.fetch-base).

A gate conductor starts runs git itself, and conductor cannot put that
command line on those calls. src/git.ts#gateChildEnv gives that child both
channels git reads configuration from. It appends one numbered entry,
core.useReplaceRefs=false, at the index the caller's GIT_CONFIG_COUNT ends
on, and raises the count by one. Numbered entries are read after every
configuration file, so of two entries for one key git takes the later, and
this one wins over a caller's earlier core.useReplaceRefs=true in that
channel and over the same key in a configuration file. It also sets
GIT_CONFIG_PARAMETERS to the caller's value, one space, then
core.useReplaceRefs=false, core.commitGraph=false and
safe.bareRepository=explicit. git reads that
channel after the numbered entries, so those pins win over a caller's
other value for the same key in either channel, and over a file. When the caller's
value is unset or the empty string, the pins are the whole value and
there is no leading space. The caller's value is not trimmed, parsed or
repaired. Unset or empty counts as zero. A count git refuses is left
exactly as it is and nothing is appended to the numbered entries; the
parameters pins are still set on that branch. GIT_TEST_COMMIT_GRAPH is
not copied into the returned environment, and src/git.ts#pinnedGitEnv
drops it too, because that variable turns the commit-graph file on over
core.commitGraph=false. With such a count every git
call fails and the run is could-not-run rather than a pass. A parameters
value git already refuses (unquoted, or with a leading space) stays
refused: conductor's own git exits 128 during repository discovery, the
run is exit 2 with the not-a-git-repository sentence, no gate is spawned,
and it is not a pass. Every spawn of a gate binary in this process goes
through src/gate-runner.ts#spawnLimits (the version probe, the scan, and
both base runs of the vulnerabilities gate) or, for the intent gate's
preparation, src/intent-prepare.ts#run. src/osv-baseline.ts does not spawn;
those two base runs are the callbacks in src/gate-runner.ts. The review
measured the numbered replace-refs entry with vault-guard 1.13.3 before
it; dep-guard 0.20.0 was not measured the same way. Measured here on git
2.39.3. gitleaks 8.30.1 was measured against a commit-graph record that
names another tree, when the binary the real-gitleaks tests already look
for is present. Pinned by
tests/adoption-proposal.test.ts ("keeps an ordinary run blocked when a
replace ref would hand the gate a quieter base", "keeps a proposal at
proposal (1) when a replace ref would hand the gate a quieter base",
"keeps an ordinary run blocked when GIT_CONFIG_PARAMETERS is a quoted
useReplaceRefs=true", "keeps an ordinary run blocked when
GIT_CONFIG_PARAMETERS quotes the useReplaceRefs key and the value
separately", "keeps an ordinary run blocked when a commit-graph record
names the base tree for the middle commit", "with GIT_CONFIG_PARAMETERS
unset, the value is the pins and git reads both keys false", "with
GIT_CONFIG_PARAMETERS empty, the value is the pins and git reads both
keys false", "keeps a caller entry for user.name readable beside the
pins", "reads %s as false when the caller set it true via %s", "appends
the pins to %s GIT_CONFIG_PARAMETERS and git still refuses it", "is exit
2, never a pass, when GIT_CONFIG_PARAMETERS is unquoted", "is exit 2,
never a pass, when GIT_CONFIG_PARAMETERS starts with a space", "refuses a
proposal when GIT_CONFIG_PARAMETERS is set", "leaves a count git refuses
exactly as it was, still pins GIT_CONFIG_PARAMETERS, and never changes
what it was given", "gitleaks still reports a secret added then removed
when a commit-graph record names the base tree", "keeps an ordinary run
blocked when GIT_TEST_COMMIT_GRAPH is set and a commit-graph record names
the base tree", "drops GIT_TEST_COMMIT_GRAPH and never changes what it was
given", "pinnedGitEnv drops GIT_TEST_COMMIT_GRAPH and never changes what
it was given", "the fetch step unsets GIT_TEST_COMMIT_GRAPH before its git
calls", "refuses a proposal when GIT_TEST_COMMIT_GRAPH is set", "gitleaks
still reports a secret added then removed when GIT_TEST_COMMIT_GRAPH is
set and a commit-graph record names the base tree", "appends its entry after
the entries the caller already set, and keeps those", "gives a gate the
entry at index 0 when the caller set none") and by
tests/intent-prepare.test.ts ("hands the preparation child the
replace-refs pin after the caller entries").

NOT claimed for a gate's git, narrowed from the entry this change moved.
A gate that passes the opposite setting on its own git command line: that
-c is read after GIT_CONFIG_PARAMETERS and wins. None of the spawns here
pass one. Any git other than 2.39.3. A git older than 2.31 ignores
GIT_CONFIG_COUNT, so on that git only the GIT_CONFIG_PARAMETERS pin would
reach the child; that case was not measured. Windows, where environment
variable names are case-insensitive and a spread of the environment is
not. A gate run without conductor: these pins are on the environment
conductor builds for a child, and they are not applied when a gate is
started on its own. A graft file: a gate's own git calls still read one.
Conductor's own calls point GIT_GRAFT_FILE at a path that cannot exist.
gitleaks under a commit-graph record that names
another tree, on a run where the test is skipped because the binary is
absent ("gitleaks still reports a secret added then removed when a
commit-graph record names the base tree" in
tests/adoption-proposal.test.ts).

The replace pin is pinned by attack, in
tests/adoption-proposal.test.ts ("reads the real base with the key in
GIT_CONFIG_COUNT, which the allowlist lets through", "reads the real base
with the key in the repository own configuration", "reads the real base
with the key in a global configuration found through HOME", "reads the real
base policy on an ordinary run, when a replace ref swaps it for a weaker
one") and in tests/action.test.ts ("gives every git call in the step the
pins on its command line"). Mutation-checked: without the replace pin the
first three go from exit 1 `blocked (1)` to exit 0 `proposal (1)` and the
fourth from `blocked (1)` to `pass`; without it in the fetch step the step
publishes the planted parent. The commit-graph pin on conductor's own
command line is pinned by its presence (tests/adoption-proposal.test.ts,
"carries the replace and commit-graph pins on the command line, ahead of
the subcommand"). The same pin in a gate's environment is pinned by a
commit-graph record that names another tree
(tests/adoption-proposal.test.ts, "keeps an ordinary run blocked when a
commit-graph record names the base tree for the middle commit"). A READ
GIT CANNOT ANSWER
REFUSES: the same file fails the shallow test, the merge base, the history
read and the root listing in turn, one case each, and breaks the
repository configuration outright ("refuses when the repository
configuration cannot be parsed at all").

The five terms are pinned, one attack each, by
tests/adoption-proposal.test.ts ("refuses for each one, naming it, though
git answers exactly as before", "still proposes with the variables the
Action and conductor set themselves", "still proposes with a bot identity
and dates set for the whole job", "does not look at the environment on
a run that is not a proposal", "refuses when the base root holds the policy
name in another case", "refuses a base that holds a spelling the history
rule cannot see, on a stale head", "refuses in a shallow repository, where the history
that could carry a policy is cut off", "refuses with HEAD on the merge
ref", "refuses with HEAD on the pull request tip", "refuses when the base
and HEAD share no history", "refuses a pull request that adds a policy
after one was deleted on the base", "refuses the all-disabled policy that
would otherwise be a green nothing-checked", "ignores a graft file that
hides the commit which carried the policy", "refuses when the base policy
is a symbolic link, with the reason git gave", "refuses when the base
policy is a submodule entry", "refuses, naming git reason, when the head
policy is a symbolic link", "refuses, naming the parse error, when the head
policy does not parse"). Each asserts exit 2, the could-not-run token, that
no gate was spawned and no script from the pull request ran, and the reason
by name. Mutation-checked, each guard removed once: terms 1 and 3 turn
their own test red and no other; term 2 turns the stale-head spelling case
into exit 0 `proposal (0)` (the plain case-variant test is then still
refused, by term 5, and is red for the reason only); removing the identity
entry from the allowlist refuses the bot-identity run; term 4 turns the two criss-cross cases
into `proposal (0)` (the stale-merge-ref cases are then still refused, by
term 5, and are red for the reason only); dropping `--all` turns one
criss-cross order into `proposal (0)`; term 5 turns both deletion cases and
the graft case into a proposal; removing the graft pin turns the graft case
into `proposal (0)`.

WHAT THE PROPOSAL RUNS. `enabled`, `stage` and `enforce` from the HEAD
blob, never from the file on disk, through `previewPolicy`
(src/policy-diff.ts#previewPolicy) over an empty base; every other key is
the product default, and each key in which the head differs from the policy
that ran is listed as proposed and not applied. The run is the primary
`runAll` with the trust base set, so every pull-request protection that
keys on the trust base still applies and every gate is handed it. The
`kind: 'proposal'` variant of `PolicyForRun` has no preview field, so a
preview, which withholds the trust base from two gates, cannot be attached
to it; `--preview` is ignored. Pinned by tests/adoption-proposal.test.ts
("reads the policy from the HEAD commit, never from the file on disk",
"takes enabled, stage and enforce from the head policy and nothing else",
"hands every gate the trust base, as on any pull-request run", "ignores
--preview without error: the same gates, the same arguments, no preview
section", "does not list a product default as a proposed change").
Mutation-checked: reading the file from disk, and running the head policy
whole, each turn their test red.

THE EXIT CODE IS WRITTEN IN ONE PLACE (src/run.ts#asProposal), applied by
the CLI to what `runAll` returned. 2 when any gate the proposed policy
enforces could not run, or when the composed code is neither 0 nor 1; 0
otherwise. RULED 2026-11-10: an enforced gate that could not run is exit 2
and the could-not-run token, never a proposal, and there is no could-not-run
count inside a proposal. So "A gate that could not run is a result, never a
note" above stands unamended. A gate with `enforce: false` that could not
run does not change the code, as everywhere, and the closing sentence names
it. `asProposal` throws on a run that is not marked as a proposed policy or
was refused, so it cannot turn any other run's code into 0, and `--advisory`
does nothing on a proposal. Pinned by tests/proposal-output.test.ts ("is 0
whatever the gates found, when every enforced gate ran", "is 2 when a gate
the proposed policy enforces could not run, alone or beside findings",
"keeps a composed code that is neither 0 nor 1 as could-not-run", "is 0 when
the only gate that could not run has enforce: false", "throws on a run that
is not a run of a proposed policy, so no other exit code can become 0") and
tests/adoption-proposal.test.ts ("exits 2 with could-not-run, never a
proposal", "stays exit 2 under --advisory", "--advisory changes nothing on
a proposal"). Mutation-checked: making `asProposal` always answer 0 turns
seven tests red, and removing its guard turns the throw test red.

IT NEVER READS AS A PASS. `isProposal` (src/run.ts#isProposal) is true only
for a run of a proposed policy that exits 0; `ranProposedPolicy`
(src/run.ts#ranProposedPolicy) is the wider fact, true on the exit 2 run
too. In `verdictToken` (src/output-text.ts#verdictToken) the proposal
branch comes after the refusal and could-not-run and before every other
token, so no proposal is `pass`, `nothing-checked`, `blocked`,
`advisory-blocked` or `unenforced-findings`. N of `proposal (N)` is counted
as `blocked (N)` is, over enforced gates, and never includes a gate that
could not run. Line 3 is the fixed proposal line; the named findings are
headed `would block once the policy is on the base`
(src/output-text.ts#PROPOSAL_FINDINGS_HEADING); the closing sentence is
written, not composed, and begins `verdict: exit 0, proposal, not a
verdict`; the one-line clean summary is never used; the report says `no
policy on <ref>` where an enforced run says `rules from <ref>`. The SARIF
log carries `properties.trustBase.proposal`, one `conductor/proposal-run`
notification at warning level (src/output-sarif.ts#proposalRunNotifications),
which alone earns the umbrella's run, and `properties.proposal: true` on
every result; `executionSuccessful` keeps its rule. Pinned by
tests/proposal-output.test.ts ("comes after could-not-run and before every
other token", "never counts an unenforced gate, or a gate that could not
run, in N", "is never given to a refused run that carries the marker by
mistake", "puts the proposal line third, above every other run-level line",
"closes with a sentence that is not a verdict and claims nothing ran
clean", "never says the rules came from the ref", "prints no proposal line
and no proposal sentence when an enforced gate could not run", "writes the
umbrella run with the marker and one warning, even when nothing else earns
it", "marks every result of every run", "marks nothing on an enforced run")
and tests/adoption-proposal.test.ts ("prints the full report without
--verbose, never the one clean line"). Mutation-checked: removing the token
branch turns seven tests red; letting the clean one-liner through turns the
last one red.

THE ACTION PASSES THE FLAG IN ONE BRANCH, UNDER FOUR CONDITIONS
(action.yml#runs.steps.gates): inside the branch that uses the commit the
fetch step published, never with a `trust-base` input; the event is
`pull_request` or `pull_request_target`, so a merge queue run never gets
it; the base branch is the repository's default branch, compared as text,
both taken from the event context and not from an input; and the installed
conductor's help lists the flag. The gates step publishes that it passed
the flag as a step output, and the fallback render step
(action.yml#runs.steps.pr-render) passes it to its own run exactly when
that output is set: it decides nothing and probes nothing itself, so the
comment cannot show a proposal the job's own run was not asked for.
Pinned by tests/action-adoption-proposal.test.ts ("passes it on a pull
request into the default branch, beside the fetched trust base", "does not
pass it for a pull request into another branch (B2)", "does not pass it on
a merge queue run, or any event that is not a pull request (R2)", "does not
pass it with an explicit trust-base input", "does not pass it to a
conductor whose help does not list it", "compares branch names as text,
never as a pattern", "writes the flag in exactly one place in the gates
step, inside the fetched-base branch", "publishes that it passed the flag,
exactly when it did", "hands the render step that output and nothing it
could decide the flag from itself") and tests/action-pr-comment.test.ts
("passes the flag when the gates step published that it did", "does not
pass it when the gates step did not, whatever else is true of the run").
Mutation-checked: replacing the gates step's condition with `true` turns
five of them red, adding the flag to the explicit branch turns two red, and
replacing the render step's condition with `true` turns the last one red.

A PROPOSAL TOKEN IS PUBLISHED ONLY AT EXIT 0 AND ONLY WITH ITS LINE. The
gates step accepts `proposal (N)` and `proposal-nothing-checked` only
beside status 0, and only when line 3 of the same report is the fixed
proposal line carrying the same N; otherwise the token is `could-not-run`
(non-zero status) or `unknown` (status 0) and the report is removed. The
comment poster reads no head block from a proposal token without that line
(scripts/lib/pr-comment.mjs#headBlock). The three new run-level lines and
the second findings heading are in all three spellings of the closed
shapes. Pinned by tests/action-adoption-proposal.test.ts ("publishes
proposal (N) at exit 0, with the proposal line and the would-block
heading", "never publishes a proposal token whose line 3 is missing, or
carries another count", "copies the no-policy line and the policy-removed
line, and nothing that only resembles them", "accepts the report the
renderer writes for a proposal, a no-policy refusal and a policy removal")
and tests/proposal-output.test.ts ("for every proposal shape, the no-policy
refusal and a policy removal", "reads no head block from a proposal token
without its line, or with another count"). Mutation-checked: pairing the
token with any status and dropping the line check turns three action tests
red; dropping the poster's check turns its test red.

TWO MORE FIXED LINES, NEITHER A PROPOSAL. `no-policy:` on a refused
pull-request run where neither side has a policy file, and appended to the
Actions step summary by a push run that found no policy file on disk
(`MissingPolicyError`, src/policy.ts#MissingPolicyError, raised for a file
that is not there and for nothing else). `policy-removed:` on a pull
request that deletes the file from a base that has one; that run is the
ordinary one under the base's rules. Pinned by
tests/adoption-proposal.test.ts ("says the workflow checks nothing when
neither side has a policy, exit 2", "appends the no-policy line to the step
summary on a push run with no policy file", "does not call an unparseable
policy file a missing one", "names a pull request that deletes the policy,
on the ordinary run under the base rules").

A BASE POLICY THAT DOES NOT PARSE IS A REFUSAL WITH A REPORT, where it used
to be one line on stderr and no report. Never a proposal: the base has a
policy file. Pinned by tests/cli.test.ts ("refuses a policy key that would
write the trust-base flag a second time").

NOT claimed. That a base branch force-pushed back to a commit older than
its first policy is refused: a pull request branched from the commit that
added the policy inherits the file, its merge base with the rewound branch
lacks it, and the rewound branch's first-parent history never held it.
That takes a force-push to the default branch. That a policy which only
ever existed on a side branch counts as the base having carried one, in
either of two shapes, because no first-parent commit of the base ever held
the file. G2: the side branch adds the policy and the merge commit that
merges it drops the file. G3: the side branch adds the policy, deletes it
again, and is merged by an ordinary merge. In both, a later pull request
that adds a policy gets `proposal (0)`. Term 4 refuses G2 when the pull
request descends from the side branch (the criss-cross tests) and not
otherwise. Both take a merge into the default branch, and both are pinned
AS THEY ARE, as accepted residue and not as intent
(tests/adoption-proposal.test.ts, "G2: proposes after a side branch policy
was dropped by the merge commit that merged it", "G3: proposes after a side
branch added then deleted a policy and was merged as it stood"). A policy
that arrived and left through merge commits on the base's own line is seen
(tests/adoption-proposal.test.ts, "refuses when the policy arrived and left
through merge commits"). That the name
check knows every file system's folding: it folds case and compatibility
forms and errs toward refusing.

NOT claimed about configuration and the git directory, after the review's
replace-ref finding. Two keys are pinned on the command line and nothing
else is. What was looked at, and where each stands:

 - A graft file, on conductor's own calls: `GIT_GRAFT_FILE` is set per
   call, and git has no configuration key that names a graft file, so no
   configuration brings one back. Closed for those calls, by test. A
   gate's own git calls still read a graft file.
 - `.git/shallow`: makes parents disappear, and makes the repository
   shallow, which term 3 refuses. Closed, by test.
 - A commit-graph file, on conductor's own calls: switched off on every
   command line, and `GIT_TEST_COMMIT_GRAPH` is removed from the
   environment of those calls and of the fetch step, because that variable
   turns the file on over the command-line pin. The command-line pin is
   pinned by presence, not by a forged file
   (tests/adoption-proposal.test.ts, "carries the replace and commit-graph
   pins on the command line, ahead of the subcommand"). The removal is
   pinned by tests/adoption-proposal.test.ts ("pinnedGitEnv drops
   GIT_TEST_COMMIT_GRAPH and never changes what it was given", "the fetch
   step unsets GIT_TEST_COMMIT_GRAPH before its git calls"). A gate's git
   is the separate claim above.
 - Configuration that makes a read FAIL (`safe.directory` and a wrong
   owner, an unknown `extensions.*` entry, `extensions.objectFormat` or
   `extensions.refStorage` that does not match the store, a configuration
   file that does not parse): every read of the trigger treats a failure as
   a refusal. Closed, by test, for the failure itself; not enumerated key
   by key.
 - `extensions.partialClone` and a promisor remote: a missing object is
   fetched or the read fails. An object fetched is checked against its
   name, so it cannot be another object. NOT tested.
 - `objects/info/alternates`: adds object stores. It can supply objects and
   cannot hide one that is there. NOT closed against a planted object whose
   bytes do not match its name, here or in the repository's own store: git
   does not re-hash an object on every read. That takes write access to the
   git directory, and is not specific to the proposal.
 - `core.alternateRefsCommand`, `uploadpack.*`, `core.sshCommand`,
   `credential.helper`, `url.*.insteadOf`: read when git talks to a remote.
   No read of the trigger does. The fetch step does, and its own header
   comment already says repository configuration is covered there only by
   the precondition that no code from the pull request ran earlier in the
   job. Unchanged, NOT closed.
 - `core.fsmonitor`, `core.hooksPath`: run a program on index, work tree or
   ref-update operations. The trigger reads commits and trees only
   (`rev-parse`, `ls-tree`, `cat-file`, `merge-base`, `rev-list`). Other
   git calls on a run were not audited for these. NOT closed.
 - `log.*`, `diff.*`, `core.quotePath`, `core.abbrev`, `core.pager`,
   `alias.*`: the trigger uses plumbing (`rev-list`, `ls-tree -z`), which
   these do not reach, an alias cannot replace a built-in command, and any
   output at all from the history read refuses. NOT tested key by key.
 - `core.ignoreCase`, `core.precomposeUnicode`: could only make a name
   match that would not otherwise, which is the refusing direction.
   NOT tested.
 - `conductor init` and the repository's own lint script start git without
   src/git.ts. Neither is a run and neither reads a trust base. init's own
   calls carry one of the pins, safe.bareRepository=explicit.

The common precondition of everything not closed above is write access to
the git directory, to `HOME`, or to the job's environment before conductor
runs: in an Action, code that ran earlier in the same job.

Also NOT claimed. That the
`-n` test on the default branch name in the gates step is pinned on its
own: the branch it sits in already requires a non-empty base ref, so an
empty default name fails the equality too. That a proposal's findings are
complete: a gate's own control files in the pull request are not applied,
so a gate may report more or fewer findings once those land. That anything
here reaches a caller who does not pass the flag.

## The registry lookup belongs to doctor alone, and its answer is untrusted

New in 1.6.0, issue 185. `conductor doctor` compares the installed conductor
and family gates with what the public npm registry has published. It is the
one place conductor itself makes a network request (the gates a run starts
make their own: osv-scanner asks its advisory service, for one), and three
rules hold it there. A
fourth is about the other side: what doctor may start on the machine.

A RUN AND AN INIT NEVER LOAD THE LOOKUP. The network call is in one module
(src/registry-lookup.ts#fetchGet, called by
src/registry-lookup.ts#lookupPublished). Only src/doctor.ts imports that
module, and src/cli.ts loads src/doctor.ts with a dynamic import inside the
doctor command's action (src/cli.ts#buildProgram), so no other command even
loads the code. Held by parsing every file under `src/` with the TypeScript
parser and following its imports:
tests/doctor-import-graph.test.ts ("loads neither doctor.ts nor
registry-lookup.ts with the CLI or from the run and init modules"),
tests/doctor-import-graph.test.ts ("has one import() in the whole source, of
doctor.js, inside the doctor command"), tests/doctor-import-graph.test.ts
("loads registry-lookup.ts from doctor.ts alone"),
tests/doctor-import-graph.test.ts ("imports no network module anywhere, and
names a network global in registry-lookup.ts only") and
tests/doctor-cli.test.ts ("no source file loads a module any other way: no
require call and no createRequire"); and through the built CLI with the
global fetch replaced by a recorder: tests/doctor-cli.test.ts ("a run and an
init make no request, through the built CLI") and, with both modules deleted
from a copy of the build, tests/doctor-cli.test.ts ("leaves run and init as
they are with the lookup modules removed, and neither ever calls fetch").
The lookup takes the call as
a parameter (src/registry-lookup.ts#HttpGet), so no test reaches a network.

ONLY FOUR FIXED URLS CAN BE SENT. At most one GET per package name in
src/registry-lookup.ts#FAMILY_PACKAGES, and none for a gate the policy does
not enable (tests/doctor.test.ts ("reports a gate the policy does not enable
as disabled, asks the registry nothing about it, and does not count it")), to
the origin in
src/registry-lookup.ts#REGISTRY_ORIGIN (src/registry-lookup.ts#registryUrl):
no version, no path, no repository data, no header, method or body, and no
redirect is followed. No registry setting is read, so the names cannot be
sent to a host a file in the repository chose; a private mirror is therefore
not asked, which docs/commands.md states as a limit. Pinned in
tests/registry-lookup.test.ts ("asks the public registry for the four
package names and nothing else"), tests/registry-lookup.test.ts ("hands
fetch the URL, the signal and redirect: error, and no header, method or
body") and, through the built CLI, tests/doctor-cli.test.ts ("sends four
requests: each fixed URL once, with the signal and redirect: error and
nothing else").

THE DOCUMENT IS UNTRUSTED, AND A FAILED LOOKUP IS NEVER CURRENT. The body is
read up to src/registry-lookup.ts#MAX_DOCUMENT_BYTES and under one time
limit (src/registry-lookup.ts#DEFAULT_LOOKUP_TIMEOUT_MS). Only three things
are taken from it (src/registry-lookup.ts#selectPublished): version keys of
the strict shape in src/registry-lookup.ts#parseReleaseVersion, re-rendered
from their numbers, publish times of one strict shape, re-rendered from
the parsed instant, and whether a version is marked deprecated, never the
words of the mark. So no character of the document reaches a line, and
every line is also put through `oneLine` and `escapeNonAscii`
(src/doctor.ts#renderDoctorText): tests/doctor.test.ts ("prints exactly what
a plain document of the same releases prints"). Published is the newest such
release at least src/registry-lookup.ts#MINIMUM_RELEASE_AGE_DAYS old, exactly
that age included. THE WINDOW IS DOCTOR'S OWN: a constant, with no flag, that
no dep-guard configuration moves, and the last line of the text says so
(tests/doctor.test.ts ("names a younger release and does not recommend it,
and uses 7 days whatever minAgeDays a dep-guard config sets")). A
younger or undated release is named and never chosen:
tests/registry-lookup.test.ts ("chooses the newest release that is old
enough, and names a younger one without choosing it"),
tests/registry-lookup.test.ts ("counts a release published exactly the
minimum age ago, and not one a millisecond younger") and
tests/registry-lookup.test.ts ("never chooses a release with no entry in the
time map, and says its age is unknown"). A publish time more than a day in
the future is no time at all, so such a release is undated:
tests/registry-lookup.test.ts ("reads a time more than a day in the future as
no time, and one within the day as a young release"). An age is only as good
as the clock it is measured with, so a `Date` header more than a day from
this machine's clock fails the lookup before the body is read; an answer with
no readable `Date` is not checked: tests/registry-lookup.test.ts ("is
clock-mismatch when the Date header is more than a day from this clock,
either way"), tests/registry-lookup.test.ts ("checks the clock before it
reads any of the body") and
tests/registry-lookup.test.ts ("goes on when the Date header is within a day
of this clock, missing, or no date"). Versions are compared as numbers
(src/registry-lookup.ts#compareReleaseVersions, src/doctor.ts#compareWithPublished).
Every way a lookup can fail is a named failure on that package alone
(src/registry-lookup.ts#LookupFailure), the exit code is then 2
(src/doctor.ts#doctorExitCode), and the other packages keep their lines:
tests/doctor.test.ts ("says what each kind of failed lookup was, and still
prints every other line") and tests/doctor.test.ts ("one failed lookup does
not hide the three that worked, and is never current").

A VERSION NEWER THAN THE PUBLISHED ONE IS NEVER SIMPLY FINE. It is asked, in
this order (src/doctor.ts#newerThanPublished): a release inside the window,
exit 0; a prerelease, exit 0; deprecated, exit 1; and otherwise the registry
does not list it, `not-published`, exit 2, because nothing about it could be
checked. One the registry lists with no usable publish time fails the
lookup instead. An older version is `behind` and is asked none of this:
tests/doctor.test.ts (describe block "an installed version newer than the
published one").

THE INSTALLED SIDE IS THE RUN'S OWN RESOLUTION. doctor calls
src/resolve.ts#resolveGateBinary with the policy's own gate entry, so it
cannot name a different copy than a run with no trust base would:
tests/doctor.test.ts ("prefers the copy in node_modules/.bin over the one on
PATH, as a run does").

DOCTOR EXECUTES NOTHING FROM THE REPOSITORY BY DEFAULT. A run starts the
gates because that is its job. doctor is a status command, run in a
checkout nobody has vetted in order to see what is there, so a program the
repository holds or names must not start as a side effect of asking. The
whole decision is in src/doctor.ts#gateInstalled, and each test below places
a program that writes a marker file when started and then observes that the
file does not exist:

 - a gate in `node_modules/.bin` is never run. Its version is read
   (src/doctor.ts#localPackageVersion): the `.bin` entry is followed, the
   result must be inside the repository's `node_modules`, the package.json
   must be a regular file that names the expected package, and the version
   must pass src/doctor.ts#parseInstalledVersion. Every other outcome is
   `version-unknown` with a fixed reason
   (src/doctor.ts#VersionUnknownReason):
   tests/doctor.test.ts ("reads the version of a node_modules gate from its
   package.json and never starts it, link or shim") and, one test per way
   the package can be unreadable, tests/doctor.test.ts (describe block "a
   node_modules gate whose package cannot be read is version-unknown, and is
   not started");
 - a gate whose policy entry names a `command:` is neither resolved nor
   run, and is `policy-command-not-run`, unless `--run-policy-commands`
   was passed: tests/doctor.test.ts ("does not run a policy command without
   --run-policy-commands, and still shows what is published"),
   tests/doctor.test.ts ("runs the policy command with --run-policy-commands,
   and only then") and, through the built CLI, tests/doctor-cli.test.ts
   ("does not run a program the policy names, and runs it under
   --run-policy-commands");
 - a gate the policy does not enable is not looked for by any route, flag
   or no flag: tests/doctor.test.ts ("does not look for a gate the policy
   disables: not in node_modules, not on PATH, not at its command");
 - git is never started. The repository root is found with the file system
   alone (src/doctor.ts#findRepositoryRoots): the nearest directory upward
   with an entry named `.git`, of any kind, which is asked only whether it
   exists and is never opened or followed. A directory where that cannot
   be told is taken as a root as well, and the walk goes on up past it, so
   an answer that could not be had never leaves out a directory above that
   plainly has one: tests/doctor.test.ts ("takes any .git
   entry as a root marker, a link included, without following it") and,
   skipped when the tests run as root, tests/doctor.test.ts (describe block
   "the repository root is found without starting git"). The root
   used to come from `git rev-parse`, which starts a `git` found on
   `PATH` with the checkout as its working directory, so a checkout that
   carried a program of that name behind a relative or in-tree `PATH`
   entry had it started, and a `core.worktree` in the checkout's own
   configuration could name another directory as the root. run and init
   still use git. Through the built CLI, with no git on `PATH` but marker
   programs: tests/doctor-cli.test.ts ("starts no git: a git program the
   checkout placed on PATH is never run, and the root is still found") and
   tests/doctor-cli.test.ts ("is not moved by a .git/config that names
   another work tree"); and tests/doctor.test.ts ("does not read the .git
   entry: a config naming another work tree, and a gitfile naming another
   directory, move nothing");
 - only absolute `PATH` entries are searched (an empty or relative one is
   the working directory): tests/doctor.test.ts ("does not search a relative
   or empty PATH entry at all");
 - a copy found on `PATH` is run only when neither its path as written nor
   the file it resolves to is inside the repository
   (src/doctor.ts#insideRepository). INSIDE IS FILE IDENTITY, not a string
   comparison: a path is inside when a directory above it is the root's own
   device and inode, so another letter case or Unicode form on a file system
   that folds them, and a route through a linked directory that leads into
   the repository, read as inside. A route through a link of the
   repository's that leads out of it is not (see NOT claimed).
   The path is resolved exactly as given, never after its `..` were dropped
   as text, since the kernel follows a link before the `..` after it;
   what cannot be resolved or identified counts as inside:
   tests/doctor.test.ts ("does not run a copy on PATH that is inside the
   repository, as written or through a link"), tests/doctor.test.ts ("reads
   a path that reaches the repository through a linked directory as inside")
   and, with a case-variant path that runs only on a file system found at
   run time to fold case and is skipped elsewhere, tests/doctor.test.ts
   (describe block "containment is decided by file identity, not by how a
   path is spelled");
 - THE REPOSITORY, for that decision, IS EVERY DIRECTORY ABOVE THAT HAS A
   `.git` ENTRY OR COULD NOT BE ASKED, not the nearest alone, ON BOTH
   CHAINS: the directories above the working directory as it was named and
   those above the directory it really is, which differ when it is reached
   through a link (src/doctor.ts#repositoryBoundary hands the union to
   src/doctor.ts#runDoctor as the boundary). The root is the nearest on the
   real chain, the directory git names, and only when that chain has none
   the nearest on the chain as named. When the real path cannot be read the
   boundary is known to be incomplete, and no program is started, neither
   one found on `PATH` nor a policy command under the flag
   (tests/doctor.test.ts ("starts no policy command either then, with
   --run-policy-commands passed")): tests/doctor.test.ts ("walks up from the directory as written
   and from the directory it really is, and refuses a program in either
   tree"), tests/doctor.test.ts ("starts no program found on PATH when the
   real path of the working directory cannot be read") and, skipped when
   the tests run as root, tests/doctor.test.ts (describe block "the boundary
   is every checkout above, or the working directory when there is none").
   The root is where the policy file and `node_modules` are looked for; a
   program or `PATH` entry inside any of them is refused, so a nested
   checkout or a submodule cannot run a program its parent tree holds. A
   nearer `.git` does not make the rest of a tree read as outside AS LONG AS
   a directory further up has a `.git` entry too; where none has, as in an
   unpacked archive with one in a subdirectory only, the boundary is that
   subdirectory (see NOT claimed): tests/doctor.test.ts ("names every directory above that
   has a .git entry, nearest first"), tests/doctor.test.ts ("does not run a
   program the parent tree holds from a nested checkout") and, through the
   built CLI, tests/doctor-cli.test.ts ("from a nested checkout, does not
   run a program the parent checkout holds");
 - what is vetted is what is spawned: the probe's command is resolved to
   one absolute path, the check reads that path, and the spawn is handed
   it: tests/doctor.test.ts ("runs the resolved file, not the link it was
   found through");
 - a gate that is run is started from the root of its file system, not from
   the repository, with `PWD` to match and `OLDPWD` and `INIT_CWD`
   removed, and with a `PATH` without the entries inside the repository
   and without relative ones (src/doctor.ts#pathOutsideRepository; the
   working directory and the environment are parameters of
   src/gate-runner.ts#probeInstalledVersion), so no directory its
   interpreter is searched for in is in the tree, nor is the working
   directory. What is checked is the gate's file and those directories, not
   the other names in them (see NOT claimed): tests/doctor.test.ts ("gives a gate it does run a
   PATH with no entry inside the repository, so its script cannot start a
   program from the tree") and tests/doctor.test.ts ("starts a PATH gate
   from the file system root, with PWD to match and no OLDPWD or INIT_CWD,
   so a relative program in the tree is not reached"). WHAT IS CHECKED IS
   WHAT IS SEARCHED: each entry is resolved, the check reads the resolved
   directory, and the child is handed that directory and not the entry; one
   that cannot be resolved is dropped, and so is one that resolves while the
   path left once its `x/..` are taken out as text does not exist, at the
   cost of a possible `version-unknown`: tests/doctor.test.ts ("follows a link
   before the .. after it, as the kernel does, so an entry that only reads
   as outside starts nothing from the tree") and tests/doctor.test.ts
   ("hands on the directory each PATH entry resolves to, not the entry, and
   drops one that does not resolve"). A policy command
   under the flag keeps the repository as its working directory and gets
   the same filtered `PATH`, and like a gate on `PATH` is not run when
   nothing is left in it:
   tests/doctor.test.ts ("keeps the repository as the working directory for
   a policy command under --run-policy-commands"), tests/doctor.test.ts
   ("gives a policy command a PATH with no entry inside the repository,
   under --run-policy-commands") and tests/doctor.test.ts ("does not run a
   policy command when PATH has no entry outside the repository, under
   --run-policy-commands"). `NODE_PATH` is removed
   as well, the rest of the user's environment is passed through, and the
   name the gate was found under goes along as `argv[0]` only
   (src/resolve.ts#VersionProbe; a run never sets it), while the file
   spawned stays the resolved one: tests/doctor.test.ts ("the resolved path
   to run, the name it was found under as argv0, a neutral directory, and
   an environment without NODE_PATH"). That test reads what doctor hands
   the probe; the spawn option itself is one line in
   src/gate-runner.ts#probeInstalledVersion's callee and is not observed by
   a test, since a script's interpreter replaces `argv[0]`;
 - `--run-policy-commands` runs the program the policy names and no other.
   For a command that cannot be asked its version safely, resolution offers
   a sibling to ask, found in `node_modules/.bin` or on `PATH`; doctor
   does not run it and reports `version-unknown`: tests/doctor.test.ts
   ("does not run the sibling resolution offers for a command that cannot
   be asked its version"). Nor does it run a program it cannot tell answers
   for the gate, since the version of `pnpm` in `pnpm exec dep-guard` would
   read as the gate's: the program is asked only when it is named like the
   gate, or when the first of its `args:` that is not an option exists on
   disk, is written with a `/`, a `\` or a `.`, and follows only options
   that hold an `=`, the shape of an interpreter handed a script
   (src/doctor.ts#probeAsksTheGate). It is otherwise `version-unknown`, a
   renamed gate binary with no such argument included: tests/doctor.test.ts
   (describe block "a policy command that is not named like the gate"). That
   the command IS an interpreter is not checked. THE NAME IS TRUSTED: an
   executable named like the gate is asked, and believed, even when it is
   itself a wrapper. A command that names a file that does not exist is
   `not-installed` with no install command, since an install would not change
   what the policy names: tests/doctor.test.ts ("under
   --run-policy-commands, reports a command override that is not a file as
   not-installed, naming where it looked");
 - outside a repository gitleaks and osv-scanner are looked for on `PATH`
   and asked their version through the same vetting, neutral directory and
   filtered environment as a family gate (src/doctor.ts#askPathCopy, the
   one function for both): tests/doctor.test.ts ("does not run an external
   tool under the working directory, on the same terms as a gate") and
   tests/doctor.test.ts ("asks an external tool from the neutral directory,
   with the filtered environment and the resolved path");
 - every program doctor starts has src/doctor.ts#PROBE_LIMIT_MS to answer,
   whatever limit the policy gives a run, and is then killed with SIGKILL,
   which it cannot ignore (src/gate-runner.ts#probeInstalledVersion; the
   probe a run makes is unchanged): tests/doctor.test.ts ("is killed at the
   limit even when it ignores SIGTERM") and tests/doctor.test.ts ("has a
   limit of 10 seconds of its own, whatever limit the policy sets for a
   run");
 - the policy file and the root package.json are read only as regular files
   under a size cap, never through a link, so a link to a device cannot
   hold the command: tests/doctor.test.ts ("does not read a root
   package.json through a link") and tests/doctor.test.ts ("does not read a
   policy file through a link, and says the policy could not be read"). The
   policy's cap is its own and small (src/doctor.ts#MAX_POLICY_BYTES),
   because the file goes to a YAML parser that a file under the larger cap
   can hold for minutes; over it the file is not parsed and the report says
   why (src/doctor.ts#PolicyUnreadableReason): tests/doctor.test.ts ("hands
   a policy file to the parser only up to 64 KiB: one byte over is not
   parsed at all"). A POLICY FILE THAT IS THERE AND WAS NOT USED IS EXIT 2,
   whatever the reason: otherwise a repository could break its own policy to
   turn `policy-command-not-run` into a clean `current` for a `PATH` copy a
   run would not use. No policy file at all is not that case:
   tests/doctor.test.ts ("says so when the policy file cannot be read,
   resolves without it, and exits 2") and tests/doctor.test.ts ("is 2 when a
   policy file is there and was not used, whatever the reason and whatever
   the states").

So what doctor starts by default is a gate binary on `PATH` outside the
repository, asked its version through the same probe
src/gate-runner.ts#runGate makes, outside a repository the two external tools
on the same terms, and nothing else. Neither
`policy-command-not-run` nor `disabled` changes the exit code, and outside a
repository, where no policy is read and nothing says a gate should be there,
neither does `not-installed`
(src/doctor.ts#doctorExitCode): tests/doctor.test.ts ("does not count a gate
that is not installed outside a repository, and is 2 when it is not known
whether there is one") and, through the built CLI, tests/doctor-cli.test.ts
("outside a repository, reads no policy file from the directory or its
parent, starts no git, and works from PATH alone"). And nothing read from
the repository is printed as text or chooses a program: tests/doctor.test.ts ("a checkout
shaped like a pull request cannot put a word of its own in the output or
choose a program"). Under `--run-policy-commands` the policy's program is
run as a run would run its probe:
tests/doctor.test.ts ("honours a command override under
--run-policy-commands, and suggests no install for a build the policy
names").

NOT claimed. That doctor models a pull-request run, where
`node_modules/.bin` is not a location. That the version in a
`node_modules` package.json is the version of the program beside it: it is
read, not verified, and a repository can write any version there; what it
cannot do is get the program started. That a gate on `PATH` outside the
repository is trustworthy: it is the machine's own install, and it is run.
That nothing in the repository can run behind such a gate: the check covers
the gate's file and the directories on `PATH`, not the other names in a
directory that is kept, nor what a program outside executes. With a `node`
in an outside directory that is a link into the repository, a gate starting
`#!/usr/bin/env node` runs the repository's file; a global shim whose body
starts a package linked to this checkout runs that. Someone has to have made
that link on the machine; the checkout cannot arrange it alone. That every
directory left on `PATH` is one the repository had no say in: an entry the
user spelled through a link the repository holds and then `..`
(`<repo>/scripts/../../tools/bin`, with `scripts` such a link) can resolve to
a directory outside the repository that the repository chose. It is kept, as
the directory it resolves to; that directory is not in this repository.
What that gate's own program reads before it answers `--version`: its
configuration discovery, if it has any, is its own. That every version
manager is neutral: one that reads a file from the directory it is started
in, or above it, is what the neutral working directory is meant to take the
repository away from, and one that reads `PWD` gets the same answer, but
one that finds the checkout some other way is not covered. That an
environment variable the user's shell already carries (`NODE_OPTIONS`,
say) is cleared: `OLDPWD`, `INIT_CWD` and `NODE_PATH` are removed, `PATH`
and `PWD` are set, and everything else is passed through. That a tree with
no `.git` entry anywhere above the working directory is treated as a
repository: there the boundary is the working directory alone, so in a tree
unpacked from an archive, with the working directory in a subdirectory and
a `PATH` entry of the user's pointing elsewhere into that tree, that
program is run (tests/doctor.test.ts ("with no .git above, refuses only a
program under the working directory, and says working directory") pins
both halves). Nor is the top of such a tree found when only a subdirectory
has a `.git` entry: an archive that holds `evil/sub/.git` and
`evil/tools/bin/dep-guard`, with `evil/sub` as the working directory and
`evil/tools/bin` on the user's `PATH`, has `evil/sub` alone as its boundary,
and that dep-guard is run. That a gate under the working directory gets a
version outside a repository: doctor run from a home directory that is not
under git, with the gates installed under it, is `version-unknown`, exit
code 2. That a policy file under 64 KiB cannot be slow to parse: the
cap bounds the input, not the parser. That a launcher is told the name of a
policy command or sees anything but the resolved path as the file it runs.
That a workspace-linked gate gets a version: it is
`version-unknown` for as long as the layout stays, which exits 2. That the registry's answer is true:
it is read over TLS from one fixed host and nothing in it is verified
further. That the suggested command suits a machine whose `PATH` holds
another project's `node_modules/.bin`. That a policy script which is itself a
wrapper, or an executable named like the gate which is one, is recognised:
what it prints is taken as the gate's version. Nor is a command that is no
interpreter told from one: `/opt/dep-guard-0.23` with `args: [./src]`, where
`src` exists, is run as `/opt/dep-guard-0.23 ./src --version`. That a
program a probed program started is killed with it. Nothing here installs
anything.

## The repository is the one a `.git` entry names

**The rule.** git also accepts a directory that holds `HEAD`, `objects` and
`refs`, or `HEAD` and a `commondir` file, as a repository, and reads the
`config` beside them. Those can be ordinary committed files. `conductor run`
and `conductor init` do not use one. Before the first git call that finds the
root, every directory from the working directory or `--project` up to the
nearest `.git` is checked, and one that holds `HEAD` with `refs` or
`commondir` is exit 2 with its path (src/git.ts#repositoryInFiles). The
Action's fetch step makes the same check on `working-directory` before its
first git call (action.yml#runs.steps.fetch-base). A run from the root of a
checkout, a linked worktree or a submodule meets a `.git` first and is not
affected.

**The pull request is what is checked out.** On a pull request the same step
then requires the event's head commit to be HEAD, a parent HEAD records, or an
ancestor of HEAD, and fails before it fetches anything otherwise. The value from
the event can only stop the step, never choose a commit. Pinned by
tests/action.test.ts ("publishes nothing when the checkout does not contain the
pull request", "takes a checkout of the head, of a commit on top of it, and a
shallow one of the merge").

**The second layer.** Every git call conductor makes, and the environment of
every gate it starts, carries `safe.bareRepository=explicit`
(src/git.ts#PINNED_GIT_CONFIG, src/git.ts#gateChildEnv). git reads it from
2.38; the check above does not depend on the version.

**Accepted cost.** A bare repository, and a directory that has a `HEAD` and a
`refs` entry for another reason, cannot be the place conductor is run from.

Pinned by tests/repository-in-files.test.ts ("stops every command (%s), names
the directory, and runs nothing it configures", "is not read by a git call
conductor or a gate makes, by the setting git has for it",
"finds none in an ordinary subdirectory, a linked worktree or a submodule", "counts dangling links, and
HEAD alone when GIT_COMMON_DIR is set") and tests/action.test.ts ("makes no git
call in a directory that holds HEAD and %s").

NOT claimed: a gate started without conductor, which has its own check or none
depending on its version; an environment that sets `GIT_DIR`, which names the
repository outright; the Action's gates step on a git older than 2.38 when the
installed conductor is older than this check.
