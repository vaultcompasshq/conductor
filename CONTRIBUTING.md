# Contributing

## Getting set up

Node 22 or later: `package.json` declares `"node": ">=22"` in `engines`,
this repository's CI runs on Node 22.x, and its release job pins 22.23.4.
pnpm is pinned by the `packageManager` field (pnpm 9.15.9); use pnpm, not
npm, for every command here.

    pnpm install
    pnpm build
    pnpm test

Three gates that must pass before anything is committed:

    pnpm typecheck
    pnpm lint
    pnpm test

`pnpm test` runs the unit suites plus one end-to-end test that clones a
real guard repository and drives a real commit through the generated hook.
That test skips, with a message naming what was missing, when the sibling
checkouts and builds it needs are not on the machine. A skip is not a pass;
if you are changing anything that touches the gates, get it running.

## Tests

`pnpm test` runs in two passes (`scripts/run-tests.mjs`): every suite in
parallel except the few that assert a real wall-clock deadline against a stub
gate, then those one at a time. A suite whose assertion depends on a limit of
a few seconds on a real clock goes in `SERIAL_SUITES` there, rather than
getting a wider limit; `scripts/tests/run-tests.test.mjs` checks that the
first pass leaves out exactly that list. Arguments (`pnpm test
tests/some.test.ts`) skip the split and run one jest pass as given.

**A global `core.hooksPath` breaks the tests that make commits.** Many
suites create scratch repositories and commit in them. git reads your
global configuration there too, so if it sets `core.hooksPath` (a
machine-wide guardrail hook, for example), that hook runs on every test
commit and can refuse it, and the suites fail for a reason that has
nothing to do with the change. Run the tests with the global configuration
turned off:

    GIT_CONFIG_GLOBAL=/dev/null pnpm test

Checked with a stand-in global configuration (a file named by
`GIT_CONFIG_GLOBAL`) whose `core.hooksPath` hook refuses every commit:
`tests/nothing-scanned.test.ts`, run alone with one worker on macOS, failed
33 of its 35 tests under it on each of two runs, and passed all 35 with
`GIT_CONFIG_GLOBAL=/dev/null`. How many fail depends on the hook and on
which suites you run; the fact is that a refusing global hook fails the
commit-making tests. This
changes only what the test run reads; your own global configuration is
left as it is. Do not reach for `--no-verify` on your own commits instead:
a hook failure is a finding.

One hook test, Darwin's admission of a directory group-writable by wheel or
admin, is skipped by name where the account is in neither group. CI's
`hook-darwin-group` job runs `tests/init.test.ts` on macOS with
`CONDUCTOR_REQUIRE_DARWIN_GROUP_CASE=1`, which makes that case fail instead,
also on a platform that is not macOS.

Fixtures under `tests/fixtures` are the literal stdout of a real gate
binary, captured once and committed unchanged, with the gate version in the
file name. Do not hand-write one. A hand-written fixture only proves the
normalizer agrees with whoever wrote the fixture, which is the failure this
directory exists to avoid; `tests/fixtures/README.md` records the exact
command behind each file.

Assertions about where a hook lands are made by driving a real commit and
observing whether it was refused, not by comparing a path string. A path
assertion can agree with the same mistake the code makes, and in a sibling
tool it did.

## Public repository hygiene

`pnpm lint` runs `scripts/check-public-hygiene.mjs` over every tracked
file, then `scripts/check-invariant-citations.mjs`. The hygiene guard fails
on four things:

- a token whose SHA-256 matches an entry in the blocklist. The blocklist
  holds hashes only. The plaintext it stands for is never written down in
  this repository, which is the point: a plaintext blocklist leaks exactly
  the names it exists to hide.
- an absolute home-directory path that runs through a `projects` directory,
  which is a local machine layout and has no business in a public tree.
- any other absolute path rooted somewhere per-machine: a home directory on
  either platform (`/Users`, `/home`), or a temporary directory
  (`/var/folders`, `/private`). The rule above needs a `projects` segment,
  so it missed the shape that actually turns up, which is a scratch
  repository or a captured fixture carrying the path it was made in. Every
  one of the four roots takes the same rule: two or more segments under the
  root is a finding, one is not, so naming a root in prose is fine. A URL
  never is, however its path starts, because only a start of line,
  whitespace, an equals sign or a quote may come before the leading slash.
- an em dash or an en dash. Prose and commit messages here are plain ASCII.

To add a blocklist entry, hash the lowercased token with SHA-256 and paste
the digest into `BANNED_HASHES`. Add it to every repository in the family
in the same change: a blocklist that differs per repository protects the
intersection and advertises the difference, which is the same as not
protecting it at all.

Two files are allowlisted from the path checks (an internal workspace path, a
machine-specific absolute path), this one and the guard script itself, because
both have to show example paths. The allowlist never covers the blocked-token
scan or the dash rule: those run on every tracked file, this one included, and
a file's name is scanned too, since a file path is visible on a public tree
whether or not its contents are scanned.

The citation check then reads `docs/INVARIANTS.md` and checks that every
cited symbol and every cited test title exists in the cited file. Code is
cited by name, never by line: `src/run.ts#runAll` for a top-level function,
const, let, class, type, interface, enum or namespace in a file under
`src/`, `tests/` or `scripts/`, `src/policy.ts#PolicyError.constructor` for
a member of a top-level class, and `action.yml#runs.steps.gates` or
`action.yml#inputs.trust-base` for `action.yml`, a dotted key path in which
a list entry is named by its `id`. A symbol that is not declared fails,
naming the file, the symbol and the nearest declared names, so a rename
fails the check and a moved line does not matter. Where a claim is about a
line inside a function, cite the function.

A line citation into one of those files (`file:52`, `file:10-12`) fails
outright, because a line that exists is not evidence that it is the code
the sentence is about (`LINE_CITATIONS_REFUSED` in the script). So do the
common prose forms: `src/run.ts line 10`, `src/run.ts (line 10)`,
`src/run.ts at lines 10-12`, `src/run.ts:L10`, `src/run.ts#runAll:10`,
`src/run.ts#runAll, line 10`, and `line 10 of src/run.ts`. Other wordings
(`near line 10`, `L10` after a space, a spelled-out number) are not caught,
so do not write a line number beside a path at all; cite the symbol. Paths
outside those roots, such as `package.json`
or another Markdown file, are not checked; name the key or section in
words instead. The script still range-checks a line citation, and still
checks that a title after one (`file:52 ("title")`) is the test the line
sits in, but only when the flag is turned off; with it on, both forms
fail.

A title cited with no line must exist exactly:
written before the file (`"a", "b" and "c" in tests/...`, `"title", also
in tests/...`, or `"title" in the same file`, meaning the test file named
last before it) it must be a runnable `it` or `test`; written after the
file (`tests/... ("title")`, `tests/...'s "title"`, `tests/... (describe
block "title")`, or a list of them joined by commas or `and`) it may also
be a runnable `describe` title. A skipped test (`it.skip`, or a test inside
`describe.skip`) does not count.

A form this check cannot read fails rather than passing: a single-quoted
or backtick title, a quoted title with no `in`, a quoted title after
`file:line` that is not in parentheses, a line number in parentheses after
a quoted title, `in the same file` with no test file named before it, or a
path prefixed with `./`. A passing check means the cited symbols and titles
exist; it does not show that the cited code or test is what the claim beside
it is about. That is a reading of the code, done when the citation is
written or changed.

## Commit messages

Plain ASCII prose. No backticks, no angle brackets, and no arrows: each of
those has been eaten or misread by a shell somewhere in this family's
history. Write "escalates 7d then 30d then permanent" rather than an arrow
chain.

## Releasing

### The first version, by hand, once

npm only exposes the trusted-publisher setting on a package that already
exists on the registry, so the very first publish of a new name cannot go
through OIDC. Tagging alone does not release the first version: the
workflow's publish step has nothing to authenticate with and fails. If
`@vaultcompass/conductor` is already on npm, this section is finished
forever; skip to the next one.

Merge the version bump and wait for `main`'s CI to go green on the merge
commit, the same as any release. Then, from that commit on a maintainer's
machine:

    npm login
    pnpm install --frozen-lockfile
    pnpm build
    pnpm publish --access public

Then configure the trusted publisher for the package on npmjs.com, naming
this repository and `.github/workflows/release.yml`. Only after that can an
OIDC publish from Actions succeed.

Now tag that same commit and push, exactly as below. That run finds its
version already on the registry, skips its own publish rather than failing
on a duplicate, and creates the GitHub Release. Every later release is the
ordinary flow and touches none of this.

### Everywhere a version is pinned

A release bumps more than one file, and the list is short enough that
there is no excuse for missing one. Grep for the outgoing version and
check every hit, in the same pull request:

- `package.json`, the `version` field. This is the package itself.
- `action.yml`, the `conductor-version` input's default. The Action
  installs the umbrella rather than running the caller's own copy, so this
  default is the version that judges an adopter's pull requests. A release
  that bumps `package.json` and leaves this behind publishes a version
  nothing runs.
- `README.md`, the `conductor-version` default in the "Inputs and outputs
  at a glance" table, and the gate defaults in that table when they move.
  The CI recipes carry no `*-version` lines any more: they leave those
  inputs unset on purpose, so the defaults travel with the tag.
- `action.yml`, the `TAG_CONDUCTOR_MAJOR`, `TAG_CONDUCTOR_MINOR` and
  `TAG_CONDUCTOR_PATCH` constants in the pull-request version-pin step. The
  backward-pin rule measures a `conductor-version` input against these, not
  against the `conductor-version` default above; leave them behind and that
  rule keeps accepting pins to a version this tag no longer ships.
- `README.md`, every `uses: vaultcompasshq/conductor@vX` example line. These
  name the tag itself, which is a separate thing from the four `*-version`
  lines above that default an input: a reader copies the tag pin as-is, so a
  stale one hands them a release this one supersedes.
- `docs/adopter-runbook.md`, the workflow's `uses: vaultcompasshq/conductor@`
  line, for the same reason as the README's: a reader copies it as-is.
- `.github/workflows/gates.yml`, the reusable workflow's
  `uses: vaultcompasshq/conductor@` line and the version comment after it.
  Inside a called workflow the Action cannot be named by path, so this file
  names the last released tag by commit id, the same id as the README's
  recipes, and it moves in the same pull request as they do, after the tag
  exists. `tests/reusable-workflow.test.ts` fails when the two differ, and
  holds the checkout and setup-node ids to the README recipe as well: a
  bump of `gates.yml`, by Dependabot or by hand, must move the README
  recipes and the runbook in the same pull request.
- `README.md`, the `gates.yml@` ref of the caller example under "The
  advisory job as a reusable workflow". It is the placeholder
  `<40-character SHA>` until a commit on `main` carries the workflow with
  the released Action pin. That commit is the merge of the pull request in
  the item above, so its id cannot be written in that pull request: fill it
  in, with the release in the trailing comment, in the next one. A commit id
  that does not contain the workflow file must never be printed there.
- `README.md`, the sample text-report output (the `conductor <version>`
  first line shown under the full-report example). It is real output the
  tag actually prints, not narration, and drifts from it the same way a
  stale code pin would.
- `SECURITY.md`, the supported-versions table, on a minor or major bump: it
  names the latest minor, and the 2026-10-27 audit found it still naming
  0.4.x ten minors later.
- `tests/action.test.ts`, the assertions pinning the real `conductor-version`
  default and package version: the install manifest, the action input
  default, and the install argv. Left at the old version, these fail on
  their own the day the bump is real, which is the point, but the failure
  reads as a broken test rather than a missed pin until this is on the list.

The three GATE version defaults in `action.yml`, `dep-guard-version`,
`vault-guard-version` and `intent-guard-version`, are on their own clock:
they change when one of those products ships something this umbrella needs,
not when this package releases. Bumping one is its own pull request and its
own decision, and it belongs beside the `TRUST_BASE_MIN_VERSION` table in
`src/gate-runner.ts`, which is the other place this repository names a gate
version. Check that the two agree: the Action must not install a build
below the floor that table sets, or every adopter's pull request reports
that gate as could-not-run. A gate default has the same shadow the
`conductor-version` default has: its `TAG_DEP_GUARD_*`,
`TAG_VAULT_GUARD_*` or `TAG_INTENT_GUARD_*` constants in the same
version-pin step, which the backward-pin rule measures that input against.
Move them with the default (a test asserts each pair agrees), and re-derive
the published-versions-below counts stated in the step's comments, in
`tests/action.test.ts` and in `docs/INVARIANTS.md` from `npm view <package>
versions`, since a moved floor puts one more published version below it.
The `FLOOR_DEP_GUARD_*`, `FLOOR_VAULT_GUARD_*` and `FLOOR_INTENT_GUARD_*`
constants in the same step are a third clock: the oldest gate the Action
installs on any event. A gate default move does not raise them. Raise one
only when the new gate release carries a check an older gate must not be
allowed to run without, never above its tag constant (a test holds that),
and say so in the CHANGELOG section, in README.md, docs/upgrading.md,
docs/limits.md and docs/INVARIANTS.md, which name the numbers.
The `FLOOR_CONDUCTOR_*` constants are the same thing for the umbrella: the
oldest `conductor-version` the Action installs on any event, 1.5.0 as of
v1.5.0. A `conductor-version` default move does not raise them, and the
same rule and the same list of files apply when one is raised.
Such a bump ships as an action-only tag: the `package.json` version stays put, and the
CHANGELOG section for the tag has to say what the newer gate changes for an
adopter who took the default, including anything it stops blocking.

Checklist for every gate default move, in the same pull request:

- the gate's devDependency in `package.json`, where this repository has one,
  and `pnpm-lock.yaml`;
- the summary's note lists in `scripts/lib/summary.mjs`, which
  `scripts/tests/summary-codes.test.mjs` holds to the installed gate
  versions.

And for every release: add a `FAIL_ON_DEFAULTS` entry for it in the adoption
bar of the separate assessment tool.

A change that adds an Action input the CLI must understand to act on, the
`advisory` input and `--advisory` flag being the example on record, is always
a package release, never an action-only one: an action-only tag ships the
package version already published, so a tag that moved ahead offering an
input the installed umbrella does not parse would hand it an unknown flag,
which exits 2 rather than doing what the input promised.

### Every release after that

Open a pull request that bumps the version everywhere the list above names.
Let it merge like any other change, and wait for `main`'s own CI to go green
on the merge commit. Only then tag that commit and push the tag:

    git tag v0.2.0
    git push origin v0.2.0

The tag push is what triggers the publish. Never tag and push a version
straight from a local branch without going through a pull request and a
green `main` first; the release workflow re-runs build, typecheck, lint,
and test before it publishes, but that is a second check, not a substitute
for `main`'s own CI having already passed.

## Findings log

[FINDINGS.md](./FINDINGS.md) is a durable, append-by-PR record of what
conductor actually did when run against real changes, including runs that
caught nothing. Open a PR to append a row after you run it against real
code, your own or someone else's.
